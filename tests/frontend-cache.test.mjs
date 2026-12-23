import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pruneFrontendCache, reserveFrontend } from '../scripts/frontend-cache.mjs'

const now = Date.now()
const old = new Date(now - 3 * 24 * 60 * 60_000)

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'desk-frontend-prune-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const frontend = join(root, 'frontend')
  const control = join(root, 'control')
  mkdirSync(control)
  function write(path, data = '') {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, data)
  }
  function build(key, { ready = true, time = old } = {}) {
    const project = join(frontend, key.repeat(24), 'build-AbCd01')
    mkdirSync(project, { recursive: true })
    if (ready) {
      write(join(project, '.next', 'BUILD_ID'), 'test')
      write(join(project, '.ready'))
      utimesSync(join(project, '.ready'), time, time)
    }
    utimesSync(project, time, time)
    return project
  }
  return { root, frontend, control, build, write }
}

test('removes old completed and abandoned builds while preserving fallback, live leases, staged updates and recent builds', async t => {
  const { root, frontend, control, build, write } = fixture(t)
  const obsolete = build('a')
  const aborted = build('b', { ready: false })
  const current = build('c')
  const preparing = build('d', { ready: false })
  const fallback = build('e', { time: new Date(Number(old) + 60_000) })
  const staged = build('f')
  const recent = build('0', { ready: false, time: new Date(now) })
  const sqlite = join(build('1'), 'data', 'desk.sqlite')
  write(sqlite, 'workspace data')
  const outside = join(root, 'outside')
  write(join(outside, 'data.txt'), 'outside cache')
  symlinkSync(outside, join(dirname(obsolete), 'build-Symlnk'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(reserveFrontend(frontend, 'c'.repeat(24)).project, current)
  write(join(preparing, `.pid-${process.pid}`))
  write(join(root, 'launch-updates', 'e'.repeat(32), 'runtime', 'stage-example', 'ready.json'), JSON.stringify({ frontend: staged }))
  write(join(obsolete, '.pid-2147483647'))
  assert.equal(await pruneFrontendCache(root, control, [sqlite], now), 2)
  for (const path of [current, preparing, fallback, staged, recent, sqlite, outside, join(dirname(obsolete), 'build-Symlnk')]) assert.ok(existsSync(path), path)
  for (const path of [obsolete, aborted, dirname(aborted)]) assert.ok(!existsSync(path), path)
  assert.equal(await pruneFrontendCache(root, control, [sqlite], now), 0)
})

test('defers cleanup while an older service without cache leases is running', async t => {
  const { root, control, build, write } = fixture(t)
  const obsolete = build('a')
  build('b', { time: new Date(Number(old) + 60_000) })
  const binding = join(control, 'desk-8789.control.json')
  write(binding, JSON.stringify({ pid: process.pid }))
  assert.equal(await pruneFrontendCache(root, control, [], now), 0)
  assert.ok(existsSync(obsolete))
  write(binding, JSON.stringify({ pid: process.pid, frontendCacheManaged: true }))
  assert.equal(await pruneFrontendCache(root, control, [], now), 1)
})

test('a stale checkout BUILD_ID cannot skip reading current frontend inputs', async t => {
  const app = mkdtempSync(join(tmpdir(), 'desk-checkout-'))
  t.after(() => rmSync(app, { recursive:true, force:true }))
  mkdirSync(join(app,'.next'))
  writeFileSync(join(app,'.next','BUILD_ID'),'previous')
  writeFileSync(join(app,'package.json'),JSON.stringify({files:['ui/current.jsx'],dependencies:{}}))
  const { ensureFrontend } = await import('../scripts/prepare-release.mjs')
  await assert.rejects(ensureFrontend(app), e => e.code === 'ENOENT' && e.path === join(app,'ui/current.jsx'))
})
