import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { verifiedManageUrl } from '../scripts/sticker-albums.mjs'
import { createStickerSync } from '../sticker-sync.mjs'

const checkedAt = '2026-01-02T03:00:00.000Z'
const earlier = '2026-01-01T03:00:00.000Z'
const empty = { unreadCount: 0, items: [] }
function change(workId, time = checkedAt) {
  return { workId, title: `专辑 ${workId}`, from: 'uploaded', to: 'review', checkedAt: time }
}

function fixture(t, { count = 1, legacy, plans = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sticker-reminders-'))
  const path = join(dir, 'desk.sqlite')
  const works = Array.from({ length: count }, (_, i) => ({ id: `w${i}`, title: `专辑 w${i}`,
    channels: { stickers: { account: 'fixture', status: 'uploaded' } } }))
  const connections = new Set()
  const jobs = []
  if (legacy) {
    const db = new DatabaseSync(path)
    db.exec('CREATE TABLE sticker_sync_state (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)')
    db.prepare('INSERT INTO sticker_sync_state VALUES (1, ?)').run(JSON.stringify(legacy))
    db.close()
  }
  let clock = Date.parse(checkedAt)
  function channels(service) {
    const copy = new Map(structuredClone(works).map(w => [w.id, w]))
    service.applySources(copy, plans)
    return [...copy.values()]
  }
  function connect() {
    const db = new DatabaseSync(path)
    const service = createStickerSync({ db, now: () => clock, stickerPlans: () => plans, hasTask: () => false,
      catalog: () => ({ data: { works: channels(service) } }),
      probe(job) { return new Promise(resolve => jobs.push({ job, resolve })) },
    })
    const connection = { db, service, close() { service.stop(); db.close(); connections.delete(connection) } }
    connections.add(connection)
    return connection
  }
  t.after(() => {
    for (const connection of connections) connection.close()
    rmSync(dir, { recursive: true, force: true })
  })
  async function reply(body) {
    assert.equal(jobs.length, 1)
    jobs.shift().resolve(body)
    await setImmediate()
  }
  const ok = (status, overrides) => reply({ status: 'ok', complete: true, account: 'fixture',
    albums: works.map(work => ({ name: work.title, status })), ...overrides })
  const connection = connect()
  return { connect, jobs, works, reply, ok, channel: () => channels(connection.service)[0].channels.stickers,
    advance: () => { clock += 6 * 3600_000 }, ...connection }
}

test('only completed identity and status checks generate reminders, including after login', async t => {
  const f = fixture(t)
  const { service } = f
  assert.deepEqual(service.request().reminders, empty)
  await f.reply({ status: 'awaiting_login', taskSpaceId: 4, pageLabel: 'p1' })
  assert.deepEqual(service.request('resume').reminders, empty)
  await f.ok('review', { complete: false })
  for (const response of [{ account: 'other' }, { albums: [] }, { albums: [{ name: '专辑 w0', status: 'unknown' }] },
    { albums: Array(2).fill({ name: '专辑 w0', status: 'review' }) }]) {
    service.request()
    await f.ok('review', response)
    assert.deepEqual(service.state().reminders, empty)
  }
  service.request()
  await f.ok('review')
  const first = service.state().reminders
  const id = first.items[0].id
  assert.ok(Number.isSafeInteger(id) && id > 0)
  assert.deepEqual(first, { unreadCount: 1, items: [{ id, ...change('w0') }] })
  for (const status of ['review', 'queued']) {
    service.request()
    await f.ok(status)
    assert.deepEqual(service.state().reminders, first)
    assert.equal(service.state().report.changed, 0)
  }
  service.request()
  await f.ok('listed')
  assert.deepEqual(service.state().reminders.items.map(({ from, to }) => [from, to]), [['review', 'listed'], ['uploaded', 'review']])
})

test('batch above 50, concurrent clients and restart preserve unseen IDs', async t => {
  const f = fixture(t, { count: 57 })
  const second = f.connect()
  f.service.request()
  assert.equal(second.service.request().status, 'running')
  await f.ok('review')
  const page = second.service.state().reminders
  const shown = page.items.map(item => item.id)
  assert.equal(page.unreadCount, 57)
  assert.equal(shown.length, 50)
  assert.equal(new Set(shown).size, 50)
  assert.deepEqual(shown, shown.toSorted((a, b) => b - a))
  f.service.request()
  await f.ok('listed', { albums: [{ name: f.works[0].title, status: 'listed' }] })
  assert.equal(second.service.state().reminders.unreadCount, 58)
  for (const invalid of [undefined, null, shown[0], [shown[0], 0], [-1], ['1'], [1.5], [2 ** 53]]) {
    assert.ok(second.service.acknowledge(invalid).error)
  }
  assert.equal(second.service.acknowledge([]).reminders.unreadCount, 58)
  const ack = second.service.acknowledge([...shown, shown[0], Number.MAX_SAFE_INTEGER])
  assert.equal(ack.reminders.unreadCount, 8)
  assert.equal(ack.reminders.items.length, 8)
  assert.equal(ack.reminders.items[0].to, 'listed')
  assert.ok(ack.reminders.items.every(item => !shown.includes(item.id)))
  assert.deepEqual(f.service.acknowledge(shown), ack)
  second.close()
  f.close()
  const restarted = f.connect().service
  assert.deepEqual(restarted.state(), ack)
  assert.deepEqual(restarted.acknowledge(ack.reminders.items.map(item => item.id)).reminders, empty)
})

test('acknowledging a displayed transition during a probe preserves the incoming transition', async t => {
  const f = fixture(t)
  const reader = f.connect().service
  f.service.request()
  await f.ok('review')
  const shown = reader.state().reminders.items.map(item => item.id)
  f.service.request()
  const ack = reader.acknowledge(shown)
  assert.equal(ack.status, 'running')
  assert.deepEqual(ack.reminders, empty)
  await f.ok('listed')
  const next = reader.acknowledge(shown).reminders
  assert.equal(next.unreadCount, 1)
  assert.equal(next.items[0].from, 'review')
  assert.equal(next.items[0].to, 'listed')
  assert.ok(next.items[0].id > shown[0])
})

test('a failed reminder insert rolls back the whole group, then retry records each transition once', async t => {
  const f = fixture(t, { count: 3 })
  f.db.exec(`CREATE TRIGGER reject_reminder BEFORE INSERT ON sticker_reminders WHEN NEW.work_id = 'w1'
    BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END`)
  f.service.request()
  await f.ok('review')
  assert.equal(f.service.state().status, 'failed')
  assert.deepEqual(f.service.state().changes, [])
  assert.deepEqual(f.service.state().reminders, empty)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM sticker_sync_sources').get().n, 0)
  f.db.exec('DROP TRIGGER reject_reminder')
  f.service.request()
  await f.ok('review')
  assert.equal(f.service.state().reminders.unreadCount, 3)
  assert.equal(f.service.state().report.changed, 3)
})

const detail = 'https://sticker.weixin.qq.com/cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid=stiker_A123z'

test('only the canonical WeChat settings URL with one native ID is accepted', () => {
  assert.equal(verifiedManageUrl(detail), detail)
  for (const url of [null, '', 'javascript:;', detail + '\n', detail.replace('https:', 'http:'),
    detail.replace('.com/', '.com.attacker.test/'), detail.replace('//', '//user@'), detail.replace('.com/', '.com:44/'),
    detail.replace('setting?', '../stickerPage/setting?'), detail.replace('stikerid', 'stickerid'),
    detail.replace('stiker_A123z', '123'), detail.replace('stiker_A123z', 'stiker_'), detail + '%2F',
    detail + '#fragment', detail + '&next=https://example.org', detail + '&stikerid=stiker_X']) {
    assert.equal(verifiedManageUrl(url), null, String(url))
  }
})

test('automatic review → approved → listed tracks the same plan and preserves its verified link', async t => {
  const plan = { workId: 'w0', platform: 'stickers', status: 'review', stickerRevision: 'first' }
  const f = fixture(t, { plans: [plan] })
  Object.assign(f.works[0].channels.stickers, { status: 'review', note: '审核中 · 16 款表情' })
  async function automatic(status, manageUrl) {
    f.advance()
    assert.equal(f.service.request('start', 'automatic').status, 'running')
    await f.ok(status, { albums: [{ name: f.works[0].title, status, manageUrl }] })
  }
  await automatic('approved', detail)
  assert.equal(f.channel().note, '审核通过 · 16 款表情')
  assert.equal(f.channel().publishedAt, '')
  assert.equal(f.channel().stickerSync.manageUrl, detail)
  assert.equal(f.channel().stickerSync.planRevision, 'first')
  for (const status of ['review', 'unknown', 'queued']) {
    const before = f.channel()
    await automatic(status)
    assert.equal(f.service.state().lastCheckedAt, before.stickerSync.checkedAt)
    assert.deepEqual(f.channel(), before)
    assert.equal(f.service.state().report.checked, 0)
    assert.equal(f.service.state().report.skipped, 1)
  }
  await automatic('approved', detail + '#untrusted')
  assert.equal(f.service.state().report.changed, 0)
  await automatic('listed')
  assert.equal(f.channel().stickerSync.manageUrl, detail)
  assert.equal(f.channel().note, '已上架 · 16 款表情')
  assert.deepEqual(f.service.state().reminders.items.map(r => [r.from, r.to]), [['approved', 'listed'], ['review', 'approved']])
  f.service.request()
  await f.ok('approved')
  assert.equal(f.service.state().report.checked, 0)
  assert.equal(f.channel().status, 'listed')
  f.advance()
  assert.equal(f.service.request('start', 'automatic').status, 'done')
  assert.equal(f.jobs.length, 0)
})

test('legacy sources and missing or unsafe links still sync, while a revised plan wins', async t => {
  const plan = { workId: 'w0', platform: 'stickers', status: 'uploaded' }
  const f = fixture(t, { plans: [plan] })
  const old = { workId: 'w0', title: f.works[0].title, account: 'fixture', status: 'review', baseStatus: 'uploaded', planStatus: 'uploaded' }
  const store = f.db.prepare('INSERT OR REPLACE INTO sticker_sync_sources VALUES (?,?)')
  for (const extra of [{}, { manageUrl: 'https://example.org/' }]) {
    store.run('w0', JSON.stringify({ ...old, ...extra }))
    assert.equal(f.channel().status, 'review')
    assert.equal(f.channel().stickerSync.manageUrl, null)
  }
  f.service.request()
  await f.ok('approved', { albums: [{ name: old.title, status: 'approved', manageUrl: detail + '&token=X' }] })
  assert.equal(f.service.state().report.checked, 1)
  assert.equal(f.channel().status, 'approved')
  assert.equal(f.channel().stickerSync.manageUrl, null)
  plan.stickerRevision = 'new submission'
  assert.equal(f.channel().stickerSync, undefined)
  f.service.request()
  await f.ok('listed')
  assert.equal(f.service.state().report.checked, 0)
})

for (const [label, report, changes, expected] of [
  ['completed report across two account checks', { changed: 2 }, [change('b'), change('a', earlier), change('old', earlier)], ['b', 'a']],
  ['later unchanged run', { changed: 0 }, [change('c'), change('b'), change('a'), change('old', earlier)], ['c', 'b', 'a']],
  ['timestamp without report', null, [change('b'), change('a'), change('old', earlier)], ['b', 'a']],
  ['invalid and duplicate legacy changes', null, [change('a'), change('a'), { ...change('b'), from: 'review' },
    { ...change('c'), to: 'unverified' }, change('old', earlier)], ['a']],
  ['approved transitions', { changed: 2 }, [{ ...change('b'), from: 'approved', to: 'listed' },
    { ...change('a'), from: 'review', to: 'approved' }], ['b', 'a']],
  ['report without saved changes', { changed: 3 }, [], []],
]) {
  test(`one-time legacy migration uses ${label}`, t => {
    const f = fixture(t, { legacy: { status: 'done', report, changes } })
    const migrated = f.service.state().reminders
    assert.equal(migrated.unreadCount, expected.length)
    assert.deepEqual(migrated.items.map(item => item.workId), expected)
    assert.deepEqual(f.connect().service.state().reminders, migrated)
    f.service.acknowledge(migrated.items.map(item => item.id))
    assert.deepEqual(f.connect().service.state().reminders, empty)
  })
}
