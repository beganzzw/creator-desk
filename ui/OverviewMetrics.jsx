import React from 'react'
import { Action, ActionIcon, SelectControl } from './FormControls'
import { Logo, useDesk } from './shared'
import { basePlatform, contentKind } from '../content-key.mjs'
import { aliasMap, canonicalAccount } from '../accounts.mjs'
import { platformMetrics, metricUnits } from '../traffic-metrics.mjs'

const plays = new Set(['播放次数', '观看数', '播放量', '观看次数', '播放总量'])
const interactions = [['点赞数', '点赞'], ['评论数', '评论'], ['收藏数', '收藏'], ['分享数', '分享']]
const formats = [['video', '视频'], ['image_set', '图文'], ['article', '文章']]
const readers = [['点赞人数', '点赞'], ['留言条数', '留言'], ['推荐人数', '推荐'], ['分享人数', '分享'], ['划线人数', '划线']]
const articleActions = [['赞同数', '赞同'], ['评论数', '评论'], ['喜欢数', '喜欢'], ['收藏数', '收藏'], ['分享数', '分享']]

function FormatIcon({ kind }) {
  if (kind === 'video') return <ActionIcon name="preview" />
  return <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="3" />
    {kind === 'article' ? <path d="M7 8h10M7 12h10M7 16h6" /> : <><circle cx="9" cy="9" r="2" /><path d="m4 18 5-4 3 2 5-6 4 5" /></>}
  </svg>
}

function definition(kind, people) {
  if (people) return { title: '阅读人数', unit: '人', actions: readers }
  if (kind === 'article') return { title: '阅读', unit: '次', actions: articleActions }
  return { title: kind === 'image_set' ? '浏览' : '播放', unit: '次', actions: interactions }
}

function channelKind(platform, channel) {
  const base = basePlatform(platform)
  if (!platformMetrics[base] || base === 'stickers') return null
  const kind = contentKind(platform)
  if (channel.contentType && channel.contentType !== kind) {
    if (base !== platform) return null
    return channel.contentType
  }
  return kind
}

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

// One reading per instant. A missing value is never a baseline, even when another
// metric on the same snapshot is available. Work with copies, not the raw archive.
function dailyChannels(catalog, dates, parseTime, kind, people, actions) {
  const aliases = aliasMap(catalog.accountAliases)
  const channels = new Map()
  const from = parseTime(dates[0]), until = parseTime(dates.at(-1)) + dayMs
  for (const work of catalog.works) {
    for (const [platform, channel] of Object.entries(work.channels ?? {})) {
      const base = basePlatform(platform)
      if (channel.status !== 'published' || channelKind(platform, channel) !== kind || (base === 'wechat') !== people) continue
      const primary = kind === 'article' && !people ? '阅读量' : platformMetrics[base][0]
      const metrics = kind === 'article' && !people ? actions.map(([key]) => key) : platformMetrics[base]
      const published = parseTime(channel.publishedAt)
      if (published >= until) continue
      const account = canonicalAccount(platform, channel.account || channel.configuredAccount, aliases)
      channels.set(`${platform}/${work.id}`, {
        work, platform, channel, account, primary, metrics, published, release: dates[Math.floor((published - from) / dayMs)],
        samples: new Map(), days: new Map(),
      })
    }
  }
  for (const snap of catalog.snapshots ?? []) {
    const item = channels.get(`${snap?.platform}/${snap?.workId}`)
    if (!item || typeof snap.capturedAt !== 'string' || (snap.contentType && snap.contentType !== kind) ||
        (!snap.contentType && kind !== contentKind(item.platform)) ||
        (snap.window && !['累计', '发布以来', 'lifetime'].includes(snap.window))) continue
    const stamp = parseTime(snap.capturedAt)
    if (!Number.isFinite(stamp) || stamp >= until || stamp < item.published) continue
    const account = canonicalAccount(item.platform, snap.account, aliases) || item.account
    const id = snap.platformWorkId || item.channel.platformWorkId || ''
    if ((item.account && account !== item.account) || (item.channel.platformWorkId && id !== item.channel.platformWorkId)) continue
    const identity = JSON.stringify([account, id, snap.window ?? ''])
    const values = { plays: exactCount(snap, item.primary) }
    for (const [key] of actions) values[key] = exactCount(snap, key)
    const prior = item.samples.get(stamp)
    if (prior) {
      for (const key of Object.keys(values)) {
        if (prior.identity !== identity || prior.values[key] !== values[key]) prior.values[key] = null
      }
      if (prior.identity !== identity) prior.identity = null
    } else item.samples.set(stamp, { stamp, identity, values, id })
  }

  for (const item of channels.values()) {
    // Check history before the left edge too. A reset must not become a valid
    // starting point just because the user switches from 30 to 7 days.
    const lastValid = new Map()
    const identities = new Set()
    for (const sample of [...item.samples.values()].sort((a, b) => a.stamp - b.stamp)) {
      const { stamp, identity, values } = sample
      const previous = lastValid.get(identity)
      if (values.plays != null) {
        if (previous && values.plays < previous.values.plays) {
          sample.rollback = true
          values.plays = null
        } else lastValid.set(identity, sample)
      }
      if (identity) item.latest = lastValid.get(identity)
      item.last = sample
      if (stamp < from) continue
      identities.add(identity)
      item.days.set(dates[Math.floor((stamp - from) / dayMs)], sample)
    }
    item.mixed = identities.size > 1
    item.samples.clear()
  }
  return [...channels.values()]
}

function publication(item, sample) {
  return JSON.stringify([item.platform, sample.id || item.work.id])
}

function lifetime(channels) {
  const seen = new Map()
  for (const item of channels) {
    if (!item.latest) continue
    const id = publication(item, item.latest)
    const previous = seen.get(id)
    if (!previous || previous.latest.stamp < item.latest.stamp) seen.set(id, item)
  }
  const items = [...seen.values()]
  return {
    total: items.length ? items.reduce((sum, item) => sum + item.latest.values.plays, 0) : null,
    count: items.length,
    stale: items.filter(item => item.latest !== item.last).length,
  }
}

function compare(channels, key, start, end) {
  const rows = [], included = []
  const seen = new Set()
  let newCount = 0, excluded = 0
  for (const item of channels) {
    const { work, platform, days, release } = item
    const a = days.get(start), b = days.get(end)
    // Only a verified publication inside (start, end] establishes an initial
    // zero. An old video's first observation doesn't establish its daily gain.
    const fresh = release > start && release <= end
    if (key === 'plays' && (a?.rollback || b?.rollback)) excluded++
    if (b?.values[key] == null || (fresh ? item.mixed : a?.values[key] == null || a.identity !== b.identity)) continue
    const id = publication(item, b)
    if (seen.has(id)) continue
    seen.add(id)
    const delta = b.values[key] - (fresh ? 0 : a.values[key])
    if (fresh) newCount++
    included.push(item)
    rows.push({ work, platform, delta })
  }
  rows.sort((a, b) => b.delta - a.delta || a.work.id.localeCompare(b.work.id))
  const total = rows.length ? rows.reduce((sum, row) => sum + row.delta, 0) : null
  return { start, end, rows, total, newCount, excluded, included }
}

export function workReport(catalog, today, span, interaction, parseTime, kind = 'video', people = false) {
  const { actions } = definition(kind, people)
  const last = Date.parse(`${today}T00:00:00Z`)
  const dates = Array.from({ length: span + 1 }, (_, i) => new Date(last + (i - span) * dayMs).toISOString().slice(0, 10))
  const channels = dailyChannels(catalog, dates, parseTime, kind, people, actions)
  function series(group, key) {
    const eligible = group.filter(item => key === 'plays' || item.metrics.includes(key))
    const { included, ...period } = compare(eligible.filter(item => !item.mixed), key, dates[0], today)
    // Keep bars and ranking on the same cohort. If no interval is measurable,
    // still allow inspection of the individual dates with comparable readings.
    const cohort = included.length ? included : eligible
    const trend = dates.slice(1).map((end, i) => {
      const { included: _, ...day } = compare(cohort, key, dates[i], end)
      return day
    })
    const daily = trend.reduce((sum, row) => sum + (row.total ?? 0), 0)
    return { period, trend, count: eligible.length, daily, unallocated: period.total == null ? null : period.total - daily }
  }
  function summarize(group) {
    return {
      playback: { ...series(group, 'plays'), lifetime: lifetime(group) },
      engagement: series(group, interaction),
      // Compute the other metrics only when a work is expanded.
      details(workId, row) {
        const items = group.filter(item => item.work.id === workId && (row.start !== dates[0] || row.end !== today || !item.mixed))
        return items.map(item => ({
          id: item.platform,
          values: ['plays', ...actions.map(([key]) => key)].map(key =>
            key !== 'plays' && !item.metrics.includes(key) ? null :
              compare([item], key, row.start, row.end).total),
        }))
      },
    }
  }
  const platforms = [...new Set(channels.map(item => item.platform))].map(id => ({
    id, ...summarize(channels.filter(item => item.platform === id)),
  }))
  platforms.sort((a, b) => (b.playback.period.total ?? -1) - (a.playback.period.total ?? -1) ||
    (b.playback.lifetime.total ?? 0) - (a.playback.lifetime.total ?? 0))
  return { ...summarize(channels), platforms }
}

export function byWork(rows) {
  const groups = new Map()
  for (const { work, delta } of rows) {
    if (!groups.has(work.id)) groups.set(work.id, { work, delta: 0 })
    groups.get(work.id).delta += delta
  }
  return [...groups.values()].sort((a, b) => b.delta - a.delta || a.work.id.localeCompare(b.work.id))
}

function WorkBreakdown({ work, details, selected, name, columns }) {
  return <div className="om-details">
    <table><thead><tr>{['平台', ...columns].map(label => <th key={label}>{label}</th>)}</tr></thead>
      <tbody>{details(work.id, selected).map(({ id, values }) => <tr key={id}>
        <th scope="row">{name(id)}</th>{values.map((n, i) => <td key={i}>{signed(n)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>
}

function MetricPanel({ data, title, unit, children, grouped, scope, details, name, columns, picked, pick }) {
  const { period, trend } = data
  const [expanded, expand] = React.useState(null)
  const selected = trend.find(day => day.end === picked) ?? (period.rows.length ? period : trend.findLast(day => day.rows.length) ?? period)
  const ranking = grouped ? byWork(selected.rows) : selected.rows
  const high = Math.max(0, ...trend.filter(day => day.total != null).map(day => day.total))
  const low = Math.min(0, ...trend.filter(day => day.total != null).map(day => day.total))
  const scale = 94 / (high - low || 1)
  const baseline = 3 - low * scale
  const readout = row => row.total == null ? '数据不足' : `${signed(row.total)} ${unit}`
  return <section className="om-metric" aria-label={`${title}趋势与排行榜`}>
    <div className="om-head"><h3>{data.lifetime ? `新增${title}` : `${title}净变化`}</h3>{children}</div>
    <Action className="om-total" aria-pressed={selected === period} onClick={() => pick(null)}>
      <strong>{signed(period.total)}</strong> {unit}<span>{range(period)}</span>
    </Action>
    <div className="om-breakdown">
      {period.total == null ? <span>本周期数据不足</span> : <>
        <span>按日合计 <b>{signed(data.daily)}</b></span>
        <span>跨日未分摊 <b>{signed(data.unallocated)}</b></span>
        {period.excluded > 0 && <span>已排除异常读数</span>}
      </>}
    </div>
    <div className="om-bars" role="group" aria-label={`${title}每日快照差值`}>
      {trend.map(day => <Action key={day.end} className="om-bar" aria-label={`${day.end} ${title} ${readout(day)}`}
        aria-pressed={selected === day} onClick={() => pick(day.end)}>
        {!day.total ? <span aria-hidden="true">{day.total == null ? '–' : '0'}</span> :
          <i data-negative={day.total < 0} style={{ bottom: `${baseline + Math.min(day.total, 0) * scale}%`, height: `${Math.abs(day.total) * scale}%` }} />}
      </Action>)}
    </div>
    <div className="om-axis" aria-hidden="true">{trend.map((day, i) => (trend.length === 7 || [0, 7, 14, 21, 29].includes(i)) &&
      <span key={day.end} style={{ gridColumn: i + 1 }}>{day.end.slice(5)}</span>)}</div>
    <div className="om-ranking" aria-live="polite">
      <h4>{scope} · {selected === period ? '区间' : '单日'}{grouped ? '作品榜' : '作品渠道榜'} · {range(selected)}</h4>
      <span>{readout(selected)}</span>
      <ol>{ranking.slice(0, 5).map(({ work, platform: id, delta }, i) => <li key={JSON.stringify([work.id, id])}>
        <span>{i + 1}</span>
        {grouped ? <Action className="om-expand" aria-label={`对比平台 · ${work.title}`} aria-expanded={expanded === work.id}
          onClick={() => expand(expanded === work.id ? null : work.id)}><span aria-hidden="true">›</span></Action>
          : <span className="om-brand"><Logo id={id} small />{name(id)}</span>}
        <Action className="om-work" data-work={work.id} data-tab="data">{work.title}</Action>
        <b>{signed(delta)}</b>
        {grouped && expanded === work.id && <WorkBreakdown {...{ work, details, selected, name, columns }} />}
      </li>)}</ol>
    </div>
  </section>
}

function CollectionStatus({ id, sync, today }) {
  const plan = (sync?.cadence ?? []).filter(row => row.platform === basePlatform(id))
  if (plan.some(row => row.needsLogin)) return <span className="om-status om-login">
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <rect x="5" y="10" width="14" height="11" rx="3" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3" />
    </svg>待登录</span>
  const next = plan.map(row => row.nextWorkAt).filter(Boolean).sort()[0]
  const planned = sync?.autoTrack && sync.strategy === 'smart' && next?.slice(0, 10) > today
  return <span className="om-status"><ActionIcon name={planned ? 'clock' : 'info'} />
    {planned ? `${next.slice(5, 10)} 采集` : '数据不足'}</span>
}

function MiniTrend({ trend }) {
  const max = Math.max(1, ...trend.map(day => day.total ?? 0))
  const step = trend.length === 7 ? 12 : 3
  return <svg className="om-spark" viewBox={`0 0 ${step * trend.length} 32`} preserveAspectRatio="none" aria-hidden="true">
    {trend.map(({ end, total }, i) => {
      const height = total ? Math.max(3, total / max * 32) : 2
      return total == null ? null : <rect key={end} x={i * step} y={32 - height} width={step * .76}
        height={height} rx={step > 3 ? 1.5 : .5} opacity={total ? .85 : .24} />
    })}
  </svg>
}

function PlatformCard({ id, name, playback, active, onClick, today, sync, title, unit }) {
  const { period, lifetime, trend } = playback
  return <Action className="om-platform" data-metric-platform={id || 'all'} aria-pressed={active}
    style={{ '--platform-color': id ? `var(--p-${basePlatform(id)}, var(--accent))` : 'var(--accent)' }} onClick={onClick}>
    <span className="om-brand">
      {id ? <Logo id={id} /> : <span className="lg om-all" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          {[3, 13].flatMap(x => [3, 13].map(y => <rect key={x + '/' + y} x={x} y={y} width="7" height="7" rx="2" />))}
        </svg></span>}
      {name}
      {active && <svg className="om-check" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="10" fill="currentColor" /><path d="m5 10 3 3 7-7" stroke="white" strokeWidth="2" fill="none" />
      </svg>}
    </span>
    <span className="om-result">{period.total == null ? <CollectionStatus {...{ id, sync, today }} /> : <>
      <strong><span className="desk-sr">近 {trend.length} 天新增{title} </span>{signed(period.total)}</strong>
      <MiniTrend trend={trend} />
    </>}</span>
    <small><ActionIcon name={title === '播放' ? 'preview' : 'list'} />累计{title} {lifetime.total == null ? '—' : number.format(lifetime.total)} {unit}</small>
  </Action>
}

export default function OverviewMetrics({ catalog, today, sync }) {
  const { parseTime, platformShortNames, platform } = useDesk()
  const [span, setSpan] = React.useState(7)
  const available = React.useMemo(() => {
    const counts = new Map()
    for (const work of catalog.works) for (const [id, channel] of Object.entries(work.channels ?? {})) {
      const kind = channelKind(id, channel)
      if (channel.status === 'published' && kind && !(parseTime(channel.publishedAt) >= parseTime(today) + dayMs))
        counts.set(kind, (counts.get(kind) ?? 0) + 1)
    }
    return counts
  }, [catalog, today, parseTime])
  const [choice, choose] = React.useState('')
  const kind = available.has(choice) ? choice : formats.find(([id]) => available.has(id))?.[0] ?? 'video'
  const [interaction, setInteraction] = React.useState('')
  const [filter, setFilter] = React.useState('')
  const [grouped, group] = React.useState(false)
  const [picked, setPicked] = React.useState(null)
  const groups = React.useMemo(() => [false, true].map(people => {
    const config = definition(kind, people)
    const metric = config.actions.find(([key]) => key === interaction) ?? config.actions[0]
    return { ...config, metric, report: workReport(catalog, today, span, metric[0], parseTime, kind, people) }
  }), [catalog, today, span, interaction, parseTime, kind])
  const populated = groups.filter(g => g.report.playback.count)
  const current = populated.find(g => g.report.platforms.some(row => row.id === filter)) ?? populated[0] ?? groups[0]
  const { title, unit, actions, metric: [metric, label], report: all } = current
  const report = all.platforms.find(row => row.id === filter) ?? all
  const name = id => id ? platformShortNames[basePlatform(id)] ?? platform(basePlatform(id))?.name ?? id :
    populated.length > 1 ? `${title}合计` : '全部平台'
  const single = all.platforms.length === 1
  const scope = name(single ? all.platforms[0].id : report.id)
  const columns = [title, ...actions.map(([, text]) => text)]
  const props = { grouped, scope, name, columns, details: report.details, picked, pick: date => setPicked(date === picked ? null : date) }
  const key = JSON.stringify([kind, span, scope, report.id, grouped, today])
  return <section className="panel overview-metrics" aria-label="作品表现">
    <div className="om-head"><h2>作品表现</h2>
      <div className="om-formats" role="group" aria-label="已发布内容类型及发布条数">{formats.map(([id, text]) =>
        <Action key={id} className="filter-pill" aria-pressed={kind === id} disabled={!available.has(id)}
          onClick={() => { choose(id); setPicked(null); setFilter(''); setInteraction('') }}>
          <FormatIcon kind={id} />{text} {available.get(id) ?? 0}
        </Action>)}</div>
      <div role="group" aria-label="统计周期">{[7, 30].map(days => <Action key={days} className="filter-pill" aria-pressed={span === days}
        onClick={() => { setSpan(days); setPicked(null) }}>近 {days} 天</Action>)}</div>
    </div>
    <div className="om-platforms" role="group" aria-label="发布平台">
      {populated.map(g => (g.report.platforms.length > 1 ? [g.report, ...g.report.platforms] : g.report.platforms).map(({ id, playback }) =>
        <PlatformCard key={id || 'all'} {...{ id, playback, today, sync }} title={g.title} unit={g.unit}
          name={name(id)} active={g === current && (single || report.id === id)}
          onClick={() => { setFilter(id || ''); setPicked(null); if (g !== current) setInteraction('') }} />))}
    </div>
    <div className="om-head">
      <h3>{scope} · 近 {span} 天</h3>
      <div role="group" aria-label="排行方式">{['按渠道', '按作品'].map((text, i) =>
        <Action key={text} className="filter-pill" aria-pressed={grouped === !!i} onClick={() => group(!!i)}>{text}</Action>)}</div>
    </div>
    <div className="om-grid">
      <MetricPanel {...props} key={key} title={title} data={report.playback} unit={unit} />
      <MetricPanel {...props} key={key + metric} title={`互动 · ${label}`} data={report.engagement} unit={metricUnits[metric]}>
        <SelectControl label="互动指标" choices={actions} value={metric} onValueChange={setInteraction} />
      </MetricPanel>
    </div>
  </section>
}
