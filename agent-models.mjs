import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, extname, join, resolve } from 'node:path'

const catalogs = new Map()
const cacheMs = 60_000
const timeoutMs = 15_000

function piExecutable() {
  const bundled = join(homedir(), '.bun', 'bin', 'pi.exe')
  return process.env.CREATOR_DESK_PI || (process.platform === 'win32' && existsSync(bundled) ? bundled : 'pi')
}

export function agentPiAvailable() {
  const executable = piExecutable()
  const windows = process.platform === 'win32'
  const candidates = /[\\/]/.test(executable) ? [executable] : (process.env.PATH ?? '').split(delimiter)
    .filter(Boolean).map(directory => join(directory, executable))
  return candidates.some(candidate => {
    const path = windows && !extname(candidate) ? `${candidate}.exe` : candidate
    try {
      accessSync(path, windows ? constants.F_OK : constants.X_OK)
      return statSync(path).isFile()
    } catch { return false }
  })
}

export function spawnAgentPi(workspace, args, options) {
  return spawn(piExecutable(), ['--no-session', '--no-extensions', '--no-mcp', ...args], {
    ...options, cwd: workspace, windowsHide: true,
  })
}

export function spawnBotPi(workspace, args, options) {
  return spawn(piExecutable(), args, {
    ...options, cwd: workspace, windowsHide: true,
  })
}

function publicModel(model) {
  if (typeof model?.provider !== 'string' || !model.provider || typeof model.id !== 'string' || !model.id) {
    throw new Error('Pi 返回了无效的模型标识。')
  }
  return {
    provider: model.provider, id: model.id, name: typeof model.name === 'string' ? model.name : model.id,
    ...(model.reasoning === true ? { reasoning: true } : {}),
    ...(Array.isArray(model.input) && model.input.includes('image') ? { images: true } : {}),
  }
}

function stopProbe(child) {
  child.stdin.destroy()
  child.stdout.destroy()
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  // On Windows pi.exe can be a launcher with a separate RPC process.
  if (process.platform === 'win32') {
    execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, error => {
      if (error) child.kill('SIGKILL')
    })
  } else {
    child.kill('SIGKILL')
  }
}

function queryCatalog(workspace) {
  return new Promise((resolveCatalog, reject) => {
    const child = spawnAgentPi(workspace, ['--mode', 'rpc'], { stdio: ['pipe', 'pipe', 'ignore'] })
    let models, defaultModel
    let buffer = ''
    let settled = false
    const timer = setTimeout(() => fail('读取 Pi 模型超时。'), timeoutMs)

    function fail(message) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stopProbe(child)
      reject(new Error(message))
    }

    child.once('error', () => fail('无法启动 Pi 模型查询。'))
    child.stdin.on('error', () => fail('Pi 模型查询管道已断开。'))
    child.stdout.on('error', () => fail('读取 Pi 模型查询结果失败。'))
    child.once('close', code => {
      if (settled) return
      if (code !== 0 || models === undefined || defaultModel === undefined) return fail('Pi 模型查询提前退出。')
      settled = true
      clearTimeout(timer)
      resolveCatalog({ models, defaultModel })
    })

    child.stdout.setEncoding('utf8').on('data', chunk => {
      buffer += chunk
      try {
        let end
        while ((end = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, end).trim()
          buffer = buffer.slice(end + 1)
          if (!line) continue
          const reply = JSON.parse(line)
          if (reply.type !== 'response' || !['get_available_models', 'get_state'].includes(reply.id)) continue
          if (reply.success !== true || reply.command !== reply.id || !reply.data) return fail('Pi 模型查询失败。')
          if (reply.id === 'get_available_models') models = reply.data.models.map(publicModel)
          else defaultModel = reply.data.model == null ? null : publicModel(reply.data.model)
          if (models !== undefined && defaultModel !== undefined) child.stdin.end()
        }
      } catch {
        // RPC records can contain credentials. Never forward raw data or parser errors.
        fail('Pi 返回了无效的模型查询结果。')
      }
    })
    child.stdin.write('{"type":"get_available_models","id":"get_available_models"}\n{"type":"get_state","id":"get_state"}\n')
  })
}

export function listAgentModels(workspace) {
  const cwd = resolve(workspace)
  const key = JSON.stringify([cwd, piExecutable(), process.env.PI_CODING_AGENT_DIR])
  let catalog = catalogs.get(key)
  if (!catalog) {
    catalog = queryCatalog(cwd).then(result => {
      setTimeout(() => catalogs.delete(key), cacheMs).unref()
      return result
    }, error => {
      catalogs.delete(key)
      throw error
    })
    catalogs.set(key, catalog)
  }
  return catalog.then(result => structuredClone(result))
}
