import React from 'react'
import { editionForPlatform, editionLabels } from '../work-editions.mjs'

export const CatalogContext = React.createContext(null)

const platformShortNames = {
  douyin: '抖音', xhs: '小红书', channels: '视频号', wechat: '公众号', stickers: '微信表情',
  bilibili: 'B站', kuaishou: '快手', youtube: 'YouTube', zhihu: '知乎',
}
const statusMarks = {
  approved: '✓', published: '✓', listed: '✓', planned: '◷', prepared: '•', queued: '…', review: '…', pending: '○', skipped: '–',
}
const live = new Set(['published', 'listed'])
const publishBlocked = new Set(['published', 'listed', 'approved', 'queued', 'review', 'uploaded', 'skipped'])
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const videoClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

const when = value => value?.replace('T', ' ').replace(/\s*\+08:00$/, '') || '—'
const shortDate = value => value ? value.replace('T', ' ').slice(5, 16) : ''
const episodeLabel = value => !value ? '' : (/期$/.test(value) ? value : `第 ${value} 期`)
const channelEntries = work => Object.entries(work.channels).map(([id, channel]) => ({ work, id, channel }))
const liveCount = work => Object.values(work.channels).filter(channel => live.has(channel.status)).length
const releasedAt = work => Object.values(work.channels).map(channel => channel.publishedAt ?? channel.scheduledAt ?? '').sort().at(-1) ?? ''
const byRecent = (a, b) => releasedAt(b).localeCompare(releasedAt(a)) || a.title.localeCompare(b.title, 'zh-CN')
const byActivity = (a, b) => workActivity(b) - workActivity(a) || byRecent(a, b)

function videoTime(work) {
  return work.videoUpdatedAt ? `生成时间（估算） ${videoClock.format(work.videoUpdatedAt)}` : ''
}

function workActivity(work) {
  const release = releasedAt(work)
  const platformTime = parseTime(release.length === 10 ? `${release} 00:00` : release)
  return Math.max(work.videoUpdatedAt || 0, platformTime || 0)
}

function workPriority(work) {
  const channels = Object.values(work.channels)
  if (channels.some(c => c.status === 'planned')) return 0
  if (channels.some(c => c.status === 'prepared' || c.status === 'pending')) return 1
  if (work.channels.stickers?.status === 'approved') return 1
  if (channels.some(c => c.status === 'queued' || c.status === 'review')) return 2
  return 3
}

function matchesWork(work, query, extra = '') {
  const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/(?<!\d)0+(\d+)期/g, '$1期')
  const labels = [work.series, episodeLabel(work.episode), work.title, work.topic || '', work.episode || '', extra]
  return normalize(labels.join(' ')).includes(normalize(query))
}

function portraitCover(work) {
  return work.covers?.find(item => item.title.includes('3:4')) ?? work.cover ?? work.covers?.[0] ?? null
}

function formatMetric(name, value) {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'number') {
    if (name.includes('率')) return `${number.format(value)}%`
    if (name.includes('时长')) return `${number.format(value)}秒`
    return number.format(value)
  }
  return String(value)
}

function parseTime(text) {
  if (!text) return NaN
  const normalized = text.length === 10 ? `${text}T00:00` : text.replace(' ', 'T').replace(/\s+(?=[+-]\d\d:\d\d$)/, '')
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(normalized) ? normalized : `${normalized}+08:00`)
}

// A catalog response is immutable. Share its newest observations across rows and dialogs.
const snapshotsByResponse = new WeakMap()
export function latestSnapshots(snapshots) {
  const cached = snapshotsByResponse.get(snapshots)
  if (cached) return cached.slice()
  const latest = new Map()
  for (const snap of snapshots) {
    const key = `${snap.platform}/${snap.workId}`
    const previous = latest.get(key)
    const captured = parseTime(snap.capturedAt)
    if (!previous || (Number.isFinite(captured) && (!Number.isFinite(parseTime(previous.capturedAt)) || captured >= parseTime(previous.capturedAt)))) {
      latest.set(key, snap)
    }
  }
  const values = [...latest.values()]
  snapshotsByResponse.set(snapshots, values)
  return values.slice()
}

export function todayBeijing() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const byType = Object.fromEntries(parts.map(p => [p.type, p.value]))
  return { year: Number(byType.year), month: Number(byType.month), day: Number(byType.day), iso: `${byType.year}-${byType.month}-${byType.day}` }
}

export function useDesk() {
  const catalog = React.useContext(CatalogContext)
  return React.useMemo(() => {
    const platform = id => catalog.platforms.find(item => item.id === id)
    const workById = id => catalog.works.find(work => work.id === id)
    const worksFor = series => catalog.works.filter(work => !series || work.series === series)
    const seriesNames = () => [...new Set(catalog.works.map(work => work.series))]
    const latest = latestSnapshots(catalog.snapshots)
    const snapshotFor = (workId, platformId) => latest.find(item => item.workId === workId && item.platform === platformId)

    function workHeadlineMetric(work) {
      const parts = []
      for (const snap of latest.filter(item => item.workId === work.id)) {
        const m = snap.metrics
        const name = ['观看数', '播放次数', '观看次数', '播放量', '播放总量', '累计发送', '阅读人数'].find(key => Number.isFinite(m[key]))
        if (name) {
          const prefix = snap.approximateMetrics?.includes(name) ? '约 ' : ''
          parts.push(`${platformShortNames[snap.platform]} ${name} ${prefix}${number.format(m[name])}`)
        }
      }
      return parts.length ? parts.join(' · ') : '—'
    }

    return {
      catalog, platform, workById, worksFor, seriesNames, channelEntries, liveCount, byRecent, byActivity,
      videoTime, workPriority, workActivity, portraitCover, workHeadlineMetric, snapshotFor, live, publishBlocked,
      episodeLabel, when, shortDate, formatMetric, parseTime, todayBeijing, platformShortNames, matchesWork, releasedAt,
    }
  }, [catalog])
}

const brandSvgs = {
  douyin: <svg viewBox="0 0 24 24" fill="currentColor">
    <path d="M16.7 5.1c1 .9 2.1 1.4 3.3 1.5v3c-1.3-.1-2.5-.5-3.5-1.2v6.1a5.7 5.7 0 1 1-4.8-5.6v3.1a2.6 2.6 0 1 0 1.8 2.5V3h3.2v2.1Z"/>
  </svg>,
  xhs: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5 7h14M5 12h10M5 17h14"/><circle cx="18" cy="12" r="1.4" fill="currentColor" stroke="none"/>
  </svg>,
  channels: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M9.5 12a3.5 3.5 0 1 1-1-2.5l7 5A3.5 3.5 0 1 0 14.5 9.5l-7 5"/>
  </svg>,
  wechat: <svg viewBox="0 0 24 24" fill="currentColor">
    <path d="M9.6 5C5.9 5 3 7.5 3 10.6c0 1.8 1 3.4 2.5 4.4l-.6 2.1 2.2-1.1c.8.2 1.6.4 2.5.4 3.7 0 6.6-2.5 6.6-5.6S13.3 5 9.6 5Zm-2 4.6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm4 0a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"/>
    <path d="M16.2 10.5c-.2 0-.4 0-.6.1.3.7.4 1.4.4 2.2 0 3.3-2.9 5.9-6.6 6 .9.8 2.2 1.2 3.7 1.2.8 0 1.5-.1 2.1-.3l1.9.9-.5-1.7c1.3-.9 2.2-2.2 2.2-3.7 0-2.6-2.5-4.7-5.6-4.7h3Z" opacity=".78"/>
  </svg>,
  stickers: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <circle cx="12" cy="12" r="8"/><circle cx="9.2" cy="10" r="1" fill="currentColor" stroke="none"/>
    <circle cx="14.8" cy="10" r="1" fill="currentColor" stroke="none"/><path d="M8.8 14.3c.9 1.1 2 1.7 3.2 1.7s2.3-.6 3.2-1.7"/>
  </svg>,
  bilibili: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 4.5 10.5 7M16 4.5 13.5 7"/><rect x="4" y="7" width="16" height="12" rx="3.2"/><path d="M9 12v2M15 12v2"/>
  </svg>,
  kuaishou: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    <circle cx="9" cy="8.5" r="2.3"/><circle cx="14.5" cy="8.5" r="2.3"/><rect x="5" y="11.5" width="11" height="7" rx="2"/><path d="m16 14 3.5-2v6L16 16"/>
  </svg>,
  youtube: <svg viewBox="0 0 24 24" fill="currentColor">
    <path d="M20.6 8.2a2.5 2.5 0 0 0-1.8-1.8C17.2 6 12 6 12 6s-5.2 0-6.8.4A2.5 2.5 0 0 0 3.4 8.2 26 26 0 0 0 3 12c0 1.3.1 2.6.4 3.8a2.5 2.5 0 0 0 1.8 1.8c1.6.4 6.8.4 6.8.4s5.2 0 6.8-.4a2.5 2.5 0 0 0 1.8-1.8c.3-1.2.4-2.5.4-3.8 0-1.3-.1-2.6-.4-3.8ZM10.2 14.6V9.4l4.6 2.6-4.6 2.6Z"/>
  </svg>,
  zhihu: <svg viewBox="0 0 24 24" fill="currentColor">
    <text x="12" y="16.5" textAnchor="middle" fontSize="12.5" fontWeight="700" fontFamily="PingFang SC, Microsoft YaHei UI, sans-serif">知</text>
  </svg>,
}

export function Logo({ id, small = false }) {
  const { platform } = useDesk()
  return <span className={`lg ${id}${small ? ' sm' : ''}`} aria-hidden="true">{brandSvgs[id] ?? platform(id)?.mark ?? id}</span>
}

export function StatusChip({ status }) {
  const { catalog } = useDesk()
  return <span className={`st-chip ${status}`}><i>{statusMarks[status] ?? '•'}</i>{catalog.states[status] ?? status}</span>
}

export function stickerCheckedTime(value) {
  const time = Date.parse(value)
  return Number.isFinite(time) ? videoClock.format(time).slice(0, 16) : ''
}

export function allChannelsAwaitReview(work) {
  const channels = Object.values(work.channels)
  return channels.length > 0 && channels.every(({ status }) => status === 'queued' || status === 'review')
}

export function platformStateChoices(states, platformId) {
  return Object.entries(states).filter(([status]) => status !== 'approved' || !platformId || platformId === 'stickers')
}

const stickerCenter = 'https://sticker.weixin.qq.com/'
const stickerManagePrefix = stickerCenter + 'cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid='

export function StickerListingLink({ work, className = 'text-button' }) {
  const channel = work?.channels.stickers
  if (channel?.status !== 'approved') return null
  const url = channel.stickerSync?.manageUrl
  const id = typeof url === 'string' && url.startsWith(stickerManagePrefix) ? url.slice(stickerManagePrefix.length) : ''
  const href = /^stiker_[A-Za-z0-9]+$/.test(id) && id === id.trim() ? url : stickerCenter
  return <a className={className} href={href} target="_blank" rel="noopener noreferrer">去上架</a>
}

export function WorkProgressTag({ work, edition }) {
  const entries = channelEntries(work).filter(({ id }) => !edition || editionForPlatform(id) === edition)
  if (entries.length === 1 && entries[0].id === 'stickers' && entries[0].channel.status === 'approved') return <span className="work-progress todo">待上架</span>
  if (entries.length && entries.every(({ channel }) => channel.status === 'queued' || channel.status === 'review')) return <span className="work-progress">已提交</span>
  if (edition && !entries.length) return <span className="work-progress">未关联平台</span>
  const done = entries.filter(({ channel }) => live.has(channel.status)).length
  const hasTodo = entries.some(({ channel }) => !publishBlocked.has(channel.status))
  const tone = entries.length && done === entries.length ? 'done' : hasTodo ? 'todo' : ''
  return <span className={`work-progress ${tone}`}>{done}/{entries.length} 已发</span>
}

export function PlanProgress({ work }) {
  const ids = Object.keys(work.channels)
  const overseas = work.editions?.overseas
  if (ids.length <= 1 && !ids.some(id => editionForPlatform(id) === 'overseas') && !Object.values(overseas?.paths ?? {}).some(Boolean)) {
    return <WorkProgressTag work={work} />
  }
  return <div className="edition-progress">{Object.entries(editionLabels).map(([edition, label]) =>
    <button type="button" key={edition} data-work={work.id} data-edition={edition} aria-label={`${work.title} · ${label}详情`}>
      {label}<WorkProgressTag work={work} edition={edition} />
    </button>)}</div>
}

export function WorkChannelPills({ work }) {
  const { catalog, platform } = useDesk()
  const entries = channelEntries(work)
  if (!entries.length) return <span className="gpill">暂未关联平台</span>
  return <div className="ch-pills">{entries.map(({ id, channel }) => {
    const p = platform(id)
    const label = <><Logo id={id} small/><span>{platformShortNames[id] ?? p.name}</span></>
    const { status } = channel
    if (status === 'planned') {
      return <button key={id} type="button" className="ch-pill is-planned" data-launch={work.id} data-channel={id} aria-label={`${p.name}发布 · 计划 ${when(channel.scheduledAt)}`}>
        {label}<small>{shortDate(channel.scheduledAt) || '已排期'}</small>
      </button>
    }
    if (!publishBlocked.has(status)) {
      return <button key={id} type="button" className="ch-pill is-ready" data-launch={work.id} data-channel={id}>
        {label}<span className="ch-act">发布</span>
      </button>
    }
    const state = catalog.states[status]
    if (live.has(status)) {
      return <button key={id} type="button" className="ch-pill is-live" data-work={work.id} data-edition={editionForPlatform(id)} aria-label={`${p.name} · ${state} ${when(channel.publishedAt)} · 作品详情`}>
        {label}<small>{state}{channel.publishedAt && ` · ${shortDate(channel.publishedAt)}`}</small>
      </button>
    }
    if (status === 'queued' || status === 'review' || status === 'approved') {
      return <button key={id} type="button" className="ch-pill is-queued" data-work={work.id} data-edition={editionForPlatform(id)}>
        {label}<small>{state}</small>
      </button>
    }
    return <button key={id} type="button" className="ch-pill is-skipped" data-work={work.id} data-edition={editionForPlatform(id)}>{label}<small>{state}</small></button>
  })}</div>
}

export function Cover({ work, className }) {
  return work.cover
    ? <img className={className} src={work.cover.href} alt="" decoding="async"/>
    : <div className={`${className} cover-placeholder`} aria-hidden="true">{work.episode ? episodeLabel(work.episode) : work.series}</div>
}

export function BarSvg({ ratio, fill, className = 'pc-bar', bg = '#ededf2' }) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)))
  return <svg className={className} viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true">
    <rect width="100" height="6" rx="3" fill={bg}/><rect width={pct} height="6" rx="3" fill={fill}/>
  </svg>
}
