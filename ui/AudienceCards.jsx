import React from 'react'
import { IconAction } from './FormControls'
import { Modal, DialogHeader } from './DialogParts'
import { OverviewCapture } from './TrafficSync'
import { Logo, todayBeijing, useDesk } from './shared'
import { aliasMap } from '../accounts.mjs'
import { accountOverview, followerReport } from './audience-metrics.mjs'

const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const fmt = (n, approx = false) => n == null ? '—' : `${approx ? '约 ' : ''}${numbers.format(n)}`
const net = (n, approx) => n == null ? '—' : `${approx ? '约 ' : ''}${n > 0 ? '+' : ''}${fmt(n)}`
const periods = ['今日', '近 7 天', '近 30 天']
function coverage(gain, accounts, name) {
  const count = gain.rows.length
  if (!count) return '无可比账号'
  if (count === 1 && accounts.length > 1) {
    const { platform, account } = gain.rows[0]
    return `仅统计${accounts.filter(a => a.platform === platform).length === 1 ? name(platform) : account}`
  }
  return `${count}/${accounts.length} 个账号可比`
}
function changeText(row) {
  return row ? `${row.start.date.slice(0,4) === row.end.date.slice(0,4) ? row.start.date.slice(5) : row.start.date} 至 ${row.end.date.slice(5)} · ${net(row.value, row.approximate)}` : '无可比快照'
}
const brandColors = {
  douyin: '#3f424a',
  xhs: '#ff4d67',
  bilibili: '#2cb7f5',
  wechat: '#2bc06b',
  channels: '#f59e0b',
  youtube: '#ef4444',
  zhihu: '#3b82f6',
  kuaishou: '#fb923c',
}
const swatch = p => ({ backgroundColor: brandColors[p] ?? `var(--p-${p}, #737795)` })

function chartCeiling(raw) {
  if (raw <= 0) return 2
  const half = raw / 2
  const pow = 10 ** Math.floor(Math.log10(half))
  const norm = half / pow
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 3 ? 3 : norm <= 4 ? 4 : norm <= 5 ? 5 : norm <= 6 ? 6 : norm <= 8 ? 8 : 10
  return Math.max(2, Math.round(step * pow * 2))
}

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

function Trend({ report, name }) {
  const { parseTime } = useDesk()
  const { trend, latest, accounts } = report
  const [picked, pick] = React.useState(null)
  const [hover, preview] = React.useState(null)
  const [open, setOpen] = React.useState(false)
  const trigger = React.useRef(null)
  const index = trend.findIndex(d => d.date === (hover ?? picked))
  const active = index < 0 ? trend.length - 1 : index
  const day = trend[active]
  const missing = trend.filter(d => !d.rows.length && !d.carried.rows.length).length
  const hasCarry = trend.some(d => d.carried.rows.length)
  const rawMax = Math.max(0, ...trend.map(d => (d.total ?? 0) + (d.carried.total ?? 0)))
  const ceiling = chartCeiling(rawMax)
  const platformOrder = [...latest.platforms].sort((a, b) => b.value - a.value || a.platform.localeCompare(b.platform))
  const text = day.rows.length ? `实采 ${fmt(day.total, day.approximate)} 人` : day.carried.rows.length ? `沿用 ${fmt(day.carried.total, day.carried.approximate)} 人` : '无快照'
  const carry = day.carried
  const scope = `${day.rows.length}/${accounts.length} 个账号有快照${carry.rows.length ? ` · 沿用 ${carry.rows.length} 个` : ''}`
  const groups = [...day.platforms].sort((a,b) => b.value - a.value)
  const detail = groups.map(p => `${name(p.platform)} ${fmt(p.value, p.approximate)}`).join('，')
  const retained = carry.rows.map(row => `${row.account} ${fmt(row.value, row.approximate)}（${row.end.date.slice(5)}）`).join('，')
  function dateAt(event) {
    const rect = event.currentTarget.getBoundingClientRect()
    return trend[Math.max(0, Math.min(trend.length - 1, Math.floor((event.clientX - rect.left) * trend.length / rect.width)))].date
  }
  return <figure className="fan-trend">
    <figcaption>近 30 天粉丝快照
      {missing > 0 && missing < trend.length && <small className="fan-missing">无快照 {missing} 天</small>}
      {hasCarry && <small className="fan-carried-key"><i className="fan-carried" />沿用上次</small>}
      {accounts.length > 0 && <button type="button" className="text-button" ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>快照明细 ›</button>}
    </figcaption>
    {missing === trend.length ? <p className="fan-data">{trend[0].date.slice(5)} 至 {trend.at(-1).date.slice(5)} · 无快照</p> : <>
      <div className="fan-chart-frame">
        <div className="fan-y-axis" aria-hidden="true">
          <span>{fmt(ceiling)}</span>
          <span>{fmt(ceiling / 2)}</span>
          <span>0</span>
        </div>
        <div className="fan-plot-col">
          <div className="fan-plot-stage">
            <div className="fan-gridlines" aria-hidden="true"><i /><i /><i /></div>
            <div className="fan-bars" role="slider" tabIndex={0} aria-label="每日粉丝快照" aria-valuemin={1} aria-valuemax={trend.length} aria-valuenow={active + 1}
              aria-valuetext={[day.date, text, scope, detail, retained && `沿用 ${retained}`].filter(Boolean).join('，')}
              onPointerMove={e => { if (e.pointerType === 'mouse') preview(dateAt(e)) }} onPointerLeave={() => preview(null)}
              onClick={e => { pick(dateAt(e)); preview(null) }} onKeyDown={e => {
                const next = { ArrowRight: active + 1, ArrowUp: active + 1, ArrowLeft: active - 1, ArrowDown: active - 1, Home: 0, End: trend.length - 1 }[e.key]
                if (next == null) return
                e.preventDefault(); preview(null); pick(trend[Math.min(trend.length - 1, Math.max(0, next))].date)
              }}>
              {trend.map((d, i) => {
                const totalVal = (d.total ?? 0) + (d.carried.total ?? 0)
                const pct = totalVal > 0 ? Math.min(100, Math.max(3.5, 100 * totalVal / ceiling)) : 0
                const isEmpty = !d.rows.length && !d.carried.rows.length
                const realSegs = platformOrder.flatMap(p => {
                  const value = d.platforms.find(group => group.platform === p.platform)?.value
                  return value > 0 ? [{ platform: p.platform, value }] : []
                })
                const carrySegs = platformOrder.flatMap(p => {
                  const value = d.carried.platforms.find(group => group.platform === p.platform)?.value
                  return value > 0 ? [{ platform: p.platform, value }] : []
                })
                return <span key={d.date} aria-hidden="true" data-active={active === i} className={isEmpty ? 'missing' : undefined}>
                  {totalVal > 0 && <span className="fan-col" style={{ height: `${pct}%` }}>
                    {realSegs.map(seg => <i key={seg.platform} style={{ ...swatch(seg.platform), flexGrow: seg.value }} />)}
                    {carrySegs.map(seg => <i key={`carry-${seg.platform}`} className="fan-carried" style={{ ...swatch(seg.platform), flexGrow: seg.value }} />)}
                  </span>}
                  {d.total === 0 && <i className="fan-zero" />}
                  {d.total == null && d.carried.total === 0 && <i className="fan-zero fan-carried" />}
                </span>
              })}
            </div>
          </div>
          <div className="fan-axis">{[0, 7, 14, 21, 29].map(i => <span key={i}>{trend[i].date.slice(5)}</span>)}</div>
        </div>
      </div>
      <div className="fan-footer">
        <div className="fan-readout"><time dateTime={day.date}>{day.date.slice(5)}</time><strong>{text}</strong><span>{scope}</span></div>
        {groups.length > 0 && <div className="fan-breakdown">{groups.map(p => <span key={p.platform}><i style={swatch(p.platform)} />{name(p.platform)} <b>{fmt(p.value,p.approximate)}</b></span>)}</div>}
        {retained && <div className="fan-retained">沿用 {retained}</div>}
      </div>
    </>}
    {open && <Modal id="fan-history" titleId="fan-history-title" className="dialog-md" setDialog={() => setOpen(false)} onCloseAutoFocus={e => { e.preventDefault(); trigger.current?.focus() }}>
      <DialogHeader id="fan-history" titleId="fan-history-title" title="粉丝快照明细">全部历史 · {accounts.length} 个账号 · 北京时间</DialogHeader>
      <div className="dialog-body">{accounts.map(({ platform, account, days, latest: last, comparisons, recorded }) => <details key={JSON.stringify([platform, account])}>
        <summary><Logo id={platform} small /><span>{name(platform)} · {account}<small>最近 {last.date} · 共 {days.size} 天快照</small>
          {comparisons.some(row => !row) && <small>{recorded ? `记录期 ${changeText(recorded)}` : '仅有一天记录'}</small>}</span><b>{fmt(last.total,last.approximate)} 人</b></summary>
        <dl className="fan-comparisons">{comparisons.map((row,i) => <div key={i}><dt>{periods[i]}净增</dt><dd>{changeText(row)}</dd></div>)}</dl>
        <ul>{[...days.values()].sort((a,b) => b.date.localeCompare(a.date)).map(s => <li key={s.date}>
          <time>{s.date}</time><b>{fmt(s.total,s.approximate)} 人</b><span>采集 {formatClock(s.capturedAt, parseTime)} · <Source source={s.source} /></span>
        </li>)}</ul>
      </details>)}</div>
    </Modal>}
  </figure>
}

function Followers({ report, name }) {
  const { latest, accounts, gains } = report
  if (!accounts.length) return <section className="panel audience-card fan-empty" aria-label="粉丝">
    <div className="ph"><h3>粉丝</h3><span className="note">暂无粉丝快照</span></div>
  </section>
  const dates = latest.rows.map(r => r.end.date).sort()
  const composition = [...latest.platforms].sort((a, b) => b.value - a.value)
  return <section className="panel audience-card" aria-label="粉丝">
    <div className="ph"><h3>粉丝</h3><span className="note">{latest.platforms.length} 个平台 · {accounts.length} 个账号</span></div>
    <div className="fan-total">{fmt(latest.total, latest.approximate)}</div>
    <p className="fan-data">{dates.length ? `各账号最新合计 · ${dates[0]}${dates[0] === dates.at(-1) ? '' : ` 至 ${dates.at(-1)}`}` : '无快照'}</p>
    <dl className="fan-gains">{gains.map((g, i) => <div key={i}>
      <dt>{periods[i]}净增</dt><dd className={g.total < 0 ? 'decline' : g.total > 0 ? 'increase' : ''}>{net(g.total, g.approximate)}</dd>
      <small>{coverage(g, accounts, name)}</small>
    </div>)}</dl>
    {accounts.length > 0 && <>
      <div className="fan-composition" aria-hidden="true">{composition.filter(p => p.value > 0).map(p => <i key={p.platform} style={{ ...swatch(p.platform), flexGrow: p.value }} />)}</div>
      <div className="fan-legend">{composition.map(p => <span key={p.platform}><i style={swatch(p.platform)} />{name(p.platform)} <b>{fmt(p.value, p.approximate)}</b>
        {latest.total > 0 && <small>（{fmt(100 * p.value / latest.total, latest.approximate)}%）</small>}</span>)}</div>
    </>}
    <Trend report={report} name={name} />
  </section>
}

function Growth({ report, name }) {
  const week = report.gains[1]
  if (!week.rows.length) return <small>无可比账号</small>
  const max = Math.max(...week.platforms.map(p => p.value))
  const leaders = week.platforms.filter(p => p.value === max)
  const showShare = leaders.length === 1 && week.platforms.length > 1 && !week.approximate && max > 0 && week.platforms.every(p => p.value >= 0)
  return <div className="insight-value">
    {leaders.map(p => <span className="insight-brand" key={p.platform}><Logo id={p.platform} small />{name(p.platform)}</span>)}
    {week.platforms.length > 1 && (leaders.length > 1 ? '并列最高' : '最高')}
    <b className={max > 0 ? 'gain' : max < 0 ? 'loss' : ''}>{net(max, leaders.some(p => p.approximate))}</b>
    {showShare && <small>占净增 {fmt(100 * max / week.total, week.approximate)}%</small>}
  </div>
}

function SnapshotCoverage({ summary, name, capturedText }) {
  const { coveredChannels, liveChannels, missingByPlatform } = summary
  if (!liveChannels) return <div className="snapshot-coverage">暂无已发渠道</div>
  const percent = 100 * coveredChannels / liveChannels
  return <div className="snapshot-coverage">
    <div className="snapshot-ring" role="img" aria-label={`已发渠道快照覆盖率 ${fmt(percent)}%`}>
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="35" stroke="var(--info-bg)" />
        {percent > 0 && <circle cx="40" cy="40" r="35" pathLength="100" stroke="var(--accent)" strokeDasharray={`${percent} 100`} strokeLinecap="round" />}
      </svg>
      <span>{percent > 99 && percent < 100 ? '>99' : percent > 0 && percent < 1 ? '<1' : Math.round(percent)}<small>%</small></span>
    </div>
    <div className="snapshot-head"><strong>数据采集覆盖</strong>
      <span>{coveredChannels} / {liveChannels} 个已发渠道有快照</span>
      {capturedText && <small>最近采集 {capturedText}</small>}
    </div>
    {missingByPlatform.length > 0 && <div className="snapshot-missing">待采集
      {missingByPlatform.map(({ platform, count }) => <span className="insight-brand" key={platform}><Logo id={platform} small /><span>{name(platform)}</span> <b>{count}</b></span>)}
    </div>}
  </div>
}

function AccountSummary({ report, overview, name, parseTime, sync, onCollection, showCollection }) {
  const { summary } = overview
  const { pendingCounts } = summary
  const pendingParts = [
    pendingCounts.approved && `待上架 ${pendingCounts.approved}`,
    pendingCounts.queued && `待审核 ${pendingCounts.queued}`,
    pendingCounts.planned && `排期 ${pendingCounts.planned}`,
    pendingCounts.prepared && `待发 ${pendingCounts.prepared}`,
  ].filter(Boolean)
  const capturedText = formatClock(summary.latestCapturedAt, parseTime)
  const latest = summary.latestRelease
  const releaseTime = formatClock(latest?.publishedAt, parseTime)
  return <section className="panel audience-card insights" aria-label="账号概况">
    <div className="ph"><h3>账号概况</h3><div className="capture-actions">
      <IconAction icon="account" label="新增账号" data-add-account="" />
      {sync && <OverviewCapture sync={sync} onCollection={onCollection} />}
      {showCollection && <a className="link-more" href="#analytics?collection=1" onClick={onCollection}>采集工具</a>}
    </div></div>
    <div className="insight-content">
      <div className="insight-stats">
        <dl>
          <div><dt>账号</dt><dd>{fmt(summary.accountCount)}</dd></div>
          <div><dt>平台</dt><dd>{fmt(summary.platformCount)}</dd></div>
          <div><dt>近 7 天发布</dt><dd>{summary.liveChannels ? fmt(summary.recentPublishedCount) : '—'}</dd></div>
        </dl>
        <small>{summary.accountCount ? `${summary.followerAccounts} 个账号有粉丝快照 · ${summary.publishingAccounts} 个账号已发布` : '暂无已登记账号'}</small>
      </div>
      <SnapshotCoverage summary={summary} name={name} capturedText={capturedText} />
      <div className="insight-rows">
        <div><span>近 7 天粉丝净增</span><Growth report={report} name={name} /></div>
        <div><span>最近发布</span>{latest ? <div className="insight-value">
          <span className="insight-brand"><Logo id={latest.platform} small />{name(latest.platform)}</span>{latest.account}
          <small>{releaseTime}</small></div> : <small>暂无已发记录</small>}</div>
        <a href="#distribution"><span>待处理渠道</span><span className="insight-value">
          {pendingParts.length ? pendingParts.map(part => <b className="insight-pending" key={part}>{part}</b>) : summary.liveChannels ? '全部已发' : '暂无计划'}
          <span aria-hidden="true">›</span></span></a>
      </div>
    </div>
  </section>
}

export function useAudienceDay(externalDay) {
  const [today, setToday] = React.useState(() => todayBeijing().iso)
  React.useEffect(() => {
    if (externalDay) return
    const tick = () => setToday(todayBeijing().iso)
    const midnight = Date.parse(`${today}T00:00:00+08:00`) + 86400000
    const timer = setTimeout(tick, Math.max(0, midnight - Date.now()))
    return () => clearTimeout(timer)
  }, [today, externalDay])
  return externalDay ?? today
}

export default function AudienceCards({ catalog, sync, onCollection, showCollection = true, today: day, report: passedReport, overview: passedOverview }) {
  const { platformShortNames, platform, parseTime } = useDesk()
  const today = useAudienceDay(day)
  const aliases = React.useMemo(() => aliasMap(catalog.accountAliases), [catalog.accountAliases])
  const report = React.useMemo(() => passedReport ?? followerReport(catalog.followerSnapshots, today, aliases), [passedReport, catalog.followerSnapshots, today, aliases])
  const overview = React.useMemo(() => passedOverview ?? accountOverview(catalog, today, report, { aliases }), [passedOverview, catalog, today, report, aliases])
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  return <><Followers report={report} name={name} /><AccountSummary showCollection={showCollection} sync={sync} onCollection={onCollection} report={report} overview={overview} name={name} parseTime={parseTime} /></>
}
