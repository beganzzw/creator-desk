import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, createReadStream, fstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, isAbsolute, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app, checkStorage, controlFingerprint, controlPath, database, port } from './runtime-paths.mjs'
import next from 'next'
import { ensureFrontend, frontendCache } from './scripts/prepare-release.mjs'
import { pruneFrontendCache } from './scripts/frontend-cache.mjs'
import { blockedPublish, liveStates, loadCatalog, publishingPages, root, states } from './catalog.mjs'
import { copyForPlatform, publishMaterial } from './publish-material.mjs'
import { editionForPlatform, editionLabels } from './work-editions.mjs'
import { canonicalAccount } from './accounts.mjs'
import { accountBindingPlatforms, browserSessionProblem, createAccountBindings, receiptIdentityProblem, validAccountBinding } from './account-bindings.mjs'
import { readBrowserProfiles, readBrowserSession } from './browser-session.mjs'
import { inspectMaterial, materialLabels, registerMaterial } from './work-edition-assets.mjs'
import { cleanupTaskSpaces, createAgentRunner, handOffTaskSpace, readYoutubeBotAccount } from './agent-runner.mjs'
import { agentPiAvailable, listAgentModels } from './agent-models.mjs'
import { checkUpdate, getUpdateInfo } from './auto-update.mjs'
import { createStickerSync } from './sticker-sync.mjs'
import { createTrafficSync } from './traffic-sync.mjs'
import { createWorkComments } from './work-comments.mjs'
import { createBotHandoffs } from './bot-handoffs.mjs'
import { inspectQuality } from './media-quality.mjs'
import { repairReport } from './bot-contracts.mjs'

checkStorage()
const currentVersion = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version
let updateCheck
async function updateStatus(check) {
  if (check && !updateCheck) updateCheck = checkUpdate().finally(() => { updateCheck = undefined })
  const info = await (check ? updateCheck : getUpdateInfo())
  return { currentVersion, latestVersion: info.latestVersion ?? null, readyVersion: info.version && info.version !== currentVersion ? info.version : null,
    checkedAt: info.lastCheck ?? null, enabled: info.automaticEnabled, installed: info.installed,
    message: info.message ?? '' }
}
const manifest = JSON.parse(readFileSync(join(app, 'chrome-extension', 'manifest.json'), 'utf8'))
const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, value => String.fromCharCode(97 + parseInt(value, 16)))
const extensionOrigin = `chrome-extension://${extensionId}`
const host = '127.0.0.1'
const frontend = next({ dir: await ensureFrontend(app), dev: false, hostname: host, port })
await frontend.prepare()
const renderPage = frontend.getRequestHandler()
mkdirSync(dirname(database), { recursive: true })
const db = new DatabaseSync(database)
db.exec(`
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS works (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    series TEXT NOT NULL,
    UNIQUE (series, title)
  );
  CREATE TABLE IF NOT EXISTS plans (
    work_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (work_id, platform)
  );
  CREATE TABLE IF NOT EXISTS work_editions (
    work_id TEXT NOT NULL,
    edition TEXT NOT NULL CHECK (edition IN ('domestic', 'overseas')),
    paths TEXT NOT NULL,
    PRIMARY KEY (work_id, edition)
  );
  CREATE TABLE IF NOT EXISTS agent_tasks (
    id TEXT PRIMARY KEY,
    work_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'prepare',
    status TEXT NOT NULL DEFAULT 'queued',
    note TEXT NOT NULL DEFAULT '',
    result_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS agent_bots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    binding_json TEXT CHECK (binding_json IS NULL OR json_valid(binding_json))
  );
  CREATE TABLE IF NOT EXISTS desk_accounts (
    platform TEXT NOT NULL,
    account TEXT NOT NULL,
    canonical TEXT NOT NULL,
    PRIMARY KEY (platform, account)
  )
`)
const handoffs = createBotHandoffs(db, transaction)
const accountBindings = createAccountBindings(db, nowBeijing)
const bindingReads = new Set()
const piBotId = 'pi-local'
db.prepare('INSERT OR IGNORE INTO agent_bots (id, name) VALUES (?, ?)').run(piBotId, 'Pi 发布 Bot')
const readPiBot = db.prepare('SELECT * FROM agent_bots WHERE id = ?')
const saveBotBinding = db.prepare('UPDATE agent_bots SET binding_json = ? WHERE id = ?')
let bindingBot = false
const listEditions = db.prepare('SELECT work_id, edition, paths FROM work_editions')
const saveEdition = db.prepare('INSERT INTO work_editions VALUES (?, ?, ?) ON CONFLICT(work_id, edition) DO UPDATE SET paths = excluded.paths')
const getEdition = db.prepare('SELECT paths FROM work_editions WHERE work_id = ? AND edition = ?')
const listAccountAliases = db.prepare('SELECT platform, account, canonical FROM desk_accounts ORDER BY platform, canonical, account')
const saveAccountAlias = db.prepare('INSERT INTO desk_accounts VALUES (?, ?, ?) ON CONFLICT(platform, account) DO UPDATE SET canonical = excluded.canonical')
const removeAccountAlias = db.prepare('DELETE FROM desk_accounts WHERE platform = ? AND account = ?')
const emptyMaterialPaths = { video: '', cover: '', copy: '' }
const materialKinds = Object.keys(materialLabels)
const listPlans = db.prepare('SELECT payload FROM plans')
const savePlan = db.prepare('INSERT INTO plans VALUES (?, ?, ?) ON CONFLICT(work_id, platform) DO UPDATE SET payload = excluded.payload')
const removePlan = db.prepare('DELETE FROM plans WHERE work_id = ? AND platform = ?')
const listWorks = db.prepare('SELECT id, title, series FROM works')
const insertWork = db.prepare('INSERT OR IGNORE INTO works (id, title, series) VALUES (?, ?, ?)')
const listTaskRows = db.prepare('SELECT id, work_id, platform, mode, status, note, result_json, created_at, updated_at FROM agent_tasks ORDER BY updated_at DESC, created_at DESC')
const getTaskRow = db.prepare('SELECT id, work_id, platform, mode, status, note, result_json, created_at, updated_at FROM agent_tasks WHERE id = ?')
const findActiveTask = db.prepare("SELECT id FROM agent_tasks WHERE work_id = ? AND platform = ? AND status IN ('queued', 'running', 'awaiting_login', 'awaiting_user')")
const insertTaskRow = db.prepare('INSERT INTO agent_tasks (id, work_id, platform, mode, status, note, result_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
const updateTaskRow = db.prepare('UPDATE agent_tasks SET status = ?, note = ?, result_json = ?, updated_at = ? WHERE id = ?')
const removeTaskRow = db.prepare('DELETE FROM agent_tasks WHERE id = ?')
const activeTasksForChannel = db.prepare("SELECT * FROM agent_tasks WHERE work_id = ? AND platform = ? AND status IN ('queued', 'running', 'awaiting_login', 'awaiting_user')")
const latestTaskForChannel = db.prepare('SELECT id FROM agent_tasks WHERE work_id = ? AND platform = ? ORDER BY rowid DESC LIMIT 1')
const savedPageConflict = db.prepare(`SELECT id FROM agent_tasks WHERE id <> ? AND status IN ('queued', 'running', 'awaiting_login', 'awaiting_user')
  AND json_extract(result_json, '$.taskSpaceId') = ? AND json_extract(result_json, '$.pageLabel') = ? LIMIT 1`)
const agentTaskStates = {
  queued: '待 Agent 接单',
  running: 'Agent 填写中',
  awaiting_login: '待你登录',
  awaiting_user: '已填好 · 待你点发布',
  done: '已完成',
  failed: '需处理',
  cancelled: '已取消',
}
const activeTaskStatuses = new Set(['queued', 'running', 'awaiting_login', 'awaiting_user'])
const taskOrder = { awaiting_login: 0, awaiting_user: 1, running: 2, queued: 3, failed: 4, done: 5, cancelled: 6 }
const listStickerPlans = db.prepare("SELECT payload FROM plans WHERE platform = 'stickers'")
const stickerSync = createStickerSync({ db, catalog, hasTask: id => findActiveTask.get(id, 'stickers'),
  stickerPlans: () => listStickerPlans.all().map(row => JSON.parse(row.payload)) })
const trafficSync = createTrafficSync({ db, catalog, accountBinding: bindingForAccount })
// Include account conflicts here. The metrics view filters snapshots to the selected account.
const commentSnapshots = db.prepare(`SELECT DISTINCT work AS workId,platform,account,
  json_extract(payload,'$.platformWorkId') AS platformWorkId,json_extract(payload,'$.match') AS match
  FROM traffic_snapshots WHERE platform='douyin' AND json_extract(payload,'$.platformWorkId') IS NOT NULL`)
const workComments = createWorkComments({ db, accountBinding: bindingForAccount, catalog() {
  const { data } = catalog()
  return { works: data.works, snapshots: [...data.snapshots, ...commentSnapshots.all()] }
} })
const baselineCatalog = () => loadCatalog([], listWorks.all(), stickerSync.applySources)
let catalogAssets
function catalog() {
  const scan = loadCatalog(listPlans.all().map(row => JSON.parse(row.payload)), listWorks.all(), stickerSync.applySources)
  const byId = new Map(scan.data.works.map(work => [work.id, work]))
  scan.copyTexts = new Map()
  for (const work of byId.values()) {
    work.editions = Object.fromEntries(Object.keys(editionLabels).map(edition => [edition, {
      video: null, cover: null, copy: null, paths: { ...emptyMaterialPaths },
    }]))
  }
  for (const row of listEditions.all()) {
    const edition = byId.get(row.work_id)?.editions[row.edition]
    if (!edition) continue
    edition.paths = JSON.parse(row.paths)
    for (const kind of materialKinds) {
      const checked = inspectMaterial(workspace, edition.paths[kind], kind)
      if (!checked) continue
      const link = registerMaterial(scan.assets, checked.path, kind, editionLabels[row.edition] + materialLabels[kind])
      edition[kind] = link
      if (kind === 'copy') scan.copyTexts.set(link.href, checked.text)
    }
  }
  catalogAssets = scan.assets
  return scan
}
const staticFiles = new Map([
  ['/manifest.webmanifest', 'manifest.webmanifest'],
  ['/sw.js', 'sw.js'],
  ['/favicon.ico', 'favicon.ico'],
  ['/icons/workbench-192.png', 'icons/workbench-192.png'],
  ['/icons/workbench-512.png', 'icons/workbench-512.png'],
])
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.md': 'text/plain', '.txt': 'text/plain', '.json': 'application/json', '.mp4': 'video/mp4' }
const workspace = realpathSync(root)

function response(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

function file(res, path, fd) {
  const extension = extname(path).toLowerCase()
  const type = types[extension]
  if (!type) return response(res, 404, { error: '该文件无法预览。' })
  const headers = { 'Content-Type': /^(image|video)\//.test(type) ? type : `${type}; charset=utf-8`, 'Content-Length': (fd === undefined ? statSync(path) : fstatSync(fd)).size }
  if (extension === '.mp4') headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.split(/[\\/]/).pop())}`
  res.writeHead(200, headers)
  const stream = createReadStream(path, { fd, start: 0 })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

function previewMaterial(req, res, path, fd) {
  const size = fstatSync(fd).size
  const headers = { 'Content-Type': types[extname(path).toLowerCase()], 'Accept-Ranges': 'bytes' }
  let start = 0, end = size - 1
  if (req.headers.range) {
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
    if (!range || !(range[1] || range[2])) {
      closeSync(fd)
      return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
    }
    if (!range[1]) start = Math.max(0, size - Number(range[2]))
    else start = Number(range[1])
    end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end) {
      closeSync(fd)
      return res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  headers['Content-Length'] = end - start + 1
  res.writeHead(req.headers.range ? 206 : 200, headers)
  const stream = createReadStream(path, { fd, start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

async function input(req, limit = 16_384) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) return null
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return null }
}

async function requestObject(req, res, limit) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    response(res, 415, { error: '请提交 JSON 表单。' })
    return null
  }
  const body = await input(req, limit)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    response(res, 400, { error: '任务请求格式有误。' })
    return null
  }
  return body
}

async function dispatchBody(req, res) {
  const body = await requestObject(req, res)
  if (!body || body.model == null) return body
  const { provider, id } = body.model
  if (typeof provider !== 'string' || !provider || typeof id !== 'string' || !id) {
    response(res, 400, { error: '请选择模型列表中的提供方和模型。' })
    return null
  }
  let catalog
  try { catalog = await listAgentModels(workspace) } catch {
    response(res, 503, { error: '未能读取本机 Pi 模型列表，请重试或使用 Pi 默认模型。' })
    return null
  }
  const match = catalog.models.find(model => model.provider === provider && model.id === id)
  if (!match) {
    response(res, 400, { error: '这个模型已不在本机 Pi 可用列表中，请重新选择。' })
    return null
  }
  body.model = match
  return body
}

function textField(value, limit) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

function isWebLink(value) {
  try { return ['https:', 'http:'].includes(new URL(value).protocol) } catch { return false }
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false
  const time = Date.parse(`${value}Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 16) === value
}

function assetPath(candidate) {
  if (!candidate) return null
  try {
    const path = realpathSync(candidate)
    const location = relative(workspace, path)
    return location.startsWith('..') || isAbsolute(location) ? null : path
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}

function nowBeijing(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date)
  const get = type => parts.find(p => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`
}

function validSavedPage(result) {
  return Number.isSafeInteger(result.taskSpaceId) && result.taskSpaceId > 0 &&
    typeof result.pageLabel === 'string' && /^p\d+$/.test(result.pageLabel)
}

function systemInterruption(result) {
  if (Object.hasOwn(result, 'interruption')) return ['timeout', 'exit', 'restart'].includes(result.interruption)
  // Exact messages emitted by older runners; arbitrary mentions of a timeout are not evidence.
  return [
    '填表超过时限未完成，已终止后台任务并交还浏览器空间。请核对原页面后重试。',
    'Pi 已退出，尚未回写填表结果。请核对浏览器页面后重新派发。',
    '工作台在任务执行期间重启。请核对已打开的发布页后重新派发。',
  ].includes(result.message)
}

function preparationRecoveryProblem(row, result, details, publishedCheck = false) {
  const interruptedLogin = row.status === 'awaiting_login' &&
    (result.resumeFromPage === true || result.resumeFromCheckpoint === true) && systemInterruption(result)
  if (row.mode !== 'prepare' || !['failed', 'awaiting_login'].includes(row.status) ||
      (publishedCheck && row.status !== 'failed' && !interruptedLogin)) {
    return '这条任务当前不能恢复，请刷新队列。'
  }
  if ((row.status === 'failed' || publishedCheck || interruptedLogin) &&
      (!systemInterruption(result) || latestTaskForChannel.get(row.work_id, row.platform)?.id !== row.id)) {
    return '只能恢复同作品同平台最新的系统中断任务。'
  }
  if ((row.status === 'failed' || publishedCheck) && result.autoStart !== true) return '这条任务没有自动准备的系统中断记录。'
  if (row.status === 'failed' && !publishedCheck && (typeof result.preparationKey !== 'string' || !result.preparationKey.trim())) return '原任务缺少准备素材指纹，请先核对平台状态。'
  if (result.receipt || result.receiptRecovery || result.manualPublished) return '任务已进入发布核对，不能继续填表。'
  if (activeTasksForChannel.all(row.work_id, row.platform).some(other => other.id !== row.id) || runner.activeTaskId() === row.id) {
    return '该作品和平台已有其他执行任务，请等待其结束后核对。'
  }
  if (!details || details.blocked) return details?.blocked || '找不到任务对应的作品或平台。'
  return ''
}

function resumeProblem(row, result, details) {
  const problem = preparationRecoveryProblem(row, result, details)
  if (problem) return problem
  if (!validSavedPage(result)) return '没有有效的原浏览器空间和页签，不能继续原页。'
  if (savedPageConflict.get(row.id, result.taskSpaceId, result.pageLabel)) return '原页面已被其他任务使用，不能接管。'
  return ''
}

function trustedReceiptAccount(result, details) {
  if (result.accountBinding) return result.accountBinding.account
  const names = new Set([result.expectedAccount, result.botBinding?.account, details?.channel.account, details?.channel.configuredAccount]
    .filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))
  return names.size === 1 ? [...names][0] : ''
}

function recoveryReceiptMaterials(result, details) {
  const materials = result.preparedMaterials ?? (!details?.materialError ? details?.materials : null)
  return materials && typeof materials === 'object' && !Array.isArray(materials) &&
    typeof materials.title === 'string' && materials.title.trim() ? materials : null
}

function receiptRecoveryProblem(row, result, details) {
  return preparationRecoveryProblem(row, result, details, true) ||
    (!recoveryReceiptMaterials(result, details) ? '缺少可核对的可信作品文案。' : '')
}

function hydrateTask(row, snapshotCatalog) {
  let result = {}
  try { result = JSON.parse(row.result_json || '{}') } catch { result = {} }
  const details = publishDetails(row.work_id, row.platform, snapshotCatalog)
  const materialChanged = Boolean(row.mode === 'prepare' && result.preparationKey && details?.materialKey && result.preparationKey !== details.materialKey)
  const canResume = !resumeProblem(row, result, details)
  const canCheckPublished = !receiptRecoveryProblem(row, result, details)
  if (details && ['awaiting_user', 'done'].includes(row.status)) {
    const materials = result.preparedMaterials ?? (row.mode === 'prepare' && result.receiptRecovery === true && result.manualPublished === true ? result.receiptMaterials : null)
    if (materials) details.materials = materials
  }
  return {
    id: row.id,
    workId: row.work_id,
    platform: row.platform,
    mode: row.mode,
    status: row.status,
    statusLabel: agentTaskStates[row.status] ?? row.status,
    autoStart: result.autoStart === true,
    ...(result.botId && { botId: result.botId }),
    ...(row.status === 'awaiting_user' && runner.checkingReceipt(row.id) && { receiptChecking: true }),
    materialChanged, canResume, canCheckPublished,
    note: row.note,
    result,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    details,
  }
}

// Older agents recorded a handed-off login page as a failure with its location in prose.
function restoreLoginHandoffs() {
  const latestFailures = db.prepare(`SELECT t.* FROM agent_tasks t WHERE t.status = 'failed'
    AND NOT EXISTS (SELECT 1 FROM agent_tasks newer WHERE newer.work_id = t.work_id
      AND newer.platform = t.platform AND newer.rowid > t.rowid)`).all()
  for (const row of latestFailures) {
    const result = JSON.parse(row.result_json)
    const match = /已交还登录页[（(]浏览器空间\s*(\d+)[，,]\s*(p\d+)[）)]/.exec(result.message)
    if (!match || result.resumeAfterLogin || findActiveTask.get(row.work_id, row.platform)) continue
    const details = publishDetails(row.work_id, row.platform)
    if (!details || details.blocked) continue
    const now = nowBeijing()
    result.taskSpaceId = Number(match[1])
    result.pageLabel = match[2]
    result.message = result.message.replace(/在工作台重新发起该任务/, '回工作台点「已登录，继续填写」')
    result.log = [...(result.log || []).slice(-19), { at: now, status: 'awaiting_login', text: '已保留原登录页，等待你确认登录。' }]
    updateTaskRow.run('awaiting_login', row.note, JSON.stringify(result), now, row.id)
  }
}

function listAgentTasks({ status = '', activeOnly = false } = {}) {
  const snap = catalog()
  return listTaskRows.all()
    .filter(row => {
      if (status && row.status !== status) return false
      if (activeOnly && !activeTaskStatuses.has(row.status)) return false
      return true
    })
    .map(row => hydrateTask(row, snap))
    .sort((a, b) => (taskOrder[a.status] ?? 9) - (taskOrder[b.status] ?? 9) || b.updatedAt.localeCompare(a.updatedAt))
}

function piBot() {
  const row = readPiBot.get(piBotId)
  const binding = row.binding_json && JSON.parse(row.binding_json)
  const active = getTaskRow.get(runner.activeTaskId())
  const working = active?.status === 'running' && JSON.parse(active.result_json).botId === piBotId
  const accounts = accountBindings.list()
  const status = working ? 'running' : !agentPiAvailable() ? 'unavailable' : binding || accounts.length ? 'ready' : 'unbound'
  return { id: row.id, name: row.name, platforms: [...new Set(['youtube', ...accounts.map(account => account.platform)])], binding, accountCount: accounts.length, status, ...handoffs.profile(row.id) }
}

function assignPiBot(platform, channel, accountBinding) {
  const { binding, status, profile, profileRevision } = piBot()
  const owner = { botId: piBotId, botProfile: { ...profile, revision: profileRevision } }
  if (status === 'unavailable') return { error: '找不到本机 Pi，请检查安装后重试。' }
  if (accountBinding) return { ...owner, accountProtocol: 1, accountBinding,
    expectedAccount: accountBinding.account,
    ...(platform === 'youtube' && { botBinding: { account: accountBinding.displayName, channelId: accountBinding.nativeId, boundAt: accountBinding.verifiedAt } }) }
  if (platform !== 'youtube' || !binding) return owner
  const aliases = accountAliasMap()
  const account = resolveAccountAlias(platform, binding.account, aliases)
  if ([channel.account, channel.configuredAccount].some(name => name && resolveAccountAlias(platform, name, aliases) !== account)) {
    return { error: '作品的 YouTube 账号与 Pi 发布 Bot 当前绑定的频道不一致。' }
  }
  return { ...owner, botBinding: binding }
}

function catalogPayload() {
  const snap = catalog()
  const agentTasks = listTaskRows.all()
    .map(row => hydrateTask(row, snap))
    .sort((a, b) => (taskOrder[a.status] ?? 9) - (taskOrder[b.status] ?? 9) || b.updatedAt.localeCompare(a.updatedAt))
  const accountAliases = listAccountAliases.all()
  return { ...snap.data, snapshots: trafficSync.mergeSnapshots(snap.data), followerSnapshots: trafficSync.followerSnapshots(), workspace, extensionDirectory: join(app, 'chrome-extension'), agentTasks, agentBots: [piBot()], handoffSummary: handoffs.summary(), agentTaskStates, agentVersion: queueVersion(), accountAliases, accountRegistry: accountAliases.filter(row => row.account === row.canonical) }
}

function accountAliasMap(aliases = listAccountAliases.all()) {
  const map = new Map()
  for (const row of aliases) {
    map.set(JSON.stringify([row.platform, row.account]), row.canonical)
    map.set(JSON.stringify([row.platform, canonicalAccount(row.platform, row.account)]), row.canonical)
  }
  return map
}

function resolveAccountAlias(platform, account, aliases = accountAliasMap()) {
  const value = canonicalAccount(platform, account)
  if (!value) return ''
  const canonical = aliases.get(JSON.stringify([platform, value]))
  return canonical || value
}

function bindingForAccount(platform, account, identity) {
  if (identity) return accountBindings.forIdentity(platform, identity)
  const canonical = resolveAccountAlias(platform, account)
  return accountBindings.forAccount(platform, canonical) || accountBindings.forIdentity(platform, accountBindings.knownIdentity(platform, canonical))
}

function historicalAccountConflict(platform, groups, aliases) {
  const identities = new Set()
  function include(account, identity) {
    if (!groups.includes(resolveAccountAlias(platform, account, aliases)) || !identity?.nativeType || !identity?.nativeId) return
    identities.add(JSON.stringify([identity.nativeType, identity.nativeId]))
  }
  for (const row of listPlans.all()) {
    const plan = JSON.parse(row.payload)
    if (plan.platform === platform) include(plan.account, plan.accountIdentity)
  }
  for (const row of listTaskRows.all()) {
    if (row.platform !== platform) continue
    const result = JSON.parse(row.result_json)
    if (result.accountBinding) include(result.accountBinding.account, result.accountBinding)
    else if (platform === 'youtube' && result.botBinding?.channelId) include(result.botBinding.account, { nativeType: 'youtube.channel', nativeId: result.botBinding.channelId })
  }
  return identities.size > 1 ? '历史任务或回执已核实为不同真实账号，不能合并这些名称。' : ''
}

function accountsPayload() {
  const aliases = listAccountAliases.all()
  const aliasMap = accountAliasMap(aliases)
  const rows = new Map()
  function add(platform, account, source) {
    const canonical = resolveAccountAlias(platform, account, aliasMap)
    if (!canonical) return
    const key = JSON.stringify([platform, account?.trim?.() || canonical])
    const existing = rows.get(key) ?? { platform, account: account?.trim?.() || canonical, canonical, sources: [], registered: false }
    if (!existing.sources.includes(source)) existing.sources.push(source)
    rows.set(key, existing)
  }
  for (const row of aliases) add(row.platform, row.account, '手动登记')
  const snap = catalog()
  for (const follower of trafficSync.followerSnapshots()) add(follower.platform, follower.account, '粉丝快照')
  for (const work of snap.data.works) {
    for (const [platform, channel] of Object.entries(work.channels ?? {})) {
      for (const value of [channel?.account, channel?.configuredAccount]) add(platform, value, '作品回执')
    }
  }
  for (const record of trafficSync.state().accounts ?? []) add(record.platform, record.account, '账号盘点')
  for (const row of aliases) add(row.platform, row.canonical, '归属目标')
  const bindings = accountBindings.list()
  for (const binding of bindings) add(binding.platform, binding.account, '登录环境')
  for (const row of rows.values()) row.binding = bindings.find(binding => binding.platform === row.platform && binding.account === row.canonical) ?? null
  const list = [...rows.values()].sort((a, b) =>
    a.platform.localeCompare(b.platform) || a.canonical.localeCompare(b.canonical, 'zh-CN') || a.account.localeCompare(b.account, 'zh-CN'))
  return { accounts: list, aliases, bindings, supportedPlatforms: accountBindingPlatforms }
}

function updateAccounts(body) {
  const action = textField(body?.action, 20)
  const platform = textField(body?.platform, 40)
  if (!snapPlatformIds().includes(platform)) return { errorStatus: 400, error: '请选择工作台支持的平台。' }
  if (action === 'add') {
    const account = textField(body?.account, 128)
    if (!account) return { errorStatus: 400, error: '请填写账号名称。' }
    const canonical = resolveAccountAlias(platform, account)
    const existing = listAccountAliases.all().find(row => row.platform === platform && row.account === account)
    if (!existing) saveAccountAlias.run(platform, account, canonical)
    return { account, canonical }
  }
  if (action === 'merge') {
    const canonicalInput = textField(body?.canonical, 128)
    const aliases = Array.isArray(body?.aliases) ? [...new Set(body.aliases.map(value => textField(value, 128)).filter(Boolean))] : []
    const canonical = canonicalAccount(platform, canonicalInput)
    if (!canonical || aliases.length < 2 || !aliases.includes(canonicalInput) || aliases.some(value => !canonicalAccount(platform, value))) {
      return { errorStatus: 400, error: '请选择至少两个账号，并指定其中一个为统一后的名称。' }
    }
    const currentAliases = accountAliasMap()
    const groups = [...new Set(aliases.map(value => resolveAccountAlias(platform, value, currentAliases)))]
    const conflict = accountBindings.mergeProblem(platform, groups) || historicalAccountConflict(platform, groups, currentAliases)
    if (conflict) return { errorStatus: 409, error: conflict }
    const members = new Set([...aliases, ...listAccountAliases.all().filter(row => row.platform === platform && groups.includes(resolveAccountAlias(platform, row.account, currentAliases))).map(row => row.account), ...groups])
    accountBindings.rename(platform, groups, canonical)
    for (const value of members) saveAccountAlias.run(platform, canonicalAccount(platform, value), canonical)
    saveAccountAlias.run(platform, canonical, canonical)
    return { canonical, aliases: aliases.length }
  }
  if (action === 'reset') {
    const account = textField(body?.account, 128)
    if (!account) return { errorStatus: 400, error: '请选择要恢复默认归属的账号。' }
    const result = removeAccountAlias.run(platform, canonicalAccount(platform, account))
    if (!result.changes) return { errorStatus: 404, error: '该账号没有自定义归属。' }
    return { account }
  }
  return { errorStatus: 400, error: '请选择账号操作。' }
}

function snapPlatformIds() {
  return baselineCatalog().data.platforms.map(platform => platform.id)
}

function publishDetails(workId, platformId, preloaded) {
  const { assets, data, copyTexts } = preloaded ?? catalog()
  const work = data.works.find(work => work.id === workId)
  const platform = data.platforms.find(item => item.id === platformId)
  if (!work || !platform) return null
  const channel = work.channels[platformId] ?? { status: 'pending' }
  const edition = editionForPlatform(platformId)
  const configured = work.editions[edition]
  const errors = [...(channel.assetErrors ?? [])]
  for (const kind of materialKinds) {
    if (configured.paths[kind] && !configured[kind] && !(kind !== 'copy' && channel[kind])) {
      errors.push(`${editionLabels[edition]}${materialLabels[kind]}文件无效，请重新选择。`)
    }
  }
  const video = channel.video ?? configured.video ?? work.video
  const cover = channel.cover ?? configured.cover
  const covers = cover ? [cover] : [work.cover, ...(work.covers ?? [])]
  let draft = configured.paths.copy ? configured.copy : channel.copyFile ?? work.copy
  let copyChannel = channel
  if (configured.copy) {
    const copyText = copyForPlatform(copyTexts.get(configured.copy.href), platformId)
    if (!copyText) errors.push(`${editionLabels[edition]}文案缺少唯一可用的${platform.name}章节。`)
    copyChannel = { ...channel, body: '', copyText, copyFile: configured.copy }
  } else if (!configured.paths.copy && !channel.copyText && !channel.body && draft) {
    const usedByOtherChannel = !channel.copyFile && Object.values(work.channels).some(other => other.copyFile?.href === draft.href)
    const source = assets.get(draft.href.slice('/asset/'.length))
    const text = source && inspectMaterial(workspace, relative(workspace, source), 'copy')?.text
    const copyText = text && copyForPlatform(text, platformId, usedByOtherChannel)
    if (copyText) copyChannel = { ...channel, copyText }
    else if (usedByOtherChannel) draft = null
  }
  const assetsForPublish = []
  for (const [role, links] of [['video', [video]], ['cover', covers], ['attachment', channel.assets ?? []]]) {
    for (const asset of links.filter(Boolean)) {
      const path = assetPath(assets.get(asset.href.slice('/asset/'.length)))
      if (path) assetsForPublish.push({ ...asset, role, path })
      else if (asset === channel[role] || asset === configured[role]) errors.push(`${materialLabels[role]}文件无效，请重新选择。`)
    }
  }
  const materialError = errors.join(' ')
  const materials = materialError ? { title: '', body: '', topics: '', sourceText: '' } : publishMaterial(work, copyChannel)
  const files = assetsForPublish.map(asset => {
    const stat = statSync(asset.path, { throwIfNoEntry: false })
    return [asset.href, stat?.size, stat?.mtimeMs]
  })
  const materialKey = createHash('sha256').update(JSON.stringify([files, draft?.href, materials, materialError])).digest('hex')
  return {
    edition, materialKey,
    work: { id: work.id, title: work.title, series: work.series },
    platform: { ...platform, upload: publishingPages[platformId] },
    channel: { ...copyChannel, statusLabel: states[channel.status] },
    materialError,
    blocked: (Object.hasOwn(blockedPublish, channel.status) ? blockedPublish[channel.status] : '') || materialError,
    materials,
    assets: materialError ? [] : assetsForPublish,
    draft: materialError ? null : draft,
  }
}

// Read the current task and plan under the same write lock as their updates.
function transaction(operation) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec(result.error ? 'ROLLBACK' : 'COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function materialFingerprint(path) {
  const stat = path && statSync(path, { throwIfNoEntry: false })
  return stat?.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : null
}

function qualityMaterialsChanged(packet) {
  return packet.assets.some(asset => {
    if (!asset.fingerprint) return false
    const current = materialFingerprint(assetPath(asset.path))
    return !current || current.size !== asset.fingerprint.size || current.mtimeMs !== asset.fingerprint.mtimeMs
  })
}

async function runQualityHandoff(start) {
  const controller = new AbortController()
  const id = start.handoff.id
  qualityRuns.set(id, controller)
  try {
    const packet = start.handoff.packet
    const report = await inspectQuality(packet, { signal: controller.signal })
    const error = qualityMaterialsChanged(packet) ? '质检期间素材已变更，请重新检查最新版本。' : ''
    return handoffs.finishQuality(id, start.runToken, error ? undefined : report, error)
  } catch {
    return handoffs.finishQuality(id, start.runToken, undefined, '素材质检未完成，请重新检查。')
  } finally { qualityRuns.delete(id) }
}

function workHandoffPacket(work, platform, snap) {
  const packet = { version: 1, work: { id: work.id, title: work.title, series: work.series }, assets: [] }
  if (platform) {
    const draft = publishDetails(work.id, platform, snap)
    packet.platform = { id: platform, name: draft.platform.name }
    packet.materials = draft.materials
    packet.assets = draft.assets.map(({ role, title, path }) => ({ role, title, path, fingerprint: materialFingerprint(path) }))
    const copyPath = draft.draft && assetPath(snap.assets.get(draft.draft.href.slice('/asset/'.length)))
    if (copyPath) packet.assets.push({ role: 'copy', title: draft.draft.title, path: copyPath, fingerprint: materialFingerprint(copyPath) })
    return packet
  }
  const used = new Set()
  function collect(scope, selected) {
    const covers = [selected.cover, ...(selected.covers ?? [])]
    for (const [role, links] of [['video', [selected.video]], ['cover', covers], ['copy', [selected.copy, selected.copyFile]], ['attachment', selected.assets ?? []]]) {
      for (const { href, title } of links.filter(Boolean)) {
        const path = assetPath(snap.assets.get(href.slice('/asset/'.length)))
        if (!path || used.has(path)) continue
        used.add(path)
        packet.assets.push({ role, title, scope, path, fingerprint: materialFingerprint(path) })
      }
    }
  }
  collect('通用', work)
  for (const [edition, material] of Object.entries(work.editions)) collect(editionLabels[edition], material)
  for (const [id, channel] of Object.entries(work.channels)) collect(snap.data.platforms.find(item => item.id === id)?.name || id, channel)
  return packet
}

function normalizedMaterialPaths(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== materialKinds.length) return null
  const paths = {}
  for (const kind of materialKinds) {
    if (!Object.hasOwn(input, kind) || (input[kind] !== null && typeof input[kind] !== 'string')) return null
    paths[kind] = (input[kind] ?? '').trim().replaceAll('\\', '/')
  }
  return paths
}

function updateEdition(body) {
  const paths = normalizedMaterialPaths(body?.paths)
  const compare = body && Object.hasOwn(body, 'expectedPaths')
  const expected = compare && normalizedMaterialPaths(body.expectedPaths)
  if (typeof body?.edition !== 'string' || !Object.hasOwn(editionLabels, body.edition) || !paths || (compare && !expected)) {
    return { errorStatus: 400, error: '请提交版本及成片、封面、文案的完整路径表单。' }
  }
  const { workId, edition } = body
  if (!baselineCatalog().data.works.some(work => work.id === workId)) return { errorStatus: 404, error: '找不到这件作品。' }
  return transaction(() => {
    if (compare) {
      const row = getEdition.get(workId, edition)
      const current = row ? JSON.parse(row.paths) : emptyMaterialPaths
      if (materialKinds.some(kind => current[kind] !== expected[kind])) {
        return { errorStatus: 409, error: `${editionLabels[edition]}的素材路径已更新，请重新打开表单后保存。` }
      }
    }
    for (const kind of materialKinds) {
      if (paths[kind] && !inspectMaterial(workspace, paths[kind], kind)) {
        return { errorStatus: 400, error: `${materialLabels[kind]}须为工作区内可读取的普通素材文件。` }
      }
    }
    saveEdition.run(workId, edition, JSON.stringify(paths))
    return {}
  })
}

function recoverInterruptedReceipt(row) {
  const prev = JSON.parse(row.result_json)
  const details = publishDetails(row.work_id, row.platform)
  const problem = receiptRecoveryProblem(row, prev, details)
  if (problem) return { errorStatus: 409, error: problem }
  const now = nowBeijing()
  const message = '已按用户确认安排只读核对平台发布结果。'
  const log = Array.isArray(prev.log) ? [...prev.log] : []
  if (!log.some(entry => entry.status === row.status && entry.text === prev.message)) {
    log.push({ at: row.updated_at, status: row.status, text: prev.message || '系统中断，尚未回写准备结果。' })
  }
  log.push({ at: now, status: 'awaiting_user', text: message })
  const expectedAccount = prev.expectedAccount || trustedReceiptAccount(prev, details)
  const result = { ...prev, receiptMaterials: recoveryReceiptMaterials(prev, details),
    receiptRecovery: true, manualPublished: true, autoStart: true, receiptImmediate: true,
    receiptAttempts: 0, receiptNextCheckAt: Date.now(), message, log,
    ...(expectedAccount && { expectedAccount }),
  }
  updateTaskRow.run('awaiting_user', row.note, JSON.stringify(result), now, row.id)
  return { taskId: row.id, status: 'awaiting_user', watching: true, message }
}

function requestImmediateReceipt(row, manualPublished = false) {
  const prev = JSON.parse(row.result_json)
  const checking = runner.checkingReceipt(row.id)
  const message = checking ? '正在核对平台发布结果。' : '等待立即核对平台发布结果。'
  if (!checking && !prev.receiptImmediate) {
    updateTaskRow.run('awaiting_user', row.note, JSON.stringify({
      ...prev, autoStart: true, receiptImmediate: true, receiptAttempts: 0,
      receiptNextCheckAt: Date.now(), message,
      ...(manualPublished && { manualPublished: true }),
    }), nowBeijing(), row.id)
  } else if (manualPublished && !prev.manualPublished) {
    updateTaskRow.run('awaiting_user', row.note, JSON.stringify({ ...prev, manualPublished: true }), row.updated_at, row.id)
  }
  return { taskId: row.id, status: 'awaiting_user', watching: true, message }
}

function retryTask(row, body = {}) {
  const reply = textField(body?.reply, 500)
  if (reply.length < 4) return { errorStatus: 400, error: '请填写回复，说明已改动的素材、平台状态或下一步。' }
  if (!row || !['failed', 'cancelled'].includes(row.status)) return { errorStatus: 409, error: '只有已失败或已取消的任务可以回复或重新派发。' }
  const previous = JSON.parse(row.result_json)
  if (body?.dispatch === false) {
    const now = nowBeijing()
    const log = Array.isArray(previous.log) ? previous.log.slice(-19) : []
    log.push({ at: now, status: row.status, text: `人工回复：${reply}` })
    updateTaskRow.run(row.status, row.note, JSON.stringify({ ...previous, userReply: reply, userReplyAt: now, log }), now, row.id)
    return { recorded: true, task: hydrateTask(getTaskRow.get(row.id)) }
  }
  const details = publishDetails(row.work_id, row.platform)
  if (!details) return { errorStatus: 404, error: '找不到任务对应的作品或平台。' }
  if (details.blocked) return { errorStatus: 409, error: details.blocked }
  const binding = previous.accountBinding
  if (binding && ((previous.accountProtocol != null && previous.accountProtocol !== 1) || !validAccountBinding(binding, row.platform))) {
    return { errorStatus: 409, error: '原任务的账号环境记录不完整，请先核对账号后再派发。' }
  }
  if (findActiveTask.get(row.work_id, row.platform)) return { errorStatus: 409, error: '该作品和平台已有活动任务，请等待其结束后再派发。' }
  // A repeated click or the same reply must not reproduce the same failure silently.
  if (previous.userReply === reply) return { errorStatus: 409, error: '与上次回复相同，未改变任何条件；请补充新情况或改用核对已发。' }
  const depth = (Number.isInteger(previous.retryDepth) ? previous.retryDepth : 0) + 1
  if (depth > 3) return { errorStatus: 409, error: '该任务已按回复重新派发 3 次。请直接到平台处理，或核对已发后结束任务。' }
  const id = `task-${randomUUID().slice(0, 8)}`
  const now = nowBeijing()
  const message = '已按你的回复重新派发，等待 Agent 重新准备发布页。'
  const result = {
    ...(previous.botId ? { botId: previous.botId } : {}),
    ...(previous.botProfile ? { botProfile: previous.botProfile } : {}),
    ...(previous.botBinding ? { botBinding: previous.botBinding } : {}),
    ...(binding && { accountProtocol: 1, accountBinding: binding, expectedAccount: binding.account }),
    ...(previous.expectedAccount && !binding && { expectedAccount: previous.expectedAccount }),
    model: previous.model ?? null, autoStart: true, retryOf: row.id, retryDepth: depth, userReply: reply, message,
    log: [{ at: now, status: 'queued', text: `由任务 ${row.id} 重新派发，回复：${reply}` }],
  }
  insertTaskRow.run(id, row.work_id, row.platform, 'prepare', 'queued', row.note, JSON.stringify(result), now, now)
  // Keep the reply on the source record so the history shows what was told to the Bot
  // and an identical reply cannot reproduce the same failure.
  const log = Array.isArray(previous.log) ? previous.log.slice(-19) : []
  log.push({ at: now, status: row.status, text: `人工回复：${reply}；已按回复重新派发 ${id}` })
  updateTaskRow.run(row.status, row.note, JSON.stringify({ ...previous, userReply: reply, userReplyAt: now, retryDepth: depth, log }), now, row.id)
  return { id, task: hydrateTask(getTaskRow.get(id)), catalog: catalogPayload() }
}

function watchPublication(workId, platform, model, { immediate = false, manualPublished = false, accountSelection } = {}) {
  const snap = catalog()
  const work = snap.data.works.find(item => item.id === workId)
  if (!work || !snap.data.platforms.some(item => item.id === platform)) {
    return { errorStatus: 404, error: '找不到该作品或发布平台。' }
  }
  const channel = work.channels[platform] ?? {}
  if (Object.hasOwn(blockedPublish, channel.status)) {
    return { taskId: null, status: channel.status, watching: false, message: blockedPublish[channel.status] }
  }
  const [existing] = activeTasksForChannel.all(workId, platform)
  if (existing) {
    if (immediate && existing.status === 'awaiting_user') return requestImmediateReceipt(existing, manualPublished)
    const watching = existing.status === 'awaiting_user' && JSON.parse(existing.result_json).autoStart === true
    return { taskId: existing.id, status: existing.status, watching,
      message: watching ? '已在自动核对发布回执。' : `已有活动任务（${agentTaskStates[existing.status]}），尚未启动自动核对。` }
  }

  const details = publishDetails(workId, platform, snap)
  if (details.materialError) return { errorStatus: 409, error: details.materialError }
  const accounts = new Set()
  function collectAccounts(source) {
    for (const value of [source.account, source.configuredAccount]) {
      if (typeof value === 'string' && value.trim()) accounts.add(value.trim())
    }
  }
  collectAccounts(channel)
  if (!accounts.size) {
    for (const item of snap.data.works) {
      const previous = item.channels[platform]
      if (item.series === work.series && liveStates.includes(previous?.status)) collectAccounts(previous)
    }
  }
  const expectedAccount = accounts.size === 1 ? [...accounts][0] : ''
  const availableBindings = accountBindings.list().filter(row => row.platform === platform)
  const inferred = expectedAccount ? accountBindings.forAccount(platform, resolveAccountAlias(platform, expectedAccount)) : availableBindings.length === 1 ? availableBindings[0] : null
  const target = accountBindings.select(platform, accountSelection ?? (inferred && { id: inferred.id, revision: inferred.revision }), details.channel, resolveAccountAlias)
  if (target.error) return target
  const taskId = `task-${randomUUID().replaceAll('-', '')}`
  const now = nowBeijing()
  const status = 'awaiting_user'
  const message = manualPublished ? '已安排立即核对手动发布的平台回执。' : '已安排自动核对发布回执，请在平台完成发布。'
  const result = {
    preparedMaterials: details.materials, autoStart: true, model: model ?? null, expectedAccount, handedOffAt: now, message,
    ...(target.binding && { accountProtocol: 1, accountBinding: target.binding, expectedAccount: target.binding.account }),
    ...(manualPublished ? { manualPublished: true } : {}),
    ...(immediate ? { receiptImmediate: true, receiptAttempts: 0, receiptNextCheckAt: Date.now() } : {}),
    log: [{ at: now, status, text: message }],
  }
  insertTaskRow.run(taskId, workId, platform, 'receipt', status, '', JSON.stringify(result), now, now)
  return { taskId, status, watching: true, message }
}

function saveTaskUpdate(row, status, body, receipt, verified = false, preparation = {}) {
  const prev = JSON.parse(row.result_json)
  const now = nowBeijing()
  const summary = receipt && ['已登记回执', states[receipt.status], receipt.submittedAt.replace('T', ' '), receipt.account, receipt.evidence].filter(Boolean).join(' · ')
  const message = (!verified && textField(body.message, 600)) || summary || ''
  const log = Array.isArray(prev.log) ? prev.log.slice(-19) : []
  if (message || status !== row.status) log.push({ at: now, status, text: message || agentTaskStates[status] })
  const result = {
    ...prev, ...preparation, message: message || prev.message || agentTaskStates[status], log,
    ...(status === 'awaiting_user' && row.status !== status ? { handedOffAt: now } : {}),
    ...(body.taskSpaceId != null ? { taskSpaceId: Number(body.taskSpaceId) } : {}),
    ...(body.pageLabel ? { pageLabel: textField(body.pageLabel, 40) } : {}),
    ...(body.screenshotPath ? { screenshotPath: textField(body.screenshotPath, 400) } : {}),
    ...(receipt ? { receipt, receiptUrl: receipt.url } : {}),
  }
  const note = typeof body.note === 'string' ? textField(body.note, 500) : row.note
  updateTaskRow.run(status, note, JSON.stringify(result), now, row.id)
}

function handoffMinute(task) {
  const { handedOffAt, log } = JSON.parse(task.result_json)
  // Older tasks recorded the transition in the log. Later notes can advance updated_at.
  const handoffLog = Array.isArray(log) ? log[log.findLastIndex(entry => entry.status !== 'awaiting_user') + 1] : null
  const at = handedOffAt || handoffLog?.at || task.updated_at
  // Opening the publisher and registering a manual watch can straddle a minute boundary.
  if (task.mode === 'receipt') {
    const opened = Date.parse(`${at.replace(' ', 'T')}+08:00`)
    if (Number.isFinite(opened)) return nowBeijing(new Date(opened - 5_000)).slice(0, 16).replace(' ', 'T')
  }
  return at.slice(0, 16).replace(' ', 'T')
}

function recordReceipt(workId, platformId, receiptBody, task, update = {}, verified = false) {
  const draft = publishDetails(workId, platformId)
  if (!draft) return { errorStatus: 404, error: '找不到该作品或发布平台。' }
  const { channel, platform } = draft
  if (!verified && ((!task && activeTasksForChannel.all(workId, platformId).some(row => JSON.parse(row.result_json).accountProtocol != null)) || (task && JSON.parse(task.result_json).accountProtocol != null))) {
    return { errorStatus: 409, error: '这条任务已指定账号环境，请通过原任务核对回执。' }
  }
  const allowed = platform.id === 'stickers' ? ['queued', 'listed'] : ['queued', 'published']
  if (!allowed.includes(receiptBody?.status) || channel.status === 'skipped' ||
      (channel.status === 'approved' && receiptBody.status === 'queued')) {
    return { errorStatus: 409, error: '该作品当前无法登记这个发布状态。' }
  }
  const invalid = verified ? 409 : 400
  const { status } = receiptBody
  const url = textField(receiptBody.url, 2000)
  if ((verified && receiptBody.url != null && (typeof receiptBody.url !== 'string' || receiptBody.url.trim() !== url)) || (url && !validReceiptUrl(url, platform.id))) {
    return { errorStatus: invalid, error: `请填写${platform.name}的作品链接。` }
  }
  const account = textField(receiptBody.account, 100)
  const evidence = textField(receiptBody.evidence, 600) || textField(update.message, 600)
  const submittedAt = textField(receiptBody.submittedAt, 20)
  const sameStatus = channel.status === status
  const savedTime = (channel.submittedAt || channel.publishedAt || '').replace(' ', 'T')
  const repeat = sameStatus && (liveStates.includes(status) || Boolean(savedTime))
  const boundReceipt = verified && Boolean(JSON.parse(task.result_json).botBinding || JSON.parse(task.result_json).accountBinding)
  if ((verified || submittedAt || !repeat) && !validDate(submittedAt)) {
    return { errorStatus: invalid, error: '请填写平台实际显示的北京时间。' }
  }
  if (verified) {
    if (!account || account !== receiptBody.account.trim() || !evidence || submittedAt > nowBeijing().slice(0, 16).replace(' ', 'T')) {
      return { errorStatus: 409, error: '核对回执需要平台实际时间、账号和证据说明。' }
    }
    const { expectedAccount, manualPublished, botBinding, checkpoint, accountBinding, accountProtocol } = JSON.parse(task.result_json)
    if (accountProtocol != null || accountBinding) {
      const problem = receiptIdentityProblem(accountBinding, platformId, receiptBody.accountIdentity)
      if (problem) return { errorStatus: 409, error: problem }
    }
    if (botBinding && (receiptBody.channelId !== botBinding.channelId || !checkpoint?.videoId || receiptBody.videoId !== checkpoint.videoId)) {
      return { errorStatus: 409, error: '频道或作品 ID 与 Bot 登记的草稿不一致。' }
    }
    if (!accountBinding && ((expectedAccount && account !== expectedAccount) ||
        (task.mode === 'receipt' && channel.configuredAccount && account !== channel.configuredAccount.trim()))) {
      return { errorStatus: 409, error: '平台账号与任务的目标账号不一致。' }
    }
    const handedOff = handoffMinute(task)
    if (!manualPublished && validDate(handedOff) && submittedAt < handedOff) {
      return { errorStatus: 409, error: '平台显示的时间早于本次任务交还时间，请核对是否为同名旧作品。' }
    }
  }
  if (((verified || sameStatus) && !boundReceipt && account && channel.account && account !== channel.account) ||
      (!sameStatus && (liveStates.includes(channel.status) || (verified && Object.hasOwn(blockedPublish, channel.status)))) ||
      (sameStatus && ((savedTime && submittedAt && savedTime !== submittedAt) || (url && channel.url && url !== channel.url)))) {
    return { errorStatus: 409, error: '该作品已有不同的发布记录。请到作品档案核对现有记录。' }
  }
  const receipt = {
    status, submittedAt: submittedAt || savedTime, account: account || channel.account || '',
    ...(verified && receiptBody.accountIdentity && { accountIdentity: receiptBody.accountIdentity }),
    url: url || ((!verified || sameStatus) && channel.url) || '', evidence: evidence || (sameStatus && channel.receiptEvidence) || '',
    ...(verified && /^UC[\w-]{22}$/.test(receiptBody.channelId || '') && /^[\w-]{11}$/.test(receiptBody.videoId || '') &&
      { channelId: receiptBody.channelId, videoId: receiptBody.videoId }),
  }
  if (verified && receipt.url && !validReceiptUrl(receipt.url, platform.id)) {
    return { errorStatus: 409, error: '已登记的链接与该平台不符，请先核对作品档案。' }
  }
  const needsPlan = !repeat || (!savedTime && submittedAt) || (!channel.url && url) || (!channel.account && account) ||
    (evidence && evidence !== channel.receiptEvidence && (verified || !channel.receiptEvidence))
  if (task?.status === 'done') {
    // A legacy client's retry can acknowledge the saved receipt without editing a finished task.
    const previous = JSON.parse(task.result_json).receipt
    if (!repeat || (previous && (previous.status !== status || previous.submittedAt !== receipt.submittedAt ||
        previous.account !== receipt.account || previous.url !== receipt.url)) ||
        (!savedTime && submittedAt) || (!channel.url && url) || (!channel.account && account)) {
      return { errorStatus: 409, error: '任务已完成，请核对已登记的回执。' }
    }
    return { draft }
  }
  if (needsPlan) {
    const plan = {
      workId, platform: platformId, status, url: receipt.url, account: receipt.account,
      scheduledAt: channel.scheduledAt, note: channel.note, submittedAt: receipt.submittedAt.replace('T', ' '),
    }
    if (liveStates.includes(status)) plan.publishedAt = plan.submittedAt
    if (receipt.evidence) plan.receiptEvidence = receipt.evidence
    if (receipt.accountIdentity) plan.accountIdentity = receipt.accountIdentity
    if (platformId === 'stickers') plan.stickerRevision = randomUUID()
    savePlan.run(workId, platformId, JSON.stringify(plan))
  }
  const tasks = task ? [task] : activeTasksForChannel.all(workId, platformId)
  const closedSpaces = []
  for (const row of tasks) {
    saveTaskUpdate(row, 'done', update, receipt, verified)
    const spaceId = Number(JSON.parse(row.result_json).taskSpaceId) || 0
    closedSpaces.push({ id: row.id, spaceId })
  }
  return { draft: publishDetails(workId, platformId), closedSpaces }
}

function saveUploadCheckpoint(row, body, token, result) {
  if (!runner.owns(row.id, token) || row.status !== 'running' || result.botId !== piBotId || !result.botBinding ||
      Object.keys(body).some(key => !['id', 'checkpoint'].includes(key))) {
    return { errorStatus: 409, error: '只有本次运行中的发布 Bot 可登记原上传页面。' }
  }
  const { channelId, taskSpaceId, pageLabel, videoId } = body.checkpoint ?? {}
  if (channelId !== result.botBinding.channelId || !Number.isSafeInteger(taskSpaceId) || taskSpaceId < 1 ||
      typeof pageLabel !== 'string' || !/^p\d+$/.test(pageLabel) || (videoId != null && !/^[\w-]{11}$/.test(videoId))) {
    return { errorStatus: 400, error: '请登记已核对的频道、浏览器空间、页签和有效的 YouTube 作品 ID。' }
  }
  const old = result.checkpoint
  if (!old && videoId) return { errorStatus: 409, error: '请先登记本次任务的原上传页面。' }
  if ((old?.videoId && old.videoId !== videoId) || (old && !old.videoId &&
      (old.pageLabel !== pageLabel || old.taskSpaceId !== taskSpaceId))) {
    return { errorStatus: 409, error: '本任务已登记原上传页面，请继续核对同一作品。' }
  }
  if (videoId && db.prepare(`SELECT 1 FROM agent_tasks WHERE platform = 'youtube' AND work_id <> ?
      AND json_extract(result_json, '$.checkpoint.videoId') = ? LIMIT 1`).get(row.work_id, videoId)) {
    return { errorStatus: 409, error: '该 YouTube 草稿 ID 已登记在另一件作品中。' }
  }
  const checkpoint = { channelId, taskSpaceId, pageLabel, ...(videoId && { videoId }) }
  const message = videoId ? '已登记 YouTube 草稿，正在填写发布页。' : '已记录上传页面，准备上传成片。'
  updateTaskRow.run(row.status, row.note, JSON.stringify({ ...result, checkpoint, taskSpaceId, pageLabel, message }), nowBeijing(), row.id)
  return {}
}

async function taskSessionUpdateProblem(row, body, token) {
  if (!row) return ''
  const result = JSON.parse(row.result_json)
  if (!result.accountBinding && result.accountProtocol == null) return ''
  if ((result.accountProtocol != null && result.accountProtocol !== 1) || !validAccountBinding(result.accountBinding, row.platform)) return '任务的账号环境记录不完整，不能继续。'
  if (!body.receipt && !body.checkpoint && !body.pageCheckpoint && !['awaiting_user', 'awaiting_login'].includes(body.status)) return ''
  if (!(body.receipt ? runner.ownsReceipt(row.id, token) : runner.owns(row.id, token))) return '本次任务已经结束或执行凭证已失效。'
  const spaceId = body.pageCheckpoint?.taskSpaceId ?? body.checkpoint?.taskSpaceId ?? body.taskSpaceId ?? result.taskSpaceId
  const pageLabel = body.pageCheckpoint?.pageLabel ?? body.checkpoint?.pageLabel ?? body.pageLabel ?? result.pageLabel
  if (!body.receipt && (!validSavedPage(result) || spaceId !== result.taskSpaceId)) return '请使用本任务已登记的账号环境和原页面。'
  if (body.receipt) {
    const problem = receiptIdentityProblem(result.accountBinding, row.platform, body.receipt.accountIdentity)
    if (problem) return problem
  }
  const spaceOnly = body.status === 'awaiting_login'
  const info = await readBrowserSession({ action: spaceOnly ? 'space' : 'inspect', platform: row.platform,
    profileId: result.accountBinding.profileId, expected: result.accountBinding,
    ...(!body.receipt && spaceId && { taskSpaceId: spaceId, pageLabel }),
  }).catch(() => null)
  if (info?.status !== 'ok') return browserSessionProblem(info)
  if (info.profileId !== result.accountBinding.profileId) return '原页面所属登录环境与任务不一致。'
  if (getTaskRow.get(row.id)?.result_json !== row.result_json) return '任务在核对期间已更新，请按当前任务状态继续。'
  return ''
}

function saveAccountPageCheckpoint(row, body, token, result) {
  const page = body.pageCheckpoint
  if (!runner.owns(row.id, token) || row.status !== 'running' || !result.accountBinding || row.platform === 'youtube' ||
      Object.keys(body).some(key => !['id', 'pageCheckpoint'].includes(key)) ||
      page?.taskSpaceId !== result.taskSpaceId || !Number.isSafeInteger(page?.taskSpaceId) || !/^p\d+$/.test(page?.pageLabel || '') ||
      (result.pageCheckpoint && (result.pageCheckpoint.taskSpaceId !== page.taskSpaceId || result.pageCheckpoint.pageLabel !== page.pageLabel))) {
    return { errorStatus: 409, error: '只能为本次任务登记已核对的原上传页面。' }
  }
  const pageCheckpoint = { taskSpaceId: page.taskSpaceId, pageLabel: page.pageLabel }
  const message = '已核对目标账号，原上传页面已登记。'
  updateTaskRow.run(row.status, row.note, JSON.stringify({ ...result, ...pageCheckpoint, pageCheckpoint, message }), nowBeijing(), row.id)
  return {}
}

function updateAgentTask(id, body, token) {
  const row = getTaskRow.get(id)
  if (!row) return { errorStatus: token == null ? 404 : 409, error: '找不到这个 Agent 任务。' }
  const result = JSON.parse(row.result_json)
  if (Object.hasOwn(body, 'pageCheckpoint')) return saveAccountPageCheckpoint(row, body, token, result)
  if (Object.hasOwn(body, 'checkpoint')) return saveUploadCheckpoint(row, body, token, result)
  let nextStatus = textField(body.status, 30) || row.status
  const automatic = result.autoStart === true
  if ((result.accountProtocol != null || result.accountBinding) && ((result.accountProtocol != null && result.accountProtocol !== 1) || !validAccountBinding(result.accountBinding, row.platform))) return { errorStatus: 409, error: '任务的账号环境记录不完整，不能继续。' }
  const verified = token != null && runner.ownsReceipt(id, token)
  if (verified) {
    if (row.status !== 'awaiting_user' || nextStatus !== 'done' || !body.receipt ||
        Object.keys(body).some(key => !['id', 'status', 'receipt', 'message'].includes(key))) {
      return { errorStatus: 409, error: '本次核对只能为原待确认任务登记完成回执。' }
    }
  } else if (token != null && (!runner.owns(id, token) || row.status !== 'running' || !['awaiting_login', 'awaiting_user', 'failed'].includes(nextStatus) || body.receipt)) {
    return { errorStatus: 409, error: '本次自动填表任务已结束或操作超出填表范围。' }
  }
  if (result.accountBinding && nextStatus === 'running') return { errorStatus: 409, error: '请启动发布 Bot，由工作台核实任务的登录环境。' }
  if ((result.accountProtocol != null || result.accountBinding) && nextStatus === 'done' && !verified) return { errorStatus: 409, error: '指定账号的任务须通过原任务的只读核对完成。' }
  if (result.accountBinding && ((body.taskSpaceId != null && body.taskSpaceId !== result.taskSpaceId) ||
      (row.status === 'running' && ['awaiting_login', 'awaiting_user'].includes(nextStatus) && (!validSavedPage(result) || (nextStatus === 'awaiting_user' && !result.botBinding && !result.pageCheckpoint))) ||
      (body.pageLabel && body.pageLabel !== result.pageLabel && !['awaiting_login', 'awaiting_user'].includes(nextStatus)))) {
    return { errorStatus: 409, error: '请继续本任务已登记的账号环境和原页面。' }
  }
  if (!Object.hasOwn(agentTaskStates, nextStatus)) return { errorStatus: 400, error: '任务状态无效。' }
  if (nextStatus === 'awaiting_login') {
    if (row.status !== 'running' || body.receipt) return { errorStatus: 409, error: '任务须在填表过程中交还登录页。' }
    if (!Number.isSafeInteger(body.taskSpaceId) || body.taskSpaceId < 1 || !textField(body.pageLabel, 40)) {
      return { errorStatus: 400, error: '请记录登录页所在的浏览器空间和页签标签。' }
    }
  }
  if ((row.mode === 'receipt' && ['queued', 'running', 'awaiting_login'].includes(nextStatus)) ||
      (row.status === 'awaiting_login' && (nextStatus !== 'cancelled' || body.receipt)) ||
      (nextStatus === 'running' && (row.status !== 'queued' || automatic)) ||
      (automatic && row.status === 'running' && !token && nextStatus !== 'cancelled') ||
      (!activeTaskStatuses.has(row.status) && nextStatus !== row.status)) {
    return { errorStatus: 409, error: '任务已由其他执行者接单或已结束，请刷新队列。' }
  }
  const preparation = {}
  if (row.status === 'running' && nextStatus === 'failed' && !result.checkpoint) preparation.interruption = 'content_failure'
  if (result.botBinding && row.status === 'running' && nextStatus === 'awaiting_user') {
    const checkpoint = result.checkpoint
    if (!checkpoint?.videoId) return { errorStatus: 409, error: '请先登记本次 YouTube 草稿的作品 ID，再交还发布页面。' }
    if ((body.taskSpaceId != null && body.taskSpaceId !== checkpoint.taskSpaceId) || (body.pageLabel && body.pageLabel !== checkpoint.pageLabel)) {
      return { errorStatus: 409, error: '交还页与已登记的 YouTube 草稿页面不一致。' }
    }
    body = { ...body, taskSpaceId: checkpoint.taskSpaceId, pageLabel: checkpoint.pageLabel }
  }
  if (nextStatus === 'awaiting_login' && result.checkpoint) preparation.resumeFromCheckpoint = false
  if (result.checkpoint && row.status === 'running' && nextStatus === 'failed') {
    nextStatus = 'awaiting_login'
    preparation.resumeFromCheckpoint = true
    body = { ...body, taskSpaceId: result.checkpoint.taskSpaceId, pageLabel: result.checkpoint.pageLabel }
  }
  if (nextStatus === 'running' || (row.mode === 'prepare' && nextStatus === 'awaiting_user')) {
    const details = publishDetails(row.work_id, row.platform)
    if (!details || details.materialError) return { errorStatus: 409, error: details?.materialError || '找不到该作品或平台。' }
    if (nextStatus === 'running') preparation.preparationKey = details.materialKey
    else {
      const { preparationKey } = JSON.parse(row.result_json)
      if (preparationKey && preparationKey !== details.materialKey) return { errorStatus: 409, error: '填表期间素材已变更，请重新派发任务。' }
      preparation.preparedMaterials = details.materials
    }
  }
  if (body.receipt) {
    if (nextStatus !== 'done') return { errorStatus: 409, error: '只能用回执完成任务。' }
    return recordReceipt(row.work_id, row.platform, body.receipt, row, body, verified)
  }
  saveTaskUpdate(row, nextStatus, body, undefined, false, preparation)
  const updatedResult = JSON.parse(getTaskRow.get(id)?.result_json || '{}')
  const spaceId = Number(updatedResult.taskSpaceId) || 0
  const pageLabel = typeof updatedResult.pageLabel === 'string' ? updatedResult.pageLabel : ''
  return {
    cancelled: nextStatus === 'cancelled',
    handOff: ['awaiting_login', 'awaiting_user'].includes(nextStatus) && spaceId > 0 ? { spaceId, pageLabel } : null,
    closedSpaces: nextStatus === 'cancelled' && spaceId > 0 ? [{ id, spaceId }] : [],
  }
}

const publicHosts = {
  douyin: ['douyin.com', 'iesdouyin.com'], xhs: ['xiaohongshu.com', 'xhslink.com'],
  channels: ['weixin.qq.com'], wechat: ['mp.weixin.qq.com'], stickers: ['weixin.qq.com'],
  bilibili: ['bilibili.com', 'b23.tv'], kuaishou: ['kuaishou.com', 'gifshow.com'],
  youtube: ['youtube.com', 'youtu.be'], zhihu: ['zhihu.com'],
}

function validReceiptUrl(value, platform) {
  if (!isWebLink(value)) return false
  const { hostname, username, password } = new URL(value)
  return !username && !password && publicHosts[platform].some(host => hostname === host || hostname.endsWith(`.${host}`))
}

const bootId = randomUUID()
const changes = db.prepare('SELECT total_changes() AS n')
const queueVersion = () => `${bootId}-${changes.get().n}`
const runner = createAgentRunner({
  db, workspace, now: nowBeijing, publishDetails, address: () => `http://${host}:${server.address().port}`,
  commitReceipt(id, token, receipt) {
    const result = transaction(() => updateAgentTask(id, { id, status: 'done', receipt }, token))
    for (const item of result.closedSpaces ?? []) cleanupTaskSpaces({ spaceId: item.spaceId })
    return result.error
  },
})
const startedAt = new Date().toISOString()
const controlToken = randomUUID()
let controlId
const executingTasks = db.prepare(`SELECT COUNT(*) AS count FROM agent_tasks WHERE status = 'running'
  OR (status = 'queued' AND json_extract(result_json, '$.autoStart') = 1) OR id = ?`)
const activeTasks = () => executingTasks.get(runner.activeTaskId()).count + Number(stickerSync.active()) + Number(trafficSync.active()) + Number(workComments.active()) + qualityRuns.size + repairRuns.size + bindingReads.size
let controlFile
let stopping = false
const qualityRuns = new Map()
const repairRuns = new Map()
let pendingWrites = 0
function forgetControl() {
  if (!controlFile) return
  try {
    if (JSON.parse(readFileSync(controlFile, 'utf8')).token === controlToken) unlinkSync(controlFile)
  } catch (error) { if (error.code !== 'ENOENT') console.error(error.message) }
  controlFile = null
}
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  if (stopping) return response(res, 503, { error: '工作台正在停止。' })
  const expectedPort = server.address().port
  const hosts = new Set([`127.0.0.1:${expectedPort}`, `localhost:${expectedPort}`])
  if (!hosts.has(req.headers.host)) return response(res, 403, { error: '请使用本机地址访问。' })
  try {
    const { pathname, searchParams } = new URL(req.url, `http://${req.headers.host}`)
    const extensionRoute = pathname === '/api/publish' || pathname === '/api/publish-watch' || pathname === '/api/publish-receipt' || pathname.startsWith('/asset/')
    if (req.headers.origin === extensionOrigin && extensionRoute) {
      res.setHeader('Access-Control-Allow-Origin', extensionOrigin)
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      res.setHeader('Vary', 'Origin')
      if (req.method === 'OPTIONS') return res.writeHead(204).end()
    } else if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
      return response(res, 403, { error: '请从本地工作台或发布助手操作。' })
    }
    const taskUpdate = (req.method === 'POST' && pathname === '/api/agent/tasks/update') || (req.method === 'PATCH' && pathname.startsWith('/api/agent/tasks/'))
    const workerRoute = pathname.match(/^\/api\/agent\/handoff-worker\/(claim|renew|finish)$/)?.[1]
    if (req.headers.authorization && !workerRoute) return response(res, 403, { error: 'Bot 令牌仅用于交接接单接口。' })
    const token = req.headers['x-desk-run']
    if (token != null && req.method !== 'GET' && !taskUpdate) return response(res, 409, { error: '自动任务只能通过原任务回写。' })
    if (req.method === 'GET' && pathname === '/api/service') {
      return response(res, 200, { app: 'creator-desk', version: currentVersion, frontend: 'next-react', pid: process.pid, startedAt, controlId, activeTasks: activeTasks(), managed: Boolean(controlFile) })
    }
    if (req.method === 'POST' && pathname === '/api/service/stop') {
      if (req.headers['x-desk-control'] !== controlToken) return response(res, 403, { error: '请使用本机工作台命令停止服务。' })
      const count = activeTasks()
      if (count || pendingWrites) return response(res, 409, { error: count ? `有 ${count} 项任务正在执行或等待启动，请在任务结束后重试。` : '工作台正在保存，请稍后重试。' })
      stopping = true
      trafficSync.stop()
      stickerSync.stop()
      runner.stop()
      forgetControl()
      res.setHeader('Connection', 'close')
      response(res, 200, { ok: true })
      server.close(async () => { db.close(); await frontend.close() })
      return
    }
    if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'DELETE') {
      pendingWrites++
      res.once('close', () => { pendingWrites-- })
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname.startsWith('/_next/static/'))) {
      return await renderPage(req, res)
    }
    if (req.method === 'GET' && staticFiles.has(pathname)) return file(res, join(app, staticFiles.get(pathname)))
    if (pathname === '/api/update') {
      if (req.method === 'GET') return response(res, 200, await updateStatus(false))
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
        if ((await input(req))?.action !== 'check') return response(res, 400, { error: '请选择检查更新。' })
        return response(res, 200, await updateStatus(true))
      }
    }
    if (pathname === '/api/work-comments') {
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) {
        return response(res, 403, { error: '请从本地工作台读取评论。' })
      }
      if (!['GET', 'POST'].includes(req.method)) {
        res.setHeader('Allow', 'GET, POST')
        return response(res, 405, { error: '请选择读取或刷新评论。' })
      }
      if (req.method === 'POST' && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return response(res, 415, { error: '请提交 JSON 表单。' })
      }
      if (req.method === 'GET' && [...searchParams.keys()].some(key => searchParams.getAll(key).length !== 1)) {
        return response(res, 400, { error: '评论查询参数重复。' })
      }
      const body = req.method === 'GET' ? Object.fromEntries(searchParams) : await input(req)
      const result = await workComments.request(req.method, body)
      return response(res, result.code, result.body)
    }
    if (req.method === 'GET' && pathname === '/api/catalog') return response(res, 200, catalogPayload())
    if (req.method === 'GET' && pathname === '/api/browser/profiles') {
      const info = await readBrowserProfiles().catch(() => null)
      return info && !info.error && Array.isArray(info.profiles) ? response(res, 200, info)
        : response(res, 503, { error: '无法读取 Ego Lite 登录环境，请打开浏览器后重试。' })
    }
    if (req.method === 'POST' && pathname === '/api/accounts/binding') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const platform = textField(body.platform, 40)
      const account = resolveAccountAlias(platform, textField(body.account, 128))
      if (!accountBindingPlatforms.includes(platform) || !accountsPayload().accounts.some(row => row.platform === platform && row.canonical === account)) {
        return response(res, 400, { error: '请选择可核实身份的平台及已登记账号。' })
      }
      if (body.action === 'unbind') {
        const result = transaction(() => accountBindings.unbind(platform, account, body.expectedRevision))
        return response(res, result.errorStatus || 200, result.error ? result : { ...result, accounts: accountsPayload(), catalog: catalogPayload() })
      }
      const profileId = textField(body.profileId, 128)
      if (!profileId || profileId !== body.profileId) return response(res, 400, { error: '请选择 Ego Lite 登录环境。' })
      const key = JSON.stringify([platform, profileId])
      if (bindingReads.has(key)) return response(res, 409, { error: '正在核对这个登录环境，请等待当前操作完成。' })
      bindingReads.add(key)
      try {
        const aliasesBefore = JSON.stringify(listAccountAliases.all().filter(row => row.platform === platform))
        const current = accountBindings.forAccount(platform, account)
        if (body.expectedRevision !== (current?.revision ?? null)) return response(res, 409, { error: '账号环境已更改，请刷新后重试。' })
        const profiles = await readBrowserProfiles().catch(() => null)
        const profile = profiles?.profiles?.find(item => item.id === profileId)
        if (!profile) return response(res, 409, { error: browserSessionProblem({ reason: 'profile_unavailable' }) })
        const info = await readBrowserSession({ action: 'inspect', platform, profileId }).catch(() => null)
        if (info?.status !== 'ok' || info.profileId !== profileId) return response(res, 409, { error: browserSessionProblem(info) })
        const result = transaction(() => {
          if (JSON.stringify(listAccountAliases.all().filter(row => row.platform === platform)) !== aliasesBefore) return { errorStatus: 409, error: '核对期间账号名称归属已更改，请重新核对。' }
          if ((!current || current.nativeId !== info.identity?.nativeId) && resolveAccountAlias(platform, info.identity?.name) !== account) {
            return { errorStatus: 409, error: `此环境实际登录「${textField(info.identity?.name, 128) || '无法识别的账号'}」，与「${account}」不一致。` }
          }
          return accountBindings.save({ platform, account, profile: { ...profile, name: profile.name || profile.id }, identity: info.identity, expectedRevision: body.expectedRevision })
        })
        return response(res, result.errorStatus || 200, result.error ? result : { ...result, accounts: accountsPayload(), catalog: catalogPayload() })
      } finally { bindingReads.delete(key) }
    }
    if (pathname === '/api/accounts') {
      if (req.method === 'GET') return response(res, 200, accountsPayload())
      if (req.method === 'POST') {
        const body = await dispatchBody(req, res)
        if (!body) return
        const result = transaction(() => updateAccounts(body))
        if (result.error) return response(res, result.errorStatus, { error: result.error })
        return response(res, 200, { ...result, catalog: catalogPayload(), accounts: accountsPayload() })
      }
    }
    if (req.method === 'POST' && pathname === '/api/work-editions') {
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return response(res, 415, { error: '请提交 JSON 表单。' })
      const result = updateEdition(await input(req))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      return response(res, 200, catalogPayload())
    }
    if (pathname === '/api/traffic-sync') {
      if (req.method === 'GET') return response(res, 200, trafficSync.state())
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
        const result = trafficSync.request(await input(req, 1_048_576))
        return response(res, result.errorStatus ?? 200, result)
      }
    }
    // status: idle | running | awaiting_login | done | failed. mode: null | manual | automatic.
    // report: null | {checked, changed, skipped, unbound, partial, errors, loginRequired, unmatchedTitles} (last finished run).
    // changes: [{workId, title, from, to, checkedAt}], login: null | {taskSpaceId, pageLabel, account}.
    // Catalog row timing: channel.stickerSync.checkedAt is ISO; lastUpdated preserves the platform's displayed precision.
    // reminders.items contains the newest 50 unread transitions. Clients acknowledge the IDs they displayed.
    if (pathname === '/api/sticker-sync') {
      if (req.method === 'GET') return response(res, 200, stickerSync.state())
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
        const body = await input(req)
        if (body?.action === 'acknowledge') {
          const result = stickerSync.acknowledge(body.ids)
          return response(res, result.error ? 400 : 200, result)
        }
        if (!['sync', 'start', 'resume'].includes(body?.action)) return response(res, 400, { error: '请选择同步、继续核对或标记提醒已读。' })
        const result = stickerSync.request(body.action === 'sync' ? 'start' : body.action)
        return response(res, result.error ? 409 : 200, result)
      }
    }
    if (req.method === 'GET' && pathname === '/api/agent/handoff-bots') {
      return response(res, 200, { bots: handoffs.bots() })
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoff-bots') {
      const body = await requestObject(req, res, 128 * 1024)
      if (!body) return
      const name = textField(body.name, 80)
      if (body.action === 'register' && name) return response(res, 201, handoffs.register(name))
      if (body.action === 'configure') {
        const result = handoffs.configure(textField(body.id, 80), body.expectedRevision, body.profile)
        return response(res, result.errorStatus || 200, result.error ? result : { ...result, catalog: catalogPayload() })
      }
      if (body.action === 'revoke') {
        const result = handoffs.revoke(textField(body.id, 80))
        return response(res, result.errorStatus || 200, result)
      }
      return response(res, 400, { error: '请填写要注册的 Bot 名称或选择要停用的 Bot。' })
    }
    if (req.method === 'GET' && pathname === '/api/agent/handoffs') {
      const scopes = searchParams.getAll('scope')
      if (scopes.length) {
        if (scopes.length !== 1 || scopes[0] !== 'all') return response(res, 400, { error: '请选择有效的交接查询范围。' })
        return response(res, 200, { handoffs: handoffs.listAll() })
      }
      const workId = textField(searchParams.get('workId'), 120)
      if (!workId) return response(res, 400, { error: '请选择要查看交接的作品。' })
      return response(res, 200, { handoffs: handoffs.list(workId) })
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoffs') {
      const body = await requestObject(req, res, 32 * 1024)
      if (!body) return
      const workId = textField(body.workId, 120)
      const botId = textField(body.botId, 80) || null
      const botName = textField(body.botName, 80) || '临时 Bot'
      const platform = textField(body.platform, 40)
      const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : ''
      const requestId = textField(body.requestId, 80) || null
      if (!workId || !instructions) return response(res, 400, { error: '请选择作品并填写交接任务。' })
      if (instructions.length > 4000) return response(res, 400, { error: '交接指令最多 4000 字。' })
      const snap = catalog()
      const work = snap.data.works.find(item => item.id === workId)
      if (!work || (platform && !snap.data.platforms.some(item => item.id === platform))) {
        return response(res, 404, { error: '找不到这件作品或所选平台。' })
      }
      const result = handoffs.create({ workId, botId, botName, platform, instructions, requestId, packet: workHandoffPacket(work, platform, snap) })
      return response(res, result.errorStatus || 201, result)
    }
    const handoffAsset = /^\/api\/agent\/handoffs\/(handoff-[\w-]+)\/assets\/(\d+)$/.exec(pathname)
    if (req.method === 'GET' && handoffAsset) {
      const task = handoffs.get(handoffAsset[1])
      const asset = task?.packet.assets[Number(handoffAsset[2])]
      if (!asset || !['video', 'cover'].includes(asset.role)) return response(res, 404, { error: '找不到这项质检素材。' })
      if (qualityMaterialsChanged({ assets: [asset] })) return response(res, 409, { error: '素材已更新，请查看新版本的质检。' })
      const path = assetPath(asset.path)
      const checked = path && inspectMaterial(workspace, relative(workspace, path), asset.role, workspace, true)
      return checked ? previewMaterial(req, res, checked.path, checked.fd) : response(res, 404, { error: '这项质检素材无法预览。' })
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoffs/recheck') {
      const body = await requestObject(req, res)
      if (!body) return
      const previous = handoffs.get(textField(body.id, 80))
      if (!previous || !['done', 'failed', 'cancelled'].includes(previous.status) || previous.packet.botProfile?.resultType !== 'media-quality') {
        return response(res, 409, { error: '请先结束原质检任务，再检查最新版本。' })
      }
      const snap = catalog()
      const work = snap.data.works.find(item => item.id === previous.workId)
      if (!work) return response(res, 404, { error: '找不到原作品。' })
      const result = handoffs.create({ workId: work.id, botId: previous.botId, botName: previous.botName, platform: previous.platform,
        instructions: previous.instructions, packet: { ...workHandoffPacket(work, previous.platform, snap), previousHandoffId: previous.id }, requestId: textField(body.requestId, 80) || null })
      return response(res, result.errorStatus || 201, result)
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoffs/quality') {
      const body = await requestObject(req, res)
      if (!body) return
      if (qualityRuns.size) return response(res, 409, { error: '已有素材质检正在执行，请完成后重试。' })
      const start = handoffs.startQuality(textField(body.id, 80))
      if (start.error) return response(res, start.errorStatus, start)
      const result = await runQualityHandoff(start)
      return response(res, result.errorStatus || 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoffs/repair') {
      const body = await requestObject(req, res)
      if (!body) return
      if (repairRuns.size) return response(res, 409, { error: '已有素材修复正在执行，请完成后重试。' })
      const created = handoffs.createRepair(textField(body.id, 80), textField(body.requestId, 80) || null)
      if (created.error) return response(res, created.errorStatus, created)
      if (created.handoff.status !== 'queued') return response(res, 200, created)
      const start = handoffs.startRepair(created.handoff.id)
      if (start.error) return response(res, start.errorStatus, start)
      const controller = new AbortController()
      const id = start.handoff.id
      repairRuns.set(id, controller)
      try {
        const { runRepairs } = await import('./media-repair.mjs')
        const packet = start.handoff.packet
        const report = await runRepairs(packet, packet.sourceReport, { signal: controller.signal })
        const changed = qualityMaterialsChanged(packet)
        const error = changed ? '修复期间素材已变更，请重新发起'
          : repairReport(report, packet.assets).error ? '修复结果格式无效，请重新发起' : ''
        const result = handoffs.finishRepair(id, start.runToken, error ? undefined : report, error)
        return response(res, result.errorStatus || 200, result)
      } catch {
        const result = handoffs.finishRepair(id, start.runToken, undefined, '素材修复未完成，请重新发起。')
        return response(res, result.errorStatus || 200, result)
      } finally { repairRuns.delete(id) }
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoffs/quality-from-repair') {
      const body = await requestObject(req, res)
      if (!body) return
      if (qualityRuns.size) return response(res, 409, { error: '已有素材质检正在执行，请完成后重试。' })
      const created = handoffs.createQualityFromRepair(textField(body.id, 80), textField(body.requestId, 80) || null)
      if (created.error) return response(res, created.errorStatus, created)
      if (created.handoff.status !== 'queued') return response(res, 200, created)
      const start = handoffs.startQuality(created.handoff.id)
      if (start.error) return response(res, start.errorStatus, start)
      const result = await runQualityHandoff(start)
      return response(res, result.errorStatus || 200, result)
    }
    if (req.method === 'POST' && (pathname === '/api/agent/handoffs/update' || workerRoute)) {
      const body = await requestObject(req, res, 256 * 1024)
      if (!body) return
      const id = textField(body.id, 80)
      const status = textField(body.status, 20)
      const result = typeof body.result === 'string' ? body.result.trim() : ''
      if (result.length > 20_000) return response(res, 400, { error: '交接结果最多 20000 字。' })
      if (!workerRoute) {
        if (body.action === 'review') {
          const task = handoffs.get(id)
          if (!['accepted', 'rejected'].includes(body.decision)) return response(res, 400, { error: '请选择通过验收或退回。' })
          const reviewed = handoffs.review(id, body.decision, textField(body.note, 2000), task && qualityMaterialsChanged(task.packet))
          return response(res, reviewed.errorStatus || 200, reviewed)
        }
        if (!id || !['done', 'failed', 'cancelled'].includes(status) || (status !== 'cancelled' && !result)) {
          return response(res, 400, { error: '请选择要更新的交接并填写结果。' })
        }
        const updated = handoffs.update(id, status, result)
        if (!updated.error && status === 'cancelled') { qualityRuns.get(id)?.abort(); repairRuns.get(id)?.abort() }
        return response(res, updated.errorStatus || 200, updated)
      }
      const bearer = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1]
      if (!bearer) return response(res, 401, { error: '请提供 Bot 令牌。' })
      const leaseToken = typeof body.leaseToken === 'string' && /^[\w-]{43}$/.test(body.leaseToken) ? body.leaseToken : ''
      if (workerRoute !== 'claim' && (!id || !leaseToken || (workerRoute === 'finish' && (!['done', 'failed'].includes(status) || !result)))) {
        return response(res, 400, { error: '请提供交接编号、领取凭证及有效结果。' })
      }
      const updated = handoffs.worker(workerRoute, bearer, { id, status, result, leaseToken, report: body.report })
      return response(res, updated.errorStatus || 200, updated)
    }
    if (req.method === 'GET' && pathname === '/api/agent/models') {
      try { return response(res, 200, await listAgentModels(workspace)) } catch {
        return response(res, 503, { error: '无法读取本机 Pi 的模型列表，请检查 Pi 后重试。' })
      }
    }
    if (req.method === 'POST' && pathname === '/api/agent/bots/bind') {
      const body = await dispatchBody(req, res)
      if (!body) return
      if (body.id !== piBotId) return response(res, 404, { error: '找不到这个发布 Bot。' })
      if (!agentPiAvailable()) return response(res, 503, { error: '找不到本机 Pi，请检查安装后重试。' })
      if (bindingBot) return response(res, 409, { error: '正在读取当前 YouTube Studio 频道。' })
      bindingBot = true
      try {
        const info = await readYoutubeBotAccount().catch(() => null)
        if (info?.reason === 'login') return response(res, 409, { error: '请先在 Ego Browser 登录目标 YouTube Studio 频道，再绑定。' })
        const account = textField(info?.account, 100)
        if (!account || !/^UC[\w-]{22}$/.test(info?.channelId || '')) return response(res, 503, { error: '暂时无法确认当前 YouTube Studio 频道，请打开 Studio 核对后重试。' })
        const binding = { account, channelId: info.channelId, boundAt: nowBeijing() }
        saveBotBinding.run(JSON.stringify(binding), piBotId)
        return response(res, 200, { catalog: catalogPayload() })
      } finally { bindingBot = false }
    }
    if (req.method === 'GET' && pathname === '/api/agent/status') return response(res, 200, { version: queueVersion() })
    if (req.method === 'GET' && pathname.startsWith('/api/agent/tasks/')) {
      const row = getTaskRow.get(pathname.slice('/api/agent/tasks/'.length))
      return row ? response(res, 200, { task: hydrateTask(row) }) : response(res, 404, { error: '找不到任务。' })
    }
    if (req.method === 'POST' && pathname === '/api/agent/resume') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const id = textField(body?.id, 80)
      if (Object.keys(body).some(key => !['id', 'model', 'refreshMaterials'].includes(key))) {
        return response(res, 400, { error: '继续原页只能指定原任务、模型和素材确认。' })
      }
      const resumed = transaction(() => {
        const row = getTaskRow.get(id)
        if (!row) return { errorStatus: 409, error: '找不到这条可恢复任务，请刷新队列。' }
        const details = publishDetails(row.work_id, row.platform)
        const result = JSON.parse(row.result_json)
        const problem = resumeProblem(row, result, details)
        if (problem) return { errorStatus: 409, error: problem }
        const stale = Boolean(result.preparationKey && result.preparationKey !== details.materialKey)
        if (stale && body.refreshMaterials !== true) {
          return { errorStatus: 409, error: '暂停期间素材已变更，请确认「用最新素材继续」。' }
        }
        const now = nowBeijing()
        const log = Array.isArray(result.log) ? [...result.log] : []
        if (row.status === 'failed' && !log.some(entry => entry.status === 'failed' && entry.text === result.message)) {
          log.push({ at: row.updated_at, status: 'failed', text: result.message })
        }
        result.autoStart = true
        if (result.checkpoint) result.resumeFromCheckpoint = true
        else {
          result.resumeAfterLogin = true
          if (row.status === 'failed') result.resumeFromPage = true
        }
        if (stale) {
          result.preparationKey = details.materialKey
          result.materialsRefreshed = true
        }
        if (Object.hasOwn(body, 'model')) result.model = body.model
        result.message = stale ? '已确认按最新素材继续，等待核对原页面。' : '等待 Agent 核对原发布页面。'
        result.log = [...log, { at: now, status: 'queued', text: result.message }]
        const changed = db.prepare('UPDATE agent_tasks SET status = ?, result_json = ?, updated_at = ? WHERE id = ? AND status = ?')
          .run('queued', JSON.stringify(result), now, id, row.status)
        return changed.changes ? {} : { errorStatus: 409, error: '任务状态已更新，请刷新队列。' }
      })
      if (resumed.error) return response(res, resumed.errorStatus, { error: resumed.error })
      runner.schedule()
      return response(res, 200, { catalog: catalogPayload() })
    }
    if (req.method === 'POST' && pathname === '/api/agent/check-receipt') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const id = textField(body?.id, 80)
      if (id) {
        const result = transaction(() => {
          const row = getTaskRow.get(id)
          if (!row) return { errorStatus: 404, error: '找不到这个 Agent 任务。' }
          if (['failed', 'awaiting_login'].includes(row.status) && body.manualPublished === true) return recoverInterruptedReceipt(row)
          if (row.status !== 'awaiting_user') return { errorStatus: 409, error: '只能核对待确认任务，或显式确认系统中断任务已经发布。' }
          return requestImmediateReceipt(row, body.manualPublished === true)
        })
        if (result.error) return response(res, result.errorStatus, { error: result.error })
        runner.schedule()
        return response(res, 200, { task: hydrateTask(getTaskRow.get(id)), catalog: catalogPayload() })
      }
      const workId = textField(body?.workId, 120)
      const platform = textField(body?.platform, 40)
      if (!workId || !platform) return response(res, 400, { error: '请选择要核对的任务或作品和平台。' })
      const result = transaction(() => watchPublication(workId, platform, body.model, { immediate: true, manualPublished: body.manualPublished === true, accountSelection: body.accounts?.[platform] }))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (!result.watching || !result.taskId) return response(res, 409, { error: result.message || '当前状态无法发起核对。' })
      runner.schedule()
      return response(res, 200, { task: hydrateTask(getTaskRow.get(result.taskId)), catalog: catalogPayload() })
    }
    if (req.method === 'POST' && pathname === '/api/agent/retry') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const id = textField(body?.id, 80)
      const row = getTaskRow.get(id)
      if (!row) return response(res, 404, { error: '找不到这个 Agent 任务。' })
      const result = transaction(() => retryTask(row, body))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (result.recorded) return response(res, 200, { task: result.task, catalog: catalogPayload() })
      runner.schedule()
      return response(res, 201, { created: result.id, task: result.task, catalog: result.catalog })
    }
    if (req.method === 'POST' && pathname === '/api/agent/start') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const id = textField(body?.id, 80)
      const row = getTaskRow.get(id)
      if (!row || row.status !== 'queued') return response(res, 409, { error: '只能启动待接单任务。' })
      const details = publishDetails(row.work_id, row.platform)
      if (!details || details.blocked) return response(res, 409, { error: details?.blocked || '找不到任务对应的作品或平台。' })
      const result = JSON.parse(row.result_json)
      if (!result.botId) {
        const assignment = assignPiBot(row.platform, details.channel, result.accountBinding)
        if (assignment.error) return response(res, 409, { error: assignment.error })
        Object.assign(result, assignment)
      }
      if (Object.hasOwn(body, 'model')) result.model = body.model
      result.autoStart = true
      updateTaskRow.run('queued', row.note, JSON.stringify(result), nowBeijing(), id)
      runner.schedule()
      return response(res, 200, { catalog: catalogPayload() })
    }
    if (req.method === 'GET' && pathname === '/api/agent/tasks') {
      const statusFilter = textField(searchParams.get('status'), 30)
      const activeOnly = searchParams.get('active') === '1' || searchParams.get('active') === 'true'
      return response(res, 200, { tasks: listAgentTasks({ status: statusFilter, activeOnly }), states: agentTaskStates })
    }
    if (req.method === 'POST' && pathname === '/api/agent/tasks') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const workId = textField(body?.workId, 120)
      const platformIds = Array.isArray(body?.platforms)
        ? [...new Set(body.platforms.map(item => textField(item, 40)).filter(Boolean))]
        : (body?.platform ? [textField(body.platform, 40)] : [])
      const note = textField(body?.note, 500)
      if (!workId || !platformIds.length) return response(res, 400, { error: '请选择要交给 Agent 的作品和至少一个平台。' })
      const snap = catalog()
      if (!snap.data.works.some(w => w.id === workId)) return response(res, 404, { error: '找不到这件作品。' })
      const now = nowBeijing()
      const created = []
      const skipped = []
      for (const pid of platformIds) {
        const details = publishDetails(workId, pid, snap)
        if (!details) { skipped.push({ platform: pid, reason: '未知平台' }); continue }
        if (details.blocked) { skipped.push({ platform: pid, reason: details.blocked }); continue }
        if (findActiveTask.get(workId, pid)) { skipped.push({ platform: pid, reason: '该平台已在 Agent 待发队列中' }); continue }
        const target = accountBindings.select(pid, body.accounts?.[pid], details.channel, resolveAccountAlias)
        if (target.error) { skipped.push({ platform: pid, reason: target.error }); continue }
        const assignment = body.autoStart === true ? assignPiBot(pid, details.channel, target.binding)
          : target.binding ? { accountProtocol: 1, accountBinding: target.binding, expectedAccount: target.binding.account } : {}
        if (assignment.error) { skipped.push({ platform: pid, reason: assignment.error }); continue }
        const id = `task-${randomUUID().slice(0, 8)}`
        const initResult = { ...assignment, autoStart: body.autoStart === true, model: body.model ?? null, message: '已加入队列，等待 Agent 接单', log: [{ at: now, status: 'queued', text: note ? `入队备注：${note}` : '已加入待发队列' }] }
        insertTaskRow.run(id, workId, pid, 'prepare', 'queued', note, JSON.stringify(initResult), now, now)
        created.push(id)
      }
      if (!created.length && skipped.length) {
        return response(res, 409, { error: skipped.map(s => `${s.platform}: ${s.reason}`).join('；'), skipped })
      }
      if (body.autoStart === true) runner.schedule()
      return response(res, 201, { created, skipped, tasks: listAgentTasks(), catalog: catalogPayload() })
    }
    if (taskUpdate) {
      if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
      const body = await input(req)
      const id = req.method === 'PATCH' ? pathname.slice('/api/agent/tasks/'.length) : textField(body?.id, 80)
      const rowBefore = getTaskRow.get(id)
      const sessionError = await taskSessionUpdateProblem(rowBefore, body || {}, token)
      if (sessionError) return response(res, 409, { error: sessionError })
      const result = transaction(() => updateAgentTask(id, body || {}, token))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (result.cancelled) runner.cancel(id)
      if (result.handOff) handOffTaskSpace(result.handOff)
      for (const item of result.closedSpaces ?? []) {
        cleanupTaskSpaces({ spaceId: item.spaceId, ...(runner.activeTaskId() !== item.id ? { receiptTask: item.id } : {}) })
      }
      return response(res, 200, { task: hydrateTask(getTaskRow.get(id)), tasks: listAgentTasks(), catalog: catalogPayload() })
    }
    if ((req.method === 'POST' && pathname === '/api/agent/tasks/remove') || (req.method === 'DELETE' && pathname.startsWith('/api/agent/tasks/'))) {
      const body = req.method === 'POST' ? await input(req) : null
      const id = req.method === 'DELETE' ? pathname.slice('/api/agent/tasks/'.length) : textField(body?.id, 80)
      if (!id || !getTaskRow.get(id)) return response(res, 404, { error: '找不到这个 Agent 任务。' })
      if (activeTaskStatuses.has(getTaskRow.get(id).status)) return response(res, 409, { error: '请先取消活动任务。' })
      removeTaskRow.run(id)
      return response(res, 200, { tasks: listAgentTasks(), catalog: catalogPayload() })
    }
    if (req.method === 'GET' && pathname.startsWith('/asset/')) {
      const key = pathname.slice('/asset/'.length)
      const kind = /^(video|cover|copy)\./.exec(key)?.[1]
      if (kind) {
        const candidate = catalog().assets.get(key)
        const checked = candidate && inspectMaterial(workspace, relative(workspace, candidate), kind, workspace, true)
        return checked ? file(res, checked.path, checked.fd) : response(res, 404, { error: '该发布素材已失效。' })
      }
      const path = assetPath(catalogAssets?.get(key) ?? catalog().assets.get(key))
      return path ? file(res, path) : response(res, 404, { error: '工作区中找不到该素材。' })
    }
    if (req.method === 'GET' && pathname === '/api/publish') {
      const draft = publishDetails(searchParams.get('workId'), searchParams.get('platform'))
      return draft ? response(res, 200, draft) : response(res, 404, { error: '找不到该作品或发布平台。' })
    }
    if (req.method === 'POST' && pathname === '/api/publish-watch') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const workId = textField(body.workId, 120)
      const platform = textField(body.platform, 40)
      if (!workId || !platform) return response(res, 400, { error: '请选择要核对的作品和平台。' })
      const result = transaction(() => watchPublication(workId, platform, body.model, { accountSelection: body.accounts?.[platform] }))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (result.watching) runner.schedule()
      return response(res, 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/publish-receipt') {
      if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
      const body = await input(req)
      const rec = transaction(() => recordReceipt(body?.workId, body?.platform, body))
      if (rec.error) return response(res, rec.errorStatus, { error: rec.error })
      for (const item of rec.closedSpaces ?? []) {
        runner.cancel(item.id)
        cleanupTaskSpaces({ spaceId: item.spaceId, receiptTask: item.id })
      }
      return response(res, 200, rec.draft)
    }
    if (req.method === 'POST' && pathname === '/api/works') {
      if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
      const body = await input(req)
      const title = textField(body?.title, 150)
      const series = textField(body?.series, 60)
      if (!title || !series) return response(res, 400, { error: '请填写作品名称和系列。' })
      if (baselineCatalog().data.works.some(work => work.title === title && work.series === series)) {
        return response(res, 409, { error: '这个系列已经有同名作品。' })
      }
      const id = `local-${randomUUID()}`
      if (!insertWork.run(id, title, series).changes) return response(res, 409, { error: '这个系列已经有同名作品。' })
      return response(res, 201, { id, catalog: catalogPayload() })
    }
    if (req.method === 'POST' && pathname === '/api/plans') {
      if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
      const body = await input(req)
      const { works, platforms } = baselineCatalog().data
      const work = works.find(work => work.id === body?.workId)
      const platform = platforms.find(platform => platform.id === body?.platform)
      if (!work || !platform) return response(res, 400, { error: '请选择工作台里的作品和平台。' })
      if (body.remove === true) {
        removePlan.run(work.id, platform.id)
        return response(res, 200, catalogPayload())
      }
      const { status } = body
      const baseline = work.channels[platform.id]
      if (typeof status !== 'string' || !Object.hasOwn(states, status) || (status === 'approved' && platform.id !== 'stickers') ||
          (liveStates.includes(baseline?.status) && status !== baseline.status)) {
        return response(res, 400, { error: '请选择适用于该平台的状态。' })
      }
      const scheduledAt = textField(body.scheduledAt, 20)
      const publishedAt = textField(body.publishedAt, 20)
      if ((scheduledAt && !validDate(scheduledAt)) || (publishedAt && !validDate(publishedAt)) || (status === 'planned' && !scheduledAt)) {
        return response(res, 400, { error: '请填写有效的北京时间。已排期的记录需要计划时间。' })
      }
      const url = textField(body.url, 2000)
      if (url && !isWebLink(url)) return response(res, 400, { error: '作品链接须以 https:// 或 http:// 开头。' })
      if (liveStates.includes(status) && baseline?.stickerSync?.status !== status && !baseline?.publishedAt && !publishedAt) return response(res, 400, { error: '登记发布或上架时，请填写实际时间。' })
      const plan = { workId: work.id, platform: platform.id, status, scheduledAt, url, account: textField(body.account, 100), note: textField(body.note, 1000) }
      const previousChannel = publishDetails(work.id, platform.id)?.channel
      if (previousChannel?.accountIdentity && previousChannel.status === plan.status &&
          resolveAccountAlias(platform.id, previousChannel.account) === resolveAccountAlias(platform.id, plan.account) &&
          (previousChannel.publishedAt || '').replace(' ', 'T') === publishedAt && (previousChannel.url || '') === plan.url) {
        plan.accountIdentity = previousChannel.accountIdentity
        if (previousChannel.receiptEvidence) plan.receiptEvidence = previousChannel.receiptEvidence
      }
      if (platform.id === 'stickers') plan.stickerRevision = randomUUID()
      if (publishedAt && status !== 'approved') plan.publishedAt = publishedAt.replace('T', ' ')
      const { finished } = transaction(() => {
        savePlan.run(work.id, platform.id, JSON.stringify(plan))
        const finished = []
        if (liveStates.includes(status) && (publishedAt || baseline?.publishedAt)) {
          const receipt = {
            status, submittedAt: publishedAt || baseline.publishedAt.replace(' ', 'T'),
            account: plan.account || baseline?.account || '', url: plan.url || baseline?.url || '',
            evidence: '用户在工作台手动登记回执。',
          }
          for (const row of activeTasksForChannel.all(work.id, platform.id)) {
            if (row.status !== 'awaiting_user' || JSON.parse(row.result_json).accountProtocol != null) continue
            saveTaskUpdate(row, 'done', {}, receipt)
            finished.push({ id: row.id, spaceId: Number(JSON.parse(row.result_json).taskSpaceId) || 0 })
          }
        }
        return { finished }
      })
      for (const item of finished) {
        runner.cancel(item.id)
        cleanupTaskSpaces({ spaceId: item.spaceId, receiptTask: item.id })
      }
      return response(res, 200, catalogPayload())
    }
    return response(res, 404, { error: '找不到这个页面。' })
  } catch (error) {
    console.error(error)
    if (!res.headersSent) response(res, 500, { error: '无法读取工作区或保存记录。请查看启动窗口。' })
    else res.destroy()
  }
})
process.on('exit', () => { trafficSync.stop(); stickerSync.stop(); runner.stop(); forgetControl() })
server.listen(port, host, () => {
  const boundPort = server.address().port
  const record = controlPath(boundPort)
  mkdirSync(dirname(record), { recursive: true, mode: 0o700 })
  const temporary = `${record}.${process.pid}.tmp`
  const binding = { pid: process.pid, startedAt, port: boundPort, workspace: root, database, token: controlToken, frontendCacheManaged: true }
  controlId = controlFingerprint(binding)
  writeFileSync(temporary, JSON.stringify(binding), { mode: 0o600 })
  renameSync(temporary, record)
  controlFile = record
  async function cleanFrontend() {
    try {
      const count = await pruneFrontendCache(frontendCache, dirname(record), [database, root, app])
      if (count) console.log(`已清理 ${count} 份旧界面构建缓存。`)
    } catch (error) { console.error(`界面缓存清理失败：${error.message}`) }
  }
  setImmediate(cleanFrontend)
  setInterval(cleanFrontend, 60 * 60_000).unref()
  restoreLoginHandoffs()
  for (const row of db.prepare("SELECT result_json FROM agent_tasks WHERE status IN ('awaiting_login', 'awaiting_user')").all()) {
    try {
      const { taskSpaceId, pageLabel } = JSON.parse(row.result_json)
      if (Number.isSafeInteger(taskSpaceId) && taskSpaceId > 0) handOffTaskSpace({ spaceId: taskSpaceId, pageLabel })
    } catch { /* Best-effort handoff for persisted waiting spaces on boot. */ }
  }
  runner.start()
  stickerSync.start()
  trafficSync.start()
  const address = `http://${host}:${server.address().port}`
  console.log(`洞察  ${address}`)
  if (process.argv.includes('--open') && process.platform === 'win32') {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', address], error => {
      if (error) console.error(`请在浏览器中打开 ${address}`)
    })
  }
})
