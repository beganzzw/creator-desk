/**
 * Installed bootstrap API. After a cold-start service probe, await
 * resolveLaunchUpdate({ check = true, automatic = true } = {}) and launch
 * appDir/server.mjs with the bootstrap's workspace, DB, port and cache env.
 * CREATOR_DESK_AUTO_UPDATE=0, automatic:false or check:false selects locally.
 * Automatic metadata checks have a rolling 24h interval. Returns
 * {appDir, version, fallback?: {appDir, version}, latestVersion?, message?}.
 * await markLaunchSuccess(appDir) after a successful service probe, or await
 * rejectLaunchUpdate(appDir) after start failure (24h cooldown), then resolve
 * with check:false to retry a working version. Only bootstrap marks launches.
 * await getUpdateInfo() reads only local status. await checkUpdate() forces a
 * metadata-only check (also available in source checkouts). Both return
 * {appDir, version, latestVersion?, message?,
 * installed, automaticEnabled, bootstrapVersion, lastCheck} (ISO time or null).
 * In a cached service set CREATOR_DESK_BOOTSTRAP to the physical launcher app
 * for status/check scope only. It never grants staging or launch authority.
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { frontendCache } from './scripts/prepare-release.mjs'
import { app } from './runtime-paths.mjs'

const run = promisify(execFile)
const registry = 'https://registry.npmjs.org/'
const pkg = 'creator-desk'
const day = 24 * 60 * 60 * 1000
const automaticEnabled = () => process.env.CREATOR_DESK_AUTO_UPDATE !== '0'
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const readJSON = async path => JSON.parse(await readFile(path, 'utf8'))
const manifest = dir => readJSON(join(dir, 'package.json'))
const runtime = `${process.platform}-${process.arch}-${process.version}`
const safeVersion = v => typeof v === 'string' && v.length <= 64 && stable.test(v)
const integrityPattern = /^sha512-[A-Za-z0-9+/]{86}==$/

// Cached releases are stable. The bootstrap can also be a local prerelease.
function compare(a, b) {
  const parts = v => v.split(/[+-]/, 1)[0].split('.').map(BigInt)
  const left = parts(a), right = parts(b)
  for (let i = 0; i < 3; ++i) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1
  }
  return Number(b.split('+')[0].includes('-')) - Number(a.split('+')[0].includes('-'))
}

async function optionalJSON(path) {
  try { return await readJSON(path) } catch { return null }
}

async function save(path, data) {
  const tmp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
    await rename(tmp, path)
  } finally { await rm(tmp, { force: true }) }
}

function scopeRoot(bootstrap) {
  const key = process.platform === 'win32' ? bootstrap.toLowerCase() : bootstrap
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 32)
  return join(frontendCache, 'launch-updates', hash)
}

async function context() {
  const local = await manifest(app)
  const ctx = { boot: { appDir: app, version: local.version }, installed: false, launcher: false, root: scopeRoot(app) }
  if (basename(dirname(app)).toLowerCase() !== 'node_modules' || basename(app) !== pkg || local.name !== pkg) return ctx
  const slot = dirname(dirname(app))
  const cached = basename(slot).startsWith('stage-') && basename(dirname(dirname(dirname(slot)))) === 'launch-updates'
  let bootstrap = app
  if (cached) {
    if (!process.env.CREATOR_DESK_BOOTSTRAP) return ctx
    bootstrap = await realpath(process.env.CREATOR_DESK_BOOTSTRAP).catch(() => '')
    const expectedSlots = bootstrap && await realpath(join(scopeRoot(bootstrap), runtime)).catch(() => '')
    if (!expectedSlots || relative(dirname(slot), expectedSlots) ||
        basename(bootstrap) !== pkg || basename(dirname(bootstrap)).toLowerCase() !== 'node_modules') return ctx
  }
  const bootPackage = cached ? await manifest(bootstrap) : local
  if (bootPackage.name !== pkg || !safeVersion(bootPackage.version.split(/[+-]/, 1)[0])) return ctx
  const root = scopeRoot(bootstrap)
  return { boot: { appDir: bootstrap, version: bootPackage.version }, installed: true, launcher: !cached, root, slots: join(root, runtime) }
}

const metadataPath = ctx => join(ctx.root, 'latest.json')
const cooldownPath = (ctx, version, kind) => join(ctx.slots, `${kind}-${version}.json`)
async function cooldown(ctx, version, kind) {
  const record = await optionalJSON(cooldownPath(ctx, version, kind))
  return record?.until > Date.now() ? record.message : undefined
}

async function candidate(ctx, name) {
  const slot = join(ctx.slots, name)
  const ready = await optionalJSON(join(slot, 'ready.json'))
  if (!safeVersion(ready?.version) || compare(ready.version, ctx.boot.version) <= 0) return
  const appDir = join(slot, 'node_modules', pkg)
  try {
    const data = await manifest(appDir)
    if (data.name !== pkg || data.version !== ready.version) return
    await Promise.all([access(join(appDir, 'server.mjs')), access(join(ready.frontend, '.next', 'BUILD_ID'))])
    return { appDir, version: ready.version, working: !!await optionalJSON(join(slot, 'working.json')),
      rejected: await cooldown(ctx, ready.version, 'rejected') }
  } catch { /* Incomplete or removed cache. */ }
}

async function selection(ctx, meta, message) {
  const result = { ...ctx.boot, installed: ctx.installed, bootstrapVersion: ctx.boot.version,
    automaticEnabled: ctx.installed && automaticEnabled(), lastCheck: meta?.lastCheck ?? null }
  if (safeVersion(meta?.latestVersion)) result.latestVersion = meta.latestVersion
  if (!ctx.installed) {
    if (message ?? meta?.message) result.message = message ?? meta.message
    return result
  }
  const names = await readdir(ctx.slots).catch(() => [])
  const entries = await Promise.all(names.filter(name => name.startsWith('stage-')).map(name => candidate(ctx, name)))
  const sorted = entries.filter(Boolean).sort((a, b) => compare(b.version, a.version) || Number(b.working) - Number(a.working))
  const working = sorted.filter(item => item.working && !item.rejected)
  const best = sorted[0]?.rejected || !result.automaticEnabled || meta?.message ? working[0] : sorted[0]
  if (best) {
    const fallback = working.find(item => compare(item.version, best.version) < 0) ?? ctx.boot
    Object.assign(result, { appDir: best.appDir, version: best.version, fallback: { appDir: fallback.appDir, version: fallback.version } })
  }
  message ??= meta?.message ?? sorted[0]?.rejected
  if (!message && result.latestVersion && compare(result.latestVersion, result.version) > 0) {
    message = await cooldown(ctx, result.latestVersion, 'stage-failed')
  }
  if (message) result.message = message
  return result
}

async function snapshot(ctx) {
  return optionalJSON(metadataPath(ctx))
}

export async function getUpdateInfo() {
  const ctx = await context()
  return selection(ctx, await snapshot(ctx))
}

async function download(url, maxBytes, timeout) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(timeout) })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`npm registry HTTP ${response.status}`)
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw new Error('npm 响应超出大小限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

const tarball = v => `${registry}${pkg}/-/${pkg}-${v}.tgz`
async function metadata(ctx, force) {
  const recent = meta => Date.now() - Date.parse(meta?.lastCheck) < day
  let previous = await snapshot(ctx)
  if (!force && recent(previous)) return previous
  await mkdir(ctx.root, { recursive: true, mode: 0o700 })
  const lock = join(ctx.root, 'checking')
  // The registry request has a 6s deadline. Recover abandoned checks after 1min.
  try { await mkdir(lock, { mode: 0o700 }) } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const info = await stat(lock).catch(() => null)
    if (!info || Date.now() - info.mtimeMs <= 60000) return previous
    await rm(lock, { recursive: true, force: true })
    try { await mkdir(lock, { mode: 0o700 }) } catch (again) {
      if (again.code === 'EEXIST') return previous
      throw again
    }
  }
  try {
    previous = await snapshot(ctx)
    if (!force && recent(previous)) return previous
    const lastCheck = new Date().toISOString()
    let next
    try {
      const data = JSON.parse(await download(`${registry}${pkg}/latest`, 1024 * 1024, 6000))
      if (data.name !== pkg || !safeVersion(data.version) || data.dist?.tarball !== tarball(data.version) ||
          !integrityPattern.test(data.dist?.integrity)) throw new Error('npm latest 元数据校验失败')
      next = { lastCheck, latestVersion: data.version, integrity: data.dist.integrity }
    } catch (error) {
      next = { lastCheck, latestVersion: previous?.latestVersion, message: `无法检查更新：${error.message}` }
    }
    await save(metadataPath(ctx), next)
    return next
  } finally { await rm(lock, { recursive: true, force: true }) }
}

export async function checkUpdate() {
  const ctx = await context()
  try { return await selection(ctx, await metadata(ctx, true)) } catch (error) {
    return selection(ctx, await snapshot(ctx), `无法检查更新：${error.message}`)
  }
}

async function npmCli() {
  // Standard Node distributions bundle npm. Distro packages can symlink bin/npm.
  const bin = dirname(await realpath(process.execPath))
  const paths = [join(bin, 'node_modules/npm/bin/npm-cli.js'), join(bin, '../lib/node_modules/npm/bin/npm-cli.js')]
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    paths.push(process.platform === 'win32' ? join(dir, 'node_modules/npm/bin/npm-cli.js') : join(dir, 'npm'))
  }
  for (const path of paths) {
    const cli = await realpath(path).catch(() => '')
    if (basename(cli) === 'npm-cli.js') return cli
  }
  throw new Error('找不到本机 npm-cli.js')
}

async function stage(ctx, { latestVersion: version, integrity }) {
  if (!safeVersion(version) || !integrityPattern.test(integrity)) throw new Error('更新摘要无效')
  await mkdir(ctx.slots, { recursive: true, mode: 0o700 })
  const slot = await mkdtemp(join(ctx.slots, 'stage-'))
  try {
    const bytes = await download(tarball(version), 64 * 1024 * 1024, 20000)
    if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== integrity) throw new Error('更新包 SHA-512 不匹配')
    const artifact = join(slot, 'candidate.tgz')
    await writeFile(artifact, bytes, { mode: 0o600 })
    await save(join(slot, 'package.json'), { private: true })
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^npm_config_|^node_options$/i.test(key)))
    const args = [await npmCli(), 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier',
      '--no-package-lock', '--engine-strict', '--include=optional', '--fetch-retries=0', '--fetch-timeout=15000',
      '--allow-remote=none', '--allow-git=none', '--allow-directory=none', '--allow-file=root',
      `--registry=${registry}`, `--userconfig=${join(slot, 'user.npmrc')}`, `--globalconfig=${join(slot, 'global.npmrc')}`,
      `--cache=${join(ctx.root, 'npm-cache')}`, '--prefix', slot, artifact]
    try { await run(process.execPath, args, { cwd: slot, env, timeout: 120000, windowsHide: true }) } catch (error) {
      throw new Error(`更新依赖安装失败 (${error.code ?? error.signal})`)
    }
    await rm(artifact)
    const appDir = join(slot, 'node_modules', pkg)
    const data = await manifest(appDir)
    if (data.name !== pkg || data.version !== version) throw new Error('已安装的包名或版本不匹配')
    await access(join(appDir, 'server.mjs'))
    const { ensureFrontend } = await import(pathToFileURL(join(appDir, 'scripts/prepare-release.mjs')).href)
    const frontend = await ensureFrontend(appDir)
    await access(join(frontend, '.next', 'BUILD_ID'))
    // The build contains absolute dependency links. Its slot stays put. Atomic
    // publication of ready.json makes the entire finished slot selectable at once.
    await save(join(slot, 'ready.json'), { version, frontend })
  } catch (error) {
    await rm(slot, { recursive: true, force: true, maxRetries: 3 })
    throw error
  }
}

async function setCooldown(ctx, version, kind, message) {
  await save(cooldownPath(ctx, version, kind), { until: Date.now() + day, message })
}

export async function resolveLaunchUpdate({ check = true, automatic = true } = {}) {
  const ctx = await context()
  let meta = await snapshot(ctx)
  if (!ctx.launcher || !check || !automatic || !automaticEnabled()) return selection(ctx, meta)
  try {
    meta = await metadata(ctx, false)
    const current = await selection(ctx, meta)
    if (!safeVersion(meta?.latestVersion) || !meta.integrity || compare(meta.latestVersion, current.version) <= 0 ||
        await cooldown(ctx, meta.latestVersion, 'stage-failed') || await cooldown(ctx, meta.latestVersion, 'rejected')) return current
    try { await stage(ctx, meta) } catch (error) {
      const message = `无法准备 ${meta.latestVersion}：${error.message}`
      await setCooldown(ctx, meta.latestVersion, 'stage-failed', message).catch(() => {})
      return selection(ctx, meta, message)
    }
    // A different starter may have published a higher version during the build.
    return await selection(ctx, await snapshot(ctx))
  } catch (error) { return selection(ctx, meta, `无法更新：${error.message}`) }
}

async function recordLaunch(appDir, failed) {
  const ctx = await context()
  if (!ctx.launcher || appDir === ctx.boot.appDir) return
  const slot = dirname(dirname(resolve(appDir)))
  if (dirname(slot) !== ctx.slots || !basename(slot).startsWith('stage-') || join(slot, 'node_modules', pkg) !== appDir) return
  const ready = await optionalJSON(join(slot, 'ready.json'))
  if (!safeVersion(ready?.version)) return
  if (failed) await setCooldown(ctx, ready.version, 'rejected', `${ready.version} 启动失败，24 小时后重试`)
  else await save(join(slot, 'working.json'), { at: new Date().toISOString() })
}

export const markLaunchSuccess = appDir => recordLaunch(appDir, false)
export const rejectLaunchUpdate = appDir => recordLaunch(appDir, true)
