#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { mkdir, open, readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { frontendCache } from './scripts/prepare-release.mjs'
import { app, checkStorage, controlFingerprint, controlPath, database, installed, port, workspace } from './runtime-paths.mjs'

const address = `http://127.0.0.1:${port}`
const directory = dirname(database)
const controlFile = controlPath(port)
const logFile = join(directory, `desk-${port}.log`)

const legacyService = Symbol('旧版工作台')
const help = `自媒体工作台

  creator-desk                  启动或复用工作台，在默认浏览器中打开
  creator-desk start            启动或复用工作台，在默认浏览器中打开
  creator-desk start --no-open  只启动或复用工作台
  creator-desk start --app      Windows 桌面快捷方式专用独立窗口，沿用浏览器现有配置
                                 依次查找 Chrome、Edge，找不到时使用默认浏览器
  creator-desk status           查看当前端口的服务和活动任务数
  creator-desk open             在默认浏览器中打开正在运行的工作台
  creator-desk stop             请求停止工作台，有活动任务时会被拒绝
  creator-desk --version        显示下次冷启动可用的本地版本
  creator-desk check-update     查询稳定版元数据，显示本地版本和当前服务状态
  creator-desk --help           显示用法

npm 安装的启动器只在服务冷启动时自动检查并准备新版，常规检查间隔为 24 小时。
服务运行期间再次启动会复用当前进程。设置 CREATOR_DESK_AUTO_UPDATE=0 可关闭自动检查和下载。

CREATOR_DESK_PORT 默认 8789。全局安装默认以启动目录作为作品工作区，数据库位于工作区的 自媒体工作台/data/desk.sqlite。
源码部署默认读取程序上一级工作区，数据库位于程序的 data/desk.sqlite。
CREATOR_DESK_WORKSPACE 可指定工作区，CREATOR_DESK_DB 可指定数据库。相对路径按调用命令时所在目录解析。
全局安装后可从其他目录按端口运行 status、open 或 stop。控制文件：${controlFile}
服务日志 desk-<端口>.log 位于数据库所在目录。`

async function serviceRequest(path, { token, maxBytes = 16384, timeout = 2000, html = false } = {}) {
  // Connect directly to loopback. The control header must stay on this request.
  const res = await new Promise((accept, reject) => {
    const req = request(address + path, {
      method: token === undefined ? 'GET' : 'POST',
      headers: token === undefined ? {} : { 'x-desk-control': token },
      signal: AbortSignal.timeout(timeout),
      agent: false,
    }, accept)
    req.on('error', reject)
    req.end()
  })
  const chunks = []
  let length = 0
  for await (const chunk of res) {
    length += chunk.length
    if (length > maxBytes) throw new Error(`${path} 服务响应过大`)
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (html) return { status: res.statusCode, body: text }
  let body
  try { body = JSON.parse(text) } catch { /* Non-JSON service. */ }
  return { status: res.statusCode, body }
}

async function isLegacyDesk() {
  const page = await serviceRequest('/', { html: true, maxBytes: 512 * 1024 })
  if (page.status !== 200 || !page.body.includes('<title>自媒体工作台</title>') ||
      !/<script\b[^>]*\bsrc=["']\/app\.js["']/i.test(page.body)) return false
  const catalog = await serviceRequest('/api/catalog', { maxBytes: 64 * 1024 * 1024, timeout: 30000 })
  return catalog.status === 200 && ['works', 'platforms', 'agentTasks'].every(key => Array.isArray(catalog.body?.[key]))
}

async function probe() {
  let reply
  try {
    reply = await serviceRequest('/api/service')
  } catch (error) {
    if (error.code === 'ECONNREFUSED') return null
    throw new Error(`无法验证 ${address} 上的工作台：${error.message}`, { cause: error })
  }
  const { status, body } = reply
  if (status === 404) {
    try {
      if (await isLegacyDesk()) return legacyService
    } catch (error) {
      throw new Error(`无法验证 ${address} 上的旧版工作台：${error.message}`)
    }
    throw new Error(`端口 ${port} 已被占用，首页或 /api/catalog 与旧版工作台不匹配。`)
  }
  if (status !== 200 || body?.app !== 'creator-desk' || !Number.isSafeInteger(body.pid) || body.pid <= 0 ||
      !body.startedAt || !['number', 'string'].includes(typeof body.startedAt) ||
      !Number.isSafeInteger(body.activeTasks) || body.activeTasks < 0 || typeof body.managed !== 'boolean') {
    throw new Error(`端口 ${port} 已被占用，/api/service 未返回有效的工作台信息（HTTP ${status}）。`)
  }
  return body
}

async function attemptLaunch({ appDir }, log) {
  try {
    const { ensureFrontend } = await import(pathToFileURL(join(appDir, 'scripts', 'prepare-release.mjs')).href)
    await ensureFrontend(appDir)
  } catch (failure) {
    return { failure }
  }
  // An older launcher may have started a service during staging or prebuild.
  const existing = await probe()
  if (existing) return { service: existing }

  const child = spawn(process.execPath, [join(appDir, 'server.mjs')], {
    cwd: appDir,
    env: { ...process.env, CREATOR_DESK_BOOTSTRAP: app, CREATOR_DESK_CACHE_DIR: frontendCache,
      CREATOR_DESK_WORKSPACE: workspace, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: String(port) },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log.fd, log.fd],
  })
  let failure
  let deadline = Date.now() + 20000
  function exited(error) {
    failure = error
    deadline = Math.min(deadline, Date.now() + 1000)
  }
  child.once('error', exited)
  child.once('exit', (code, signal) => exited(new Error(`服务进程已退出（${code ?? signal}）`)))
  child.unref()
  do {
    try {
      const service = await probe()
      if (service) return { service, pid: child.pid }
    } catch (error) {
      if (!['ECONNRESET', 'ABORT_ERR'].includes(error.cause?.code)) throw error
    }
    await delay(125)
  } while (Date.now() < deadline)
  if (failure) return { failure }
  throw new Error(`等待 PID ${child.pid} 就绪超时，请用 creator-desk status 查看服务。`)
}

async function launchCold() {
  const { resolveLaunchUpdate, markLaunchSuccess, rejectLaunchUpdate } = await import('./auto-update.mjs')
  let selection = await resolveLaunchUpdate()
  if (selection.message) console.error(selection.message)
  await mkdir(directory, { recursive: true })
  const log = await open(logFile, 'a', 0o600)
  const failed = new Set()
  try {
    for (;;) {
      const { service, pid, failure } = await attemptLaunch(selection, log)
      if (service) {
        if (pid && service.pid === pid) {
          if (!service.managed) throw new Error(`工作台 PID ${pid} 缺少控制凭据。`)
          await readControl(service, 'start')
          let version = service.version
          if (version === undefined) {
            // 1.1.x identifies the process and its binding but omits the version.
            const manifest = JSON.parse(await readFile(join(selection.appDir, 'package.json'), 'utf8'))
            if (manifest.name !== 'creator-desk') throw new Error(`PID ${pid} 的程序目录缺少匹配的 creator-desk 包信息。`)
            version = manifest.version
          }
          if (version !== selection.version) throw new Error(`PID ${pid} 的服务版本与所选版本 ${selection.version} 不匹配。`)
          try { await markLaunchSuccess(selection.appDir) } catch (error) {
            console.error(`工作台已启动，保存版本 ${selection.version} 的启动记录失败：${error.message}`)
          }
          return { ...service, version }
        }
        return service
      }

      // Only a failed prebuild or an exited child can reach rollback. A probe
      // error or a still-starting child must never trigger another launch.
      const existing = await probe()
      if (existing) return existing
      if (selection.appDir === app) throw failure
      failed.add(selection.appDir)
      await rejectLaunchUpdate(selection.appDir)
      console.error(`工作台 ${selection.version} 启动失败：${failure.message}`)
      const local = await resolveLaunchUpdate({ check: false })
      // Another staged but untried version can sort ahead of the last working one.
      selection = local.appDir === selection.fallback?.appDir ? local : local.fallback ?? local
      if (failed.has(selection.appDir)) throw new Error(`回退后仍选中了启动失败的版本 ${selection.version}。`)
      console.error(`尝试使用工作台 ${selection.version}。`)
    }
  } catch (error) {
    throw new Error(`${error.message}\n服务日志：${logFile}`, { cause: error })
  } finally {
    await log.close()
  }
}

async function startServer() {
  checkStorage()
  // A separate per-port SQLite lock is released by the OS even if this CLI
  // exits during a build. It never locks the workspace database.
  await mkdir(dirname(controlFile), { recursive: true, mode: 0o700 })
  const { DatabaseSync } = await import('node:sqlite')
  const lock = new DatabaseSync(join(dirname(controlFile), `desk-${port}.start.sqlite`))
  try {
    for (;;) {
      try {
        lock.exec('BEGIN IMMEDIATE')
        break
      } catch (error) {
        if (error.errcode !== 5) throw error // SQLITE_BUSY
        const service = await probe()
        if (service) return service
        await delay(125)
      }
    }
    return await probe() || await launchCold()
  } finally {
    lock.close()
  }
}

function launchBrowser(command, args) {
  return new Promise((accept, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      accept()
    })
  })
}

async function openBrowser(appWindow) {
  try {
    if (process.platform === 'win32') {
      if (appWindow) {
        const roots = new Set([process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA])
        for (const browser of ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']) {
          for (const root of roots) {
            if (!root) continue
            try {
              await launchBrowser(join(root, browser), [`--app=${address}`])
              return
            } catch (error) {
              if (error.code !== 'ENOENT') throw error
            }
          }
        }
      }
      await launchBrowser('rundll32.exe', ['url.dll,FileProtocolHandler', address])
    } else {
      await launchBrowser(process.platform === 'darwin' ? 'open' : 'xdg-open', [address])
    }
  } catch (error) {
    throw new Error(`无法启动浏览器（${error.message}），请手动打开 ${address}。`)
  }
}

async function readControl(service, command) {
  let binding
  try {
    binding = await readFile(controlFile, 'utf8')
  } catch (error) {
    // Source checkouts previously kept the running instance's binding beside SQLite.
    if (error.code !== 'ENOENT' || installed) throw new Error(`无法读取工作台控制凭据，请检查 ${controlFile}`)
    binding = await readFile(join(directory, `desk-${port}.control.json`), 'utf8')
  }
  const control = JSON.parse(binding)
  if (control?.pid !== service.pid || typeof control.token !== 'string' || !control.token.trim()) {
    throw new Error(`控制凭据与当前工作台不匹配，请检查 ${controlFile}`)
  }
  if (installed || service.controlId !== undefined) {
    if (control.port !== port || control.startedAt !== service.startedAt ||
        typeof control.workspace !== 'string' || !isAbsolute(control.workspace) ||
        typeof control.database !== 'string' || !isAbsolute(control.database) ||
        controlFingerprint(control) !== service.controlId) {
      throw new Error(`控制文件与端口 ${port} 的服务不匹配：${controlFile}`)
    }
    const checkWorkspace = command === 'start' || process.env.CREATOR_DESK_WORKSPACE
    const checkDatabase = command === 'start' || process.env.CREATOR_DESK_DB
    if ((checkWorkspace && relative(workspace, control.workspace)) || (checkDatabase && relative(database, control.database))) {
      throw new Error(`端口 ${port} 已绑定其他工作区或数据库。工作区：${control.workspace}；数据库：${control.database}`)
    }
  }
  return control
}

async function stopServer(service, control) {
  const { status, body } = await serviceRequest('/api/service/stop', { token: control.token })
  if (status < 200 || status >= 300 || body?.ok !== true) {
    throw new Error(`停止请求被拒绝（HTTP ${status}）：${body?.error || '无有效确认'}`)
  }
  const deadline = Date.now() + 10000
  do {
    let current
    try { current = await probe() }
    catch (error) {
      // A final probe can reach the listening socket just before shutdown closes it.
      if (error.cause?.code !== 'ECONNRESET') throw error
      await delay(125)
      continue
    }
    if (!current || current.pid !== service.pid || current.startedAt !== service.startedAt) {
      console.log(`工作台已停止（PID ${service.pid}）。`)
      return
    }
    await delay(125)
  } while (Date.now() < deadline)
  throw new Error(`工作台已接受停止请求，仍在等待 PID ${service.pid} 退出。服务日志：${join(dirname(control.database ?? database), `desk-${port}.log`)}`)
}

async function main([command = 'start', ...args]) {
  if ((command === '--help' || command === '-h') && !args.length) return console.log(help)
  if (command === '--version' && !args.length) {
    const { getUpdateInfo } = await import('./auto-update.mjs')
    const { version, bootstrapVersion } = await getUpdateInfo()
    return console.log(version + (version === bootstrapVersion ? '' : `（启动器 ${bootstrapVersion}）`))
  }
  const [option] = args
  if (!['start', 'open', 'status', 'stop', 'check-update'].includes(command) || (args.length > 0 &&
      (command !== 'start' || args.length !== 1 || !['--no-open', '--app'].includes(option)))) {
    throw new Error('命令或参数无效。运行 creator-desk --help 查看用法。')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('CREATOR_DESK_PORT 必须是 1 到 65535 的整数。')
  if (command === 'check-update') {
    const { checkUpdate } = await import('./auto-update.mjs')
    const info = await checkUpdate()
    console.log(`启动器 ${info.bootstrapVersion}  下次冷启动的本地版本 ${info.version}  最新稳定版 ${info.latestVersion ?? '未知'}`)
    if (!info.installed) console.log('当前为源码部署，请按源码部署方式更新。')
    if (info.message) console.log(info.message)
  }
  let service = await probe()
  if (!service && command === 'start') service = await startServer()
  if (!service) {
    const stopped = `工作台未运行（${address}）。`
    if (command === 'open') throw new Error(stopped)
    return console.log(stopped)
  }
  if (service === legacyService) {
    if (command === 'check-update') return console.log(`当前运行旧版工作台（版本未知）  ${address}`)
    if (installed) throw new Error(`端口 ${port} 上的旧版工作台缺少工作区绑定，请使用原启动入口。`)
    if (command === 'stop') throw new Error('旧版工作台缺少停止接口。请等 Agent 任务完成后，从原启动入口关闭。')
    console.log(`旧版工作台已运行  ${address}`)
  } else {
    if (!service.managed && (command === 'stop' || installed)) throw new Error(`工作台 PID ${service.pid} 缺少控制凭据。`)
    const control = (installed || service.controlId !== undefined || command === 'stop') ? await readControl(service, command) : null
    if (command === 'stop') return stopServer(service, control)
    console.log(`工作台正在运行  ${address}  版本 ${service.version ?? '未知'}  PID ${service.pid}  活动任务 ${service.activeTasks}  启动时间 ${service.startedAt}  受控 ${service.managed ? '是' : '否'}`)
  }
  if (command === 'open' || (command === 'start' && option !== '--no-open')) await openBrowser(option === '--app')
}

main(process.argv.slice(2)).catch(error => {
  console.error(`自媒体工作台：${error.message}`)
  process.exitCode = 1
})
