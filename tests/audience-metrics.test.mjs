import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzedWork, followerReport, releaseComparison } from '../ui/audience-metrics.mjs'

const today = '2026-12-08'
const point = (account, date, total, extra = {}) => ({ platform: 'xhs', account, date, total, capturedAt: `${date}T10:00:00+08:00`, source: '账号后台', ...extra })
const work = (id, date, ids) => ({ id, title: id, channels: Object.fromEntries(ids.map(p => [p, { status: 'published', account: 'a', publishedAt: date }])) })
const snap = (workId, platform, metrics, extra = {}) => ({ workId, platform, metrics, capturedAt: '2026-12-08 09:38', ...extra })

test('粉丝按账号末次观测合计，净增按精确日期配对，部分账号保留真实零与负数', () => {
  const p = [point('a', today, 9, { capturedAt: '2026-12-07T16:03:00Z' }), point('a', today, 6),
    point('a', '2026-12-07', 8), point('a', '2026-12-01', 6, { approximate: true }),
    point('b', '2026-12-01', 3), point('b', today, 4, { platform: 'douyin' }), point('b', '2026-12-07', 4, { platform: 'douyin' }),
    point('c', today, 0), point('new', '2026-12-09', 300)]
  const r = followerReport(p, today)
  assert.equal(r.latest.total, 13)
  assert.equal(r.accounts.length, 4)
  assert.deepEqual(r.latest.platforms.map(x => [x.platform, x.value]), [['xhs', 9], ['douyin', 4]])
  assert.deepEqual(r.gains.map(g => [g.total, g.rows.length]), [[-2, 2], [0, 1], [null, 0]])
  assert.equal(r.gains[1].approximate, true)
  assert.equal(r.trend.length, 30)
  assert.equal(r.trend.at(-1).total, 10)
  assert.equal(r.trend.at(-1).rows.length, 3)
  assert.equal(r.trend.find(d => d.date === '2026-12-06').total, null)
  assert.equal(r.trend[0].date, '2026-11-09')
})

test('旧目录和错误记录留空，间隔超过一日的旧增量不能标作今日', () => {
  assert.equal(followerReport(undefined, today).latest.total, null)
  const r = followerReport([point('a', '2026-12-06', 0), point('a', '2026-12-07', 5), point('a', today, null),
    point('a', today, '0'), point('b', '2026-02-31', 999), point('a', today, -1), point('c', today, 100, { capturedAt: '' })], today)
  assert.equal(r.latest.total, 5)
  assert.equal(r.trend.at(-3).total, 0)
  assert.equal(r.trend.at(-1).total, null)
  assert.equal(r.gains[0].total, null)
  const month = followerReport([point('a', '2026-11-08', 40), point('a', today, 20)], today)
  assert.deepEqual(month.gains.map(g => g.total), [null, null, -20])
})

test('首发日的前七天日均只取同组账号都具备相邻日记录的日期', () => {
  const p = [point('a', today, 11), point('a', '2026-12-07', 12), point('a', '2026-12-06', 10), point('a', '2026-12-05', 5),
    point('b', today, 21), point('b', '2026-12-07', 20), point('b', '2026-12-06', 21, { approximate: true })]
  const { release, history, average, approximate } = releaseComparison(followerReport(p, today).accounts, today)
  assert.equal(release.total, 0)
  assert.equal(history.length, 1)
  assert.equal(average, 1)
  assert.equal(approximate, true)
  assert.equal(releaseComparison([], today).average, null)
})

test('选最近有单平台达 200 的已发作品，首发日转北京时区，忽略排期与无效快照', () => {
  const a = work('09', today, ['channels', 'xhs'])
  const b = work('08', '2026-12-06T16:20:00Z', ['channels', 'xhs'])
  b.channels.xhs.publishedAt = today
  b.channels.douyin = { status: 'planned', scheduledAt: today }
  const c = work('Day10', '2026-12-01', ['douyin'])
  const catalog = { works: [a, c, b], snapshots: [snap('09', 'channels', { 播放次数: 198 }), snap('09', 'xhs', { 观看数: 21 }),
    snap('08', 'channels', { 播放次数: 210, 点赞数: 1, 推荐数: 0, 评论数: 0, 分享数: 0 }), snap('08', 'xhs', { 观看数: 2 }),
    snap('Day10', 'douyin', { 播放次数: 201 }), snap('08', 'channels', { 播放次数: 10 }, { capturedAt: '2026-12-08 07:38' }),
    snap('08', 'douyin', { 播放次数: 999 }), snap('09', 'xhs', { 观看数: 201 }, { account: 'other' })] }
  const { sample } = analyzedWork(catalog, today)
  assert.equal(sample.work.id, '08')
  assert.equal(sample.date, '2026-12-07')
  assert.equal(sample.views, 212)
  assert.equal(sample.platforms[0].rate, null)
  assert.equal(sample.platforms[0].saves, null)
})

test('同一作品与快照的完整互动计数；保留零值、约数，排除百分比和人数', () => {
  const a = work('sample', today, ['douyin', 'xhs', 'wechat', 'youtube'])
  const catalog = { works: [a], snapshots: [snap(a.id, 'douyin', { 播放次数: 200, 点赞数: 8, 评论数: 2, 收藏数: 0, 分享数: 0 }, { approximateMetrics: ['播放次数'] }),
    snap(a.id, 'wechat', { 阅读人数: 2000 }), snap(a.id, 'xhs', { 观看数: 400, 点赞数: 5, 评论数: 3, 收藏数: 8, 分享数: 4 }, { units: { 点赞数: '%' } }),
    snap(a.id, 'youtube', { 观看次数: 300, 点赞比: 99, 评论数: 0, 收藏数: null }),
    snap(a.id, 'xhs', { 观看数: 400, 点赞数: 5, 评论数: 3, 收藏数: 8, 分享数: 4 }, { capturedAt: '2026-12-08 03:00' })] }
  const { sample } = analyzedWork(catalog, today)
  assert.equal(sample.published, 4)
  assert.equal(sample.views, 900)
  assert.deepEqual(sample.platforms.map(r => [r.platform, r.rate, r.saves]), [['xhs', null, 2], ['youtube', null, null], ['douyin', 5, 0]])
  assert.equal(sample.platforms.at(-1).rateApprox, true)
})

test('低样本、无实际日期和无播放快照分别给出可识别结果', () => {
  assert.match(analyzedWork({ works: [] }, today).reason, /尚无登记/)
  const a = work('a', undefined, ['douyin'])
  a.channels.douyin.scheduledAt = today
  assert.match(analyzedWork({ works: [a] }, today).reason, /缺少.*快照/)
  const data = views => ({ works: [a], snapshots: [snap(a.id, 'douyin', { 播放次数: views })] })
  assert.match(analyzedWork(data(50), today).reason, /50/)
  const { sample } = analyzedWork(data(199), today)
  assert.equal(sample.date, undefined)
  assert.equal(sample.platforms[0].rate, null)
})
