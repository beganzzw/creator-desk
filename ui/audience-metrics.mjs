import { metricUnits, platformMetrics } from '../traffic-metrics.mjs'
import { aliasMap, canonicalAccount } from '../accounts.mjs'
export { aliasMap } from '../accounts.mjs'

const dayMs = 86400000
const calendarDate = /^\d{4}-\d{2}-\d{2}$/
const beijingDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })

function time(value) {
  if (typeof value !== 'string' || !value.trim()) return NaN
  const wall = value.trim().replace(' ', 'T').replace(/\s+(?=[+-]\d\d:\d\d$)/, '')
  const iso = calendarDate.test(wall) ? `${wall}T00:00` : wall
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : `${iso}+08:00`)
}

function dayOffset(date, offset) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + offset * dayMs).toISOString().slice(0, 10)
}

// Both totals and differences retain the observations that contributed to them.
function aggregate(rows) {
  const platforms = new Map()
  let total = 0
  for (const row of rows) {
    const group = platforms.get(row.platform) ?? { platform: row.platform, value: 0, approximate: false, count: 0 }
    group.value += row.value
    group.approximate ||= Boolean(row.approximate)
    group.count++
    platforms.set(row.platform, group)
    total += row.value
  }
  return { rows, platforms: [...platforms.values()], total: rows.length ? total : null, approximate: rows.some(r => r.approximate) }
}

function observations(accounts, date, baseline) {
  return aggregate(accounts.flatMap(({ platform, days, latest }) => {
    const end = date ? days.get(date) : latest
    const start = baseline && days.get(baseline)
    if (!end || (baseline && !start)) return []
    return [{ platform, end, start, value: end.total - (start?.total ?? 0), approximate: end.approximate || start?.approximate }]
  }))
}

const periods = [1, 7, 30]

function comparison(entry, today, period) {
  const end = entry.days.get(today)
  if (!end) return null
  const tolerance = period === 7 ? 1 : period === 30 ? 3 : 0
  const target = dayOffset(today, -period)
  let start = entry.days.get(target)
  // Prefer the earlier observation on an equal-distance tie.
  for (let n = 1; !start && n <= tolerance; n++) {
    start = entry.days.get(dayOffset(target, -n)) ?? entry.days.get(dayOffset(target, n))
  }
  if (!start) return null
  return { platform: entry.platform, account: entry.account, start, end, value: end.total - start.total,
    approximate: Boolean(start.approximate || end.approximate || start.date !== target) }
}

// A chart segment can carry a prior reading for one maximum smart collection interval.
// Never add it to real observations, the latest total or change calculations.
function trendDays(accounts, today) {
  const prior = new Map()
  const first = dayOffset(today, -29)
  for (const entry of accounts) {
    for (const point of entry.days.values()) {
      if (point.date < first && (!prior.has(entry) || point.date > prior.get(entry).date)) prior.set(entry, point)
    }
  }
  return Array.from({ length: 30 }, (_, i) => {
    const date = dayOffset(first, i), limit = dayOffset(date, -14)
    const actual = observations(accounts, date)
    const carried = aggregate(accounts.flatMap(entry => {
      if (entry.days.has(date)) { prior.set(entry, entry.days.get(date)); return [] }
      const end = prior.get(entry)
      return end && end.date >= limit ? [{ platform: entry.platform, account: entry.account, end, value: end.total, approximate: end.approximate }] : []
    }))
    return { date, ...actual, carried }
  })
}

export function followerReport(snapshots, today, aliases) {
  const byAccount = new Map()
  for (const snap of snapshots ?? []) {
    if (!snap?.platform || snap.platform === 'zsz' || !snap.account?.trim() || !Number.isSafeInteger(snap.total) || snap.total < 0 ||
        !calendarDate.test(snap.date) || !Number.isFinite(time(snap.date)) || dayOffset(snap.date, 0) !== snap.date || snap.date > today) continue
    const stamp = time(snap.capturedAt)
    if (!Number.isFinite(stamp)) continue
    const account = canonicalAccount(snap.platform, snap.account, aliases)
    const key = JSON.stringify([snap.platform, account])
    const entry = byAccount.get(key) ?? { platform: snap.platform, account, days: new Map() }
    const previous = entry.days.get(snap.date)
    if (!previous || stamp >= time(previous.capturedAt)) {
      entry.days.set(snap.date, snap)
      if (!entry.latest || entry.latest.date <= snap.date) entry.latest = snap
    }
    byAccount.set(key, entry)
  }
  const accounts = [...byAccount.values()]
  for (const entry of accounts) {
    entry.comparisons = periods.map(period => comparison(entry, today, period))
    const first = [...entry.days.values()].reduce((a,b) => a.date < b.date ? a : b)
    const last = entry.latest
    if (first.date !== last.date) entry.recorded = { start:first, end:last, value:last.total - first.total,
      approximate:Boolean(first.approximate || last.approximate) }
  }
  const gains = periods.map((_, i) => aggregate(accounts.map(entry => entry.comparisons[i]).filter(Boolean)))
  const trend = trendDays(accounts, today)
  return { accounts, latest: observations(accounts), gains, trend }
}

export function releaseComparison(accounts, date) {
  const previous = dayOffset(date, -1)
  const cohort = accounts.filter(a => a.days.has(date) && a.days.has(previous))
  const release = observations(cohort, date, previous)
  const history = []
  for (let i = 1; i <= 7 && cohort.length; i++) {
    const net = observations(cohort, dayOffset(date, -i), dayOffset(date, -i - 1))
    if (net.rows.length === cohort.length) history.push(net)
  }
  const average = history.length ? history.reduce((sum, day) => sum + day.total, 0) / history.length : null
  return { release, history, average, approximate: history.some(day => day.approximate) }
}

const viewNames = new Set(['播放次数', '播放量', '播放总量', '观看次数', '观看数'])
export const playThreshold = 200

function count(snap, name) {
  const value = snap.metrics?.[name]
  const unit = snap.units?.[name]
  return Number.isSafeInteger(value) && value >= 0 && (unit == null || unit === metricUnits[name]) ? value : null
}

function performance(snap, viewName, views) {
  const names = snap.platform === 'zhihu' ? ['喜欢总量', '评论总量', '收藏总量', '分享总量'] : ['点赞数', '评论数', '收藏数', '分享数']
  const interactions = names.map(name => count(snap, name))
  const favorites = interactions[2]
  const total = interactions.every(n => n !== null) ? interactions.reduce((a, b) => a + b, 0) : null
  const approximate = name => snap.approximateMetrics?.includes(name) ?? false
  return { platform: snap.platform, snap, viewName, views, favorites, names, interactions, viewsApprox: approximate(viewName),
    rate: total !== null && views >= playThreshold ? 100 * total / views : null,
    saves: favorites !== null && views >= playThreshold ? 100 * favorites / views : null,
    rateApprox: [viewName, ...names].some(approximate), savesApprox: [viewName, names[2]].some(approximate) }
}

export function analyzedWork(catalog, today) {
  const candidates = []
  const byWork = new Map()
  for (const snap of catalog.snapshots ?? []) {
    if (!byWork.has(snap.workId)) byWork.set(snap.workId, [])
    byWork.get(snap.workId).push(snap)
  }
  for (const work of catalog.works) {
    const live = Object.entries(work.channels).filter(([, c]) => ['published', 'listed'].includes(c.status))
    if (!live.length) continue
    const dates = live.map(([, c]) => time(c.publishedAt)).filter(Number.isFinite).map(t => beijingDay.format(t)).filter(d => d <= today)
    const rows = new Map()
    for (const snap of byWork.get(work.id) ?? []) {
      const channel = work.channels[snap.platform]
      if (!channel || !['published', 'listed'].includes(channel.status) || (snap.account && channel.account && snap.account !== channel.account)) continue
      const name = platformMetrics[snap.platform]?.find(k => viewNames.has(k))
      if (!name) continue
      const views = count(snap, name)
      const stamp = time(snap.capturedAt)
      if (views === null || !Number.isFinite(stamp) || stamp < (rows.get(snap.platform)?.stamp ?? -Infinity)) continue
      rows.set(snap.platform, { ...performance(snap, name, views), stamp })
    }
    const platforms = [...rows.values()].sort((a, b) => b.views - a.views)
    candidates.push({ work, date: dates.sort()[0], published: live.length, platforms,
      views: platforms.reduce((total, r) => total + r.views, 0) })
  }
  const recent = candidates.filter(c => c.views > 50).sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') ||
    (b.platforms[0]?.stamp ?? 0) - (a.platforms[0]?.stamp ?? 0))
  const sample = recent.find(c => c.platforms[0].views >= playThreshold) ?? recent[0]
  if (sample) return { sample }
  if (!candidates.length) return { reason: '尚无登记为已发布或已上架的作品。' }
  if (!candidates.some(c => c.platforms.length)) return { reason: '已发作品缺少可核对的播放或观看次数快照。' }
  return { reason: '已发作品的已知播放合计均未超过选样门槛 50 次。' }
}

const liveSet = new Set(['published', 'listed'])
const pendingSet = new Set(['queued', 'review', 'planned', 'prepared', 'pending'])

function workSnapshotsMap(snapshots) {
  const byPair = new Map()
  for (const snap of snapshots ?? []) {
    if (!snap?.workId || !snap?.platform) continue
    const stamp = time(snap.capturedAt)
    if (!Number.isFinite(stamp)) continue
    const key = `${snap.platform}/${snap.workId}`
    let list = byPair.get(key)
    if (!list) { list = []; byPair.set(key, list) }
    list.push({ snap, stamp })
  }
  for (const list of byPair.values()) list.sort((a, b) => b.stamp - a.stamp)
  return byPair
}

function accountDelta(entry, today, offset) {
  const row = entry && comparison(entry, today, offset)
  return row ? { value: row.value, approximate: row.approximate } : null
}

export function accountOverview(catalog, today, report, options = {}) {
  const aliases = options.aliases ?? aliasMap(catalog?.accountAliases)
  const reportData = report ?? followerReport(catalog?.followerSnapshots, today, aliases)
  const works = catalog?.works ?? []
  const snapsByPair = workSnapshotsMap(catalog?.snapshots)
  const followerMap = new Map(reportData.accounts.map(entry => [JSON.stringify([entry.platform, entry.account]), entry]))
  const rows = new Map()

  function ensure(platform, account) {
    const clean = canonicalAccount(platform, account, aliases)
    if (!platform || platform === 'zsz' || !clean) return null
    const key = JSON.stringify([platform, clean])
    let row = rows.get(key)
    if (!row) {
      const f = followerMap.get(key)
      const primaryMetric = platformMetrics[platform]?.[0] ?? null
      const fStamp = f ? time(f.latest.capturedAt) : -Infinity
      row = {
        platform, account: clean,
        followers: f ? f.latest.total : null,
        followersApprox: Boolean(f?.latest.approximate),
        followersDate: f?.latest.date ?? null,
        dayDelta: accountDelta(f, today, 1),
        weekDelta: accountDelta(f, today, 7),
        published: 0, approved: 0, pending: 0, recentPublished: 0,
        latestPublishedAt: '', latestPublishedStamp: -Infinity,
        primaryMetric, primaryUnit: primaryMetric ? (metricUnits[primaryMetric] ?? '') : '',
        primaryTotal: null, primaryApprox: false, covered: 0, missingSnapshots: 0,
        latestCapturedAt: Number.isFinite(fStamp) ? f.latest.capturedAt : '',
        latestCapturedStamp: Number.isFinite(fStamp) ? fStamp : -Infinity,
      }
      rows.set(key, row)
    }
    return row
  }

  for (const entry of reportData.accounts) ensure(entry.platform, entry.account)
  for (const row of catalog?.accountRegistry ?? []) ensure(row.platform, row.canonical)

  const weekStart = dayOffset(today, -6)
  let recentPublishedCount = 0
  let latestRelease = null
  let liveChannels = 0
  let coveredChannels = 0
  const missingPlatformMap = new Map()
  const pendingCounts = { approved: 0, queued: 0, planned: 0, prepared: 0 }

  for (const work of works) {
    for (const [platform, channel] of Object.entries(work.channels ?? {})) {
      if (!channel || platform === 'zsz') continue
      const pairSnaps = snapsByPair.get(`${platform}/${work.id}`) ?? []
      const explicitAccount = canonicalAccount(platform, channel.account || channel.configuredAccount || '', aliases)
      const isLive = liveSet.has(channel.status)
      const fallbackSnap = !explicitAccount && isLive ? pairSnaps.find(({ snap }) => canonicalAccount(platform, snap.account, aliases)) : null
      const resolvedAccount = explicitAccount || canonicalAccount(platform, fallbackSnap?.snap.account, aliases)
      const row = resolvedAccount ? ensure(platform, resolvedAccount) : null

      if (isLive) {
        liveChannels++
        if (row) row.published++
        const pubStamp = time(channel.publishedAt)
        const pubDay = Number.isFinite(pubStamp) ? beijingDay.format(pubStamp) : ''
        if (pubDay && pubDay >= weekStart && pubDay <= today) {
          recentPublishedCount++
          if (row) row.recentPublished++
        }
        if (Number.isFinite(pubStamp)) {
          if (row && pubStamp >= row.latestPublishedStamp) {
            row.latestPublishedStamp = pubStamp
            row.latestPublishedAt = channel.publishedAt
          }
          if (!latestRelease || pubStamp > latestRelease.stamp) {
            latestRelease = { platform, account: resolvedAccount, workId: work.id, title: work.title, publishedAt: channel.publishedAt, stamp: pubStamp }
          }
        }
        const primaryMetric = platformMetrics[platform]?.[0] ?? null
        const matchedSnap = primaryMetric ? pairSnaps.find(({ snap }) => {
          const snapAccount = canonicalAccount(platform, snap.account, aliases)
          if (resolvedAccount && snapAccount && snapAccount !== resolvedAccount) return false
          return count(snap, primaryMetric) !== null
        }) : null
        const primaryValue = matchedSnap ? count(matchedSnap.snap, primaryMetric) : null
        if (primaryValue !== null) {
          coveredChannels++
          if (row) {
            row.covered++
            row.primaryTotal = (row.primaryTotal ?? 0) + primaryValue
            if (matchedSnap.snap.approximateMetrics?.includes(primaryMetric)) row.primaryApprox = true
            if (matchedSnap.stamp >= row.latestCapturedStamp) {
              row.latestCapturedStamp = matchedSnap.stamp
              row.latestCapturedAt = matchedSnap.snap.capturedAt
            }
          }
        } else {
          missingPlatformMap.set(platform, (missingPlatformMap.get(platform) ?? 0) + 1)
        }
      } else if (channel.status === 'approved') {
        pendingCounts.approved++
        if (row) row.approved++
      } else if (pendingSet.has(channel.status)) {
        if (channel.status === 'queued' || channel.status === 'review') pendingCounts.queued++
        else if (channel.status === 'planned') pendingCounts.planned++
        else pendingCounts.prepared++
        if (row) row.pending++
      }
    }
  }

  let latestCapturedAt = ''
  let latestCapturedStamp = -Infinity
  const list = [...rows.values()].map(row => {
    row.missingSnapshots = Math.max(0, row.published - row.covered)
    if (row.latestCapturedStamp > latestCapturedStamp) {
      latestCapturedStamp = row.latestCapturedStamp
      latestCapturedAt = row.latestCapturedAt
    }
    return row
  }).sort((a, b) =>
    (b.followers ?? -1) - (a.followers ?? -1) ||
    b.published - a.published ||
    (b.primaryTotal ?? -1) - (a.primaryTotal ?? -1) ||
    a.platform.localeCompare(b.platform) ||
    a.account.localeCompare(b.account, 'zh-CN')
  )

  const missingByPlatform = [...missingPlatformMap.entries()]
    .map(([platform, count]) => ({ platform, count }))
    .sort((a, b) => b.count - a.count || a.platform.localeCompare(b.platform))

  const summary = {
    accountCount: list.length,
    platformCount: new Set(list.map(item => item.platform)).size,
    followerAccounts: list.filter(item => item.followers !== null).length,
    publishingAccounts: list.filter(item => item.published > 0).length,
    recentPublishedCount,
    latestRelease,
    liveChannels,
    coveredChannels,
    missingChannels: Math.max(0, liveChannels - coveredChannels),
    missingByPlatform,
    latestCapturedAt,
    pendingCounts,
  }
  return { rows: list, summary }
}
