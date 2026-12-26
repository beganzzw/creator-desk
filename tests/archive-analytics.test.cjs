const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const babel = require('next/dist/compiled/babel/bundle')

// Load the real UI in memory without starting Next or generating application assets.
const js = require.extensions['.js']
const ui = path.resolve(__dirname, '../ui') + path.sep
require.extensions['.jsx'] = require.extensions['.js'] = (mod, file) => {
  if (!file.startsWith(ui)) return js(mod, file)
  const result = babel.core().transformSync(fs.readFileSync(file, 'utf8'), {
    filename: file, babelrc: false, configFile: false,
    presets: [[babel.presetReact(), { runtime: 'automatic' }]], plugins: [babel.pluginTransformModulesCommonjs()],
  })
  mod._compile(result.code, file)
}
const { Archive } = require('../ui/Views.jsx')
const { CatalogContext } = require('../ui/shared.jsx')
const { comparisonColumns } = require('../ui/ArchiveAnalytics.jsx')
require.extensions['.js'] = js
delete require.extensions['.jsx']

const channel = { status: 'published', publishedAt: '2026-03-01 09:00' }
const works = [
  { id: 'a', title: '第一部', series: '甲', channels: { xhs: channel, xhs__image_set: channel } },
  { id: 'b', title: '第二部', series: '甲', channels: { douyin: channel, wechat: channel } },
]
const snapshots = [
  { workId: 'a', platform: 'xhs', capturedAt: '2026-03-03', metrics: { 观看数: 0 } },
  { workId: 'a', platform: 'xhs', capturedAt: '2026-03-02', metrics: { 观看数: 12 },
    metricGroups: [{ metrics: { 完播率: 8.5 }, window: '截至三月二日' }] },
  { workId: 'a', platform: 'xhs__image_set', contentType: 'image_set', capturedAt: '2026-03-03', metrics: { 观看数: 55 }, approximateMetrics: ['观看数'] },
  { workId: 'a', platform: 'xhs', contentType: 'image_set', capturedAt: '2026-03-04', metrics: { 观看数: 999 } },
  { workId: 'b', platform: 'douyin', capturedAt: '2026-03-03', metrics: { 观看数: 23 }, units: { 观看数: '人' } },
]
function render(filter) {
  const catalog = { works, snapshots, platforms: [{ id: 'xhs', name: '小红书' }, { id: 'douyin', name: '抖音' }], states: { published: '已发布' } }
  return renderToStaticMarkup(React.createElement(CatalogContext.Provider, { value: catalog }, React.createElement(Archive, { filter, setFilter() {} })))
}

test('列表保留搜索与系列筛选，数据分析使用 Review 的平台矩阵', () => {
  const list = render({ series: '甲', query: '第一部' })
  assert.ok(list.includes('data-work="a"') && !list.includes('data-work="b"'))
  const review = render({ view: 'analytics', platform: 'xhs', range: 'all' })
  assert.ok(review.includes('data-review-plat="xhs"') && review.includes('data-work="a"'))
})

test('同系列跨平台对比保留独立单位、零值、近似值、详情时间和待采集状态', () => {
  const filter = { view: 'compare', series: '甲', query: '第一部', compareIds: ['a', 'b'] }
  const html = render(filter)
  for (const text of ['观看数（人）', '观看数（次）', '0次', '约 55次', '8.5%', '采集于 2026-03-02', '截至三月二日', '待采集', 'data-work="b"', '2026-03-01 09:00']) {
    assert.ok(html.includes(text), text)
  }
  assert.ok(!html.includes('999次'))
  const images = render({ ...filter, comparePlatforms: ['xhs'], compareKind: 'image_set' })
  assert.ok(images.includes('约 55次') && !images.includes('8.5%') && !images.includes('23人'))
})

test('不同账号的详情不会附加到当前快照', () => {
  const [column] = comparisonColumns(works, [{ ...snapshots[0], account: '甲' }, { ...snapshots[1], account: '乙' }], new Set(['published']))
  assert.deepEqual([...column.values.keys()], ['观看数（次）'])
})
