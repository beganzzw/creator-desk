import React from 'react'
import { Action, SelectControl } from './FormControls'
import { useDesk } from './shared'
import { aliasMap, canonicalAccount } from '../accounts.mjs'
import { platformMetrics, metricUnits } from '../traffic-metrics.mjs'

const plays = new Set(['播放次数', '观看数', '播放量', '观看次数', '播放总量'])
const interactions = [['点赞数', '点赞'], ['评论数', '评论'], ['收藏数', '收藏'], ['分享数', '分享']]
const dayMs = 86400000
const number = new Intl.NumberFormat('zh-CN')
const signed = n => n == null ? '—' : `${n > 0 ? '+' : ''}${number.format(n)}`
const range = row => `${row.start.slice(5)} 至 ${row.end.slice(5)}`

function counter(row, key) {
  const value = row?.metrics?.[key]
  if (!Number.isSafeInteger(value) || value < 0) return null
  if (row.units?.[key] && row.units[key] !== metricUnits[key]) return null
  return { value, approximate: !!row.approximateMetrics?.includes(key) }
}

function exactCount(row, key) {
  const count = counter(row, key)
  return count && !count.approximate ? count.value : null
}

export function videoPlays(platform, row) {
  const key = platformMetrics[platform]?.[0]
  if (!plays.has(key) || (row?.contentType && row.contentType !== 'video')) return null
  return counter(row, key)
}

// Basic creator-list metrics are lifetime counters. Detail groups have independent windows.
function dailyChannels(catalog, dates, parseTime) {
  const aliases = aliasMap(catalog.accountAliases)
  const channels = new Map()
  for (const work of catalog.works) {
    for (const [platform, channel] of Object.entries(work.channels ?? {})) {
      if (channel.status !== 'published' || !plays.has(platformMetrics[platform]?.[0]) ||
          (channel.contentType && channel.contentType !== 'video')) continue
      const account = canonicalAccount(platform, channel.account || channel.configuredAccount, aliases)
      channels.set(`${platform}/${work.id}`, { work, platform, channel, account, days: new Map() })
    }
  }
  const origin = Date.parse(`${dates[0]}T00:00:00+08:00`)
  for (const snap of catalog.snapshots ?? []) {
    const item = channels.get(`${snap?.platform}/${snap?.workId}`)
    if (!item || typeof snap.capturedAt !== 'string' || (snap.contentType && snap.contentType !== 'video') ||
        (snap.window && !['累计', '发布以来', 'lifetime'].includes(snap.window))) continue
    const stamp = parseTime(snap.capturedAt)
    const date = dates[Math.floor((stamp - origin) / dayMs)]
    if (!date || stamp < parseTime(item.channel.publishedAt)) continue
    const account = canonicalAccount(item.platform, snap.account, aliases) || item.account
    const id = snap.platformWorkId || item.channel.platformWorkId || ''
    if ((item.account && account !== item.account) || (item.channel.platformWorkId && id !== item.channel.platformWorkId)) continue
    const previous = item.days.get(date)
    if (previous && previous.stamp > stamp) continue
    const identity = JSON.stringify([account, id, snap.window ?? ''])
    const values = { plays: exactCount(snap, platformMetrics[item.platform][0]) }
    for (const [key] of interactions) values[key] = exactCount(snap, key)
    // Conflicting records at the same instant cannot be resolved by array order.
    if (previous?.stamp === stamp) {
      for (const key of Object.keys(values)) {
        if (previous.identity !== identity || previous.values[key] !== values[key]) values[key] = null
      }
    }
    item.days.set(date, { stamp, identity, values, id })
  }
  return [...channels.values()]
}

function compare(channels, key, start, end) {
  const rows = []
  const seen = new Set()
  for (const { work, platform, days } of channels) {
    const a = days.get(start), b = days.get(end)
    if (!a || !b || a.identity !== b.identity || a.values[key] == null || b.values[key] == null) continue
    const delta = b.values[key] - a.values[key]
    if (key === 'plays' && delta < 0) continue
    const publication = JSON.stringify([platform, b.id || work.id])
    if (seen.has(publication)) continue
    seen.add(publication)
    rows.push({ work, platform, delta })
  }
  rows.sort((a, b) => b.delta - a.delta || a.work.id.localeCompare(b.work.id))
  return { start, end, rows, total: rows.length ? rows.reduce((sum, row) => sum + row.delta, 0) : null }
}

export function workReport(catalog, today, span, interaction, parseTime) {
  const last = Date.parse(`${today}T00:00:00Z`)
  const dates = Array.from({ length: span + 1 }, (_, i) => new Date(last + (i - span) * dayMs).toISOString().slice(0, 10))
  const channels = dailyChannels(catalog, dates, parseTime)
  function series(key) {
    const eligible = channels.filter(item => key === 'plays' || platformMetrics[item.platform].includes(key))
    const period = compare(eligible, key, dates[0], today)
    const trend = dates.slice(1).map((end, i) => compare(eligible, key, dates[i], end))
    return { period, trend, count: eligible.length }
  }
  return { playback: series('plays'), engagement: series(interaction) }
}

function MetricPanel({ data, title, unit, children }) {
  const { platformShortNames, platform } = useDesk()
  const { period, trend, count } = data
  const [picked, pick] = React.useState(null)
  const selected = trend.find(day => day.end === picked) ?? (period.rows.length ? period : trend.findLast(day => day.rows.length) ?? period)
  const high = Math.max(0, ...trend.filter(day => day.total != null).map(day => day.total))
  const low = Math.min(0, ...trend.filter(day => day.total != null).map(day => day.total))
  const scale = 94 / (high - low || 1)
  const baseline = 3 - low * scale
  const readout = row => row.total == null ? '无可比数据' : `${signed(row.total)} ${unit} · ${row.rows.length}/${count} 个渠道`
  return <section className="om-metric" aria-label={`${title}趋势与排行榜`}>
    <div className="om-head"><h3>{title}净变化</h3>{children}</div>
    <Action className="om-total" aria-pressed={selected === period} onClick={() => pick(null)}>
      <strong>{signed(period.total)}</strong> {unit}<span>{range(period)} · 可比 {period.rows.length}/{count} 个渠道</span>
    </Action>
    <div className="om-bars" role="group" aria-label={`${title}每日快照差值`}>
      {trend.map(day => <Action key={day.end} className="om-bar" aria-label={`${day.end} ${title} ${readout(day)}`}
        aria-pressed={selected === day} onClick={() => pick(day.end)}>
        {day.total == null ? <span aria-hidden="true">–</span> : <i data-negative={day.total < 0} style={{ bottom: `${baseline + Math.min(day.total, 0) * scale}%`, height: `${Math.abs(day.total) * scale}%` }} />}
      </Action>)}
    </div>
    <div className="om-axis" aria-hidden="true">{trend.map((day, i) => (trend.length === 7 || [0, 7, 14, 21, 29].includes(i)) && <span key={day.end}>{day.end.slice(5)}</span>)}</div>
    <div className="om-ranking" aria-live="polite">
      <h4>{selected === period ? '区间' : '单日'}作品渠道榜 · {range(selected)}</h4>
      <span>{readout(selected)}</span>
      <ol>{selected.rows.slice(0, 5).map(({ work, platform: id, delta }, i) => <li key={`${work.id}/${id}`}>
        <span>{i + 1}</span><Action data-work={work.id} data-tab="data">{work.title}</Action>
        <span>{platformShortNames[id] ?? platform(id)?.name ?? id}</span><b>{signed(delta)}</b>
      </li>)}</ol>
    </div>
  </section>
}

export default function OverviewMetrics({ catalog, today }) {
  const { parseTime } = useDesk()
  const [span, setSpan] = React.useState(7)
  const [interaction, setInteraction] = React.useState('点赞数')
  const report = React.useMemo(() => workReport(catalog, today, span, interaction, parseTime), [catalog, today, span, interaction, parseTime])
  const label = interactions.find(([key]) => interaction === key)[1]
  return <section className="panel overview-metrics" aria-label="视频作品表现">
    <div className="om-head"><h2>视频作品表现</h2>
      <div role="group" aria-label="统计周期">{[7, 30].map(days => <Action key={days} className="filter-pill" aria-pressed={span === days} onClick={() => setSpan(days)}>近 {days} 天</Action>)}</div>
    </div>
    <div className="om-grid">
      <MetricPanel key={span} title="播放" data={report.playback} unit="次" />
      <MetricPanel key={`${span}/${interaction}`} title={`互动 · ${label}`} data={report.engagement} unit={metricUnits[interaction]}>
        <SelectControl label="互动指标" choices={interactions} value={interaction} onValueChange={setInteraction} />
      </MetricPanel>
    </div>
  </section>
}
