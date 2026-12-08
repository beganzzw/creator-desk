import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { readDomestic } from '../scripts/traffic-domestic.mjs'

// Shapes and distractors from the 12-04 archived notes and the 12-08 creator overview.
const identity = { id: 'a'.repeat(24), name: 'fixture' }
const first = '1'.repeat(24), second = '2'.repeat(24), third = '3'.repeat(24)
const list = [first, second, third].map((id, i) => ({ id, title: i ? '共同标题' : '唯一标题', values: ['110', '0', '3', '3', '0'] }))
const baseWindow = '数据更新至12-08 00:00', diagnosisWindow = '数据更新至12-07 00:00'

function element(innerText, selectors = {}) {
  return { innerText, querySelectorAll: key => selectors[key] || [], getClientRects: () => [1] }
}

function detailDocument(row, options) {
  const valueCard = (name, value, badge) => element('', {
    ':scope > .des': [element(name)], ':scope > .content': [element(value)],
    ':scope > .real-time-text': badge ? [element('实时')] : [], ':scope > .text-with-fans': [element('粉丝 20%')],
  })
  const data = [valueCard('曝光数', '1.2万'), valueCard('观看数', '900', true), valueCard('封面点击率', '3.9%'),
    valueCard('平均观看时长', '11.9秒'), valueCard('完播率', '0%'), valueCard('2秒退出率', '—'), valueCard('涨粉数', '0')]
  if (options.duplicate) data.push(valueCard('封面点击率', '39%'))
  const header = element('', { '.core-data-name > span': [element('基础数据')], '.core-data-name .update-time': [element(baseWindow)] })
  header.parentElement = element('', { ':scope > .data-row > .block': data })
  const button = element('开头吸引力')
  let active = false
  button.classList = { contains: () => active }
  button.click = () => { active = true }
  const diagnosticCard = (name, value) => element('', { ':scope > span': [element(name)], ':scope > strong': [element(value)] })
  const panel = element(options.low ? '笔记诊断\n观看数不足100，暂时无法分析' : '笔记诊断', {
    '.shell-header .update-time': [element(diagnosisWindow)], 'button.diagnosis-tab': [button],
    '.diagnosis-summary__metric': [diagnosticCard('5秒完播率', '24.4%'), diagnosticCard('同类中位数', '38.2%')],
  })
  return element('', { '.user-info .name-box': [element(options.account || identity.name)],
    '.note-overview-card .note-title': [element(options.title || row.title)], '.core-data-header': [header], '.shell-container--diagnosis': [panel] })
}

function fixture(options = {}) {
  let location, document
  const visits = [], identityChecks = []
  const page = {
    async goto(url, config) {
      location = new URL(url)
      const id = location.searchParams.get('noteId')
      if (!id) return
      visits.push(id)
      assert.ok(config.timeout > 0 && config.timeout <= 5000)
      options.onVisit?.()
      if (options.timeout) throw Error('navigation timed out')
      document = detailDocument(list.find(r => r.id === id), options)
    },
    async evaluate(fn, arg) {
      if (fn.name === 'routeState') return 'ready'
      if (fn.name === 'readApi') {
        if (location.search) {
          assert.equal(arg.entry, location.href)
          assert.ok(arg.timeout > 0 && arg.timeout <= 2500)
          identityChecks.push(location.search)
          if (options.switched) return { ...identity, id: 'b'.repeat(24) }
        }
        return identity
      }
      if (fn.name === 'creatorList') return { items: list, total: list.length, kind: 'scroll', ended: true }
      return JSON.parse(JSON.stringify(runInNewContext(`(${fn})(arg)`, { arg, location, document, getComputedStyle: () => ({ visibility: 'visible' }) })))
    },
  }
  return { visits, identityChecks, run: (works, mode = 'works') => readDomestic(page, { platform: 'xhs', account: identity.name, works, mode }) }
}

const byId = { workId: 'a', id: first }
test('only matched registered notes get the two dated groups, preserving list views and source units', async () => {
  const f = fixture(), result = await f.run([{ workId: 'a', title: '唯一标题' }, { workId: 'b', title: '共同标题' }, { workId: 'c', id: '9'.repeat(24) }])
  assert.deepEqual(f.visits, [first])
  assert.deepEqual(result.skipped.map(s => s.reason), ['ambiguous_title', 'work_not_found'])
  const [row, ambiguous] = result.rows
  assert.ok(!ambiguous.metricGroups)
  assert.equal(f.identityChecks.length, 1)
  assert.equal(row.source, '小红书创作服务平台 · 笔记管理 + 笔记数据详情')
  assert.deepEqual(row.metrics, { 观看数: 110, 评论数: 0, 点赞数: 3, 收藏数: 3, 分享数: 0 })
  const [base, diagnosis] = row.metricGroups
  assert.deepEqual(base, { source: '笔记数据详情 · 核心数据 · 基础数据', window: baseWindow,
    metrics: { 曝光数: 12000, 封面点击率: 3.9, 平均观看时长: 11.9, 完播率: 0, '2秒退出率': null, 涨粉数: 0 },
    units: { 曝光数: '次', 封面点击率: '%', 平均观看时长: '秒', 完播率: '%', '2秒退出率': '%', 涨粉数: '人' }, approximateMetrics: ['曝光数'] })
  assert.deepEqual(diagnosis, { source: '笔记数据详情 · 笔记诊断 · 开头吸引力', window: diagnosisWindow, metrics: { '5秒完播率': 24.4 }, units: { '5秒完播率': '%' }, approximateMetrics: [] })
})

test('low sample and ambiguous cards preserve missing values independently', async () => {
  const { rows: [row] } = await fixture({ low: true, duplicate: true }).run([byId])
  assert.equal(row.metricGroups[0].metrics.封面点击率, null)
  assert.equal(row.metricGroups[0].metrics.涨粉数, 0)
  assert.equal(row.metricGroups[1].metrics['5秒完播率'], null)
  assert.equal(row.metricGroups[1].reason, 'low_sample')
})

test('account sweeps, repeated catalog bindings and invalid links trigger zero detail visits', async () => {
  const f = fixture()
  const account = await f.run([], 'account')
  assert.equal(account.rows.length, 3)
  assert.ok(account.rows.every(row => !row.metricGroups))
  const result = await f.run([byId, { workId: 'duplicate', title: '唯一标题' }, { workId: 'conflict', id: second, url: 'https://www.xiaohongshu.com/explore/' + first }])
  assert.equal(result.skipped[0].reason, 'invalid_work_reference')
  assert.deepEqual(f.visits, [])
})

test('the shared detail budget returns remaining matched rows with explicit missing values', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const f = fixture({ low: true, onVisit: () => { now += 45000 } })
  const { rows } = await f.run([byId, { workId: 'b', id: second }])
  assert.deepEqual(f.visits, [first])
  assert.deepEqual(f.identityChecks, [])
  assert.ok(rows.every(row => row.metrics.观看数 === 110 && row.metricGroups.every(g => g.reason === 'detail_time_limit')))
})

for (const [scenario, options, reason] of [ ['navigation timeout', { timeout: true }, 'detail_unavailable'],
  ['switched account ID with the same name', { switched: true }, 'detail_identity_unverified'],
  ['different creator name', { account: 'other' }, 'detail_identity_unverified'], ['different detail title', { title: '其他笔记' }, 'detail_work_unverified'] ]) {
  test(`${scenario} keeps verified list counters and withholds every detail value`, async () => {
    const f = fixture(options), { rows } = await f.run([byId, { workId: 'b', id: second }])
    assert.equal(f.visits.length, reason === 'detail_identity_unverified' ? 1 : 2)
    for (const row of rows) {
      assert.equal(row.metrics.观看数, 110)
      assert.equal(row.source, '小红书创作服务平台 · 笔记管理')
      assert.ok(row.metricGroups.every(g => g.reason === reason && Object.values(g.metrics).every(v => v === null)))
    }
  })
}
