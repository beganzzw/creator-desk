import React from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { metricUnits, platformMetrics } from '../traffic-metrics.mjs'
import { Action, SelectControl } from './FormControls'
import { SegmentedControl } from './ViewParts'
import { InlineSkeleton } from './LoadingSkeleton'
import { basePlatform } from '../content-key.mjs'
import { AdvancedBots, isBasePlatform, Logo, todayBeijing, useDesk } from './shared'
import { ArchiveCard } from './Views'
import { episodeNumber } from './archive-order.mjs'
import { materialKind, publishAction } from './PlatformMaterial'
import { aliasMap, canonicalAccount } from '../accounts.mjs'
import { fanReport, fanSummary } from './fan-report.mjs'
import { useTrafficSync } from './TrafficSync'

const secondary = 'btn btn-sm overview-action'
const actionIcons = {
  draft: 'M13 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-7M10 14l1-4 7-7a2.1 2.1 0 0 1 3 3l-7 7-4 1Z',
  plan: 'M9 6h11M9 12h11M9 18h11M3 6l1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 14h1m3 0h1m3 0h1M8 17h1m3 0h1',
  collect: 'M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  plus: 'M12 4v16M4 12h16',
  chart: 'M5 20V10m7 10V4m7 16v-7',
  fans: 'M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20c0-7 14-7 14 0M16 5a3.5 3.5 0 0 1 0 6.5M18 15c2.5.7 4 2.2 4 5',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
}
function OverviewIcon({ name }) {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={actionIcons[name]} /></svg>
}

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const fmt = (n, approx = false) => n == null ? '—' : `${approx ? '约 ' : ''}${number.format(n)}`
const net = (n, approx) => n == null ? '—' : `${approx ? '约 ' : ''}${n > 0 ? '+' : ''}${number.format(n)}`
const isQueued = ({ channel }) => ['queued', 'review'].includes(channel.status)
const isPendingRelease = ({ channel }) => ['prepared', 'pending'].includes(channel.status)

function featuredCandidates(works, liveCount, byRecent) {
  const pending = works.filter(work => Object.values(work.channels).some(channel => channel.status === 'prepared'))
    .sort((a, b) => (b.videoUpdatedAt || 0) - (a.videoUpdatedAt || 0) || byRecent(a, b))
  const recent = works.filter(work => liveCount(work) > 0).sort(byRecent)
  const newestDelivery = pending.find(work => !liveCount(work))
  const picks = []
  for (const work of [newestDelivery, ...pending, ...recent]) {
    if (work && !picks.some(item => item.id === work.id)) picks.push(work)
    if (picks.length === 3) break
  }
  return picks.length ? picks : works.slice(0, 3)
}

function HeroPublishButton({ work, ready }) {
  const { platform } = useDesk()
  if (work.deliveryStage === 'review') {
    return <button type="button" className="btn btn-primary btn-sm" data-work={work.id}>查看审看版</button>
  }
  if (ready.length === 1) {
    const { id } = ready[0]
    return <button type="button" className="btn btn-primary btn-sm" {...publishAction(work, id)}>发布到 {platform(id).name}</button>
  }
  return (
    <button type="button" className={ready.length ? 'btn btn-primary btn-sm' : secondary} {...publishAction(work)}>
      {ready.length ? '选择平台发布' : '分发到更多平台'}
    </button>
  )
}

const seriesName = item => item.series?.trim() || '未分类'
const kindName = { video: '视频', image_set: '图文', article: '文章' }

function HeroChannels({ work, entries }) {
  const { catalog, live, platform, platformShortNames, publishBlocked } = useDesk()
  if (!entries.length) return <div className="plats">尚未关联渠道</div>
  const groups = Map.groupBy(entries, ({ channel }) =>
    channel.status === 'booked' && channel.publicationSync?.status === 'booked'
      ? '已预约' : catalog.states[channel.status] ?? channel.status)
  return <div className="plats">
    {[...groups].map(([label, rows]) => {
      const published = live.has(rows[0].channel.status)
      return <div key={label} role="group" aria-label={label} className="hero-channel-set">
        <span>{label}{published ? ` ${rows.length}/${entries.length}` : rows.length > 1 ? ` ${rows.length}` : ''}</span>
        <div className="hero-channels">
          {rows.map(({ id, channel }) => {
            const base = basePlatform(id)
            const name = platformShortNames[base] ?? platform(id)?.name ?? id
            const kind = materialKind(work, id)
            const ready = work.deliveryStage !== 'review' && !publishBlocked.has(channel.status)
            const action = ready ? publishAction(work, id) : { 'data-work': work.id, 'data-channel': id }
            return <Action key={id} className="pl" {...action}
              aria-label={`${name} · ${kindName[kind]} · ${label}`}>
              <Logo id={id} />{kind !== 'video' && <span>{kindName[kind]}</span>}
            </Action>
          })}
        </div>
      </div>
    })}
  </div>
}

function HeroCard({ catalog, heroWorkId, onHeroChange }) {
  const advanced = React.useContext(AdvancedBots)
  const { liveCount, byRecent, channelEntries, portraitCover, episodeLabel } = useDesk()
  const remembered = React.useRef(new Map())
  const touch = React.useRef(null)
  const { groups, featured } = React.useMemo(() => {
    const groups = Map.groupBy(catalog.works, seriesName)
    for (const list of groups.values()) list.sort((a, b) => episodeNumber(a) - episodeNumber(b) ||
      (a.videoUpdatedAt || 0) - (b.videoUpdatedAt || 0) || a.id.localeCompare(b.id))
    const featured = new Map()
    for (const item of featuredCandidates(catalog.works, liveCount, byRecent)) {
      if (!featured.has(seriesName(item))) featured.set(seriesName(item), item)
    }
    for (const [series, list] of groups) if (!featured.has(series)) featured.set(series, list.at(-1))
    return { groups, featured }
  }, [catalog.works, liveCount, byRecent])
  const work = catalog.works.find(item => item.id === heroWorkId) ?? featured.values().next().value
  if (!work) return <section className="panel focus-empty">暂无作品</section>
  const series = seriesName(work)
  const list = groups.get(series)
  const index = list.indexOf(work)
  const choices = [...featured].map(([key, fallback]) => key === series ? work :
    groups.get(key).find(item => item.id === remembered.current.get(key)) ?? fallback)
  function select(id) {
    remembered.current.set(series, work.id)
    onHeroChange(id)
  }
  function step(delta) {
    if (list.length > 1) select(list[(index + delta + list.length) % list.length].id)
  }
  function keyStep(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target.closest('[role="combobox"], [role="listbox"]')) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      step(event.key === 'ArrowLeft' ? -1 : 1)
    }
  }
  function swipe(event) {
    const start = touch.current, end = event.changedTouches[0]
    touch.current = null
    if (!start || !end || start.id !== work.id || event.touches.length) return
    const dx = end.clientX - start.x, dy = end.clientY - start.y
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.6) step(dx < 0 ? 1 : -1)
  }

  const reviewing = work.deliveryStage === 'review'
  const entries = channelEntries(work)
  const ready = entries.filter(({ channel }) => ['prepared', 'planned'].includes(channel.status))
  const cover = portraitCover(work)
  const createFirst = !reviewing && !ready.length
  const create = <Action className={createFirst ? 'btn btn-primary btn-sm' : secondary}
    data-work={work.id} data-tab="creation" aria-haspopup="dialog">继续创作</Action>

  return <section className="panel hero" aria-label="焦点作品" onKeyDown={keyStep}>
    <div className="hero-body" onTouchStart={event => {
      const point = event.touches[0]
      touch.current = event.touches.length === 1 ? { x: point.clientX, y: point.clientY, id: work.id } : null
    }} onTouchEnd={swipe} onTouchCancel={() => { touch.current = null }}>
      {cover && <div className="stage">
        <img key={work.id} src={cover.href} alt="" decoding="async" />
      </div>}
      <div className="hero-nav">
        {choices.length === 1 ? <span className="hero-series">{series}</span> :
          <SelectControl className="hero-series-picker" menuClassName="hero-series-menu" label="全部系列"
            choices={choices.map(item => {
              const hasReady = Object.values(item.channels).some(channel => channel.status === 'prepared')
              const state = liveCount(item) ? 'live' : hasReady ? 'ready' : 'other'
              return [item.id, <React.Fragment key={item.id}>{seriesName(item)}<span className="hero-option" data-state={state}> - {item.title}</span></React.Fragment>]
            })} value={work.id} onValueChange={select} />}
        {work.episode && <span className="hero-episode">{episodeLabel(work.episode)}</span>}
        {list.length > 1 && <div className="hero-pager" role="group" aria-label={`${series}系列作品`}>
          <Action aria-label="同系列上一件作品" onClick={() => step(-1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg></Action>
          <span>{index + 1} / {list.length}</span>
          <Action aria-label="同系列下一件作品" onClick={() => step(1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg></Action>
        </div>}
      </div>
      <h1 aria-live="polite" aria-atomic="true">{work.title}</h1>
      <HeroChannels work={work} entries={entries} />
      <div className="hero-foot">
        {createFirst && create}
        <HeroPublishButton work={work} ready={ready} />
        {!createFirst && create}
        {advanced && !reviewing && <Action className={secondary} data-enqueue-work={work.id} aria-haspopup="dialog">交给发布 Bot</Action>}
        {!reviewing && <Action className={secondary} data-work={work.id}>查看档案</Action>}
      </div>
    </div>
  </section>
}

function AccountMenu({ id, name }) {
  const trigger = React.useRef(null)
  const restore = () => trigger.current?.focus({ preventScroll: true })
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><Action ref={trigger} className="work-more" aria-label={`更多操作 · ${name}`}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor">{[3,9,15].map(x => <circle key={x} cx={x} cy="9" r="1.6" />)}</svg>
    </Action></Menu.Trigger>
    <Menu.Portal><Menu.Content className="filter-select-content work-menu" align="end" sideOffset={4} collisionPadding={8}>
      <Menu.Item asChild onSelect={restore}><Action className="filter-select-item" data-manage-accounts={id}>账号管理</Action></Menu.Item>
      <Menu.Item asChild onSelect={restore}><Action className="filter-select-item" data-goto="distribution" data-goto-platform={id}>发布计划</Action></Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}

const fanPeriods = [['today', '今日'], ['yesterday', '昨日'], ['7d', '近 7 天'], ['30d', '近 30 天']]
const periodKey = 'creatorDesk:overviewFanPeriod'
const fansHref = '#analytics?view=fans'
const fanMetrics = [['total', '粉丝合计', 'count'], ['net', '净增', 'netCount'], ['gained', '新增', 'gainedCount'], ['lost', '取关', 'lostCount']]

function ChevronRight({ className = 'fan-chevron' }) {
  return <svg className={className} viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
    <path d="M4.5 2.5L8 6L4.5 9.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function FanTrend({ trend = [], tone = 'flat', activeDate, onScrub, primary }) {
  const gradId = React.useId()
  const svgRef = React.useRef(null)
  const points = trend.filter(point => point.total != null)
  const start = trend.length ? Date.parse(trend[0].date) : NaN
  const span = trend.length ? Date.parse(trend.at(-1).date) - start : 0

  if (points.length < 2 || !(span > 0)) {
    if (!primary) return null
    const single = points.length === 1 && span > 0 ? 6 + 148 * (Date.parse(points[0].date) - start) / span : null
    return <div className="fan-spark-slot is-minimal" aria-hidden="true">
      <svg className={`fan-spark tone-${tone}`} viewBox="0 0 160 30">
        <line x1="4" y1="26" x2="156" y2="26" className="fan-spark-base" />
        {single != null && <circle cx={single} cy="16" r="2.6" className="fan-spark-dot" />}
      </svg>
    </div>
  }

  const totals = points.map(point => point.total)
  const low = Math.min(...totals), range = Math.max(...totals) - low
  const coords = points.map((point, i) => {
    const stamp = Date.parse(point.date)
    const prevStamp = i > 0 ? Date.parse(points[i - 1].date) : NaN
    return {
      point,
      x: 6 + 148 * (stamp - start) / span,
      y: range ? 24 - 18 * (point.total - low) / range : 15,
      join: stamp - prevStamp === 86400000,
    }
  })

  const runs = []
  for (const item of coords) {
    if (!item.join || !runs.length) runs.push([item])
    else runs.at(-1).push(item)
  }

  const strokePath = coords.map(({ x, y, join }) => `${join ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
  const areaPaths = runs.filter(run => run.length >= 2).map(run =>
    `M${run[0].x.toFixed(1)} 28 ` + run.map(({ x, y }) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join(' ') +
    ` L${run.at(-1).x.toFixed(1)} 28 Z`
  )
  const active = activeDate ? coords.find(c => c.point.date === activeDate) : null
  const anchor = active ?? coords.at(-1)
  const effectiveTone = tone === 'flat' && range > 0 ? 'accent' : tone

  function handleMove(event) {
    if (!onScrub || !svgRef.current) return
    const rect = svgRef.current.getBoundingClientRect()
    if (!rect.width) return
    const x = ((event.clientX - rect.left) / rect.width) * 160
    let nearest = coords[0], best = Infinity
    for (const item of coords) {
      const dist = Math.abs(item.x - x)
      if (dist < best) { best = dist; nearest = item }
    }
    onScrub(nearest.point)
  }

  return <div className="fan-spark-slot" onPointerMove={handleMove} onPointerLeave={() => onScrub?.(null)}>
    <svg ref={svgRef} className={`fan-spark tone-${effectiveTone}`} viewBox="0 0 160 30" role="img"
      aria-label={`粉丝总量趋势 ${totals[0]} 至 ${totals.at(-1)}`}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.18" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1="4" y1="28" x2="156" y2="28" className="fan-spark-base" />
      {areaPaths.map((d, i) => <path key={i} d={d} fill={`url(#${gradId})`} />)}
      <path d={strokePath} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      {coords.map(({ x, y, join }, i) => (!join && !coords[i + 1]?.join) &&
        <circle key={i} cx={x} cy={y} r="2.2" className="fan-spark-dot" />)}
      {active && <line x1={active.x} y1="2" x2={active.x} y2="28" className="fan-spark-cursor" />}
      {anchor && <circle cx={anchor.x} cy={anchor.y} r={active ? 3.5 : 2.7} className={`fan-spark-dot${active ? ' is-active' : ''}`} />}
    </svg>
  </div>
}

function platformFans(accounts, parseTime) {
  if (accounts.length === 1) return accounts[0]
  const days = Map.groupBy(accounts.flatMap(row => row.trend ?? []), point => point.date)
  // Only connect dates with the same complete set of accounts.
  const trend = [...days.keys()].sort().map(date => {
    const points = days.get(date)
    const complete = points.length === accounts.length
    const total = complete && points.every(point => point.total != null)
      ? points.reduce((sum, point) => sum + point.total, 0) : null
    const allFlows = complete && points.every(p => p.gained != null && p.lost != null)
    const allNet = complete && points.every(p => p.net != null)
    return {
      date, total,
      ...(allNet && { net: points.reduce((sum, p) => sum + p.net, 0), approximate: points.some(p => p.approximate) }),
      ...(allFlows && { gained: points.reduce((sum, p) => sum + p.gained, 0), lost: points.reduce((sum, p) => sum + p.lost, 0) }),
    }
  })
  const latest = accounts.map(row => row.capturedAt).filter(value => Number.isFinite(parseTime(value)))
    .sort((a, b) => parseTime(b) - parseTime(a))[0]
  return { ...fanSummary(accounts), trend, capturedAt: latest }
}

function FanFigures({ data, size, primary, period, platform }) {
  const { parseTime } = useDesk()
  const [scrub, setScrub] = React.useState(null)
  React.useEffect(() => { setScrub(null) }, [period, platform])
  const stamp = parseTime(data.capturedAt)
  const coverage = key => size > 1 && data[key] < size ? <small> ({data[key]}/{size})</small> : null
  const daily = !scrub && period === 'today' && data.gained == null && data.lost == null
    ? data.trend?.findLast(p => p.gained != null && p.lost != null) : null
  const shownTotal = scrub ? scrub.total : data.total
  const shownNet = scrub ? scrub.net : data.net
  const shownApprox = scrub ? Boolean(scrub.approximate) : Boolean(data.approximate)
  const shownGained = scrub ? scrub.gained : (daily?.gained ?? data.gained)
  const shownLost = scrub ? scrub.lost : (daily?.lost ?? data.lost)
  const dayChip = scrub ? scrub.date.slice(5) : daily ? daily.date.slice(5) : null
  const tone = shownNet > 0 ? 'up' : shownNet < 0 ? 'down' : 'flat'
  const href = `${fansHref}&platform=${encodeURIComponent(platform)}&period=${period}${scrub ? `&date=${scrub.date}` : ''}`
  const metaText = scrub
    ? `${scrub.date} 单日`
    : Number.isFinite(stamp)
      ? `${size > 1 ? '最近更新' : '更新'} ${clock.format(stamp).slice(5)}`
      : data.date ? `${data.date} · 更新时间缺失` : '暂无更新记录'

  return <a className={`fan-figures${scrub ? ' is-scrubbing' : ''}`} href={href}>
    <div className="focus-numbers">
      {primary ? <div className="pac-num">{fmt(shownTotal)}<span className="pac-lab">粉丝</span>{!scrub && coverage('count')}</div>
        : <span>粉丝 {fmt(shownTotal)}</span>}
      <span className="focus-gain" data-change={shownNet == null ? undefined : Math.sign(shownNet)}>
        净增 {net(shownNet, shownApprox)}{!scrub && coverage('netCount')}
      </span>
    </div>
    <div className="fan-flows">
      {dayChip && <span className={`fan-day-chip${scrub ? ' is-scrub' : ''}`}>{dayChip}</span>}
      <span className="fan-flow" data-tone={shownGained > 0 ? 'gain' : shownGained == null ? 'miss' : undefined}>
        新增 <b>{fmt(shownGained)}</b>{!scrub && !daily && coverage('gainedCount')}
      </span>
      <span className="fan-flow" data-tone={shownLost > 0 ? 'loss' : shownLost == null ? 'miss' : undefined}>
        取关 <b>{fmt(shownLost)}</b>{!scrub && !daily && coverage('lostCount')}
      </span>
    </div>
    <FanTrend trend={data.trend} tone={tone} activeDate={scrub?.date} onScrub={primary ? setScrub : undefined} primary={primary} />
    <span className="fan-meta"><span>{metaText}</span><ChevronRight /></span>
  </a>
}

function FanSubAccount({ row, platform, period }) {
  const daily = period === 'today' && row.gained == null && row.lost == null
    ? row.trend?.findLast(p => p.gained != null && p.lost != null) : null
  const gained = daily?.gained ?? row.gained
  const lost = daily?.lost ?? row.lost
  const href = `${fansHref}&platform=${encodeURIComponent(platform)}&account=${encodeURIComponent(row.account)}&period=${period}`
  return <a className="fan-sub-row" href={href}>
    <div className="fan-sub-top">
      <b>{row.account}</b>
      <span className="fan-sub-total">{fmt(row.total)}</span>
      <span className="focus-gain" data-change={row.net == null ? undefined : Math.sign(row.net)}>净增 {net(row.net, row.approximate)}</span>
    </div>
    <div className="fan-sub-bottom">
      {daily && <span className="fan-day-chip">{daily.date.slice(5)}</span>}
      <span className="fan-flow" data-tone={gained > 0 ? 'gain' : gained == null ? 'miss' : undefined}>新增 <b>{fmt(gained)}</b></span>
      <span className="fan-flow" data-tone={lost > 0 ? 'loss' : lost == null ? 'miss' : undefined}>取关 <b>{fmt(lost)}</b></span>
      <ChevronRight />
    </div>
  </a>
}

function PlatformAccounts({ catalog, today, slots, aliases, login }) {
  const { live, platform, platformShortNames, parseTime } = useDesk()
  const [period, setPeriod] = React.useState('today')
  React.useEffect(() => {
    try {
      const saved = localStorage.getItem(periodKey)
      if (fanPeriods.some(([id]) => id === saved)) setPeriod(saved)
    } catch { /* session only */ }
  }, [])
  function choosePeriod(id) {
    setPeriod(id)
    try { localStorage.setItem(periodKey, id) } catch { /* session only */ }
  }
  const report = React.useMemo(() => fanReport(catalog, today, period), [catalog, today, period])
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  const accountsByPlatform = Map.groupBy(report.rows, row => basePlatform(row.platform))
  // Keep publication controls for platforms with only a work account and no fan report.
  const workAccounts = new Map()
  for (const { id, channel } of slots) {
    const base = basePlatform(id)
    if (base === 'zsz' || accountsByPlatform.has(base)) continue
    const account = canonicalAccount(base, channel.account || channel.configuredAccount, aliases)
    if (!account) continue
    if (!workAccounts.has(base)) workAccounts.set(base, new Set())
    workAccounts.get(base).add(account)
  }
  const platforms = catalog.platforms.filter(p => isBasePlatform(p) && (accountsByPlatform.has(p.id) || workAccounts.has(p.id)))
  const summary = report.summary ?? fanSummary(report.rows)
  function card(item) {
    const rows = slots.filter(row => basePlatform(row.id) === item.id)
    const published = rows.filter(({ channel }) => live.has(channel.status)).length
    const ready = rows.filter(row => !row.schedule && isPendingRelease(row)).length
    const queued = rows.filter(row => !row.schedule && isQueued(row)).length
    const planned = rows.filter(row => row.schedule || ['planned','booked'].includes(row.status)).length
    const accounts = [...(accountsByPlatform.get(item.id) ?? [])]
      .sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || a.account.localeCompare(b.account, 'zh-CN'))
    const names = accounts.length ? accounts.map(row => row.account) : [...workAccounts.get(item.id)]
    const fans = accounts.length ? platformFans(accounts, parseTime) : null
    const released = '已发'
    const counts = [[released, published, ''], ['待发', ready, 'warn'], ['排期', planned, 'info'], ['待审', queued, '']]
    const primary = fans ? ['粉丝', fans.total] : counts.find(([, n]) => n > 0) ?? counts[0]
    const accountLabel = names.length === 1 ? names[0] : `${names.length} 个账号`
    return (
      <article key={item.id} className={`pac${fans ? ' has-fans' : ''}`} style={{ '--brand': `var(--p-${item.id}, var(--t3))` }} data-platform={item.id} aria-label={`${name(item.id)} ${names.length} 个账号`}>
        <div className="pac-top">
          <Logo id={item.id} small />
          <button type="button" className="pac-name" data-goto="review" data-goto-platform={item.id} aria-label={`${name(item.id)} · ${accountLabel} · 复盘`}>{name(item.id)}</button>
          <AccountMenu id={item.id} name={name(item.id)} />
        </div>
        <span className="pac-account">{accountLabel}</span>
        {!fans && <div className="pac-num">{fmt(primary[1])}<span className="pac-lab">{primary[0]}</span></div>}
        {fans && <FanFigures platform={item.id} period={period} data={fans} size={accounts.length} primary />}
        {accounts.length > 1 && <details className="fan-details">
          <summary>
            <span>账号明细</span>
            <span className="fan-count-pill">{accounts.length}</span>
            <ChevronRight className="fan-details-arrow" />
          </summary>
          <div className="fan-sub-list">
            {accounts.map(row => <FanSubAccount key={row.account} row={row} platform={item.id} period={period} />)}
          </div>
        </details>}
        <div className="pac-foot">
          {counts.map(([label, value, tone]) => label !== primary[0] && (value || label === released) ?
            <span key={label} className={label === released ? '' : `pac-pending ${tone}`}>{label} <b>{value}</b></span> : null)}
          {login.has(item.id) && <strong className="pac-login">待登录</strong>}
        </div>
      </article>
    )
  }
  return <section aria-label="各平台与账号" className="focus-accounts">
    <div className="focus-head">
      <h2>平台账号</h2>
      <SegmentedControl label="粉丝动态周期" options={fanPeriods} value={period} onChange={choosePeriod} />
      <Action className={secondary} data-add-account=""><OverviewIcon name="plus" />新增账号</Action>
      <a className={secondary} href="#analytics"><OverviewIcon name="chart" />运营概况</a>
    </div>
    <a href={fansHref} className="fan-summary" aria-live="polite">
      <div className="fan-rail-metrics">
        {fanMetrics.map(([key, label, count], i) => {
          const val = summary[key]
          const tone = key === 'gained' && val > 0 ? 'gain' : key === 'lost' && val > 0 ? 'loss' : val == null ? 'miss' : undefined
          return <span key={key} className="focus-stat" data-change={key === 'net' && val != null ? Math.sign(val) : undefined}
            data-tone={tone} aria-label={`${label} ${(key === 'net' ? net : fmt)(val, key === 'net' && summary.approximate)}，覆盖 ${summary[count]}/${report.rows.length} 个账号`}>
            <span className="focus-stat-label">{label}</span>
            <b>{(key === 'net' ? net : fmt)(val, key === 'net' && summary.approximate)}</b>
            <small className="focus-stat-cov"><span className="sr-only">覆盖 </span>{summary[count]}/{report.rows.length}{i === 0 ? ' 账号' : ''}</small>
          </span>
        })}
      </div>
      <strong className={secondary + ' fan-rail-cta'}><OverviewIcon name="fans" />粉丝动态</strong>
    </a>
    {!!platforms.length && <div className="pac-grid">{platforms.map(card)}</div>}
  </section>
}

function useAudience(catalog) {
  const [today, setToday] = React.useState(() => todayBeijing().iso)
  React.useEffect(() => {
    const tick = () => setToday(todayBeijing().iso)
    const midnight = Date.parse(`${today}T00:00:00+08:00`) + 86400000
    const timer = setTimeout(tick, Math.max(0, midnight - Date.now()))
    return () => clearTimeout(timer)
  }, [today])
  const aliases = React.useMemo(() => aliasMap(catalog.accountAliases), [catalog.accountAliases])
  return { today, aliases }
}

function TaskLink({ href, title, status, ids = [] }) {
  const { platform } = useDesk()
  const platforms = [...new Set(ids.filter(Boolean).map(basePlatform))]
  return <a className="focus-task" href={href}>
    <b>{title}</b>
    <span className="task-platforms">{platforms.map(id => <span key={id} role="img" aria-label={platform(id)?.name ?? id}><Logo id={id} small /></span>)}</span>
    <span>{status}</span><span aria-hidden="true">›</span>
  </a>
}

function Agenda({ slots, today, publications, traffic }) {
  const { platform, platformShortNames, parseTime } = useDesk()
  const start = parseTime(today)
  const planned = slots.flatMap(({ id, work, schedule, channel }) => {
    const at = schedule?.at ?? (channel.status === 'planned' ? channel.scheduledAt : null)
    const stamp = parseTime(at)
    if (!(stamp >= start && stamp < start + 2 * 86400000)) return []
    return [{ work, id, stamp, label: schedule?.label ?? '仅计划', kind: materialKind(work, id) }]
  }).sort((a,b) => a.stamp - b.stamp)
  const logins = [], conflicts = []
  for (const { id, last } of publications.state?.platforms ?? []) {
    if (last?.loginRequired || last?.loginAccounts?.length) logins.push(id)
    else if (last?.issues?.length || last?.suggestions?.length || last?.materialChanges?.length) conflicts.push(id)
  }
  const state = traffic.state
  const status = state?.batch?.status ?? state?.status
  const entries = [...(state?.batch?.entries ?? []), ...(state?.waitingBatch?.entries ?? [])]
  const waiting = entries.filter(e => e.status === 'awaiting_login').map(e => e.platform)
  const failed = entries.filter(e => e.status === 'failed' || e.report?.followerError).map(e => e.platform)
  const capture = '#analytics?collection=1'
  const tasks = []
  if (publications.error) tasks.push(['#distribution', '发布核对', '状态读取失败'])
  else {
    if (logins.length) tasks.push(['#distribution', '发布核对', '待登录', logins])
    if (conflicts.length) tasks.push(['#distribution', '发布核对', '待核实', conflicts])
  }
  if (traffic.error) tasks.push([capture, '数据采集', '状态读取失败'])
  else {
    if (waiting.length || status === 'awaiting_login') tasks.push([capture, '数据采集', '处理登录', waiting])
    if (failed.length || status === 'failed') tasks.push([capture, '数据采集', '查看异常', failed])
  }
  return <div className="focus-agenda">
    <section className="panel" aria-label="待处理">
      <div className="focus-head"><h2>待处理</h2><a className={secondary} href="#drafts"><OverviewIcon name="draft" />AI 草稿</a><a className={secondary} href="#distribution"><OverviewIcon name="plan" />发布计划</a></div>
      {tasks.map(([href, title, status, ids]) => <TaskLink key={title + status} href={href} title={title} status={status} ids={ids} />)}
      {!tasks.length && (state && publications.state ? <p>暂无待处理事项</p> : <InlineSkeleton label="正在读取待处理事项…" rows={1} compact />)}
    </section>
    <section className="panel focus-schedule" aria-label="今明排期">
    <div className="focus-head"><h2>今明排期{planned.length > 0 && <small>{planned.length}</small>}</h2><a className={secondary} href="#calendar"><OverviewIcon name="calendar" />日历</a></div>
    {!planned.length ? <p>暂无排期</p> : <div className="focus-days">{[0, 1].map(day => {
      const rows = planned.filter(row => Math.floor((row.stamp - start) / 86400000) === day)
      if (!rows.length) return null
      return <div className="focus-day" key={day}>
        <h3>{day ? '明天' : '今天'} · {clock.format(start + day * 86400000).slice(5,10)}</h3>
        {rows.map(({ work, id, stamp, label, kind }) => <Action key={`${work.id}/${id}`} className="focus-event" data-work={work.id}>
          <time>{clock.format(stamp).slice(11)}</time><Logo id={id} small />
          <span className="event-platform">{platformShortNames[basePlatform(id)] ?? platform(id)?.name}
            {kind !== 'video' && ` · ${kindName[kind]}`}</span>
          <span className="event-title">{work.title}</span><small>{label}</small>
        </Action>)}
      </div>
    })}</div>}
    </section>
  </div>
}

function RecentPublications({ slots, aliases }) {
  const { live, platform, parseTime, snapshotFor } = useDesk()
  const rows = slots.filter(({ channel }) => live.has(channel.status) && Number.isFinite(parseTime(channel.publishedAt)))
    .sort((a, b) => parseTime(b.channel.publishedAt) - parseTime(a.channel.publishedAt)).slice(0, 3)
  if (!rows.length) return null
  const date = text => clock.format(parseTime(text)).slice(0, text.length === 10 ? 10 : 16)
  return <section className="panel focus-recent" aria-label="最近发布">
    <div className="focus-head"><h2>最近发布</h2><a className={secondary} href="#analytics?collection=1"><OverviewIcon name="collect" />数据采集</a></div>
    {rows.map(({ work, id, channel }) => {
      const snap = snapshotFor(work.id, id)
      const base = basePlatform(id)
      const account = canonicalAccount(base, channel.account || channel.configuredAccount, aliases)
      const matches = snap && parseTime(snap.capturedAt) >= parseTime(channel.publishedAt) &&
        (!channel.platformWorkId || !snap.platformWorkId || channel.platformWorkId === snap.platformWorkId) &&
        (!channel.contentType || !snap.contentType || channel.contentType === snap.contentType) &&
        (!account || !snap.account || account === canonicalAccount(base, snap.account, aliases))
      const key = matches && platformMetrics[base]?.find(k => Number.isSafeInteger(snap.metrics?.[k]) && snap.metrics[k] >= 0 &&
        metricUnits[k] !== '%' && (!snap.units?.[k] || snap.units[k] === metricUnits[k]))
      const windowLabel = snap?.window === 'lifetime' ? '累计' : snap?.window || '窗口未标注'
      return <Action key={`${work.id}/${id}`} className="focus-release" data-work={work.id} data-tab="data">
        <Logo id={id} small />
        <span className="release-title"><b>{work.title}</b><small>{platform(id)?.name ?? id} · {channel.status === 'listed' ? '上架' : '发布'} {date(channel.publishedAt)}</small></span>
        {key && <span className="release-metric">{key} <b>{fmt(snap.metrics[key], snap.approximateMetrics?.includes(key))}</b> {metricUnits[key]}
          <small>{windowLabel} · 采集 {date(snap.capturedAt)}</small></span>}
      </Action>
    })}
  </section>
}

export default function Overview({ catalog, heroWorkId, onHeroChange, request, refresh, publicationSync }) {
  const audience = useAudience(catalog)
  const { distributionEntries, liveCount, byRecent } = useDesk()
  const [wide, setWide] = React.useState(false)
  React.useEffect(() => {
    const screen = window.matchMedia('(min-width:1800px)')
    const update = () => setWide(screen.matches)
    update()
    screen.addEventListener('change', update)
    return () => screen.removeEventListener('change', update)
  }, [])
  const featuredId = heroWorkId || featuredCandidates(catalog.works, liveCount, byRecent)[0]?.id
  const ready = !wide ? [] : catalog.works.filter(work => work.id !== featuredId && work.deliveryStage !== 'review' &&
    distributionEntries(work).some(entry => !entry.schedule && isPendingRelease(entry))).sort((a,b) =>
      (b.videoUpdatedAt || 0) - (a.videoUpdatedAt || 0) || byRecent(a,b)).slice(0,8)
  const slots = catalog.works.flatMap(distributionEntries)
  const traffic = useTrafficSync(request, refresh)
  const login = new Set((publicationSync.state?.platforms ?? []).filter(p => p.last?.loginRequired || p.last?.loginAccounts?.length).map(p => p.id))
  for (const entry of [...(traffic.state?.batch?.entries ?? []), ...(traffic.state?.waitingBatch?.entries ?? [])]) if (entry.status === 'awaiting_login') login.add(basePlatform(entry.platform))
  return <>
    <div className="focus-main">
      <HeroCard catalog={catalog} heroWorkId={heroWorkId} onHeroChange={onHeroChange} />
      <Agenda slots={slots} today={audience.today} publications={publicationSync} traffic={traffic} />
      <RecentPublications slots={slots} aliases={audience.aliases} />
    </div>
    <PlatformAccounts catalog={catalog} {...audience} slots={slots} login={login} />
    {ready.length > 0 && <section className="focus-ready" aria-label="待发布作品">
      <div className="focus-head"><h2>待发布作品</h2><Action className={secondary} data-goto="distribution" data-goto-stage="ready"><OverviewIcon name="grid" />查看全部</Action></div>
      <div className="archive-grid">{ready.map(work => <ArchiveCard key={work.id} work={work} />)}</div>
    </section>}
  </>
}
