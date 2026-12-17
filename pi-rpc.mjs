import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export const rpcError = (text, status = 503) => Object.assign(new Error(text), { status })
const maxRecord = 4 * 1024 * 1024

/** Strict UTF-8/LF RPC transport. Raw protocol and stderr never escape this boundary. */
export function createPiRpc(child, { onEvent, onFailure, timeoutMs = 15_000 } = {}) {
  const pending = new Map()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = '', broken = false, closed = false, ending = false, queued = 0
  let writes = Promise.resolve(), resolveClose
  const close = new Promise(resolve => { resolveClose = resolve })
  function rejectAll(error) {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error) }
    pending.clear()
  }
  function fail(text) {
    if (broken || ending) return
    broken = true
    const error = rpcError(text)
    rejectAll(error)
    onFailure?.(error)
  }
  child.on('error', () => fail('无法启动或连接 Bot Pi 进程。'))
  child.stdin.on('error', () => fail('Bot Pi 输入管道已断开。'))
  child.stdout.on('error', () => fail('Bot Pi 输出管道已断开。'))
  child.stderr?.on('error', () => {})
  child.stderr?.on('data', () => {}) // Drain continuously, without retaining credentials or diagnostics.
  child.stdout.on('data', chunk => {
    if (broken || ending) return
    try {
      buffer += decoder.decode(chunk, { stream: true })
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        if (end > maxRecord) throw new Error()
        const line = buffer.slice(0, end).replace(/\r$/, '')
        buffer = buffer.slice(end + 1)
        const record = JSON.parse(line)
        if (!record || Array.isArray(record) || typeof record.type !== 'string') throw new Error()
        if (record.type === 'response') {
          if (typeof record.id !== 'string' || typeof record.command !== 'string' || typeof record.success !== 'boolean') throw new Error()
          const entry = pending.get(record.id)
          if (!entry) continue // A bounded command deadline may already have expired.
          if (record.command !== entry.type) throw new Error()
          pending.delete(record.id); clearTimeout(entry.timer)
          if (record.success) entry.resolve(record.data)
          else entry.reject(rpcError('Pi 拒绝了 Bot RPC 请求。'))
        } else onEvent?.(record)
        if (broken || ending) return
      }
      if (buffer.length > maxRecord) throw new Error()
    } catch { fail('Bot Pi 返回了无效的 RPC 协议记录。') }
  })
  child.once('close', () => {
    closed = true
    if (!ending && !broken) {
      try { buffer += decoder.decode(); if (buffer.length) throw new Error() }
      catch { fail('Bot Pi RPC 记录未完整结束。') }
      fail('Bot Pi 进程意外退出。')
    }
    rejectAll(rpcError('Bot Pi 进程已关闭。'))
    resolveClose()
  })
  function write(line) {
    return new Promise((resolve, reject) => {
      if (closed || broken || ending || child.stdin.destroyed) return reject(rpcError('Bot Pi 连接不可用。'))
      let callbackDone = false, drained = false, finished = false
      const timer = setTimeout(() => done(rpcError('Bot Pi 输入管道写入超时。')), timeoutMs)
      function done(error) {
        if (finished || (!error && (!callbackDone || !drained))) return
        finished = true; clearTimeout(timer); child.stdin.removeListener('drain', drain)
        if (error) { fail('Bot Pi 输入管道写入失败。'); reject(error) } else resolve()
      }
      function drain() { drained = true; done() }
      child.stdin.once('drain', drain)
      try {
        const accepted = child.stdin.write(line, 'utf8', error => { callbackDone = true; done(error && rpcError('Bot Pi 输入管道写入失败。')) })
        drained ||= accepted
        done()
      } catch { done(rpcError('Bot Pi 输入管道写入失败。')) }
    })
  }
  function request(type, data = {}, deadline = timeoutMs) {
    if (closed || broken || ending) return Promise.reject(rpcError('Bot Pi 连接不可用。'))
    const id = randomUUID(), line = `${JSON.stringify({ ...data, id, type })}\n`
    const bytes = Buffer.byteLength(line)
    if (pending.size >= 32 || queued + bytes > 1024 * 1024) return Promise.reject(rpcError('Bot Pi 输入队列已满。'))
    queued += bytes
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(rpcError('Bot Pi RPC 请求超时。')) }, deadline)
      pending.set(id, { type, resolve, reject, timer })
      writes = writes.then(async () => {
        try { if (pending.has(id)) await write(line) }
        catch (error) {
          const entry = pending.get(id)
          if (entry) { pending.delete(id); clearTimeout(entry.timer); entry.reject(error) }
        } finally { queued -= bytes }
      })
    })
  }
  const waitClose = ms => new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), ms)
    close.then(() => { clearTimeout(timer); resolve(true) })
  })
  let shutdown
  function stop(busy = false) {
    if (closed) return Promise.resolve()
    if (shutdown) return shutdown
    shutdown = (async () => {
      if (closed) return
      if (busy) {
        await request('clear_queue', {}, 350).catch(() => {})
        await request('abort', {}, 350).catch(() => {})
      }
      ending = true
      rejectAll(rpcError('Bot Pi 正在停止。', 409))
      child.stdin.end()
      if (await waitClose(300)) return
      // Only a real spawned child gets OS tree termination. Injected children own kill().
      if (child.spawnfile && Number.isSafeInteger(child.pid) && child.pid > 0) {
        if (process.platform === 'win32') {
          execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 1000 }, () => {
            if (!closed) child.kill('SIGKILL')
          })
        } else {
          try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill('SIGKILL') }
        }
      } else child.kill('SIGKILL')
      if (!await waitClose(1800)) throw rpcError('Bot Pi 进程尚未关闭。')
    })().catch(error => { shutdown = null; throw error })
    return shutdown
  }
  return { request, stop, close, isClosed: () => closed }
}
