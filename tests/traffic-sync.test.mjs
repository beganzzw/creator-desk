import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { createTrafficSync } from '../traffic-sync.mjs'

const hour = 3_600_000
const startTime = Date.parse('2026-06-01T08:00:00+08:00')
function work(id, platform, extra = {}) {
  return { id, title: id, channels: { [platform]: { status: 'published', account: 'fixture', publishedAt: '2026-06-01 08:00', ...extra } } }
}
function row(id, title, extra = {}) {
  return { id, title, metrics: { 观看数: 12, 收藏数: null }, units: { 观看数: '次', 收藏数: '次' }, ...extra }
}
function fixture(t, works) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-traffic-test-'))
  const data = { works, snapshots: [] }, connections = [], jobs = []
  let time = startTime, pending
  function connect() {
    const db = new DatabaseSync(join(dir, 'test.sqlite'))
    const service = createTrafficSync({ db, now: () => time, catalog: () => ({ data }), probe(job) {
      jobs.push(job)
      return new Promise(resolve => { pending = resolve })
    } })
    connections.push({ db, service })
    return service
  }
  t.after(() => {
    for (const { db, service } of connections) { service.stop(); db.close() }
    rmSync(dir, { recursive: true, force: true })
  })
  const service = connect()
  async function reply(value) {
    assert.ok(pending, 'a reader must be waiting for this reply')
    pending(value)
    pending = undefined
    await setImmediate()
  }
  return { service, connect, jobs, data, reply, advance(hours) { time += hours * hour },
    start(platform, body = {}) { return service.request({ action: 'start', mode: 'works', platform, account: 'fixture', ...body }) },
    tick() { service.request({ action: 'start' }, true) },
    async ok(rows, extra = {}) { await reply({ status: 'ok', platform: jobs.at(-1).platform, account: 'fixture', rows, complete: true, ...extra }) },
  }
}

test('account partial pages and failed identity checks preserve the latest full inventory and original metrics', async t => {
  const f = fixture(t, [work('registered', 'xhs', { platformWorkId: 'native' })])
  const scan = () => f.start('xhs', { mode: 'account' })
  const saved = () => f.service.state().accounts[0]
  scan()
  await f.ok([row('native', '平台标题', { approximateMetrics: ['观看数'] }), row('outside', '平台独有')], { accountId: 'A' })
  assert.deepEqual(saved().items.map(i => i.workId), ['registered', null])
  assert.equal(saved().history[0].workCount, 2)
  assert.deepEqual(saved().metrics, { 作品合计观看数: 24 })
  assert.deepEqual(saved().history[0].metrics, saved().metrics)
  assert.deepEqual(saved().history[0].units, { 作品合计观看数: '次' })
  assert.deepEqual(saved().history[0].approximateMetrics, ['作品合计观看数'])
  f.advance(1)
  scan()
  await f.ok([row('outside', '平台独有')], { accountId: 'A', complete: false })
  assert.equal(saved().items.length, 2)
  assert.equal(saved().partial.items.length, 1)
  assert.equal(saved().partial.metrics, undefined)
  assert.deepEqual(saved().metrics, { 作品合计观看数: 24 })
  for (const identity of [{ account: 'different' }, { accountId: 'B' }, {}]) {
    scan()
    await f.ok([], identity)
    assert.equal(f.service.state().status, 'failed')
    assert.equal(saved().items.length, 2)
  }
  const [snap] = f.service.mergeSnapshots(f.data)
  assert.deepEqual(snap.metrics, { 观看数: 12, 收藏数: null })
  assert.equal(snap.units['观看数'], '次')
  assert.equal(snap.capturedAt, '2026-06-01 08:00:00.000')
  scan()
  await f.ok([row('1', 'a'), row('2', 'b', { units: { 观看数: '人' } })], { accountId: 'A' })
  assert.equal(saved().metrics, undefined)
  scan()
  await f.ok([], { accountId: 'A' })
  assert.equal(saved().history[0].metrics, undefined)
  scan()
  await f.ok([row('1', 'a')], { accountId: 'A', metrics: { 账号观看人数: 8 }, units: { 账号观看人数: '人' } })
  assert.deepEqual(saved().history[0].metrics, { 账号观看人数: 8 })
})

test('account sweeps and new posts share due time fairly, persist cadence and suspend unattended login', async t => {
  const f = fixture(t, [work('post', 'xhs', { platformWorkId: 'native' })])
  const state = () => f.service.state()
  f.tick()
  assert.equal(f.jobs.length, 0)
  f.start('xhs', { mode: 'account' })
  await f.ok([row('native', 'post')])
  f.start('douyin', { mode: 'account' })
  await f.ok([], { complete: false })
  assert.equal(state().accounts.find(a => a.platform === 'douyin').schedule, null)
  f.service.request({ action: 'settings', autoTrack: true })
  f.tick()
  assert.equal(f.jobs.at(-1).interactive, false)
  await f.ok([row('native', 'post')])
  assert.equal(state().schedule[0].nextAt, '2026-06-01 14:00:00.000')
  f.advance(73)
  f.tick()
  assert.equal(f.jobs.at(-1).mode, 'account')
  await f.ok([row('native', 'post')])
  f.tick()
  assert.equal(f.jobs.at(-1).mode, 'works')
  await f.ok([row('native', 'post')])
  assert.equal(f.connect().state().schedule[0].nextAt, '2026-06-05 09:00:00.000')
  assert.equal(state().accounts.find(a => a.platform === 'xhs').history.length, 2)
  const count = f.jobs.length
  f.tick()
  assert.equal(f.jobs.length, count)
  f.advance(24)
  f.tick()
  await f.reply({ status: 'login_required' })
  f.advance(24)
  f.tick()
  assert.equal(f.jobs.length, count + 1)
  assert.equal(state().schedule[0].needsLogin, true)
  assert.equal(state().accounts.find(a => a.platform === 'xhs').schedule.nextAt, null)
  f.advance(30 * 24)
  assert.equal(state().schedule.length, 0)
})

test('WeChat identifies an article by its full query tuple or short link, keeping both namespaces distinct', async t => {
  const url = 'https://mp.weixin.qq.com/s?__biz=Fixture&mid=123&idx=2'
  const f = fixture(t, [work('article', 'wechat', { url })])
  async function check(remote, title, complete, expected) {
    f.start('wechat')
    assert.equal(f.jobs.at(-1).works[0].id, undefined)
    await f.ok([row(null, title, { url: remote })], { complete })
    assert.equal(f.service.state().task.report.matched, expected)
  }
  await check('https://mp.weixin.qq.com/s?idx=2&mid=123&__biz=Fixture&scene=1', 'renamed', false, 1)
  await check(url.replace('idx=2', 'idx=3'), 'article', true, 0)
  await check('https://mp.weixin.qq.com/s/short', 'article', true, 1)
  await check('https://mp.weixin.qq.com/s/another', 'article', true, 0)
})

test('competing clients cannot replace an active or waiting task, and stale catalog bindings cannot commit', async t => {
  const post = work('post', 'douyin', { account: '', platformWorkId: 'native' })
  const f = fixture(t, [post]), other = f.connect()
  assert.equal(f.start('douyin', { account: '' }).errorStatus, 400)
  const { task } = f.start('douyin')
  const start = { action: 'start', mode: 'works', platform: 'douyin', account: 'fixture' }
  assert.equal(other.active(), true)
  assert.equal(other.request(start).errorStatus, 409)
  await f.reply({ status: 'awaiting_login', taskSpaceId: 7, pageLabel: 'p1' })
  assert.equal(other.active(), false)
  assert.equal(other.request(start).errorStatus, 409)
  assert.equal(other.request({ action: 'resume', taskId: 'stale' }).errorStatus, 409)
  other.request({ action: 'resume', taskId: task.id })
  assert.equal(f.jobs.at(-1).taskSpaceId, 7)
  assert.equal(f.jobs.at(-1).pageLabel, 'p1')
  post.channels.douyin.account = 'changed'
  await f.ok([row('native', 'post')])
  assert.equal(other.state().task.report.matched, 0)
  assert.deepEqual(other.mergeSnapshots(f.data), [])
})
