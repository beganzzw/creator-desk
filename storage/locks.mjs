import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const worker = fileURLToPath(new URL('./project_lock.py', import.meta.url))

// Keep one native guard alive. Never infer ownership from a PID or a stale file.
async function open({ root, relativePath, cacheKind, removal, workIds = [] }, probe) {
  if (process.platform !== 'win32') throw new Error('工程互斥仅支持本机 Windows NTFS')
  const child = spawn('python', ['-I', '-B', '-X', 'utf8', worker], { windowsHide: true })
  let failure, conflict, stderr = '', released, pending
  const closed = new Promise(resolve => child.once('close', code => {
    if (code !== 0) failure ??= new Error(stderr || '工程锁进程异常退出')
    pending?.reject(failure || new Error('工程锁已中断'))
    resolve()
  }))
  const fail = error => {
    failure ??= error
    pending?.reject(failure)
    child.stdin.end()
  }
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-2000) })
  child.on('error', fail)
  child.stdin.on('error', fail)
  createInterface({ input: child.stdout }).on('line', line => {
    if (line === 'ok' && pending) pending.resolve()
    else if (pending && line.startsWith('工程锁冲突 ')) {
      conflict = new Error(line)
      pending.reject(conflict)
    } else fail(new Error(line || '工程锁应答异常'))
  })
  function assertHeld() {
    if (failure || conflict) throw failure || conflict
    if (released || child.exitCode !== null || child.signalCode) throw new Error('工程锁已失效')
  }
  async function request(line) {
    assertHeld()
    if (pending) throw new Error('工程锁检查尚未结束')
    const timer = setTimeout(() => fail(new Error('工程锁检查超时')), 15000)
    try {
      await new Promise((resolve, reject) => {
        pending = { resolve, reject }
        child.stdin.write(line + '\n')
      })
    } finally {
      clearTimeout(timer)
      pending = null
    }
  }
  async function stop() {
    child.stdin.end()
    // All protections are kernel handles. A wedged process can safely be
    // terminated after the caller has stopped issuing removal requests.
    const timer = setTimeout(() => child.kill(), 1500)
    try { await closed } finally { clearTimeout(timer) }
  }
  async function release() {
    released ??= (async () => {
      await stop()
      if (failure) throw failure
    })()
    return released
  }
  try {
    await request(JSON.stringify({ root, relativePath, cacheKind, roots:removal?.roots, purge:removal?.purge, workIds, probe }))
    return { check: async () => request('check'), assertHeld, release }
  } catch (error) {
    await stop()
    throw error
  }
}

export async function busyReason(project) {
  try {
    await (await open(project, true)).release()
    return ''
  } catch (error) {
    return error.message || '无法判断工程是否空闲'
  }
}

export async function acquire(project) {
  return open(project, false)
}
