import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
function fixture(t, works, savedState) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-traffic-test-'))
  const data = { works, snapshots: [] }, connections = [], jobs = []
  const supplementalJobs = []
  const pending = new Map()
  let time = startTime
  function connect() {
    const db = new DatabaseSync(join(dir, 'test.sqlite'))
    const service = createTrafficSync({ db, now: () => time, catalog: () => ({ data }), probe(job) {
      if (job.mode === 'followers') {
        supplementalJobs.push(job)
        return Promise.resolve({ status: 'ok', platform: job.platform, account: job.account, rows: [], complete: true,
          follower: { account: job.account, total: 0, capturedAt: new Date(time).toISOString(), source: 'fixture account dashboard' } })
      }
      jobs.push(job)
      return new Promise(resolve => pending.set(job, resolve))
    } })
    connections.push({ db, service })
    return service
  }
  t.after(() => {
    for (const { db, service } of connections) { service.stop(); db.close() }
    rmSync(dir, { recursive: true, force: true })
  })
  const service = connect()
  if (savedState) connections[0].db.prepare('INSERT INTO traffic_state(id, payload) VALUES(1, ?)').run(JSON.stringify(savedState))
  async function reply(value, job = jobs.at(-1)) {
    assert.ok(pending.has(job), 'a reader must be waiting for this reply')
    pending.get(job)(value)
    pending.delete(job)
    await setImmediate()
  }
  return { service, connect, db: connections[0].db, jobs, supplementalJobs, data, reply, advance(hours) { time += hours * hour },
    start(platform, body = {}) { return service.request({ action: 'start', mode: 'works', platform, account: 'fixture', ...body }) },
    startAll(mode) { return service.request({ action: 'start', scope: 'all', mode }) },
    tick() { service.request({ action: 'start' }, true) },
    async ok(rows, extra = {}) {
      const { platform, account } = jobs.at(-1)
      await reply({ status: 'ok', platform, account, rows, complete: true, ...extra })
    },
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

test('verified account observations survive work-only failures and reject identity mismatches independently', async t => {
  const f = fixture(t, [work('post', 'xhs', { platformWorkId: 'id' })])
  const follower = { account: 'fixture', accountId: 'A', capturedAt: new Date(startTime).toISOString(), source: 'account surface', total: 0 }
  f.start('xhs')
  await f.reply({ status: 'error', reason: 'list_unverified', platform: 'xhs', account: 'fixture', follower })
  assert.equal(f.service.state().status, 'failed')
  assert.equal(f.service.followerSnapshots()[0].total, 0)
  f.start('xhs')
  await f.ok([row('id', 'post')], { accountId: 'A', follower: { ...follower, accountId: 'B', total: 100 } })
  assert.equal(f.service.state().task.report.followerError, 'account_mismatch')
  assert.equal(f.service.state().task.report.snapshots, 1)
  f.start('xhs')
  await f.ok([row('id', 'post', { metrics: { 作品涨粉: 100 } })], { accountId: 'A', followerError: 'followers_unavailable' })
  assert.deepEqual(f.service.followerSnapshots().map(p => p.total), [0])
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
  const before = f.jobs.length
  f.tick()
  for (let i = 0; i < 2; i++) {
    assert.equal(f.jobs.length, before + i + 1, 'one tick starts both due reads')
    assert.equal(f.jobs.at(-1).interactive, false)
    await f.ok([row('native', 'post')])
  }
  assert.deepEqual(f.jobs.slice(before).map(job => job.mode), ['account', 'works'])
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

test('each platform switches cadence at 72h and stops at its own 168h deadline', async t => {
  const post = work('video', 'douyin', { platformWorkId: 'dy' })
  post.channels.xhs = { ...post.channels.douyin, platformWorkId: 'xh', publishedAt: '2026-06-07 08:00' }
  const f = fixture(t, [post])
  f.service.request({ action: 'settings', autoTrack: true })
  const scheduleFor = platform => f.service.state().schedule.find(entry => entry.platform === platform)
  assert.equal(scheduleFor('xhs'), undefined)
  for (const hours of [0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66, 72, 96, 120, 144]) {
    assert.equal(Date.parse(scheduleFor('douyin').nextAt.replace(' ', 'T') + '+08:00'), startTime + hours * hour)
    const before = f.jobs.length
    f.tick()
    const duePlatforms = hours === 144 ? ['douyin', 'xhs'] : ['douyin']
    for (let i = 0; i < duePlatforms.length; i++) {
      assert.equal(f.jobs.length, before + i + 1)
      const platform = f.jobs.at(-1).platform
      await f.ok([row(post.channels[platform].platformWorkId, 'video')])
    }
    assert.deepEqual(f.jobs.slice(before).map(job => job.platform).sort(), duePlatforms)
    if (hours < 144) f.advance(hours < 72 ? 6 : 24)
  }
  assert.equal(scheduleFor('douyin').nextAt, null)
  f.advance(24)
  assert.equal(scheduleFor('douyin'), undefined)
  assert.ok(scheduleFor('xhs'))
  f.tick()
  assert.equal(f.jobs.at(-1).platform, 'xhs')
  await f.ok([row('xh', 'video')])
  f.advance(6 * 24)
  assert.deepEqual(f.service.state().schedule, [])
  const history = f.service.mergeSnapshots(f.data).filter(s => s.platform === 'douyin')
  assert.equal(history.length, 16)
  assert.equal(history[0].capturedAt, '2026-06-07 08:00:00.000')
})

test('listed sticker albums continue after day seven and stop at 30 days', async t => {
  const f = fixture(t, [work('album', 'stickers', { status: 'listed', platformWorkId: 'album-id' })])
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(29 * 24)
  f.tick()
  await f.ok([row('album-id', 'album', { metrics: { 累计下载: 56 } })])
  assert.equal(f.service.state().batch.entries.find(e => e.platform === 'stickers').report.snapshots, 1)
  assert.equal(f.service.state().schedule[0].nextAt, null)
  f.advance(24)
  assert.deepEqual(f.service.state().schedule, [])
  f.tick()
  assert.equal(f.jobs.length, 1)
})

test('automatic account completion at expiry keeps old rows and totals while manual sweeps and backfills can add snapshots', async t => {
  const f = fixture(t, [work('old', 'xhs', { platformWorkId: '1' }),
    work('recent', 'xhs', { platformWorkId: '2', publishedAt: '2026-06-07 08:00' })])
  const rows = [row('1', 'old'), row('2', 'recent'), row('3', 'unregistered')]
  f.start('xhs', { mode: 'account' })
  await f.ok([rows[0]])
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(167)
  f.tick()
  assert.equal(f.jobs.at(-1).mode, 'works')
  await f.ok(rows)
  assert.equal(f.jobs.at(-1).mode, 'account')
  f.advance(1)
  await f.ok(rows, { capturedAt: '2026-06-08 07:59:59.999' })
  const state = f.service.state(), account = state.accounts[0]
  const accountEntry = state.batch.entries.find(e => e.mode === 'account')
  assert.equal(accountEntry.report.matched, 2)
  assert.equal(accountEntry.report.snapshots, 1)
  assert.deepEqual(account.items.map(i => i.workId), ['old', 'recent', null])
  assert.equal(account.history[0].metrics['作品合计观看数'], 36)
  assert.equal(account.schedule.nextAt, '2026-06-09 07:00:00.000')
  const oldSnapshots = () => f.service.mergeSnapshots(f.data).filter(s => s.workId === 'old')
  assert.deepEqual(oldSnapshots().map(s => s.capturedAt), ['2026-06-08 07:00:00.000', '2026-06-01 08:00:00.000'])
  f.advance(24)
  f.tick()
  assert.deepEqual(f.jobs.at(-1).works.map(i => i.workId), ['recent'])
  await f.ok([rows[1]])
  assert.equal(f.jobs.at(-1).mode, 'account')
  await f.ok(rows)
  assert.equal(oldSnapshots().length, 2)
  f.advance(1)
  f.start('xhs', { mode: 'account' })
  await f.ok(rows)
  assert.equal(oldSnapshots().length, 3)
  f.advance(1)
  f.start('xhs', { workIds: ['old'] })
  await f.ok([rows[0]])
  assert.equal(oldSnapshots().length, 4)
})

test('automatic work read that finishes at the 168h boundary adds no final snapshot', async t => {
  const f = fixture(t, [work('video', 'xhs', { platformWorkId: 'id' })])
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(167)
  f.tick()
  f.advance(1)
  await f.ok([row('id', 'video')], { capturedAt: '2026-06-08 07:59:59.999' })
  const entry = f.service.state().batch.entries.find(e => e.platform === 'xhs')
  assert.equal(entry.report.matched, 1)
  assert.equal(entry.report.snapshots, 0)
  f.tick()
  assert.equal(f.jobs.length, 1)
  assert.deepEqual(f.service.mergeSnapshots(f.data), [])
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

test('all works group by platform and account and keep the same native ID isolated across accounts', async t => {
  const shared = work('shared', 'douyin', { account: 'A', platformWorkId: 'native' })
  shared.channels.xhs = { ...shared.channels.douyin }
  const f = fixture(t, [shared, work('other', 'xhs', { account: 'B', platformWorkId: 'native' }),
    work('extra', 'xhs', { account: 'A', platformWorkId: 'extra-id' }), work('unknown', 'xhs', { account: '' }),
    work('draft', 'douyin', { status: 'prepared' })])
  const expected = { 'douyin/A': ['shared'], 'xhs/A': ['extra', 'shared'], 'xhs/B': ['other'] }
  const key = ({ platform, account }) => `${platform}/${account}`
  const { batch } = f.startAll('works')
  assert.ok(batch?.id)
  assert.equal(batch.automatic, false)
  assert.equal(batch.status, 'running')
  assert.ok(batch.entries.some(e => e.mode === 'followers' && e.account === 'fixture' && !e.workIds.length))
  const entries = batch.entries.filter(e => e.status !== 'skipped' && e.mode === 'works')
  assert.deepEqual(entries.map(key).sort(), Object.keys(expected))
  assert.deepEqual(entries.map(e => e.status).sort(), ['queued', 'queued', 'running'])
  assert.ok(batch.entries.some(e => e.platform === 'xhs' && e.status === 'skipped' && e.workIds.includes('unknown')))
  assert.ok(batch.entries.some(e => e.platform === 'wechat' && e.status === 'skipped' && !e.workIds.length))
  assert.equal(new Set(entries.map(e => e.id)).size, 3)
  for (let i = 0; i < entries.length; i++) {
    assert.equal(f.jobs.length, i + 1)
    const job = f.jobs[i]
    assert.equal(job.mode, 'works')
    assert.equal(job.interactive, true)
    assert.deepEqual(job.works.map(w => w.workId).sort(), expected[key(job)])
    await f.ok(job.works.map(w => row(w.id, w.title)))
  }
  const finished = f.service.state().batch
  assert.equal(finished.id, batch.id)
  assert.equal(finished.status, 'done')
  for (const entry of entries) {
    const result = finished.entries.find(e => e.id === entry.id)
    assert.equal(result.status, 'done')
    assert.equal(result.report.snapshots, expected[key(entry)].length)
  }
  assert.deepEqual(f.service.mergeSnapshots(f.data).map(s => `${key(s)}/${s.workId}`).sort(),
    ['douyin/A/shared', 'xhs/A/extra', 'xhs/A/shared', 'xhs/B/other'])
})

test('all accounts include prior inventories without registered works and refresh each enrolled account daily', async t => {
  const f = fixture(t, [work('one', 'xhs', { account: 'A' }), work('two', 'xhs', { account: 'B' }),
    work('article', 'wechat', { account: 'C' })])
  f.start('douyin', { mode: 'account', account: 'A' })
  await f.ok([row('old', 'prior inventory')])
  const { batch } = f.service.request({ action: 'start', scope: 'all', mode: 'account',
    accounts: [{ platform: 'bilibili', account: 'first scan' }, { platform: 'xhs', account: 'A' }] })
  const expected = ['bilibili/first scan', 'douyin/A', 'xhs/A', 'xhs/B']
  const keys = entries => entries.map(e => `${e.platform}/${e.account}`).sort()
  assert.deepEqual(keys(batch.entries.filter(e => e.status !== 'skipped' && e.mode === 'account')), expected)
  assert.deepEqual(keys(batch.entries.filter(e => e.mode === 'followers')), ['wechat/C'])
  async function completeInventories(offset, interactive) {
    for (let i = 0; i < expected.length; i++) {
      assert.equal(f.jobs.length, offset + i + 1)
      const job = f.jobs.at(-1)
      assert.equal(job.mode, 'account')
      assert.equal(job.interactive, interactive)
      await f.ok([row('outside', `${job.platform}/${job.account}`)])
    }
    assert.deepEqual(keys(f.jobs.slice(offset)), expected)
  }
  await completeInventories(1, true)
  for (const entry of f.service.state().accounts) {
    assert.equal(entry.items[0].title, `${entry.platform}/${entry.account}`)
    assert.equal(entry.items[0].workId, null)
    assert.equal(entry.schedule.nextAt, '2026-06-02 08:00:00.000')
  }
  // Registered works have aged out. Account inventories remain due without any eligible work.
  f.advance(8 * 24)
  f.service.request({ action: 'settings', autoTrack: true })
  const before = f.jobs.length
  f.tick()
  assert.equal(f.service.state().batch.automatic, true)
  await completeInventories(before, false)
  for (const account of f.service.state().accounts) {
    assert.deepEqual(account.history.map(day => day.date), ['2026-06-09', '2026-06-01'])
    assert.equal(account.schedule.nextAt, '2026-06-10 08:00:00.000')
  }
  f.advance(23)
  f.tick()
  assert.deepEqual(keys(f.service.state().accounts), expected)
  assert.equal(f.jobs.length, before + expected.length)
})

test('one unattended tick isolates a login failure and reads only works inside their platform windows', async t => {
  const fresh = (id, account) => work(id, 'xhs', { account, platformWorkId: id, publishedAt: '2026-06-09 08:00' })
  const f = fixture(t, [fresh('first', 'A'), fresh('second', 'B'), work('expired', 'douyin'),
    work('future', 'xhs', { account: 'B', publishedAt: '2026-06-09 09:00' }),
    work('album', 'stickers', { status: 'listed', platformWorkId: 'album' })])
  f.advance(8 * 24)
  f.service.request({ action: 'settings', autoTrack: true })
  f.tick()
  const seen = []
  for (let i = 0; i < 3; i++) {
    assert.equal(f.jobs.length, i + 1)
    const job = f.jobs[i]
    assert.equal(job.interactive, false)
    assert.equal(job.works.length, 1)
    const id = job.works[0].workId
    seen.push(id)
    if (id === 'first') await f.reply({ status: 'login_required' })
    else await f.ok([row(id, id)])
  }
  assert.deepEqual(seen.sort(), ['album', 'first', 'second'])
  const state = f.service.state()
  assert.equal(state.batch.status, 'partial')
  assert.equal(state.batch.entries.find(e => e.account === 'A').status, 'failed')
  assert.deepEqual(f.service.mergeSnapshots(f.data).map(s => s.workId).sort(), ['album', 'second'])
  assert.equal(state.schedule.find(e => e.workId === 'first').needsLogin, true)
  assert.equal(state.schedule.find(e => e.workId === 'second').needsLogin, false)
  f.advance(6)
  f.tick()
  const next = f.jobs[3]
  assert.equal(next.account, 'B')
  assert.deepEqual(next.works.map(w => w.workId).sort(), ['future', 'second'])
  await f.ok(next.works.map(w => row(w.id, w.title)))
  assert.equal(f.jobs.length, 4)
})

test('paused and failed entries allow later reads, and reopening resumes only the selected login page', async t => {
  const f = fixture(t, ['A', 'B', 'C', 'D'].map(account => work(account, 'xhs', { account, platformWorkId: 'same' })))
  const { batch } = f.startAll('works')
  const entryFor = job => batch.entries.find(e => e.platform === job.platform && e.account === job.account)
  const paused = []
  for (const taskSpaceId of [7, 19]) {
    const entry = entryFor(f.jobs.at(-1))
    paused.push(entry)
    await f.reply({ status: 'awaiting_login', taskSpaceId, pageLabel: 'p1' })
    const waiting = f.service.state().batch.entries.find(e => e.id === entry.id)
    assert.equal(waiting.status, 'awaiting_login')
    assert.deepEqual(waiting.login, { platform: entry.platform, account: entry.account, taskSpaceId, pageLabel: 'p1' })
  }
  const failed = entryFor(f.jobs.at(-1))
  await f.reply({ status: 'failed', reason: 'fixture failure' })
  assert.equal(f.jobs.length, 4)
  const completed = entryFor(f.jobs.at(-1))
  await f.ok([row('same', completed.account)])
  const saved = f.service.state().batch
  assert.equal(saved.status, 'awaiting_login')
  assert.equal(saved.entries.find(e => e.id === failed.id).status, 'failed')
  assert.equal(saved.entries.find(e => e.id === completed.id).report.snapshots, 1)

  f.service.stop()
  const reopened = f.connect()
  assert.deepEqual(reopened.state().batch, saved)
  const act = (action, taskId) => reopened.request({ action, taskId })
  for (const stale of [batch.id, failed.id, completed.id]) {
    assert.equal(act('resume', stale).errorStatus, 409)
    assert.equal(act('cancel', stale).errorStatus, 409)
  }
  const [first, second] = paused
  act('resume', second.id)
  assert.equal(f.jobs.length, 5)
  const resumed = f.jobs.at(-1)
  assert.equal(resumed.account, second.account)
  assert.equal(resumed.taskSpaceId, 19)
  assert.equal(resumed.pageLabel, 'p1')
  await f.ok([row('same', second.account)])
  assert.equal(reopened.state().batch.entries.find(e => e.id === first.id).status, 'awaiting_login')
  act('cancel', first.id)
  const final = reopened.state().batch
  assert.equal(final.id, batch.id)
  assert.equal(final.status, 'partial')
  for (const [entry, status] of [[first, 'cancelled'], [second, 'done'], [completed, 'done'], [failed, 'failed']]) {
    assert.equal(final.entries.find(e => e.id === entry.id).status, status)
  }
  assert.deepEqual(reopened.mergeSnapshots(f.data).map(s => s.workId).sort(), [second.account, completed.account].sort())
  assert.equal(f.jobs.length, 5)
})

test('restart reclaims the interrupted entry after its lease and rejects a late reply from the old reader', async t => {
  const f = fixture(t, ['A', 'B', 'C'].map(account => work(account, 'xhs', { account, platformWorkId: account })))
  const { batch } = f.startAll('works')
  const first = f.jobs[0]
  await f.ok([row(first.account, first.account)])
  const interrupted = f.jobs[1]
  const entryId = f.service.state().batch.entries.find(e => e.status === 'running').id
  f.service.stop()
  const reopened = f.connect()
  reopened.start()
  assert.equal(f.jobs.length, 2, 'a live lease prevents a second reader')
  f.advance(1)
  const recovered = f.connect()
  recovered.start()
  assert.equal(f.jobs.length, 3)
  assert.deepEqual(f.jobs[2], interrupted)
  assert.equal(recovered.state().batch.entries.find(e => e.status === 'running').id, entryId)
  await f.reply({ status: 'ok', platform: 'xhs', account: interrupted.account, complete: true,
    rows: [row(interrupted.account, interrupted.account, { metrics: { 观看数: 99 } })] }, interrupted)
  assert.equal(f.jobs.length, 3)
  assert.equal(recovered.state().batch.entries.find(e => e.id === entryId).status, 'running')
  assert.deepEqual(recovered.mergeSnapshots(f.data).map(s => s.workId), [first.account])
  await f.ok([row(interrupted.account, interrupted.account)])
  const last = f.jobs[3]
  await f.ok([row(last.account, last.account)])
  assert.equal(f.jobs.length, 4)
  assert.equal(recovered.state().batch.id, batch.id)
  assert.equal(recovered.state().batch.status, 'done')
  assert.deepEqual(recovered.mergeSnapshots(f.data).map(s => [s.workId, s.metrics.观看数]).sort(), [['A', 12], ['B', 12], ['C', 12]])
})

test('a waiting manual batch survives an automatic round for another account', async t => {
  const f = fixture(t, ['A', 'B'].map(account => work(account, 'xhs', { account, platformWorkId: account })))
  const { batch } = f.startAll('works')
  const paused = batch.entries.find(e => e.status === 'running')
  await f.reply({ status: 'awaiting_login', taskSpaceId: 32, pageLabel: 'p1' })
  const other = f.jobs[1].account
  await f.ok([row(other, other)])
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(6)
  f.tick()
  assert.equal(f.jobs.length, 3)
  assert.equal(f.jobs[2].account, other)
  assert.equal(f.jobs[2].interactive, false)
  assert.equal(f.service.state().waitingBatch.id, batch.id)
  const beforeRetry = f.service.state().version
  assert.equal(f.service.request({ action: 'retry', batchId: batch.id }).errorStatus, 409)
  assert.equal(f.service.state().version, beforeRetry)
  await f.ok([row(other, other)])
  const restored = f.service.state()
  assert.equal(restored.batch.id, batch.id)
  assert.equal(restored.batch.status, 'awaiting_login')
  assert.equal(restored.lastAutomaticBatch.status, 'done')
  f.service.request({ action: 'resume', taskId: paused.id })
  assert.equal(f.jobs[3].account, paused.account)
  assert.equal(f.jobs[3].taskSpaceId, 32)
  await f.ok([row(paused.account, paused.account)])
  assert.equal(f.service.state().batch.status, 'done')
})

test('a pre-batch single-account login checkpoint resumes with its original page and task ID', async t => {
  const login = { platform: 'xhs', account: 'legacy', taskSpaceId: 42, pageLabel: 'p1' }
  const startedAt = '2026-06-01 08:00:00.000'
  const f = fixture(t, [], { status: 'awaiting_login', login, message: '等待登录', version: 'previous', autoTrack: false,
    task: { id: 'old-task', mode: 'account', platform: 'xhs', account: 'legacy', targets: [], automatic: false,
      report: null, startedAt, updatedAt: startedAt } })
  const reopened = f.connect()
  reopened.start()
  assert.equal(f.jobs.length, 0)
  assert.equal(reopened.state().batch, null)
  assert.deepEqual(reopened.state().login, login)
  const state = reopened.request({ action: 'resume', taskId: 'old-task' })
  assert.equal(state.task.id, 'old-task')
  assert.deepEqual(f.jobs, [{ ...login, mode: 'account', works: [], interactive: true, collectFollowers: true }])
  await f.ok([row('outside', '旧账号作品')])
  assert.equal(reopened.state().status, 'done')
  assert.equal(reopened.state().accounts[0].account, 'legacy')
  assert.equal(reopened.state().accounts[0].items[0].id, 'outside')
})

test('competing clients cannot replace an active or waiting task, and stale catalog bindings cannot commit', async t => {
  const post = work('post', 'douyin', { account: '', platformWorkId: 'native' })
  const f = fixture(t, [post]), other = f.connect()
  assert.equal(f.start('douyin', { account: '' }).errorStatus, 400)
  const { task, batch } = f.start('douyin')
  assert.equal(batch, null)
  assert.deepEqual(task.workIds, ['post'])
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

test('a persisted pre-retry partial batch retries only its original six Channels works', async t => {
  const works = Array.from({ length: 6 }, (_, n) => work(`video-${n}`, 'channels', { platformWorkId: String(n) }))
  works.push(work('other', 'douyin', { platformWorkId: 'other' }))
  const f = fixture(t, works)
  // A previous observation exists at the same timestamp as the retry result.
  f.start('channels', { workIds: ['video-0'] })
  await f.ok([row('0', 'video-0')])
  const { batch } = f.startAll('works')
  for (let n = 0; n < 2; n++) {
    if (f.jobs.at(-1).platform === 'channels') await f.reply({ status: 'error', reason: 'browser_error' })
    else await f.ok([row('other', 'other')])
  }
  f.service.stop()
  const legacy = JSON.parse(f.db.prepare('SELECT payload FROM traffic_state').get().payload)
  const failed = legacy.batch.entries.find(e => e.status === 'failed')
  failed.message = 'browser_error'
  for (const e of legacy.batch.entries) {
    for (const key of ['attempts', 'autoRetries', 'lastFailure', 'retryUsed', 'manualRetry']) delete e[key]
  }
  f.db.prepare('UPDATE traffic_state SET payload=?').run(JSON.stringify(legacy))
  works.push(work('new-arrival', 'channels'))
  const svc = f.connect(), before = svc.state(), retry = { action: 'retry', batchId: batch.id }
  assert.equal(before.batch.status, 'partial')
  const previous = before.batch.entries.find(e => e.id === failed.id)
  assert.deepEqual([previous.attempts, previous.autoRetries, previous.lastFailure.reason, previous.canRetry], [1, 0, 'browser_error', true])
  for (const platform of ['kuaishou', 'zhihu']) {
    const skipped = before.batch.entries.find(e => e.platform === platform)
    assert.deepEqual([skipped.status, skipped.workIds, skipped.attempts], ['skipped', [], 0])
    assert.equal(svc.request({ ...retry, taskId: skipped.id }).errorStatus, 409)
  }
  const count = f.jobs.length
  const started = svc.request({ ...retry, version: before.version })
  assert.deepEqual([started.task.id, started.task.attempts], [failed.id, 2])
  const job = f.jobs.at(-1)
  assert.deepEqual([job.mode, job.platform, job.account, job.works.map(w => w.workId)], ['works', 'channels', 'fixture', previous.workIds])
  assert.equal(f.connect().request(retry).errorStatus, 409)
  await f.ok(job.works.map(w => row(w.id, w.title)))
  const after = svc.state().batch, result = after.entries.find(e => e.id === failed.id)
  assert.equal(after.id, batch.id)
  assert.equal(after.status, 'done')
  assert.deepEqual(result.lastFailure, previous.lastFailure)
  assert.deepEqual([result.attempts, result.autoRetries, result.report.snapshots, result.canRetry], [2, 0, 5, false])
  assert.deepEqual(after.entries.filter(e => e.id !== failed.id), before.batch.entries.filter(e => e.id !== failed.id))
  assert.equal(svc.mergeSnapshots(f.data).length, 7)
  assert.equal(svc.request(retry).errorStatus, 409)
  assert.equal(f.jobs.length, count + 1)
})

test('retry accepts only current failed IDs, leaves login/cancelled entries alone, and fences replays by version', async t => {
  const f = fixture(t, ['A', 'B', 'C', 'D'].map(account => work(account, 'xhs', { account })))
  const { batch } = f.startAll('works'), retry = { action: 'retry', batchId: batch.id }
  const [a, b, c, d] = batch.entries.filter(e => e.platform === 'xhs')
  for (const taskSpaceId of [10, 11]) await f.reply({ status: 'awaiting_login', taskSpaceId, pageLabel: 'p1' })
  for (const reason of ['permission_denied', 'account_mismatch']) await f.reply({ status: 'error', reason })
  f.service.request({ action: 'cancel', taskId: b.id })
  const before = f.service.state()
  for (const bad of [{ action: 'retry' }, { ...retry, taskId: '' }, { ...retry, taskId: null }]) assert.equal(f.service.request(bad).errorStatus, 400)
  for (const bad of [{ ...retry, batchId: 'old' }, { ...retry, taskId: 'other' }, { ...retry, taskId: a.id }, { ...retry, taskId: b.id }]) assert.equal(f.service.request(bad).errorStatus, 409)
  assert.equal(f.service.state().version, before.version)
  const one = { ...retry, taskId: d.id, version: before.version }
  f.service.request(one)
  assert.equal(f.jobs.at(-1).account, d.account)
  await f.reply({ status: 'error', reason: 'list_unverified' })
  assert.equal(f.service.request(one).errorStatus, 409)
  f.service.request(retry)
  assert.equal(f.jobs.at(-1).account, c.account)
  await f.ok([])
  assert.equal(f.jobs.at(-1).account, d.account)
  await f.ok([])
  const after = f.service.state().batch
  assert.equal(after.status, 'awaiting_login')
  for (const e of [a, b]) assert.deepEqual(after.entries.find(i => i.id === e.id), before.batch.entries.find(i => i.id === e.id))
  assert.equal(f.jobs.length, 7)
})

test('queued automatic retry survives restart once, and explicit retry renews its budget', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const { batch, task } = f.startAll('works'), retry = { action: 'retry', batchId: batch.id, taskId: task.id }
  f.service.stop()
  await f.reply({ status: 'error', reason: 'browser_context_lost' })
  assert.equal(f.jobs.length, 1)
  const svc = f.connect()
  svc.start()
  assert.deepEqual(f.jobs[1], f.jobs[0])
  assert.equal(svc.state().task.attempts, 2)
  await f.reply({ status: 'error', reason: 'browser_disconnected' })
  let entry = svc.state().task
  assert.deepEqual([entry.status, entry.autoRetries, entry.lastFailure.reason, f.jobs.length], ['failed', 1, 'browser_disconnected', 2])
  f.connect().start()
  svc.request(retry)
  await f.reply({ status: 'error', reason: 'browser_timeout' })
  await f.ok([])
  entry = svc.state().task
  assert.deepEqual([entry.status, entry.attempts, entry.autoRetries, entry.lastFailure.reason], ['done', 4, 2, 'browser_timeout'])
  assert.equal(f.jobs.length, 4)
})

test('a second expired lease exhausts the retry budget and late readers cannot commit', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const { batch } = f.startAll('works')
  f.advance(1)
  const restarted = f.connect()
  assert.equal(restarted.request({ action: 'retry', batchId: 'old' }).errorStatus, 409)
  assert.equal(f.jobs.length, 1)
  restarted.start()
  assert.equal(f.jobs.length, 2)
  f.advance(1)
  const current = f.connect()
  current.start()
  const entry = current.state().task
  assert.deepEqual([entry.status, entry.attempts, entry.autoRetries, entry.lastFailure.reason], ['failed', 2, 1, 'lease_expired'])
  for (const job of f.jobs) await f.reply({ status: 'ok', platform: 'xhs', account: 'fixture', complete: true, rows: [row('n', 'post')] }, job)
  assert.deepEqual(current.state().task, entry)
  assert.equal(current.state().batch.id, batch.id)
  assert.deepEqual(current.mergeSnapshots(f.data), [])
})

test('a parked batch rejects retry until restored, and a standalone task rejects any batch identity', async t => {
  const f = fixture(t, ['A', 'B'].map(account => work(account, 'xhs', { account })))
  const { batch } = f.startAll('works'), retry = { action: 'retry', batchId: batch.id }
  await f.reply({ status: 'awaiting_login', taskSpaceId: 3, pageLabel: 'p1' })
  await f.reply({ status: 'error', reason: 'browser_error' })
  const original = f.service.state().batch
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(6)
  f.tick()
  const auto = f.service.state().batch
  assert.equal(f.service.state().waitingBatch.entries.some(e => e.canRetry), false)
  assert.equal(f.connect().request(retry).errorStatus, 409)
  await f.ok([])
  assert.deepEqual(f.service.state().batch, original)
  assert.equal(f.service.request({ action: 'retry', batchId: auto.id }).errorStatus, 409)
  f.service.request(retry)
  await f.ok([])
  f.service.request({ action: 'cancel', taskId: original.entries.find(e => e.status === 'awaiting_login').id })
  const single = f.start('xhs', { account: 'B' })
  await f.reply({ status: 'error', reason: 'browser_error' })
  for (const batchId of [batch.id, single.task.id]) assert.equal(f.service.request({ action: 'retry', batchId }).errorStatus, 409)
  assert.equal(f.service.state().task.canRetry, false)
  assert.equal(f.jobs.length, 5)
})

test('manual retry of an automatic login failure can resume the delegated page in the same batch', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  f.service.request({ action: 'settings', autoTrack: true })
  f.tick()
  await f.reply({ status: 'login_required' })
  const { batch, task } = f.service.state()
  assert.equal(task.autoRetries, 0)
  const retry = { action: 'retry', batchId: batch.id, taskId: task.id }
  f.service.request(retry)
  assert.deepEqual(f.jobs[1], { ...f.jobs[0], interactive: true })
  await f.reply({ status: 'awaiting_login', taskSpaceId: 77, pageLabel: 'p1' })
  assert.equal(f.service.request(retry).errorStatus, 409)
  f.service.request({ action: 'resume', taskId: task.id })
  assert.equal(f.jobs[2].taskSpaceId, 77)
  await f.ok([])
  assert.equal(f.service.state().batch.id, batch.id)
  assert.equal(f.service.state().status, 'done')
  assert.equal(f.service.state().schedule[0].needsLogin, false)
})

test('a standalone reader retries transient failure once and stops on an unverifiable reply', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const { task } = f.start('xhs')
  await f.reply({ status: 'error', reason: 'browser_timeout' })
  assert.deepEqual(f.jobs[1], f.jobs[0])
  await f.ok([], { capturedAt: 'invalid' })
  const done = f.service.state()
  assert.equal(done.batch, null)
  assert.deepEqual([done.task.id, done.task.attempts, done.task.autoRetries, done.task.canRetry, done.status], [task.id, 2, 1, false, 'failed'])
  assert.equal(done.task.lastFailure.reason, 'unverified_result')
  assert.equal(f.jobs.length, 2)
  for (const reply of [{ status: 'unrecognized', reason: 'browser_timeout' },
    { status: 'error', reason: 'browser_timeout', account: 'wrong' }, { status: 'error', reason: 'list_unverified' },
    { status: 'error', reason: 'permission_denied' }, { status: 'error', reason: 'account_unverified' }]) {
    f.start('xhs')
    await f.reply(reply)
    const entry = f.service.state().task
    assert.deepEqual([entry.status, entry.attempts, entry.autoRetries], ['failed', 1, 0])
  }
})

test('changed catalog revisions prevent retry from collecting a different work', async t => {
  const post = work('post', 'xhs'), f = fixture(t, [post])
  const { batch } = f.startAll('works')
  await f.reply({ status: 'error', reason: 'browser_error' })
  post.channels.xhs.platformWorkId = 'replacement'
  const state = f.service.request({ action: 'retry', batchId: batch.id })
  const entry = state.batch.entries.find(e => e.platform === 'xhs')
  assert.deepEqual([entry.status, entry.attempts, entry.workIds], ['skipped', 1, ['post']])
  assert.equal(f.jobs.length, 1)
})

test('reader protocol redacts browser diagnostics, retaining the primary cause even if cleanup fails', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'traffic-reader-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const results = []
  t.mock.method(console, 'log', line => results.push(JSON.parse(line.slice('TRAFFIC_PLATFORM_JSON='.length))))
  let failure
  const page = { goto: async () => { throw failure } }
  const original = globalThis.taskSpace
  globalThis.taskSpace = async () => ({ page: () => page, finish: async () => { throw Error('Timeout in cleanup with private path') } })
  t.after(() => { if (original === undefined) delete globalThis.taskSpace; else globalThis.taskSpace = original })
  for (const [platform, cause, reason] of [
    ['channels', Error('Execution context was destroyed while reading https://private.invalid/?token=secret'), 'browser_context_lost'],
    ['xhs', Object.assign(Error('socket at private path'), { code: 'ECONNRESET' }), 'browser_disconnected'],
    ['xhs', Error('permission denied in private account'), 'permission_denied'],
    ['channels', Error('private opaque exception'), 'browser_error'],
  ]) {
    failure = cause
    const file = join(dir, `job-${results.length}.json`)
    writeFileSync(file, JSON.stringify({ platform, mode: 'works', account: 'fixture', works: [{ workId: 'w', title: 'w' }], interactive: false }), { mode: 0o600 })
    const script = new URL('../scripts/traffic-platform.mjs', import.meta.url)
    script.searchParams.set('job', file)
    await import(script.href)
    assert.deepEqual(results.at(-1), { status: 'error', reason })
  }
})
