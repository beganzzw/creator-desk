import { canonicalAccount } from '../accounts.mjs'
import { basePlatform } from '../content-key.mjs'
import { aliasMap, followerReport } from './audience-metrics.mjs'

const dayMs = 86400000
const shift = (date, days) => new Date(Date.parse(date) + days * dayMs).toISOString().slice(0, 10)
const validDay = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && shift(date, 0) === date

function range(today, period) {
  if (period === 'today') return { start: today, end: today }
  if (['yesterday', '7d', '30d'].includes(period)) {
    const length = period === 'yesterday' ? 1 : Number.parseInt(period, 10)
    return { start: shift(today, -length), end: shift(today, -1) }
  }
  const { start, end } = period ?? {}
  if (!validDay(start) || !validDay(end) || start > end || end > today) throw new RangeError('无效的粉丝统计日期范围')
  return { start, end }
}

function stamp(value) {
  if (!value) return -Infinity
  const wall = value.trim().replace(' ', 'T').replace(/\s+(?=[+-]\d\d:\d\d$)/, '')
  const iso = wall.length === 10 ? `${wall}T00:00` : wall
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : `${iso}+08:00`)
}

export function fanSummary(rows) {
  const summary = { approximate: rows.some(row => row.approximate) }
  for (const key of ['total', 'net', 'gained', 'lost']) {
    const known = rows.filter(row => Number.isFinite(row[key]))
    summary[key] = known.length ? known.reduce((sum, row) => sum + row[key], 0) : null
    summary[`${key}Count`] = known.length
  }
  summary.count = summary.totalCount
  return summary
}

function baseRows(rows) {
  return (rows ?? []).map(row => ({ ...row, platform: basePlatform(row?.platform) }))
}

function collectAccounts(catalog, today) {
  const aliases = aliasMap(baseRows(catalog.accountAliases))
  const accounts = new Map()
  function ensure(platform, account) {
    if (!platform || ['zsz','stickers'].includes(platform) || !account) return
    const key = JSON.stringify([platform, account])
    if (!accounts.has(key)) accounts.set(key, { platform, account, days: new Map(), changes: new Map() })
    return accounts.get(key)
  }
  for (const row of baseRows(catalog.accountRegistry)) {
    ensure(row.platform, canonicalAccount(row.platform, row.canonical || row.account, aliases))
  }
  for (const work of catalog.works ?? []) {
    for (const [key, channel] of Object.entries(work.channels ?? {})) {
      const platform = basePlatform(key)
      ensure(platform, canonicalAccount(platform, channel?.configuredAccount || channel?.account, aliases))
    }
  }
  const report = followerReport(baseRows(catalog.followerSnapshots), today, aliases)
  for (const { platform, account, days } of report.accounts) ensure(platform, account).days = days
  for (const row of baseRows(catalog.followerChanges)) {
    if (!validDay(row.date) || row.date > today) continue
    const entry = ensure(row.platform, canonicalAccount(row.platform, row.account, aliases))
    if (!entry) continue
    const previous = entry.changes.get(row.date)
    if (!previous || stamp(row.capturedAt) >= stamp(previous.capturedAt)) entry.changes.set(row.date, row)
  }
  return accounts.values()
}

function completeSum(points, key) {
  return points.every(point => point[key] != null) ? points.reduce((sum, point) => sum + point[key], 0) : null
}

function accountRow({ platform, account, days, changes }, dates, start, end) {
  let latest = null
  for (const snap of days.values()) {
    if (snap.date <= end && (!latest || snap.date > latest.date)) latest = snap
  }
  const trend = dates.map(date => {
    const snap = days.get(date), prior = days.get(shift(date, -1)), native = changes.get(date)
    const net = native?.net ?? (snap && prior ? snap.total - prior.total : null)
    return { date, total: snap?.total ?? null, net, approximate: net != null && native?.net == null, gained: native?.gained ?? null, lost: native?.lost ?? null,
      source: native?.source ?? snap?.source ?? null, capturedAt: native?.capturedAt ?? snap?.capturedAt ?? null }
  })
  const selected = trend.filter(point => point.date >= start)
  let capturedAt = latest?.capturedAt ?? null
  for (const point of selected) {
    if (stamp(point.capturedAt) > stamp(capturedAt)) capturedAt = point.capturedAt
  }
  let net = completeSum(selected, 'net')
  // Exact boundary observations can measure the full interval even when daily points are missing.
  const baseline = days.get(shift(start, -1))
  if (net == null && baseline && days.has(end)) net = days.get(end).total - baseline.total
  const approximate = Boolean(latest?.approximate || (net != null && selected.some(p => changes.get(p.date)?.net == null)))
  return { platform, account, total: latest?.total ?? null, net, gained: completeSum(selected, 'gained'),
    lost: completeSum(selected, 'lost'), approximate, capturedAt, date: latest?.date ?? null, trend }
}

export function fanReport(catalog, today, period = 'today') {
  const { start, end } = range(today, period)
  const length = Math.max(7, (Date.parse(end) - Date.parse(start)) / dayMs + 1)
  const dates = Array.from({ length }, (_, i) => shift(end, i + 1 - length))
  const rows = Array.from(collectAccounts(catalog, today), entry => accountRow(entry, dates, start, end))
  return { rows, summary: fanSummary(rows), start, end }
}
