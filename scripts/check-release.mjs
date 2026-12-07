import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
assert.equal(lock.packages[''].version, manifest.version, 'package-lock.json 版本不一致')
assert(process.env.npm_execpath, '请用 npm run release:check 运行')
const temporary = await mkdtemp(join(tmpdir(), 'creator-desk-check-'))
const prefix = join(temporary, 'prefix')
const workspace = join(temporary, 'workspace')
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', CREATOR_DESK_WORKSPACE: workspace,
  CREATOR_DESK_AUTO_UPDATE: '0', CREATOR_DESK_DB: join(workspace, '自媒体工作台', 'data', 'desk.sqlite'), CREATOR_DESK_CACHE_DIR: join(temporary, 'cache') }
const run = (args, cwd = root) => execFileSync(process.execPath, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const npm = args => run([process.env.npm_execpath, ...args])

// Use an unused loopback port so this check never starts or stops the user's desk.
async function freePort() {
  const probe = createServer()
  await new Promise((ok, fail) => probe.once('error', fail).listen(0, '127.0.0.1', ok))
  const port = probe.address().port
  await new Promise((ok, fail) => probe.close(error => error ? fail(error) : ok()))
  return port
}

try {
  const [pack] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', temporary]))
  const expected = ['package.json', 'README.md', ...manifest.files].sort()
  assert.deepEqual(pack.files.map(f => f.path).sort(), expected, '发布包文件与公开清单不符')
  for (const { path } of pack.files) {
    assert(!/(^|\/)(?:data|dist|node_modules|\.next|receipts|\.pi|\.env(?:\.[^/]*)?|\.npmrc)(\/|$)|\.(?:sqlite(?:-wal|-shm)?|db|mp4|mov|gif|log|pem|key|tgz)$/i.test(path), `发布包含本地数据或凭据文件：${path}`)
    if (/\.(?:m?js|jsx|json|md|ps1|cmd|html|css)$/i.test(path)) {
      const source = await readFile(join(root, path), 'utf8')
      assert(!/(?:gh[pousr]_[a-zA-Z0-9]{25,}|github_pat_\w{25,}|npm_[a-zA-Z0-9]{25,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/.test(source), `公开文件中出现凭据特征：${path}`)
    }
  }
  const artifact = join(temporary, pack.filename)
  const digest = createHash('sha512').update(await readFile(artifact)).digest('base64')
  assert.equal(pack.integrity, `sha512-${digest}`)
  npm(['install', '--global', '--prefix', prefix, '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org/', artifact])
  const modules = npm(['root', '--global', '--prefix', prefix]).trim()
  const cli = join(modules, manifest.name, 'desk.mjs')
  await mkdir(workspace, { recursive: true })
  env.CREATOR_DESK_PORT = String(await freePort())
  const address = `http://127.0.0.1:${env.CREATOR_DESK_PORT}`
  env.CREATOR_DESK_URL = address
  const desk = (...args) => run([cli, ...args], workspace)
  assert(desk('--help').includes('creator-desk start'))
  desk('start', '--no-open')
  try {
    for (const path of ['/', '/api/catalog', '/api/sticker-sync', '/api/traffic-sync', '/api/update']) {
      const res = await fetch(address + path, { signal: AbortSignal.timeout(10_000) })
      assert.equal(res.status, 200, path)
      if (path === '/api/traffic-sync') {
        const traffic = await res.json()
        assert.equal(traffic.status, 'idle')
        assert.deepEqual(traffic.eligible, [])
      }
      if (path === '/api/update') {
        const update = await res.json()
        assert.equal(update.currentVersion, manifest.version)
        assert.equal(update.installed, true)
        assert.equal(update.enabled, false)
      }
      if (path === '/api/catalog') {
        const catalog = await res.json()
        assert.equal(catalog.works.length, 0)
        assert.equal(resolve(catalog.workspace), workspace)
      }
    }
  } finally {
    desk('stop')
  }
  const output = join(root, 'dist', pack.filename)
  await mkdir(join(root, 'dist'), { recursive: true })
  const staged = `${output}.${process.pid}.tmp`
  try {
    await copyFile(artifact, staged)
    await rename(staged, output)
  } finally {
    await rm(staged, { force: true })
  }
  console.log(`${manifest.name}@${manifest.version} 安装与启动验证通过\n${output}\n${pack.integrity}`)
} finally {
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
}
