/**
 * /api/traffic-sync covers media. /api/sticker-traffic is manual, works-only, with
 * its own task, batch and version. Only one platform reader is allowed at a time.
 * Explicit legacy POSTs for a single stickers platform return the sticker state.
 * POST {action:'start', mode:'works'|'account', platform, account?, workIds?:string[]}.
 * Omit workIds for all eligible works of this platform/account. Explicit [] is invalid.
 * POST {action:'resume'|'cancel', taskId} or {action:'settings', autoTrack?:boolean, startupSync?:boolean}.
 * POST {action:'retry',batchId,taskId?,version?} queues failed entries of the current, non-running batch only.
 * Omit taskId for all failures. Include the displayed version to reject delayed duplicate requests (409).
 * Parked/previous batches and standalone tasks cannot be retried. A manual retry of an unattended failure is interactive.
 * Entries expose attempts (reader launches), autoRetries (automatic retries scheduled), lastFailure (null or
 * {reason,message,at}) and canRetry. Old tasks infer one attempt if already started. Each manual retry resets
 * the one-retry budget for a verified transient reader error or expired lease. Counters and faults survive restart.
 * POST {action:'start',scope:'all',mode:'works'|'account',accounts?:[{platform,account}]}.
 * Omitting platform also selects all. accounts initializes additional manual account inventories.
 * State.batch is null for a legacy single task, otherwise {id,automatic,status,entries,...}.
 * Each entry exposes task fields, status, message and login. Resume/cancel a waiting entry by its id.
 * An automatic round can temporarily park a waiting manual batch (state.waitingBatch) or single
 * task (state.waitingTask). Its original state is restored after the round (state.lastAutomaticBatch).
 * State {status, task, login, message, version, autoTrack, startupSync, eligible, accounts, schedule}.
 * status: idle|running|awaiting_login|done|partial|failed|cancelled. task: null or
 * {id,mode,platform,account,workIds,automatic,report,startedAt,updatedAt}.
 * login: null or {taskSpaceId,pageLabel,platform,account}. eligible: [{workId,title,platformTitle,platform,account,publishedAt}].
 * accounts: [{platform,account,capturedAt,complete,lastFullAt,items:[{id,url,title,workId|null,metrics,publishedAt}]}].
 * schedule: [{workId,platform,account,nextAt,lastAttemptAt,needsLogin}]. Timestamps are Beijing local time.
 * Full rounds also read account follower totals. An entry with mode:'followers' has no work targets.
 * Optional reply.followerChanges and catalog.followerChanges contain daily account observations
 * {platform,account,date,gained,lost,net,source,capturedAt}. Missing counts are null. Net is native only.
 * report.followerChanges counts changed days independently of report.followerSnapshots.
 * report.followerSnapshots counts inserted/updated daily account observations. report.followerError is a reader reason.
 * catalog.followerSnapshots contains {platform,account,date,total,capturedAt,source,approximate?}; date is the Beijing
 * statistical day and capturedAt is the actual UTC ISO observation time, including for historical chart points.
 * Account mode supports bilibili/douyin/xhs. Empty eligible.account requires operator input.
 * Registered observations are in catalog.snapshots, newest first. Account-only items stay in accounts.
 * New tasks pin accountBinding(platform,account,accountIdentity?) once; retries/resumes never consult the live binding registry.
 * Bound tasks/refs use binding.account; sourceAccount records the catalog label and observedAccount the actual reader name.
 * Bound reader jobs carry the immutable version-1 accountBinding snapshot and route only to its Profile.
 * Reader success may include accountId. A verified native account ID is pinned per (platform,account).
 * report is null until completion, then {observed,matched,snapshots,unmatched,complete,skipped,metricCoverage}.
 * metricCoverage counts inserted work snapshots with a finite value per metric across all windows, including zero.
 * Snapshots and inventory items preserve row.metricGroups with separate source, window, metrics and units.
 * accounts[].items carry original metrics and units. A partial read after a full read is in accounts[].partial.
 * accounts[].schedule is null until a manual full inventory enrolls that account, then {lastAttemptAt,nextAt,needsLogin}.
 * accounts[].history contains newest-first Beijing daily summaries {date,capturedAt,workCount,metrics?,units?} from full lists.
 * Full account inventories without platform totals expose 作品合计… for additive counts available in every row.
 * Both the inventory and daily summary carry units and approximateMetrics. Partial inventories only expose reported totals.
 * strategy: smart (default, Beijing due dates), full (each launch), off (manual only).
 * Explicit legacy switch requests retain their older tracking semantics.
 * Cancel applies to a task waiting for login.
 * HTTP 400 invalid selection/input, 409 conflicting activity or stale continuation. Errors carry {error}.
 */
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { liveStates, catalogPlatforms as platforms } from './catalog.mjs'
import { basePlatform, contentKind } from './content-key.mjs'
import { validAccountIdentity } from './account-bindings.mjs'
import { beijingDay, createFollowerStore } from './follower-store.mjs'
import { publishMaterial } from './publish-material.mjs'
import { readerReason, temporaryReaderReasons } from './scripts/traffic-reader-errors.mjs'
import { createCadence } from './traffic-cadence.mjs'
import { app } from './runtime-paths.mjs'

const executeFile = promisify(execFile)
const sweepPlatforms = new Set(['bilibili', 'douyin', 'xhs', 'douyin__image_set', 'xhs__image_set'])
const mixedPlatforms = new Set(platforms.filter(p => p.basePlatform).map(p => p.basePlatform))
const followerPlatforms = new Set(['douyin', 'xhs', 'bilibili', 'channels', 'wechat', 'youtube', 'zhihu'])
const platformIds = new Set(platforms.map(p => p.id))
const mediaPlatforms = [...platformIds].filter(id => id !== 'stickers')
const hour = 3_600_000
const day = 24 * hour
const leaseMs = 10 * 60_000
const failureLabels = {
  browser_error: '浏览器读取失败，未提供可核验的具体原因。', browser_timeout: '浏览器读取超时。',
  browser_disconnected: '浏览器连接中断。', browser_context_lost: '页面导航导致读取上下文失效。',
  permission_denied: '平台或浏览器拒绝访问。', account_mismatch: '平台账号不符。', account_changed: '平台账号已切换。',
  profile_unavailable: '原登录环境不可用。', profile_mismatch: '浏览器空间的登录环境与任务绑定不符。',
  profile_unverified: '无法核实浏览器空间的登录环境。', space_unavailable: '原浏览器空间不可用。',
  login_required: '需要登录。', reader_unavailable: '本机读取脚本不可用。', unverified_result: '平台未返回可核验的数据。',
  account_unverified: '无法核验登录账号。', work_owner_mismatch: '平台作品与当前账号不符。',
  list_unverified: '无法核验平台作品列表。', unreadable_metrics: '平台指标格式无效。',
  invalid_follower_observation: '粉丝读数未通过校验。', login_handoff_failed: '登录窗口交接失败，请手动重试。',
  lease_expired: '读取任务超时，原读取结果已失效。',
}
class ObservationError extends Error {
  constructor(message, reason = 'unverified_result') { super(message); this.reason = reason }
}
const attemptsOf = t => t.attempts ?? Number(Boolean(t.startedAt || ['running', 'done', 'failed', 'awaiting_login', 'cancelled'].includes(t.status)))
function latestFailure(t) {
  if (t.lastFailure || t.status !== 'failed') return t.lastFailure ?? null
  const reason = readerReason(t.message)
  const message = Object.hasOwn(failureLabels, t.message) ? failureLabels[t.message] : t.message
  return { reason, message, at: t.updatedAt ?? t.startedAt ?? null }
}

const text = value => typeof value === 'string' ? value.trim() : ''
const validAccount = value => typeof value === 'string' && value.length <= 128 && text(value) && !/[\u0000-\u001f\u007f]/u.test(value)
const composite = (...fields) => JSON.stringify(fields)
const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const payload = row => row && JSON.parse(row.payload)
const error = (message, errorStatus = 400) => ({ error: message, errorStatus })

// Treat all offset-free catalog dates as Beijing wall time, regardless of the server timezone.
function instant(value) {
  const match = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d)(?::(\d\d)(\.\d{1,3})?)?)?(?:\s*(Z|[+-]\d\d:\d\d))?$/.exec(text(value))
  if (!match) return NaN
  const wall = `${match[1]}T${match[2] || '00:00'}:${match[3] || '00'}`
  const utc = Date.parse(wall + 'Z')
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 19) !== wall) return NaN
  return Date.parse(wall + (match[4] || '') + (match[5] || '+08:00'))
}
function trackingWindow(item) {
  const start = instant(item.publishedAt)
  return { start, end: start + (item.platform === 'stickers' ? 30 : 7) * day }
}
function beijing(ms) { return new Date(ms + 8 * hour).toISOString().replace('T', ' ').slice(0, 23) }
function displayTime(value) {
  const ms = instant(value)
  if (!Number.isFinite(ms)) return null
  const precision = text(value).length === 10 ? 10 : /:\d\d:\d\d\.\d/.test(value) ? 23 : /:\d\d:\d\d/.test(value) ? 19 : 16
  return beijing(ms).slice(0, precision)
}

async function readPlatform(job) {
  const dir = await mkdtemp(join(tmpdir(), 'creator-traffic-'))
  try {
    const path = join(dir, 'job.json')
    await writeFile(path, JSON.stringify(job), { mode: 0o600, flag: 'wx' })
    const script = pathToFileURL(join(app, 'scripts', 'traffic-platform.mjs'))
    script.searchParams.set('job', path)
    const specifier = script.href.replaceAll("'", '%27').replaceAll('$', '%24')
    const { stdout, stderr } = await executeFile(process.platform === 'win32' ? 'ego-browser.exe' : 'ego-browser',
      ['nodejs', '-e', `await import('${specifier}')`], { timeout: 240_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true })
      .catch(e => { throw Error(e.killed && e.signal && typeof e.code !== 'string' ? 'browser_timeout' : readerReason(e)) })
    const prefix = 'TRAFFIC_PLATFORM_JSON='
    const lines = [stdout, stderr].flatMap(s => s.split(/\r?\n/)).filter(s => s.startsWith(prefix))
    if (lines.length !== 1) throw Error('unverified_result')
    try { return JSON.parse(lines[0].slice(prefix.length)) } catch { throw Error('unverified_result') }
  } finally { await rm(dir, { recursive: true, force: true }) }
}

// Recognize work permalinks only. Shared dashboard URLs and tracking parameters cannot identify a work.
function linkId(key, value) {
  const platform = basePlatform(key)
  let url
  try { url = new URL(value) } catch { return '' }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return ''
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const path = url.pathname.replace(/\/$/, '')
  const patterns = {
    douyin: ['douyin.com', /^\/(?:video|note)\/(\d+)$/],
    xhs: ['xiaohongshu.com', /^\/(?:explore|discovery\/item)\/([a-zA-Z0-9]+)$/],
    bilibili: ['bilibili.com', /^\/video\/(BV[\w]+|av\d+)$/],
    kuaishou: ['kuaishou.com', /^\/short-video\/([\w-]+)$/],
    zhihu: ['zhihu.com', /^\/(?:zvideo|video)\/(\d+)$/],
    channels: ['channels.weixin.qq.com', /^\/platform\/post\/detail\/([\w-]+)$/],
    stickers: ['sticker.weixin.qq.com', /^\/album\/([\w-]+)$/],
  }
  if (platform === 'youtube') {
    const id = host === 'youtu.be' ? path.slice(1) : host === 'youtube.com' && path === '/watch' ? url.searchParams.get('v') : host === 'youtube.com' ? path.match(/^\/shorts\/([\w-]+)$/)?.[1] : ''
    return /^[\w-]{11}$/.test(id || '') ? id : ''
  }
  const rule = patterns[platform]
  return rule && rule[0] === host ? path.match(rule[1])?.[1] || '' : ''
}
function articleKey(value) {
  let url
  try { url = new URL(value) } catch { return '' }
  if (url.origin !== 'https://mp.weixin.qq.com' || url.username || url.password) return ''
  if (/^\/s\/[\w-]{1,200}$/.test(url.pathname)) return url.pathname
  if (url.pathname !== '/s') return ''
  const keys = [['__biz', /^[\w+/=-]{1,128}$/], ['mid', /^\d{1,24}$/], ['idx', /^\d{1,8}$/]]
  const identity = new URLSearchParams()
  for (const [key, pattern] of keys) {
    const values = url.searchParams.getAll(key)
    if (values.length !== 1 || !pattern.test(values[0])) return ''
    identity.set(key, values[0])
  }
  return '/s?' + identity.toString()
}
const identifier = value => typeof value === 'string' && value.length <= 256 ? value.trim() : Number.isSafeInteger(value) ? String(value) : ''
const signature = body => text(body).replace(/\s+/gu, '').slice(0, 36)

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const label = (value, limit) => typeof value === 'string' && value.length <= limit && text(value) && !/[\u0000-\u001f\u007f]/u.test(value)
const sameIdentity = (a, b) => Boolean(a && b && a.nativeType === b.nativeType && a.nativeId === b.nativeId)
function verifiedIdentity(platform, value) {
  return validAccountIdentity(basePlatform(platform), value) && label(value.profileId, 256)
    ? { nativeType: value.nativeType, nativeId: value.nativeId, profileId: value.profileId } : undefined
}

function detailGroups(groups) {
  if (!Array.isArray(groups) || groups.length > 64) return []
  return groups.flatMap(g => {
    if (!label(g?.source, 160) || !label(g.window, 160) || !record(g.metrics) || !record(g.units)) return []
    const fields = Object.entries(g.metrics)
    if (fields.length > 128) return []
    const valid = fields.filter(([name, value]) => label(name, 128) && Object.hasOwn(g.units, name) && label(g.units[name], 32) &&
      (value === null || (Number.isFinite(value) && value >= 0 && (g.units[name] !== '%' || value <= 100))))
    if (!valid.length) return []
    const keys = valid.map(([name]) => name)
    return [{ source: g.source, window: g.window, metrics: Object.fromEntries(valid), units: Object.fromEntries(keys.map(k => [k, g.units[k]])),
      approximateMetrics: keys.filter(k => Array.isArray(g.approximateMetrics) && g.approximateMetrics.includes(k)), ...(label(g.reason, 80) && { reason: g.reason }) }]
  })
}
function metricFields(row, includeGroups = false) {
  if (row.metrics != null && !record(row.metrics)) return null
  const entries = Object.entries(row.metrics ?? {})
  if (entries.some(([k, v]) => !k.trim() || (v !== null && !Number.isFinite(v)))) return null
  const metricGroups = includeGroups ? detailGroups(row.metricGroups) : []
  if (!entries.length && !metricGroups.length) return null
  const metrics = Object.fromEntries(entries)
  const units = Object.fromEntries(Object.entries(row.units || {}).filter(([k, v]) => Object.hasOwn(metrics, k) && typeof v === 'string'))
  const approximateMetrics = Array.isArray(row.approximateMetrics) ? row.approximateMetrics.filter(k => Object.hasOwn(metrics, k)) : []
  return { metrics, units, ...(approximateMetrics.length && { approximateMetrics }), ...(metricGroups.length && { metricGroups }) }
}
function measuredNames(fields) {
  const names = new Set()
  if (fields) for (const group of [fields, ...(fields.metricGroups ?? [])]) {
    for (const [name, value] of Object.entries(group.metrics)) if (Number.isFinite(value)) names.add(name)
  }
  return names
}

const accountCounts = new Set(['观看数', '播放次数', '观看次数', '点赞数', '评论数', '收藏数', '分享数', '投币数', '弹幕数'])
function inventoryTotals(items) {
  if (!items.length) return null
  const ids = items.map(i => i.id).filter(Boolean)
  if (new Set(ids).size !== ids.length) return null
  const metrics = {}, units = {}, approximateMetrics = []
  for (const name of Object.keys(items[0].metrics)) {
    if (!accountCounts.has(name)) continue
    const unit = items[0].units[name]
    if (!items.every(i => Number.isSafeInteger(i.metrics[name]) && i.metrics[name] >= 0 && i.units[name] === unit)) continue
    const total = items.reduce((sum, i) => sum + i.metrics[name], 0)
    if (!Number.isSafeInteger(total)) continue
    const label = '作品合计' + name
    metrics[label] = total
    if (unit !== undefined) units[label] = unit
    if (items.some(i => i.approximateMetrics?.includes(name))) approximateMetrics.push(label)
  }
  return Object.keys(metrics).length ? { metrics, units, ...(approximateMetrics.length && { approximateMetrics }) } : null
}

// A work can have both a native ID and a confirmed article URL. Index all eligible candidates,
// including unselected works, so narrowing the manual selection cannot resolve a real collision.
function matchRows(all, rows, task, complete, skippedIds) {
  const byId = Map.groupBy(all.filter(i => i.id), i => i.id)
  const byTitle = Map.groupBy(all, i => i.platformTitle.replace(/\s+/gu, ' ').trim())
  const byArticle = new Map()
  for (const item of all) for (const key of new Set(item.articles)) {
    if (!byArticle.has(key)) byArticle.set(key, [])
    byArticle.get(key).push(item)
  }
  const selected = new Map(task.targets.map(t => [t.workId, t]))
  const strong = new Map(), uses = new Map(), remoteKeys = new Map()
  const remoteTitles = Map.groupBy(rows, r => r.title)
  for (const row of rows) {
    const candidates = new Set([...(byId.get(row.id) || []), ...(byArticle.get(row.article) || [])])
    strong.set(row, [...candidates])
    for (const i of candidates) uses.set(i.workId, (uses.get(i.workId) || 0) + 1)
    for (const key of [row.id, row.article].filter(Boolean)) remoteKeys.set(key, (remoteKeys.get(key) || 0) + 1)
  }
  const proposals = new Map()
  for (const row of rows) {
    if (row.invalid || remoteKeys.get(row.id) > 1 || remoteKeys.get(row.article) > 1) continue
    let candidates = strong.get(row), match = byId.has(row.id) ? 'id' : 'url'
    const exact = candidates.length > 0
    if (!exact && complete && !row.requireNative) {
      if (task.platform === 'channels') {
        candidates = all.filter(i => i.signature.length >= 12 && row.body.startsWith(i.signature))
        match = 'body_prefix'
      } else {
        candidates = row.title && remoteTitles.get(row.title).length === 1 ? byTitle.get(row.title) || [] : []
        match = 'exact_title'
      }
    }
    if (candidates.length !== 1) continue
    const item = candidates[0], original = selected.get(item.workId)
    if (!original || skippedIds.has(item.workId) || original.account !== item.account || original.revision !== item.revision || item.conflict ||
        (item.id && row.id && item.id !== row.id) || (row.raw.workId && row.raw.workId !== item.workId)) continue
    // Message query keys are comparable to other query keys, short links to other short links.
    if (row.article && item.articles.some(key => key.startsWith('/s?') === row.article.startsWith('/s?') && key !== row.article)) continue
    if (exact && uses.get(item.workId) !== 1) continue
    if (!exact && (uses.has(item.workId) || (task.contentType && (item.id || item.articles.length)) || (!item.account && task.mode === 'account'))) continue
    if (match === 'exact_title' && row.title !== item.platformTitle) continue
    if (match === 'body_prefix' && rows.filter(r => r.body.startsWith(item.signature)).length !== 1) continue
    proposals.set(row, { item, match })
  }
  return proposals
}

// Chart series may arrive separately. A delayed response can fill a missing
// metric without replacing a newer observation of another series on that day.
function createFollowerChangeStore(db) {
  const validDate = date => typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
  const timestamp = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/
  db.exec(`CREATE TABLE IF NOT EXISTS traffic_follower_changes (
    platform TEXT NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL,
    metric TEXT NOT NULL CHECK(metric IN ('gained','lost','net')), value INTEGER NOT NULL,
    source TEXT NOT NULL, captured_at TEXT NOT NULL,
    PRIMARY KEY(platform,account,date,metric))`)
  const upsert = db.prepare(`INSERT INTO traffic_follower_changes
    (platform,account,date,metric,value,source,captured_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(platform,account,date,metric) DO UPDATE SET value=excluded.value,
      source=excluded.source, captured_at=excluded.captured_at
    WHERE excluded.captured_at > captured_at`)
  const rows = db.prepare(`SELECT platform,account,date,metric,value,source,captured_at AS capturedAt
    FROM traffic_follower_changes ORDER BY date DESC,platform,account,captured_at DESC,metric`)
  return {
    // Runs inside the sync transaction after account verification.
    save(platform, account, points) {
      const changed = new Set()
      let accepted = false
      for (const p of points) {
        if (p?.platform !== platform || p.account !== account || !validDate(p.date) ||
            typeof p.source !== 'string' || !p.source || p.source.length > 512 || p.source.trim() !== p.source || /[\x00-\x1f\x7f]/.test(p.source) ||
            typeof p.capturedAt !== 'string' || !timestamp.test(p.capturedAt) || !validDate(p.capturedAt.slice(0, 10))) continue
        const ms = Date.parse(p.capturedAt)
        if (!Number.isFinite(ms) || p.date > beijingDay(ms)) continue
        const capturedAt = new Date(ms).toISOString()
        for (const metric of ['gained', 'lost', 'net']) {
          const value = p[metric]
          if (!Number.isSafeInteger(value) || (metric !== 'net' && value < 0)) continue
          accepted = true
          if (upsert.run(platform, account, p.date, metric, value, p.source, capturedAt).changes) changed.add(p.date)
        }
      }
      return { accepted, changed: changed.size }
    },
    list() {
      // A merged day exposes the newest contributing observation's provenance.
      const days = []
      for (const { platform, account, date, metric, value, source, capturedAt } of rows.iterate()) {
        const last = days.at(-1)
        if (!last || last.date !== date || last.platform !== platform || last.account !== account) {
          days.push({ platform, account, date, gained: null, lost: null, net: null, source, capturedAt })
        }
        days.at(-1)[metric] = value
      }
      return days
    },
  }
}

export function createTrafficSync({ db, catalog, accountBinding = () => null, probe = readPlatform, now = Date.now, allowStartup = false, refreshComments, registry = () => [] }) {
  const followerStore = createFollowerStore(db)
  const changeStore = createFollowerChangeStore(db)
  db.exec(`CREATE TABLE IF NOT EXISTS traffic_follower_attempts(platform TEXT,account TEXT,day TEXT NOT NULL,PRIMARY KEY(platform,account));
    CREATE TABLE IF NOT EXISTS traffic_follower_ids(platform TEXT,account TEXT,native_id TEXT NOT NULL,PRIMARY KEY(platform,account));
    CREATE TABLE IF NOT EXISTS traffic_state(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS traffic_bindings(work TEXT,platform TEXT,account TEXT,payload TEXT NOT NULL,PRIMARY KEY(work,platform));
    CREATE TABLE IF NOT EXISTS traffic_snapshots(work TEXT,platform TEXT,account TEXT,captured INTEGER,payload TEXT NOT NULL,PRIMARY KEY(work,platform,account,captured));
    CREATE TABLE IF NOT EXISTS traffic_account_ids(platform TEXT,account TEXT,native_id TEXT NOT NULL,PRIMARY KEY(platform,account));
    CREATE TABLE IF NOT EXISTS traffic_accounts(platform TEXT,account TEXT,payload TEXT NOT NULL,PRIMARY KEY(platform,account));
    CREATE TABLE IF NOT EXISTS traffic_attempts(work TEXT,platform TEXT,account TEXT,release TEXT,attempt INTEGER,
      PRIMARY KEY(work,platform,account,release));
    CREATE TABLE IF NOT EXISTS traffic_account_schedule(platform TEXT,account TEXT,attempt INTEGER NOT NULL,PRIMARY KEY(platform,account));
    CREATE TABLE IF NOT EXISTS traffic_account_days(platform TEXT,account TEXT,day TEXT,captured INTEGER,summary TEXT NOT NULL,items TEXT NOT NULL,
      PRIMARY KEY(platform,account,day));
    CREATE TABLE IF NOT EXISTS traffic_login_blocks(platform TEXT,account TEXT,PRIMARY KEY(platform,account));`)
  const cadence = createCadence(db, instant, followerPlatforms)
  const followerId = db.prepare('SELECT native_id FROM traffic_follower_ids WHERE platform=? AND account=?')
  const pinFollowerId = db.prepare('INSERT OR IGNORE INTO traffic_follower_ids VALUES(?,?,?)')
  const followerAccounts = db.prepare(`SELECT platform,account FROM traffic_follower_days
    UNION SELECT platform,account FROM traffic_follower_changes ORDER BY platform,account`)
  const followerAttempt = db.prepare('SELECT day FROM traffic_follower_attempts WHERE platform=? AND account=?')
  const markFollowerAttempt = db.prepare('INSERT OR REPLACE INTO traffic_follower_attempts VALUES(?,?,?)')
  const stateRow = db.prepare('SELECT payload FROM traffic_state WHERE id=1')
  const writeState = db.prepare('INSERT OR REPLACE INTO traffic_state VALUES(1,?)')
  const bindings = db.prepare('SELECT payload FROM traffic_bindings')
  const saveBinding = db.prepare('INSERT OR REPLACE INTO traffic_bindings VALUES(?,?,?,?)')
  const observations = db.prepare('SELECT payload FROM traffic_snapshots ORDER BY captured DESC')
  const saveObservation = db.prepare('INSERT OR IGNORE INTO traffic_snapshots VALUES(?,?,?,?,?)')
  const accounts = db.prepare('SELECT payload FROM traffic_accounts ORDER BY platform,account')
  const knownAccounts = db.prepare(`SELECT platform,account FROM traffic_accounts UNION SELECT platform,account FROM traffic_account_ids
    UNION SELECT platform,account FROM traffic_bindings UNION SELECT platform,account FROM traffic_account_schedule ORDER BY platform,account`)
  const accountIdRow = db.prepare('SELECT native_id FROM traffic_account_ids WHERE platform=? AND account=?')
  const pinAccountId = db.prepare('INSERT OR IGNORE INTO traffic_account_ids VALUES(?,?,?)')
  const accountRow = db.prepare('SELECT payload FROM traffic_accounts WHERE platform=? AND account=?')
  const saveAccount = db.prepare('INSERT OR REPLACE INTO traffic_accounts VALUES(?,?,?)')
  const attempts = db.prepare('SELECT * FROM traffic_attempts')
  const saveAttempt = db.prepare('INSERT OR REPLACE INTO traffic_attempts(work,platform,account,release,attempt) VALUES(?,?,?,?,?)')
  const enrolled = db.prepare('SELECT * FROM traffic_account_schedule ORDER BY attempt,platform,account')
  const enrollAccount = db.prepare('INSERT OR IGNORE INTO traffic_account_schedule VALUES(?,?,?)')
  const attemptAccount = db.prepare('UPDATE traffic_account_schedule SET attempt=? WHERE platform=? AND account=?')
  const daySummaries = db.prepare('SELECT platform,account,summary FROM traffic_account_days ORDER BY day DESC')
  const saveDay = db.prepare(`INSERT INTO traffic_account_days VALUES(?,?,?,?,?,?) ON CONFLICT(platform,account,day)
    DO UPDATE SET captured=excluded.captured,summary=excluded.summary,items=excluded.items WHERE excluded.captured>=traffic_account_days.captured`)
  const blocks = db.prepare('SELECT * FROM traffic_login_blocks')
  const blockedAccount = db.prepare('SELECT 1 FROM traffic_login_blocks WHERE platform=? AND account=?')
  const block = db.prepare('INSERT OR IGNORE INTO traffic_login_blocks VALUES(?,?)')
  const unblock = db.prepare('DELETE FROM traffic_login_blocks WHERE platform=? AND account=?')
  let stopped = false, inFlight = false, timer, deferredStartup
  function batchStatus(entries) {
    const statuses = new Set(entries.map(t => t.status))
    if (statuses.has('running') || statuses.has('queued')) return 'running'
    if (statuses.has('awaiting_login')) return 'awaiting_login'
    if (statuses.has('failed')) return statuses.has('done') || statuses.has('cancelled') ? 'partial' : 'failed'
    if (statuses.has('cancelled')) return statuses.has('done') ? 'partial' : 'cancelled'
    return 'done'
  }

  // Old versions stored media and sticker tasks in one batch. Project both views on
  // read, keeping IDs, frozen targets, browser bindings and claims intact. Persist the
  // split only as part of the next ordinary state write under the SQLite lock.
  function legacyScope(source, albums) {
    const belongs = t => (t.platform === 'stickers') === albums
    function partition(batch) {
      if (!batch) return null
      const entries = batch.entries.filter(belongs)
      if (!entries.length) return null
      if (entries.length === batch.entries.length) return batch
      const part = { ...batch, entries, status: batchStatus(entries) }
      if (!entries.some(t => t.id === part.focusId)) delete part.focusId
      if (albums) delete part.accounts
      return part
    }
    function current(value) {
      const batch = partition(value.batch)
      if (batch) return { batch, task: null, status: batch.status, login: null, message: focused({ batch })?.message || '' }
      if (!value.batch && value.task && belongs(value.task)) {
        const t = value.task
        return { batch: null, task: t, status: value.status, login: value.login ?? t.login, message: value.message ?? t.message }
      }
      return null
    }
    const s = albums ? { version: source.version } : { ...source }
    delete s.waiting
    s.lastAutomaticBatch = partition(source.lastAutomaticBatch)
    const active = current(source)
    const waiting = source.waiting && current(source.waiting)
    if (waiting && !['running','awaiting_login'].includes(active?.status)) {
      if (active?.batch) s.lastAutomaticBatch = active.batch
      Object.assign(s, waiting)
    } else {
      Object.assign(s, active ?? { batch: null, task: null, status: 'idle', login: null, message: '' })
      if (waiting) s.waiting = waiting
    }
    return s
  }

  function scopes() {
    let { stickerTraffic, ...media } = payload(stateRow.get()) ?? { status: 'idle', task: null, login: null, message: '', version: '0', autoTrack: false }
    media.startupSync ??= true
    media.strategy ??= media.startupSync || media.autoTrack ? 'smart' : 'off'
    for (const value of [media, media.waiting]) {
      if (value?.task && !value.batch && !value.task.status) Object.assign(value.task, { status: value.status, message: value.message, login: value.login })
    }
    if (!stickerTraffic) {
      const hasAlbums = [media, media.waiting].some(v => v?.task?.platform === 'stickers') ||
        [media.batch, media.waiting?.batch, media.lastAutomaticBatch].some(b => b?.entries.some(t => t.platform === 'stickers'))
      stickerTraffic = hasAlbums ? legacyScope(media, true) : { status: 'idle', version: '0', task: null, batch: null, login: null, message: '' }
      if (hasAlbums) media = legacyScope(media, false)
    }
    return { media, albums: stickerTraffic }
  }

  function session(albums, both = scopes()) {
    const state = albums ? both.albums : both.media
    return { state, other: albums ? both.media : both.albums, save() {
      state.version = randomUUID()
      writeState.run(JSON.stringify({ ...both.media, stickerTraffic: both.albums }))
    } }
  }
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  function inventory(works = catalog().data.works) {
    const known = new Map(bindings.all().map(payload).map(b => [composite(b.workId, b.platform), b]))
    return works.flatMap(work => Object.entries(work.channels).flatMap(([platform, c]) => {
      if (!platformIds.has(platform) || !liveStates.includes(c.status) || (c.contentType && c.contentType !== contentKind(platform))) return []
      const material = publishMaterial(work, c)
      const title = text(work.title), platformTitle = text(c.platformTitle) || text(c.title) || material.title
      const account = text(c.account) || text(c.configuredAccount)
      const accountIdentity = verifiedIdentity(platform, c.accountIdentity)
      const configuredAccount = text(c.configuredAccount)
      const url = text(c.url), id = identifier(c.platformWorkId) || linkId(platform, url)
      const publishedAt = displayTime(c.publishedAt)
      const revision = digest([title, platformTitle, work.series, id, url, publishedAt, material.body])
      // Keep the full revision for in-flight reads. A completed native binding
      // survives a title-only edit, never a different edition, body, URL or time.
      const bindingRevision = digest([work.series,id,url,publishedAt,material.body,c.submittedMaterialKey || c.materialKey || ''])
      const b = known.get(composite(work.id, platform))
      const legacyRevision = digest([title,material.title,work.series,id,url,publishedAt,material.body])
      const compatible = b?.bindingRevision ? b.bindingRevision === bindingRevision :
        b?.revision === revision || b?.revision === legacyRevision
      const pinnedIdentity = accountIdentity && b && accountIdRow.get(basePlatform(platform), b.account)?.native_id === accountIdentity.nativeId
      const bound = b && compatible && (b.revision === revision || b.id && account) && (!account || account === b.account || account === b.sourceAccount || sameIdentity(accountIdentity, b.accountIdentity) || pinnedIdentity) ? b : null
      const names = new Set(bound ? [bound.account, bound.sourceAccount, ...(bound.sourceAccounts ?? []), ...(pinnedIdentity || sameIdentity(accountIdentity, bound.accountIdentity) ? [account] : [])] : [])
      const wrongLink = basePlatform(platform) === 'douyin' && linkId(platform, url) && (platform !== 'douyin' || c.contentType || work.channels.douyin__image_set) &&
        (new URL(url).pathname.startsWith('/note/') !== (contentKind(platform) === 'image_set'))
      const idConflict = Boolean(wrongLink || (id && linkId(platform, url) && id !== linkId(platform, url)))
      return [{ workId: work.id, series: work.series, platform, title, platformTitle, publishedAt, account: account || bound?.account || '',
        configuredAccount, ...(accountIdentity && { accountIdentity }), ...(bound?.sourceAccounts && { sourceAccounts: bound.sourceAccounts }), idConflict,
        boundAccount: bound?.account, conflict: Boolean((account && configuredAccount && account !== configuredAccount && !(names.has(account) && names.has(configuredAccount))) || idConflict),
        body: material.body, signature: platform === 'channels' ? signature(material.body) : '',
        id: id || bound?.id || '', url: url || bound?.url || '', revision, bindingRevision,
        articles: basePlatform(platform) === 'wechat' ? [articleKey(url), articleKey(bound?.url)].filter(Boolean) : [] }]
    }))
  }
  // Resolve only while planning a new round. Runtime projections use the frozen names
  // and native identity on that task, never today's registry or a page-observed nickname.
  function planningResolver() {
    const resolved = new Map()
    return (platform, account, identity) => {
      if (!validAccount(account)) return null
      platform = basePlatform(platform)
      const key = composite(platform, account, identity)
      if (!resolved.has(key)) {
        const binding = accountBinding(platform, account, identity)
        resolved.set(key, binding == null ? null : structuredClone(binding))
      }
      return resolved.get(key)
    }
  }
  function plannedItems(items, resolve) {
    return items.map(i => {
      const binding = resolve(i.platform, i.account, i.accountIdentity)
      const account = binding?.account ?? i.account
      const configured = i.configuredAccount === i.account ? binding : resolve(i.platform, i.configuredAccount)
      const configuredAccount = configured?.account ?? i.configuredAccount
      const sources = [i.account, ...(configuredAccount === account ? [i.configuredAccount] : [])].filter(Boolean)
      return { ...i, account, sourceAccount: i.account, sourceAccounts: sources, accountBinding: binding,
        conflict: Boolean(i.idConflict || (i.accountIdentity && binding && !sameIdentity(i.accountIdentity, binding)) ||
          (account && configuredAccount && account !== configuredAccount)) }
    })
  }
  function plannedAccount(platform, source, items, resolve) {
    const names = new Set(items.filter(i => i.platform === platform && !i.conflict &&
      (i.sourceAccount === source || i.account === source)).map(i => i.account).filter(Boolean))
    return names.size === 1 ? [...names][0] : resolve(platform, source)?.account ?? source
  }
  function taskItems(task, items) {
    if (!task.accountBinding || !task.sourceAccounts) return items
    const sources = new Set(task.sourceAccounts)
    return items.map(i => {
      const inferred = !i.account && task.targets.some(ref => ref.workId === i.workId && !ref.account)
      const related = inferred || sources.has(i.account) || (!i.account && sources.has(i.candidate)) || sameIdentity(i.accountIdentity, task.accountBinding)
      const identityConflict = i.accountIdentity && !sameIdentity(i.accountIdentity, task.accountBinding)
      if (!related) return i
      return { ...i, sourceAccount: i.account, account: i.account ? task.account : '', candidate: task.account,
        conflict: Boolean(i.idConflict || identityConflict || (i.configuredAccount && !sources.has(i.configuredAccount))) }
    })
  }
  // A candidate only selects the account to query. Keep the catalog account and revision on the
  // target so applyReply still has to verify the reader identity and match the original work.
  function candidates(items, accountHints = [], resolve) {
    const bySeries = new Map(), byPlatform = new Map()
    function add(map, key, account) {
      if (!map.has(key)) map.set(key, new Set())
      map.get(key).add(account)
    }
    for (const { platform, account } of [...knownAccounts.all(), ...accountHints]) {
      add(byPlatform, basePlatform(platform), resolve ? plannedAccount(platform, account, items, resolve) : account)
    }
    for (const i of items) if (!i.conflict && validAccount(i.account)) {
      add(byPlatform, basePlatform(i.platform), i.account)
      if (i.series) add(bySeries, composite(basePlatform(i.platform), i.series), i.account)
    }
    for (const i of items) {
      const names = bySeries.get(composite(basePlatform(i.platform), i.series)) ?? byPlatform.get(basePlatform(i.platform))
      i.candidate = i.account || (names?.size === 1 ? [...names][0] : '')
    }
    return items
  }
  function schedule(items) {
    const previous = new Map(attempts.all().map(a => [composite(a.work, a.platform, a.account, a.release), a]))
    const blocked = new Set(blocks.all().map(b => composite(b.platform, b.account)))
    const current = now()
    return items.filter(i => validAccount(i.candidate) && !i.conflict).flatMap(i => {
      const account = i.candidate
      const { start, end } = trackingWindow(i)
      if (!(start <= current && current < end)) return []
      const a = [account, i.sourceAccount, ...(i.sourceAccounts ?? [])].filter(Boolean)
        .map(name => previous.get(composite(i.workId, i.platform, name, i.publishedAt))).filter(Boolean)
        .sort((a, b) => b.attempt - a.attempt)[0]
      const next = a ? a.attempt + (a.attempt < start + 72 * hour ? 6 * hour : day) : start
      const needsLogin = blocked.has(composite(basePlatform(i.platform), account))
      return [{ workId: i.workId, platform: i.platform, account, nextAt: needsLogin || next >= end ? null : beijing(next),
        lastAttemptAt: a ? beijing(a.attempt) : null, needsLogin }]
    }).sort((a, b) => (a.nextAt || '~').localeCompare(b.nextAt || '~'))
  }
  function accountSchedule() {
    const blocked = new Set(blocks.all().map(b => composite(b.platform, b.account)))
    return enrolled.all().map(({ platform, account, attempt }) => {
      const needsLogin = blocked.has(composite(basePlatform(platform), account))
      return { platform, account, needsLogin, nextAt: needsLogin ? null : beijing(attempt + day), lastAttemptAt: beijing(attempt) }
    })
  }
  function accountViews() {
    const scheduled = new Map(accountSchedule().map(a => [composite(a.platform, a.account), a]))
    const histories = new Map()
    for (const row of daySummaries.all()) {
      const key = composite(row.platform, row.account)
      if (!histories.has(key)) histories.set(key, [])
      histories.get(key).push(JSON.parse(row.summary))
    }
    return accounts.all().map(payload).map(a => {
      const key = composite(a.platform, a.account)
      return { ...a, schedule: scheduled.get(key) ?? null, history: histories.get(key) ?? [] }
    })
  }
  function taskView(t, batch) {
    if (!t) return null
    const { targets, lease, claim, retryUsed, manualRetry, afterComments, ...view } = t
    return { ...view, workIds: targets.map(i => i.workId), attempts: attemptsOf(t), autoRetries: t.autoRetries ?? 0,
      lastFailure: latestFailure(t), canRetry: Boolean(batch && t.batchId === batch.id && t.status === 'failed' && batch.status !== 'running') }
  }
  function batchView(batch, current = false) {
    return batch ? { ...batch, entries: batch.entries.map(t => taskView(t, current && batch)) } : null
  }
  function focused(s) {
    if (!s.batch) return s.task
    const entries = s.batch.entries
    return entries.find(t => t.status === 'running') ?? entries.find(t => t.status === 'awaiting_login') ??
      entries.find(t => t.id === s.batch.focusId) ?? entries[0]
  }
  function state(noticesOnly = false, albums = false) {
    const { state: s, other } = session(albums)
    const { status, message, version } = s
    const works = noticesOnly ? [] : catalog().data.works
    const inventoryRows = noticesOnly ? [] : inventory(works).filter(i => (i.platform === 'stickers') === albums)
    const t = focused(s), items = noticesOnly ? [] : candidates(inventoryRows).filter(i => !i.conflict && !(instant(i.publishedAt) > now()))
    let rows = []
    if (!albums && !noticesOnly && s.strategy === 'smart') {
      // Reading a schedule never resolves or replaces a task's frozen browser binding.
      const aliases = new Map(registry().map(row=>[composite(row.platform,row.account),row.canonical]))
      const resolve = (platform,name) => {
        const account = aliases.get(composite(basePlatform(platform),name))
        return account && account !== name ? {account} : null
      }
      const targets = candidates(plannedItems(inventoryRows, resolve), [], resolve)
      rows = plan({},targets,true,null,works,resolve,false,'smart',{ preview: true })
    }
    const scheduleRows = noticesOnly ? blocks.all().filter(b => (b.platform === 'stickers') === albums).map(b => ({ ...b, needsLogin:true })) : albums ? [] : schedule(items)
    return { status, strategy:albums ? 'off' : s.strategy, cadence:rows, task: taskView(t, s.batch), batch: batchView(s.batch, true),
      login: s.batch ? t?.login ?? null : s.login, message, version, autoTrack:!albums && s.autoTrack, startupSync:!albums && s.startupSync,
      busyElsewhere: other.status === 'running',
      ...(s.waiting && { waitingBatch: batchView(s.waiting.batch), waitingTask: taskView(focused(s.waiting)) }),
      ...(s.lastAutomaticBatch && { lastAutomaticBatch: batchView(s.lastAutomaticBatch) }),
      eligible: items.map(({ workId, title, platformTitle, platform, account, publishedAt }) => ({ workId, title, platformTitle, platform, account, publishedAt })),
      accounts: noticesOnly || albums ? [] : accountViews().filter(a => a.platform !== 'stickers'), schedule: scheduleRows }
  }

  function select(body, items, resolve) {
    const { mode, platform, workIds } = body
    if (mode === 'followers') {
      const account = body.account
      if (!followerPlatforms.has(platform) || !validAccount(account) || workIds !== undefined ||
          ![...followerAccounts.all(), ...registry()].some(a => a.platform === platform && a.account === account)) {
        return error('请选择已登记的粉丝账号。')
      }
      return {mode,platform,account,sourceAccount:account,targets:[]}
    }
    if (!['works', 'account'].includes(mode) || !platformIds.has(platform) || (mode === 'account' && !sweepPlatforms.has(platform))) return error('请选择支持的平台和同步方式。')
    if (workIds !== undefined && (mode !== 'works' || !Array.isArray(workIds) || !workIds.length || workIds.some(id => !text(id)))) return error('请选择有效的作品。')
    if (body.account != null && (typeof body.account !== 'string' || body.account.length > 128 || /[\u0000-\u001f\u007f]/u.test(body.account))) return error('请输入有效的平台账号。')
    const wanted = workIds && new Set(workIds)
    let targets = items.filter(i => i.platform === platform && !i.conflict && (!wanted || wanted.has(i.workId)))
    if (wanted && wanted.size !== targets.length) return error('所选作品的发布记录或账号绑定已变化，请刷新。')
    const configured = new Set(targets.map(i => i.account).filter(Boolean))
    const sourceAccount = text(body.account)
    const account = (sourceAccount && plannedAccount(platform, sourceAccount, targets, resolve)) || (configured.size === 1 && (mode === 'account' || targets.every(i => i.account)) ? [...configured][0] : '')
    if (!account) return error('请输入要核对的平台账号。')
    if (wanted && targets.some(i => i.account && i.account !== account)) return error('所选作品属于不同账号。')
    targets = targets.filter(i => !i.account || i.account === account)
    if (mode === 'works' && !targets.length) return error('此账号没有已发布或已上架的适用作品。')
    return { mode, platform, account, sourceAccount: sourceAccount || targets[0]?.sourceAccount || account, targets }
  }

  function saveFollowers(task, reply) {
    const platform = basePlatform(task.platform), { account } = task, f = reply.follower
    const points = Array.isArray(reply.followerChanges) ? reply.followerChanges : []
    if (!f && !points.length) return { followerError: reply.followerError ? readerReason(reply.followerError) : 'followers_unavailable' }
    const pinned = [accountIdRow.get(platform, account), followerId.get(platform, account)].filter(Boolean)
    const id = identifier(f ? f.accountId : reply.accountId)
    if ((f && f.account !== account) || (f?.accountId != null && !id) || (reply.accountId != null && !identifier(reply.accountId)) ||
        pinned.some(p => p.native_id !== id) || (task.accountBinding && id !== task.accountBinding.nativeId) ||
        (reply.accountId && f?.accountId && reply.accountId !== f.accountId) ||
        /account|owner|identity|profile|space/.test(reply.followerError ?? '')) return { followerError: 'account_mismatch' }
    const changes = changeStore.save(platform, account, points)
    const report = changes.accepted ? { followerChanges: changes.changed, followerSnapshots: 0 } : {}
    if (changes.accepted && id) pinFollowerId.run(platform, account, id)
    if (!f) return changes.accepted ? report : { followerError: 'invalid_follower_observation' }
    try {
      const date = beijingDay(Date.parse(f.capturedAt))
      const point = (day, row) => ({ platform, account, date: day, total: row.total, capturedAt: f.capturedAt,
        source: row.source ?? f.source, ...(row.approximate !== undefined && { approximate: row.approximate }) })
      // Import only dated totals returned by the verified reader. Missing days stay absent.
      const earliest = beijingDay(Date.parse(f.capturedAt) - 30 * 86400000)
      const history = new Map()
      for (const row of Array.isArray(f.history) ? f.history : []) {
        if (typeof row?.date !== 'string' || row.date < earliest || row.date >= date ||
            !Number.isSafeInteger(row.total) || row.total < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
            !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0,10) !== row.date) continue
        const previous = history.get(row.date)
        if (!history.has(row.date)) history.set(row.date, row)
        else if (previous?.total !== row.total) history.set(row.date, null)
      }
      const wakeAfterSave = cadence.recordFans(platform, account, f, now())
      const changed = followerStore.save([...[...history.values()].filter(Boolean).map(row => point(row.date, row)), point(date, f)])
      if (changed) wakeAfterSave?.()
      if (id && !changes.accepted) pinFollowerId.run(platform, account, id)
      return { ...report, followerSnapshots: changed }
    } catch { return { ...report, followerError: 'invalid_follower_observation' } }
  }

  function applyReply(task, reply, batch, comments) {
    const base = basePlatform(task.platform), kind = contentKind(task.platform)
    if (reply.platform !== base || (reply.contentType != null && reply.contentType !== kind) || reply.account !== task.account || !Array.isArray(reply.rows) || typeof reply.complete !== 'boolean') throw new ObservationError('平台或登录账号身份未核实。')
    const { platform, account } = task
    const accountId = identifier(reply.accountId)
    if (task.accountBinding && accountId !== task.accountBinding.nativeId) throw new ObservationError('平台账号 ID 与任务绑定不一致。', 'account_mismatch')
    const pinned = [accountIdRow.get(base, account), followerId.get(base, account)].filter(Boolean)
    if ((reply.accountId != null && !accountId) || pinned.some(p => p.native_id !== accountId)) {
      throw new ObservationError('平台账号 ID 与原绑定不一致，已保留原记录。', 'account_mismatch')
    }
    if (task.mode === 'followers') {
      const report = saveFollowers(task, reply)
      if (report.followerError && report.followerChanges == null) throw new ObservationError(report.followerError)
      return report
    }
    if (accountId) pinAccountId.run(base, account, accountId)
    const completedAt = now()
    const captured = reply.capturedAt == null ? completedAt : instant(reply.capturedAt)
    if (!Number.isFinite(captured)) throw new ObservationError('平台采集时间无效。')
    const capturedAt = beijing(captured)
    const related = taskItems(task, candidates(inventory(), batch?.accounts)).filter(i => basePlatform(i.platform) === base && (!i.account || i.account === account))
    const all = related.filter(i => i.platform === platform)
    const nativeKeys = items => new Set(items.flatMap(i => [i.id, ...i.articles]).filter(Boolean))
    const ownKeys = nativeKeys(all), otherKeys = nativeKeys(related.filter(i => i.platform !== platform))
    const currentCandidates = new Map(all.map(i => [i.workId, i.candidate]))
    const selected = new Map(task.targets.filter(t => !task.batchId || currentCandidates.get(t.workId) === account).map(t => [t.workId, t]))
    const rows = reply.rows.filter(raw => raw?.contentType == null || raw.contentType === kind).map(raw => {
      if (!raw || (raw.account != null && raw.account !== account) || (raw.platform != null && raw.platform !== base)) throw new ObservationError('平台列表包含未核实的账号记录。')
      const id = identifier(raw.id), url = text(raw.url), fromLink = linkId(platform, url)
      const fields = metricFields(raw, true)
      if (raw.metrics != null && !fields && Object.keys(raw.metrics).length) throw new ObservationError('平台指标格式有误。')
      const article = base === 'wechat' ? articleKey(url) : ''
      const linkKind = base === 'douyin' && fromLink ? (new URL(url).pathname.startsWith('/note/') ? 'image_set' : 'video') : null
      const requireNative = Boolean(task.contentType && !raw.contentType && !linkKind)
      return { raw, requireNative, linkKind, id: id || fromLink, article, url: article ? `https://mp.weixin.qq.com${article}` : fromLink ? url : '',
        invalid: Boolean(id && fromLink && id !== fromLink), title: text(raw.title), body: text(raw.body).replace(/\s+/gu, ''), fields }
    }).filter(row => {
      if (row.linkKind && row.linkKind !== kind) return false
      if (!row.requireNative) return true
      const keys = [row.id, row.article].filter(Boolean)
      return keys.some(key => ownKeys.has(key)) && !keys.some(key => otherKeys.has(key))
    })
    const skipped = Array.isArray(reply.skipped) ? reply.skipped.filter(r => selected.has(r?.workId)).map(r => ({ workId: r.workId, reason: text(r.reason) })) : []
    const skippedIds = new Set(skipped.map(r => r.workId))
    const proposals = matchRows(all, rows, { ...task, targets: [...selected.values()] }, reply.complete, skippedIds)
    const report = { observed: rows.length, matched: 0, snapshots: 0, unmatched: 0, complete: reply.complete, skipped, metricCoverage: Object.create(null) }
    const items = rows.map(row => {
      const matched = proposals.get(row)
      const workId = matched?.item.workId || null
      if (matched) {
        const { item, match } = matched
        const identity = task.accountBinding && verifiedIdentity(platform, task.accountBinding)
        const attribution = task.accountBinding && task.sourceAccounts ? { sourceAccount: item.sourceAccount ?? item.account,
          sourceAccounts: task.sourceAccounts, accountIdentity: identity, ...(validAccount(reply.observedAccount) && { observedAccount: reply.observedAccount }) } : {}
        const binding = { workId, platform, account, ...attribution, revision: item.revision, bindingRevision: item.bindingRevision, id: row.id || item.id, url: row.url || item.url }
        saveBinding.run(workId, platform, account, JSON.stringify(binding))
        report.matched++
        const { start, end } = trackingWindow(item)
        const track = !task.automatic || (platform === 'stickers' && task.manualRetry) || batch?.startup || batch?.smart || (start <= Math.min(captured, completedAt) && Math.max(captured, completedAt) < end)
        const measured = measuredNames(row.fields)
        if (track && measured.size) {
          const snapshot = { workId, platform, basePlatform: base, contentType: kind, account, ...attribution, capturedAt, ...row.fields, match, platformWorkId: binding.id || null,
            source: { title: text(row.raw.source) || `${platforms.find(p => p.id === platform).name}创作者后台` } }
          if (saveObservation.run(workId, platform, account, captured, JSON.stringify(snapshot)).changes) {
            cadence.recordWork(snapshot,item.publishedAt,completedAt)
            const count = snapshot.metrics['评论数']
            if (base === 'douyin' && batch?.smart && captured <= completedAt && Number.isSafeInteger(count) && count >= 0 &&
                !snapshot.approximateMetrics?.includes('评论数') && snapshot.units['评论数'] === '条') {
              comments.push({workId,platform,account,publishedAt:item.publishedAt,count,capturedAt})
            }
            report.snapshots++
            for (const name of measured) report.metricCoverage[name] = (report.metricCoverage[name] || 0) + 1
          }
        }
      }
      return { workId, id: row.id || null, url: row.url || null, title: row.title, publishedAt: displayTime(row.raw.publishedAt),
        ...(row.fields ?? { metrics: {}, units: {} }) }
    })
    report.unmatched = task.targets.length - report.matched
    if (task.mode === 'account') {
      const previous = payload(accountRow.get(platform, account))
      const totals = (!mixedPlatforms.has(base) || !task.contentType || (reply.contentType === kind && rows.length === reply.rows.length) ? metricFields(reply) : null) ?? (reply.complete ? inventoryTotals(items) : null)
      const latest = { platform, account, ...(task.sourceAccount && { sourceAccount: task.sourceAccount }),
        ...(task.accountBinding && validAccount(reply.observedAccount) && { observedAccount: reply.observedAccount }),
        capturedAt, complete: reply.complete, items, ...totals, lastFullAt: reply.complete ? capturedAt : previous?.lastFullAt ?? null }
      if (reply.complete) {
        if (!task.automatic) enrollAccount.run(platform, account, instant(task.startedAt))
        const date = capturedAt.slice(0, 10)
        const summary = { date, capturedAt, workCount: items.length, ...totals }
        saveDay.run(platform, account, date, captured, JSON.stringify(summary), JSON.stringify(items))
        if (!previous?.lastFullAt || captured >= instant(previous.lastFullAt)) {
          const partial = previous?.partial || (previous?.complete === false ? previous : null)
          const view = partial && instant(partial.capturedAt) > captured ? { ...latest, partial } : latest
          saveAccount.run(platform, account, JSON.stringify(view))
        }
      } else if (!previous || captured >= instant(previous.partial?.capturedAt ?? previous.capturedAt)) {
        const view = previous?.lastFullAt ? { ...previous, partial: latest } : latest
        saveAccount.run(platform, account, JSON.stringify(view))
      }
    }
    if (followerPlatforms.has(base) && (reply.follower || reply.followerError || reply.followerChanges?.length)) Object.assign(report, saveFollowers(task, reply))
    return report
  }

  function newTask(mode, platform, account, items, automatic, batchId, resolve, sourceAccount) {
    // Copy at planning time, including queued batch entries. Never backfill old tasks.
    const selectedBinding = items.find(i => i.accountBinding?.account === account)?.accountBinding ?? resolve(platform, account)
    const canonical = selectedBinding?.account ?? account
    sourceAccount ||= items.find(i => i.sourceAccount && i.sourceAccount !== canonical)?.sourceAccount || account
    const sourceAccounts = [...new Set([canonical, sourceAccount, ...items.flatMap(i => i.sourceAccounts ?? [i.account])].filter(Boolean))]
    const typed = platform !== basePlatform(platform) || resolve.typed.has(platform)
    return { id: randomUUID(), ...(batchId && { batchId }), mode, platform, ...(typed && { contentType: contentKind(platform) }), account: canonical, automatic,
      ...(selectedBinding && { sourceAccount, sourceAccounts }),
      accountBinding: selectedBinding == null ? null : structuredClone(selectedBinding),
      targets: items.map(({ workId, revision, publishedAt, account, sourceAccount, accountIdentity }) => ({ workId, revision, publishedAt, account,
        ...(selectedBinding && { sourceAccount, ...(accountIdentity && { accountIdentity }) }) })),
      startedAt: null, updatedAt: beijing(now()), status: 'queued', message: '等待采集。', report: null, login: null }
  }
  function setStatus(t, status, message) {
    Object.assign(t, { status, message, updatedAt: beijing(now()) })
    delete t.claim
    delete t.lease
    if (status !== 'awaiting_login' && status !== 'queued') t.login = null
    delete t.afterComments
  }
  function failAttempt(t, reason, message = failureLabels[reason] ?? `读取失败（${reason}）。`, temporary = false) {
    t.lastFailure = { reason, message, at: beijing(now()) }
    if (temporary && !t.retryUsed) {
      t.retryUsed = true
      t.autoRetries = (t.autoRetries ?? 0) + 1
      setStatus(t, 'queued', `${message} 等待自动重试。`)
    } else setStatus(t, 'failed', message)
  }
  function plan(body, items, automatic, lastMode, works, resolve, startup, strategy, { preview = false, albums = false } = {}) {
    const { mode, accounts: extra } = body
    if (!automatic && (!['works', 'account'].includes(mode) || body.workIds !== undefined || body.account !== undefined)) return error('全平台同步请选择有效的采集方式，初始化账号请使用 accounts。')
    if (extra !== undefined && (mode !== 'account' || !Array.isArray(extra) || extra.some(a => !sweepPlatforms.has(a?.platform) || !validAccount(a.account)))) return error('账号清单须包含支持盘点的平台和有效账号名。')
    const batch = { id: randomUUID(), automatic, mode: automatic ? 'all' : mode, status: 'running', startedAt: beijing(now()), entries: [] }
    if (startup) batch.startup = true
    const add = (mode, platform, account, targets, reason) => {
      if (startup && reason) return
      const canonical = plannedAccount(platform, account, items, resolve)
      if (startup && strategy !== 'smart' && blockedAccount.get(basePlatform(platform), canonical)) return
      const source = account !== canonical ? account : targets.find(i => i.sourceAccount && i.sourceAccount !== canonical)?.sourceAccount || account
      const t = newTask(mode, platform, canonical, targets, automatic, batch.id, resolve, source)
      if (reason) setStatus(t, 'skipped', reason)
      batch.entries.push(t)
    }
    if (extra?.length) {
      const hints = extra.map(a => ({ platform: a.platform, account: plannedAccount(a.platform, text(a.account), items, resolve) }))
      batch.accounts = [...new Map(hints.map(a => [composite(a.platform, a.account), a])).values()]
      candidates(items, batch.accounts, resolve)
    }
    const groups = Map.groupBy(items, i => i.platform)
    const accountTargets = (platform, account) => (groups.get(platform) ?? []).filter(i => !i.conflict && i.candidate === account)
    const known = knownAccounts.all().filter(a => (a.platform === 'stickers') === albums)
      .map(a => ({ ...a, account: plannedAccount(a.platform, a.account, items, resolve) }))
    function collectWorks(ids) {
      const knownByPlatform = Map.groupBy(known, a => a.platform)
      for (const platform of ids) {
        const rows = groups.get(platform) ?? []
        const byAccount = Map.groupBy(rows, i => !i.conflict && validAccount(i.candidate) ? i.candidate : '')
        for (const { account } of knownByPlatform.get(platform) ?? []) if (!byAccount.has(account)) byAccount.set(account, [])
        if (!byAccount.size && basePlatform(platform) === platform) byAccount.set('', [])
        for (const [account, group] of byAccount) {
          const reason = !group.length ? '此账号或平台没有已发布或已上架的作品。' : !account ? '作品账号未知或发布记录有冲突，已跳过。' : ''
          add(mode, platform, account, group, reason)
        }
      }
    }
    if (albums) {
      collectWorks(['stickers'])
      return batch
    }
    const configured = works.flatMap(w => Object.entries(w.channels).flatMap(([platform, c]) => {
      if (platform === 'stickers') return []
      const source = text(c.account) || text(c.configuredAccount)
      const binding = resolve(platform, source, verifiedIdentity(platform, c.accountIdentity))
      const account = binding?.account ?? source
      const setting = c.configuredAccount ? resolve(platform, text(c.configuredAccount))?.account ?? text(c.configuredAccount) : ''
      if ((account && setting && account !== setting) || !validAccount(account || setting)) return []
      return [{ platform, account: account || setting }]
    }))
    const registered = registry().filter(a => a.platform !== 'stickers' && a.canonical && a.account === a.canonical)
    const addMissingFollowers = () => {
      const planned = new Set(batch.entries.filter(e => e.status === 'queued').map(e => composite(basePlatform(e.platform), e.account)))
      const today = beijingDay(now())
      for (const entry of [...configured, ...known, ...registered, ...followerAccounts.all()]) {
        const { platform } = entry, account = plannedAccount(platform, entry.account, items, resolve)
        const key = composite(basePlatform(platform), account)
        if (planned.has(key) || !followerPlatforms.has(basePlatform(platform))) continue
        if (automatic && !startup && (blockedAccount.get(basePlatform(platform), account) || followerAttempt.get(basePlatform(platform), account)?.day === today)) continue
        planned.add(key)
        add('followers', platform, account, [])
      }
      const supplemental = batch.entries.filter(e => e.mode === 'followers')
      batch.entries = batch.entries.filter(e => e.status !== 'skipped' || e.targets.length ||
        !supplemental.some(f => f.platform === e.platform && (!e.account || e.account === f.account)))
      return batch
    }
    if (automatic && strategy === 'smart') {
      const computed = cadence.compute({ items, accounts:[...configured,...known,...registered,...followerAccounts.all()], now:now(),
        canonical:(platform,account) => resolve(platform,account)?.account ?? account })
      if (preview) return computed.map(row=>row.view)
      batch.smart = true
      for (const {view,due,collectFollowers} of computed) {
        let fans = collectFollowers
        for (const [platform,targets] of Map.groupBy(due,i=>i.platform)) {
          add('works',platform,view.account,targets)
          batch.entries.at(-1).collectFollowers = fans
          fans = false
        }
        if (fans) add('followers',view.platform,view.account,[])
      }
      return batch
    }
    if (automatic && !startup) {
      const due = i => i.nextAt && instant(i.nextAt) <= now()
      const jobs = Map.groupBy(schedule(items).filter(due), i => composite(i.platform, i.account))
      const addWorks = () => {
        for (const group of jobs.values()) {
          const { platform, account } = group[0], ids = new Set(group.map(i => i.workId))
          add('works', platform, account, accountTargets(platform, account).filter(i => ids.has(i.workId)))
        }
      }
      if (lastMode !== 'works') addWorks()
      for (const a of accountSchedule().filter(a => a.platform !== 'stickers' && due(a))) {
        const canonical = plannedAccount(a.platform, a.account, items, resolve)
        add('account', a.platform, a.account, accountTargets(a.platform, canonical))
      }
      if (lastMode === 'works') addWorks()
      return addMissingFollowers()
    }
    if (mode === 'account') {
      const names = Map.groupBy([...known, ...configured, ...items.filter(i => !i.conflict), ...(batch.accounts ?? [])], i => i.platform)
      for (const platform of sweepPlatforms) {
        const accounts = new Set((names.get(platform) ?? []).map(i => text(i.account)).filter(validAccount))
        for (const account of accounts) add(mode, platform, account, accountTargets(platform, account))
        if (!accounts.size && basePlatform(platform) === platform) add(mode, platform, '', [], '尚无已知账号，可在账号清单中添加账号后盘点。')
      }
      return addMissingFollowers()
    }
    collectWorks(mediaPlatforms)
    return addMissingFollowers()
  }
  function reconcile(s, changed) {
    const b = s.batch
    if (!b) {
      if (s.task) Object.assign(s, { status: s.task.status === 'queued' ? 'running' : s.task.status, message: s.task.message, login: s.task.login })
      return
    }
    if (changed) b.focusId = changed.id
    b.status = batchStatus(b.entries)
    b.updatedAt = beijing(now())
    s.status = b.status
    const active = focused(s)
    s.message = active?.message || '批次已完成。'
    if (!['running', 'awaiting_login'].includes(b.status) && s.waiting) {
      s.lastAutomaticBatch = b
      Object.assign(s, s.waiting)
      delete s.waiting
    }
  }
  function resolveTargets(t, items) {
    const platform = new Map(taskItems(t, items).filter(i => i.platform === t.platform).map(i => [i.workId, i]))
    return t.targets.map(ref => {
      const i = platform.get(ref.workId)
      if (!i || i.revision !== ref.revision || i.conflict || (t.batchId && i.candidate !== t.account)) return null
      // An earlier entry in this round may have verified the very account we planned to query.
      if (t.status === 'queued' && !ref.account && i.boundAccount === t.account) ref.account = t.account
      return i.account === ref.account ? i : null
    })
  }
  function claim(ctx, t, targets) {
    const s = ctx.state
    const works = targets.map(i => ({ workId: i.workId, title: i.title, platformTitle: i.platformTitle,
      ...(i.body && t.platform === 'channels' ? { body: i.body } : {}), ...(i.id ? { id: i.id } : {}), ...(i.url ? { url: i.url } : {}) }))
    const base = basePlatform(t.platform)
    const job = { platform: base, ...(t.contentType && { contentType: t.contentType }), mode: t.mode, account: t.account, interactive: !t.automatic || Boolean(t.manualRetry), works,
      ...(t.sourceAccount && { sourceAccount: t.sourceAccount }),
      ...(t.accountBinding != null && { accountBinding: structuredClone(t.accountBinding) }),
      ...(t.login && { taskSpaceId: t.login.taskSpaceId, pageLabel: t.login.pageLabel, ...(!t.retryUsed && { keepOnRetry: true }) }) }
    const day = beijingDay(now())
    if (followerPlatforms.has(base)) {
      // Persist the decision on the task so a reclaimed lease retries the same read.
      const plannedSibling = s.batch?.entries.some(entry => entry.id !== t.id && entry.collectFollowers &&
        basePlatform(entry.platform) === base && entry.platform !== t.platform && entry.account === t.account)
      t.collectFollowers ??= !plannedSibling && (!t.automatic || s.batch?.startup || followerAttempt.get(base, t.account)?.day !== day)
      if (t.collectFollowers) {
        job.collectFollowers = true
        markFollowerAttempt.run(base, t.account, day)
      }
    }
    t.attempts = attemptsOf(t) + 1
    t.startedAt ??= beijing(now())
    Object.assign(t, { updatedAt: beijing(now()), status: 'running', message: '正在读取创作者后台。', lease: now() + leaseMs, claim: randomUUID() })
    if (t.automatic && !s.batch?.startup && t.mode !== 'followers') s.lastAutomaticMode = t.mode
    if (t.mode === 'account') for (const name of new Set([t.account, ...(t.sourceAccounts ?? [])])) attemptAccount.run(now(), t.platform, name)
    else if (t.mode === 'works') for (const i of targets) saveAttempt.run(i.workId, t.platform, t.account, i.publishedAt || '', now())
    reconcile(s, t)
    ctx.save()
    return { id: t.id, token: t.claim, job }
  }
  // Claim at most one reader under the SQLite write lock. Expired claims may be replayed,
  // but a late reader cannot commit over its replacement, even with the same public task id.
  function advance(ctx, items) {
    const s = ctx.state
    if (stopped || inFlight || s.status !== 'running') return
    const entries = s.batch?.entries ?? [s.task]
    const active = entries.find(t => t.status === 'running')
    if (active && active.lease > now()) return
    if (active) {
      active.attempts = attemptsOf(active)
      // Work snapshots have already committed before optional comment refreshes.
      if (active.afterComments) setStatus(active, 'done', active.afterComments)
      else failAttempt(active, 'lease_expired', failureLabels.lease_expired, true)
      reconcile(s, active)
      ctx.save()
      if (s.status !== 'running') return
    }
    items ??= candidates(inventory(), s.batch?.accounts)
    const queued = entries.filter(t => t.status === 'queued')
    for (const t of queued) {
      let reason
      if (t.automatic && !t.manualRetry && !(s.batch?.smart ? s.strategy === 'smart' : s.batch?.startup ? s.startupSync : s.autoTrack)) reason = '自动采集已关闭。'
      if (t.automatic && !t.manualRetry && blockedAccount.get(basePlatform(t.platform), t.account)) reason = '此账号需要登录，已暂停自动采集。'
      let targets = resolveTargets(t, items)
      if (targets.some(i => !i)) reason = '所选作品的发布记录或账号已变化，已跳过。'
      if (!reason && t.automatic && t.platform !== 'stickers' && !s.batch?.startup && !s.batch?.smart && t.mode === 'works') {
        targets = targets.filter(i => { const { start, end } = trackingWindow(i); return start <= now() && now() < end })
        if (!targets.length || (t.attempts && targets.length !== t.targets.length)) reason = '原范围内有作品已超出自动跟踪期限。'
        if (!reason && !t.attempts) {
          const ids = new Set(targets.map(i => i.workId))
          t.targets = t.targets.filter(i => ids.has(i.workId))
        }
      }
      if (!reason) return claim(ctx, t, targets)
      setStatus(t, s.batch ? 'skipped' : 'failed', reason)
      reconcile(s, t)
    }
    ctx.save()
  }
  function pump() {
    if (stopped || inFlight) return
    const launch = atomic(() => {
      const both = scopes()
      // A legacy mixed batch can have queued jobs on one side and a live
      // lease on the other. Always settle that lease before advancing a queue.
      const albumsFirst = focused(both.albums)?.status === 'running'
      for (const albums of [albumsFirst, !albumsFirst]) {
        const ctx = session(albums, both)
        if (ctx.state.status !== 'running') continue
        const job = advance(ctx)
        if (job || ctx.state.status === 'running') return job
      }
    })
    if (launch) void run(launch)
    else if (deferredStartup && !active()) {
      const { version } = deferredStartup
      deferredStartup = null
      // A media batch started by another instance also satisfies this startup.
      if (scopes().media.version === version) request({ action: 'start', mode: 'works' }, true, true)
    }
  }
  function clearLoginBlock(t) {
    const platform = basePlatform(t.platform)
    unblock.run(platform, t.account)
    if (!t.accountBinding) return
    // Clear only aliases of the verified account. Never retarget a frozen job.
    for (const row of registry()) {
      if (row.platform === platform && row.canonical === t.account && row.account !== t.account) unblock.run(platform, row.account)
    }
  }
  async function run({ id, token, job }) {
    inFlight = true
    const comments = []
    function update(fn) {
      atomic(() => {
        const ctx = session(job.platform === 'stickers')
        const s = ctx.state, t = focused(s)
        if (t?.id !== id || t.status !== 'running' || t.claim !== token) return
        fn(t, s.batch)
        reconcile(s, t)
        ctx.save()
      })
    }
    try {
      let reply
      try { reply = await probe(job) } catch (e) { reply = { status: 'error', reason: readerReason(e) } }
      update((t, batch) => {
        if ((reply?.platform != null && reply.platform !== basePlatform(t.platform)) || (reply?.account != null && reply.account !== t.account)) {
          failAttempt(t, 'account_mismatch')
          return
        }
        if (reply?.status === 'awaiting_login' || reply?.status === 'login_required') {
          block.run(basePlatform(t.platform), t.account)
          if (job.interactive && reply.status === 'awaiting_login' && Number.isSafeInteger(reply.taskSpaceId) && reply.taskSpaceId > 0 && reply.pageLabel === 'p1' &&
              (!t.login || (reply.taskSpaceId === t.login.taskSpaceId && reply.pageLabel === t.login.pageLabel))) {
            t.lastFailure = { reason: 'login_required', message: failureLabels.login_required, at: beijing(now()) }
            setStatus(t, 'awaiting_login', '请在保留的页面登录，再继续此任务。')
            t.login = { taskSpaceId: reply.taskSpaceId, pageLabel: reply.pageLabel, platform: t.platform, account: t.account }
          } else failAttempt(t, 'login_required', t.mode === 'followers' ? '读取粉丝需要登录。' : '需要手动登录。此账号已暂停自动采集，请手动同步一次。')
          return
        }
        if (reply?.status !== 'ok') {
          const reason = ['error', 'failed'].includes(reply?.status) && typeof reply.reason === 'string' ? readerReason(reply.reason) : 'unverified_result'
          if (followerPlatforms.has(basePlatform(t.platform)) && (reply?.follower || reply?.followerChanges?.length) && reply.platform === basePlatform(t.platform) && reply.account === t.account && !/account|owner|identity|profile|space/.test(reason)) {
            t.report = saveFollowers(t, reply)
          }
          failAttempt(t, reason, undefined, temporaryReaderReasons.has(reason))
          return
        }
        t.report = applyReply(t, reply, batch, comments)
        if (t.accountBinding && validAccount(reply.observedAccount)) t.observedAccount = reply.observedAccount
        if (t.mode !== 'followers' || job.interactive) clearLoginBlock(t)
        const changes = t.report.followerChanges == null ? '' : `，更新 ${t.report.followerChanges} 天粉丝变化`
        const message = t.mode === 'followers' ? `已核验账号粉丝，写入 ${t.report.followerSnapshots} 份每日快照${changes}。` : `读取 ${t.report.observed} 条平台记录，匹配 ${t.report.matched} 件作品，新增 ${t.report.snapshots} 份快照。${reply.complete ? '' : '平台只返回了部分结果。'}`
        if (refreshComments && comments.length) {
          // Keep the same database claim while reading comments, including across instances.
          Object.assign(t, { afterComments: message, message: '作品数据已保存，正在核对评论。', lease: now() + leaseMs })
        } else setStatus(t, 'done', message)
      })
    } catch (e) {
      update(t => failAttempt(t, e instanceof ObservationError ? e.reason : 'unverified_result', e instanceof ObservationError ? e.message : '平台读取结果无法保存。'))
    } finally {
      try {
        if (refreshComments && comments.length) {
          for (const item of comments.sort((a,b)=>String(b.publishedAt).localeCompare(String(a.publishedAt)))) {
            const { media } = scopes()
            const t = focused(media)
            if (stopped || media.strategy !== 'smart' || t?.claim !== token || !t.afterComments || t.lease <= now()) break
            try { await refreshComments(item) } catch { console.error('评论更新失败，作品数据已保留。') }
          }
          update(t => setStatus(t, 'done', t.afterComments))
        }
      } catch { console.error('评论同步状态待恢复。') }
      inFlight = false
      try { pump() } catch (e) { console.error('流量同步队列推进失败', e?.message ?? e) }
    }
  }

  function request(body, automatic = false, startup = false, albums = false) {
    if (albums) {
      if (!['start','resume','cancel','retry'].includes(body?.action) || (body.platform !== undefined && body.platform !== 'stickers') ||
          (body.action === 'start' && (body.mode !== 'works' || body.accounts !== undefined))) {
        return error('微信表情仅支持手动采集专辑作品。')
      }
    }
    let launch
    const result = atomic(() => {
      if (stopped) return error('工作台正在停止。', 409)
      const ctx = session(albums)
      const s = ctx.state
      if (body?.action === 'settings') {
        if (Object.hasOwn(body,'strategy')) {
          if (!['smart','full','off'].includes(body.strategy) || Object.keys(body).some(k=>!['action','strategy'].includes(k))) return error('请选择有效的采集策略。')
          s.strategy = body.strategy
          s.startupSync = s.strategy !== 'off'
          s.autoTrack = s.strategy === 'smart'
          delete s.legacyTracking
          ctx.save()
          return
        }
        const keys = ['autoTrack', 'startupSync'].filter(key => Object.hasOwn(body, key))
        if (!keys.length || keys.some(key => typeof body[key] !== 'boolean')) return error('请提供有效的采集开关。')
        for (const key of keys) s[key] = body[key]
        s.legacyTracking = true
        s.strategy = s.startupSync ? 'full' : s.autoTrack ? 'smart' : 'off'
        ctx.save()
        return
      }
      if (ctx.other.status === 'running') return error('已有采集任务正在执行。', 409)
      if (body?.action === 'retry') {
        if (!text(body.batchId) || (body.taskId !== undefined && !text(body.taskId)) || (body.version !== undefined && !text(body.version))) return error('请提供有效的批次和任务标识。')
        const b = s.batch
        if (b?.id !== body.batchId || (body.version !== undefined && body.version !== s.version)) return error('采集批次已变化，请刷新。', 409)
        if (s.status === 'running' || inFlight) return error('已有采集任务正在执行。', 409)
        const failed = b.entries.filter(t => t.batchId === b.id && t.status === 'failed' && (body.taskId === undefined || body.taskId === t.id))
        if (!failed.length) return error('所选范围没有可重试的失败项。', 409)
        for (const t of failed) {
          t.lastFailure = latestFailure(t)
          t.attempts = attemptsOf(t)
          t.retryUsed = false
          t.manualRetry = true
          setStatus(t, 'queued', '等待手动重试。')
        }
        reconcile(s)
        ctx.save()
        launch = advance(ctx)
        return
      }
      if (!['start', 'resume', 'cancel'].includes(body?.action)) return error('未知同步操作。')
      if (s.status === 'running' || inFlight) {
        launch = advance(ctx)
        return error('已有采集任务正在执行。', 409)
      }
      if (body.action !== 'start') {
        const t = s.batch ? s.batch.entries.find(t => t.id === body.taskId) : s.task
        if (t?.status !== 'awaiting_login' || t.id !== body.taskId) return error('登录任务已变化，请刷新。', 409)
        if (body.action === 'cancel') {
          if (albums) unblock.run('stickers', t.account)
          setStatus(t, 'cancelled', '已取消等待登录的同步任务。')
          reconcile(s, t)
          ctx.save()
          return
        }
        const targets = resolveTargets(t, candidates(inventory(), s.batch?.accounts))
        if (targets.some(i => !i)) return error('所选作品已变化，请取消原任务并重新选择。', 409)
        launch = claim(ctx, t, targets)
        return
      }
      if (startup && (!s.startupSync || s.status === 'awaiting_login')) return
      const smart = s.strategy === 'smart' && !s.legacyTracking
      if (automatic && !startup && !s.autoTrack && !(smart && allowStartup)) return
      if (s.status === 'awaiting_login' && !automatic) return error('请先继续或取消原登录任务。', 409)
      if (body.scope !== undefined && body.scope !== 'all') return error('未知同步范围。')
      const { works, platforms: metadata = [] } = catalog().data
      const resolve = planningResolver()
      resolve.typed = new Set(metadata.map(p => p.basePlatform).filter(Boolean))
      for (const work of works) for (const key of Object.keys(work.channels)) {
        if (key !== basePlatform(key) || work.channels[key].contentType === 'video') resolve.typed.add(basePlatform(key))
      }
      const available = inventory(works).filter(i => (i.platform === 'stickers') === albums)
      const items = candidates(plannedItems(available, resolve), [], resolve)
        .filter(i => !(instant(i.publishedAt) > now()))
      if (automatic || body.scope === 'all' || body.platform === undefined) {
        const batch = plan(body, items, automatic, s.lastAutomaticMode, works, resolve, startup, smart ? 'smart' : undefined, { albums })
        if (batch.error) return batch
        if (!batch.entries.length) return
        if (s.status === 'awaiting_login') s.waiting = { batch: s.batch ?? null, task: s.task, login: s.login, message: s.message, status: s.status }
        if (s.batch?.automatic) s.lastAutomaticBatch = s.batch
        Object.assign(s, { task: null, login: null, batch })
      } else {
        if (body.accounts !== undefined) return error('初始化账号清单仅用于全平台账号盘点。')
        const selection = select(body, items, resolve)
        if (selection.error) return selection
        if (s.batch?.automatic) s.lastAutomaticBatch = s.batch
        s.batch = null
        s.task = newTask(selection.mode, selection.platform, selection.account, selection.targets, false, undefined, resolve, selection.sourceAccount)
        launch = claim(ctx, s.task, selection.targets)
        return
      }
      reconcile(s)
      ctx.save()
      launch = advance(ctx, items)
    })
    if (launch) void run(launch)
    return result || (automatic ? undefined : state(false, albums))
  }

  function mergeSnapshots(data) {
    const current = new Map(inventory(data.works).map(i => [composite(i.workId, i.platform), i]))
    const old = data.snapshots.filter(s => !s.contentType || s.contentType === contentKind(s.platform)).map(s => ({ ...s, capturedAt: displayTime(s.capturedAt) || s.capturedAt }))
    const existing = new Set(old.map(s => composite(s.workId, s.platform, instant(s.capturedAt))))
    const fresh = observations.all().map(payload).filter(s => {
      const item = current.get(composite(s.workId, s.platform))
      const sameAccount = item && (item.account === s.account || item.account === s.sourceAccount ||
        sameIdentity(item.accountIdentity, s.accountIdentity) ||
        (item.accountIdentity && accountIdRow.get(basePlatform(s.platform), s.account)?.native_id === item.accountIdentity.nativeId))
      return item && !item.conflict && sameAccount && (!s.contentType || s.contentType === contentKind(s.platform)) && (!item.id || !s.platformWorkId || item.id === s.platformWorkId) && !existing.has(composite(s.workId, s.platform, instant(s.capturedAt)))
    })
    return [...old, ...fresh].sort((a, b) => instant(b.capturedAt) - instant(a.capturedAt))
  }

  function active() {
    const both = scopes()
    return inFlight || both.media.status === 'running' || both.albums.status === 'running'
  }
  const stickerRequest = body => request(body?.workIds && body.platform === undefined
    ? { ...body, platform: 'stickers' } : body, false, false, true)
  return { state: () => state(), stickerState: () => state(false, true), stickerRequest,
    noticeState: () => ({ ...state(true), stickerTraffic: state(true, true) }),
    request: (body, automatic) => !automatic && body?.action === 'start' && body.platform === 'stickers' && body.scope === undefined
      ? stickerRequest(body) : request(body, automatic),
    mergeSnapshots, followerSnapshots: followerStore.list, followerChanges: changeStore.list, active,
    start() {
      if (timer || stopped) return
      timer = setInterval(() => {
        try {
          if (deferredStartup || active()) pump()
          else request({ action: 'start' }, true)
        } catch (e) { console.error('流量定时同步失败', e.message) }
      }, 60_000).unref()
      try {
        if (allowStartup === true && process.env.CREATOR_DESK_DEFER_FIRST_TRAFFIC !== '1') {
          const { media, albums } = scopes()
          if (media.startupSync && !['running', 'awaiting_login'].includes(media.status)) {
            if (albums.status === 'running') deferredStartup = { version: media.version }
            else return request({ action: 'start', mode: 'works' }, true, true)
          }
        }
        pump()
      } catch (e) { console.error('流量启动同步失败', e?.message ?? e) }
    },
    stop() { stopped = true; clearInterval(timer) },
  }
}
