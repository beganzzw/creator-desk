import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { readDomestic } from '../scripts/traffic-domestic.mjs'
import { readOther } from '../scripts/traffic-other.mjs'
import { catalogPlatforms } from '../catalog.mjs'
import { createTrafficSync } from '../traffic-sync.mjs'
import { writtenComparison } from '../traffic-metrics.mjs'
import { createWorkComments } from '../work-comments.mjs'
import { buildWorkReviewPacket, createWorkReviews } from '../work-review.mjs'

const channel = (platformWorkId, contentType = 'video') => ({ account: '测试', status: 'published', title: '同名', contentType, platformWorkId, publishedAt: '2026-06-05 08:00' })
const work = channels => ({ id: 'one', title: '同名', series: '案例', channels })
const observation = (id, contentType, value) => ({ id, title: '同名', contentType, metrics: { 观看数: value } })
function fixture(t, channels, rows) {
  const db = new DatabaseSync(':memory:')
  const data = { platforms: catalogPlatforms, works: [work(channels)], snapshots: [] }, jobs = [], accounts = []
  const sync = createTrafficSync({ db, catalog: () => ({ data }), now: () => Date.parse('2026-06-05T10:00:00+08:00'),
    accountBinding(platform) { accounts.push(platform) },
    async probe(job) {
      jobs.push(job)
      return { status: 'ok', platform: job.platform, account: job.account, accountId: 'native', complete: true, rows }
    } })
  t.after(() => { sync.stop(); db.close() })
  async function run(platform, mode = 'works') {
    const response = sync.request({ action: 'start', mode, platform })
    assert.equal(response.error, undefined)
    for (let i = 0; i < 50 && sync.active(); i++) await setImmediate()
    return sync.state()
  }
  return { db, data, jobs, accounts, run, sync }
}

test('logical channels schedule and store separately while native account and browser use the base platform', async t => {
  const f = fixture(t, { xhs: channel('v'), xhs__image_set: channel('i', 'image_set'), wechat__article: channel('123:2', 'article') }, [
    observation('v', 'video', 11), observation('i', 'image_set', 22), { id: '123:2', title: '改名', metrics: { 阅读人数: 33 } },
  ])
  const state = await f.run()
  assert.deepEqual(state.schedule.map(s => s.platform).sort(), ['wechat__article', 'xhs', 'xhs__image_set'])
  assert.deepEqual(f.jobs.map(j => [j.platform, j.contentType]).sort(), [['wechat', 'article'], ['xhs', 'image_set'], ['xhs', 'video']])
  assert.ok(f.accounts.length && f.accounts.every(id => ['wechat', 'xhs'].includes(id)))
  const snapshots = f.sync.mergeSnapshots(f.data)
  assert.deepEqual(Object.fromEntries(snapshots.map(s => [s.platform, s.platformWorkId])), { xhs: 'v', xhs__image_set: 'i', wechat__article: '123:2' })
  assert.ok(snapshots.every(s => s.match === 'id'))
  assert.deepEqual(f.db.prepare('SELECT platform FROM traffic_account_ids ORDER BY platform').all().map(row => row.platform), ['wechat','xhs'])
  const packet = buildWorkReviewPacket({ ...f.data, snapshots }, 'one')
  const image = packet.platforms.find(p => p.id === 'xhs__image_set')
  assert.equal(image.basePlatform, 'xhs')
  assert.equal(image.observations[0].metrics.观看数, 22)
  assert.ok(!image.coverage.missingMetrics.includes('完播率'))
})

test('type conflicts defeat matching IDs and unknown types cannot match by title', async t => {
  const rows = [observation('i', 'video', 91), observation(null, undefined, 92), observation('wrong', 'image_set', 93)]
  const f = fixture(t, { xhs__image_set: channel('i', 'image_set') }, rows)
  assert.equal((await f.run('xhs__image_set')).task.report.matched, 0)
  rows.push(observation('i', 'image_set', 1))
  const state = await f.run('xhs__image_set', 'account')
  assert.equal(state.task.report.matched, 1)
  assert.equal(state.accounts[0].platform, 'xhs__image_set')
  assert.deepEqual(state.accounts[0].items.map(i => i.id), ['wrong','i'])
  assert.equal(f.sync.mergeSnapshots(f.data)[0].metrics.观看数, 1)
})

test('mixed XHS inventory retains only the selected format and native IDs owned by that format', async () => {
  const items = ['video', 'image_set', undefined, undefined].map((contentType, i) => ({
    id: String(i + 1).repeat(24), title: '同名', contentType, values: ['100', '0', '3', '3', '0'],
  }))
  const page = { async goto() {}, async evaluate(fn) {
    if (fn.name === 'routeState') return 'ready'
    if (fn.name === 'readApi') return { id: 'a'.repeat(24), name: '测试' }
    if (fn.name === 'creatorList') return { items, total: items.length, kind: 'scroll', ended: true }
    assert.fail(fn.name)
  } }
  const result = await readDomestic(page, { platform: 'xhs', contentType: 'image_set', mode: 'account', account: '测试', works: [{ id: items[2].id }] })
  assert.deepEqual(result.rows.map(row => row.id), [items[1].id, items[2].id])
  assert.equal(result.complete, false)
})

test('WeChat reader keeps the native message and item tuple separate from the public slug', async () => {
  const node = (innerText, children = {}) => ({ innerText, textContent: innerText, getClientRects: () => [1],
    ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) } },
    querySelectorAll: key => children[key] ?? [], querySelector: key => children[key]?.[0] ?? null })
  const title = { ...node('文章'), href: 'https://mp.weixin.qq.com/s/abc' }
  const anchor = { ...node(''), href: 'https://mp.weixin.qq.com/cgi-bin/mpunderline?appmsg_id=9007199254740993&item_idx=2&send_time=1000' }
  const row = { ...node('', { 'a.weui-desktop-mass-appmsg__title': [title], 'a[href*="appmsg_id="]': [anchor] }), parentElement: { closest: () => null }, matches: () => false }
  const card = node('', { '.weui-desktop-mass-media': [row], '.weui-desktop-mass__status_text': [node('已发表')] })
  const document = node('', { '.publish_hover_content': [card] })
  let location
  const page = { async goto(url) { location = new URL(url) }, async evaluate(fn, arg) {
    if (fn.name === 'readIdentity') return { name: '测试', key: '测试' }
    if (!fn.name) return 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish'
    const { runInNewContext } = await import('node:vm')
    return runInNewContext(`(${fn})(arg)`, { document, location, arg, URL })
  } }
  const result = await readOther(page, { platform: 'wechat', account: '测试', works: [] })
  assert.equal(result.rows[0].id, '9007199254740993:2')
  assert.equal(result.rows[0].url, title.href)
})

test('comparison excludes other formats, accounts and repeated native IDs', () => {
  const platform = 'xhs__image_set', works = [], snapshots = []
  for (const [id, value] of [1, 2, 3, 10, 999, 888].entries()) {
    const target = { ...channel(String(id), 'image_set'), publishedAt: id === 3 ? '2026-06-05 08:00' : '2026-06-04 08:00' }
    works.push({ ...work({ [platform]: target }), id: String(id) })
    snapshots.push({ workId: String(id), platform: id === 4 ? 'xhs' : platform, account: id === 5 ? '其他' : target.account,
      platformWorkId: String(id), metrics: { 观看数: value }, capturedAt: target.publishedAt.replace('08:', '09:') })
  }
  snapshots.push({ ...snapshots[1] })
  const result = writtenComparison({ platform, work: works[3], snap: snapshots[3] }, { works, snapshots }, Date.parse)
  assert.deepEqual(result, { metric: '观看数', value: 10, median: 2, count: 3 })
})

test('Douyin video and image comments have independent native links, caches and review evidence', async t => {
  const db = new DatabaseSync(':memory:')
  const data = { works: [work({ douyin: channel('123'), douyin__image_set: channel('456', 'image_set') })], snapshots: [] }
  const comments = createWorkComments({ db, catalog: () => data, accountBinding(platform) { assert.equal(platform, 'douyin') },
    reader: async job => ({ hasMore: false, source: '抖音', items: [{ id: job.videoId, text: job.url, author: '读者', isAuthor: false,
      createdAt: '2026-06-10T12:00:00+08:00', replyCount: 0, canLoadReplies: false, replies: [] }] }) })
  t.after(() => db.close())
  for (const method of ['POST', 'GET']) for (const [platform, link] of [['douyin','video/123'], ['douyin__image_set','note/456']]) {
    const response = await comments.request(method, { workId: 'one', platform, ...(method === 'POST' && { action: 'refresh' }) })
    assert.equal(response.body.items[0].text, `https://www.douyin.com/${link}`)
  }
  const reviews = createWorkReviews({ db, catalog: () => data, spawnPi() { throw Error('offline') } })
  const result = reviews.create({ workId: 'one' }).body.review.packet.comments
  assert.deepEqual(result.channels.map(c => [c.platform, c.items[0].id]), [['douyin', '123'], ['douyin__image_set', '456']])
  reviews.stop()
})
