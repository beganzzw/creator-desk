import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import babel from 'next/dist/compiled/babel/core.js'
import reactPreset from 'next/dist/compiled/babel/preset-react.js'

// Load the real components in memory, without starting Next or writing build output.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('.jsx') && /^\.\/\w+$/.test(specifier)) specifier += '.jsx'
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    const { code } = babel.transformSync(readFileSync(new URL(url), 'utf8'), { presets: [reactPreset], babelrc: false, configFile: false })
    return { format: 'module', source: code, shortCircuit: true }
  },
})
const { workReport, default: OverviewMetrics } = await import('../ui/OverviewMetrics.jsx')
const { default: Overview } = await import('../ui/Overview.jsx')
const { OverviewCapture, default: TrafficSync } = await import('../ui/TrafficSync.jsx')
const { CatalogContext, useDesk, splitCatalog } = await import('../ui/shared.jsx')
hooks.deregister()
const h = React.createElement
const live = { status: 'published', account: '作者' }
const work = { id: 'a', title: '作品甲', channels: { douyin: live } }
const catalog = { works: [work], platforms: [{ id: 'douyin', name: '抖音' }], states: {}, snapshots: [] }
const render = (element, value = catalog) => renderToStaticMarkup(h(CatalogContext.Provider, { value }, element))
let parseTime
function Clock() { parseTime = useDesk().parseTime; return null }
render(h(Clock))
const snap = (capturedAt, plays, likes, extra = {}) => ({ workId: 'a', platform: 'douyin', account: '作者', capturedAt, metrics: { 播放次数: plays, 点赞数: likes }, ...extra })
const report = (snapshots, extra = {}, days = 7, metric = '点赞数') => workReport({ ...catalog, snapshots, ...extra }, '2026-12-15', days, metric, parseTime)
const start = snap('2026-12-08 12:00', 10, 4)
const end = snap('2026-12-15 12:00', 25, 3)

test('北京时间按日保留末次快照，跨缺测日只算区间，不累计快照，不补零', () => {
  const { playback, engagement } = report([end, start, end, snap('2026-12-14T16:01:00Z', 23, 3), snap('2026-12-14T15:59:00Z', 25, 3), snap('2026-12-16', 500, 300)])
  assert.equal(playback.period.total, 15)
  assert.equal(engagement.period.total, -1)
  assert.deepEqual(playback.trend.map(d => d.total), [null, null, null, null, null, null, 0])
  assert.equal(engagement.trend.at(-1).total, 0)
  assert.equal(report([end]).playback.period.total, null)
  assert.equal(report([start, snap('2026-12-15', 9, null)]).playback.period.total, null)
})

test('缺指标、近似值、单位错误、冲突记录和不可比身份不产生差值', () => {
  for (const patch of [{ account: '乙' }, { window: '近7天' }, { platformWorkId: '新ID' }, { contentType: 'image_set' }, { units: { 播放次数: '人' } }, { approximateMetrics: ['播放次数'] }, { metrics: { 播放次数: null } }, { metrics: { 播放次数: '25' } }]) {
    assert.equal(report([start, { ...end, ...patch }]).playback.period.total, null, JSON.stringify(patch))
  }
  assert.equal(report([start, end, snap(end.capturedAt, 27, 3)]).playback.period.total, null)
  const missing = report([start, end, snap('2026-12-15 13:00', 30, null)])
  assert.equal(missing.engagement.period.total, null)
  assert.equal(missing.playback.period.total, 20)
})

test('同一作品的自媒体和专辑渠道、账号与快照分别展示，原始目录不变', () => {
  const album = { status: 'listed', account: '艺术家' }
  const platforms = ['stickers', 'wechat', 'wechat__article', 'channels'].map(id => ({ id }))
  const mixed = { id: 'both', channels: { wechat: live, wechat__article: live, stickers: album, channels: live } }
  const works = [{ id: 'album', channels: { stickers: album } }, mixed, { id: 'empty', channels: {} }]
  const rows = platforms.map(({ id }) => ({ platform: id, workId: 'both' }))
  const source = { works, platforms, snapshots: [...rows, { platform: 'stickers', workId: 'empty' }],
    accountAliases: rows, accountRegistry: rows, agentTasks: rows, followerChanges: rows, followerSnapshots: rows }
  const original = structuredClone(source)
  const { media, albums } = splitCatalog(source)
  assert.deepEqual(media.works.map(w => w.id), ['both', 'empty'])
  assert.deepEqual(albums.works.map(w => w.id), ['album', 'both'])
  assert.deepEqual(Object.keys(media.works[0].channels), ['wechat', 'wechat__article', 'channels'])
  assert.deepEqual(albums.works[1].channels, { stickers: album })
  assert.deepEqual(media.platforms, platforms.slice(1))
  assert.deepEqual(albums.platforms, platforms.slice(0, 1))
  for (const key of ['snapshots', 'accountAliases', 'accountRegistry', 'agentTasks', 'followerChanges', 'followerSnapshots']) {
    assert.deepEqual(media[key], rows.slice(1))
    assert.deepEqual(albums[key], rows.slice(0, 1))
  }
  assert.deepEqual(source, original)
})

test('30 天按完整边界排名，排除图文、阅读人数和发送，评论单独以条统计', () => {
  const works = [{ ...work, channels: { douyin: live, xhs: live, xhs__image_set: live, wechat: live, stickers: live } }]
  const snapshots = ['douyin', 'xhs', 'xhs__image_set', 'wechat', 'stickers'].flatMap(platform => ['2026-11-15', '2026-12-15'].map((date, i) => snap(date, 0, 0, {
    platform, metrics: { 播放次数: i, 观看数: i * 5, 阅读人数: i * 100, 累计发送: i * 200, 评论数: i * 3, 点赞数: i * 10 },
  })))
  const { playback, engagement } = report(snapshots, { works }, 30, '评论数')
  assert.equal(playback.trend.length, 30)
  assert.equal(playback.period.total, 6)
  assert.deepEqual(playback.period.rows.map(r => r.platform), ['xhs', 'douyin'])
  assert.equal(engagement.period.total, 6)
  assert.equal(report(snapshots, { works }).playback.period.total, null)
})

test('总览保留平台复盘事件，紧凑登录与完整管理使用同一批次', () => {
  const sync = { state: { batch: { status: 'awaiting_login', entries: [{ id: 'x', status: 'awaiting_login', platform: 'douyin', mode: 'works' }] } }, update() {} }
  assert.match(render(h(OverviewCapture, { sync })), /href="#analytics\?collection=1"/)
  const management = render(h(TrafficSync, { sync, drawer: true }))
  assert.equal(management.match(/id="traffic-heading"/g)?.length, 1)
  assert.match(management, /data-expanded="true"/)
  assert.doesNotMatch(management, /(?:展开|收起)采集工具/)
  for (const label of ['登录后继续', '已结束 0 / 1 项', '采集策略', '智能采集', '全平台采集账号清单']) assert.ok(management.includes(label), label)
  const recent = { ...catalog, works: [{ ...work, channels: { douyin: { ...live, publishedAt: '2026-12-15 10:00' } } }] }
  const html = render(h(Overview, { catalog: recent, request() {}, publicationSync: { state: {} } }), recent)
  assert.match(html, /data-goto="review" data-goto-platform="douyin"/)
  for (const [href, label] of [['#analytics', '运营概况'], ['#analytics?collection=1', '数据采集']]) {
    const link = html.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)?.find(a => a.includes(`href="${href}"`))
    assert.ok(link, href)
    assert.match(link, /class="[^"]*overview-action/)
    assert.match(link, /<svg [^>]*aria-hidden="true"/)
    assert.equal(link.replace(/<[^>]+>/g, '').trim(), label)
  }
  assert.doesNotMatch(html, /id="traffic-heading"/)
})

test('区间缺端点时明确显示单日榜及实际日期', () => {
  const data = { ...catalog, snapshots: [snap('2026-12-14', 23, 2), end] }
  const html = render(h(OverviewMetrics, { catalog: data, today: '2026-12-15' }), data)
  assert.match(html, /单日作品渠道榜 · 12-14 至 12-15/)
  assert.match(html, /data-work="a"/)
  assert.match(html, /可比 0\/1 个渠道/)
})
