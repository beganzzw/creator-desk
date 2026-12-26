import test from 'node:test'
import assert from 'node:assert/strict'
import { fanReport, fanSummary } from '../ui/fan-report.mjs'

const today = '2026-01-02', yesterday = '2026-01-01', before = '2025-12-31'
const snap = (date, total, extra = {}) => ({ platform: 'wechat', account: '甲', date, total,
  source: '账号页', capturedAt: `${date} 10:00`, ...extra })
const change = (date, net, gained, lost, extra = {}) => ({ platform: 'wechat', account: '甲', date,
  net, gained, lost, source: '每日分析', capturedAt: `${date} 11:00`, ...extra })

test('完整自然日跨年，短区间向前补趋势，长区间含首尾', () => {
  const catalog = { accountRegistry: [{ platform: 'wechat', canonical: '甲' }] }
  for (const [period, start, end, length] of [
    ['today', today, today, 7], ['yesterday', yesterday, yesterday, 7],
    ['7d', '2025-12-26', yesterday, 7], ['30d', '2025-12-03', yesterday, 30],
    [{ start: '2025-12-01', end: yesterday }, '2025-12-01', yesterday, 32],
  ]) {
    const report = fanReport(catalog, today, period)
    const { trend } = report.rows[0]
    assert.deepEqual([report.start, report.end, trend.length, trend.at(-1).date], [start, end, length, end])
    assert.ok(trend.some(p => p.date === start))
    assert.ok(trend.every(p => p.net === null && p.total === null && p.source === null && p.capturedAt === null))
  }
})

test('平台内容类型和别名合并，保留无采集账号、跨平台同名账号及真实零', () => {
  const catalog = {
    accountRegistry: [{ platform: 'wechat', canonical: '甲' }, { platform: 'wechat__article', canonical: '旧名' },
      { platform: 'xhs', canonical: '甲' }],
    accountAliases: [{ platform: 'wechat', account: '旧名', canonical: '甲' }],
    works: [{ channels: { youtube: { configuredAccount: '乙 (@demo)' }, wechat__image_set: { account: '旧名' } } }],
    followerSnapshots: [snap(today, 0, { account: '旧名', platform: 'wechat__article' })],
    followerChanges: [change(today, 0, 0, null, { platform: 'wechat__image_set' })],
  }
  const { rows, summary } = fanReport(catalog, today, 'today')
  assert.deepEqual(rows.map(r => [r.platform, r.account, r.total]), [['wechat', '甲', 0], ['xhs', '甲', null], ['youtube', '乙', null]])
  assert.deepEqual(summary, { total: 0, net: 0, gained: 0, lost: null, approximate: false, count: 1,
    netCount: 1, gainedCount: 1, lostCount: 0, totalCount: 1 })
  assert.deepEqual(fanSummary(rows.slice(1)), fanReport({}, today, 'today').summary)
})

test('原生净增优先，同日按采集时刻去重，沿用原始来源与时间', () => {
  const native = change(yesterday, -2, 1, 3, { source: { title: '日报', href: '/asset/day' } })
  const { rows: [row] } = fanReport({
    followerSnapshots: [snap(before, 9), snap(yesterday, 8), snap(today, 11)],
    followerChanges: [native, change(yesterday, 99, 99, 0, { capturedAt: `${yesterday}T02:00:00Z` })],
  }, today, 'yesterday')
  assert.deepEqual(row.trend.at(-1), { date: yesterday, total: 8, net: -2, approximate: false, gained: 1, lost: 3,
    source: native.source, capturedAt: native.capturedAt })
  assert.deepEqual([row.total, row.net, row.approximate, row.date, row.capturedAt], [8, -2, false, yesterday, native.capturedAt])
})

test('今日仅比较今天和昨天的末次快照，旧快照保留日期，不能填补趋势或推算新增取关', () => {
  const { rows: [a, b], summary } = fanReport({ followerSnapshots: [snap(yesterday, 7), snap(today, 5),
    snap(today, 8, { capturedAt: `${today} 09:00` }), snap(before, 0, { account: '乙' }), snap(yesterday, 4, { account: '乙' })] }, today, 'today')
  assert.deepEqual([a.total, a.net, a.gained, a.lost, a.approximate], [5, -2, null, null, true])
  assert.equal(a.trend.at(-1).source, '账号页')
  assert.deepEqual([b.total, b.date, b.net, b.trend.at(-1).total], [4, yesterday, null, null])
  assert.deepEqual([summary.total, summary.net, summary.netCount, summary.approximate], [9, -2, 1, true])
})

test('自定义区间按指标逐日核对，快照仅补净增，排除趋势前缀', () => {
  const catalog = { followerSnapshots: [snap(yesterday, 9), snap(today, 10)],
    followerChanges: [change(before, 99, 99, 0), change(yesterday, 3, 5, 2), change(today, null, 0, null)] }
  const period = { start: yesterday, end: today }
  const { summary } = fanReport(catalog, today, period)
  assert.deepEqual([summary.net, summary.gained, summary.lost, summary.approximate], [4, 5, null, true])
  const incomplete = fanReport({ followerChanges: [change(yesterday, 3, 5, 2)] }, today, period)
  assert.deepEqual(incomplete.summary, fanSummary([]))
  assert.equal(incomplete.rows[0].trend.at(-2).net, 3)
})

test('无日报时仅精确区间边界可计算近似净变化，中间缺日仍留空', () => {
  const report = start => fanReport({ followerSnapshots: [snap(start, 12), snap(yesterday, 12), snap(today, 15)] }, today, '7d')
  const { rows: [row] } = report('2025-12-25')
  assert.deepEqual([row.net, row.gained, row.lost, row.approximate], [0, null, null, true])
  assert.ok(row.trend.every(point => point.net === null))
  assert.equal(report('2025-12-24').summary.net, null)
})
