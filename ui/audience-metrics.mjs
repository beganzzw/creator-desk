import { metricUnits, platformMetrics } from '../traffic-metrics.mjs'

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

export function followerReport(snapshots, today) {
  const byAccount = new Map()
  for (const snap of snapshots ?? []) {
    if (!snap?.platform || snap.platform === 'zsz' || !snap.account?.trim() || !Number.isSafeInteger(snap.total) || snap.total < 0 ||
        !calendarDate.test(snap.date) || !Number.isFinite(time(snap.date)) || dayOffset(snap.date, 0) !== snap.date || snap.date > today) continue
    const stamp = time(snap.capturedAt)
    if (!Number.isFinite(stamp)) continue
    const key = JSON.stringify([snap.platform, snap.account])
    const entry = byAccount.get(key) ?? { platform: snap.platform, days: new Map() }
    const previous = entry.days.get(snap.date)
    if (!previous || stamp >= time(previous.capturedAt)) {
      entry.days.set(snap.date, snap)
      if (!entry.latest || entry.latest.date <= snap.date) entry.latest = snap
    }
    byAccount.set(key, entry)
  }
  const accounts = [...byAccount.values()]
  const gains = [1, 7, 30].map(n => observations(accounts, today, dayOffset(today, -n)))
  const trend = Array.from({ length: 30 }, (_, i) => {
    const date = dayOffset(today, i - 29)
    return { date, ...observations(accounts, date) }
  })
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
