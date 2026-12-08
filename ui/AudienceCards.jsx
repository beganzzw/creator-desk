import React from 'react'
import { todayBeijing, useDesk } from './shared'
import { analyzedWork, followerReport, playThreshold, releaseComparison } from './audience-metrics.mjs'

const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const fmt = (n, approx = false) => n == null ? '—' : `${approx ? '约 ' : ''}${numbers.format(n)}`
const net = (n, approx) => n == null ? '—' : `${approx ? '约 ' : ''}${n > 0 ? '+' : ''}${fmt(n)}`
const coverage = (n, all) => `${n < all ? '部分覆盖 ' : ''}${n}/${all} 个账号`
const swatch = p => ({ backgroundColor: `var(--p-${p}, #737795)` })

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

function Release({ sample, report }) {
  if (!sample.date) return '首发日期缺失'
  const { release, history, average, approximate } = releaseComparison(report.accounts, sample.date)
  if (!release.rows.length) return `${sample.date} · 无可比账号`
  return <>{sample.date} · 净增 <b>{net(release.total, release.approximate)}</b>
    <small>此前 7 天日均 {net(average, approximate)} · 基线 {history.length}/7 天</small>
    <small>{coverage(release.rows.length, report.accounts.length)}</small></>
}

function MetricRanking({ rows, field, name }) {
  const valid = rows.filter(r => r[field] !== null).sort((a, b) => b[field] - a[field])
  const isRate = field === 'rate'
  if (!rows.length) return '无达标平台'
  if (!valid.length) {
    const gaps = rows.map(r => {
      const missing = isRate ? r.names.filter((_, i) => r.interactions[i] === null) : [r.names[2]]
      return `${name(r.platform)}缺${missing.join('、')}`
    })
    return <>{gaps.join('；')}<small>覆盖 0/{rows.length} 个达标平台</small></>
  }
  const unit = isRate ? '%' : ' 个'
  function group(value) {
    const tied = valid.filter(r => r[field] === value)
    return <b>{tied.map(r => name(r.platform)).join('、')} {fmt(value, tied.some(r => isRate ? r.rateApprox : r.savesApprox))}{unit}</b>
  }
  const first = valid[0][field], last = valid.at(-1)[field]
  return <>{valid.length === 1 ? '仅' : first === last ? '并列 ' : '最高 '}{group(first)}{isRate && first !== last && <> · 最低 {group(last)}</>}
    <small>覆盖 {valid.length}/{rows.length} 个达标平台</small></>
}

function Analysis({ report, analysis, name }) {
  const { sample } = analysis
  const eligible = sample?.platforms.filter(p => p.views >= playThreshold) ?? []
  const top = eligible[0]
  const leaders = eligible.filter(p => p.views === top?.views)
  return <section className="panel audience-card insights" aria-label="数据分析">
    <div className="ph"><h3>数据分析</h3></div>
    <Finding label="近 7 天粉丝净增"><Growth report={report} name={name} /></Finding>
    {sample ? <>
      <button className="audience-work" type="button" data-work={sample.work.id}>{sample.work.title} ›</button>
      <Finding label="首发日"><Release sample={sample} report={report} /></Finding>
      <Finding label="播放来源">{top ? <>{leaders.map(p => name(p.platform)).join('、')}{leaders.length > 1 ? '并列最多，各占' : '占'}已知播放的 <b>{fmt(100 * top.views / sample.views, sample.platforms.some(p => p.viewsApprox))}%</b>（{fmt(top.views, leaders.some(p => p.viewsApprox))} / {fmt(sample.views, sample.platforms.some(p => p.viewsApprox))}）</> : `最高播放低于 ${playThreshold}`}
        <small>覆盖 {sample.platforms.length}/{sample.published} 渠道 · ≥ {playThreshold} 播放 {eligible.length} 个平台</small>
      </Finding>
      <Finding label="互动率"><MetricRanking rows={eligible} field="rate" name={name} /></Finding>
      <Finding label="每百播收藏"><MetricRanking rows={eligible} field="saves" name={name} /></Finding>
      <details className="audience-sources"><summary>作品数据来源</summary>
        <ul>{sample.platforms.map(r => <li key={r.platform}><b>{name(r.platform)}</b> · {r.viewName} {fmt(r.views, r.viewsApprox)} · 占已知播放 {fmt(100 * r.views / sample.views, sample.platforms.some(p => p.viewsApprox))}%
          <br />{r.names.map((k, i) => `${k} ${fmt(r.interactions[i], r.snap.approximateMetrics?.includes(k))}`).join(' · ')}
          <br />{r.views < playThreshold ? `低于 ${playThreshold} 播放` : `互动率 ${r.rate === null ? '—' : `${fmt(r.rate, r.rateApprox)}%`} · 每百播收藏 ${fmt(r.saves, r.savesApprox)}`}
          <br />采集 {r.snap.capturedAt} · <Source source={r.snap.source} />
        </li>)}</ul>
      </details>
    </> : <Finding label="作品样本">暂无样本</Finding>}
  </section>
}

export default function AudienceCards({ catalog }) {
  const { platformShortNames, platform } = useDesk()
  const [today, setToday] = React.useState(() => todayBeijing().iso)
  React.useEffect(() => {
    const tick = () => setToday(todayBeijing().iso)
    const midnight = Date.parse(`${today}T00:00:00+08:00`) + 86400000
    const timer = setTimeout(tick, Math.max(0, midnight - Date.now()))
    return () => clearTimeout(timer)
  }, [today])
  const report = React.useMemo(() => followerReport(catalog.followerSnapshots, today), [catalog.followerSnapshots, today])
  const analysis = React.useMemo(() => analyzedWork(catalog, today), [catalog, today])
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  return <><Followers report={report} name={name} /><Analysis report={report} analysis={analysis} name={name} /></>
}
