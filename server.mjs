import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, fstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, isAbsolute, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app, checkStorage, controlFingerprint, controlPath, database, port } from './runtime-paths.mjs'
import next from 'next'
import { ensureFrontend } from './scripts/prepare-release.mjs'
import { blockedPublish, liveStates, loadCatalog, publishingPages, root, states } from './catalog.mjs'
import { copyForPlatform, publishMaterial } from './publish-material.mjs'
import { editionForPlatform, editionLabels } from './work-editions.mjs'
import { inspectMaterial, materialLabels, registerMaterial } from './work-edition-assets.mjs'
import { cleanupTaskSpaces, createAgentRunner, handOffTaskSpace } from './agent-runner.mjs'
import { listAgentModels } from './agent-models.mjs'
import { checkUpdate, getUpdateInfo } from './auto-update.mjs'
import { createStickerSync } from './sticker-sync.mjs'
import { createTrafficSync } from './traffic-sync.mjs'
import { createWorkComments } from './work-comments.mjs'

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
  )
`)
const listEditions = db.prepare('SELECT work_id, edition, paths FROM work_editions')
const saveEdition = db.prepare('INSERT INTO work_editions VALUES (?, ?, ?) ON CONFLICT(work_id, edition) DO UPDATE SET paths = excluded.paths')
const getEdition = db.prepare('SELECT paths FROM work_editions WHERE work_id = ? AND edition = ?')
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
const trafficSync = createTrafficSync({ db, catalog })
// Include account conflicts here. The metrics view filters snapshots to the selected account.
const commentSnapshots = db.prepare(`SELECT DISTINCT work AS workId,platform,account,
  json_extract(payload,'$.platformWorkId') AS platformWorkId,json_extract(payload,'$.match') AS match
  FROM traffic_snapshots WHERE platform='douyin' AND json_extract(payload,'$.platformWorkId') IS NOT NULL`)
const workComments = createWorkComments({ db, catalog() {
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

async function dispatchBody(req, res) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    response(res, 415, { error: '请提交 JSON 表单。' })
    return null
  }
  const body = await input(req)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    response(res, 400, { error: '任务请求格式有误。' })
    return null
  }
  if (body.model == null) return body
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

function hydrateTask(row, snapshotCatalog) {
  let result = {}
  try { result = JSON.parse(row.result_json || '{}') } catch { result = {} }
  const details = publishDetails(row.work_id, row.platform, snapshotCatalog)
  const materialChanged = Boolean(row.mode === 'prepare' && result.preparationKey && details?.materialKey && result.preparationKey !== details.materialKey)
  if (details && result.preparedMaterials && ['awaiting_user', 'done'].includes(row.status)) details.materials = result.preparedMaterials
  return {
    id: row.id,
    workId: row.work_id,
    platform: row.platform,
    mode: row.mode,
    status: row.status,
    statusLabel: agentTaskStates[row.status] ?? row.status,
    autoStart: result.autoStart === true,
    materialChanged,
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

function catalogPayload() {
  const snap = catalog()
  const agentTasks = listTaskRows.all()
    .map(row => hydrateTask(row, snap))
    .sort((a, b) => (taskOrder[a.status] ?? 9) - (taskOrder[b.status] ?? 9) || b.updatedAt.localeCompare(a.updatedAt))
  return { ...snap.data, snapshots: trafficSync.mergeSnapshots(snap.data), followerSnapshots: trafficSync.followerSnapshots(), workspace, extensionDirectory: join(app, 'chrome-extension'), agentTasks, agentTaskStates, agentVersion: queueVersion() }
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

function watchPublication(workId, platform, model, { immediate = false, manualPublished = false } = {}) {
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
    if (immediate && existing.status === 'awaiting_user') {
      const prev = JSON.parse(existing.result_json)
      const now = nowBeijing()
      const msg = '已请求立即核对平台发布结果。'
      const next = {
        ...prev,
        autoStart: true,
        ...(manualPublished ? { manualPublished: true } : {}),
        receiptNextCheckAt: Date.now(),
        message: msg,
        log: [...(Array.isArray(prev.log) ? prev.log.slice(-19) : []), { at: now, status: 'awaiting_user', text: msg }],
      }
      updateTaskRow.run('awaiting_user', existing.note, JSON.stringify(next), now, existing.id)
      return { taskId: existing.id, status: 'awaiting_user', watching: true, message: msg }
    }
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
  const taskId = `task-${randomUUID().replaceAll('-', '')}`
  const now = nowBeijing()
  const status = 'awaiting_user'
  const message = manualPublished ? '已安排立即核对手动发布的平台回执。' : '已安排自动核对发布回执，请在平台完成发布。'
  const result = {
    preparedMaterials: details.materials, autoStart: true, model: model ?? null, expectedAccount, handedOffAt: now, message,
    ...(manualPublished ? { manualPublished: true } : {}),
    ...(immediate ? { receiptAttempts: 0, receiptNextCheckAt: Date.now() } : {}),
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
  if ((verified || submittedAt || !repeat) && !validDate(submittedAt)) {
    return { errorStatus: invalid, error: '请填写平台实际显示的北京时间。' }
  }
  if (verified) {
    if (!account || account !== receiptBody.account.trim() || !evidence || submittedAt > nowBeijing().slice(0, 16).replace(' ', 'T')) {
      return { errorStatus: 409, error: '核对回执需要平台实际时间、账号和证据说明。' }
    }
    const { expectedAccount, manualPublished } = JSON.parse(task.result_json)
    if ((expectedAccount && account !== expectedAccount) ||
        (task.mode === 'receipt' && channel.configuredAccount && account !== channel.configuredAccount.trim())) {
      return { errorStatus: 409, error: '平台账号与任务的目标账号不一致。' }
    }
    const handedOff = handoffMinute(task)
    if (!manualPublished && validDate(handedOff) && submittedAt < handedOff) {
      return { errorStatus: 409, error: '平台显示的时间早于本次任务交还时间，请核对是否为同名旧作品。' }
    }
  }
  if (((verified || sameStatus) && account && channel.account && account !== channel.account) ||
      (!sameStatus && (liveStates.includes(channel.status) || (verified && Object.hasOwn(blockedPublish, channel.status)))) ||
      (sameStatus && ((savedTime && submittedAt && savedTime !== submittedAt) || (url && channel.url && url !== channel.url)))) {
    return { errorStatus: 409, error: '该作品已有不同的发布记录。请到作品档案核对现有记录。' }
  }
  const receipt = {
    status, submittedAt: submittedAt || savedTime, account: account || channel.account || '',
    url: url || ((!verified || sameStatus) && channel.url) || '', evidence: evidence || (sameStatus && channel.receiptEvidence) || '',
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

function updateAgentTask(id, body, token) {
  const row = getTaskRow.get(id)
  if (!row) return { errorStatus: token == null ? 404 : 409, error: '找不到这个 Agent 任务。' }
  const nextStatus = textField(body.status, 30) || row.status
  const automatic = JSON.parse(row.result_json).autoStart === true
  const verified = token != null && runner.ownsReceipt(id, token)
  if (verified) {
    if (row.status !== 'awaiting_user' || nextStatus !== 'done' || !body.receipt ||
        Object.keys(body).some(key => !['id', 'status', 'receipt', 'message'].includes(key))) {
      return { errorStatus: 409, error: '本次核对只能为原待确认任务登记完成回执。' }
    }
  } else if (token != null && (!runner.owns(id, token) || row.status !== 'running' || !['awaiting_login', 'awaiting_user', 'failed'].includes(nextStatus) || body.receipt)) {
    return { errorStatus: 409, error: '本次自动填表任务已结束或操作超出填表范围。' }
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
const runner = createAgentRunner({ db, workspace, now: nowBeijing, publishDetails, address: () => `http://${host}:${server.address().port}` })
const startedAt = new Date().toISOString()
const controlToken = randomUUID()
let controlId
const executingTasks = db.prepare(`SELECT COUNT(*) AS count FROM agent_tasks WHERE status = 'running'
  OR (status = 'queued' AND json_extract(result_json, '$.autoStart') = 1) OR id = ?`)
const activeTasks = () => executingTasks.get(runner.activeTaskId()).count + Number(stickerSync.active()) + Number(trafficSync.active()) + Number(workComments.active())
let controlFile
let stopping = false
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
    if (req.method === 'GET' && pathname === '/api/agent/models') {
      try { return response(res, 200, await listAgentModels(workspace)) } catch {
        return response(res, 503, { error: '无法读取本机 Pi 的模型列表，请检查 Pi 后重试。' })
      }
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
      const row = getTaskRow.get(id)
      if (row?.status !== 'awaiting_login') return response(res, 409, { error: '这条任务当前没有等待登录，请刷新队列。' })
      const details = publishDetails(row.work_id, row.platform)
      if (!details || details.blocked) return response(res, 409, { error: details?.blocked || '找不到任务对应的作品或平台。' })
      const result = JSON.parse(row.result_json)
      const stale = Boolean(result.preparationKey && result.preparationKey !== details.materialKey)
      if (stale && body?.refreshMaterials !== true) {
        return response(res, 409, { error: '登录期间素材已变更，可选择「用最新素材继续」或取消原任务后重新派发。' })
      }
      const now = nowBeijing()
      result.autoStart = true
      result.resumeAfterLogin = true
      if (stale) {
        result.preparationKey = details.materialKey
        result.materialsRefreshed = true
      } else {
        delete result.materialsRefreshed
      }
      if (Object.hasOwn(body, 'model')) result.model = body.model
      result.message = stale ? '已确认按最新素材继续填写，等待 Agent 核对原页面并用最新文案覆盖。' : '已请求继续，等待 Agent 核对原页面的登录状态。'
      result.log = [...(result.log || []).slice(-19), { at: now, status: 'queued', text: result.message }]
      const resumed = db.prepare("UPDATE agent_tasks SET status = 'queued', result_json = ?, updated_at = ? WHERE id = ? AND status = 'awaiting_login'").run(JSON.stringify(result), now, id)
      if (!resumed.changes) return response(res, 409, { error: '任务状态已更新，请刷新队列。' })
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
          if (row.status !== 'awaiting_user') return { errorStatus: 409, error: '只能对等待确认发布结果的任务发起立即核对。' }
          const prev = JSON.parse(row.result_json)
          const now = nowBeijing()
          const msg = '已请求立即核对平台发布结果。'
          const next = {
            ...prev,
            autoStart: true,
            receiptNextCheckAt: Date.now(),
            message: msg,
            log: [...(Array.isArray(prev.log) ? prev.log.slice(-19) : []), { at: now, status: 'awaiting_user', text: msg }],
          }
          updateTaskRow.run('awaiting_user', row.note, JSON.stringify(next), now, id)
          return { taskId: id }
        })
        if (result.error) return response(res, result.errorStatus, { error: result.error })
        runner.schedule()
        return response(res, 200, { task: hydrateTask(getTaskRow.get(id)), catalog: catalogPayload() })
      }
      const workId = textField(body?.workId, 120)
      const platform = textField(body?.platform, 40)
      if (!workId || !platform) return response(res, 400, { error: '请选择要核对的任务或作品和平台。' })
      const result = transaction(() => watchPublication(workId, platform, body.model, { immediate: true, manualPublished: body.manualPublished === true }))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (!result.watching || !result.taskId) return response(res, 409, { error: result.message || '当前状态无法发起核对。' })
      runner.schedule()
      return response(res, 200, { task: hydrateTask(getTaskRow.get(result.taskId)), catalog: catalogPayload() })
    }
    if (req.method === 'POST' && pathname === '/api/agent/start') {
      const body = await dispatchBody(req, res)
      if (!body) return
      const id = textField(body?.id, 80)
      const row = getTaskRow.get(id)
      if (!row || row.status !== 'queued') return response(res, 409, { error: '只能启动待接单任务。' })
      const blocked = publishDetails(row.work_id, row.platform)?.blocked
      if (blocked) return response(res, 409, { error: blocked })
      const result = JSON.parse(row.result_json)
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
        const id = `task-${randomUUID().slice(0, 8)}`
        const initResult = { autoStart: body.autoStart === true, model: body.model ?? null, message: '已加入队列，等待 Agent 接单', log: [{ at: now, status: 'queued', text: note ? `入队备注：${note}` : '已加入待发队列' }] }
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
      const result = transaction(() => watchPublication(workId, platform, body.model))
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
            if (row.status !== 'awaiting_user') continue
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
  const binding = { pid: process.pid, startedAt, port: boundPort, workspace: root, database, token: controlToken }
  controlId = controlFingerprint(binding)
  writeFileSync(temporary, JSON.stringify(binding), { mode: 0o600 })
  renameSync(temporary, record)
  controlFile = record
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
