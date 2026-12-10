import React from 'react'
import { todayBeijing, useDesk } from './shared'
import { aliasMap } from '../accounts.mjs'
import { accountOverview, followerReport } from './audience-metrics.mjs'

const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const fmt = (n, approx = false) => n == null ? '—' : `${approx ? '约 ' : ''}${numbers.format(n)}`
const net = (n, approx) => n == null ? '—' : `${approx ? '约 ' : ''}${n > 0 ? '+' : ''}${fmt(n)}`
const coverage = (n, all) => `${n < all ? '部分覆盖 ' : ''}${n}/${all} 个账号`
const swatch = p => ({ backgroundColor: `var(--p-${p}, #737795)` })

function formatClock(value, parseTime) {
  if (!value) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.slice(5)
  const stamp = parseTime(value)
  return Number.isFinite(stamp) ? clock.format(stamp).slice(5) : value
}

function Source({ source }) {
  const label = typeof source === 'string' ? source : source?.title || source?.href
  const href = typeof source === 'string' ? source : source?.href
  return /^(?:https?:\/\/|\/asset\/)/i.test(href ?? '')
    ? <a className="strip-link" href={href} target="_blank" rel="noreferrer">{label} ↗</a> : label || '来源未登记'
}

function Trend({ report }) {
  const { trend, latest, accounts } = report
  const max = Math.max(1, ...trend.map(d => d.total ?? 0))
  if (!trend.some(d => d.rows.length)) return <figure className="fan-trend">
    <figcaption>近 30 天粉丝走势</figcaption>
    <p className="fan-data">{trend[0].date.slice(5)} 至 {trend.at(-1).date.slice(5)} · 无快照</p>
  </figure>
  return <figure className="fan-trend">
    <figcaption>近 30 天粉丝走势</figcaption>
    <div className="fan-bars" role="img" aria-label="近 30 天各平台已采粉丝总量走势">
      {trend.map(d => <span key={d.date}
        className={!d.rows.length ? 'missing' : d.rows.length < accounts.length ? 'partial' : ''}>
        {latest.platforms.map(p => {
          const value = d.platforms.find(group => group.platform === p.platform)?.value
          return value > 0 ? <i key={p.platform} style={{ ...swatch(p.platform), height: `${100 * value / max}%` }} /> : null
        })}
        {d.total === 0 && <i className="fan-zero" />}
      </span>)}
    </div>
    <div className="fan-axis"><span>{trend[0].date.slice(5)}</span><span>{trend.at(-1).date.slice(5)}</span></div>
  </figure>
}

function Followers({ report, name }) {
  const { latest, accounts, gains } = report
  const dates = latest.rows.map(r => r.end.date).sort()
  const composition = [...latest.platforms].sort((a, b) => b.value - a.value)
  return <section className="panel audience-card" aria-label="粉丝">
    <div className="ph"><h3>粉丝</h3><span className="note">{latest.platforms.length} 个平台 · {accounts.length} 个账号</span></div>
    <div className="fan-total">{fmt(latest.total, latest.approximate)}</div>
    <p className="fan-data">{dates.length ? `最近快照 ${dates[0]}${dates[0] === dates.at(-1) ? '' : ` 至 ${dates.at(-1)}`}` : '无快照'}</p>
    <dl className="fan-gains">{gains.map((g, i) => <div key={i}>
      <dt>{['今日', '近 7 天', '近 30 天'][i]}净增</dt><dd className={g.total < 0 ? 'decline' : g.total > 0 ? 'increase' : ''}>{net(g.total, g.approximate)}</dd>
      <small>{g.rows.length ? coverage(g.rows.length, accounts.length) : '无可比账号'}</small>
    </div>)}</dl>
    {accounts.length > 0 && <>
      <div className="fan-composition" aria-hidden="true">{composition.filter(p => p.value > 0).map(p => <i key={p.platform} style={{ ...swatch(p.platform), flexGrow: p.value }} />)}</div>
      <div className="fan-legend">{composition.map(p => <span key={p.platform}><i style={swatch(p.platform)} />{name(p.platform)} <b>{fmt(p.value, p.approximate)}</b>
        {latest.total > 0 && <small>（{fmt(100 * p.value / latest.total, latest.approximate)}%）</small>}</span>)}</div>
    </>}
    <Trend report={report} />
    {accounts.length > 0 && <details className="audience-sources"><summary>粉丝快照来源</summary>
      {accounts.map(({ platform, days, latest: last }) => <details key={JSON.stringify([platform, last.account])}>
        <summary>{name(platform)} · {last.account} · {days.size} 天</summary>
        <ul>{[...days.values()].sort((a, b) => b.date.localeCompare(a.date)).map(s => <li key={s.date}>
          {s.date} · {fmt(s.total, s.approximate)} 粉丝<br />采集 {s.capturedAt} · <Source source={s.source} />
        </li>)}</ul>
      </details>)}
    </details>}
  </section>
}

function Finding({ label, children }) {
  return <div className="audience-finding"><h4>{label}</h4><div>{children}</div></div>
}

function Growth({ report, name }) {
  const week = report.gains[1]
  if (!week.rows.length) return '无可比账号'
  const max = Math.max(...week.platforms.map(p => p.value))
  const leaders = week.platforms.filter(p => p.value === max)
  const label = leaders.map(p => name(p.platform)).join('、')
  const showShare = leaders.length === 1 && week.platforms.length > 1 && max > 0 && week.platforms.every(p => p.value >= 0)
  return <>{label} {leaders.length > 1 ? '并列最高' : '最高'} <b>{net(max, leaders.some(p => p.approximate))}</b>{showShare && <> · 占净增 {fmt(100 * max / week.total, week.approximate)}%</>}</>
}

function AccountSummary({ report, overview, name, parseTime }) {
  const { summary } = overview
  const { pendingCounts } = summary
  const pendingParts = [
    pendingCounts.approved && `待上架 ${pendingCounts.approved}`,
    pendingCounts.queued && `待审核 ${pendingCounts.queued}`,
    pendingCounts.planned && `排期 ${pendingCounts.planned}`,
    pendingCounts.prepared && `待发 ${pendingCounts.prepared}`,
  ].filter(Boolean)
  const missingText = summary.missingByPlatform
    .map(item => `${name(item.platform)}（${item.count}）`).join(' · ')
  const capturedText = formatClock(summary.latestCapturedAt, parseTime)
  const releaseTime = formatClock(summary.latestRelease?.publishedAt, parseTime)

  return <section className="panel audience-card insights" aria-label="账号概况">
    <div className="ph"><h3>账号概况</h3><a className="link-more" href="#review">数据复盘 ›</a></div>
    <Finding label="近 7 天粉丝净增"><Growth report={report} name={name} /></Finding>
    <Finding label="账号规模">
      {summary.accountCount > 0 ? <><b>{summary.accountCount}</b> 个账号 · {summary.platformCount} 个平台
        <small>粉丝快照 {summary.followerAccounts} 个 · 已发作品 {summary.publishingAccounts} 个</small></> : '暂无已登记账号'}
    </Finding>
    <Finding label="近 7 天发布">
      {summary.liveChannels > 0 ? <><b>{summary.recentPublishedCount}</b> 次
        {summary.latestRelease && <small>最近 {releaseTime} · {name(summary.latestRelease.platform)}{summary.latestRelease.account ? ` ${summary.latestRelease.account}` : ''}</small>}</>
        : '暂无已发记录'}
    </Finding>
    <Finding label="数据采集覆盖">
      {summary.liveChannels > 0 ? <><b>{summary.coveredChannels} / {summary.liveChannels}</b> 个已发渠道有快照
        <small>{summary.missingChannels > 0 ? `待采集：${missingText}` : '全部已发渠道已采'}{capturedText ? ` · 最近 ${capturedText}` : ''}</small></>
        : '暂无已发渠道'}
    </Finding>
    <Finding label="待处理渠道">
      {pendingParts.length ? pendingParts.join(' · ') : summary.liveChannels > 0 ? '全部已发' : '暂无计划'}
    </Finding>
  </section>
}

export default function AudienceCards({ catalog, report: passedReport, overview: passedOverview }) {
  const { platformShortNames, platform, parseTime } = useDesk()
  const [today, setToday] = React.useState(() => todayBeijing().iso)
  React.useEffect(() => {
    if (passedReport && passedOverview) return
    const tick = () => setToday(todayBeijing().iso)
    const midnight = Date.parse(`${today}T00:00:00+08:00`) + 86400000
    const timer = setTimeout(tick, Math.max(0, midnight - Date.now()))
    return () => clearTimeout(timer)
  }, [today, passedReport, passedOverview])
  const aliases = React.useMemo(() => aliasMap(catalog.accountAliases), [catalog.accountAliases])
  const report = React.useMemo(() => passedReport ?? followerReport(catalog.followerSnapshots, today, aliases), [passedReport, catalog.followerSnapshots, today, aliases])
  const overview = React.useMemo(() => passedOverview ?? accountOverview(catalog, today, report, { aliases }), [passedOverview, catalog, today, report, aliases])
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  return <><Followers report={report} name={name} /><AccountSummary report={report} overview={overview} name={name} parseTime={parseTime} /></>
}
