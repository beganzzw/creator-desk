import React from 'react'
import { editionForPlatform } from '../work-editions.mjs'
import { BarSvg, Logo, StickerListingLink, todayBeijing, useDesk } from './shared'
import { aliasMap } from '../accounts.mjs'
import { accountOverview, followerReport } from './audience-metrics.mjs'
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
    return <button type="button" className="btn btn-primary btn-sm" data-launch={work.id} data-channel={id}>发布到 {platform(id).name}</button>
  }
  return (
    <button type="button" className={`btn ${ready.length ? 'btn-primary' : 'btn-soft'} btn-sm`} data-choose-publish={work.id}>
      {ready.length ? '选择平台发布' : '分发到更多平台'}
    </button>
  )
}

function HeroCard({ catalog, heroWorkId }) {
  const { liveCount, byRecent, channelEntries, live, portraitCover, episodeLabel, videoTime, releasedAt, when, platform, snapshotFor, publishBlocked } = useDesk()
  const picks = featuredCandidates(catalog.works, liveCount, byRecent)
  const work = picks.find(item => item.id === heroWorkId) ?? picks[0]
  if (!work) return <section className="panel"><p className="empty-state">暂无作品</p></section>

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
  const assetCount = [work.video, work.cover, ...(work.covers ?? []), work.copy].filter(Boolean).length
  const totalViews = entries.reduce((sum, { id }) => {
    const metrics = snapshotFor(work.id, id)?.metrics
    const value = metrics?.['观看数'] ?? metrics?.['播放次数'] ?? metrics?.['累计发送']
    return sum + (typeof value === 'number' ? value : 0)
  }, 0)
  const ratio = entries.length ? published / entries.length : 0

  return (
    <section className="panel hero" aria-label="焦点作品">
      {cover && <div className="amb" aria-hidden="true"><img className="amb-img" src={cover.href} alt="" /><div className="amb-mask" /></div>}
      <div className="stage">
        <div className="cv">
          {cover ? <img src={cover.href} alt="" decoding="async" /> : <div className="cv-fallback"><span>{work.series}</span><b>{work.title}</b></div>}
          <div className="glare" aria-hidden="true" />
          <span className={`tagz b${awaitingRelease ? ' warn' : ''}`}><i />{badge}</span>
        </div>
      </div>
      <div className="inf">
        <div className="ctabs" role="group" aria-label="切换焦点作品">
          {picks.map(item => {
            const hasReady = Object.values(item.channels).some(channel => channel.status === 'prepared')
            const dotClass = liveCount(item) ? 'ok' : hasReady ? 'warn' : 'wait'
            const label = item.episode ? `${item.series.replace(/\s+/g, '')} ${item.episode}` : item.title.length > 8 ? `${item.title.slice(0, 8)}…` : item.title
            return <button key={item.id} type="button" className={`ct${item.id === work.id ? ' on' : ''}`} data-hero={item.id} aria-label={item.title} aria-pressed={item.id === work.id}><i className={dotClass} />{label}</button>
          })}
        </div>
        <h1>{work.title}</h1>
        <p className="subt">{subtitle}</p>
        <div className="plats">
          {entries.length === 0 && <span className="gpill">尚未关联渠道</span>}
          {entries.map(({ id, channel }) => {
            const name = platform(id).name
            const metrics = snapshotFor(work.id, id)?.metrics
            const firstNumber = Object.entries(metrics ?? {}).find(([, value]) => typeof value === 'number')
            const detail = firstNumber ? `${number.format(firstNumber[1])} ${firstNumber[0].replace(/数|次数/, '')}` : catalog.states[channel.status] ?? channel.status
            const isReady = !reviewing && !publishBlocked.has(channel.status)
            const attrs = isReady ? { 'data-launch': work.id, 'data-channel': id } : { 'data-work': work.id, 'data-edition': editionForPlatform(id) }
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
            <div><div className="lab">{totalViews > 0 ? '已归档播放/发送' : '待发渠道'}</div><div className="val-sm">{totalViews > 0 ? number.format(totalViews) : ready.length}</div></div>
            <div><div className="lab">归档素材</div><div className="val-sm">{assetCount}</div></div>
          </div>
          <div className="hero-actions">
            <div className="prog-wrap"><div className="prog-label">分发进度 {Math.round(ratio * 100)}%</div><BarSvg ratio={ratio} fill="#0071e3" className="prog-svg" /></div>
            <div className="hero-btns">
              <HeroPublishButton work={work} ready={ready} />
              <button type="button" className="btn btn-soft btn-sm" data-handoff-work={work.id} aria-haspopup="dialog">交接给 Bot</button>
              {!reviewing && <button type="button" className="btn btn-pill btn-sm" data-work={work.id}>查看档案</button>}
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

function PlatformAccounts({ catalog, overview, report, slots }) {
  const { live, platform, platformShortNames } = useDesk()
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  const accountsByPlatform = new Map()
  for (const row of overview.rows) {
    const list = accountsByPlatform.get(row.platform) ?? []
    list.push(row)
    accountsByPlatform.set(row.platform, list)
  }
  const seriesFor = id => report.trend.map(day => day.platforms.find(group => group.platform === id)?.value ?? null)
  const viewTotal = platformId => overview.rows.filter(row => row.platform === platformId)
    .reduce((sum, row) => sum + (row.primaryTotal ?? 0), 0)
  const viewMetric = platformId => overview.rows.find(row => row.platform === platformId)?.primaryMetric ?? ''
  return (
    <section aria-label="各平台与账号" className="pac-grid">
      {catalog.platforms.map(item => {
        const rows = slots.filter(row => row.id === item.id)
        const published = rows.filter(({ channel }) => live.has(channel.status)).length
        const ready = rows.filter(isPendingRelease).length
        const queued = rows.filter(isQueued).length
        const approved = item.id === 'stickers' ? rows.filter(({ channel }) => channel.status === 'approved').length : 0
        const planned = rows.filter(({ channel }) => channel.status === 'planned').length
        const tone = planned ? ' info' : ready || queued || approved ? ' warn' : ''
        const badge = approved ? `待上架 ${approved}` : planned ? `排期 ${planned}` : ready ? `待发 ${ready}` : queued ? `待审 ${queued}` : published ? '已发' : '未发'
        const accounts = accountsByPlatform.get(item.id) ?? []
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
              <span>今日 <b className={deltaTone(day)}>{net(day, followersApprox)}</b></span>
              <span>7 天 <b className={deltaTone(week)}>{net(week, followersApprox)}</b></span>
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
  const active = catalog.platforms.filter(p => slots.some(({ id, channel }) => id === p.id && live.has(channel.status))).length
  return (
    <footer className="strip">
      <div className="strip-metrics">
        {catalog.workspace && <span>本地工作区 <strong>{catalog.workspace}</strong></span>}
        <span>归档作品 <strong>{catalog.works.length}</strong></span>
        <span>已发渠道 <strong>{active} / {catalog.platforms.length}</strong></span>
        <span>数据快照 <strong>{catalog.snapshots.length}</strong></span>
      </div>
      <div className="strip-right">
        {latest && <span>最近发布：{shortDate(latest.channel.publishedAt)} · {platform(latest.id).name}「{latest.work.title.slice(0, 14)}{latest.work.title.length > 14 ? '…' : ''}」</span>}
        <a className="strip-link" href="#calendar">分发日历 ›</a>
        <a className="strip-link" href="#review">数据复盘 ›</a>
      </div>
    </footer>
  )
}

export default function Overview({ catalog, heroWorkId }) {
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
        <HeroCard catalog={catalog} heroWorkId={heroWorkId} />
        <AudienceCards catalog={catalog} report={report} overview={overview} />
      </div>
      <PlatformAccounts catalog={catalog} overview={overview} report={report} slots={slots} />
      <BottomStrip catalog={catalog} slots={slots} />
    </>
  )
}
