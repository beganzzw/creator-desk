import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReviewAdvice } from '../ui/review-advice.mjs'

const hour = 3_600_000
const start = Date.parse('2026-02-12T09:00:00+08:00')
const stamp = ms => new Date(ms).toISOString()
function sample(platform = 'douyin', metrics = { 播放次数: 320 }, release = start, id = 'current') {
  const channel = { account: '甲', publishedAt: stamp(release), status: 'published' }
  const work = { id, series: '同系列', channels: { [platform]: channel } }
  const snap = { workId: id, platform, account: '甲', capturedAt: stamp(release + 24 * hour), source: { title: '作品管理' }, metrics }
  return { workId: id, platform, work, snap }
}
function panel(metrics, window = '单作品详情当前快照（后台未标注统计起止时间）') {
  return { source: '单作品详情', window, metrics }
}
function advice(row, peers = []) {
  const catalog = { works: [row, ...peers].map(r => r.work), snapshots: [row, ...peers].map(r => r.snap).filter(Boolean) }
  const before = structuredClone({ row, catalog })
  const result = buildReviewAdvice(row, catalog)
  for (const name of ['headline', 'evidence', 'action', 'verify', 'basis']) assert.ok(typeof result[name] === 'string' && result[name].length, name)
  assert.ok(['collect', 'preserve', 'experiment'].includes(result.kind))
  assert.deepEqual({ row, catalog }, before)
  return result
}

test('the opening experiment uses the two measured picker rates, the list count and Beijing publication age', () => {
  const row = sample('douyin', { 播放次数: 244, 评论数: 3 })
  row.work.channels.douyin.publishedAt = '2026-12-07 13:16 +08:00'
  row.snap.capturedAt = '2026-12-08 10:39:56.935'
  row.snap.metricGroups = [panel({ '2秒跳出率': 38.49, '5秒完播率': 35.25 })]
  const a = advice(row)
  assert.equal(a.kind, 'experiment')
  assert.match(a.evidence, /244次.*38\.49%.*35\.25%.*无足够.*对照/)
  assert.match(a.action, /只换首镜.*第 0 秒/)
  assert.match(a.verify, /21 小时 24 分钟.*2秒跳出率.*下降.*5秒完播率/)
  assert.match(a.basis, /作品管理.*10:39:56.*单作品详情.*后台未标注/)
})

test('小红书 separates a low-sample diagnosis from a still-updating base panel', () => {
  const row = sample('xhs', { 观看数: 21, 点赞数: 2 })
  row.snap.metricGroups = [panel({ 完播率: 0 }, '部分数据统计中，次日可查看'),
    { ...panel({ '5秒完播率': null }, '数据更新至02-13 00:00'), source: '开头吸引力', reason: 'low_sample' }]
  const a = advice(row)
  assert.equal(a.kind, 'collect')
  assert.match(a.headline, /诊断受限/)
  assert.match(a.evidence, /21次.*仍在统计.*样本不足/)
  assert.match(a.verify, /次日.*100.*开头吸引力/)
  assert.match(a.basis, /次日可查看.*开头吸引力.*02-13 00:00/)
  assert.doesNotMatch(a.evidence, /5秒完播率 0/)
})

test('history uses closest age once per distinct older release and the median of per-work interaction rates', () => {
  const row = sample('wechat', { 阅读人数: 400, 分享人数: 48 })
  const peer = (index, shares) => sample('wechat', { 阅读人数: 200, 分享人数: shares }, start - index * 48 * hour, `old${index}`)
  const p1 = peer(1, 2), p2 = peer(2, 6), p3 = peer(3, 10), p4 = peer(4, 18)
  p2.snap.platformWorkId = 'shared-id'
  const repeated = structuredClone(p1)
  repeated.snap.capturedAt = stamp(Date.parse(p1.snap.capturedAt) + hour)
  repeated.snap.metrics.分享人数 = 200
  const alias = structuredClone(p2)
  alias.snap.workId = alias.work.id = 'second-local-id'
  const otherSeries = peer(5, 190), otherAccount = peer(6, 190), missingAccount = peer(7, 190), badUnit = peer(8, 190)
  otherSeries.work.series = '别的系列'
  otherAccount.snap.account = '乙'
  delete missingAccount.snap.account
  badUnit.snap.units = { 分享人数: '次' }
  const wrongWindow = peer(9, 190), wrongAge = peer(10, 190), unknownRelease = peer(11, 190), tiny = peer(12, 90)
  wrongWindow.snap.window = '近七天'
  wrongAge.snap.capturedAt = stamp(Date.parse(wrongAge.snap.capturedAt) + 3 * hour)
  unknownRelease.work.channels.wechat.publishedAt = '2026-02-01'
  tiny.snap.metrics.阅读人数 = 100
  const otherPlatform = sample('douyin', { 阅读人数: 200, 分享人数: 190 }, start - hour, 'other')
  const a = advice(row, [p1, p2, p3, p4, repeated, alias, otherSeries, otherAccount, missingAccount, badUnit, wrongWindow,
    wrongAge, unknownRelease, tiny, otherPlatform, peer(-1, 190), structuredClone(row)])
  assert.equal(a.kind, 'preserve')
  assert.match(a.evidence, /每百名读者的分享人数 12人.*4 件历史作品.*中位数为 4人/)
  assert.match(a.action, /复用/)
  row.snap.metrics.分享人数 = 4
  assert.equal(advice(row, [p1,p2,p3]).kind, 'experiment')
  assert.match(advice(row, [p1, repeated, p2, alias]).evidence, /无足够/)
})

test('a detail panel uses the platform cutoff age, source and window independently of its list', () => {
  const note = (i, click) => {
    const release = start - i * 24 * hour
    const row = sample('xhs', { 观看数: 170 }, release, `note${i}`)
    const date = stamp(release + 24 * hour).slice(5, 10)
    row.snap.metricGroups = [panel({ 封面点击率: click }, `数据更新至${date} 00:00`)]
    return row
  }
  const row = note(0, 3), peers = [note(1, 4), note(2, 5), note(3, 9)]
  const wrongWindow = note(4, 80), wrongSource = note(5, 80), wrongCutoff = note(6, 80)
  wrongWindow.snap.metricGroups[0].window = '数据实时更新'
  wrongSource.snap.metricGroups[0].source = '账号数据'
  wrongCutoff.snap.metricGroups[0].window = '数据更新至02-07 07:00'
  const a = advice(row, [...peers,wrongWindow,wrongSource,wrongCutoff])
  assert.match(a.evidence, /3 件历史作品.*封面点击率中位数为 5%/)
  assert.match(a.verify, /15 小时 0 分钟/)
  assert.match(a.action, /只换封面主图/)
})

test('separate detail uses its own qualified observation and rejects uncertain account, work or native identity', () => {
  const row = sample('douyin', { 播放次数: 900, 评论数: 20 })
  row.snap.platformWorkId = 'verified'
  const detail = { ...row.snap, metrics: { 播放次数: 240 }, capturedAt: stamp(start + 5 * hour), metricGroups: [panel({ '2秒跳出率': 22 })] }
  const a = advice({ ...row, analysis: detail })
  assert.match(a.evidence, /240次.*22%/)
  assert.doesNotMatch(a.evidence, /900/)
  assert.match(a.verify, /5 小时/)
  for (const patch of [{ account: '' }, { account: '乙' }, { workId: 'other' }, { platform: 'xhs' }, { platformWorkId: 'other' },
    { platformWorkId: null }, { capturedAt: stamp(start + 25 * hour) }, { metrics: { 播放次数: 15 } }]) {
    assert.doesNotMatch(advice({ ...row, analysis: { ...detail, ...patch } }).evidence, /2秒跳出率/)
  }
  row.snap.account = '乙'
  assert.equal(advice(row).kind, 'collect')
})

test('real zero, missing field, pending and absent snapshots each request a timed collection', () => {
  for (const [row, match] of [[sample('wechat', { 阅读人数: 0 }), /阅读人数 0人/], [sample('wechat', { 阅读人数: null }), /缺少/],
    [sample('wechat', { 阅读人数: '—' }), /缺少/], [{ ...sample(), snap: undefined }, /尚无/]]) {
    const a = advice(row)
    assert.equal(a.kind, 'collect')
    assert.match(a.evidence, match)
    assert.match(a.verify, /次日/)
  }
  assert.match(advice({ ...sample(), snap: null, status: 'running' }).headline, /采集中/)
  const row = sample('youtube', { 观看次数: 999 })
  row.snap.status = 'collecting'
  assert.equal(advice(row).kind, 'collect')
})

test('perfect exit and retention readings prompt replication at the same age', () => {
  for (const [metric, value] of [['2秒跳出率', 0], ['2秒退出率', 0], ['5秒完播率', 100], ['完播率', 100]]) {
    const row = metric === '2秒退出率' ? sample('xhs', { 观看数: 320 }) : sample()
    row.snap.metricGroups = [panel({ [metric]: value })]
    const a = advice(row)
    assert.equal(a.kind, 'preserve')
    assert.match(a.action, /沿用|相同|同一/)
    assert.match(a.verify, /相同时长.*保持/)
    assert.doesNotMatch(a.verify, /下降|上升/)
  }
})

test('rounded endpoints require another reading instead of a preservation or an impossible improvement', () => {
  for (const [name, value] of [['2秒跳出率', 0], ['5秒完播率', 100]]) {
    const row = sample()
    row.snap.metricGroups = [{ ...panel({ [name]: value }), approximateMetrics: [name] }]
    const a = advice(row)
    assert.equal(a.kind, 'collect')
    assert.match(a.evidence, /约 (0|100)%/)
    assert.match(a.verify, /次日.*精确值/)
    assert.doesNotMatch(a.verify, /下降|上升/)
  }
})

test('repeated local registrations of the same article URL do not supply independent peers', () => {
  const row = sample('wechat', { 阅读人数: 300, 分享人数: 15 })
  const peers = [1, 2, 3].map(i => sample('wechat', { 阅读人数: 300, 分享人数: 5 }, start - i * 48 * hour, `local${i}`))
  peers[0].work.channels.wechat.url = peers[1].work.channels.wechat.url = 'https://mp.weixin.qq.com/s/shared'
  peers[1].snap.platformWorkId = 'native'
  assert.match(advice(row, peers).evidence, /无足够/)
})

test('each platform uses a measured native field and preserves its unit', () => {
  for (const [platform, metrics, expected] of [
    ['channels', { 播放次数: 320, 推荐数: 32 }, /推荐数 32次/],
    ['wechat', { 阅读人数: 320, 留言条数: 32 }, /留言条数 32条/],
    ['bilibili', { 播放次数: 320, 投币数: 32 }, /投币数 32枚/],
    ['youtube', { 观看次数: 320, 点赞比: 81.5 }, /点赞比 81.5%/],
    ['kuaishou', { 播放量: 320, 分享数: 32 }, /分享数 32次/],
    ['zhihu', { 播放总量: 320, 赞同总数: 32 }, /赞同总数 32次/],
    ['stickers', { 累计下载: 32, 累计发送: 320 }, /累计发送 320次.*每百次下载的发送次数 1,000次/],
  ]) {
    const a = advice(sample(platform, metrics))
    assert.equal(a.kind, 'experiment')
    assert.match(a.evidence, expected)
    assert.match(a.evidence, /无足够/)
    assert.match(a.verify, /相同时长/)
  }
})

test('a comparable weakness outranks a strong earlier field, with reverse direction for exits and no ranking of different units', () => {
  const row = sample()
  row.snap.metricGroups = [panel({ '2秒跳出率': 2, '5秒完播率': 35, 平均播放时长: 20 })]
  const peers = [1, 2, 3].map(i => {
    const p = sample('douyin', { 播放次数: 320 }, start - i * 48 * hour, `previous${i}`)
    p.snap.metricGroups = [panel({ '2秒跳出率': 15, '5秒完播率': 52, 平均播放时长: 200 })]
    return p
  })
  const weak = advice(row, peers)
  assert.equal(weak.kind, 'experiment')
  assert.match(weak.headline, /5秒完播率低于历史中位数/)
  assert.match(weak.evidence, /中位数为 52%/)
  row.snap.metricGroups[0].metrics = { '2秒跳出率': 30, '5秒完播率': 100 }
  assert.match(advice(row, peers).headline, /2秒跳出率高于历史中位数/)
  row.snap.metricGroups[0].metrics = { '2秒跳出率': 15, '5秒完播率': 75 }
  const keep = advice(row, peers)
  assert.equal(keep.kind, 'preserve')
  assert.match(keep.headline, /5秒完播率高于历史中位数/)
})

test('moderate video traffic with verified zero recommendations supports one experiment at the same age', () => {
  const row = sample('channels', { 播放次数: 198, 推荐数: 0, 分享数: 0, 评论数: null })
  const a = advice(row)
  assert.equal(a.kind, 'experiment')
  assert.match(a.evidence, /198次.*推荐数 0次.*分享数 0次.*样本有限/)
  assert.doesNotMatch(a.evidence, /评论数|偏低/)
  assert.match(a.action, /只加一句/)
  assert.match(a.verify, /相同时长.*播放次数和推荐数/)
  row.snap.metrics.推荐数 = row.snap.metrics.分享数 = null
  assert.equal(advice(row).kind, 'collect')
})

test('zero article readers prompts delivery checks even if the catalogue contains followers', () => {
  const row = sample('wechat', { 阅读人数: 0, 粉丝数: 8000 })
  const a = advice(row)
  assert.equal(a.kind, 'collect')
  assert.match(a.action, /群发.*送达.*入口/)
  assert.match(a.evidence, /阅读人数 0人.*粉丝数需另查/)
  assert.match(a.verify, /次日.*阅读人数/)
  assert.doesNotMatch(a.action, /标题|改稿/)
})

test('a sticker album uses downloads and sends even when unrelated fields exist', () => {
  const row = sample('stickers', { 累计下载: 198, 累计发送: 400, 播放次数: 999, 完播率: 99 })
  const a = advice(row)
  assert.match(a.evidence, /累计下载 198次.*累计发送 400次/)
  assert.match(a.verify, /下期上架后相同时长/)
  assert.doesNotMatch(Object.values(a).join(' '), /播放|观看|完播/)
})

test('date-only and approximate measurements stay identifiable and do not establish a historical ranking', () => {
  const row = sample('bilibili', { 播放次数: 320, 收藏数: 11 })
  row.work.channels.bilibili.publishedAt = '2026-02-12'
  row.snap.approximateMetrics = ['播放次数']
  const peers = [1, 2, 3].map(i => sample('bilibili', { 播放次数: 320, 收藏数: 20 }, start - i * 48 * hour, `old${i}`))
  const a = advice(row, peers)
  assert.match(a.evidence, /播放次数 约 320次.*每百次播放的收藏数 约 .*无足够/)
  assert.match(a.verify, /缺少精确发布时长.*24 小时/)
})
