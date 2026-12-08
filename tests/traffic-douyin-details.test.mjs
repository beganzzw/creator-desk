import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { readDouyinDetails } from '../scripts/traffic-douyin-details.mjs'

const identity = { id: '71', name: 'fixture' }
const row = (id = '101') => ({ id, url: `https://www.douyin.com/video/${id}`, title: '作品',
  publishedAt: new Date((1796186504 + Number(id)) * 1000).toISOString(), metrics: { 播放次数: 1240, 评论数: 0 } })
const base = [
  ['完播率', 'completion_rate', '0.106267', '10.63', '%'],
  ['平均播放时长', 'avg_view_second', '4.978613', '5', '秒'],
  ['2s跳出率', 'bounce_rate_2s', '0.303305', '30.33', '%'],
  ['5s完播率', 'completion_rate_5s', '0', '0.00', '%'],
  ['平均播放占比', 'avg_view_proportion', '0.436720', '43.67', '%'],
]
function element(innerText, children = {}) {
  return { innerText, querySelectorAll: selector => children[selector] ?? [], getClientRects: () => [1] }
}
function fixture(options = {}) {
  const visits = [], after = [], sampled = options.fields || base
  let location, document
  const page = {
    async goto(url, { timeout }) {
      const id = url.split('/').at(-1)
      visits.push(id)
      assert.ok(timeout <= 5000)
      if (options.fail) throw Error('navigation timeout')
      location = new URL(options.redirect || url)
      const titles = sampled.map(([title,, ,value,unit]) => {
        const label = element(title)
        label.parentElement = element('', { '[class*="metric-item__value-"]:not([class*="value-wrapper"])': [element(value)],
          '[class*="metric-item__unit-"]': [element(unit)], '[class*="metric-item__subtitle-"]': [element('比往期+54.57%')] })
        return label
      })
      const picker = element('', { '[class*="metric-item__title-"]': titles })
      picker.__reactFiber$fixture = { memoizedProps: { configs: sampled.map(([title,key]) => ({ title,key })),
        currentItem: { id, user_id: identity.id, create_time: String(Date.parse(row(id).publishedAt) / 1000),
          metrics: Object.fromEntries(sampled.map(([,key,raw]) => [key,raw])), ...options.work } } }
      const tab = element('流量分析')
      tab.getAttribute = () => 'true'
      document = element('', { '[role="tab"]': [tab], '[class*="metric-picker-"]': [picker] })
      options.onVisit?.()
    },
    async evaluate(fn, arg) {
      return structuredClone(runInNewContext(`(${fn})(arg)`, { arg, document, location, getComputedStyle: () => ({ visibility: 'visible' }) }))
    },
  }
  const read = rows => readDouyinDetails(page, rows, identity, async (_, ctx) => {
    assert.equal(ctx.entry, location.href)
    after.push(ctx.entry)
    return options.switched ? { ...identity, id: '72' } : identity
  })
  return { visits, after, read }
}

test('single work observation uses displayed precision, preserves zero, base metrics, other groups and row order', async () => {
  const f = fixture(), rows = Array.from({ length: 8 }, (_,i) => row(String(101 + i)))
  const other = { source: 'other' }
  rows[0].metricGroups = [other]
  await f.read(rows)
  assert.deepEqual(f.visits, rows.map(r => r.id).reverse())
  assert.equal(f.after.length, 8)
  assert.deepEqual(rows[0].metrics, { 播放次数: 1240, 评论数: 0 })
  assert.equal(rows[0].metricGroups[0], other)
  const g = rows[0].metricGroups[1]
  assert.deepEqual(g.metrics, { 完播率: 10.63, 平均播放时长: 5, '2秒跳出率': 30.33, '5秒完播率': 0, 平均播放占比: 43.67 })
  assert.equal(g.units.平均播放时长, '秒')
  assert.match(g.window, /未标注统计起止/)
  assert.equal(g.reason, undefined)
  await f.read([rows[0]])
  assert.equal(rows[0].metricGroups.length, 2)
})

test('duplicate labels, wrong unit, raw placeholder and comparison value are missing independently', async () => {
  const fields = base.map(f => f.slice())
  fields.push(fields[0]); fields[1][4] = '%'; fields[2][2] = null; fields[4][3] = '75.01'
  const r = row()
  await fixture({ fields }).read([r])
  assert.deepEqual(r.metricGroups[0].metrics, { 完播率: null, 平均播放时长: null, '2秒跳出率': null, '5秒完播率': 0, 平均播放占比: null })
  assert.equal(r.metricGroups[0].reason, 'detail_metric_unavailable')
})

for (const [name, options, reason] of [ ['owner', { work: { user_id: '72' } }, 'detail_identity_unverified'],
  ['native ID', { work: { id: '999' } }, 'detail_identity_unverified'], ['publication time', { work: { create_time: 1 } }, 'detail_identity_unverified'],
  ['account switch', { switched: true }, 'detail_identity_unverified'], ['redirect', { redirect: 'https://creator.douyin.com/' }, 'detail_route_unverified'],
  ['failed navigation', { fail: true }, 'detail_unavailable'] ]) {
  test(`${name} withholds quality fields and keeps the verified list counters`, async () => {
    const r = row(); await fixture(options).read([r]); assert.equal(r.metrics.播放次数, 1240)
    assert.equal(r.metricGroups[0].reason, reason)
    assert.ok(Object.values(r.metricGroups[0].metrics).every(v => v === null))
  })
}

test('budget expires on newest video, and invalid or photo references do not navigate', async t => {
  let now = 10
  t.mock.method(Date, 'now', () => now)
  const f = fixture({ onVisit: () => { now += 35001 } })
  const rows = [row('101'), row('102'), { ...row('103'), url: 'https://www.douyin.com/note/103' }]
  await f.read(rows)
  assert.deepEqual(f.visits, ['102']); assert.deepEqual(f.after, [])
  assert.deepEqual(rows.map(r => r.metricGroups[0].reason), ['detail_time_limit', 'detail_time_limit', 'detail_video_unverified'])
})
