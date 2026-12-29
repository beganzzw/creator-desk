import React from 'react'
import { basePlatform, contentKind } from '../content-key.mjs'
import { workCapabilities } from '../publish-material.mjs'
import { materialKind, publishAction } from './PlatformMaterial'
import { scheduleStore, scheduleCaption } from './publish-schedule.mjs'

export const AdvancedBots = React.createContext(false)
export const CatalogContext = React.createContext(null)

// A work can have both a historic album record and ordinary publications.
// Keep its stable ID in both views, but never transfer a channel or metric.
export function splitCatalog(catalog) {
  if (!catalog) return {}
  const media = [], albums = []
  for (const work of catalog.works) {
    if (!work.channels.stickers) {
      media.push(work)
      continue
    }
    const { stickers, ...channels } = work.channels
    albums.push({ ...work, channels: { stickers } })
    if (Object.keys(channels).length || work.video) media.push({ ...work, channels })
  }
  function project(works, stickers) {
    const ids = new Set(works.map(w => w.id))
    const include = id => (id === 'stickers') === stickers
    const result = {
      ...catalog, works,
      platforms: catalog.platforms.filter(p => include(p.id)),
      snapshots: catalog.snapshots.filter(row => include(row.platform) && ids.has(row.workId)),
    }
    for (const key of ['agentTasks', 'tasks', 'accountAliases', 'accountRegistry', 'followerSnapshots', 'followerChanges']) {
      if (Array.isArray(catalog[key])) result[key] = catalog[key].filter(row => include(row.platform))
    }
    return result
  }
  return { media: project(media, false), albums: project(albums, true) }
}

export const isBasePlatform = ({ id }) => basePlatform(id) === id
export function workPlatforms(work, platforms, { includeStickers = false } = {}) {
  if (!work) return platforms.filter(isBasePlatform)
  const caps = workCapabilities(work)
  return platforms.filter(item => {
    if (work.channels?.[item.id]) return true
    if (item.id === 'stickers') return caps.stickers || includeStickers
    const kind = contentKind(item.id)
    if (kind === 'video') return caps.video
    if (kind === 'image_set') return caps.image_set
    if (kind === 'article') return caps.article
    return false
  })
}

const platformShortNames = {
  douyin: '抖音', xhs: '小红书', channels: '视频号', wechat: '公众号', stickers: '微信表情',
  bilibili: 'B站', kuaishou: '快手', youtube: 'YouTube', zhihu: '知乎',
}
const statusMarks = {
  approved: '✓', published: '✓', listed: '✓', planned: '◷', booked: '◷', prepared: '•', queued: '…', review: '…', pending: '○', skipped: '–',
}
const live = new Set(['published', 'listed'])
const publishBlocked = new Set(['booked','published', 'listed', 'approved', 'queued', 'review', 'uploaded', 'skipped'])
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

function matchesWork(work, query, extra = '') {
  const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/(?<!\d)0+(\d+)期/g, '$1期')
  const labels = [work.series, episodeLabel(work.episode), work.title, work.topic || '', work.episode || '', extra]
  return normalize(labels.join(' ')).includes(normalize(query))
}

function portraitCover(work) {
  return work.covers?.find(item => item.title?.includes('3:4')) ?? work.cover ?? work.covers?.[0] ?? null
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

const schedulesByCatalog = new WeakMap()

export function useDesk() {
  const catalog = React.useContext(CatalogContext)
  const publishTasks = catalog.agentTasks ?? catalog.tasks ?? []
  if (!schedulesByCatalog.has(catalog)) {
    const bookings = catalog.works.flatMap(work => channelEntries(work)
      .filter(({ channel }) => channel.status === 'booked' && channel.scheduledAt)
      .map(({ id, channel }) => ({ workId: work.id, id, label: channel.publicationSync?.status==='booked' ? '已预约' : (catalog.states.booked ?? '已预约'),
        at: channel.scheduledAt.replace(' ', 'T').slice(0, 16), deadline: parseTime(channel.scheduledAt) })))
    schedulesByCatalog.set(catalog, scheduleStore(publishTasks, bookings))
  }
  const store = schedulesByCatalog.get(catalog)
  const schedules = React.useSyncExternalStore(store.subscribe, store.read, store.read)
  return React.useMemo(() => {
    const platform = id => catalog.platforms.find(item => item.id === id)
    const workById = id => catalog.works.find(work => work.id === id)
    const worksFor = series => catalog.works.filter(work => !series || work.series === series)
    const seriesNames = () => [...new Set(catalog.works.map(work => work.series))]
    function distributionEntries(work) {
      const entries = channelEntries(work)
      const platforms = schedules.byWork.get(work.id)
      for (const [id, schedule] of platforms ?? []) {
        const entry = entries.find(item => item.id === id)
        if (!entry) entries.push({ work, id, channel: {}, schedule })
        else if (!live.has(entry.channel.status) && !entry.channel.publishedAt) {
          const previous = originalBooking(entry.channel)
          if (bookingOutcome(entry.channel) && (!previous || parseTime(previous) === parseTime(schedule.at))) continue
          entry.schedule = schedule
        }
      }
      return entries.map(entry => ({ ...entry, status: entry.schedule?.status ?? entry.channel.status }))
    }
    const latest = latestSnapshots(catalog.snapshots)
    const snapshotFor = (workId, platformId) => latest.find(item => item.workId === workId && item.platform === platformId)

    function workHeadlineMetric(work) {
      const parts = []
      for (const snap of latest.filter(item => item.workId === work.id)) {
        const m = snap.metrics
        const name = ['观看数', '播放次数', '观看次数', '播放量', '播放总量', '累计发送', '阅读人数'].find(key => Number.isFinite(m[key]))
        if (name) {
          const prefix = snap.approximateMetrics?.includes(name) ? '约 ' : ''
          parts.push(`${platformShortNames[snap.platform] ?? platform(snap.platform)?.name ?? snap.platform} ${name} ${prefix}${number.format(m[name])}`)
        }
      }
      return parts.length ? parts.join(' · ') : '—'
    }

    return {
      catalog, publishTasks, schedulesByTask: schedules.byTask, distributionEntries, platform, workById, worksFor, seriesNames, channelEntries, liveCount, byRecent, byActivity,
      videoTime, workActivity, portraitCover, workHeadlineMetric, snapshotFor, live, publishBlocked,
      episodeLabel, when, shortDate, formatMetric, parseTime, todayBeijing, platformShortNames, matchesWork, releasedAt,
    }
  }, [catalog, schedules])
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
  const base = basePlatform(id)
  return <span className={`lg ${base}${small ? ' sm' : ''}`} aria-hidden="true">{brandSvgs[base] ?? platform(base)?.mark ?? base}</span>
}

function bookingOutcome(channel) {
  if (channel.status !== 'pending') return ''
  if (channel.reviewStatus === 'failed') return 'reviewFailed'
  if (channel.publicationStatus === 'cancelled') return 'cancelled'
  return channel.publicationSync?.status === 'failed' ? 'publishFailed' : ''
}

function originalBooking(channel) {
  return channel.scheduledAt || (bookingOutcome(channel) && channel.publicationSync?.previousScheduledAt)
}

const uploadLabels = { not_uploaded: '未上传', uploading: '上传中', uploaded: '已上传', failed: '上传失败' }
const reviewLabels = { not_submitted: '未送审', reviewing: '审核中', approved: '审核通过' }
const outcomeLabels = { reviewFailed: '审核失败', publishFailed: '发布失败', cancelled: '已取消预约' }
const publicationLabels = { unpublished: '未发布', booked: '已预约', published: '已发布' }

export function channelProgress(channel, schedule) {
  const { status, uploadStatus, reviewStatus, publicationStatus, submittedAt, publishedAt, publicationSync } = channel
  const scheduledAt = originalBooking(channel)
  const pending = status === 'pending'
  const outcome = bookingOutcome(channel)
  const cancelled = outcome === 'cancelled'
  const failed = outcome === 'reviewFailed' || outcome === 'publishFailed'
  const labels = []
  if (Object.hasOwn(uploadLabels, uploadStatus)) labels.push(uploadLabels[uploadStatus])
  if (outcome) labels.push(outcomeLabels[outcome])
  else if (Object.hasOwn(reviewLabels, reviewStatus) && !(pending && reviewStatus === 'approved')) labels.push(reviewLabels[reviewStatus])
  if (publicationStatus === 'unpublished') {
    if (labels.length && !cancelled && outcome !== 'publishFailed') labels.push(publicationLabels.unpublished)
  } else if (!pending && Object.hasOwn(publicationLabels, publicationStatus)) {
    labels.push(publicationStatus === 'booked' && schedule?.status === 'booked' ? schedule.label : publicationLabels[publicationStatus])
  }

  const times = []
  const add = (name, at) => { if (at) times.push(`${name} ${when(at)}`) }
  if (submittedAt && when(submittedAt) !== when(publishedAt)) add('提交', submittedAt)
  if (schedule) add(['booked', 'confirmed', 'due', 'checking'].includes(schedule.status) ? '预约' : '计划', schedule.at)
  if (scheduledAt && (!schedule || parseTime(scheduledAt) !== parseTime(schedule.at))) {
    add(outcome ? '原预约' : status === 'booked' ? '预约' : status === 'planned' ? '仅计划' : '计划', scheduledAt)
  }
  if (failed || cancelled) {
    if (publicationSync?.observedAt) add('核对', stickerCheckedTime(publicationSync.observedAt))
    else if (publicationSync?.status === (failed ? 'failed' : 'cancelled')) add(failed ? '失败' : '取消', publicationSync.at)
  }
  if (live.has(status)) add(status === 'listed' ? '上架' : '实际公开', publishedAt)
  const detailed = labels.length > 0 && !(status === 'published' && labels.length === 1 && publicationStatus === 'published')
  return { labels, times, failed, cancelled, detailed }
}

export function ChannelStates({ progress }) {
  return <span className="channel-states">{progress.labels.map(label =>
    <span key={label} className={label.endsWith('失败') ? 'channel-error' : undefined}>{label}</span>
  )}</span>
}

export function ChannelTimes({ progress }) {
  return progress.times.length > 0 && <span className="channel-times">{progress.times.map(time => <span key={time}>{time}</span>)}</span>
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
  return Object.entries(states).filter(([status]) => (!platformId || platformId !== 'stickers' || status !== 'booked') && (status !== 'approved' || !platformId || platformId === 'stickers'))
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

export function WorkProgressTag({ work }) {
  const { distributionEntries } = useDesk()
  const entries = distributionEntries(work)
  if (entries.length && entries.every(entry => entry.schedule)) {
    const labels = new Set(entries.map(entry => entry.schedule.label))
    return <span className="work-progress todo">{labels.size === 1 ? entries[0].schedule.label : '定时发布'}</span>
  }
  if (entries.length === 1 && entries[0].id === 'stickers' && entries[0].channel.status === 'approved') return <span className="work-progress todo">待上架</span>
  if (entries.length && entries.every(({ channel }) => channel.status === 'queued' || channel.status === 'review')) return <span className="work-progress">已提交</span>
  if (!entries.length) return <span className="work-progress">未关联平台</span>
  const done = entries.filter(({ channel }) => live.has(channel.status)).length
  const hasTodo = entries.some(({ channel }) => !publishBlocked.has(channel.status))
  const tone = entries.length && done === entries.length ? 'done' : hasTodo ? 'todo' : ''
  return <span className={`work-progress ${tone}`}>{done}/{entries.length} 已发</span>
}

export function WorkChannelPills({ work, entries: filtered }) {
  const { catalog, platform, distributionEntries } = useDesk()
  const entries = filtered ?? distributionEntries(work)
  if (!entries.length) return <span className="gpill">暂未关联平台</span>
  return <div className="ch-pills">{entries.map(({ id, channel, schedule }) => {
    const p = platform(id)
    const kind = materialKind(work, id)
    const base = platformShortNames[basePlatform(id)] ?? p?.name ?? id
    const suffix = kind === 'image_set' ? `图文${channel.images?.length ? `·${channel.images.length}` : ''}` : kind === 'article' ? '文章' : ''
    const titleText = suffix ? `${base} · ${suffix}` : (p?.name ?? base)
    const kindBadge = kind === 'image_set' ? '图' : kind === 'article' ? '文' : ''
    const progress = channelProgress(channel, schedule)
    const { status } = channel
    const ready = !schedule && !publishBlocked.has(status)
    const state = schedule?.label ?? catalog.states[status] ?? ''
    const isLive = live.has(status)
    const isQueued = status === 'queued' || status === 'review' || status === 'approved' || status === 'uploaded'
    const isPlannedOnly = !schedule && status === 'planned'

    let tone = 'is-ready'
    let dot = ''
    if (progress.failed) { tone = 'is-failed'; dot = 'failed' }
    else if (progress.cancelled) { tone = 'is-cancelled' }
    else if (schedule) { tone = `is-planned schedule-${schedule.status}`; dot = 'booked' }
    else if (isPlannedOnly) { tone = 'is-planned is-plan-only'; dot = 'booked' }
    else if (isLive) { tone = 'is-live' }
    else if (isQueued) { tone = 'is-queued'; dot = 'queued' }
    else if (status === 'skipped') { tone = 'is-skipped' }

    const action = ready
      ? publishAction(work, id)
      : { 'data-work': work.id, 'data-channel': id, ...(progress.detailed ? { 'data-tab': 'records' } : {}) }

    const headState = progress.detailed
      ? (!ready && state && !progress.labels.includes(state) ? state : '')
      : schedule ? schedule.label
      : isPlannedOnly ? '仅计划'
      : ready ? (status === 'prepared' ? '未发布' : (state || '未发布'))
      : state

    const simpleTime = progress.detailed ? '' :
      schedule ? `${['booked', 'confirmed', 'due', 'checking'].includes(schedule.status) ? '预约' : '计划'} ${when(schedule.at)}` :
      isPlannedOnly && channel.scheduledAt ? `计划 ${when(channel.scheduledAt)}` :
      isLive && channel.publishedAt ? `${status === 'listed' ? '上架' : '发布'} ${when(channel.publishedAt)}` : ''

    const ariaParts = [
      titleText,
      headState,
      ...(progress.detailed ? progress.labels : []),
      ...(progress.detailed ? progress.times : (simpleTime ? [simpleTime] : [])),
    ].filter(Boolean)
    const popoverId = `ch-tip-${work.id}-${id}`

    return <span key={id} className="ch-pill-wrap">
      <button
        type="button"
        className={`ch-pill ${tone}${progress.detailed ? ' channel-progress' : ''}`}
        aria-label={ariaParts.join(' · ')}
        aria-describedby={popoverId}
        {...action}
      >
        <Logo id={id} />
        {kindBadge && <span className="ch-kind" aria-hidden="true">{kindBadge}</span>}
        {dot && <span className={`ch-dot ${dot}`} aria-hidden="true" />}
      </button>
      <span id={popoverId} className="channel-popover" role="tooltip">
        <span className="channel-popover-head">
          <strong className="channel-popover-name">{titleText}</strong>
          {headState && <span className={`channel-popover-badge ${tone}`}>{headState}</span>}
        </span>
        {progress.detailed && <ChannelStates progress={progress} />}
        {progress.detailed
          ? <ChannelTimes progress={progress} />
          : simpleTime && <span className="channel-times"><span>{simpleTime}</span></span>}
        {channel.account && <span className="channel-popover-account">{channel.account}</span>}
      </span>
    </span>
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
