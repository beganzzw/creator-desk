import React from 'react'
import { Action, SelectControl } from './FormControls'
import { basePlatform } from '../content-key.mjs'
import { editionForPlatform, isBasePlatform, BarSvg, Logo, StickerListingLink, todayBeijing, useDesk } from './shared'
import { publishAction } from './PlatformMaterial'
import { aliasMap, canonicalAccount } from '../accounts.mjs'
import { accountOverview, followerReport } from './audience-metrics.mjs'
import TrafficSync, { useTrafficSync } from './TrafficSync'
import OverviewMetrics, { videoPlays } from './OverviewMetrics'
import AudienceCards from './AudienceCards'

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const fmt = (n, approx = false) => n == null ? '—' : `${approx ? '约 ' : ''}${number.format(n)}`
const net = (n, approx) => n == null ? '—' : `${approx ? '约 ' : ''}${n > 0 ? '+' : ''}${number.format(n)}`
const isQueued = ({ channel }) => ['queued', 'review'].includes(channel.status)
const isPendingRelease = ({ channel }) => ['prepared', 'pending'].includes(channel.status)

function formatClock(value, parseTime) {
  if (!value) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.slice(5)
  const stamp = parseTime(value)
  return Number.isFinite(stamp) ? clock.format(stamp).slice(5) : value
}

function itemUnit(platform) {
  if (platform === 'wechat') return '篇'
  if (platform === 'stickers') return '套'
  return '条'
}

function featuredCandidates(works, liveCount, byRecent) {
  const prepared = works.filter(work => Object.values(work.channels).some(channel => channel.status === 'prepared'))
    .sort((a, b) => Object.keys(b.channels).length - Object.keys(a.channels).length)[0]
  const recent = works.filter(work => liveCount(work) > 0).sort(byRecent)
  const newestDelivery = works.filter(work => work.videoUpdatedAt && !liveCount(work))
    .sort((a, b) => b.videoUpdatedAt - a.videoUpdatedAt)[0]
  const picks = []
  for (const work of [newestDelivery, prepared, ...recent]) {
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
  if (!ready.length && work.channels.stickers?.status === 'approved') return <StickerListingLink work={work} className="btn btn-primary btn-sm" />
  if (ready.length === 1) {
    const { id } = ready[0]
    return <button type="button" className="btn btn-primary btn-sm" {...publishAction(work, id)}>发布到 {platform(id).name}</button>
  }
  return (
    <button type="button" className={`btn ${ready.length ? 'btn-primary' : 'btn-soft'} btn-sm`} {...publishAction(work)}>
      {ready.length ? '选择平台发布' : '分发到更多平台'}
    </button>
  )
}

const seriesName = item => item.series?.trim() || '未分类'
const heroLabel = item => `${seriesName(item)} - ${item.title}`
function episodeNumber(item) {
  const label = String(item.episode || item.title.match(/^第\s*(\d+)\s*期/)?.[1] || '')
  const value = label.match(/^(?:第\s*)?(\d+)/)?.[1]
  if (value) return Number(value)
  const chinese = '一二三四五六七八九十'.indexOf(label.replace(/期$/, ''))
  return label && chinese >= 0 ? chinese + 1 : 0
}

function HeroCard({ catalog, heroWorkId, onHeroChange }) {
  const { liveCount, byRecent, channelEntries, live, portraitCover, episodeLabel, videoTime, releasedAt, when, platform, snapshotFor, publishBlocked } = useDesk()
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
  if (!work) return <section className="panel"><p className="empty-state">暂无作品</p></section>
  const series = seriesName(work)
  const list = groups.get(series)
  const index = list.indexOf(work)
  const choices = [...featured].map(([key, fallback]) => key === series ? work :
    groups.get(key).find(item => item.id === remembered.current.get(key)) ?? fallback)
  const picks = choices.slice(0, 3)
  if (!picks.includes(work)) picks[2] = work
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
  const published = liveCount(work)
  const ready = entries.filter(({ channel }) => ['prepared', 'planned'].includes(channel.status))
  const queued = entries.filter(isQueued).length
  const awaitingRelease = ready.length > 0 && !published
  let badge = queued ? `${queued} 项待审核` : '准备中'
  if (reviewing) badge = '待审看'
  else if (awaitingRelease) badge = `${ready.length} 平台待发`
  else if (work.channels.stickers?.status === 'approved') badge = '待上架'
  else if (published) badge = `${published}/${entries.length} 平台已发`

  const cover = portraitCover(work)
  const lastDate = releasedAt(work)
  const subtitle = [work.series, episodeLabel(work.episode), videoTime(work), lastDate ? `最近更新 ${when(lastDate)}` : `${entries.length} 个关联渠道`].filter(Boolean).join(' · ')
  const assetCount = new Set([work.video, work.cover, ...(work.covers ?? []), work.copy,
    ...entries.flatMap(({ channel }) => [channel.video, channel.cover, channel.copyFile, ...(channel.images ?? [])]),
  ].map(asset => asset?.href).filter(Boolean)).size
  const playRows = entries.filter(({ channel }) => live.has(channel.status) && (!channel.contentType || channel.contentType === 'video'))
    .map(({ id }) => videoPlays(id, snapshotFor(work.id, id))).filter(Boolean)
  const sends = snapshotFor(work.id, 'stickers')
  const sent = sends?.metrics?.['累计发送']
  const hasSends = Number.isSafeInteger(sent) && sent >= 0 && (!sends.units?.['累计发送'] || sends.units['累计发送'] === '次')
  const [metricLabel, metricValue] = playRows.length
    ? ['已归档播放', fmt(playRows.reduce((sum, row) => sum + row.value, 0), playRows.some(row => row.approximate))]
    : hasSends ? ['累计发送', fmt(sent, sends.approximateMetrics?.includes('累计发送'))] : ['待发渠道', ready.length]
  const ratio = entries.length ? published / entries.length : 0

  return (
    <section className="panel hero" aria-label="焦点作品" onKeyDown={keyStep}>
      <div className="ctabs" role="group" aria-label="切换作品系列">
        {picks.map(item => {
          const hasReady = Object.values(item.channels).some(channel => channel.status === 'prepared')
          const dotClass = liveCount(item) ? 'ok' : hasReady ? 'warn' : 'wait'
          return <Action key={seriesName(item)} className={`ct${item === work ? ' on' : ''}`} data-hero={item.id}
            onClick={() => select(item.id)} aria-label={heroLabel(item)} aria-pressed={item === work}>
            <i className={dotClass} /><span>{heroLabel(item)}</span>
          </Action>
        })}
        {choices.length > 3 && <SelectControl className="hero-series-picker" menuClassName="hero-series-menu" label="全部系列"
          choices={choices.map(item => [item.id, heroLabel(item)])} value={work.id} onValueChange={select} />}
      </div>
      <div className="hero-body">
      {cover && <div className="amb" aria-hidden="true"><img className="amb-img" src={cover.href} alt="" /><div className="amb-mask" /></div>}
      <div className="stage" onTouchStart={event => {
        const point = event.touches[0]
        touch.current = event.touches.length === 1 ? { x: point.clientX, y: point.clientY, id: work.id } : null
      }} onTouchEnd={swipe} onTouchCancel={() => { touch.current = null }}>
        <div className="hero-art">
        <div className="cv" key={work.id}>
          {cover ? <img src={cover.href} alt="" decoding="async" /> : <div className="cv-fallback"><span>{work.series}</span><b>{work.title}</b></div>}
          <div className="glare" aria-hidden="true" />
          <span className={`tagz b${awaitingRelease ? ' warn' : ''}`}><i />{badge}</span>
        </div>
        </div>
        {list.length > 1 && <div className="hero-pager" role="group" aria-label={`${series}系列作品`}>
          <Action aria-label="同系列上一件作品" onClick={() => step(-1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg></Action>
          <span>{index + 1} / {list.length}</span>
          <Action aria-label="同系列下一件作品" onClick={() => step(1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg></Action>
        </div>}
      </div>
      <div className="inf">
        <h1 aria-live="polite" aria-atomic="true">{work.title}</h1>
        <p className="subt">{subtitle}</p>
        <div className="plats">
          {entries.length === 0 && <span className="gpill">尚未关联渠道</span>}
          {entries.map(({ id, channel }) => {
            const name = platform(id).name
            const metrics = snapshotFor(work.id, id)?.metrics
            const firstNumber = Object.entries(metrics ?? {}).find(([, value]) => typeof value === 'number')
            const detail = firstNumber ? `${number.format(firstNumber[1])} ${firstNumber[0].replace(/数|次数/, '')}` : catalog.states[channel.status] ?? channel.status
            const isReady = !reviewing && !publishBlocked.has(channel.status)
            const attrs = isReady ? publishAction(work, id) : { 'data-work': work.id, 'data-edition': editionForPlatform(id) }
            return (
              <button key={id} type="button" className={`pl${live.has(channel.status) ? ' is-live' : isReady ? ' is-ready' : ''}`} {...attrs}>
                <Logo id={id} small /><b>{name}</b><small>{detail}</small>
              </button>
            )
          })}
        </div>
        <div className="hero-foot">
          <div className="nums">
            <div><div className="lab">已发布 / 上架</div><div className="val-sm">{published} / {entries.length}</div></div>
            <div><div className="lab">{metricLabel}</div><div className="val-sm">{metricValue}</div></div>
            <div><div className="lab">归档素材</div><div className="val-sm">{assetCount}</div></div>
          </div>
          <div className="hero-actions">
            <div className="prog-wrap"><div className="prog-label">分发进度 {Math.round(ratio * 100)}%</div><BarSvg ratio={ratio} fill="#0071e3" className="prog-svg" /></div>
            <div className="hero-btns">
              <HeroPublishButton work={work} ready={ready} />
              {!reviewing && <Action className="btn btn-soft btn-sm" data-enqueue-work={work.id} aria-haspopup="dialog">交给发布 Bot</Action>}
              {!reviewing && <button type="button" className="btn btn-pill btn-sm" data-work={work.id}>查看档案</button>}
            </div>
          </div>
        </div>
      </div>
      </div>
    </section>
  )
}

function Sparkline({ values, id }) {
  const points = values.map((value, index) => [index, value]).filter(([, value]) => typeof value === 'number')
  if (points.length < 2) return <div className="pac-spark is-empty" aria-hidden="true" />
  const max = Math.max(...points.map(point => point[1]))
  const min = Math.min(...points.map(point => point[1]))
  const span = Math.max(1, max - min)
  const step = 100 / Math.max(1, values.length - 1)
  const coords = points.map(([index, value]) => [index * step, 26 - ((value - min) / span) * 22])
  const line = coords.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const area = `${line} L${coords.at(-1)[0].toFixed(1)},28 L${coords[0][0].toFixed(1)},28 Z`
  const gradient = `spark-${id}`
  return <svg className="pac-spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={`var(--p-${id}, #737795)`} stopOpacity="0.24" />
      <stop offset="100%" stopColor={`var(--p-${id}, #737795)`} stopOpacity="0" />
    </linearGradient></defs>
    <path d={area} fill={`url(#${gradient})`} />
    <path d={line} fill="none" stroke={`var(--p-${id}, #737795)`} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  </svg>
}

function PlatformAccounts({ catalog, overview, report, slots, aliases }) {
  const { live, platform, platformShortNames } = useDesk()
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  const accountsByPlatform = new Map()
  for (const row of overview.rows) {
    const base = basePlatform(row.platform)
    const accounts = accountsByPlatform.get(base) ?? new Map()
    const account = canonicalAccount(base, row.account, aliases)
    // Follower data belongs to the base account, even with multiple content types.
    if (!accounts.has(account) || row.platform === base) accounts.set(account, { ...row, account })
    accountsByPlatform.set(base, accounts)
  }
  const seriesFor = id => report.trend.map(day => day.platforms.find(group => group.platform === id)?.value ?? null)
  const viewTotal = platformId => overview.rows.filter(row => row.platform === platformId)
    .reduce((sum, row) => sum + (row.primaryTotal ?? 0), 0)
  const viewMetric = platformId => overview.rows.find(row => row.platform === platformId)?.primaryMetric ?? ''
  return (
    <section aria-label="各平台与账号" className="pac-grid">
      {catalog.platforms.filter(isBasePlatform).map(item => {
        const rows = slots.filter(row => basePlatform(row.id) === item.id)
        const published = rows.filter(({ channel }) => live.has(channel.status)).length
        const ready = rows.filter(isPendingRelease).length
        const queued = rows.filter(isQueued).length
        const approved = item.id === 'stickers' ? rows.filter(({ channel }) => channel.status === 'approved').length : 0
        const planned = rows.filter(({ channel }) => channel.status === 'planned').length
        const tone = planned ? ' info' : ready || queued || approved ? ' warn' : ''
        const badge = approved ? `待上架 ${approved}` : planned ? `排期 ${planned}` : ready ? `待发 ${ready}` : queued ? `待审 ${queued}` : published ? '已发' : '未发'
        const accounts = [...(accountsByPlatform.get(item.id)?.values() ?? [])]
        const followers = accounts.length && accounts.every(row => row.followers !== null)
          ? accounts.reduce((sum, row) => sum + row.followers, 0)
          : null
        const followersApprox = accounts.some(row => row.followersApprox)
        const day = accounts.length && accounts.every(row => row.dayDelta) ? accounts.reduce((sum, row) => sum + row.dayDelta.value, 0) : null
        const week = accounts.length && accounts.every(row => row.weekDelta) ? accounts.reduce((sum, row) => sum + row.weekDelta.value, 0) : null
        const deltaTone = value => value == null ? '' : value > 0 ? ' up' : value < 0 ? ' down' : ''
        const views = viewTotal(item.id)
        const metric = viewMetric(item.id)
        const accountLabel = accounts.length === 0 ? '未登记' : accounts.length === 1 ? accounts[0].account : `${accounts.length} 个账号`
        return (
          <article key={item.id} className="pac" data-platform={item.id} aria-label={`${name(item.id)} ${accounts.length} 个账号`}>
            <div className="pac-top">
              <Logo id={item.id} small />
              <span className="pac-name">{name(item.id)}</span>
              <span className="pac-account">{accountLabel}</span>
              <button type="button" className="pac-manage" data-manage-accounts={item.id} aria-label={`管理${name(item.id)}账号`}>账号</button>
            </div>
            <div className="pac-num">{fmt(followers, followersApprox)}<span className="pac-lab">粉丝</span></div>
            <div className="pac-gains">
              <span>今日 <b className={deltaTone(day)}>{net(day, accounts.some(row => row.dayDelta?.approximate))}</b></span>
              <span>7 天 <b className={deltaTone(week)}>{net(week, accounts.some(row => row.weekDelta?.approximate))}</b></span>
            </div>
            <Sparkline values={seriesFor(item.id)} id={item.id} />
            <div className="pac-foot">
              <span>{item.id === 'stickers' ? '已上架' : '已发'} <b>{published}</b></span>
              {views > 0 && <span>{(metric === '阅读人数' ? '阅读' : metric.replace(/数|次数|总量|量$/, '') || '播放')} <b>{number.format(views)}</b></span>}
              <span className={`pac-pending${tone}`}>{badge}</span>
            </div>
            <div className="pac-actions">
              <button type="button" className="text-button" data-goto="review" data-goto-platform={item.id}>复盘</button>
              <button type="button" className="text-button" data-goto="distribution" data-goto-platform={item.id}>作品</button>
            </div>
          </article>
        )
      })}
    </section>
  )
}

function BottomStrip({ catalog, slots }) {
  const { live, shortDate, platform } = useDesk()
  const latest = slots.filter(({ channel }) => live.has(channel.status) && channel.publishedAt).sort((a, b) => b.channel.publishedAt.localeCompare(a.channel.publishedAt))[0]
  const platforms = catalog.platforms.filter(p => isBasePlatform(p) || slots.some(row => row.id === p.id))
  const active = platforms.filter(p => slots.some(({ id, channel }) => id === p.id && live.has(channel.status))).length
  return (
    <footer className="strip">
      <div className="strip-metrics">
        {catalog.workspace && <span>本地工作区 <strong>{catalog.workspace}</strong></span>}
        <span>归档作品 <strong>{catalog.works.length}</strong></span>
        <span>已发渠道 <strong>{active} / {platforms.length}</strong></span>
        <span>数据快照 <strong>{catalog.snapshots.length}</strong></span>
      </div>
      <div className="strip-right">
        {latest && <span>最近发布：{shortDate(latest.channel.publishedAt)} · {platform(latest.id).name}「{latest.work.title.slice(0, 14)}{latest.work.title.length > 14 ? '…' : ''}」</span>}
        <a className="strip-link" href="#calendar">分发日历 ›</a>
        <a className="strip-link" href="#archive?view=analytics">数据复盘 ›</a>
      </div>
    </footer>
  )
}

export default function Overview({ catalog, heroWorkId, onHeroChange, request, refresh, filter }) {
  const sync = useTrafficSync(request, refresh)
  const collection = React.useRef(null)
  const openCollection = () => collection.current?.open()
  const showCollection = String(filter?.collection) === '1'
  React.useEffect(() => {
    if (showCollection) collection.current?.open()
  }, [filter, showCollection])
  const { channelEntries } = useDesk()
  const [today, setToday] = React.useState(() => todayBeijing().iso)
  React.useEffect(() => {
    const tick = () => setToday(todayBeijing().iso)
    const midnight = Date.parse(`${today}T00:00:00+08:00`) + 86400000
    const timer = setTimeout(tick, Math.max(0, midnight - Date.now()))
    return () => clearTimeout(timer)
  }, [today])
  const aliases = React.useMemo(() => aliasMap(catalog.accountAliases), [catalog.accountAliases])
  const report = React.useMemo(() => followerReport(catalog.followerSnapshots, today, aliases), [catalog.followerSnapshots, today, aliases])
  const overview = React.useMemo(() => accountOverview(catalog, today, report, { aliases }), [catalog, today, report, aliases])
  const slots = catalog.works.flatMap(channelEntries)
  return (
    <>
      <div className="r1">
        <HeroCard catalog={catalog} heroWorkId={heroWorkId} onHeroChange={onHeroChange} />
        <AudienceCards sync={request ? sync : null} onCollection={openCollection} catalog={catalog} report={report} overview={overview} />
      </div>
      <OverviewMetrics catalog={catalog} today={today} />
      {request && <TrafficSync sync={sync} collectionRef={collection} initiallyOpen={showCollection} />}
      <PlatformAccounts catalog={catalog} overview={overview} report={report} slots={slots} aliases={aliases} />
      <BottomStrip catalog={catalog} slots={slots} />
    </>
  )
}
