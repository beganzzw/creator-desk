import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import babel from 'next/dist/compiled/babel/core.js'
import reactPreset from 'next/dist/compiled/babel/preset-react.js'

// Inject the report contract so the Overview fixtures don't depend on the current Beijing day.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './fan-report.mjs' && context.parentURL?.endsWith('/Overview.jsx')) {
      return { url: 'fixture:fans', shortCircuit: true }
    }
    if (context.parentURL?.endsWith('.jsx') && /^\.\/\w+$/.test(specifier)) specifier += '.jsx'
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url === 'fixture:fans') return { format: 'module', shortCircuit: true, source: `
      export const fanReport = (catalog, today, period) => catalog.reports[period]
      export const fanSummary = rows => rows[0].platformSummary
    ` }
    if (!url.endsWith('.jsx')) return next(url, context)
    const { code } = babel.transformSync(readFileSync(new URL(url), 'utf8'), { presets: [reactPreset], babelrc: false, configFile: false })
    return { format: 'module', source: code, shortCircuit: true }
  },
})
const { default: Overview } = await import('../ui/Overview.jsx')
const { default: FanAnalytics } = await import('../ui/FanAnalytics.jsx')
const { CatalogContext } = await import('../ui/shared.jsx')
hooks.deregister()

function render(rows, summary) {
  const catalog = { works: [], snapshots: [], states: {}, platforms: [{ id: 'douyin', name: '抖音' }], reports: { 'today': { rows, summary } } }
  return renderToStaticMarkup(React.createElement(CatalogContext.Provider, { value: catalog },
    React.createElement(Overview, { catalog, request() {}, publicationSync: { state: {} } })))
}
const row = { platform: 'douyin', account: '主号', total: 100, net: -2, gained: 0, lost: 2, capturedAt: '2026-12-15T16:20:00Z',
  trend: [{ date: '2026-12-13', total: 102 }, { date: '2026-12-14', total: null }, { date: '2026-12-15', total: 100 }] }
const summary = { total: 100, net: -2, gained: 0, lost: 2, count: 1, netCount: 1, gainedCount: 1, lostCount: 1 }

test('总览默认今日，分段控制与粉丝数据完整，复盘与管理入口独立，跨缺测日断线', () => {
  const html = render([row], summary)
  for (const label of ['今日', '昨日', '近 7 天', '近 30 天']) assert.ok(html.includes(`>${label}</button>`))
  assert.match(html, /class="seg-control"[^>]*aria-label="粉丝动态周期"/)
  assert.match(html, /aria-pressed="true"[^>]*>今日/)
  assert.match(html, /data-goto="review" data-goto-platform="douyin"/)
  assert.match(html, /更多操作 · 抖音/)
  assert.match(html, /data-add-account/)
  assert.equal(html.match(/href="#analytics\?view=fans/g).length, 2)
  assert.match(html, /data-change="-1">净增 -2/)
  assert.match(html, /新增 <b>0<\/b>/)
  assert.match(html, /data-tone="loss">取关 <b>2<\/b>/)
  assert.match(html, /更新 12-16 00:20<\/span>/)
  assert.match(html, /aria-label="粉丝总量趋势 102 至 100"[\s\S]*?<path d="M[^L"]+ M/)
})

test('零粉丝和净增零保留，缺快照时仍保持粉丝主位，只有业务日期时不虚构采集时间', () => {
  const html = render([{ ...row, total: 0, net: 0, lost: 0, capturedAt: null, date: '2026-12-16', trend: [] }],
    { ...summary, total: 0, net: 0, lost: 0 })
  assert.match(html, /class="pac-num">0<span class="pac-lab">粉丝/)
  assert.match(html, /data-change="0">净增 0/)
  assert.match(html, /2026-12-16 · 更新时间缺失/)
  assert.doesNotMatch(html, /粉丝总量趋势|NaN/)

  const missingTotal = render([{ ...row, total: null, net: 0, gained: 0, lost: 0, capturedAt: null, date: null, trend: [] }],
    { ...summary, total: null, count: 0, net: 0, gained: 0, lost: 0 })
  assert.match(missingTotal, /class="pac-num">—<span class="pac-lab">粉丝/)
})

test('多账号平台显示部分覆盖、近似值和可直达子账号明细，不用缺测账号拼接平台趋势', () => {
  const partial = { ...summary, approximate: true, gainedCount: 2, lostCount: 0, lost: null }
  const html = render([{ ...row, platformSummary: partial, lost: null },
    { account: '副号', platform: 'douyin', total: null, net: null, gained: 0, lost: null, capturedAt: null, trend: [] }], partial)
  assert.match(html, /粉丝合计<\/span><b>100<\/b>.*覆盖 <\/span>1\/2/)
  assert.match(html, /新增<\/span><b>0<\/b>.*覆盖 <\/span>2\/2/)
  assert.match(html, /取关<\/span><b>—<\/b>.*覆盖 <\/span>0\/2/)
  assert.match(html, /最近更新 12-16 00:20/)
  assert.match(html, /账号明细.*<span class="fan-count-pill">2<\/span>/)
  assert.match(html, /href="#analytics\?view=fans&amp;platform=douyin&amp;account=%E4%B8%BB%E5%8F%B7&amp;period=today"/)
  assert.match(html, /href="#analytics\?view=fans&amp;platform=douyin&amp;account=%E5%89%AF%E5%8F%B7&amp;period=today"/)
  assert.doesNotMatch(html, /粉丝总量趋势/)
})

test('粉丝分析保留真实零、取关高亮、日期步进器、占比不虚标约0%并支持子账号直达参数', () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const day = offset => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10)
  const y = day(-1), prev = day(-2)
  const catalog = {
    works: [], snapshots: [], states: {},
    platforms: [{ id: 'xhs', name: '小红书' }, { id: 'bilibili', name: 'B站' }],
    accountRegistry: [
      { platform: 'xhs', canonical: '小红书主号' },
      { platform: 'bilibili', canonical: 'B站主号' },
    ],
    followerSnapshots: [
      { platform: 'xhs', account: '小红书主号', date: prev, total: 30, capturedAt: `${prev}T10:00:00+08:00`, source: '后台' },
      { platform: 'xhs', account: '小红书主号', date: y, total: 30, capturedAt: `${y}T10:00:00+08:00`, source: '后台' },
      { platform: 'bilibili', account: 'B站主号', date: y, total: 20, capturedAt: `${y}T10:00:00+08:00`, source: 'B站' },
    ],
    followerChanges: [
      { platform: 'xhs', account: '小红书主号', date: y, gained: 1, lost: 1, net: 0, capturedAt: `${today}T08:00:00+08:00`, source: '小红书日报' },
      { platform: 'bilibili', account: 'B站主号', date: y, gained: 0, lost: 0, net: 0, capturedAt: `${today}T08:00:00+08:00`, source: 'B站日报' },
    ],
  }
  const html = renderToStaticMarkup(React.createElement(CatalogContext.Provider, { value: catalog },
    React.createElement(FanAnalytics, { initialPeriod: 'yesterday', initialPlatform: 'xhs', initialAccount: '小红书主号', initialDate: y })))
  assert.match(html, /class="seg-control"[^>]*aria-label="粉丝分析周期"/)
  assert.match(html, /class="seg-control seg-sm fa-mode-switch"[^>]*aria-label="趋势视图"/)
  assert.match(html, /role="slider"[^>]*aria-label="每日粉丝变化趋势"/)
  assert.match(html, /aria-label="各平台粉丝构成"/)
  assert.match(html, /class="fa-diverge"/)
  assert.match(html, /aria-pressed="true"[^>]*>昨日/)
  assert.match(html, /aria-label="前一天"/)
  assert.match(html, /aria-label="后一天"/)
  assert.match(html, /小红书 · 小红书主号/)
  assert.doesNotMatch(html, /约 0%/)
  assert.doesNotMatch(html, /fa-cov-meter/)
  assert.match(html, /data-tone="loss">1<\/dd>/)
  assert.match(html, /小红书日报/)
})
