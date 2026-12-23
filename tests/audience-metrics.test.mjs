import test from 'node:test'
import assert from 'node:assert/strict'
import { aliasMap, accountOverview, analyzedWork, followerReport, releaseComparison } from '../ui/audience-metrics.mjs'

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

test('各账号一览按平台与账号独立汇总粉丝、作品与原生表现，保留零值与覆盖度', () => {
  const catalog = {
    works: [
      { id: 'w1', title: '作品1', channels: {
        xhs: { status: 'published', account: '小红书A', publishedAt: '2026-12-08 09:00' },
        youtube: { status: 'published', account: 'YT-Main', publishedAt: '2026-12-07 10:00' },
      } },
      { id: 'w2', title: '作品2', channels: {
        xhs: { status: 'published', account: '小红书A', publishedAt: '2026-12-01 09:00' },
        youtube: { status: 'published', account: 'YT-Alt', publishedAt: '2026-12-06 10:00' },
        channels: { status: 'published', publishedAt: '2026-12-05 08:00' },
      } },
      { id: 'w3', title: '表情1', channels: {
        stickers: { status: 'listed', account: '表情号', publishedAt: '2026-11-06' },
      } },
      { id: 'w4', title: '表情2', channels: {
        stickers: { status: 'approved', account: '表情号' },
        douyin: { status: 'prepared' },
      } },
    ],
    snapshots: [
      snap('w1', 'xhs', { 观看数: 120 }, { account: '小红书A', capturedAt: '2026-12-08 10:00' }),
      snap('w1', 'xhs', { 观看数: 999 }, { account: '别的号', capturedAt: '2026-12-08 11:00' }),
      snap('w2', 'xhs', { 观看数: 0 }, { account: '小红书A', capturedAt: '2026-12-07 10:00', approximateMetrics: ['观看数'] }),
      snap('w2', 'xhs', { 观看数: 50 }, { account: '小红书A', capturedAt: '2026-12-06 10:00' }),
      snap('w2', 'channels', { 播放次数: 88 }, { account: '视频号A', capturedAt: '2026-12-08 09:30' }),
      snap('w3', 'stickers', { 累计发送: 553 }, { account: '表情号', capturedAt: '2026-12-08 10:40' }),
      snap('w4', 'stickers', { 累计发送: 999 }, { account: '表情号', capturedAt: '2026-12-08 10:45' }),
    ],
    followerSnapshots: [
      point('小红书A', '2026-12-01', 18),
      point('小红书A', today, 21),
      point('B站号', today, 17, { platform: 'bilibili' }),
      point('抖音号', today, 0, { platform: 'douyin' }),
    ],
  }
  const { rows, summary } = accountOverview(catalog, today)
  assert.deepEqual(rows.map(r => `${r.platform}:${r.account}`), [
    'xhs:小红书A', 'bilibili:B站号', 'douyin:抖音号', 'stickers:表情号', 'channels:视频号A', 'youtube:YT-Alt', 'youtube:YT-Main',
  ])
  const xhs = rows[0]
  assert.equal(xhs.followers, 21)
  assert.deepEqual(xhs.weekDelta, { value: 3, approximate: false })
  assert.equal(xhs.published, 2)
  assert.equal(xhs.covered, 2)
  assert.equal(xhs.primaryTotal, 120)
  assert.equal(xhs.primaryApprox, true)
  const dy = rows.find(r => r.platform === 'douyin')
  assert.equal(dy.followers, 0)
  assert.equal(dy.published, 0)
  const ch = rows.find(r => r.platform === 'channels')
  assert.equal(ch.account, '视频号A')
  assert.equal(ch.published, 1)
  assert.equal(ch.primaryTotal, 88)
  const st = rows.find(r => r.platform === 'stickers')
  assert.equal(st.followers, null)
  assert.equal(st.published, 1)
  assert.equal(st.approved, 1)
  assert.equal(st.primaryTotal, 553)
  assert.equal(summary.accountCount, 7)
  assert.equal(summary.followerAccounts, 3)
  assert.equal(summary.publishingAccounts, 5)
  assert.equal(summary.liveChannels, 6)
  assert.equal(summary.coveredChannels, 4)
  assert.equal(summary.missingChannels, 2)
  assert.deepEqual(summary.missingByPlatform, [{ platform: 'youtube', count: 2 }])
  assert.equal(summary.recentPublishedCount, 4)
  assert.equal(summary.pendingCounts.approved, 1)
  assert.equal(summary.pendingCounts.prepared, 1)
})

test('同一频道的不同账号写法归为一行，保留无 handle 的写法与其它平台名称', () => {
  const catalog = {
    works: [
      { id: 'a', title: 'A', channels: { youtube: { status: 'published', account: 'Demo Creator (@demo-channel)', publishedAt: '2026-12-08 00:00' } } },
      { id: 'b', title: 'B', channels: { youtube: { status: 'published', account: 'Demo Creator', publishedAt: '2026-12-09 09:37' } } },
    ],
    snapshots: [],
    followerSnapshots: [
      { platform: 'youtube', account: 'Demo Creator (@demo-channel)', date: today, total: 12, capturedAt: `${today}T10:00:00+08:00`, source: '后台' },
      { platform: 'xhs', account: '示例（讲师）', date: today, total: 21, capturedAt: `${today}T10:00:00+08:00`, source: '后台' },
    ],
  }
  const { rows } = accountOverview(catalog, today)
  const youtube = rows.filter(row => row.platform === 'youtube')
  assert.equal(youtube.length, 1)
  assert.equal(youtube[0].account, 'Demo Creator')
  assert.equal(youtube[0].followers, 12)
  assert.equal(youtube[0].published, 2)
  assert.equal(rows.find(row => row.platform === 'xhs').account, '示例（讲师）')
})

test('自定义账号归属把同一平台的多个名称合并展示，也可恢复默认', () => {
  const aliases = aliasMap([
    { platform: 'xhs', account: '示例', canonical: '示例创作者' },
    { platform: 'xhs', account: '示例创作者', canonical: '示例创作者' },
    { platform: 'youtube', account: 'Demo Creator (@demo-channel)', canonical: 'Demo Creator' },
  ])
  const catalog = {
    works: [
      { id: 'a', title: 'A', channels: { xhs: { status: 'published', account: '示例', publishedAt: '2026-12-08 09:00' } } },
      { id: 'b', title: 'B', channels: { xhs: { status: 'published', account: '示例创作者', publishedAt: '2026-12-07 09:00' } } },
      { id: 'c', title: 'C', channels: { youtube: { status: 'published', account: 'Demo Creator', publishedAt: '2026-12-09 09:37' } } },
    ],
    snapshots: [
      snap('a', 'xhs', { 观看数: 20 }, { account: '示例' }),
      snap('b', 'xhs', { 观看数: 30 }, { account: '示例创作者' }),
    ],
    followerSnapshots: [
      point('示例', '2026-12-01', 10),
      point('示例创作者', today, 25),
    ],
    accountAliases: [
      { platform: 'xhs', account: '示例', canonical: '示例创作者' },
      { platform: 'xhs', account: '示例创作者', canonical: '示例创作者' },
    ],
    accountRegistry: [{ platform: 'xhs', account: '示例创作者', canonical: '示例创作者' }],
  }
  const report = followerReport(catalog.followerSnapshots, today, aliases)
  assert.equal(report.accounts.length, 1)
  assert.equal(report.accounts[0].account, '示例创作者')
  assert.equal(report.gains[1].total, 15)
  assert.equal(report.accounts[0].days.size, 2)
  const { rows } = accountOverview(catalog, today, report, { aliases })
  const xhs = rows.find(row => row.platform === 'xhs')
  assert.equal(xhs.account, '示例创作者')
  assert.equal(xhs.published, 2)
  assert.equal(xhs.primaryTotal, 50)
  assert.equal(rows.filter(row => row.platform === 'youtube').length, 1)
})

test('空目录时各账号一览返回空列表与零汇总', () => {
  const { rows, summary } = accountOverview({ works: [], snapshots: [], followerSnapshots: [] }, today)
  assert.deepEqual(rows, [])
  assert.equal(summary.accountCount, 0)
  assert.equal(summary.liveChannels, 0)
  assert.equal(summary.coveredChannels, 0)
})

test('净增先找目标日，等距取较早日，周月容差分别为 1 和 3 天，今日不放宽', () => {
  const data = [point('a',today,10),point('a','2026-12-02',5),point('a','2026-11-30',1),
    point('a','2026-11-05',15),point('a','2026-12-06',3),point('a','2026-11-12',20)]
  const report = followerReport(data, today)
  assert.deepEqual(report.gains.map(g=>g.total),[null,9,-5])
  assert.equal(report.gains[1].rows[0].start.date,'2026-11-30')
  assert.equal(report.gains[2].approximate,true)
  assert.deepEqual(accountOverview({works:[],followerSnapshots:data},today,report).rows[0].weekDelta,{value:9,approximate:true})
  const exact = followerReport([...data,point('a','2026-12-01',10)],today)
  assert.equal(exact.gains[1].total,0)
  assert.equal(exact.gains[1].approximate,false)
  const late = followerReport([data[0],data[1],point('a','2026-11-11',0)],today)
  assert.deepEqual(late.gains.map(g=>g.total),[null,5,10])
  const short = followerReport([data[0],data[4],data[5]],today)
  assert.deepEqual(short.gains.map(g=>g.total),[null,null,null])
  assert.equal(short.accounts[0].recorded.value,-10)
})

test('趋势仅沿用先前最多 14 天的值，跨月保留真零，缺少今天不计算净增', () => {
  const data = [point('a','2026-11-08',9),point('b','2026-12-01',0),point('a',today,11)]
  const report = followerReport(data,today)
  assert.equal(report.trend[0].carried.total,9)
  assert.equal(report.trend.find(d=>d.date==='2026-11-22').carried.total,9)
  assert.equal(report.trend.find(d=>d.date==='2026-11-23').carried.total,null)
  assert.equal(report.trend.at(-1).carried.total,0)
  assert.equal(report.trend.at(-1).total,11)
  assert.equal(report.accounts[1].days.size,1)
  assert.equal(report.accounts[1].recorded,undefined)
  assert.deepEqual(report.gains.map(g=>g.total),[null,null,2])
})
