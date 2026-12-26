import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createFollowerStore } from '../follower-store.mjs'
import { readDomesticFollowers } from '../scripts/traffic-domestic.mjs'
import { createTrafficSync } from '../traffic-sync.mjs'

const point = { platform: 'douyin', account: 'fixture', date: '2026-01-02', total: 0,
  capturedAt: '2026-01-01T16:00:00.000Z', source: 'account dashboard' }

test('daily points preserve measured zero, actual instants, live precedence and atomic private imports', t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close())
  const store = createFollowerStore(db)
  assert.equal(store.save([point, { ...point, account: 'second', total: 12000, approximate: true }]), 2)
  assert.equal(store.save([{ ...point, total: 9, capturedAt: '2026-01-04T08:00:00+08:00' }]), 0)
  assert.equal(store.save([point]), 0)
  const updated = { ...point, total: 4, capturedAt: '2026-01-02T03:00:00.000Z' }
  assert.equal(store.save([updated]), 1)
  assert.equal(store.save([point]), 0)
  assert.throws(() => store.save([{ ...point, account: 'rollback' }, { ...point, date: '2026-01-03' }]))
  for (const invalid of [{ total: null }, { total: -1 }, { total: 3.5 }, { date: '2025-02-30' }, { capturedAt: '2026-01-02' }]) {
    assert.throws(() => store.save([{ ...point, ...invalid }]))
  }
  assert.deepEqual(store.list(), [updated, { ...point, account: 'second', total: 12000, approximate: true }])
})

test('a privately imported account without works is refreshed once in a batch and once per Beijing day automatically', async t => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close())
  const jobs = [], data = { works: [], snapshots: [] }
  let ms = Date.parse(point.capturedAt), id = 'native', total = 4
  const service = createTrafficSync({ db, catalog: () => ({ data }), now: () => ms,
    async probe(job) {
      jobs.push(job)
      return { status: 'ok', platform: job.platform, account: job.account, accountId: id, complete: true, rows: [],
        follower: { account: job.account, accountId: id, total, capturedAt: new Date(ms).toISOString(), source: 'account surface' } }
    } })
  t.after(() => service.stop())
  createFollowerStore(db).save([{ ...point, platform: 'bilibili', date: '2026-01-01' }])
  const start = async (body, auto) => { service.request({ action: 'start', ...body }, auto); await setImmediate() }
  await start({ scope: 'all', mode: 'works' })
  assert.deepEqual(jobs.map(j => [j.platform, j.account, j.mode, j.interactive]), [['bilibili', 'fixture', 'followers', true]])
  assert.equal(service.followerSnapshots()[0].total, 4)
  service.request({ action: 'settings', autoTrack: true })
  await start({}, true)
  assert.equal(jobs.length, 1)
  ms += 86400000
  await start({}, true)
  assert.equal(jobs.length, 2)
  assert.equal(jobs[1].interactive, false)
  assert.equal(service.followerSnapshots().length, 3)
  const previous = service.followerSnapshots()
  id = 'switched'; total = 100
  await start({ scope: 'all', mode: 'works' })
  assert.equal(service.state().batch.entries.find(e => e.mode === 'followers').status, 'failed')
  assert.deepEqual(service.followerSnapshots(), previous)
})

test('change-only accounts remain eligible across platforms without synthetic totals', async t => {
  const db = new DatabaseSync(':memory:')
  let registry = [['douyin', 'a'], ['douyin', 'b'], ['xhs', 'a']].map(([platform, account]) => ({ platform, account, canonical: account }))
  const jobs = []
  const service = createTrafficSync({ db, catalog: () => ({ data: { works: [], snapshots: [] } }), registry: () => registry,
    async probe({ platform, account, mode }) {
      jobs.push([platform, account, mode])
      return { status: 'ok', platform, account, accountId: `${platform}-${account}`, complete: true, rows: [],
        followerChanges: [{ platform, account, date: point.date, capturedAt: point.capturedAt, source: 'chart', gained: jobs.length }] }
    } })
  t.after(() => { service.stop(); db.close() })
  for (const count of [3, 6]) {
    service.request({ action: 'start', scope: 'all', mode: 'works' })
    await setImmediate()
    assert.equal(jobs.length, count)
    const followers = service.state().batch.entries.filter(e => e.mode === 'followers')
    assert.deepEqual(followers.map(e => e.status), ['done', 'done', 'done'])
    registry = []
  }
  assert.deepEqual(service.followerSnapshots(), [])
  assert.deepEqual(service.followerChanges().map(p => [p.platform, p.account]), [['douyin', 'a'], ['douyin', 'b'], ['xhs', 'a']])
})

function fixturePage(answer) {
  let location
  const fetch = async path => ({ ok: true, json: () => answer(path) })
  return { goto(url) { location = new URL(url) }, evaluate(fn, arg) {
    return Function('location', 'fetch', 'arg', `return (${fn.toString()})(arg)`)(location, fetch, arg)
  } }
}

test('creator readers select account totals and dated chart totals, and reject a changed native identity', async () => {
  const account = 'fixture'
  const dy = fixturePage(() => ({ status_code: 0, user: { uid: '123', nickname: account, follower_count: 0, following_count: 50 } }))
  const current = await readDomesticFollowers(dy, { platform: 'douyin', account })
  assert.equal(current.total, 0)
  assert.equal(current.accountId, '123')
  assert.ok(Number.isFinite(Date.parse(current.capturedAt)))
  let identities = 0, switchAccount = false
  const xhs = fixturePage(path => {
    if (path.endsWith('user/info')) return { code: 0, data: { userName: account, userId: (switchAccount && ++identities > 1 ? 'b' : 'a').repeat(24) } }
    return { code: 0, data: { thirty: { fans_count: 8, rise_fans_count: 17, fans_list: [
      { date: Date.parse(point.capturedAt), count: 3 }, { date: Date.parse(point.capturedAt) + 86400000, count: 0, set_count: false }],
      rise_fans_list: [{ date: Date.parse(point.capturedAt), count: 7 }] } } }
  })
  const result = await readDomesticFollowers(xhs, { platform: 'xhs', account })
  assert.equal(result.total, 8)
  assert.deepEqual(result.history.map(({ date, total }) => [date, total]), [['2026-01-02', 3]])
  switchAccount = true
  await assert.rejects(readDomesticFollowers(xhs, { platform: 'xhs', account }), /account_changed/)
})
