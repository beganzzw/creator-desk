/**
 * UI contract — GET /api/traffic-sync and all successful POSTs return the same state.
 * POST {action:'start', mode:'works'|'account', platform, account?, workIds?:string[]}.
 * Omit workIds for all eligible works of this platform/account. Explicit [] is invalid.
 * POST {action:'resume'|'cancel', taskId} or {action:'settings', autoTrack:boolean}.
 * State {status, task, login, message, version, autoTrack, eligible, accounts, schedule}.
 * status: idle|running|awaiting_login|done|failed|cancelled. task: null or
 * {id,mode,platform,account,workIds,automatic,report,startedAt,updatedAt}.
 * login: null or {taskSpaceId,pageLabel,platform,account}. eligible: [{workId,title,platformTitle,platform,account,publishedAt}].
 * accounts: [{platform,account,capturedAt,complete,lastFullAt,items:[{id,url,title,workId|null,metrics,publishedAt}]}].
 * schedule: [{workId,platform,account,nextAt,lastAttemptAt,needsLogin}]. Timestamps are Beijing local time.
 * Account mode supports bilibili/douyin/xhs. Empty eligible.account requires operator input.
 * Registered observations are in catalog.snapshots, newest first. Account-only items stay in accounts.
 * Reader success may include accountId. A verified native account ID is pinned per (platform,account).
 * report is null until completion, then {observed,matched,snapshots,unmatched,complete,skipped}.
 * accounts[].items carry original metrics and units. A partial read after a full read is in accounts[].partial.
 * accounts[].schedule is null until a manual full inventory enrolls that account, then {lastAttemptAt,nextAt,needsLogin}.
 * accounts[].history contains newest-first Beijing daily summaries {date,capturedAt,workCount,metrics?,units?} from full lists.
 * Full account inventories without platform totals expose 作品合计… for additive counts available in every row.
 * Both the inventory and daily summary carry units and approximateMetrics. Partial inventories only expose reported totals.
 * autoTrack defaults to false and persists. It covers fresh works and one daily refresh per enrolled account.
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
import { liveStates, platforms } from './catalog.mjs'
import { publishMaterial } from './publish-material.mjs'
import { app } from './runtime-paths.mjs'

const executeFile = promisify(execFile)
const sweepPlatforms = new Set(['bilibili', 'douyin', 'xhs'])
const platformIds = new Set(platforms.map(p => p.id))
const hour = 3_600_000
const day = 24 * hour
const leaseMs = 10 * 60_000
const text = value => typeof value === 'string' ? value.trim() : ''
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
    const prefix = 'TRAFFIC_PLATFORM_JSON='
    const lines = [stdout, stderr].flatMap(s => s.split(/\r?\n/)).filter(s => s.startsWith(prefix))
    if (lines.length !== 1) throw Error('平台没有返回唯一的读取结果。')
    return JSON.parse(lines[0].slice(prefix.length))
  } finally { await rm(dir, { recursive: true, force: true }) }
}

// Recognize work permalinks only. Shared dashboard URLs and tracking parameters cannot identify a work.
function linkId(platform, value) {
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

function metricFields(row) {
  if (!row.metrics || typeof row.metrics !== 'object' || Array.isArray(row.metrics)) return null
  const entries = Object.entries(row.metrics)
  if (!entries.length || entries.some(([k, v]) => !k.trim() || (v !== null && !Number.isFinite(v)))) return null
  const units = Object.fromEntries(Object.entries(row.units || {}).filter(([k, v]) => Object.hasOwn(row.metrics, k) && typeof v === 'string'))
  const approximateMetrics = Array.isArray(row.approximateMetrics) ? row.approximateMetrics.filter(k => Object.hasOwn(row.metrics, k)) : []
  return { metrics: Object.fromEntries(entries), units, ...(approximateMetrics.length && { approximateMetrics }) }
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
    let candidates = strong.get(row), match = row.article ? 'url' : 'id'
    const exact = candidates.length > 0
    if (!exact && complete) {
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
    if (!exact && (uses.has(item.workId) || (!item.account && task.mode === 'account'))) continue
    if (match === 'exact_title' && row.title !== item.platformTitle) continue
    if (match === 'body_prefix' && rows.filter(r => r.body.startsWith(item.signature)).length !== 1) continue
    proposals.set(row, { item, match })
  }
  return proposals
}

export function createTrafficSync({ db, catalog, probe = readPlatform, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS traffic_state(id INTEGER PRIMARY KEY CHECK(id=1),payload TEXT NOT NULL);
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
  const stateRow = db.prepare('SELECT payload FROM traffic_state WHERE id=1')
  const writeState = db.prepare('INSERT OR REPLACE INTO traffic_state VALUES(1,?)')
  const bindings = db.prepare('SELECT payload FROM traffic_bindings')
  const saveBinding = db.prepare('INSERT OR REPLACE INTO traffic_bindings VALUES(?,?,?,?)')
  const observations = db.prepare('SELECT payload FROM traffic_snapshots ORDER BY captured DESC')
  const saveObservation = db.prepare('INSERT OR IGNORE INTO traffic_snapshots VALUES(?,?,?,?,?)')
  const accounts = db.prepare('SELECT payload FROM traffic_accounts ORDER BY platform,account')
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
  const block = db.prepare('INSERT OR IGNORE INTO traffic_login_blocks VALUES(?,?)')
  const unblock = db.prepare('DELETE FROM traffic_login_blocks WHERE platform=? AND account=?')
  let stopped = false, inFlight = false, timer
  function read() { return payload(stateRow.get()) || { status: 'idle', task: null, login: null, message: '', version: '0', autoTrack: false } }
  function save(s) { s.version = randomUUID(); writeState.run(JSON.stringify(s)) }
  function atomic(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  function inventory(works = catalog().data.works) {
    const known = new Map(bindings.all().map(payload).map(b => [composite(b.workId, b.platform), b]))
    return works.flatMap(work => Object.entries(work.channels).flatMap(([platform, c]) => {
      if (!platformIds.has(platform) || !liveStates.includes(c.status)) return []
      const material = publishMaterial(work, c)
      const title = text(work.title), platformTitle = text(c.platformTitle) || material.title
      const account = text(c.account) || text(c.configuredAccount)
      const url = text(c.url), id = identifier(c.platformWorkId) || linkId(platform, url)
      const publishedAt = displayTime(c.publishedAt)
      const revision = digest([title, platformTitle, work.series, id, url, publishedAt, material.body])
      const b = known.get(composite(work.id, platform))
      const bound = b?.revision === revision && (!account || account === b.account) ? b : null
      return [{ workId: work.id, platform, title, platformTitle, publishedAt, account: account || bound?.account || '',
        conflict: Boolean((account && c.configuredAccount && account !== c.configuredAccount) || (id && linkId(platform, url) && id !== linkId(platform, url))),
        body: material.body, signature: platform === 'channels' ? signature(material.body) : '',
        id: id || bound?.id || '', url: url || bound?.url || '', revision,
        articles: platform === 'wechat' ? [articleKey(url), articleKey(bound?.url)].filter(Boolean) : [] }]
    }))
  }
  function schedule(items) {
    const previous = new Map(attempts.all().map(a => [composite(a.work, a.platform, a.account, a.release), a]))
    const blocked = new Set(blocks.all().map(b => composite(b.platform, b.account)))
    const current = now()
    return items.filter(i => i.account && !i.conflict).flatMap(i => {
      const start = instant(i.publishedAt)
      if (!Number.isFinite(start) || current < start || current >= start + 30 * day) return []
      const a = previous.get(composite(i.workId, i.platform, i.account, i.publishedAt))
      const next = a ? a.attempt + (a.attempt < start + 72 * hour ? 6 * hour : day) : start
      const needsLogin = blocked.has(composite(i.platform, i.account))
      return [{ workId: i.workId, platform: i.platform, account: i.account, nextAt: needsLogin || next >= start + 30 * day ? null : beijing(next),
        lastAttemptAt: a ? beijing(a.attempt) : null, needsLogin }]
    }).sort((a, b) => (a.nextAt || '~').localeCompare(b.nextAt || '~'))
  }
  function accountSchedule() {
    const blocked = new Set(blocks.all().map(b => composite(b.platform, b.account)))
    return enrolled.all().map(({ platform, account, attempt }) => {
      const needsLogin = blocked.has(composite(platform, account))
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
  function state() {
    const { status, task, login, message, version, autoTrack } = read()
    const items = inventory().filter(i => !i.conflict)
    return { status, task: task && { id: task.id, mode: task.mode, platform: task.platform, account: task.account, workIds: task.targets.map(t => t.workId),
      automatic: task.automatic, report: task.report, startedAt: task.startedAt, updatedAt: task.updatedAt }, login, message, version, autoTrack,
      eligible: items.map(({ workId, title, platformTitle, platform, account, publishedAt }) => ({ workId, title, platformTitle, platform, account, publishedAt })),
      accounts: accountViews(), schedule: schedule(items) }
  }

  function select(body, items) {
    const { mode, platform, workIds } = body
    if (!['works', 'account'].includes(mode) || !platformIds.has(platform) || (mode === 'account' && !sweepPlatforms.has(platform))) return error('请选择支持的平台和同步方式。')
    if (workIds !== undefined && (mode !== 'works' || !Array.isArray(workIds) || !workIds.length || workIds.some(id => !text(id)))) return error('请选择有效的作品。')
    if (body.account != null && (typeof body.account !== 'string' || body.account.length > 128 || /[\u0000-\u001f\u007f]/u.test(body.account))) return error('请输入有效的平台账号。')
    const wanted = workIds && new Set(workIds)
    let targets = items.filter(i => i.platform === platform && !i.conflict && (!wanted || wanted.has(i.workId)))
    if (wanted && wanted.size !== targets.length) return error('所选作品的发布记录或账号绑定已变化，请刷新。')
    const configured = new Set(targets.map(i => i.account).filter(Boolean))
    const account = text(body.account) || (configured.size === 1 && (mode === 'account' || targets.every(i => i.account)) ? [...configured][0] : '')
    if (!account) return error('请输入要核对的平台账号。')
    if (wanted && targets.some(i => i.account && i.account !== account)) return error('所选作品属于不同账号。')
    targets = targets.filter(i => !i.account || i.account === account)
    if (mode === 'works' && !targets.length) return error('此账号没有已发布或已上架的适用作品。')
    return { mode, platform, account, targets }
  }

  function applyReply(task, reply) {
    if (reply.platform !== task.platform || reply.account !== task.account || !Array.isArray(reply.rows) || typeof reply.complete !== 'boolean') throw Error('平台或登录账号身份未核实。')
    const { platform, account } = task
    const accountId = identifier(reply.accountId)
    const pinned = accountIdRow.get(platform, account)
    if ((reply.accountId != null && !accountId) || (pinned && pinned.native_id !== accountId)) throw Error('平台账号 ID 与原绑定不一致，已保留原记录。')
    if (accountId) pinAccountId.run(platform, account, accountId)
    const captured = reply.capturedAt == null ? now() : instant(reply.capturedAt)
    if (!Number.isFinite(captured)) throw Error('平台采集时间无效。')
    const capturedAt = beijing(captured)
    const all = inventory().filter(i => i.platform === platform && (!i.account || i.account === account))
    const selected = new Map(task.targets.map(t => [t.workId, t]))
    const rows = reply.rows.map(raw => {
      if (!raw || (raw.account != null && raw.account !== account) || (raw.platform != null && raw.platform !== platform)) throw Error('平台列表包含未核实的账号记录。')
      const id = identifier(raw.id), url = text(raw.url), fromLink = linkId(platform, url)
      const fields = metricFields(raw)
      if (raw.metrics != null && !fields && Object.keys(raw.metrics).length) throw Error('平台指标格式有误。')
      const article = platform === 'wechat' ? articleKey(url) : ''
      return { raw, id: id || fromLink, article, url: article ? `https://mp.weixin.qq.com${article}` : fromLink ? url : '',
        invalid: Boolean(id && fromLink && id !== fromLink), title: text(raw.title), body: text(raw.body).replace(/\s+/gu, ''), fields }
    })
    const skipped = Array.isArray(reply.skipped) ? reply.skipped.filter(r => selected.has(r?.workId)).map(r => ({ workId: r.workId, reason: text(r.reason) })) : []
    const skippedIds = new Set(skipped.map(r => r.workId))
    const proposals = matchRows(all, rows, task, reply.complete, skippedIds)
    const report = { observed: rows.length, matched: 0, snapshots: 0, unmatched: 0, complete: reply.complete, skipped }
    const items = rows.map(row => {
      const matched = proposals.get(row)
      const workId = matched?.item.workId || null
      if (matched) {
        const { item, match } = matched
        const binding = { workId, platform, account, revision: item.revision, id: row.id || item.id, url: row.url || item.url }
        saveBinding.run(workId, platform, account, JSON.stringify(binding))
        report.matched++
        if (row.fields && Object.values(row.fields.metrics).some(v => v !== null)) {
          const snapshot = { workId, platform, account, capturedAt, ...row.fields, match, platformWorkId: binding.id || null,
            source: { title: text(row.raw.source) || `${platforms.find(p => p.id === platform).name}创作者后台` } }
          report.snapshots += Number(saveObservation.run(workId, platform, account, captured, JSON.stringify(snapshot)).changes)
        }
      }
      return { workId, id: row.id || null, url: row.url || null, title: row.title, publishedAt: displayTime(row.raw.publishedAt),
        ...(row.fields ?? { metrics: {}, units: {} }) }
    })
    report.unmatched = task.targets.length - report.matched
    if (task.mode === 'account') {
      const previous = payload(accountRow.get(platform, account))
      const totals = metricFields(reply) ?? (reply.complete ? inventoryTotals(items) : null)
      const latest = { platform, account, capturedAt, complete: reply.complete, items, ...totals, lastFullAt: reply.complete ? capturedAt : previous?.lastFullAt ?? null }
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
    return report
  }

  function finish(s, status, message) {
    s.status = status
    s.message = message
    s.login = null
    s.task.updatedAt = beijing(now())
    delete s.task.lease
    save(s)
  }
  function expire(s) {
    if (s.status === 'running' && s.task.lease <= now() && !inFlight) finish(s, 'failed', '上次同步已中断，可重新开始。')
  }
  async function run(id, job) {
    inFlight = true
    try {
      const reply = await probe(job)
      atomic(() => {
        const s = read(), t = s.task
        if (t?.id !== id || s.status !== 'running') return
        if (reply?.status === 'awaiting_login' || reply?.status === 'login_required') {
          block.run(t.platform, t.account)
          if (!t.automatic && reply.status === 'awaiting_login' && Number.isSafeInteger(reply.taskSpaceId) && reply.taskSpaceId > 0 && reply.pageLabel === 'p1' &&
              (!s.login || (reply.taskSpaceId === s.login.taskSpaceId && reply.pageLabel === s.login.pageLabel))) {
            s.status = 'awaiting_login'
            s.message = '请在保留的页面登录，再继续此任务。'
            s.login = { taskSpaceId: reply.taskSpaceId, pageLabel: reply.pageLabel, platform: t.platform, account: t.account }
            t.updatedAt = beijing(now())
            delete t.lease
            save(s)
          } else finish(s, 'failed', '需要手动登录。此账号已暂停自动采集，请手动同步一次。')
          return
        }
        if (reply?.status !== 'ok') throw Error(text(reply?.reason).slice(0, 200) || '平台未返回可核验的数据。')
        t.report = applyReply(t, reply)
        unblock.run(t.platform, t.account)
        finish(s, 'done', `读取 ${t.report.observed} 条平台记录，匹配 ${t.report.matched} 件作品，新增 ${t.report.snapshots} 份快照。${reply.complete ? '' : '平台只返回了部分结果。'}`)
      })
    } catch (e) {
      atomic(() => {
        const s = read()
        if (s.task?.id === id && s.status === 'running') finish(s, 'failed', e.code || e.cmd ? '无法运行平台读取脚本，请检查本机浏览器。' : text(e.message).slice(0, 250) || '采集失败。')
      })
    } finally { inFlight = false }
  }

  function request(body, automatic = false) {
    let launch
    const result = atomic(() => {
      if (stopped) return error('工作台正在停止。', 409)
      const s = read()
      expire(s)
      if (body?.action === 'settings' && typeof body.autoTrack === 'boolean') {
        s.autoTrack = body.autoTrack
        save(s)
        return
      }
      if (!['start', 'resume', 'cancel'].includes(body?.action)) return error('未知同步操作。')
      if (s.status === 'running' || inFlight) return error('已有采集任务正在执行。', 409)
      if (body.action !== 'start' && (s.status !== 'awaiting_login' || body.taskId !== s.task?.id)) return error('登录任务已变化，请刷新。', 409)
      if (body.action === 'cancel') { finish(s, 'cancelled', '已取消等待登录的同步任务。'); return }
      if (body.action === 'start' && s.status === 'awaiting_login') return error('请先继续或取消原登录任务。', 409)
      if (automatic && !s.autoTrack) return
      const items = inventory()
      let targets
      if (body.action === 'resume') {
        targets = s.task.targets.map(t => items.find(i => i.platform === s.task.platform && i.workId === t.workId && i.revision === t.revision && i.account === t.account && !i.conflict))
        if (targets.some(i => !i)) return error('所选作品已变化，请取消原任务并重新选择。', 409)
      } else {
        if (automatic) {
          const isDue = i => i.nextAt && instant(i.nextAt) <= now()
          const due = schedule(items).filter(isDue)
          const accountDue = accountSchedule().find(isDue)
          if (accountDue && (!due.length || s.lastAutomaticMode === 'works')) {
            body = { mode: 'account', platform: accountDue.platform, account: accountDue.account }
          } else if (due.length) {
            const { platform, account } = due[0]
            body = { mode: 'works', platform, account, workIds: due.filter(i => i.platform === platform && i.account === account).map(i => i.workId) }
          } else return
          s.lastAutomaticMode = body.mode
        }
        const selection = select(body, items)
        if (selection.error) return selection
        targets = selection.targets
        s.task = { id: randomUUID(), platform: selection.platform, mode: selection.mode, account: selection.account, automatic,
          targets: targets.map(({ workId, revision, publishedAt, account }) => ({ workId, revision, publishedAt, account })), startedAt: beijing(now()), report: null }
        s.login = null
      }
      const t = s.task
      const works = targets.map(i => ({ workId: i.workId, title: i.title, platformTitle: i.platformTitle,
        ...(i.body && t.platform === 'channels' ? { body: i.body } : {}), ...(i.id ? { id: i.id } : {}), ...(i.url ? { url: i.url } : {}) }))
      launch = { id: t.id, job: { platform: t.platform, mode: t.mode, account: t.account, interactive: !t.automatic, works,
        ...(s.login ? { taskSpaceId: s.login.taskSpaceId, pageLabel: s.login.pageLabel } : {}) } }
      t.updatedAt = beijing(now())
      t.lease = now() + leaseMs
      s.status = 'running'
      s.message = '正在读取创作者后台。'
      if (t.mode === 'account') attemptAccount.run(now(), t.platform, t.account)
      else for (const item of targets) {
        if (item.publishedAt) saveAttempt.run(item.workId, t.platform, t.account, item.publishedAt, now())
      }
      save(s)
    })
    if (launch) void run(launch.id, launch.job)
    return result || (automatic ? undefined : state())
  }

  function mergeSnapshots(data) {
    const current = new Map(inventory(data.works).map(i => [composite(i.workId, i.platform), i]))
    const old = data.snapshots.map(s => ({ ...s, capturedAt: displayTime(s.capturedAt) || s.capturedAt }))
    const existing = new Set(old.map(s => composite(s.workId, s.platform, instant(s.capturedAt))))
    const fresh = observations.all().map(payload).filter(s => {
      const item = current.get(composite(s.workId, s.platform))
      return item && !item.conflict && item.account === s.account && !existing.has(composite(s.workId, s.platform, instant(s.capturedAt)))
    })
    return [...old, ...fresh].sort((a, b) => instant(b.capturedAt) - instant(a.capturedAt))
  }

  return { state, request, mergeSnapshots,
    active() { const s = read(); return inFlight || (s.status === 'running' && s.task.lease > now()) },
    start() {
      if (timer || stopped) return
      atomic(() => expire(read()))
      // An unattended read must use the platform's non-interactive probe. Delay the first poll after startup.
      timer = setInterval(() => {
        try {
          const s = read()
          if (s.status === 'running' && s.task.lease <= now()) atomic(() => expire(read()))
          if (s.autoTrack) request({ action: 'start' }, true)
        } catch (e) { console.error('流量定时同步失败', e.message) }
      }, 60_000).unref()
    },
    stop() { stopped = true; clearInterval(timer) },
  }
}
