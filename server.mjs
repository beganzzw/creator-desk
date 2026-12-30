import { publicationPhases, reportedPhases, planPhaseChoices } from './chrome-extension/publication-state.mjs'
import { createWorkMonitor } from './work-monitor.mjs'
import { createPublicationSync, moderationNotices } from './publication-sync.mjs'
import { createStorage } from './storage/service.mjs'
import { storageRoute } from './storage/http.mjs'
import { surveyJob, summarizeSurvey, verifiedBooking } from './agent/background-check.mjs'
import { createMessageCenter } from './agent/message-center.mjs'
import { publishNotices } from './agent/publish-notices.mjs'
import { collectionNotices } from './agent/collection-notices.mjs'
import { taskSchedule, scheduleLabels } from './ui/publish-schedule.mjs'
import { episodeNumber } from './ui/archive-order.mjs'
import { canSyncPublication, basePlatform, contentKind, isWritten, migrateContentKeys } from './content-key.mjs'
import { contentRoutes, contentReadbackProblem, contentReceiptProblem } from './agent/content-proof.mjs'
import { changedImages, wechatChannel, imageDetails, freezeImages, imageFilesProblem, imageReadbackProblem } from './agent/image-set.mjs'
import { imageReceiptProblem } from './scripts/wechat-image-receipt.mjs'
import { createSessionHistory } from './agent/session-history.mjs'
import { validateDelegation } from './agent/delegation.mjs'
import { createGoalStore } from './agent/goals.mjs'
import { createCollaboration } from './agent/collaboration.mjs'
import { confirmations, collaborationTools } from './agent/tool-registry.mjs'
import { surveyEligible, recoveryTarget, surveyInput, surveyDecision, stageRecovery } from './agent/recovery.mjs'
import { uploadInspectionProblem } from './scripts/inspect-upload.mjs'
import { validatedMentions } from './bot-mentions.mjs'
import { planTaskTurn, parseTaskTool } from './task-tools.mjs'
import { youtubeReplyId, youtubeCandidate } from './scripts/youtube-receipt.mjs'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, createReadStream, fstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { dirname, extname, isAbsolute, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app, checkStorage, controlFingerprint, controlPath, database, port } from './runtime-paths.mjs'
import next from 'next'
import { ensureFrontend, frontendCache } from './scripts/prepare-release.mjs'
import { pruneFrontendCache } from './scripts/frontend-cache.mjs'
import { blockedPublish, liveStates, loadCatalog, platforms as catalogBasePlatforms, publishingPages, root, states } from './catalog.mjs'
import { collectWorkCopySources, copyForPlatform, publishMaterial, recommendedCopySource, videoAssets, videoCopySources, workCapabilities } from './publish-material.mjs'
import { emptyMaterialPaths, materialKinds, migratePlatformMaterials, normalizedMaterialPaths } from './platform-materials.mjs'
import { titleLimit, titleLength } from './chrome-extension/title-limits.js'
import { canonicalAccount } from './accounts.mjs'
import { accountBindingPlatforms, browserSessionProblem, createAccountBindings, receiptIdentityProblem, validAccountBinding, validAccountIdentity } from './account-bindings.mjs'
import { createBrowserProfile } from './browser-profile.mjs'
import { readBrowserProfiles, readBrowserSession } from './browser-session.mjs'
import { inspectMaterial, materialLabels, registerMaterial, contentHash } from './material-files.mjs'
import { cleanupTaskSpaces, createAgentRunner, handOffTaskSpace, readYoutubeBotAccount } from './agent-runner.mjs'
import { agentPiAvailable, listAgentModels } from './agent-models.mjs'
import { prepareTaskInput } from './task-input.mjs'
import { checkUpdate, getUpdateInfo } from './auto-update.mjs'
import { createStickerSync } from './sticker-sync.mjs'
import { createTrafficSync } from './traffic-sync.mjs'
import { createExperience } from './creative-experience.mjs'
import { createJournal } from './creative-journal.mjs'
import { productionProgress } from './creative-progress.mjs'
import { workContext, publicContext, withProgress } from './creative-context.mjs'
import { createCreativeSessions } from './creative-sessions.mjs'
import { createCreativeDrafts } from './creative-drafts.mjs'
import { createWorkComments } from './work-comments.mjs'
import { createBotRuntimes } from './bot-runtime.mjs'
import { createWorkReviews, handleWorkReviewRequest, validateWorkReviewInput, reviewChatData, seriesChatData } from './work-review.mjs'
import { createBotHandoffs } from './bot-handoffs.mjs'
import { inspectQuality } from './media-quality.mjs'
import { repairReport, reviewBotProfile } from './bot-contracts.mjs'

checkStorage()
const currentVersion = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version
let updateCheck
async function updateStatus(check) {
  if (check && !updateCheck) updateCheck = checkUpdate().finally(() => { updateCheck = undefined })
  const info = await (check ? updateCheck : getUpdateInfo())
  updateReady = info.version && info.version !== currentVersion ? info.version : null
  return { currentVersion, latestVersion: info.latestVersion ?? null, readyVersion: info.version && info.version !== currentVersion ? info.version : null,
    checkedAt: info.lastCheck ?? null, enabled: info.automaticEnabled, installed: info.installed,
    message: info.message ?? '' }
}
const manifest = JSON.parse(readFileSync(join(app, 'chrome-extension', 'manifest.json'), 'utf8'))
const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, value => String.fromCharCode(97 + parseInt(value, 16)))
// The Web Store signs its own build. Keep the unpacked release usable alongside it.
const extensionOrigins = new Set([
  `chrome-extension://${extensionId}`,
  'chrome-extension://ligjncfjhmioogipfleepicecbipbcjh',
])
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
  CREATE TABLE IF NOT EXISTS publish_titles (
    work_id TEXT NOT NULL, platform TEXT NOT NULL, title TEXT NOT NULL,
    PRIMARY KEY (work_id, platform)
  );
  CREATE TABLE IF NOT EXISTS publish_copies (
    work_id TEXT NOT NULL, platform TEXT NOT NULL, source_platform TEXT NOT NULL DEFAULT '',
    body TEXT, topics TEXT,
    PRIMARY KEY (work_id, platform)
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
migrateContentKeys(db)
const materialPlatforms = new Map(catalogBasePlatforms.filter(p => p.id !== 'stickers').map(p => [p.id, p]))
migratePlatformMaterials(db)
const goals = createGoalStore(db)
const handoffs = createBotHandoffs(db, transaction)
const accountBindings = createAccountBindings(db, nowBeijing)
const bindingReads = new Set()
db.exec(`CREATE TABLE IF NOT EXISTS desk_profile_preferences (
  id TEXT PRIMARY KEY, alias TEXT NOT NULL DEFAULT '', preferred INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0)`)
const profileOptions = db.prepare('SELECT * FROM desk_profile_preferences')
function deskProfiles(profiles) {
  const prefs = new Map(profileOptions.all().map(p => [p.id,p]))
  return profiles.map(p => {
    const pref = prefs.get(p.id)
    if (!pref) return p
    return { ...p, alias: pref.alias, preferred: !!pref.preferred, revision: pref.revision,
      archived: !!pref.archived && !p.isDefault && !accountBindings.list().some(b => b.profileId === p.id) }
  })
}

// Short-lived approval for automatic verification. Never store login credentials or page contents.
const loginWindows = new Map()
const localBotIds = ['pi-local', 'local-quality', 'local-repair', 'local-review']
db.exec('CREATE TABLE IF NOT EXISTS bot_runtime_controls (bot_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1)')
for (const id of localBotIds) db.prepare('INSERT OR IGNORE INTO bot_runtime_controls(bot_id,enabled) VALUES (?,1)').run(id)
db.exec(`CREATE TABLE IF NOT EXISTS publish_settings (id INTEGER PRIMARY KEY CHECK(id=1), concurrency INTEGER NOT NULL CHECK(concurrency BETWEEN 1 AND 8));
  INSERT OR IGNORE INTO publish_settings VALUES (1,3)`)
const publishLimit = db.prepare('SELECT concurrency FROM publish_settings WHERE id=1')
const updateLimit = db.prepare('UPDATE publish_settings SET concurrency=? WHERE id=1 AND concurrency=?')
const readBotControl = db.prepare('SELECT enabled FROM bot_runtime_controls WHERE bot_id=?')
const writeBotControl = db.prepare('UPDATE bot_runtime_controls SET enabled=? WHERE bot_id=?')
let botRuntimes = null
const botEnabled = id => readBotControl.get(id)?.enabled !== 0
const botStoppedMessage = id => `${({ 'pi-local': '发布 Bot', 'local-quality': '素材质检 Bot', 'local-repair': '修复 Bot', 'local-review': '复盘 Bot' })[id]}已停止，请先启动。`
function botGate(id, res) {
  if (botEnabled(id)) return true
  response(res, 409, { error: botStoppedMessage(id), code: 'BOT_STOPPED' })
  return false
}
const piBotId = 'pi-local'
db.prepare('INSERT INTO agent_bots (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name WHERE agent_bots.name <> excluded.name').run(piBotId, '发布 Bot')
const readPiBot = db.prepare('SELECT * FROM agent_bots WHERE id = ?')
const saveBotBinding = db.prepare('UPDATE agent_bots SET binding_json = ? WHERE id = ?')
let bindingBot = false
const listPlatformMaterials = db.prepare('SELECT work_id, platform, paths FROM work_platform_materials')
const savePlatformMaterial = db.prepare('INSERT INTO work_platform_materials VALUES (?, ?, ?) ON CONFLICT(work_id, platform) DO UPDATE SET paths = excluded.paths')
const deletePlatformMaterial = db.prepare('DELETE FROM work_platform_materials WHERE work_id = ? AND platform = ?')
const getPlatformMaterial = db.prepare('SELECT paths FROM work_platform_materials WHERE work_id = ? AND platform = ?')
const listAccountAliases = db.prepare('SELECT platform, account, canonical FROM desk_accounts ORDER BY platform, canonical, account')
const saveAccountAlias = db.prepare('INSERT INTO desk_accounts VALUES (?, ?, ?) ON CONFLICT(platform, account) DO UPDATE SET canonical = excluded.canonical')
const removeAccountAlias = db.prepare('DELETE FROM desk_accounts WHERE platform = ? AND account = ?')
const listPublishTitles = db.prepare('SELECT * FROM publish_titles')
const getPublishTitle = db.prepare('SELECT title FROM publish_titles WHERE work_id = ? AND platform = ?')
const savePublishTitle = db.prepare('INSERT INTO publish_titles VALUES (?, ?, ?) ON CONFLICT(work_id, platform) DO UPDATE SET title = excluded.title')
const clearPublishTitle = db.prepare('DELETE FROM publish_titles WHERE work_id = ? AND platform = ?')
const listPublishCopies = db.prepare('SELECT * FROM publish_copies')
const getPublishCopy = db.prepare('SELECT * FROM publish_copies WHERE work_id = ? AND platform = ?')
const savePublishCopy = db.prepare('INSERT INTO publish_copies VALUES (?, ?, ?, ?, ?) ON CONFLICT(work_id, platform) DO UPDATE SET source_platform = excluded.source_platform, body = excluded.body, topics = excluded.topics')
const clearPublishCopy = db.prepare('DELETE FROM publish_copies WHERE work_id = ? AND platform = ?')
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
const listActiveTaskChannels = db.prepare("SELECT work_id, platform FROM agent_tasks WHERE status IN ('queued', 'running', 'awaiting_login', 'awaiting_user')")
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
const trafficSync = createTrafficSync({ db, catalog, registry: () => listAccountAliases.all(), refreshComments: item => workComments.refreshDue(item), accountBinding: bindingForAccount, allowStartup: process.env.CREATOR_DESK_STARTUP_SYNC !== '0' && !process.env.NODE_TEST_CONTEXT })
// Include account conflicts here. The metrics view filters snapshots to the selected account.
const commentSnapshots = db.prepare(`SELECT DISTINCT work AS workId,platform,account,
  json_extract(payload,'$.platformWorkId') AS platformWorkId,json_extract(payload,'$.match') AS match,
  json_extract(payload,'$.sourceAccount') AS sourceAccount,json_extract(payload,'$.accountIdentity') AS identityJson
  FROM traffic_snapshots WHERE platform='douyin' AND json_extract(payload,'$.platformWorkId') IS NOT NULL`)
function rawCommentSnapshots() {
  return commentSnapshots.all().map(({ identityJson, ...row }) => ({ ...row, accountIdentity: identityJson ? JSON.parse(identityJson) : null }))
}
const workComments = createWorkComments({ db, accountBinding: bindingForAccount, catalog() {
  const { data } = catalog()
  return { works: data.works, snapshots: [...data.snapshots, ...rawCommentSnapshots()] }
} })
const publicationSync = createPublicationSync({db,transaction,plans:listPlans,savePlan,binding:bindingForAccount,
  active:(id,key)=>activeTasksForChannel.all(id,key).length,
  enabled:process.env.CREATOR_DESK_STARTUP_SYNC!=='0' && !process.env.NODE_TEST_CONTEXT,
  drafts(key){
    const scan=catalog(),map=new Map()
    for(const w of scan.data.works){
      const c=w.channels[key]
      if(!c) continue
      const draft=publishDetails(w.id,key,scan)
      if(!draft) continue
      map.set(w.id,{...draft.materials,workTitle:w.title,account:c.configuredAccount,materialKey:draft.materialKey,
        protected:liveStates.includes(c.sourceStatus) || Boolean(draft.materialError || c.assetErrors?.length || c.imageTaskId || c.contentType && c.contentType!==contentKind(key))})
    }
    return map
  }})
const baselineCatalog = () => loadCatalog([], listWorks.all(), stickerSync.applySources)
let catalogAssets, messageTitles, legacyXhs = []
const workMonitor = createWorkMonitor({db,plans:listPlans,binding:bindingForAccount,
  titles(){ if (!messageTitles) catalog(); return messageTitles }, legacy:()=>legacyXhs,
  busy:()=>stopping || publicationSync.active() || trafficSync.active() || bindingReads.size>0 || runningIds().length>0,
  allowTimer:process.env.CREATOR_DESK_STARTUP_SYNC!=='0' && !process.env.NODE_TEST_CONTEXT})
function catalog() {
  const scan = loadCatalog(listPlans.all().map(row => JSON.parse(row.payload)), listWorks.all(), stickerSync.applySources)
  const byId = new Map(scan.data.works.map(work => [work.id, work]))
  for (const work of byId.values()) {
    for (const [key, channel] of Object.entries(work.channels)) {
      if (!canSyncPublication(key)) continue
      const phases = publicationPhases(channel)
      if (!phases.reviewStatus) delete channel.reviewStatus
      Object.assign(channel, phases)
    }
    work.platformMaterials = {}
  }
  for (const row of listPlatformMaterials.all()) {
    const work = byId.get(row.work_id)
    const info = materialPlatforms.get(row.platform)
    if (!work || !info) continue
    const paths = { ...emptyMaterialPaths, ...JSON.parse(row.paths) }
    const record = { video: null, cover: null, copy: null, paths }
    for (const kind of materialKinds) {
      const checked = inspectMaterial(workspace, paths[kind], kind)
      if (!checked) continue
      const link = registerMaterial(scan.assets, checked.path, kind, info.name + materialLabels[kind])
      record[kind] = link
      if (kind === 'copy') record.copyText = copyForPlatform(checked.text, row.platform)
    }
    work.platformMaterials[row.platform] = record
    // A valid override fixes only its own missing delivery file. Keep unrelated errors blocking.
    const channel = work.channels[row.platform]
    if (channel?.assetErrorFields && channel.assetErrors?.length) {
      for (const kind of materialKinds) {
        if (!record[kind] || !channel.assetErrorFields[kind]) continue
        channel.assetErrors = channel.assetErrors.filter(message => message !== channel.assetErrorFields[kind])
        delete channel.assetErrorFields[kind]
      }
      if (!Object.keys(channel.assetErrorFields).length) delete channel.assetErrorFields
    }
  }
  // Written tasks freeze the catalog key before imageDetails checks their snapshot.
  scan.baseMaterialKeys = new Map()
  scan.baseTitles = new Map()
  scan.baseBodies = new Map()
  for (const work of byId.values()) {
    for (const [key, channel] of Object.entries(work.channels)) {
      if (!isWritten(contentKind(key)) || !channel?.materialKey) continue
      const k = JSON.stringify([work.id, key])
      scan.baseMaterialKeys.set(k, channel.materialKey)
      scan.baseTitles.set(k, channel.title ?? '')
      scan.baseBodies.set(k, channel.body ?? '')
    }
  }
  scan.publishTitles = new Map()
  scan.publishCopies = new Map()
  const addOverride = (work, platform, patch) => {
    work.copyOverrides ??= {}
    work.copyOverrides[platform] = { sourcePlatform: '', title: null, body: null, topics: null, ...work.copyOverrides[platform], ...patch }
  }
  for (const { work_id, platform, source_platform, body, topics } of listPublishCopies.all()) {
    const work = byId.get(work_id)
    if (!work) continue
    const entry = { sourcePlatform: source_platform || '', body, topics }
    scan.publishCopies.set(JSON.stringify([work_id, platform]), entry)
    addOverride(work, platform, entry)
  }
  for (const { work_id, platform, title } of listPublishTitles.all()) {
    const work = byId.get(work_id)
    if (!work) continue
    scan.publishTitles.set(JSON.stringify([work_id, platform]), title)
    addOverride(work, platform, { title })
    if (isWritten(contentKind(platform))) {
      const channel = work.channels[platform]
      if (!channel?.materialKey || channel.title === title) continue
      channel.diskTitle ??= channel.title
      channel.diskMaterialKey ??= channel.materialKey
      channel.originalTitle = channel.title
      channel.title = title
      channel.materialKey = titledKey(channel.materialKey, platform, title)
    }
  }
  for (const [keyStr, entry] of scan.publishCopies) {
    const [work_id, platform] = JSON.parse(keyStr)
    if (!isWritten(contentKind(platform))) continue
    const work = byId.get(work_id)
    const channel = work?.channels[platform]
    if (!channel?.materialKey || channel.reusedFrom) continue
    const baseKey = scan.baseMaterialKeys.get(keyStr) ?? channel.materialKey
    const baseTitle = scan.baseTitles.get(keyStr) ?? channel.originalTitle ?? channel.title ?? ''
    const baseBody = scan.baseBodies.get(keyStr) ?? channel.body ?? ''
    const source = entry.sourcePlatform && entry.sourcePlatform !== platform ? work.channels[entry.sourcePlatform] : null
    if (source && source.contentType === contentKind(platform) && !source.assetErrors?.length && source.materialKey) {
      const srcKeyStr = JSON.stringify([work_id, entry.sourcePlatform])
      const srcBaseKey = scan.baseMaterialKeys.get(srcKeyStr) ?? source.materialKey
      const srcBaseTitle = scan.baseTitles.get(srcKeyStr) ?? source.originalTitle ?? source.title ?? ''
      const srcBaseBody = scan.baseBodies.get(srcKeyStr) ?? source.body ?? ''
      const nextTitle = scan.publishTitles.get(keyStr) || srcBaseTitle
      const nextBody = entry.body != null ? entry.body : srcBaseBody
      channel.diskTitle ??= baseTitle
      channel.diskBody ??= baseBody
      channel.diskMaterialKey ??= baseKey
      channel.originalTitle = srcBaseTitle
      channel.originalBody = srcBaseBody
      channel.title = nextTitle
      channel.body = nextBody
      channel.materialKey = adaptedKey(srcBaseKey, platform, {
        reusedFrom: entry.sourcePlatform, title: nextTitle, originalTitle: srcBaseTitle, body: nextBody, originalBody: srcBaseBody,
      })
    } else if (entry.body != null && entry.body !== baseBody) {
      channel.diskTitle ??= baseTitle
      channel.diskBody ??= baseBody
      channel.diskMaterialKey ??= baseKey
      channel.originalBody = baseBody
      channel.body = entry.body
      channel.materialKey = adaptedKey(baseKey, platform, {
        title: channel.title, originalTitle: baseTitle, body: entry.body, originalBody: baseBody,
      })
    }
  }
  messageTitles = new Map(scan.data.works.map(work=>[work.id,work.title]))
  legacyXhs = scan.data.works.filter(w=>w.channels.xhs?.status==='published' && (!w.channels.xhs.local || w.channels.xhs.sourceStatus==='published'))
    .map(w=>({workId:w.id,status:'published',account:w.channels.xhs.account,publishedAt:w.channels.xhs.publishedAt}))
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

async function dispatchBody(req, res, validate) {
  const body = await requestObject(req, res)
  if (body && validate) {
    const error = validate(body)
    if (error) { response(res, 400, { error }); return null }
  }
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

// All platform scheduling inputs are minute-precision Beijing wall times.
function scheduleTime(at) {
  return typeof at === 'string' && validDate(at) ? Date.parse(`${at}:00+08:00`) : NaN
}

function scheduleProblem(body, ids) {
  if (!Object.hasOwn(body, 'schedules')) return ''
  const times = body.schedules
  if (!times || typeof times !== 'object' || Array.isArray(times) || Object.keys(times).length !== ids.length ||
      !ids.every(id => Object.hasOwn(times, id))) return '请为每个选中的平台指定唯一的定时时间。'
  if (ids.includes('stickers')) return '微信表情不支持定时发布。'
  if (ids.some(id => !(scheduleTime(times[id]) > Date.now()))) return '定时发布时间必须是有效且晚于当前时间的北京时间。'
  return ''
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

// updatedAt also identifies the active turn. Adjacent turns can start in one clock tick.
let lastMessageMs = 0
function messageTime() {
  lastMessageMs = Math.max(Date.now(), lastMessageMs + 1)
  const date = new Date(lastMessageMs)
  return `${nowBeijing(date)}.${String(date.getMilliseconds()).padStart(3, '0')}`
}

function validSavedPage(result) {
  return Number.isSafeInteger(result.taskSpaceId) && result.taskSpaceId > 0 &&
    typeof result.pageLabel === 'string' && /^p\d+$/.test(result.pageLabel)
}

function systemInterruption(result) {
  if (Object.hasOwn(result, 'interruption')) return ['timeout', 'exit', 'restart', 'pause'].includes(result.interruption)
  // Exact messages emitted by older runners; arbitrary mentions of a timeout are not evidence.
  return [
    '填表超过时限未完成，已终止后台任务并交还浏览器空间。请核对原页面后重试。',
    'Pi 已退出，尚未回写填表结果。请核对浏览器页面后重新派发。',
    '工作台在任务执行期间重启。请核对已打开的发布页后重新派发。',
  ].includes(result.message)
}

function preparationRecoveryProblem(row, result, details, publishedCheck = false, uploadConfirmed = false) {
  const manualUpload = uploadConfirmed && row.status === 'failed' && result.interruption === 'content_failure' &&
    result.resumeAfterLogin === true && !result.checkpoint && !publishedCheck
  const interruptedLogin = row.status === 'awaiting_login' &&
    (result.resumeFromPage === true || result.resumeFromCheckpoint === true) && systemInterruption(result)
  if (row.mode !== 'prepare' || !['failed', 'awaiting_login'].includes(row.status) ||
      (publishedCheck && row.status !== 'failed' && !interruptedLogin)) {
    return '这条任务当前不能恢复，请刷新队列。'
  }
  if ((row.status === 'failed' || publishedCheck || interruptedLogin) &&
      ((!manualUpload && !systemInterruption(result)) || latestTaskForChannel.get(row.work_id, row.platform)?.id !== row.id)) {
    return '只能恢复同作品同平台最新的系统中断任务。'
  }
  if ((row.status === 'failed' || publishedCheck) && result.autoStart !== true) return '这条任务没有自动准备的系统中断记录。'
  if (row.status === 'failed' && !publishedCheck && (typeof result.preparationKey !== 'string' || !result.preparationKey.trim())) return '原任务缺少准备素材指纹，请先核对平台状态。'
  if (result.receipt || result.receiptRecovery || result.manualPublished) return '任务已进入发布核对，不能继续填表。'
  if (activeTasksForChannel.all(row.work_id, row.platform).some(other => other.id !== row.id) || (runningIds().includes(row.id) && !runner.isConversation?.(row.id))) {
    return '该作品和平台已有其他执行任务，请等待其结束后核对。'
  }
  if (!details || details.blocked) return details?.blocked || '找不到任务对应的作品或平台。'
  return ''
}

function resumeProblem(row, result, details, uploadConfirmed = false) {
  const problem = preparationRecoveryProblem(row, result, details, false, uploadConfirmed)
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
  const details = publishDetails(row.work_id, row.platform, snapshotCatalog, result)
  const materialChanged = Boolean(row.mode === 'prepare' && result.preparationKey && details?.materialKey && result.preparationKey !== details.materialKey)
  const canResume = !resumeProblem(row, result, details)
  // Older workers reported an interrupted upload as failed. Keep its original history.
  const awaitingUpload = (row.status === 'awaiting_login' && result.waitReason === 'upload') ||
    (row.status === 'failed' && !canResume && !resumeProblem(row, result, details, true))
  const canCheckPublished = !receiptRecoveryProblem(row, result, details)
  if (details && ['awaiting_user', 'done'].includes(row.status)) {
    const materials = result.preparedMaterials ?? (row.mode === 'prepare' && result.receiptRecovery === true && result.manualPublished === true ? result.receiptMaterials : null)
    if (materials) details.materials = materials
  }
  const task = {
    id: row.id,
    workId: row.work_id,
    platform: row.platform,
    mode: row.mode,
    status: row.status,
    statusLabel: row.status === 'awaiting_login' && result.waitReason === 'images' ? '待核对图片组' : row.status === 'awaiting_login' && result.waitReason === 'schedule' ? '待调整定时' : awaitingUpload ? '待确认上传' : agentTaskStates[row.status] ?? row.status,
    awaitingUpload,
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
  if (result.schedule) {
    const display = taskSchedule(task)
    if (display) task.statusLabel = display.label
    else if (result.receipt?.status === 'published') task.statusLabel = '已发布'
  }
  if (awaitingUpload || row.status === 'awaiting_login') task.uploadInspectionProblem = uploadInspectionProblem(task)
  const restart = restartKind(task)
  task.canRequestRestart = Boolean(restart)
  task.canRequestRefresh = restart === 'refresh'
  task.canInspectAccount = Boolean(validAccountBinding(result.accountBinding, basePlatform(row.platform)))
  task.canConversationCheck = Boolean((canCheckPublished || (row.status === 'failed' && awaitingUpload)) &&
    !materialChanged && !details?.blocked && recoveryReceiptMaterials(result, details))
  task.mission = goals.get(row.id)
  if (task.mission && ['published','listed'].includes(details?.channel?.status) && !result.receipt) {
    task.mission.registration = { status:details.channel.status, account:details.channel.account, at:details.channel.submittedAt }
  }
  task.missionEvents = goals.events(row.id, 10).map(({ snapshot, ...event }) => event)
  task.collaborations = collaboration.get(row.id)
  task.allowedCollaborations = !details || task.status === 'cancelled' ? [] : collaborationTools.filter(tool =>
    !task.collaborations.some(item => item.tool === tool) && (tool === 'quality' || tool === 'reviewlater' ||
    tool === 'review' && task.status === 'done' && result.receipt || tool === 'repair' && task.collaborations.some(c => c.tool === 'quality' && ['awaiting_review','done'].includes(c.status))))
  if (runner.checkingBackground?.(row.id)) task.backgroundChecking=true
  task.canBackgroundCheck = Boolean(result.accountBinding && ['awaiting_login','failed'].includes(row.status) &&
    latestTaskForChannel.get(row.work_id,row.platform)?.id===row.id && surveyJob(task,accountBindings.get(result.accountBinding.id)))
  task.canSurvey = surveyEligible(task)
  const proposal = result.restartRequest
  if (proposal?.kind && Object.hasOwn(confirmations, proposal.kind)) {
    if (proposal.guard === turnGuard(task) && (task.allowedCollaborations.includes(proposal.kind) ||
        task.canSurvey && ['survey','rebuild','fresh'].includes(proposal.kind))) task.restartPrompt = restartOptions(task, proposal.id, proposal.kind)
  } else if (task.canSurvey && !proposal && !result.chatRequested && result.log?.at(-1)?.text?.startsWith('只读核对：') && result.receiptChecks?.length) {
    task.restartPrompt = restartOptions(task, turnGuard(task), 'survey')
  } else if (result.restartRequest && (result.restartRequest.check ? task.canConversationCheck : task.canRequestRestart) && result.restartRequest.guard === turnGuard(task)) {
    task.restartPrompt = restartOptions(task, result.restartRequest.id)
  } else if (task.canConversationCheck && !result.restartRequest && !result.chatRequested && !result.receiptImmediate) {
    // Older conversations ended with a failed read. Offer an optional lookup, never replay the old request.
    const last = result.log?.at(-1), observation = result.uploadObservation
    if (observation?.at && observation.at === last?.at && last.text?.startsWith('原页核对：') &&
        ['unavailable', 'unknown', 'historical'].includes(observation.outcome)) {
      const prompt = restartOptions(task, turnGuard(task), 'check')
      if (prompt.account || prompt.accounts.length) task.restartPrompt = prompt
    }
  }
  return task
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
    const details = publishDetails(row.work_id, row.platform, undefined, JSON.parse(row.result_json))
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
  const working = runningIds().some(id => {
    const active = getTaskRow.get(id)
    return active?.status === 'running' && JSON.parse(active.result_json).botId === piBotId
  })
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
    return { error: '作品的 YouTube 账号与 发布 Bot 当前绑定的频道不一致。' }
  }
  return { ...owner, botBinding: binding }
}

function catalogPayload() {
  const snap = catalog()
  const agentTasks = listTaskRows.all()
    .map(row => hydrateTask(row, snap))
    .sort((a, b) => (taskOrder[a.status] ?? 9) - (taskOrder[b.status] ?? 9) || b.updatedAt.localeCompare(a.updatedAt))
  for (const task of agentTasks) if (task.status==='failed') task.issueResolution=sessionHistory.resolution(task.id,task.updatedAt)
  const accountAliases = listAccountAliases.all()
  const reviewActiveCount = workReviews.active()
  return { ...snap.data, publishConcurrency:publishLimit.get().concurrency, ...sessionHistory.snapshot(sessionInventory(agentTasks,snap)), reviewSessions:reviewSessions.all(), snapshots: trafficSync.mergeSnapshots(snap.data), followerSnapshots: trafficSync.followerSnapshots(), followerChanges: trafficSync.followerChanges(), workspace, extensionDirectory: join(app, 'chrome-extension'), agentTasks, agentBots: [piBot(), { id: 'local-review', name: '复盘 Bot', workspace: 'review', builtIn: true, enabled: botEnabled('local-review'), profile: reviewBotProfile, status: reviewActiveCount ? 'running' : agentPiAvailable() ? 'ready' : 'unavailable', activeCount: reviewActiveCount }], handoffSummary: handoffs.summary(), runningSessions: runningSessions(), agentTaskStates, agentVersion: queueVersion(), accountAliases, accountRegistry: accountAliases.filter(row => row.account === row.canonical) }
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
  const canonical = aliases.get(JSON.stringify([basePlatform(platform), value]))
  return canonical || value
}

function bindingForAccount(platform, account, identity) {
  platform = basePlatform(platform)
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
    if (basePlatform(plan.platform) === platform) include(plan.account, plan.accountIdentity)
  }
  for (const row of listTaskRows.all()) {
    if (basePlatform(row.platform) !== platform) continue
    const result = JSON.parse(row.result_json)
    if (result.accountBinding) include(result.accountBinding.account, result.accountBinding)
    else if (platform === 'youtube' && result.botBinding?.channelId) include(result.botBinding.account, { nativeType: 'youtube.channel', nativeId: result.botBinding.channelId })
  }
  return identities.size > 1 ? '历史任务或回执已核实为不同真实账号，不能合并这些名称。' : ''
}

function accountsPayload(snap = catalog()) {
  const aliases = listAccountAliases.all()
  const aliasMap = accountAliasMap(aliases)
  const rows = new Map()
  function add(platform, account, source) {
    platform = basePlatform(platform)
    const canonical = resolveAccountAlias(platform, account, aliasMap)
    if (!canonical) return
    const key = JSON.stringify([platform, account?.trim?.() || canonical])
    const existing = rows.get(key) ?? { platform, account: account?.trim?.() || canonical, canonical, sources: [], registered: false }
    if (!existing.sources.includes(source)) existing.sources.push(source)
    rows.set(key, existing)
  }
  for (const row of aliases) add(row.platform, row.account, '手动登记')
  for (const follower of trafficSync.followerSnapshots()) add(follower.platform, follower.account, '粉丝快照')
  for (const change of trafficSync.followerChanges()) add(change.platform, change.account, '粉丝变化')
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
  return baselineCatalog().data.platforms.filter(platform => !platform.basePlatform).map(platform => platform.id)
}

function titledKey(key, platform, title) {
  return createHash('sha256').update(JSON.stringify(['publish-title', key, platform, title])).digest('hex')
}

function adaptedKey(baseKey, platform, { reusedFrom = '', title = '', originalTitle = '', body = '', originalBody = '', topics = '', originalTopics = '' } = {}) {
  let key = baseKey
  if (reusedFrom) key = createHash('sha256').update(JSON.stringify(['publish-reuse', key, platform, reusedFrom])).digest('hex')
  if (title && title !== originalTitle) key = titledKey(key, platform, title)
  if (body !== originalBody || topics !== originalTopics) {
    key = createHash('sha256').update(JSON.stringify(['publish-copy', key, platform, body, topics])).digest('hex')
  }
  return key
}

function publishDetails(workId, platformId, preloaded, saved, options = {}) {
  const { assets, data, publishTitles, publishCopies, baseMaterialKeys, baseTitles, baseBodies } = preloaded ?? catalog()
  const work = data.works.find(work => work.id === workId)
  const platform = data.platforms.find(item => item.id === platformId)
  if (!work || !platform) return null
  const channel = platformId === 'wechat' ? wechatChannel(work, saved) : work.channels[platformId] ?? { status: 'pending' }
  const kind = contentKind(platformId)
  const keyId = JSON.stringify([workId, platformId])
  const savedCopy = publishCopies?.get(keyId) ?? null
  const savedTitle = publishTitles?.get(keyId) ?? null
  const requestedFrom = options.copyFrom !== undefined ? options.copyFrom : (savedCopy?.sourcePlatform || '')
  const platformLabel = id => {
    if (id === '__generic__') return '通用文案'
    const found = data.platforms.find(item => item.id === id)
    return found ? `${found.name}文案` : `${id}文案`
  }

  if (kind !== 'video') {
    const sources = collectWorkCopySources(work, kind)
    const copySources = sources.map(item => ({
      id: item.id, platform: item.platform, label: platformLabel(item.id),
      title: item.title, body: item.body, topics: '', dedicated: item.id === platformId,
    }))
    const hasOwn = channel.contentType === kind && !channel.reusedFrom
    let reusedSource = null
    if (requestedFrom && requestedFrom !== platformId) {
      reusedSource = sources.find(item => item.id === requestedFrom) ?? null
    } else if (!hasOwn) {
      reusedSource = recommendedCopySource(sources, platformId)
    }
    if (!saved && !hasOwn && !reusedSource) return null
    let effectiveChannel = channel
    let baseTitle = baseTitles?.get(keyId) ?? channel.originalTitle ?? channel.title ?? ''
    let baseBody = baseBodies?.get(keyId) ?? channel.originalBody ?? channel.body ?? ''
    let copySource = { mode: 'dedicated', platform: platformId, label: '本平台专属文案' }
    if (reusedSource) {
      const srcKeyId = JSON.stringify([workId, reusedSource.id])
      const srcBaseKey = baseMaterialKeys?.get(srcKeyId) ?? reusedSource.materialKey
      baseTitle = baseTitles?.get(srcKeyId) ?? reusedSource.title
      baseBody = baseBodies?.get(srcKeyId) ?? reusedSource.body
      const effectiveTitle = (options.copyFrom !== undefined ? '' : savedTitle) || baseTitle
      const effectiveBody = (options.copyFrom !== undefined ? null : savedCopy?.body) ?? baseBody
      const effectiveKey = adaptedKey(srcBaseKey, platformId, {
        reusedFrom: reusedSource.id, title: effectiveTitle, originalTitle: baseTitle, body: effectiveBody, originalBody: baseBody,
      })
      effectiveChannel = {
        ...channel, contentType: kind, status: channel.status ?? 'pending',
        title: effectiveTitle, originalTitle: baseTitle, body: effectiveBody, originalBody: baseBody,
        copyText: reusedSource.sourceText, summary: reusedSource.summary ?? '',
        images: reusedSource.images, cover: reusedSource.cover, covers: reusedSource.covers,
        copyFile: reusedSource.copyFile, materialKey: effectiveKey,
        reusedFrom: reusedSource.id, assetErrors: [],
      }
      copySource = { mode: 'reused', platform: reusedSource.id, label: platformLabel(reusedSource.id) }
    } else if (!saved && hasOwn) {
      const ownBaseKey = baseMaterialKeys?.get(keyId) ?? channel.diskMaterialKey ?? channel.materialKey ?? ''
      const effectiveTitle = (options.copyFrom !== undefined ? '' : savedTitle) || baseTitle
      const effectiveBody = (options.copyFrom !== undefined ? null : savedCopy?.body) ?? baseBody
      const effectiveKey = ownBaseKey ? adaptedKey(ownBaseKey, platformId, {
        title: effectiveTitle, originalTitle: baseTitle, body: effectiveBody, originalBody: baseBody,
      }) : ''
      effectiveChannel = {
        ...channel, title: effectiveTitle, originalTitle: baseTitle, body: effectiveBody, originalBody: baseBody,
        materialKey: effectiveKey,
      }
    }
    const details = imageDetails({ work, assets, saved, resolveFile: assetPath,
      platform: { ...platform, id: basePlatform(platformId), contentType: kind, upload: publishingPages[basePlatform(platformId)] },
      channel: { ...effectiveChannel, statusLabel: states[effectiveChannel.status] },
      blocked: Object.hasOwn(blockedPublish, effectiveChannel.status) ? blockedPublish[effectiveChannel.status] : '' })
    details.originalTitle = details.materials.originalTitle = baseTitle
    details.originalBody = baseBody
    details.originalTopics = ''
    details.copySource = copySource
    details.copySources = copySources
    details.reusedFrom = reusedSource?.id ?? ''
    details.adapted = Boolean((details.materials.title && details.materials.title !== baseTitle) || (details.materials.body !== baseBody))
    return details
  }

  const configured = work.platformMaterials?.[platformId] ?? { paths: emptyMaterialPaths }
  const errors = [...(channel.assetErrors ?? [])]
  for (const mKind of materialKinds) {
    if (configured.paths[mKind] && !configured[mKind]) {
      errors.push(`${platform.name}${materialLabels[mKind]}文件无效，请重新选择。`)
    }
  }
  const { video, covers } = videoAssets(work, platformId, channel)
  const extraTexts = []
  const workCopySource = !configured.paths.copy && work.copy ? assets.get(work.copy.href.slice('/asset/'.length)) : null
  const workCopyText = workCopySource && inspectMaterial(workspace, relative(workspace, workCopySource), 'copy')?.text
  if (workCopyText) extraTexts.push({ text: workCopyText, copyFile: work.copy })
  const sources = videoCopySources(work, platformId, extraTexts)
  const copySources = sources.map(item => ({
    id: item.id, platform: item.platform, label: platformLabel(item.id),
    title: item.title, body: item.body, topics: item.topics ?? '', dedicated: item.id === platformId,
  }))

  let draft = configured.paths.copy ? configured.copy : channel.copyFile ?? work.copy
  let copyChannel = channel
  let hasDedicated = false
  let dedicatedDraft = draft
  let dedicatedChannel = channel
  if (configured.copy) {
    const copyText = configured.copyText
    if (copyText) {
      hasDedicated = true
      dedicatedDraft = configured.copy
      dedicatedChannel = { ...channel, body: '', copyText, copyFile: configured.copy }
    }
  } else if (!configured.paths.copy && (channel.copyText?.trim() || channel.body?.trim())) {
    hasDedicated = true
    dedicatedDraft = channel.copyFile ?? work.copy
    dedicatedChannel = channel
  } else if (!configured.paths.copy && !channel.copyText && !channel.body && draft) {
    const usedByOtherChannel = !channel.copyFile && Object.values(work.channels).some(other => other.copyFile?.href === draft.href)
    const copyText = workCopyText && copyForPlatform(workCopyText, platformId, usedByOtherChannel)
    if (copyText) {
      hasDedicated = true
      dedicatedDraft = draft
      dedicatedChannel = { ...channel, copyText }
    } else if (usedByOtherChannel) {
      draft = null
    }
  }

  let reusedFrom = ''
  let copySource = { mode: 'fallback', platform: '', label: '仅作品标题' }
  let baseMaterials = null
  if (requestedFrom === '__none__') {
    draft = null
    copyChannel = { ...channel, body: '', copyText: '' }
    baseMaterials = { title: work.title, body: '', topics: '', sourceText: '' }
  } else if (requestedFrom && !(requestedFrom === platformId && hasDedicated)) {
    const picked = sources.find(item => item.id === requestedFrom)
    if (picked) {
      draft = picked.copyFile ?? null
      reusedFrom = picked.id
      copyChannel = { ...channel, body: '', copyText: picked.sourceText, copyFile: draft }
      baseMaterials = { title: picked.title || work.title, body: picked.body, topics: picked.topics, sourceText: picked.sourceText }
      copySource = { mode: 'reused', platform: picked.id, label: platformLabel(picked.id) }
    } else if (hasDedicated) {
      draft = dedicatedDraft
      copyChannel = dedicatedChannel
      copySource = { mode: 'dedicated', platform: platformId, label: '本平台专属文案' }
    }
  } else if (hasDedicated) {
    draft = dedicatedDraft
    copyChannel = dedicatedChannel
    copySource = { mode: 'dedicated', platform: platformId, label: '本平台专属文案' }
  } else if (configured.copy) {
    errors.push(`文案缺少唯一可用的${platform.name}章节。`)
    draft = configured.copy
    copyChannel = { ...channel, body: '', copyText: '', copyFile: configured.copy }
  } else if (platformId !== 'stickers') {
    const picked = recommendedCopySource(sources, platformId)
    if (picked) {
      draft = picked.copyFile ?? null
      reusedFrom = picked.id
      copyChannel = { ...channel, body: '', copyText: picked.sourceText, copyFile: draft }
      baseMaterials = { title: picked.title || work.title, body: picked.body, topics: picked.topics, sourceText: picked.sourceText }
      copySource = { mode: 'reused', platform: picked.id, label: platformLabel(picked.id) }
    }
  }

  const assetsForPublish = []
  for (const [role, links] of [['video', [video]], ['cover', covers], ['attachment', channel.assets ?? []]]) {
    for (const asset of links.filter(Boolean)) {
      const path = assetPath(assets.get(asset.href.slice('/asset/'.length)))
      if (path) assetsForPublish.push({ ...asset, role, path })
      else if (asset === channel[role] || asset === configured[role]) errors.push(`${materialLabels[role]}文件无效，请重新选择。`)
    }
  }
  if (platformId !== 'stickers' && !video && Object.values(work.channels).some(c => isWritten(c.contentType))) errors.push('该作品缺少视频成片。')
  const materialError = errors.join(' ')
  const resolvedBase = materialError ? { title: '', body: '', topics: '', sourceText: '' } : (baseMaterials ?? publishMaterial(work, copyChannel))
  const files = assetsForPublish.map(asset => {
    const stat = statSync(asset.path, { throwIfNoEntry: false })
    return [asset.href, stat?.size, stat?.isFile() ? contentHash(asset.path, stat.size) : '']
  })
  let materialKey = createHash('sha256').update(JSON.stringify([files, draft?.href, resolvedBase, materialError])).digest('hex')
  const originalTitle = resolvedBase.title
  const originalBody = resolvedBase.body
  const originalTopics = resolvedBase.topics
  const materials = { ...resolvedBase, originalTitle }
  let adapted = false
  if (!materialError) {
    const title = savedTitle && savedTitle !== originalTitle ? savedTitle : originalTitle
    const body = savedCopy?.body != null ? savedCopy.body : originalBody
    const topics = savedCopy?.topics != null ? savedCopy.topics : originalTopics
    materials.title = title
    materials.body = body
    materials.topics = topics
    adapted = Boolean(title !== originalTitle || body !== originalBody || topics !== originalTopics)
    materialKey = adaptedKey(materialKey, platformId, {
      reusedFrom, title, originalTitle, body, originalBody, topics, originalTopics,
    })
  }
  return {
    materialKey, originalTitle, originalBody, originalTopics, copySource, copySources, reusedFrom, adapted,
    requiresVideoProof: Object.keys(work.channels).some(key => key !== platformId && basePlatform(key) === platformId),
    work: { id: work.id, title: work.title, series: work.series },
    platform: { ...platform, upload: publishingPages[platformId] },
    channel: { ...copyChannel, ...(configured.paths.video && { video: configured.video }),
      ...(configured.paths.cover && { cover: configured.cover }), statusLabel: states[channel.status] },
    materialError,
    blocked: (Object.hasOwn(blockedPublish, channel.status) ? blockedPublish[channel.status] : '') || materialError,
    materials,
    assets: materialError ? [] : assetsForPublish,
    draft: materialError ? null : draft,
  }
}

// Use the native creator landing page when the editor requires a logged-in session or channel selection.
const writtenEntryPaths = {
  xhs__image_set: '/publish/publish?source=official&target=image',
  xhs__article: '/publish/publish?source=official',
  bilibili__article: '/platform/upload/text/edit',
  zhihu__article: '/write',
}
function manualUploadPage(channelId) {
  if (channelId === 'wechat__image_set') return publishingPages.wechat
  if (!isWritten(contentKind(channelId))) return publishingPages[channelId]
  const [host] = contentRoutes[channelId]
  return `https://${host}${writtenEntryPaths[channelId] ?? '/'}`
}

function channelKindForWork(work, id) {
  return id === 'wechat' && !work.channels.wechat__image_set && work.channels[id]?.contentType === 'image_set'
    ? 'image_set' : contentKind(id)
}

function publishChannelError(work, id, platformName) {
  const channel = work.channels[id]
  if (channel?.assetErrors?.length) return channel.assetErrors.join(' ')
  const kind = channelKindForWork(work, id)
  if (kind === 'video') {
    if (channel?.contentType && channel.contentType !== 'video') return '视频渠道的素材类型不一致。'
    const selected = work.platformMaterials?.[id]
    for (const [key, name] of Object.entries(materialLabels)) {
      if (selected?.paths?.[key] && !selected[key]?.href) return `${name}文件无效，请重新选择。`
    }
    if (selected?.paths?.copy && selected.copy?.href && !selected.copyText) return `文案缺少唯一可用的${platformName}章节。`
    const hasNonVideo = Object.keys(work.channels).some(key => channelKindForWork(work, key) !== 'video')
    if (hasNonVideo && !videoAssets(work, id).video?.href) return '缺少视频素材。'
    return ''
  }
  if (channel?.contentType === kind) {
    if (kind === 'image_set' || channel.images?.length) {
      const images = Array.isArray(channel.images) ? channel.images.filter(Boolean).sort((a, b) => a.order - b.order) : []
      if (!images.length || images.length !== channel.images.length) return '缺少原图。'
      const invalid = images.find((image, index) => !image.href || image.order !== index + 1)
      if (invalid) return `原图文件或编号异常：${invalid.name || invalid.order}`
    }
    const type = kind === 'article' ? '文章' : '图片'
    if (!channel.title?.trim() || !channel.body?.trim()) return `缺少${type}标题或正文。`
    if (!channel.materialKey?.trim()) return `缺少${type}素材指纹。`
    return ''
  }
  return collectWorkCopySources(work, kind).length ? '' : '缺少对应类型的素材。'
}

// Lightweight media-only work index for the Chrome extension side-panel picker.
// Excludes sticker albums, metrics/snapshots, AI drafts/sessions, and local filesystem paths.
function publishWorksPayload() {
  const { data, assets } = catalog()
  const mediaPlatforms = data.platforms.filter(item => basePlatform(item.id) !== 'stickers')
  const platforms = mediaPlatforms.map(item => {
    const kind = contentKind(item.id)
    return {
      id: item.id,
      name: item.name,
      basePlatform: basePlatform(item.id),
      contentType: kind,
      color: item.color || '',
      upload: isWritten(kind) ? manualUploadPage(item.id) : publishingPages[item.id],
    }
  })
  const mediaWorks = []
  for (const work of data.works) {
    if (!work.channels.stickers) {
      mediaWorks.push(work)
      continue
    }
    const { stickers: _ignored, ...channels } = work.channels
    if (Object.keys(channels).length || work.video) mediaWorks.push({ ...work, channels })
  }
  const mtimeCache = new Map()
  const hrefMtime = href => {
    if (typeof href !== 'string' || !href.startsWith('/asset/')) return 0
    const key = href.slice('/asset/'.length)
    if (mtimeCache.has(key)) return mtimeCache.get(key)
    const path = assetPath(assets.get(key))
    const mtime = (path && statSync(path, { throwIfNoEntry: false })?.mtimeMs) || 0
    mtimeCache.set(key, mtime)
    return mtime
  }
  // Only the delivered files date a work. Publication events belong to a single channel.
  const materialUpdatedAt = work => {
    let latest = Number(work.videoUpdatedAt) || 0
    const consider = value => { if (Number.isFinite(value) && value > latest) latest = value }
    const considerAsset = item => consider(hrefMtime(item?.href))
    considerAsset(work.video)
    considerAsset(work.cover)
    considerAsset(work.copy)
    for (const cover of work.covers ?? []) considerAsset(cover)
    for (const selected of Object.values(work.platformMaterials ?? {})) {
      considerAsset(selected?.video)
      considerAsset(selected?.cover)
      considerAsset(selected?.copy)
    }
    for (const ch of Object.values(work.channels ?? {})) {
      considerAsset(ch?.video)
      considerAsset(ch?.cover)
      considerAsset(ch?.copyFile)
      for (const image of ch?.images ?? []) considerAsset(image)
    }
    return Math.round(latest)
  }
  const activePairs = new Set(listActiveTaskChannels.all().map(row => `${row.work_id}\0${row.platform}`))
  const works = mediaWorks.map(work => {
    const updated = materialUpdatedAt(work)
    const caps = workCapabilities(work)
    const cover = work.covers?.find(item => item.title?.includes('3:4')) ?? work.cover ?? work.covers?.[0] ?? null
    const coverHref = typeof cover?.href === 'string' && cover.href.startsWith('/asset/') ? cover.href : ''
    const channels = []
    for (const item of mediaPlatforms) {
      const configured = Object.hasOwn(work.channels, item.id)
      const kind = channelKindForWork(work, item.id)
      if (!configured) {
        if (kind === 'video' && !caps.video) continue
        if (kind === 'image_set' && !caps.image_set) continue
        if (kind === 'article' && !caps.article) continue
      }
      const ch = work.channels[item.id]
      const status = ch?.status || 'pending'
      const blocked = Object.hasOwn(blockedPublish, status)
      const materialError = publishChannelError(work, item.id, item.name)
      const selected = work.platformMaterials?.[item.id]
      const hasOwnCopy = kind === 'video'
        ? (selected?.paths?.copy ? Boolean(selected.copyText) : Boolean(ch && !ch.reusedFrom && !ch.assetErrors?.length && (ch.copyFile || ch.copyText?.trim() || ch.body?.trim())))
        : Boolean(ch && !ch.reusedFrom && !ch.assetErrors?.length && ch.contentType === kind && ch.materialKey)
      channels.push({
        id: item.id,
        basePlatform: basePlatform(item.id),
        contentType: kind,
        status,
        statusLabel: states[status] ?? status,
        account: ch?.account || ch?.configuredAccount || '',
        scheduledAt: ch?.scheduledAt || '',
        publishedAt: ch?.publishedAt || '',
        blocked,
        materialError,
        ready: !blocked && !materialError && work.deliveryStage !== 'review',
        hasOwnCopy,
        configured,
        hasActiveTask: activePairs.has(`${work.id}\0${item.id}`),
      })
    }
    return {
      id: work.id,
      title: work.title,
      series: work.series || '',
      episode: work.episode || '',
      episodeNumber: episodeNumber(work),
      topic: work.topic || '',
      deliveryStage: work.deliveryStage || '',
      videoUpdatedAt: work.videoUpdatedAt || 0,
      materialUpdatedAt: updated,
      activityAt: updated, // Compatibility with already open side panels.
      coverHref,
      channels,
    }
  })
  works.sort((a, b) => b.materialUpdatedAt - a.materialUpdatedAt || b.episodeNumber - a.episodeNumber ||
    a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id))
  const series = [...new Set(works.map(work => work.series).filter(Boolean))]
  return { platforms, series, works }
}

// A shared image package can have the same catalog key on several channels.
// Bind the manual confirmation to the exact draft shown, without creating a task.
function manualDraft(workId, channelId, scheduledAt = '', expectedKey = '', { registering = false, snapshot } = {}) {
  if (typeof workId !== 'string' || !workId || typeof channelId !== 'string' || !channelId || channelId === 'stickers') {
    return { errorStatus:400, error:'请选择视频、图文或文章的作品和平台。' }
  }
  if (typeof scheduledAt !== 'string' || (scheduledAt && (!validDate(scheduledAt) || (!registering && scheduleTime(scheduledAt) <= Date.now())))) {
    return { errorStatus:400, error:'请选择有效的未来北京时间。' }
  }
  const draft = publishDetails(workId, channelId, snapshot)
  if (!draft) return { errorStatus:404, error:'找不到该作品或平台对应的内容类型。' }
  const { channel, platform } = draft
  const contentType = contentKind(channelId)
  const active = activeTasksForChannel.all(workId, channelId)
  // An immediate video opens its read-only watch before the panel reloads.
  if (active.length && (registering || scheduledAt || contentType !== 'video' || active.some(row => row.mode !== 'receipt'))) {
    return { errorStatus:409, error:'该作品在此渠道有活动任务，请先处理原任务。' }
  }
  if (draft.blocked || channel.imageTaskId || channel.platformWorkId || channel.publishedAt || channel.submittedAt) {
    return { errorStatus:409, error:draft.blocked || '该渠道已有提交记录。' }
  }
  const problem = isWritten(contentType) ? imageFilesProblem(draft) :
    !draft.assets.some(asset => asset.role === 'video') && '该作品缺少视频成片。'
  if (problem) return { errorStatus:409, error:problem }
  const materialKey = createHash('sha256').update(JSON.stringify(['manual', workId, channelId, contentType,
    draft.materialKey, channel.account, channel.configuredAccount, scheduledAt])).digest('hex')
  if (expectedKey !== materialKey && (registering || (expectedKey && expectedKey !== draft.materialKey))) {
    return { errorStatus:409, error:'作品、平台、账号、预约时间或素材已变更，请重新读取发布内容。' }
  }
  return { draft:{ ...draft, method:'manual', platform:{ ...platform, upload:manualUploadPage(channelId) }, channelId,
    contentType, images:draft.images ?? [], scheduledAt, materialKey, sourceMaterialKey:draft.materialKey } }
}

function singleLineTitle(value) {
  return typeof value === 'string' && titleLength(value) <= 256 && !/[\p{Cc}\u2028\u2029]/u.test(value)
}

function updatePublishTitle(body) {
  const { workId, platform, title, materialKey, sourceMaterialKey } = body
  const key = sourceMaterialKey ?? materialKey
  if (typeof workId !== 'string' || !workId || typeof platform !== 'string' || !platform || platform === 'stickers' ||
      typeof key !== 'string' || !key || !singleLineTitle(title) || (title && !title.trim())) {
    return { errorStatus:400, error:'请提供作品、发布渠道、素材指纹和单行标题。' }
  }
  const draft = publishDetails(workId, platform)
  if (!draft) return { errorStatus:404, error:'找不到该作品或发布渠道。' }
  const { channel } = draft
  if (activeTasksForChannel.all(workId, platform).length || draft.blocked || channel.imageTaskId || channel.platformWorkId ||
      channel.reportedWorkId || channel.publishedAt || channel.submittedAt) {
    return { errorStatus:409, error:draft.blocked || '该渠道有活动任务或已有提交记录。' }
  }
  if (key !== draft.materialKey) return { errorStatus:409, error:'素材已变化，请重新读取发布内容。' }
  const value = title.trim()
  const limit = titleLimit(platform)
  if (value && limit && titleLength(value) > limit) return { errorStatus:400, error:`该渠道标题不能超过 ${limit} 字。` }
  if (!value || value === draft.originalTitle) clearPublishTitle.run(workId, platform)
  else savePublishTitle.run(workId, platform, value)
  return { ok:true }
}

function updatePublishCopy(body) {
  const { workId, platform, materialKey, sourceMaterialKey, reset } = body
  const key = sourceMaterialKey ?? materialKey
  if (typeof workId !== 'string' || !workId || typeof platform !== 'string' || !platform || platform === 'stickers' ||
      typeof key !== 'string' || !key) {
    return { errorStatus:400, error:'请提供作品、发布渠道和素材指纹。' }
  }
  const draft = publishDetails(workId, platform)
  if (!draft) return { errorStatus:404, error:'找不到该作品或发布渠道。' }
  const { channel } = draft
  const switchingSource = typeof body.sourcePlatform === 'string' && body.sourcePlatform !== ''
  const onlyMissingSection = Boolean(draft.materialError && switchingSource &&
    draft.materialError.includes('缺少唯一可用的') && !channel.assetErrors?.length)
  if (activeTasksForChannel.all(workId, platform).length || (draft.blocked && !onlyMissingSection) ||
      channel.imageTaskId || channel.platformWorkId || channel.reportedWorkId || channel.publishedAt || channel.submittedAt) {
    return { errorStatus:409, error:draft.blocked || '该渠道有活动任务或已有提交记录。' }
  }
  if (key !== draft.materialKey) return { errorStatus:409, error:'素材已变化，请重新读取发布内容。' }
  if (reset === true) {
    clearPublishCopy.run(workId, platform)
    clearPublishTitle.run(workId, platform)
    return { ok:true, draft:publishDetails(workId, platform) }
  }
  const kind = contentKind(platform)
  const existing = getPublishCopy.get(workId, platform)
  let sourcePlatform = existing?.source_platform || ''
  const sourceChanged = Object.hasOwn(body, 'sourcePlatform')
  if (sourceChanged) {
    if (typeof body.sourcePlatform !== 'string') return { errorStatus:400, error:'请选择有效的文案来源。' }
    const allowed = new Set(['', ...(kind === 'video' ? ['__none__'] : []), ...(draft.copySources ?? []).map(item => item.id)])
    if (!allowed.has(body.sourcePlatform)) return { errorStatus:400, error:'所选文案来源不适用于当前作品或内容类型。' }
    sourcePlatform = body.sourcePlatform
  }
  const hasTitle = Object.hasOwn(body, 'title')
  const hasBody = Object.hasOwn(body, 'body')
  const hasTopics = Object.hasOwn(body, 'topics')
  if (hasTitle && (!singleLineTitle(body.title) || (body.title && !body.title.trim()))) {
    return { errorStatus:400, error:'标题须为单行且不超过 256 字。' }
  }
  if (hasBody && body.body !== null && (typeof body.body !== 'string' || body.body.length > 30_000)) {
    return { errorStatus:400, error:'正文须为不超过 30000 字的文本。' }
  }
  if (hasTopics && body.topics !== null && (typeof body.topics !== 'string' || body.topics.length > 1000)) {
    return { errorStatus:400, error:'话题须为不超过 1000 字的文本。' }
  }
  const baseDraft = sourceChanged ? publishDetails(workId, platform, undefined, undefined, { copyFrom: sourcePlatform }) : draft
  if (!baseDraft) return { errorStatus:400, error:'所选文案来源无法用于当前渠道。' }
  const nextTitle = hasTitle ? body.title.trim()
    : (sourceChanged ? '' : (getPublishTitle.get(workId, platform)?.title ?? ''))
  const limit = titleLimit(platform)
  if (nextTitle && limit && titleLength(nextTitle) > limit) {
    return { errorStatus:400, error:`该渠道标题不能超过 ${limit} 字。` }
  }
  let nextBody = hasBody ? body.body : (sourceChanged ? null : (existing?.body ?? null))
  let nextTopics = kind !== 'video' ? null : (hasTopics ? body.topics : (sourceChanged ? null : (existing?.topics ?? null)))
  if (nextBody != null && nextBody === baseDraft.originalBody) nextBody = null
  if (nextTopics != null && nextTopics === baseDraft.originalTopics) nextTopics = null
  const effectiveBody = nextBody != null ? nextBody : baseDraft.originalBody
  if (isWritten(kind) && !effectiveBody.trim()) {
    return { errorStatus:400, error:'图文或文章正文不能为空。' }
  }
  if (!nextTitle || nextTitle === baseDraft.originalTitle) clearPublishTitle.run(workId, platform)
  else savePublishTitle.run(workId, platform, nextTitle)
  const defaultSource = baseDraft.copySources?.some(item => item.id === platform) ? platform : ''
  const normalizedSource = sourcePlatform === defaultSource ? '' : sourcePlatform
  if (!normalizedSource && nextBody == null && nextTopics == null) clearPublishCopy.run(workId, platform)
  else savePublishCopy.run(workId, platform, normalizedSource, nextBody, nextTopics)
  return { ok:true, draft:publishDetails(workId, platform) }
}

// A browser observation confirmed by the operator is not a verified native identity.
function validReportedId(id, platform) {
  return typeof id === 'string' && (/^[a-zA-Z0-9_:-]{1,128}$/.test(id) || platform === 'channels' && /^export\/[\w-]{20,120}$/.test(id))
}

function registerManualPublication(body) {
  const { workId, platform, contentType, status, account, scheduledAt = '', submittedAt = '', url = '' } = body
  const fields = ['workId','platform','contentType','status','account','scheduledAt','submittedAt','url','materialKey','reportedWorkId','reviewStatus','uploadStatus','platformTitle']
  if ((body.platformTitle !== undefined && !singleLineTitle(body.platformTitle)) || !reportedPhases(body) || Object.keys(body).some(key => !fields.includes(key)) || !['published','booked','queued'].includes(status) ||
      (body.reportedWorkId != null && !validReportedId(body.reportedWorkId, body.platform)) ||
      !account || account !== textField(account, 128) || url !== textField(url, 2000) || !body.materialKey) {
    return { errorStatus:400, error:'请明确选择手动登记状态、平台账号并提交原素材指纹。' }
  }
  const snapshot = catalog()
  const result = manualDraft(workId, platform, scheduledAt, body.materialKey, { registering:true, snapshot })
  if (result.error) return result
  const { draft } = result
  const { channel, platform:{ id } } = draft
  if (contentType !== draft.contentType) return { errorStatus:409, error:'登记类型与原渠道不一致。' }
  const due = scheduleTime(scheduledAt)
  const actual = scheduleTime(submittedAt)
  const validTime = status === 'booked'
    ? due > Date.now() && submittedAt === '' && url === ''
    : Number.isFinite(actual) && actual > 0 && actual <= Date.now() && (!scheduledAt || actual >= due)
  if (!validTime) {
    return { errorStatus:400, error:'未来时间只能登记预约。已发布或待审核须填写平台实际时间，且不能早于预约时间。' }
  }
  if (url && !validReceiptUrl(url, id)) return { errorStatus:400, error:'请填写该平台的作品链接。' }
  const original = [channel.account, channel.configuredAccount].filter(Boolean)
  if (original.some(value => resolveAccountAlias(id, value) !== resolveAccountAlias(id, account))) {
    return { errorStatus:409, error:'请保留该渠道的原账号。' }
  }
  if (!accountsPayload(snapshot).accounts.some(row => row.platform === id && [row.account, row.canonical].includes(account))) {
    return { errorStatus:400, error:'请选择该平台已有的账号。' }
  }
  const plan = { workId, platform, contentType, status, account, scheduledAt, url, note:channel.note,
    source:'manual', verified:false, materialKey:draft.sourceMaterialKey }
  if (draft.reusedFrom) plan.reusedFrom = draft.reusedFrom
  Object.assign(plan, reportedPhases(body))
  if (body.platformTitle?.trim()) plan.platformTitle = body.platformTitle.trim()
  if (body.reportedWorkId) plan.reportedWorkId = body.reportedWorkId
  if (status !== 'booked') plan.submittedAt = submittedAt.replace('T', ' ')
  if (status === 'published') plan.publishedAt = plan.submittedAt
  savePlan.run(workId, platform, JSON.stringify(plan))
  return { workId, channelId:platform, contentType, status, scheduledAt, submittedAt, account, url, source:'manual', verified:false }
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

async function runRepairHandoff(start) {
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
    return result
  } catch {
    const result = handoffs.finishRepair(id, start.runToken, undefined, '素材修复未完成，请重新发起。')
    return result
  } finally { repairRuns.delete(id) }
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
  for (const [id, material] of Object.entries(work.platformMaterials ?? {})) collect(materialPlatforms.get(id)?.name || id, material)
  for (const [id, channel] of Object.entries(work.channels)) collect(snap.data.platforms.find(item => item.id === id)?.name || id, channel)
  return packet
}

function updatePlatformMaterial(body) {
  const paths = normalizedMaterialPaths(body?.paths)
  const compare = body && Object.hasOwn(body, 'expectedPaths')
  const expected = compare && normalizedMaterialPaths(body.expectedPaths)
  const platform = typeof body?.platform === 'string' ? body.platform : ''
  const info = materialPlatforms.get(platform)
  if (!info || !paths || (compare && !expected) || (compare && Object.hasOwn(paths, 'copy') && !Object.hasOwn(expected, 'copy'))) {
    return { errorStatus: 400, error: '请提交视频平台及成片、封面路径。' }
  }
  const { workId } = body
  const work = baselineCatalog().data.works.find(work => work.id === workId)
  if (!work) return { errorStatus: 404, error: '找不到这件作品。' }
  return transaction(() => {
    const row = getPlatformMaterial.get(workId, platform)
    const current = row ? { ...emptyMaterialPaths, ...JSON.parse(row.paths) } : emptyMaterialPaths
    if (compare && Object.keys(expected).some(kind => current[kind] !== expected[kind])) {
      return { errorStatus: 409, error: `${info.name}的素材路径已更新，请重新打开表单后保存。` }
    }
    paths.copy ??= current.copy
    if (!workCapabilities(work).video && Object.values(paths).some(Boolean)) {
      return { errorStatus: 400, error: '该作品没有视频渠道。' }
    }
    for (const kind of materialKinds) {
      if (paths[kind] && !inspectMaterial(workspace, paths[kind], kind)) {
        return { errorStatus: 400, error: `${materialLabels[kind]}须为工作区内可读取的普通素材文件。` }
      }
    }
    if (materialKinds.every(kind => !paths[kind])) deletePlatformMaterial.run(workId, platform)
    else savePlatformMaterial.run(workId, platform, JSON.stringify(paths))
    return {}
  })
}

function recoverInterruptedReceipt(row) {
  const prev = JSON.parse(row.result_json)
  const details = publishDetails(row.work_id, row.platform, undefined, JSON.parse(row.result_json))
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

function resumeTask(id, body, reply, selectedTool, restart = false) {
  const row = getTaskRow.get(id)
  if (!row) return { errorStatus: 409, error: '找不到这条可恢复任务，请刷新队列。' }
  const details = publishDetails(row.work_id, row.platform, undefined, JSON.parse(row.result_json))
  const result = JSON.parse(row.result_json)
  if (isWritten(result.contentType) && (!details || details.materialError || result.imageSet?.materialKey !== details.materialKey)) return { errorStatus:409, error:changedImages }
  const problem = resumeProblem(row, result, details, restart || selectedTool === 'uploaded' || Boolean(reply && explicitTaskAction(reply) === 'uploaded'))
  if (problem && reply && row.status === 'failed' && !resumeProblem(row, result, details, true)) {
    return { errorStatus: 409, error: '原页的上传状态尚未确认，请先核对成片是否已上传。' }
  }
  if (problem) return { errorStatus: 409, error: problem }
  const stale = Boolean(result.preparationKey && result.preparationKey !== details.materialKey)
  if (stale && body.refreshMaterials !== true) {
    return { errorStatus: 409, error: '暂停期间素材已变更，请确认「用最新素材继续」。' }
  }
  const now = reply ? messageTime() : nowBeijing()
  const log = Array.isArray(result.log) ? [...result.log] : []
  if (result.message && !log.some(entry => entry.status === row.status && entry.text === result.message)) {
    log.push({ at: row.updated_at, status: row.status, text: result.message })
  }
  if (result.chatRequested) return { errorStatus: 409, error: 'Bot 正在处理上一条回复。' }
  if (reply) {
    result.userReply = reply
    result.replyReadOnly = Boolean(selectedTool)
    if (!selectedTool) result.userReplyAt = now
    if (!selectedTool) log.push({ at: now, status: row.status, text: `人工回复：${reply}` })
  }
  delete result.restartRequest
  const check=result.backgroundCheck
  if (check && !stale && ['pending','published','scheduled','mismatch'].includes(check.outcome)) return {errorStatus:409,error:'后台存在待核实记录或账号冲突，请先核对平台状态。'}
  const recover = check && result.uploadObservation?.missing && !result.checkpoint && !stale
  if (recover) {
    if (!hydrateTask(row).canBackgroundCheck || !['draft','uploaded'].includes(check.outcome) || !check.candidateId ||
        !(Date.now()-Date.parse(check.at.replace(' ','T')+'+08:00')<15*60000)) return {errorStatus:409,error:'原页已丢失，尚无近期可复用的草稿或素材记录，请先核对后台。'}
    const {taskSpaceId,pageLabel,pageCheckpoint,accountBinding,message}=result
    result.recoveryHistory=[...(result.recoveryHistory||[]),{taskSpaceId,pageLabel,pageCheckpoint,accountBinding,message,at:now}]
    result.recoveryCandidate={id:check.candidateId,kind:check.outcome,at:check.at}
    for (const key of ['taskSpaceId','pageLabel','pageCheckpoint','resumeAfterLogin','resumeFromPage','firstUploadRequest']) delete result[key]
    result.recoveryDraftOnly=true
    result.recoveryLaunch='rebuild'
  }
  delete result.backgroundCheck
  delete result.backgroundStopped
  delete result.waitReason
  delete result.schedulePhase
  result.autoStart = true
  if (result.checkpoint) result.resumeFromCheckpoint = true
  else if (!recover) {
    result.resumeAfterLogin = true
    if (row.status === 'failed') result.resumeFromPage = true
  }
  if (stale) {
    result.preparationKey = details.materialKey
    result.materialsRefreshed = true
  }
  if (Object.hasOwn(body, 'model')) result.model = body.model
  result.message = recover ? '将在原账号中核实并复用已有草稿或素材，不重新上传。' : stale ? '已确认按最新素材继续，等待核对原页面。' : '等待 Agent 核对原发布页面。'
  result.log = [...log, { at: now, status: 'queued', text: result.message }]
  const changed = db.prepare('UPDATE agent_tasks SET status = ?, result_json = ?, updated_at = ? WHERE id = ? AND status = ?')
    .run('queued', JSON.stringify(result), now, id, row.status)
  return changed.changes ? {} : { errorStatus: 409, error: '任务状态已更新，请刷新队列。' }
}

function recordTaskChat(row, previous, reply, fromChat, turn, summary) {
  if (previous.chatRequested) return { errorStatus: 409, error: 'Bot 正在处理上一条回复。' }
  const now = fromChat ? messageTime() : nowBeijing()
  const log = Array.isArray(previous.log) ? previous.log.slice(-19) : []
  if (!log.length && previous.message) log.push({ at: row.updated_at, status: row.status, text: previous.message })
  log.push({ at: now, status: row.status, text: `人工回复：${reply}`, ...(summary && { input: summary }), ...(turn?.mode === 'readonly' && { readonly: true }) })
  const chatRequested = row.status === 'running' ? undefined : { at: now, text: reply, ...turn }
  // Read-only inputs must never replace a saved preparation instruction or retry guard.
  delete previous.restartRequest
  const instruction = turn?.mode === 'readonly' ? {} : { userReply: reply, replyReadOnly: fromChat, userReplyAt: now }
  updateTaskRow.run(row.status, row.note, JSON.stringify({ ...previous, ...instruction, chatDraft: undefined, chatRequested, log }), now, row.id)
  return { recorded: true, chatQueued: Boolean(chatRequested), task: hydrateTask(getTaskRow.get(row.id)) }
}

function retryTask(row, body = {}, fromChat = false) {
  const reply = textField(body?.reply, 500)
  if (!fromChat && reply.length < 4) return { errorStatus: 400, error: '请填写回复，说明已改动的素材、平台状态或下一步。' }
  if (!row) return { errorStatus: 404, error: '找不到这个 Agent 任务。' }
  const previous = JSON.parse(row.result_json)
  const dispatchable = ['failed', 'cancelled'].includes(row.status)
  if (body?.dispatch === false || !dispatchable) {
    return recordTaskChat(row, previous, reply, fromChat)
  }
  const details = publishDetails(row.work_id, row.platform, undefined, JSON.parse(row.result_json))
  if (!details) return { errorStatus: 404, error: '找不到任务对应的作品或平台。' }
  if (details.blocked) return { errorStatus: 409, error: details.blocked }
  if (isWritten(previous.contentType) && (previous.pageCheckpoint || previous.imageReadback || validSavedPage(previous))) {
    return { errorStatus:409, error:'原图文任务已记录上传页面，禁止重新上传，请核对原页。' }
  }
  const binding = previous.accountBinding
  if (binding && ((previous.accountProtocol != null && previous.accountProtocol !== 1) || !validAccountBinding(binding, basePlatform(row.platform)))) {
    return { errorStatus: 409, error: '原任务的账号环境记录不完整，请先核对账号后再派发。' }
  }
  if (findActiveTask.get(row.work_id, row.platform)) return { errorStatus: 409, error: '该作品和平台已有活动任务，请等待其结束后再派发。' }
  // A repeated click or the same reply must not reproduce the same failure silently.
  if (previous.userReply === reply) return { errorStatus: 409, error: '与上次回复相同，未改变任何条件；请补充新情况或改用核对已发。' }
  const depth = (Number.isInteger(previous.retryDepth) ? previous.retryDepth : 0) + 1
  if (depth > 3) return { errorStatus: 409, error: '该任务已按回复重新派发 3 次。请直接到平台处理，或核对已发后结束任务。' }
  const id = `task-${randomUUID().slice(0, 8)}`
  const now = fromChat ? messageTime() : nowBeijing()
  const message = '已按你的回复重新派发，等待 Agent 重新准备发布页。'
  const result = {
    ...(previous.botId ? { botId: previous.botId } : {}),
    ...(previous.botProfile ? { botProfile: previous.botProfile } : {}),
    ...(previous.botBinding ? { botBinding: previous.botBinding } : {}),
    ...(binding && { accountProtocol: 1, accountBinding: binding, expectedAccount: binding.account }),
    ...(previous.expectedAccount && !binding && { expectedAccount: previous.expectedAccount }),
    ...freezeImages(details),
    ...(previous.schedule && { schedule: { at: previous.schedule.at, state: 'requested' } }),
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

// Only complete, affirmative commands can change a publishing task. Questions and
// instructions containing qualifiers stay in the read-only conversation.
function explicitTaskAction(text) {
  const command = text.trim().replace(/[。！!]+$/, '').replace(/[，,、\s]/g, '')
  if (/^(?:我)?(?:已(?:经)?(?:在原页)?(?:手动)?上传(?:了|完成|成功|好了)?|上传(?:了|完成了?|好了|成功了?))(?:(?:请|可以)?继续(?:填写|填表|原页)?)?$/.test(command)) return 'uploaded'
  // Explicit confirmations work offline. Free-form requests go through the task planner.
  if (/^(?:请)?(?:用|使用|按)最新素材继续(?:原页|填写|填表)?$/.test(command)) return 'refresh'
  if (['继续', '继续原页', '继续填写', '已登录继续填写', '已经确认了继续', '已确认继续'].includes(command)) return 'resume'
  if (['已确认', '已登录', '已验证'].includes(command)) return 'confirmed'
  if (/^(?:我)?(?:刚刚|刚才|刚)?(?:已(?:经)?(?:手动)?(?:点击|点了)?|(?:手动)?(?=发布好了|发好了|发布了|发了|发表了|投稿了|提交了))(?:发布|发表|发出|投稿|提交|发)(?:好了|了|成功|完成)?(?:(?:请|请帮我|帮我)?(?:立即)?(?:核对|查看|检查)(?:一下|回执|发布状态|已发)?)?$/.test(command) || command === '核对已发') return 'published'
  if (['核对', '立即核对'].includes(command)) return 'check'
  if (/^(?:已确认平台无草稿|已(?:经)?(?:更换|修改|换好|更新)(?:了)?(?:素材|成片|封面))?(?:请|可以|请按新素材|按新素材)?(?:重新派发|重试|重新准备|重新上传|再试一次)$/.test(command)) return 'retry'
  return 'chat'
}

// A decision has no authority beyond this task snapshot. No tool takes model-supplied arguments.
function turnGuard(task) {
  const { result: r, details: d } = task
  return createHash('sha256').update(JSON.stringify([bootId, task.id, task.status, task.mode, task.platform, task.workId,
    r.model, r.contentType, r.imageSet?.materialKey, r.schedule, r.botId, r.accountProtocol, r.accountBinding, r.botBinding, r.expectedAccount, r.checkpoint, r.pageCheckpoint,
    r.taskSpaceId, r.pageLabel, r.preparationKey, r.receiptVideoId, r.receipt, r.receiptImmediate, r.receiptChecks?.at(-1),
    d?.materialKey, d?.channel?.status, d?.channel?.account, d?.channel?.configuredAccount, d?.blocked])).digest('hex')
}

// A restart proposal has no execution rights. Preserve the original page whenever one exists.
function restartKind(task) {
  const r = task.result
  if (task.mode !== 'prepare' || !['failed', 'awaiting_login', 'cancelled'].includes(task.status) ||
      !task.details || task.details.blocked || task.details.materialError ||
      r.receipt || r.receiptImmediate || r.manualPublished || r.receiptRecovery || r.receiptVideoId ||
      latestTaskForChannel.get(task.workId, task.platform)?.id !== task.id ||
      activeTasksForChannel.all(task.workId, task.platform).some(other => other.id !== task.id)) return ''
  if (validSavedPage(r) && (task.canResume || task.awaitingUpload)) {
    if (task.materialChanged) return 'refresh'
    // Legacy login recoveries sometimes stopped on the work list before a file was ever selected.
    const claimed = r.log?.some(entry => !entry.readonly && entry.text?.startsWith('人工回复：') &&
      ['published', 'uploaded'].includes(explicitTaskAction(entry.text.slice(5))))
    if (task.awaitingUpload && !claimed && !r.checkpoint && !r.pageCheckpoint && !r.preparedMaterials &&
        !r.firstUploadAttempted && !r.priorUploadEvidence && !r.botBinding && task.platform !== 'youtube' &&
        !['ready', 'progress', 'processing'].includes(r.uploadObservation?.outcome) &&
        /未上传任何文件|尚未选择或上传|尚未选片|从未选择文件|未选择任何文件/.test(r.message) &&
        !/上传成功|已上传完成|已成功上传|上传已完成/.test(r.message)) return 'first'
    return 'resume'
  }
  if (!task.materialChanged && task.status !== 'awaiting_login' && !r.taskSpaceId && !r.pageLabel && !r.checkpoint && !r.pageCheckpoint &&
      !r.resumeAfterLogin && !r.resumeFromPage && !r.preparedMaterials && !r.firstUploadAttempted && (r.retryDepth ?? 0) < 3) return 'retry'
  return ''
}

function restartOptions(task, id, kind = task.result.restartRequest?.check ? 'check' : task.result.restartRequest?.original ? 'resume' : restartKind(task)) {
  const account = trustedReceiptAccount(task.result, task.details)
  if (collaborationTools.includes(kind)) return {id,kind,account:'',accounts:[]}
  if (kind === 'survey') return { id, kind, account, profileId: task.result.accountBinding?.profileId,
    accounts: account ? [] : [...new Set(accountsPayload().accounts.filter(a => a.platform === task.platform).map(a => a.canonical))] }
  if (['rebuild','fresh'].includes(kind)) return { id, kind, account:task.result.survey?.binding?.account, accounts:[] }
  const accounts = account || !['first', 'check'].includes(kind) ? [] : [...new Set(accountsPayload().accounts
    .filter(item => item.platform === task.platform && !item.binding).map(item => item.canonical))]
  return { id, kind, account, accounts }
}

function proposeRestart(task, text, turn) {
  if (!restartKind(task)) return { errorStatus: 409, error: '当前无法重启，请核对任务、素材及平台状态。' }
  const value = task.result, now = messageTime()
  if (!turn) {
    value.log = [...(value.log || []).slice(-19), { at: now, status: task.status, text: `人工回复：${text}` }]
    value.toolTurns = [...(value.toolTurns || []).slice(-9), { at: now, turnId: randomUUID(), tool: 'restart' }]
  }
  value.restartRequest = { id: randomUUID(), guard: turnGuard(task), ...(task.canSurvey && { kind:'survey' }) }
  updateTaskRow.run(task.status, task.note, JSON.stringify(value), now, task.id)
  return { action: 'confirm', tool: 'restart' }
}

function confirmRestart(row, body, reply) {
  const task = hydrateTask(row), prompt = task.restartPrompt
  const conflict = { errorStatus: 409, error: '重启确认已失效，请重新核对当前任务。' }
  if (!prompt || (body.restartId !== undefined && body.restartId !== prompt.id)) return conflict
  const r = task.result
  delete r.restartRequest
  if (reply === '取消重启') {
    const at = messageTime()
    r.log = [...(r.log || []).slice(-19), { at, status: row.status, text: `人工回复：${prompt.kind === 'check' ? '取消核对' : prompt.kind === 'refresh' ? '取消更新' : ({survey:'取消核查',rebuild:'取消重建',fresh:'取消上传',quality:'取消质检',review:'取消复盘',repair:'取消修复',reviewlater:'取消复盘'})[prompt.kind] || '取消重启'}` }]
    updateTaskRow.run(row.status, row.note, JSON.stringify(r), at, row.id)
    return { action: 'cancel' }
  }
  if (Object.hasOwn(confirmations, prompt.kind)) {
    const kind = prompt.kind, at = messageTime()
    if (body.restartId !== prompt.id || reply !== confirmations[kind]) return conflict
    if (kind === 'survey') {
      const account = body.restartAccount || prompt.account
      if (!task.canSurvey || !account || (prompt.account ? account !== prompt.account : !prompt.accounts.includes(account))) return conflict
      const target = recoveryTarget(task, account, body.verifiedProfile, accountBindings)
      if (!target) return { errorStatus:409, error:'所选账号和登录环境无法核实，请重新检查。' }
      const turnId = randomUUID()
      r.toolTurns = [...(r.toolTurns || []).slice(-19), { at, turnId, tool:'survey' }]
      return { action:'chat', ...recordTaskChat(row,r,reply,true,{ tool:'survey',turnId,target,guard:turnGuard(task) }) }
    }
    let status = row.status
    if (collaborationTools.includes(kind)) {
      const result = collaboration.request(task, kind, true)
      if (result.error) return { errorStatus:409, error:result.error }
      setImmediate(pumpCollaboration)
    } else {
      const target = r.survey?.target
      const current = target && recoveryTarget(task,target.account,{id:target.profileId,name:target.profileName},accountBindings)
      if (!current || JSON.stringify(current) !== JSON.stringify(target) || body.restartAccount && body.restartAccount !== prompt.account || !target ||
          Date.now() > r.survey.expires || !stageRecovery(task,r.survey,kind,at)) return conflict
      status = 'queued'
      if (kind === 'fresh') r.firstUploadRequest = prompt.id
    }
    r.log = [...(r.log || []).slice(-19), { at,status,text:`人工回复：${reply}` }]
    updateTaskRow.run(status,row.note,JSON.stringify(r),at,row.id)
    goals.record(row.id,'confirmed',reply,at)
    return { action:status === 'queued' ? 'resume' : 'collaboration' }
  }
  if (reply !== { refresh: '确认用最新素材继续', check: '确认核对', first: '确认首次上传', resume: '确认继续原页', retry: '确认重新准备' }[prompt.kind]) return conflict
  const account = body.restartAccount || prompt.account
  if (prompt.account ? account !== prompt.account : account && !prompt.accounts.includes(account)) return conflict
  if (prompt.kind === 'check') {
    if (!account || (!r.accountBinding && bindingForAccount(task.platform, account))) return conflict
    return startConversationCheck(row, task, reply, account)
  }
  if (prompt.kind === 'first') {
    if (!account) return { errorStatus: 409, error: '请先选择本次首次上传的目标账号。' }
    if (!r.accountBinding && bindingForAccount(task.platform, account)) return conflict
    r.expectedAccount = account
    r.firstUploadRequest = prompt.id
  }
  updateTaskRow.run(row.status, row.note, JSON.stringify(r), row.updated_at, row.id)
  if (prompt.kind === 'retry') return { action: 'retry', ...retryTask(getTaskRow.get(row.id), { reply, dispatch: true }, true) }
  return { action: 'resume', ...resumeTask(row.id, { refreshMaterials: prompt.kind === 'refresh' }, reply, undefined, true) }
}

// A lookup on an interrupted editor is one shot. It must not turn a negative lookup into a permanent watch.
function startConversationCheck(row, task, reply, selectedAccount) {
  const value = task.result, now = messageTime()
  if (!task.canConversationCheck && !(task.canBackgroundCheck && !reply && value.backgroundCheck?.outcome==='published' && value.backgroundCheck.candidateId)) return { errorStatus: 409, error: '当前无法核对原任务，请核对作品、素材与账号。' }
  const account = selectedAccount || trustedReceiptAccount(value, task.details)
  if (reply) value.log = [...(value.log || []).slice(-19), { at: now, status: row.status, text: `人工回复：${reply}` }]
  if (!account) {
    value.restartRequest = { id: randomUUID(), guard: turnGuard(task), check: true }
    updateTaskRow.run(row.status, row.note, JSON.stringify(value), now, row.id)
    return { action: 'confirm' }
  }
  if (!value.accountBinding && bindingForAccount(row.platform, account)) return { errorStatus: 409, error: '原任务未固定该账号的登录环境，不能自动更换环境。' }
  delete value.restartRequest
  const message = '已安排一次只读核对，未确认发布时保留原任务。'
  const original = { status: row.status, message: value.message, expectedAccount: value.expectedAccount,
    autoStart: value.autoStart, receiptAttempts: value.receiptAttempts, receiptNextCheckAt: value.receiptNextCheckAt }
  Object.assign(value, { lookupOrigin: original, expectedAccount: account, autoStart: true, receiptImmediate: true,
    receiptNextCheckAt: Date.now(), receiptAttempts: 0, message })
  updateTaskRow.run('awaiting_user', row.note, JSON.stringify(value), now, row.id)
  return { action: 'check' }
}

function readTaskStep(task, tool, output) {
  const { details: d, result: r } = task
  if (tool === 'history') {
    const latest = r.log?.findLast(line => line.text === r.message && !line.readonly)
    const time = latest?.at ? `最近一次任务记录时间为 ${latest.at}。` : ''
    const page = validSavedPage(r) ? `保存的位置是空间 ${r.taskSpaceId}、标签 ${r.pageLabel}，不代表页面仍在。` : ''
    const next = task.canConversationCheck ? '可单独核对发布结果，这不能还原上传百分比。' : ''
    return { outcome: 'historical', detail: `${task.uploadInspectionProblem}${page}${time}本轮未访问平台。${next}` }
  }
  if (tool === 'facts') return { outcome: 'read', detail: [task.statusLabel, d?.channel?.statusLabel,
    r.interruption, r.checkpoint ? '已保存上传检查点' : validSavedPage(r) ? '已记录原页位置' : '未登记原页',
    r.receipt ? '已登记回执' : task.mission?.registration ? '另有发布登记，原任务无已核实回执' : '无已核实回执', r.receiptChecks?.at(-1)?.outcome].filter(Boolean).join(' · ') }
  if (tool === 'materials') {
    if (!d || d.materialError) return { outcome: 'unavailable', detail: '无法读取当前发布素材。' }
    const count = role => d.assets.filter(a => a.role === role && materialFingerprint(a.path)?.size > 0).length
    const state = !r.preparationKey ? '无旧指纹可比较' : task.materialChanged ? '素材已变化' : '素材指纹未变'
    if (isWritten(d.contentType)) return { outcome:'read', detail:`${state}，${d.contentType==='article'?'文章配图':'图片'} ${count('image')} 张，标题 ${d.materials.title.length} 字、正文 ${d.materials.body.length} 字。` }
    return { outcome: task.materialChanged ? 'changed' : 'read', detail: `${state}，可读取成片 ${count('video')} 个、封面 ${count('cover')} 张，标题 ${d.materials.title?.length || 0} 字、正文 ${d.materials.body?.length || 0} 字。未做解码质检。` }
  }
  if (tool === 'account') {
    const b = r.accountBinding
    if (output?.status === 'ok' && output.profileId === b.profileId && output.identity?.nativeType === b.nativeType && output.identity?.nativeId === b.nativeId)
      return { outcome: 'verified', detail: `已核实登录账号与原任务绑定的 ${b.account} 一致。` }
    return { outcome: 'unverified', detail: output?.status === 'ok' ? '登录身份与原任务不一致。' : browserSessionProblem(output) }
  }
  const valid = ['progress', 'processing', 'ready', 'empty', 'unknown', 'unavailable', 'mismatch'].includes(output?.outcome)
  const detail = valid && typeof output.detail === 'string' && output.detail.trim() ? output.detail.trim().slice(0, 360) : '未能从原页面读取上传进度。'
  return { outcome: valid ? output.outcome : 'unavailable', detail }
}

function taskPlan(task, text, steps = []) {
  // The model sees a placeholder. Only a verified YouTube URL in this exact user turn can supply an ID.
  const links = task.platform === 'youtube' && task.status === 'awaiting_user' && text.match(/https:\/\/[^\s，。！、；？]+/g)
  const videoId = links?.length === 1 && youtubeReplyId(links[0])
  const request = videoId ? text.replace(links[0], '这条视频') : text
  const plan = planTaskTurn(task, request, steps)
  // Evidence can narrow authority, never expand it. No continuation on ambiguous page or identity.
  const blocked = steps.some(s => s.tool === 'account' && s.outcome !== 'verified' || s.tool === 'inspect' && s.outcome !== 'ready')
  if (blocked) {
    plan.tools = plan.tools.filter(t => ['facts', 'materials', 'answer'].includes(t))
    plan.prompt = `本轮已受阻，只能选 ${plan.tools.join('、')}，说明原因并停止。\n` + plan.prompt
  }
  return { ...plan, request, videoId }
}

function planTurn(id, asked) {
  const row = getTaskRow.get(id)
  if (!row || !botEnabled(piBotId)) return null
  const task = hydrateTask(row), pending = task.result.chatRequested
  if (!asked.turnId || pending?.turnId !== asked.turnId || pending.tool !== asked.tool ||
      asked.at !== row.updated_at || asked.guard !== turnGuard(task)) return null
  if (asked.tool === 'survey') return task.canSurvey && pending.target && JSON.stringify(pending.target) === JSON.stringify(asked.target)
    ? { tools:['survey'], input:surveyInput(task,pending.target) } : null
  if (Date.now() - Date.parse(asked.at.replace(' ','T') + '+08:00') > 300000) return null
  const plan = taskPlan(task, asked.text, asked.steps)
  if (asked.tool !== 'planning' && !plan.tools.includes(asked.tool)) return null
  return plan
}

function commitTurn(id, asked, plan, output, usage, model) {
  return transaction(() => {
    const latest = planTurn(id, asked)
    if (!latest) return { error: '任务、页面或素材已变化，本次操作未执行。' }
    const inspecting = ['inspect', 'account', 'survey'].includes(asked.tool)
    const tool = inspecting ? asked.tool : parseTaskTool(plan, output, plan.request)
    if (!latest.tools.includes(tool)) return { error: '任务状态已变化，本次操作未执行。' }
    const row = getTaskRow.get(id), value = JSON.parse(row.result_json)
    const now = messageTime()
    delete value.chatDraft
    delete value.chatRequested
    if (tool === 'survey') {
      const task = hydrateTask(row)
      const decision = surveyDecision(task,asked.target,output,accountBindings,now)
      Object.assign(value.toolTurns.at(-1), { outcome:decision.outcome, detail:decision.detail })
      value.survey = { ...decision, target:asked.target, at:now, expires:Date.now()+300000 }
      value.log = [...(value.log || []).slice(-19),{at:now,status:row.status,text:`环境核查：${decision.detail}`}]
      if ((decision.kind === 'check' && task.canConversationCheck) || decision.kind === 'resume') {
        value.accountBinding = decision.binding
        value.accountProtocol = 1
        value.expectedAccount = decision.binding.account
        task.result = value
        value.restartRequest = {id:randomUUID(),guard:turnGuard(task),check:decision.kind === 'check', original:decision.kind === 'resume'}
      } else if (decision.kind && decision.kind !== 'check') value.restartRequest = {id:randomUUID(),guard:turnGuard(task),kind:decision.kind}
      updateTaskRow.run(row.status,row.note,JSON.stringify(value),now,id)
      goals.record(id,tool,decision.detail,now)
      return { tool }
    }
    if (!inspecting) {
      goals.record(id,'tool',tool,now)
      value.toolTurns = [...(value.toolTurns || []).slice(-19), { at: now, turnId: asked.turnId, tool, model, usage }]
      if (['answer', 'inspect', 'account'].includes(tool)) value.chatRequested = { ...asked, tool }
    }
    if (inspecting || ['facts', 'materials', 'history'].includes(tool)) {
      const steps = asked.steps || []
      if (steps.length >= 6 || steps.some(step => step.tool === tool)) return { error: '达到本轮检查上限，未执行后续操作。' }
      const observation = readTaskStep(hydrateTask(row), tool, output)
      const last = value.toolTurns.at(-1)
      if (last?.turnId !== asked.turnId || last.tool !== tool) return { error: '工具记录已变更。' }
      Object.assign(last, observation)
      goals.record(id,tool,observation.detail,now)
      if (tool === 'inspect' || tool === 'history') {
        if (['progress', 'processing', 'ready'].includes(value.uploadObservation?.outcome)) value.priorUploadEvidence = value.uploadObservation
        value.uploadObservation = { at: now, ...observation, ...(tool==='inspect' && output?.missing===true && {missing:true}) }
        value.log = [...(value.log || []).slice(-19), { at: now, status: row.status, text: `原页核对：${observation.detail}` }]
      }
      const history = [...steps, { tool, ...observation }]
      const blocked = tool === 'history' && !hydrateTask(row).canSurvey || tool === 'account' && observation.outcome !== 'verified' || tool === 'inspect' && observation.outcome !== 'ready'
      const fallback = ((tool==='inspect' && ['empty','unknown','unavailable'].includes(observation.outcome)) || tool==='history') && hydrateTask(row).canBackgroundCheck
      value.chatRequested = fallback ? {...asked,tool:'background',steps:history,checkedOriginal:true} : { ...asked, tool: blocked ? 'answer' : 'planning', steps: history }
    }
    if (tool === 'recover' || collaborationTools.includes(tool)) {
      value.restartRequest = {id:randomUUID(), guard:turnGuard(hydrateTask(row)), kind:tool === 'recover' ? 'survey' : tool}
      updateTaskRow.run(row.status,row.note,JSON.stringify(value),now,id)
      return {tool}
    }
    if (tool === 'restart') {
      const task = hydrateTask(row)
      task.result = value
      return proposeRestart(task, asked.text, asked.turnId)
    }
    if (tool === 'check') {
      if (row.status !== 'awaiting_user' && hydrateTask(row).canBackgroundCheck) {
        value.chatRequested={...asked,tool:'background'}
        updateTaskRow.run(row.status,row.note,JSON.stringify(value),row.updated_at,id)
        return {tool}
      }
      if (row.status !== 'awaiting_user') {
        const task = hydrateTask(row)
        task.result = value
        return startConversationCheck(row, task)
      }
      if (runner.checkingReceipt(id)) return { error: '当前无法再次核对这条任务。' }
      if (latest.videoId) {
        if (value.checkpoint?.videoId && value.checkpoint.videoId !== latest.videoId) return { error: '链接与原任务登记的视频 ID 不一致。' }
        value.receiptVideoId = latest.videoId
      }
      value.log = [...(value.log || []).slice(-19), { at: now, status: row.status, text: '已安排核对平台发布状态。' }]
    }
    updateTaskRow.run(row.status, row.note, JSON.stringify(value), value.chatRequested ? row.updated_at : now, id)
    if (value.chatRequested) return { tool }
    if (tool === 'check') return requestImmediateReceipt(getTaskRow.get(id))
    if (tool === 'resume' || tool === 'uploaded') return resumeTask(id, {}, asked.text, tool)
    return { error: '不支持这项操作。' }
  })
}

function validTaskSnapshot(body) {
  return ['id', 'status', 'updatedAt'].every(key => typeof body[key] === 'string' && body[key].trim()) &&
    body.id === textField(body.id, 80)
}

function replyToTask(body, prepared, models) {
  const row = getTaskRow.get(body.id)
  if (!row) return { errorStatus: 404, error: '找不到这条发布任务。' }
  if (row.status !== body.status || row.updated_at !== body.updatedAt) return { errorStatus: 409, error: '任务状态已变化，请核对最新记录后再发送。' }
  const previous = JSON.parse(row.result_json)
  const reply = body.reply.trim()
  const hasInput = Boolean(prepared.summary.attachments.length || prepared.summary.referenceWorkTitle)
  const mentions = validatedMentions(reply, body.mentions)
  if (mentions.error) return { errorStatus: 400, error: mentions.error }
  const stopped = mentions.ids.find(id => !botEnabled(id))
  if (stopped) return { errorStatus: 409, error: botStoppedMessage(stopped) }
  if (body.delegation !== undefined) {
    if (body.mode || hasInput || body.restartId !== undefined || !body.mentions || body.restartProfileId !== undefined) return {errorStatus:400,error:'委派任务不能附带只读输入或其他确认。'}
    const task = hydrateTask(row)
    if (previous.chatRequested || previous.lookupOrigin || previous.receiptImmediate || runningIds().includes(row.id) || ['queued','running'].includes(row.status)) return {errorStatus:409,error:'任务正在执行。'}
    const {tool,error} = validateDelegation(task,body,mentions.ids)
    if (error || !task.allowedCollaborations.includes(tool)) return {errorStatus:400,error:error || '当前不可委派这项操作。'}
    const at = messageTime()
    previous.log = [...(previous.log || []).slice(-19),{at,status:row.status,text:`人工回复：${reply}`,readonly:true}]
    previous.toolTurns = [...(previous.toolTurns || []).slice(-19),{at,tool,turnId:randomUUID()}]
    previous.restartRequest = {id:randomUUID(),guard:turnGuard(task),kind:tool}
    updateTaskRow.run(row.status,row.note,JSON.stringify(previous),at,row.id)
    return {action:'confirm'}
  }
  const readonly = body.mode === 'readonly' || hasInput || mentions.ids.length > 0
  if (!readonly && !body.restartId && /^(?:请|帮我)?(?:先别发了|先别发布了|别发了|先停一下|停下|暂停|停止|取消本轮)(?:当前任务|本轮|任务|发布|一下)?[。！!]*$/.test(reply)) {
    if (runner.stopTurn(row.id, reply)) return { action: 'pause' }
    return { errorStatus: 409, error: '当前没有正在执行的操作。' }
  }
  if (runner.checkingBackground?.(row.id) || previous.chatRequested || previous.lookupOrigin || row.status === 'running') return { errorStatus: 409, error: 'Bot 正在执行，可先暂停本轮。' }
  function queueAnswer(turn) {
    if (body.thinking || prepared.input.hasImages) {
      if (!models) return { needsModels: true }
      const model = previous.model ? models.models.find(m => m.provider === previous.model.provider && m.id === previous.model.id) : models.defaultModel
      if (body.thinking && !model?.reasoning) return { errorStatus: 400, error: '当前模型不支持设置思考强度。' }
      if (prepared.input.hasImages && !model?.images) return { errorStatus: 400, error: '当前模型不支持图片附件。' }
      if (body.thinking) turn.thinking = body.thinking
    }
    return { action: 'chat', ...recordTaskChat(row, previous, reply, true, turn, hasInput && prepared.summary) }
  }
  if (readonly && body.restartId !== undefined) return { errorStatus: 400, error: '只读消息不能确认重启。' }
  if (readonly) {
    if (row.status === 'running' || runner.checkingReceipt(row.id)) return { errorStatus: 409, error: '任务正在执行，请稍后再发送。' }
    return queueAnswer({ tool: 'answer', mode: 'readonly', ...(mentions.ids.length && { mentions: mentions.ids }), ...(hasInput && { inputId: randomUUID() }) })
  }
  if (body.restartId !== undefined || ((previous.restartRequest || previous.uploadObservation) && /^(?:取消重启|确认首次上传|确认继续原页|确认重新准备|确认用最新素材继续|确认核对)$/.test(reply))) {
    return confirmRestart(row, body, reply)
  }
  const intent = explicitTaskAction(reply)
  if (['failed', 'awaiting_login', 'cancelled'].includes(row.status) &&
      /^(?:请|帮我|请帮我)?(?:重新(?:进行)?发布|重启(?:发布)?(?:任务)?|重新启动(?:发布)?任务|重新准备发布|重试|重新准备|再试一次)[吧。！!]*$/.test(reply)) {
    return proposeRestart(hydrateTask(row), reply)
  }
  const paused = ['awaiting_login', 'failed'].includes(row.status)
  if (paused && ['resume','confirmed','uploaded'].includes(intent) && previous.backgroundCheck &&
      (['login','mismatch','pending','scheduled','published'].includes(previous.backgroundCheck.outcome) ||
       previous.uploadObservation?.missing && !previous.backgroundCheck.candidateId)) {
    const task=hydrateTask(row)
    if(task.canBackgroundCheck) return queueAnswer({tool:'background',guard:turnGuard(task),turnId:randomUUID()})
  }
  if (paused && ['resume','uploaded'].includes(intent) && hydrateTask(row).canSurvey && !previous.recoveryDraftOnly) return proposeRestart(hydrateTask(row), reply)
  if (paused && (intent === 'uploaded' || intent === 'resume' || intent === 'refresh' || (row.status === 'awaiting_login' && intent === 'confirmed'))) {
    return { action: 'resume', ...resumeTask(row.id, { refreshMaterials: intent === 'refresh' }, reply) }
  }
  if (paused && (intent==='check' || intent==='published' || ['进行核对','核对一下'].includes(reply))) {
    const task=hydrateTask(row)
    if (task.canBackgroundCheck && (intent!=='published' || !task.canCheckPublished)) return queueAnswer({tool:'background',guard:turnGuard(task),turnId:randomUUID()})
  }
  if (paused && (intent === 'check' || intent === 'published' && !hydrateTask(row).canCheckPublished)) {
    return startConversationCheck(row, hydrateTask(row), reply)
  }
  const linkedId = row.platform === 'youtube' && row.status === 'awaiting_user' && youtubeReplyId(reply)
  if (linkedId && runner.checkingReceipt(row.id)) return { errorStatus: 409, error: '正在核对上一条记录，请在本次核对结束后发送链接。' }
  if (linkedId && previous.checkpoint?.videoId && previous.checkpoint.videoId !== linkedId) return { errorStatus: 409, error: '链接与原任务登记的视频 ID 不一致。' }
  if (linkedId || (row.status === 'awaiting_user' && ['published', 'check', 'resume'].includes(intent)) || (paused && intent === 'published')) {
    const result = paused ? recoverInterruptedReceipt(row) : requestImmediateReceipt(row, intent === 'published')
    if (result.error) return result
    const updated = getTaskRow.get(row.id), value = JSON.parse(updated.result_json), now = messageTime()
    if (linkedId) value.receiptVideoId = linkedId
    value.userReply = reply; value.userReplyAt = now
    value.log = [...(value.log || []), { at: now, status: updated.status, text: `人工回复：${reply}` }]
    updateTaskRow.run(updated.status, updated.note, JSON.stringify(value), now, row.id)
    return { action: 'check' }
  }
  const retry = ['failed', 'cancelled'].includes(row.status) && intent === 'retry'
  if (retry && (validSavedPage(previous) || previous.checkpoint)) return { errorStatus: 409, error: '原任务保留了发布页面或上传记录，请先核对原页，避免重复上传。' }
  if (retry) return { action: 'retry', ...retryTask(row, { reply, dispatch: true }, true) }
  const task = hydrateTask(row)
  const eligible = taskPlan(task, reply).tools.length > 1 && !previous.receiptImmediate
  const turn = eligible ? { tool: 'planning', guard: turnGuard(task), turnId: randomUUID() } : { tool: 'answer' }
  return queueAnswer(turn)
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
    if (immediate && existing.status === 'awaiting_user') return requestImmediateReceipt(existing, manualPublished && !JSON.parse(existing.result_json).schedule)
    if (immediate && existing.status === 'awaiting_login') {
      const task = hydrateTask(existing, snap)
      if (task.canCheckPublished && manualPublished) return recoverInterruptedReceipt(existing)
      if (task.canBackgroundCheck && !task.result.chatRequested && !task.result.restartRequest && !runningIds().includes(existing.id)) {
        const at = messageTime()
        updateTaskRow.run(existing.status, existing.note, JSON.stringify({ ...JSON.parse(existing.result_json),
          chatRequested: { tool: 'background', turnId: randomUUID(), at, guard: turnGuard(task), source: 'detail' }
        }), at, existing.id)
        return { taskId: existing.id, watching: true }
      }
      const reason = task.result.waitReason === 'upload' ? '原任务待确认上传' : '原任务已暂停'
      return { errorStatus: 409, error: `${reason}，${!task.result.accountBinding ? '未固定发布账号和登录环境' : '当前无法启动只读核对'}，请在发布 Bot 查看原任务。` }
    }
    const watching = existing.status === 'awaiting_user' && JSON.parse(existing.result_json).autoStart === true
    return { taskId: existing.id, status: existing.status, watching,
      message: watching ? '已在自动核对发布回执。' : `已有活动任务（${agentTaskStates[existing.status]}），尚未启动自动核对。` }
  }

  const details = publishDetails(workId, platform, snap)
  if (!details || isWritten(details.contentType)) return { errorStatus:409, error:'请在对应类型的原任务中核对，不得按视频新建图文核对任务。' }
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
  if (status === 'done') delete result.lookupOrigin
  const note = typeof body.note === 'string' ? textField(body.note, 500) : row.note
  updateTaskRow.run(status, note, JSON.stringify(result), now, row.id)
}

function handoffMinute(task) {
  const { handedOffAt, log, lookupOrigin } = JSON.parse(task.result_json)
  if (lookupOrigin) return task.created_at.slice(0, 16).replace(' ', 'T')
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

function lookupStillMatches(saved,row,draft) {
  const b=saved.accountBinding, current=b && accountBindings.get(b.id)
  return current && current.revision===b.revision && current.profileId===b.profileId && current.nativeId===b.nativeId &&
    latestTaskForChannel.get(row.work_id,row.platform)?.id===row.id && draft.materialKey===saved.preparationKey && !draft.blocked
}

function recordReceipt(workId, platformId, receiptBody, task, update = {}, verified = false) {
  const saved = task && JSON.parse(task.result_json)
  const draft = publishDetails(workId, platformId, undefined, saved)
  if (!draft) return { errorStatus: 404, error: '找不到该作品或发布平台。' }
  const { channel, platform } = draft
  if (!task && channel.status === 'booked') return { errorStatus:409, error:blockedPublish.booked }
  const isImage = isWritten(saved?.contentType)
  const nativeWorkId = receiptBody?.platformWorkId || receiptBody?.videoId || receiptBody?.nativeId
  if (verified && draft.requiresVideoProof && !(platformId==='youtube' && receiptBody?.videoId && receiptBody?.channelId) && (receiptBody?.contentType !== 'video' || !nativeWorkId)) {
    return {errorStatus:409,error:'该平台有多种内容，请核实原生视频类型和作品 ID。'}
  }
  if (verified && nativeWorkId) {
    if (typeof nativeWorkId !== 'string' || !/^[\w:-]{1,128}$/.test(nativeWorkId)) return {errorStatus:409,error:'平台作品 ID 无效。'}
    const collision = listPlans.all().map(row=>JSON.parse(row.payload)).some(p=>p.workId===workId && p.platform!==platformId &&
      basePlatform(p.platform)===basePlatform(platformId) && p.platformWorkId===nativeWorkId)
    if (collision) return {errorStatus:409,error:'该作品 ID 已用于同平台的其他内容类型。'}
  }
  if (isImage) {
    if (!verified || !saved.accountBinding || !saved.imageReadback || contentKind(platformId) !== saved.contentType) return { errorStatus:409, error:'图文回执须由已核对素材的原账号任务验证。' }
    const problem = platformId === 'wechat__image_set' ? imageReceiptProblem(saved, receiptBody) : contentReceiptProblem(saved, receiptBody, platformId)
    if (problem) return { errorStatus:409, error:problem }
    if (channel.platformWorkId && String(channel.platformWorkId) !== receiptBody.platformWorkId) return {errorStatus:409,error:'该类型已有不同作品的回执。'}
  } else if (isWritten(receiptBody?.contentType) || receiptBody?.imageProof || isWritten(draft.contentType) ||
      (!task && platformId === 'wechat' && activeTasksForChannel.all(workId, platformId).some(item => JSON.parse(item.result_json).imageSet))) {
    return { errorStatus:409, error:'不同内容类型的回执不能混用，请在原任务中核对。' }
  }
  const scheduled = (task ? [task] : activeTasksForChannel.all(workId, platformId)).map(row => JSON.parse(row.result_json).schedule).find(Boolean)
  if (scheduled && (!verified || receiptBody?.status !== 'published' || !(scheduleTime(scheduled.at) <= Date.now()) ||
      !(scheduleTime(receiptBody.submittedAt) >= scheduleTime(scheduled.at)))) {
    return { errorStatus: 409, error: '定时记录不能作为发布回执，请到点后核对实际公开状态和平台发布时间。' }
  }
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
  const account = textField(receiptBody.account, 128)
  if (!verified && account && ![channel.account, channel.configuredAccount].includes(account) &&
      !accountsPayload().accounts.some(row => row.platform === basePlatform(platformId) && (row.account === account || row.canonical === account))) {
    return { errorStatus: 400, error: '请选择该平台已有的账号。' }
  }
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
      const problem = receiptIdentityProblem(accountBinding, basePlatform(platformId), receiptBody.accountIdentity)
      if (problem) return { errorStatus: 409, error: problem }
    }
    if (saved.schedule?.source==='platform_management' && saved.schedule.platformWorkId!==(receiptBody.nativeId || receiptBody.videoId || receiptBody.platformWorkId)) return {errorStatus:409,error:'平台作品编号与已核实的预约记录不一致。'}
    if (saved.lookupOrigin && saved.backgroundCheck?.outcome==='published' && saved.backgroundCheck.candidateId &&
        (status!=='published' || (receiptBody.nativeId || receiptBody.videoId || receiptBody.platformWorkId)!==saved.backgroundCheck.candidateId ||
        !lookupStillMatches(saved,task,draft))) return {errorStatus:409,error:'作品编号、素材或账号与后台核对记录不符。'}
    const candidate = platformId === 'youtube' && youtubeCandidate(JSON.parse(task.result_json))
    if (candidate && (candidate !== receiptBody.videoId || candidate === 'conflict')) {
      return { errorStatus: 409, error: '核对结果与用户提供的 YouTube 视频 ID 不一致。' }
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
  if (((verified || sameStatus) && !boundReceipt && account && channel.account &&
      (verified ? account !== channel.account : resolveAccountAlias(platformId, account) !== resolveAccountAlias(platformId, channel.account))) ||
      (!sameStatus && (liveStates.includes(channel.status) || (verified && Object.hasOwn(blockedPublish, channel.status)))) ||
      (sameStatus && ((savedTime && submittedAt && savedTime !== submittedAt) || (url && channel.url && url !== channel.url)))) {
    return { errorStatus: 409, error: '该作品已有不同的发布记录。请到作品档案核对现有记录。' }
  }
  const receipt = {
    ...(verified && !isImage && nativeWorkId && {platformWorkId:nativeWorkId}),
    ...(isImage && { contentType:saved.contentType, platformWorkId:receiptBody.platformWorkId, imageProof:receiptBody.imageProof, materialKey:saved.imageSet.materialKey }),
    status, submittedAt: submittedAt || savedTime, account: account || channel.account || '',
    ...(verified && receiptBody.accountIdentity && { accountIdentity: receiptBody.accountIdentity }),
    url: url || ((!verified || sameStatus) && channel.url) || '', evidence: evidence || (sameStatus && channel.receiptEvidence) || '',
    ...(verified && /^UC[\w-]{22}$/.test(receiptBody.channelId || '') && /^[\w-]{11}$/.test(receiptBody.videoId || '') &&
      { channelId: receiptBody.channelId, videoId: receiptBody.videoId }),
  }
  if (verified && receipt.url && !validReceiptUrl(receipt.url, platform.id)) {
    return { errorStatus: 409, error: '已登记的链接与该平台不符，请先核对作品档案。' }
  }
  const platformTitle = !task && receiptBody.platformTitle?.trim()
  if (repeat && platformTitle && channel.platformTitle && platformTitle !== channel.platformTitle) {
    return { errorStatus:409, error:'实际标题与已登记回执不一致。' }
  }
  const needsPlan = !repeat || (!savedTime && submittedAt) || (!channel.url && url) || (!channel.account && account) ||
    (evidence && evidence !== channel.receiptEvidence && (verified || !channel.receiptEvidence))
  if (!task && repeat && (channel.verified || channel.platformWorkId || channel.accountIdentity || channel.publicationSync)) {
    if (needsPlan || (platformTitle && !channel.platformTitle)) {
      return { errorStatus:409, error:'已有平台核对记录，不能通过重复登记修改。' }
    }
    return { draft }
  }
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
      scheduledAt: scheduled?.at || channel.scheduledAt, note: channel.note, submittedAt: receipt.submittedAt.replace('T', ' '),
    }
    if (!verified && !task) {
      plan.source = 'manual'
      plan.verified = false
      Object.assign(plan, reportedPhases(receiptBody))
      if (receiptBody.reportedWorkId) plan.reportedWorkId = receiptBody.reportedWorkId
    }
    if (platformTitle || channel.platformTitle) plan.platformTitle = platformTitle || channel.platformTitle
    if (draft.reusedFrom || channel.reusedFrom) plan.reusedFrom = draft.reusedFrom || channel.reusedFrom
    if (receipt.platformWorkId) plan.platformWorkId = receipt.platformWorkId
    if (isImage) Object.assign(plan, { contentType:saved.contentType, platformWorkId:receipt.platformWorkId, materialKey:saved.imageSet.materialKey, imageTaskId:task.id })
    if (liveStates.includes(status)) plan.publishedAt = plan.submittedAt
    if (receipt.evidence) plan.receiptEvidence = receipt.evidence
    if (receipt.accountIdentity) plan.accountIdentity = receipt.accountIdentity
    if (platformId === 'stickers') plan.stickerRevision = randomUUID()
    savePlan.run(workId, platformId, JSON.stringify(plan))
  } else if (platformTitle && !channel.platformTitle) {
    db.prepare("UPDATE plans SET payload=json_set(payload,'$.platformTitle',?) WHERE work_id=? AND platform=?").run(platformTitle, workId, platformId)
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
  updateTaskRow.run(row.status, row.note, JSON.stringify({ ...result, checkpoint, taskSpaceId, pageLabel, message }), messageTime(), row.id)
  return {}
}

async function taskSessionUpdateProblem(row, body, token) {
  if (!row) return ''
  const result = JSON.parse(row.result_json)
  if (!result.accountBinding && result.accountProtocol == null) return ''
  if ((result.accountProtocol != null && result.accountProtocol !== 1) || !validAccountBinding(result.accountBinding, basePlatform(row.platform))) return '任务的账号环境记录不完整，不能继续。'
  const proof = body.receipt || body.scheduleConfirmation
  if (!proof && !body.checkpoint && !body.pageCheckpoint && !['awaiting_user', 'awaiting_login'].includes(body.status)) return ''
  if (!(proof ? runner.ownsReceipt(row.id, token) : runner.owns(row.id, token))) return '本次任务已经结束或执行凭证已失效。'
  const spaceId = body.pageCheckpoint?.taskSpaceId ?? body.checkpoint?.taskSpaceId ?? body.taskSpaceId ?? result.taskSpaceId
  const pageLabel = body.pageCheckpoint?.pageLabel ?? body.checkpoint?.pageLabel ?? body.pageLabel ?? result.pageLabel
  if (!proof && (!validSavedPage(result) || spaceId !== result.taskSpaceId)) return '请使用本任务已登记的账号环境和原页面。'
  if (proof) {
    const problem = receiptIdentityProblem(result.accountBinding, basePlatform(row.platform), proof.accountIdentity)
    if (problem) return problem
  }
  const spaceOnly = body.status === 'awaiting_login'
  const info = await readBrowserSession({ action: spaceOnly ? 'space' : 'inspect', platform: basePlatform(row.platform),
    profileId: result.accountBinding.profileId, expected: result.accountBinding,
    ...(!proof && spaceId && { taskSpaceId: spaceId, pageLabel }),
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
  updateTaskRow.run(row.status, row.note, JSON.stringify({ ...result, ...pageCheckpoint, pageCheckpoint, message }), messageTime(), row.id)
  return {}
}

// A scheduled entry is evidence of acceptance only. Never close the original task or
// produce a publication receipt until the public work and actual release time are verified.
function confirmPlatformSchedule(row, body, result, verified) {
  const proof = body.scheduleConfirmation
  const { schedule, accountBinding, expectedAccount, botBinding, checkpoint } = result
  const reject = error => ({ errorStatus: 409, error })
  if (!verified || row.status !== 'awaiting_user' || body.status !== row.status || schedule?.state !== 'filled' ||
      result.lookupOrigin || !proof || typeof proof !== 'object' || Array.isArray(proof) ||
      Object.keys(body).some(k => !['id','status','scheduleConfirmation'].includes(k)) ||
      Object.keys(proof).some(k => !['at','account','accountIdentity','evidence','videoId','channelId'].includes(k))) {
    return reject('仅允许原定时任务的只读核对进程登记平台定时。')
  }
  const due = scheduleTime(schedule.at)
  if (proof.at !== schedule.at || schedule.readback !== proof.at || !(due > Date.now())) return reject('平台定时时间与任务不符或已到期，请核对实际发布状态。')
  const account = textField(proof.account, 128), evidence = textField(proof.evidence, 600)
  if (!account || !evidence || account !== proof.account || evidence !== proof.evidence) return reject('请提供实际平台账号和定时记录证据。')
  if (accountBinding) {
    const problem = receiptIdentityProblem(accountBinding, basePlatform(row.platform), proof.accountIdentity)
    if (problem) return reject(problem)
  } else if (!expectedAccount || resolveAccountAlias(row.platform, account) !== resolveAccountAlias(row.platform, expectedAccount)) {
    return reject('定时记录与任务的目标账号不一致。')
  }
  if (botBinding && (proof.channelId !== botBinding.channelId || !checkpoint?.videoId || proof.videoId !== checkpoint.videoId)) return reject('定时记录与本次频道或作品 ID 不一致。')
  const now = messageTime()
  result.schedule = { ...schedule, state: 'confirmed', account, evidence, confirmedAt: now,
    ...(accountBinding && { accountIdentity: proof.accountIdentity }) }
  result.receiptNextCheckAt = due
  result.receiptAttempts = 0
  delete result.receiptImmediate
  result.message = `平台已确认定时发布 · ${schedule.at.replace('T', ' ')}（北京时间）`
  result.log = [...(result.log || []).slice(-19), { at: now, status: row.status, text: result.message }]
  updateTaskRow.run(row.status, row.note, JSON.stringify(result), now, row.id)
  return {}
}

function updateAgentTask(id, body, token) {
  const row = getTaskRow.get(id)
  if (!row) return { errorStatus: token == null ? 404 : 409, error: '找不到这个 Agent 任务。' }
  const result = JSON.parse(row.result_json)
  // A preparation worker can report progress only. This never accepts a booking or a receipt.
  if (Object.hasOwn(body, 'schedulePhase')) {
    const phase = body.schedulePhase
    if (!token || !runner.owns(id, token) || row.status !== 'running' || row.mode !== 'prepare' ||
        result.schedule?.state !== 'requested' || !['uploading', 'setting'].includes(phase) ||
        Object.keys(body).some(key => !['id','schedulePhase'].includes(key)) ||
        (result.schedulePhase === 'setting' && phase === 'uploading')) {
      return { errorStatus:409, error:'当前任务不能登记此定时准备进度。' }
    }
    if (phase !== result.schedulePhase) saveTaskUpdate(row, row.status, { message:scheduleLabels[phase] }, null, false, { schedulePhase:phase })
    return {}
  }
  if (Object.hasOwn(body, 'pageCheckpoint')) return saveAccountPageCheckpoint(row, body, token, result)
  if (Object.hasOwn(body, 'checkpoint')) return saveUploadCheckpoint(row, body, token, result)
  let nextStatus = textField(body.status, 30) || row.status
  const automatic = result.autoStart === true
  if (nextStatus === 'running' && row.status === 'queued' && !automatic && runner.conflictsWithWorker?.(row)) {
    return { errorStatus:409, error:'账号或页面正在由其他任务使用。' }
  }
  if (body.taskSpaceId && runner.spaceTaken?.(id, body.taskSpaceId)) {
    return { errorStatus:409, error:'浏览器空间正在由其他任务使用。' }
  }
  if ((result.accountProtocol != null || result.accountBinding) && ((result.accountProtocol != null && result.accountProtocol !== 1) || !validAccountBinding(result.accountBinding, basePlatform(row.platform)))) return { errorStatus: 409, error: '任务的账号环境记录不完整，不能继续。' }
  const verified = token != null && runner.ownsReceipt(id, token)
  if (Object.hasOwn(body, 'scheduleConfirmation')) return confirmPlatformSchedule(row, body, result, verified)
  if (isWritten(result.contentType) && nextStatus === 'done' && (!verified || !body.receipt)) return {errorStatus:409,error:'请先核对原任务的图文发布回执。'}
  if (!isWritten(result.contentType) && body.imageReadback) return {errorStatus:409,error:'视频任务不可登记图片组。'}
  if (result.schedule && nextStatus === 'done' && !body.receipt) return { errorStatus: 409, error: '定时任务必须核实实际发布回执后才能完成。' }
  if (result.schedule?.state === 'confirmed' && row.status === 'awaiting_user' && nextStatus === 'cancelled') {
    return { errorStatus: 409, error: '平台已接受定时，请先在平台处理定时记录。停止本地核对不会取消平台发布。' }
  }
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
  if (isWritten(result.contentType) && nextStatus === 'awaiting_user') {
    if (row.status !== 'running' || !result.accountBinding || !result.pageCheckpoint ||
        result.pageCheckpoint.pageLabel !== (body.pageLabel ?? result.pageLabel) || result.pageCheckpoint.taskSpaceId !== result.taskSpaceId) {
      return {errorStatus:409,error:'请先核对原生图片编辑页和账号，登记原页后再交还。'}
    }
    const issue = row.platform === 'wechat__image_set' ? imageReadbackProblem(result, body.imageReadback) : contentReadbackProblem(result,body.imageReadback,row.platform)
    if (issue) return {errorStatus:409,error:issue}
    preparation.imageReadback = body.imageReadback
    body = { ...body, message:`已回读${result.contentType === 'article' ? '文章' : `图片组 ${result.imageSet.images.length} 张`}、标题、正文和声明，等待你在平台提交。` }
  }
  if (nextStatus === 'awaiting_login' && body.waitReason === 'images') {
    if (!isWritten(result.contentType) || !validSavedPage(body)) return {errorStatus:409,error:'图片核对必须保留原任务页面。'}
    preparation.waitReason = 'images'
  }
  if (result.schedule && nextStatus === 'awaiting_user' && row.status !== nextStatus) {
    if (row.status !== 'running' || body.scheduleReadback !== result.schedule.at || !(scheduleTime(result.schedule.at) > Date.now())) {
      return { errorStatus: 409, error: '请核对平台定时设置，回读的北京时间须与任务一致且尚未到期。' }
    }
    const observed = textField(body.scheduleAccount, 128)
    const expected = result.accountBinding?.account || result.expectedAccount || result.botBinding?.account
    if (!expected && !observed) return { errorStatus: 409, error: '请回读并记录当前平台账号后再交还定时页面。' }
    if (!result.accountBinding && expected && observed && resolveAccountAlias(row.platform, expected) !== resolveAccountAlias(row.platform, observed)) {
      return { errorStatus: 409, error: '定时页面账号与任务指定的账号不一致。' }
    }
    preparation.expectedAccount = expected || observed
    preparation.autoStart = true
    preparation.schedule = { ...result.schedule, readback: body.scheduleReadback, state: 'filled' }
    body = { ...body, message: `已核对平台时间 ${body.scheduleReadback.replace('T', ' ')}（北京时间），等待你在平台提交定时。` }
  }
  if (nextStatus === 'awaiting_login' && body.waitReason === 'schedule') {
    if (!result.schedule || result.schedule.state !== 'requested' || !validSavedPage(body)) {
      return { errorStatus: 409, error: '请保留当前定时任务的原发布页面。' }
    }
    preparation.waitReason = 'schedule'
  }
  if (nextStatus === 'awaiting_login' && body.waitReason === 'upload') {
    if (!result.resumeAfterLogin || result.checkpoint || !validSavedPage(result) ||
        body.taskSpaceId !== result.taskSpaceId || body.pageLabel !== result.pageLabel) {
      return { errorStatus: 409, error: '等待上传确认必须保留原任务的上传页。' }
    }
    preparation.waitReason = 'upload'
  }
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
    const details = publishDetails(row.work_id, row.platform, undefined, result)
    // The plan may have changed since preflight or while the browser session was verified.
    if (!details || details.blocked || details.materialError) {
      return { errorStatus: 409, error: details?.blocked || details?.materialError || '找不到该作品或平台。' }
    }
    if (isWritten(result.contentType)) {
      const issue = imageFilesProblem(details)
      if (issue || result.imageSet?.materialKey !== details.materialKey) return {errorStatus:409,error:issue || changedImages}
    }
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
const queueVersion = () => `${bootId}-${changes.get().n}-${botRuntimes?.revision() ?? 0}`
const chatUpdates = new EventEmitter().setMaxListeners(0)
const runtimeStreams = new Set()
const runningIds = () => runner.activeTaskIds?.() ?? [runner.activeTaskId()].filter(Boolean)
// Only the latest, unchanged task with its original verified binding may open a survey space.
function backgroundPlan(snapshot) {
  const row=getTaskRow.get(snapshot.id)
  if (!row || row.result_json!==snapshot.result_json || !botEnabled(piBotId) || !['failed','awaiting_login'].includes(row.status)) return null
  const task=hydrateTask(row), r=task.result, request=r.chatRequested
  if (!task.canBackgroundCheck || r.restartRequest || (request && (request.tool!=='background' || request.mode==='readonly' ||
      request.inputId || request.mentions?.length || request.guard!==turnGuard(task) || request.at!==row.updated_at))) return null
  return surveyJob(task,accountBindings.get(r.accountBinding.id))
}
function completeBackground(snapshot,input,output) {
  if (!input) return false
  return transaction(()=>{
    const fresh=backgroundPlan(snapshot)
    if (!fresh || JSON.stringify(fresh)!==JSON.stringify(input)) return false
    const row=getTaskRow.get(snapshot.id), r=JSON.parse(row.result_json), now=messageTime(), asked=r.chatRequested
    const original=output?.original
    if(original) {
      if(['ready','progress','processing'].includes(r.uploadObservation?.outcome)) r.priorUploadEvidence=r.uploadObservation
      r.uploadObservation={at:now,...readTaskStep(hydrateTask(row),'inspect',original),...(original.missing===true && {missing:true})}
    }
    let result=summarizeSurvey(input,output,r.backgroundCheck,now,Date.now())
    if(['ready','progress','processing','mismatch'].includes(original?.outcome)) {
      const retry=['progress','processing'].includes(original.outcome)
      result={at:now,outcome:original.outcome,detail:r.uploadObservation.detail,coverage:{},nextAt:retry?Date.now()+90000:0}
    }
    const changed=r.backgroundCheck?.outcome!==result.outcome || r.backgroundCheck?.detail!==result.detail ||
      JSON.stringify(r.backgroundCheck?.coverage)!==JSON.stringify(result.coverage)
    r.backgroundCheck=result
    delete r.backgroundStopped
    delete r.chatRequested
    if(changed || asked) {
      goals.record(row.id,'background',result.detail,now)
      r.backgroundHistory=[...(r.backgroundHistory||[]).slice(-19),result]
    }
    if (r.schedule?.state==='requested' && verifiedBooking(input,output,result,Date.now()) &&
        (!r.botBinding || r.checkpoint?.videoId===result.candidateId)) {
      const {nativeType,nativeId,profileId}=r.accountBinding
      r.schedule={...r.schedule,state:'confirmed',account:input.account,confirmedAt:now,source:'platform_management',
        platformWorkId:result.candidateId,accountIdentity:{nativeType,nativeId,profileId},
        evidence:`平台管理页已预约，作品 ${result.candidateId} 的账号、标题、正文和定时目标一致。`}
      r.receiptNextCheckAt=scheduleTime(input.at)
      r.receiptAttempts=0
      r.preparedMaterials=hydrateTask(row).details.materials
      delete r.waitReason
      delete r.backgroundCheck
      r.message=`平台已确认定时发布 · ${input.at.replace('T',' ')}（北京时间）`
      r.log=[...(r.log||[]).slice(-19),{at:now,status:'awaiting_user',text:r.message}]
      updateTaskRow.run('awaiting_user',row.note,JSON.stringify(r),now,row.id)
      return true
    }
    // Only the existing receipt worker can verify publication and write a receipt.
    if(result.outcome==='published' && result.candidateId && (!r.schedule || scheduleTime(r.schedule.at)<=Date.now()) &&
        (!r.checkpoint?.videoId || result.candidateId===r.checkpoint.videoId)) {
      const task=hydrateTask(row)
      task.result=r
      const lookup=startConversationCheck(row,task)
      if(lookup.action==='check') return true
    }
    if(asked && asked.source !== 'detail') {
      const step={tool:'background',outcome:result.outcome,detail:result.detail}
      r.toolTurns=[...(r.toolTurns||[]).slice(-19),{...step,at:now,turnId:asked.turnId}]
      r.chatRequested={...asked,tool:'answer',steps:[...(asked.steps||[]),step]}
    }
    updateTaskRow.run(row.status,row.note,JSON.stringify(r),changed||asked?now:row.updated_at,row.id)
    return true
  })
}
const runner = createAgentRunner({
  background: {plan:backgroundPlan,complete:completeBackground},
  concurrency: publishLimit.get().concurrency,
  planTurn, commitTurn, mentionEnabled: botEnabled,
  mentionContext: (mentionId, workId) => mentionContext(mentionId, workId),
  onChatChange: id => chatUpdates.emit(id),
  db, workspace, now: nowBeijing, messageTime, publishDetails, address: () => `http://${host}:${server.address().port}`,
  commitReceipt(id, token, receipt) {
    const result = transaction(() => updateAgentTask(id, { id, status: 'done', receipt }, token))
    for (const item of result.closedSpaces ?? []) cleanupTaskSpaces({ spaceId: item.spaceId })
    return result.error
  },
})
const workReviews = createWorkReviews({ db, workspace, catalog: catalogPayload, ownershipEvidence: rawCommentSnapshots })
function botWorkerCount(id) {
  if (id === 'pi-local') return runningIds().length + (runner.stoppingCount?.() || 0)
  if (id === 'local-quality') return qualityRuns.size
  if (id === 'local-repair') return repairRuns.size
  if (id === 'local-review') return workReviews.active()
  return 0
}
function runtimeSnapshot(id) {
  const runtime = botRuntimes?.get(id)
  return runtime && { ...runtime, runtimeEpoch: bootId, runtimeRevision: botRuntimes.revision(), enabled: botEnabled(id), workerActiveCount: botWorkerCount(id) }
}
function conversationLink(value, platform) {
  if (!isWebLink(value)) return undefined
  const url = new URL(value)
  if (url.username || url.password) return undefined
  const video = url.searchParams.get('v')
  url.search = ''; url.hash = ''
  if (platform === 'youtube' && url.pathname === '/watch') {
    if (!/^[\w-]{11}$/.test(video || '')) return undefined
    url.searchParams.set('v', video)
  }
  return url.href
}
// Only the selected work can supply role facts. Never import another Bot's private transcript.
function mentionContext(mentionId, workId) {
  if (!workId || !catalog().data.works.some(work => work.id === workId)) return { work: null }
  const context = botConversationContext(mentionId, { workId })
  if (context.tasks) context.tasks = context.tasks.slice(0, 5).map(task => ({ platform: task.platform, status: task.status,
    updatedAt: task.updatedAt, summary: task.report?.summary, review: task.review?.decision,
    receipt: task.receipt && { status: task.receipt.status, submittedAt: task.receipt.submittedAt }, latestCheck: task.latestCheck?.outcome }))
  // Retain valid structured evidence when a large review exceeds the context budget.
  if (Buffer.byteLength(JSON.stringify(context)) > 64000) return { work: context.work, coverage: '本作品数据过多，未提供明细，不得推测。' }
  return context
}
function botConversationContext(id, { workId, reviewSeries, handoffId, mentionId } = {}) {
  if (mentionId) {
    if (!botEnabled(mentionId)) throw Object.assign(new Error(botStoppedMessage(mentionId)), { status: 409 })
    const context = mentionContext(mentionId, workId)
    if (handoffId) {
      const source = botConversationContext(id, { workId, handoffId })
      const { platform, status, report, review } = source.tasks[0]
      context.currentTask = { platform, status, summary: report?.summary, review: review?.decision, publication: source.publication }
    }
    return context
  }
  const snap = catalogPayload()
  const work = workId ? snap.works.find(item => item.id === workId) : null
  if (workId && !work) { const error = new Error('找不到这件作品。'); error.status = 404; throw error }
  const context = { work: work ? { id: work.id, title: work.title, series: work.series } : null }
  if (handoffId) {
    const task = handoffs.get(handoffId)
    if (!task || task.botId !== id || task.workId !== workId) throw Object.assign(new Error('交接任务已变更。'), { status: 409 })
    const { platform, status, report, result, review, updatedAt } = task
    context.tasks = [{ id: handoffId, workId, platform, status, report, result, review, updatedAt }]
    const channel = platform && work.channels?.[platform]
    context.publication = channel ? { platform, status: channel.status, publishedAt: channel.publishedAt,
      url: conversationLink(channel.url, platform) } : null
    return context
  }
  if (id === 'pi-local') context.tasks = listTaskRows.all().filter(row => !workId || row.work_id === workId).slice(0, 20).map(row => {
    const result = JSON.parse(row.result_json)
    return { id: row.id, workId: row.work_id, platform: row.platform, status: row.status, updatedAt: row.updated_at,
      message: result.message, receipt: result.receipt, latestCheck: result.receiptChecks?.at(-1) }
  })
  else if (id === 'local-quality' || id === 'local-repair') context.tasks = handoffs.listAll()
    .filter(task => task.botId === id && (!workId || task.workId === workId)).slice(0, 20)
    .map(task => ({ id: task.id, workId: task.workId, platform: task.platform, status: task.status, report: task.report, result: task.result, review: task.review }))
  else if (id === 'local-review' && reviewSeries) context.data = seriesChatData(snap, reviewSeries)
  else if (id === 'local-review' && workId) {
    context.data = reviewChatData(db, snap, workId, rawCommentSnapshots())
    context.reports = workReviews.list(workId).body.reviews.slice(0, 2).map(task => ({ id: task.id, status: task.status, report: task.report, createdAt: task.createdAt }))
    while (context.reports.length && Buffer.byteLength(JSON.stringify(context)) > 124000) context.reports.pop()
  }
  return context
}
botRuntimes = createBotRuntimes({ db, workspace, directory: join(dirname(database), 'bot-runtime'), contextFor: botConversationContext })
function abandonToolTurns(detail) {
  for (const row of db.prepare(`SELECT id, result_json FROM agent_tasks WHERE json_extract(result_json, '$.chatRequested.tool') IN ('planning', 'inspect', 'account', 'survey', 'background') OR json_type(result_json, '$.chatRequested.mentions') = 'array'`).all()) {
    const value = JSON.parse(row.result_json)
    delete value.chatRequested
    delete value.chatDraft
    value.chatErrors = [...(value.chatErrors || []).slice(-5), { at: messageTime(), reason: 'cancelled', detail }]
    db.prepare('UPDATE agent_tasks SET result_json = ? WHERE id = ? AND result_json = ?').run(JSON.stringify(value), row.id, row.result_json)
    chatUpdates.emit(row.id)
  }
}

async function stopBot(id) {
  writeBotControl.run(0, id)
  runner.stopMentions(id)
  const stoppingMentions = botRuntimes.stopMentions(id)
  if (id === 'pi-local') { runner.pause(); abandonToolTurns('发布 Bot 已停止，未继续执行本次请求。') }
  else if (id === 'local-review') workReviews.cancelAll('用户停止复盘 Bot，本次复盘已取消。')
  else {
    const cancelled = handoffs.cancelLocal(id, '用户停止 Bot，本次执行已取消。')
    const runs = id === 'local-quality' ? qualityRuns : repairRuns
    for (const taskId of cancelled) runs.get(taskId)?.abort()
  }
  await Promise.all([stoppingMentions, botRuntimes.stop(id)])
  return runtimeSnapshot(id)
}
const startedAt = new Date().toISOString()
const controlToken = randomUUID()
let controlId
const executingTasks = db.prepare(`SELECT COUNT(*) AS count FROM agent_tasks WHERE status = 'running'
  OR (? = 1 AND ((status = 'queued' AND json_extract(result_json, '$.autoStart') = 1) OR json_type(result_json, '$.chatRequested') = 'object')) OR id IN (SELECT value FROM json_each(?))`)
const activeTasks = () => Number(workMonitor.active()) + Number(publicationSync.active()) + Number(storage.active()) + executingTasks.get(Number(botEnabled('pi-local')), JSON.stringify(runningIds())).count + Number(stickerSync.active()) + Number(trafficSync.active()) + Number(workComments.active()) + workReviews.active() + qualityRuns.size + repairRuns.size + bindingReads.size + botRuntimes.active() + (runner.stoppingCount?.() || 0)
let controlFile
let stopping = false
const qualityRuns = new Map()
const repairRuns = new Map()
// Only current work belongs in the navigation count. Do not expose commands, leases or messages.
const runningRecords = db.prepare(`SELECT id, 'handoff' AS phase FROM bot_handoffs
  WHERE status='running' AND lease_until > ? AND bot_id NOT IN ('local-quality','local-repair')
  UNION ALL SELECT id, 'preparation' FROM agent_tasks WHERE status='running' AND json_extract(result_json,'$.autoStart') IS NOT 1`)
function runningSessions() {
  const sessions = new Map(runningRecords.all(Date.now()).map(row=>[row.id,row.phase]))
  for (const id of workReviews.runningSessions()) sessions.set(id, 'review')
  for (const [id, controller] of qualityRuns) if (!controller.signal.aborted) sessions.set(id, 'quality')
  for (const [id, controller] of repairRuns) if (!controller.signal.aborted) sessions.set(id, 'repair')
  for (const [id,phase] of runner.runningSessions?.() ?? []) sessions.set(id,phase)
  for (const id of botRuntimes?.runningSessions?.() ?? []) sessions.set(id,'chat')
  return Object.fromEntries(sessions)
}
const reviewSessions = db.prepare('SELECT id,work_id AS workId,status,created_at AS createdAt,updated_at AS updatedAt FROM work_reviews ORDER BY rowid DESC')
const sessionThreads=db.prepare("SELECT 'thread:'||bot_id||':'||id AS id,updatedAt,'done' AS status FROM bot_runtime_threads")
function sessionInventory(publish,snap=catalog()) {
  if (!publish) {
    publish=listTaskRows.all().map(row=>hydrateTask(row,snap))
  }
  const running=runningSessions()
  const works=new Map(snap.data.works.map(w=>[w.id,w]))
  const tasks=publish.map(task=>task.status==='failed' && (works.get(task.workId)?.channels[task.platform]?.status==='published' || sessionHistory.resolution(task.id,task.updatedAt))
    ? {...task,superseded:true} : task)
  return [['publish',tasks],['review',reviewSessions.all()],['handoff',handoffs.listAll()],['thread',sessionThreads.all()]]
    .flatMap(([kind,items])=>items.map(task=>({kind,task:{...task,busy:!!running[task.id] || task.busy}})))
}
const sessionHistory=createSessionHistory(db,(kind,id)=>sessionInventory().find(row=>row.kind===kind && row.task.id===id)?.task,sessionInventory)
const collaboration = createCollaboration({ db, handoffs, workReviews, catalog, workHandoffPacket, runQualityHandoff, runRepairHandoff, botEnabled })
const creativeDrafts=createCreativeDrafts({db,catalog,publishDetails,transaction,active:(id,p)=>activeTasksForChannel.all(id,p).length>0})
const journal=createJournal({db,transaction})
const experience=createExperience({db,transaction})
async function contextFor(work,works,assets,data) {
  const current=()=>workContext({workspace,work,works,drafts:creativeDrafts})
  const context=current()
  if(context.status==='unconfigured') return context
  const main=assets?.get(work.video?.href?.slice('/asset/'.length))
  const tracked={}
  const progress=await productionProgress(workspace,context,main,tracked)
  const latest=current()
  if(latest.bindingKey!==context.bindingKey) return withProgress(latest,{state:'unknown',scope:'master',steps:[],next:'工程绑定已变化，请重新核对。'})
  latest.experience=experience.read(work,data,trafficSync.mergeSnapshots(data),reviewSessions.all())
  return journal.attach(withProgress(latest,progress),progress?.evidenceKey?tracked:null)
}
const creativeSessions=createCreativeSessions({db,workspace,catalog,transaction,contextFor,journal})
const storage = createStorage({root,db,catalog,handoffs,executing:runningIds})
const pumpCollaboration = () => { if (!stopping) collaboration.pump() }
const messages = createMessageCenter(db)
let lastMessageScan, updateReady, scanFailed = false
const dataVersion = db.prepare('PRAGMA data_version')
function scanMessages() {
  const now=nowBeijing()
  const revision = () => `${changes.get().n}:${dataVersion.get().data_version}:${now.slice(0,16)}:${updateReady || ''}`
  if (revision() === lastMessageScan) return
  if (!messageTitles) catalog()
  const traffic=trafficSync.noticeState?.() ?? {}
  traffic.eligible=Array.from(messageTitles,([workId,title])=>({workId,title}))
  const items = [...workMonitor.notices(now), ...moderationNotices(listPlans.all(),messageTitles,now), ...publishNotices(db,now), ...collectionNotices(db,now,traffic,stickerSync.state?.() ?? {}),
    {id:'system:version',key:currentVersion,title:'洞察工作台',at:now,category:'系统',summary:`当前版本 v${currentVersion}`,pending:false,preference:'none'}]
  if (updateReady) items.push({id:'system:update',key:updateReady,title:'洞察工作台',at:now,category:'系统',summary:`新版本 v${updateReady} 已就绪`,pending:false,preference:'none'})
  for (const item of items) {
    if (item.target?.kind==='publish' && item.key==='failed') {
      const row=getTaskRow.get(item.target.id)
      const decision=row?.status==='failed' && sessionHistory.resolution(row.id,row.updated_at)
      if (decision) Object.assign(item,{pending:false,notify:false,preference:'none',key:decision.decision,
        summary:decision.decision==='handled'?'发布失败 · 已处理':'发布失败 · 已忽略',at:now})
    }
    const title = messageTitles.get(item.target?.workId)
    if (title && item.target.kind !== 'work') item.title=title
  }
  transaction(()=>{ messages.sync(items,now); return {} })
  lastMessageScan=revision()
}
function refreshMessages() {
  if (stopping) return
  try { scanMessages(); scanFailed=false } catch (e) {
    if (!scanFailed) console.error('消息中心读取失败',e.message)
    scanFailed=true
  }
}
function expireSessionHistory() {
  if (!stopping) try { transaction(sessionHistory.expire) } catch (error) { console.error('整理历史会话失败',error.message) }
}
setImmediate(expireSessionHistory)
setInterval(expireSessionHistory,3600000).unref()
const messageTimer = setInterval(refreshMessages,3000).unref()
const collaborationTimer = setInterval(pumpCollaboration, 5000).unref()
setImmediate(pumpCollaboration)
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
    if (req.method === 'GET' && pathname === '/') {
      // Radix Dialog and Select inject two static stylesheets (scroll lock + viewport scrollbar).
      // Pin those exact style elements only; inline style attributes and scripts stay blocked.
      const scrollLock = 'sha256-nzTgYzXYDNe6BAHiiI7NNlfK8n/auuOAhh2t92YvuXo='
      const selectViewport = 'sha256-441zG27rExd4/il+NvIqyL8zFx5XmyNQtE381kSkUJk='
      res.setHeader('Content-Security-Policy', `${res.getHeader('Content-Security-Policy')}; style-src-elem 'self' '${scrollLock}' '${selectViewport}'`)
    }
    const extensionRoute = (req.method === 'GET' && (pathname === '/api/accounts' || pathname === '/api/publish-works')) || pathname === '/api/publish' || pathname === '/api/publish-title' || pathname === '/api/publish-copy' || pathname === '/api/publish-manual' || pathname === '/api/publish-watch' || pathname === '/api/publish-receipt' || pathname.startsWith('/asset/')
    if (extensionRoute && extensionOrigins.has(req.headers.origin)) {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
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
    if (token != null && /^\/api\/agent\/bots\/(?:runtime$|[^/]+\/(?:runtime|events|start|stop|messages|thread|interrupt)$)/.test(pathname)) return response(res, 403, { error: '任务凭据不能访问 Bot 独立会话。' })
    if (token != null && req.method !== 'GET' && !taskUpdate) return response(res, 409, { error: '自动任务只能通过原任务回写。' })
    if (pathname.startsWith('/api/storage/')) return await storageRoute(storage, req, res, pathname.slice('/api/storage/'.length), searchParams, input, response)
    if (req.method === 'GET' && pathname === '/api/service') {
      return response(res, 200, { app: 'creator-desk', version: currentVersion, frontend: 'next-react', pid: process.pid, startedAt, controlId, activeTasks: activeTasks(), managed: Boolean(controlFile) })
    }
    if (req.method === 'GET' && pathname === '/api/agent/bots/runtime') {
      return response(res, 200, { runtimes: localBotIds.map(runtimeSnapshot) })
    }
    const botRuntimeRoute = pathname.match(/^\/api\/agent\/bots\/([^/]+)\/(runtime|events|start|stop|messages|thread|interrupt)$/)
    if (botRuntimeRoute) {
      const [, id, action] = botRuntimeRoute
      if (!localBotIds.includes(id)) return response(res, 404, { error: '仅支持本机内置 Bot 的独立会话。' })
      if (req.method === 'GET' && action === 'runtime') return response(res, 200, { runtime: runtimeSnapshot(id) })
      if (req.method === 'GET' && action === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        let unsubscribe, closed = false, blocked = false, pending = null
        runtimeStreams.add(res)
        const write = data => { if (!closed && !res.writableEnded && !res.destroyed) blocked = !res.write(data) }
        const send = () => {
          if (closed) return
          const data = `data: ${JSON.stringify({ runtime: runtimeSnapshot(id) })}\n\n`
          if (blocked) pending = data // One latest snapshot; no unbounded per-client queue.
          else write(data)
        }
        const drain = () => {
          blocked = false
          if (pending && !closed) { const data = pending; pending = null; write(data) }
        }
        res.on('drain', drain)
        const timer = setInterval(() => { if (!closed && !blocked) write(': heartbeat\n\n') }, 15_000)
        timer.unref()
        const close = () => { closed = true; pending = null; clearInterval(timer); res.removeListener('drain', drain); unsubscribe?.(); runtimeStreams.delete(res) }
        res.once('close', close)
        unsubscribe = botRuntimes.subscribe(id, send)
        send()
        return
      }
      if (req.method !== 'POST' || !['start', 'stop', 'messages', 'thread', 'interrupt'].includes(action)) return response(res, 405, { error: '请选择有效的会话操作。' })
      pendingWrites++
      res.once('close', () => { pendingWrites-- })
      const body = await dispatchBody(req, res)
      if (!body) return
      const keys = action === 'start' ? ['model'] : action === 'thread' ? ['threadId', 'model', 'expectedThread'] : action === 'interrupt' ? ['threadId', 'handoffId'] : action === 'stop' ? [] : ['text', 'workId', 'reviewSeries', 'handoffId', 'thinking', 'threadId', 'mentions']
      if (Object.keys(body).some(key => !keys.includes(key))) return response(res, 400, { error: '会话操作字段无效。' })
      try {
        if (action === 'stop') return response(res, 200, { runtime: await stopBot(id) })
        if (action === 'start') {
          const runtime = await botRuntimes.start(id, body.model)
          writeBotControl.run(1, id)
          if (id === 'pi-local') runner.resume()
          return response(res, 200, { runtime: runtimeSnapshot(id) || runtime })
        }
        if (!botGate(id, res)) return
        const current = botRuntimes.get(id)
        if (action === 'thread') {
          if (body.threadId !== null && (typeof body.threadId !== 'string' || !body.threadId)) return response(res, 400, { error: '请选择有效的会话。' })
          if (body.expectedThread !== current.threadId) return response(res, 409, { error: '当前会话已切换，请刷新。' })
          await botRuntimes.switchThread(id, body.threadId, body.model)
          return response(res, 200, { runtime: runtimeSnapshot(id) })
        }
        if (Object.hasOwn(body, 'threadId') && body.threadId !== current.threadId) return response(res, 409, { error: '会话已变化，请刷新后再试。' })
        if (action === 'interrupt') {
          if (body.threadId !== current.threadId || (body.handoffId ?? null) !== (current.handoffId ?? null)) return response(res, 409, { error: '当前回复不属于此会话。' })
          await botRuntimes.interrupt(id)
          return response(res, 200, { runtime: runtimeSnapshot(id) })
        }
        const mentions = validatedMentions(body.text, body.mentions)
        if (mentions.error) return response(res, 400, { error: mentions.error })
        if (body.reviewSeries !== undefined && (id !== 'local-review' || body.workId != null || body.handoffId || mentions.ids.length ||
            !body.reviewSeries || !catalog().data.works.some(work => work.series === body.reviewSeries))) {
          return response(res, 400, { error: '系列分析仅支持复盘 Bot 独立会话，请选择有效系列。' })
        }
        if (mentions.ids.length) body.mentions = mentions.ids
        for (const target of mentions.ids) if (!botGate(target, res)) return
        const sourceThread = current.threadId
        delete body.threadId
        if (Object.hasOwn(body, 'handoffId')) {
          if (Object.hasOwn(body, 'workId') || typeof body.handoffId !== 'string' || !/^handoff-[\w-]{1,72}$/.test(body.handoffId) ||
              typeof body.text !== 'string' || !body.text.trim() || body.text.length > 16000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body.text)) {
            return response(res, 400, { error: '交接任务编号或消息无效。' })
          }
          const task = handoffs.get(body.handoffId)
          if (!task) return response(res, 404, { error: '找不到这条交接任务。' })
          if (!['local-quality', 'local-repair'].includes(id) || task.botId !== id) return response(res, 403, { error: '交接任务不属于这个 Bot。' })
          body.workId = task.workId
          // A task question may wake an idle conversation, never resume an explicitly stopped worker.
          if (botRuntimes.get(id).status === 'stopped') await botRuntimes.start(id)
          if (!botGate(id, res)) return
        }
        if (botRuntimes.get(id).threadId !== sourceThread) return response(res, 409, { error: '当前会话已切换，请刷新。' })
        for (const target of mentions.ids) if (!botGate(target, res)) return
        const runtime = await botRuntimes.message(id, body)
        return response(res, 202, { runtime: runtimeSnapshot(id) || runtime })
      } catch (error) { return response(res, Number(error.status || error.statusCode) || 500, { error: error.message || 'Bot 会话操作失败。', runtime: runtimeSnapshot(id) }) }
    }
    if (req.method === 'POST' && pathname === '/api/service/stop') {
      if (req.headers['x-desk-control'] !== controlToken) return response(res, 403, { error: '请使用本机工作台命令停止服务。' })
      const count = activeTasks()
      if (count || pendingWrites) return response(res, 409, { error: count ? `有 ${count} 项任务正在执行或等待启动，请在任务结束后重试。` : '工作台正在保存，请稍后重试。' })
      stopping = true
      for (const stream of runtimeStreams) stream.end()
      try {
        // Close idle conversations first. Business engines remain recoverable on failure.
        await Promise.all(localBotIds.map(id => botRuntimes.stop(id)))
        if (activeTasks() || pendingWrites) {
          stopping = false
          return response(res, 409, { error: '停止会话期间有任务开始执行，请在任务结束后重试。' })
        }
        await botRuntimes.dispose()
      } catch {
        stopping = false
        return response(res, 503, { error: '部分 Bot 进程未能关闭，请停止相应 Bot 后重试。' })
      }
      workMonitor.stop()
      publicationSync.stop()
      trafficSync.stop()
      stickerSync.stop()
      clearInterval(messageTimer)
      clearInterval(collaborationTimer)
      collaboration.stop()
      runner.stop()
      workReviews.stop()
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
    if (pathname === '/api/creative-context') {
      if(req.method!=='GET' || token!=null || req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) return response(res,403,{error:'仅支持本机查询。'})
      const id=searchParams.get('workId'),kind=searchParams.get('kind')
      const detail=searchParams.get('detail')==='experience'
      if(!id || searchParams.size!==(detail?3:2) || !['idea','script','copy','video','code','analysis','review','general'].includes(kind)) return response(res,400,{error:'作品或工作类型无效。'})
      const {data,assets}=catalog(),work=data.works.find(w=>w.id===id)
      if(!work) return response(res,404,{error:'未找到作品。'})
      const context=await contextFor(work,data.works,assets,data)
      return response(res,200,publicContext(context,kind,detail))
    }
    if (pathname === '/api/creative-journal/note') {
      if(req.method!=='POST' || token!=null || searchParams.size || req.headers.origin || req.headers['sec-fetch-site'] || req.headers['x-desk-note']!=='1') return response(res,403,{error:'仅支持本地创作记录接口。'})
      const body=await requestObject(req,res,12288)
      if(!body) return
      if(body.action!=='note') return response(res,403,{error:'仅可追加 AI 续做记录。'})
      const result=await creativeSessions.handle(body,null)
      return response(res,result.code||200,result)
    }
    if (pathname === '/api/creative-sessions') {
      const deny=()=>response(res,403,{error:'请在本机洞察中操作创作会话。'})
      if(token!=null || req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) return deny()
      let body=null
      if(req.method==='POST') {
        if(searchParams.size || req.headers.origin!==`http://${req.headers.host}` || req.headers['sec-fetch-site']!=='same-origin' || req.headers['x-desk-session']!=='1') return deny()
        body=await requestObject(req,res,16384)
        if(!body) return
        if(body.action==='note') return deny()
        if(['experience','retire'].includes(body.action)) {
          const {data}=catalog(),work=data.works.find(w=>w.id===body.workId)
          if(!work || workContext({workspace,work,works:data.works,drafts:creativeDrafts}).status==='unconfigured') return deny()
          const result=experience.save(body,data)
          return response(res,result.code||200,result)
        }
      } else if(req.method!=='GET' || searchParams.size && (searchParams.size!==1 || !searchParams.has('workId'))) return deny()
      const result=await creativeSessions.handle(body,searchParams.get('workId'))
      return response(res,result.code||200,result)
    }
    if (pathname === '/api/creative-drafts' || pathname === '/api/creative-drafts/save') {
      const save=pathname.endsWith('/save')
      const deny=()=>response(res,403,{error:'请从洞察作品详情确认，或使用本地草稿接口。'})
      if(token!=null || req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) return deny()
      if(req.method==='GET' && !save) {
        if(searchParams.size===1 && searchParams.get('summary')==='1') return response(res,200,creativeDrafts.summary())
        const workId=searchParams.get('workId')
        if(!workId || workId.length>200 || searchParams.getAll('workId').length!==1) return response(res,400,{error:'缺少有效作品编号。'})
        if(searchParams.has('platform')) {
          const result=creativeDrafts.run({workId,action:'preflight',platform:searchParams.get('platform')})
          return response(res,result.code||200,result)
        }
        return response(res,200,creativeDrafts.list(workId))
      }
      if(req.method!=='POST' || searchParams.size) return response(res,405,{error:'不支持的草稿操作。'})
      if(save ? req.headers.origin || req.headers['x-desk-draft']!=='1' :
        req.headers.origin!==`http://${req.headers.host}` || req.headers['sec-fetch-site']!=='same-origin' || req.headers['x-desk-decision']!=='1') return deny()
      const body=await requestObject(req,res,160*1024)
      if(!body) return
      if(save ? body.action!=='save' : !['adopt','undo'].includes(body.action)) return deny()
      const result=creativeDrafts.run(body,!save)
      return response(res,result.code||200,result)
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
      return info && !info.error && Array.isArray(info.profiles) ? response(res, 200, { profiles: deskProfiles(info.profiles) })
        : response(res, 503, { error: '无法读取 Ego Lite 登录环境，请打开浏览器后重试。' })
    }
    if (req.method === 'POST' && pathname === '/api/browser/profile-preferences') {
      const body = await requestObject(req, res, 4096)
      if (!body) return
      const { id, action, revision, alias } = body
      if (!['rename','prefer','archive','restore'].includes(action) || !Number.isSafeInteger(revision) ||
        (action === 'rename' && (typeof alias !== 'string' || alias.length > 60 || /[\x00-\x1f]/.test(alias))))
        return response(res, 400, { error:'环境设置无效。' })
      const info = await readBrowserProfiles().catch(() => null)
      if (!info?.profiles?.some(p => p.id === id)) return response(res,409,{error:'登录环境不可用，请刷新。'})
      const result = transaction(() => {
        const rows = deskProfiles(info.profiles), current = rows.find(p => p.id === id)
        if ((current.revision ?? 0) !== revision || current.name !== body.name || (current.archived && action !== 'restore'))
          return { error:'环境已变更，请重新读取。' }
        if (action === 'archive' && (current.isDefault || current.preferred || bindingReads.size ||
          accountBindings.list().some(b => b.profileId === id) || [...loginWindows.values()].some(w => w.profileId === id && w.expires > Date.now())))
          return { error:'默认、首选、已绑定或正在登录的环境不能归档。' }
        if (action === 'prefer') db.prepare('UPDATE desk_profile_preferences SET preferred=0, revision=revision+1 WHERE preferred=1').run()
        db.prepare('INSERT OR REPLACE INTO desk_profile_preferences(id,alias,preferred,archived,revision) VALUES(?,?,?,?,?)').run(
          id, action === 'rename' ? alias.trim() : current.alias || '', Number(action === 'prefer' || !!current.preferred), Number(action === 'archive'), revision+1)
        return { profiles: deskProfiles(info.profiles) }
      })
      return response(res,result.error ? 409 : 200,result)
    }
    if (req.method === 'POST' && ['/api/browser/profiles', '/api/accounts/binding'].includes(pathname)) {
      const body = await requestObject(req, res, 8192)
      if (!body) return
      const platform = textField(body.platform, 40)
      const account = resolveAccountAlias(platform, textField(body.account, 128))
      if (!accountBindingPlatforms.includes(platform) || !accountsPayload().accounts.some(row => row.platform === platform && row.canonical === account)) {
        return response(res, 400, { error: '请选择可核实身份的平台及已登记账号。' })
      }
      if (pathname === '/api/browser/profiles') {
        if (Object.keys(body).some(k => !['platform','account'].includes(k))) return response(res, 400, { error: '只能创建新的空白环境。' })
        if (bindingReads.has('create')) return response(res, 409, { error: '正在创建登录环境。' })
        bindingReads.add('create')
        try {
          const result = await createBrowserProfile(readBrowserProfiles, `洞察 ${platform} ${account}`.slice(0, 60).trim())
          return response(res, result.error ? 503 : 201, result.error ? result : { ...result, profiles: deskProfiles(result.profiles) })
        } finally { bindingReads.delete('create') }
      }
      const action = body.action === undefined ? 'bind' : body.action
      if (!['bind','unbind','login','check','complete','connect','verify'].includes(action)) return response(res, 400, { error: '未知账号操作。' })
      if (action === 'unbind') {
        const result = transaction(() => accountBindings.unbind(platform, account, body.expectedRevision))
        return response(res, result.errorStatus || 200, result.error ? result : { ...result, accounts: accountsPayload(), catalog: catalogPayload() })
      }
      const profileId = textField(body.profileId, 128)
      if (!profileId || profileId !== body.profileId) return response(res, 400, { error: '请选择 Ego Lite 登录环境。' })
      const key = JSON.stringify([platform, profileId])
      if (bindingReads.has(key)) return response(res, 409, { error: '正在核对这个登录环境，请等待当前操作完成。' })
      bindingReads.add(key)
      try {
        const aliases = () => JSON.stringify(listAccountAliases.all().filter(row => row.platform === platform))
        const aliasesBefore = aliases()
        const current = accountBindings.forAccount(platform, account)
        const stale = () => body.expectedRevision !== (accountBindings.forAccount(platform, account)?.revision ?? null) || aliases() !== aliasesBefore
        const staleError = { error: '账号环境或名称归属已更改，请刷新后重试。', errorStatus: 409 }
        if (stale()) return response(res, 409, staleError)
        if (action === 'verify' && current?.profileId !== profileId) return response(res, 409, staleError)
        for (const [k, item] of loginWindows) if (item.expires <= Date.now()) loginWindows.delete(k)
        const window = loginWindows.get(key)
        const expired = () => !window || window.id !== body.loginId || window.account !== account || window.expires <= Date.now() ||
          window.aliases !== aliasesBefore || window.bindingId !== current?.id || window.revision !== body.expectedRevision
        if (action === 'complete' && expired()) return response(res, 409, { error: '登录核对已失效，请重新打开登录窗口。' })
        const conflict = () => accountBindings.list().find(b => b.platform === platform && b.profileId === profileId && b.account !== account)
        const occupied = conflict()
        if (occupied && !['check', 'verify'].includes(action)) return response(res, 409, { error: `此登录环境已绑定「${occupied.account}」，请使用独立环境。` })
        const profiles = await readBrowserProfiles().catch(() => null)
        const profile = deskProfiles(profiles?.profiles ?? []).find(item => item.id === profileId && !item.archived)
        if (!profile) return response(res, 409, { error: browserSessionProblem({ reason: 'profile_unavailable' }) })
        if (res.destroyed || stopping) return
        const sessionAction = ['bind', 'connect'].includes(action) ? 'inspect' : action === 'login' ? 'login' : 'check'
        const info = await readBrowserSession({ action: sessionAction, platform, profileId }).catch(() => null)
        if (res.destroyed || stopping) return
        if (stale() || (action === 'complete' && expired())) return response(res, 409, staleError)
        if (action === 'login' || (action === 'connect' && info?.status === 'awaiting_login' && info.profileId === profileId)) {
          if (info?.status !== 'awaiting_login' || info.profileId !== profileId) return response(res, 409, { error: browserSessionProblem(info) })
          const id = randomUUID()
          loginWindows.set(key, { id, profileId, account, aliases: aliasesBefore, bindingId: current?.id, revision: body.expectedRevision, expires: Date.now() + 330000 })
          return response(res, 200, { status: info.status, loginId: id, taskSpaceId: info.taskSpaceId, pageLabel: info.pageLabel })
        }
        const checkedAt = nowBeijing()
        if (info?.status !== 'ok' || info.profileId !== profileId || !validAccountIdentity(platform, info.identity)) {
          if (action !== 'bind' && info?.profileId === profileId && ['login_required', 'account_unverified'].includes(info.reason)) {
            const login = info.reason === 'login_required'
            return response(res, 200, { status: login ? 'awaiting_login' : 'unverified', checkedAt, message: login ? '未登录或登录已失效' : browserSessionProblem(info) })
          }
          return response(res, 409, { error: browserSessionProblem(info) })
        }
        const displayName = textField(info.identity.name, 128)
        const profileName = profile.name || profile.id
        const result = transaction(() => {
          if (stale()) return staleError
          const known = current || accountBindings.knownIdentity(platform, account)
          const matches = known ? known.nativeId === info.identity.nativeId && known.nativeType === info.identity.nativeType : resolveAccountAlias(platform, displayName) === account
          if (!matches || conflict() || (accountBindings.forIdentity(platform, info.identity)?.account ?? account) !== account) {
            const message = `此环境实际登录「${displayName || '无法识别的账号'}」，与「${account}」不一致。`
            return action === 'bind' ? { errorStatus: 409, error: message } : { status: 'mismatch', displayName, checkedAt, message }
          }
          const verified = { status: 'verified', displayName, checkedAt }
          if (action === 'check') return verified
          if (action === 'complete' && current?.profileId === profileId && current.displayName === displayName) return { ...verified, binding: current }
          if (action === 'verify' && current?.profileId === profileId && current.displayName === displayName && current.profileName === profileName) return { ...verified, binding: current }
          return { ...verified, ...accountBindings.save({ platform, account, profile: { ...profile, name: profileName }, identity: info.identity, expectedRevision: body.expectedRevision }) }
        })
        if (result.binding) loginWindows.delete(key)
        if (result.status==='verified' && current?.profileId===profileId && ['bind','check','complete','verify','connect'].includes(action)) {
          const awakened=db.prepare(`UPDATE agent_tasks SET result_json=json_set(result_json,'$.backgroundCheck.nextAt',?)
            WHERE platform=? AND status IN ('awaiting_login','failed') AND json_extract(result_json,'$.backgroundCheck.outcome')='login'
            AND json_extract(result_json,'$.accountBinding.id')=? AND json_extract(result_json,'$.accountBinding.revision')=?
            AND json_type(result_json,'$.chatRequested') IS NULL AND json_extract(result_json,'$.backgroundStopped') IS NOT 1`).run(Date.now(),platform,current.id,current.revision)
          if (awakened.changes) runner.schedule()
        }
        return response(res, result.errorStatus || 200, result.binding ? { ...result, accounts: accountsPayload(), catalog: catalogPayload() } : result)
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
    if (req.method === 'POST' && pathname === '/api/work-materials') {
      if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return response(res, 415, { error: '请提交 JSON 表单。' })
      const result = updatePlatformMaterial(await input(req))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      return response(res, 200, catalogPayload())
    }
    if (pathname === '/api/work-monitor') {
      if (req.method === 'GET') return response(res,200,workMonitor.state())
      if (req.method === 'POST') {
        const body=await requestObject(req,res,4096)
        if (!body) return
        const result=workMonitor.request(body)
        return result.failure ? response(res,400,{error:result.failure}) : response(res,200,result)
      }
    }
    if (pathname === '/api/publication-sync') {
      if (req.method === 'GET') return response(res,200,publicationSync.state())
      if (req.method === 'POST') {
        const body = await requestObject(req,res,4096)
        if (!body) return
        const result=publicationSync.request(body)
        return response(res,result.error?400:200,result)
      }
    }
    if (pathname === '/api/traffic-sync' || pathname === '/api/sticker-traffic') {
      const albums = pathname === '/api/sticker-traffic'
      if (req.method === 'GET') return response(res, 200, albums ? trafficSync.stickerState() : trafficSync.state())
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
        const body = await input(req, 1_048_576)
        const result = albums ? trafficSync.stickerRequest(body) : trafficSync.request(body)
        return response(res, result.errorStatus ?? 200, result)
      }
    }
    // status: idle | running | awaiting_login | done | failed. mode: null | manual | automatic.
    // report: null | {checked, changed, skipped, unbound, partial, errors, loginRequired, unmatchedTitles} (last finished run).
    // changes: [{workId, title, from, to, checkedAt}], login: null | {taskSpaceId, pageLabel, account}.
    // Catalog row timing: channel.stickerSync.checkedAt is ISO; lastUpdated preserves the platform's displayed precision.
    // reminders.items contains the newest 50 unread transitions. Clients acknowledge the IDs they displayed.
    if (pathname === '/api/messages' && ['GET','POST'].includes(req.method)) {
      const body = req.method === 'POST' ? await requestObject(req,res,512*1024) : undefined
      if (req.method === 'POST' && !body) return
      scanMessages()
      if (body) {
        const result = transaction(()=>messages.change(body,nowBeijing()))
        if (result.error || body.action === 'claim') return response(res,result.error ? 400 : 200,result)
      }
      return response(res,200,messages.snapshot())
    }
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
      if (!botGate('local-quality', res)) return
      const body = await requestObject(req, res)
      if (!body) return
      if (!botGate('local-quality', res)) return
      if (qualityRuns.size) return response(res, 409, { error: '已有素材质检正在执行，请完成后重试。' })
      const start = handoffs.startQuality(textField(body.id, 80))
      if (start.error) return response(res, start.errorStatus, start)
      const result = await runQualityHandoff(start)
      return response(res, result.errorStatus || 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoffs/repair') {
      if (!botGate('local-repair', res)) return
      const body = await requestObject(req, res)
      if (!body) return
      if (!botGate('local-repair', res)) return
      if (repairRuns.size) return response(res, 409, { error: '已有素材修复正在执行，请完成后重试。' })
      const created = handoffs.createRepair(textField(body.id, 80), textField(body.requestId, 80) || null)
      if (created.error) return response(res, created.errorStatus, created)
      if (created.handoff.status !== 'queued') return response(res, 200, created)
      const start = handoffs.startRepair(created.handoff.id)
      if (start.error) return response(res, start.errorStatus, start)
      const result = await runRepairHandoff(start)
      return response(res, result.errorStatus || 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/agent/handoffs/quality-from-repair') {
      if (!botGate('local-quality', res)) return
      const body = await requestObject(req, res)
      if (!body) return
      if (!botGate('local-quality', res)) return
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
    if (pathname === '/api/agent/work-reviews' || pathname.startsWith('/api/agent/work-reviews/')) {
      if (req.method === 'POST' && !botGate('local-review', res)) return
      if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) {
        return response(res, 403, { error: '请从本地工作台读取复盘。' })
      }
      return await handleWorkReviewRequest(req, res, { reviews: workReviews, pathname, searchParams, readBody: async () => {
        const body = await dispatchBody(req, res, validateWorkReviewInput)
        if (!body || !botGate('local-review', res)) return null
        if (body?.model) body.model = { provider: body.model.provider, id: body.model.id }
        return body
      } })
    }
    if (req.method === 'POST' && pathname === '/api/agent/concurrency') {
      const body = await requestObject(req, res)
      if (!body) return
      const { limit, previous } = body
      if (![limit, previous].every(n => Number.isInteger(n) && n >= 1 && n <= 8) || Object.keys(body).length !== 2) {
        return response(res, 400, { error: '并行任务数应为 1 至 8 的整数。' })
      }
      if (!updateLimit.run(limit, previous).changes) return response(res, 409, { error: '并行任务数已变化，请刷新后再试。' })
      runner.setConcurrency(limit)
      return response(res, 200, { limit, catalog: catalogPayload() })
    }
    if (req.method === 'GET' && pathname === '/api/agent/status') {
      const id = searchParams.get('task')
      if (!id) return response(res, 200, { version: queueVersion(), runningSessions: runningSessions() })
      const row = getTaskRow.get(id)
      if (!row) return response(res, 404, { error: '找不到这个发布任务。' })
      const activity = runner.activity(id)
      const current = activity.activeId && getTaskRow.get(activity.activeId)
      const saved = JSON.parse(row.result_json)
      return response(res, 200, { version: queueVersion(), activity: { ...activity, id, status:row.status,
        updatedAt:row.updated_at, platform:current?.platform, schedulePhase:saved.schedulePhase,
        pageRegistered:!!(saved.pageCheckpoint || saved.checkpoint), loginVerified:!!saved.sessionVerifiedAt,
        waitingSince:saved.chatRequested?.at || [...(saved.log || [])].reverse().find(item => item.status === 'queued')?.at || row.updated_at } })
    }
    const chatStreamId = pathname.match(/^\/api\/agent\/tasks\/([^/]+)\/chat-stream$/)?.[1]
    if (req.method === 'GET' && chatStreamId) {
      if (!getTaskRow.get(chatStreamId)) return response(res, 404, { error: '找不到任务。' })
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      const send = () => {
        const row = getTaskRow.get(chatStreamId)
        const { chatRequested, chatDraft, agentSteps, agentUsage, agentReplies, chatErrors, toolTurns } = JSON.parse(row?.result_json || '{}')
        const pending = Boolean(chatRequested)
        const update = { pending, toolTurns: toolTurns || [], tool: chatRequested?.tool, chatDraft: chatDraft ?? '', agentSteps: agentSteps ?? [], agentUsage: agentUsage ?? null,
          ...(chatRequested?.mentions && { mentionId: chatRequested.mentions[0] }),
          ...(pending && !chatRequested?.mentions ? {} : { agentReplies: agentReplies ?? [], chatErrors: chatErrors ?? [] }) }
        if (!res.write(`data: ${JSON.stringify(update)}\n\n`) || !pending) res.end()
      }
      const heartbeat = setInterval(() => { if (!res.write(': heartbeat\n\n')) res.end() }, 15_000)
      heartbeat.unref()
      res.once('close', () => { clearInterval(heartbeat); chatUpdates.off(chatStreamId, send) })
      chatUpdates.on(chatStreamId, send)
      send()
      return
    }
    if (req.method === 'GET' && pathname.startsWith('/api/agent/tasks/')) {
      const row = getTaskRow.get(pathname.slice('/api/agent/tasks/'.length))
      return row ? response(res, 200, { task: hydrateTask(row) }) : response(res, 404, { error: '找不到任务。' })
    }
    if (req.method === 'POST' && pathname === '/api/agent/resume') {
      if (!botGate('pi-local', res)) return
      const body = await dispatchBody(req, res)
      if (!body) return
      if (!botGate('pi-local', res)) return
      const id = textField(body?.id, 80)
      if (Object.keys(body).some(key => !['id', 'model', 'refreshMaterials'].includes(key))) {
        return response(res, 400, { error: '继续原页只能指定原任务、模型和素材确认。' })
      }
      const resumed = transaction(() => resumeTask(id, body))
      if (resumed.error) return response(res, resumed.errorStatus, { error: resumed.error })
      runner.schedule()
      return response(res, 200, { catalog: catalogPayload() })
    }
    if (req.method === 'POST' && pathname === '/api/agent/check-receipt') {
      if (!botGate('pi-local', res)) return
      const body = await dispatchBody(req, res)
      if (!body) return
      if (!botGate('pi-local', res)) return
      const id = textField(body?.id, 80)
      // Older detail pages included their local pending key alongside the work target.
      const legacyKey = body.workId && body.platform && body.id === `${body.workId}:${body.platform}`
      if (id && !legacyKey && (body.workId || body.platform)) return response(res, 400, { error: '核对任务与作品平台不能同时指定。' })
      if (id && !legacyKey) {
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
    if (req.method === 'POST' && pathname === '/api/agent/reschedule') {
      const body = await requestObject(req, res)
      if (!body || !botGate('pi-local', res)) return
      if (!validTaskSnapshot(body) || Object.keys(body).some(k => !['id','updatedAt','status','at','previous'].includes(k)) ||
          !(scheduleTime(body.at) > Date.now())) return response(res, 400, { error: '请选择未来的北京时间。' })
      const result = transaction(() => {
        const row = getTaskRow.get(body.id)
        const prev = row && JSON.parse(row.result_json)
        if (row?.status !== 'awaiting_login' || body.status !== row.status || body.updatedAt !== row.updated_at ||
            prev.waitReason !== 'schedule' || prev.schedule?.state !== 'requested' || prev.schedule.at !== body.previous ||
            prev.chatRequested || prev.restartRequest || !prev.autoStart) {
          return { errorStatus: 409, error: '仅能调整尚未交还提交、且暂停在原页的定时任务。' }
        }
        const at = messageTime()
        const text = `定时时间由 ${prev.schedule.at} 调整为 ${body.at}（北京时间）`
        prev.log = [...(prev.log || []).slice(-19), { at, status: row.status, text }]
        prev.schedule = { at: body.at, state: 'requested' }
        updateTaskRow.run(row.status, row.note, JSON.stringify(prev), at, row.id)
        return resumeTask(row.id, {})
      })
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      runner.schedule()
      return response(res, 200, { task: hydrateTask(getTaskRow.get(body.id)) })
    }
    if (req.method === 'POST' && pathname === '/api/agent/stop-turn') {
      const body = await requestObject(req, res)
      if (!body || !botGate('pi-local', res)) return
      if (!validTaskSnapshot(body) || Object.keys(body).some(key => !['id', 'status', 'updatedAt'].includes(key))) {
        return response(res, 400, { error: '请指定任务、状态和更新时间。' })
      }
      const result = transaction(() => {
        const row = getTaskRow.get(body.id)
        if (!row) return { errorStatus: 404, error: '找不到这条发布任务。' }
        if (row.status !== body.status || row.updated_at !== body.updatedAt || !runner.stopTurn(row.id)) {
          return { errorStatus: 409, error: '任务已变化或本轮已结束，请刷新后再试。' }
        }
        return {}
      })
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      return response(res, 200, { task: hydrateTask(getTaskRow.get(body.id)) })
    }
    if (req.method === 'POST' && pathname === '/api/agent/reply') {
      const body = await requestObject(req, res, 5 * 1024 * 1024)
      if (!body || !botGate('pi-local', res)) return
      if (!validTaskSnapshot(body) || Object.keys(body).some(key => !['id', 'reply', 'status', 'updatedAt', 'mode', 'thinking', 'referenceWorkId', 'attachments', 'mentions', 'delegation', 'restartId', 'restartAccount', 'restartProfileId'].includes(key)) ||
          (body.restartId !== undefined && (typeof body.restartId !== 'string' || typeof body.restartAccount !== 'string')) ||
          (body.restartAccount !== undefined && !body.restartId) ||
          (body.mode !== undefined && body.mode !== 'readonly') || (body.thinking !== undefined && !['low', 'medium', 'high'].includes(body.thinking)) ||
          typeof body.reply !== 'string' || !body.reply.trim() || body.reply.length > 500) return response(res, 400, { error: '请发送有效的任务回复。' })
      const prepared = prepareTaskInput(body, catalog().data)
      if (prepared.error) return response(res, 400, { error: prepared.error })
      if (body.restartProfileId !== undefined) {
        if (!body.restartId || body.reply !== confirmations.survey || typeof body.restartProfileId !== 'string' || body.mode || body.attachments?.length || body.referenceWorkId || body.mentions?.length) return response(res,400,{error:'环境仅用于确认检查。'})
        const profiles = await readBrowserProfiles().catch(() => null)
        body.verifiedProfile = profiles?.profiles?.find(p => p.id === body.restartProfileId)
        if (!botGate('pi-local',res)) return
      }
      let result = transaction(() => replyToTask(body, prepared))
      if (result.needsModels) {
        let models
        try { models = await listAgentModels(workspace) } catch { return response(res, 503, { error: '未能读取本机 Pi 模型列表。' }) }
        if (!botGate('pi-local', res)) return
        result = transaction(() => replyToTask(body, prepared, models))
      }
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      const inputId = result.task?.result.chatRequested?.inputId
      if (inputId) runner.rememberInput(body.id, inputId, prepared.input)
      runner.schedule()
      return response(res, result.id ? 201 : 200, { action: result.action, task: result.task ?? hydrateTask(getTaskRow.get(body.id)) })
    }
    if (req.method === 'POST' && pathname === '/api/agent/retry') {
      if (!botGate('pi-local', res)) return
      const body = await dispatchBody(req, res)
      if (!body) return
      if (!botGate('pi-local', res)) return
      const id = textField(body?.id, 80)
      const row = getTaskRow.get(id)
      if (!row) return response(res, 404, { error: '找不到这个 Agent 任务。' })
      const result = transaction(() => retryTask(row, body))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (result.recorded) {
        if (result.chatQueued) runner.schedule()
        return response(res, 200, { task: result.task, catalog: catalogPayload() })
      }
      runner.schedule()
      return response(res, 201, { created: result.id, task: result.task, catalog: result.catalog })
    }
    if (req.method === 'POST' && pathname === '/api/agent/session-history') {
      const body = await requestObject(req,res,384*1024)
      if (!body) return
      const result = transaction(() => {
        const changed=sessionHistory.change(body)
        if (!changed.error && ['handled','ignored'].includes(body.action)) {
          db.prepare(`UPDATE message_events SET unread=0,desktop_until=0 WHERE group_id=? AND unread=1`).run(`publish:${body.id}`)
        }
        return changed
      })
      return response(res,result.errorStatus || 200,result)
    }
    if (req.method === 'POST' && pathname === '/api/agent/task-model') {
      const body = await dispatchBody(req, res, input => {
        if (Object.keys(input).some(key => !['id', 'status', 'updatedAt', 'model', 'previous'].includes(key)) ||
            !Object.hasOwn(input, 'model') || !Object.hasOwn(input, 'previous') || typeof input.id !== 'string' ||
            typeof input.status !== 'string' || typeof input.updatedAt !== 'string') return '请选择任务和模型。'
      })
      if (!body) return
      // Model discovery may take seconds. Re-read the row under a write lock, then change only the preference.
      const result = transaction(() => {
        const row = getTaskRow.get(body.id)
        if (!row) return { errorStatus: 404, error: '找不到这条发布任务。' }
        const value = JSON.parse(row.result_json)
        if (row.status !== body.status || row.updated_at !== body.updatedAt ||
            (value.model?.provider ?? null) !== (body.previous?.provider ?? null) || (value.model?.id ?? null) !== (body.previous?.id ?? null)) {
          return { errorStatus: 409, error: '任务或模型已变化，请刷新后再选择。' }
        }
        if (row.status === 'running' || runningIds().includes(row.id) || value.chatRequested || value.receiptImmediate) {
          return { errorStatus: 409, error: '当前任务正在执行，结束后可切换模型。' }
        }
        db.prepare("UPDATE agent_tasks SET result_json=json_set(result_json,'$.model',json(?)) WHERE id=?").run(JSON.stringify(body.model), row.id)
        return {}
      })
      if (result.error) return response(res, result.errorStatus, result)
      return response(res, 200, { catalog: catalogPayload() })
    }
    if (req.method === 'POST' && pathname === '/api/agent/start') {
      if (!botGate('pi-local', res)) return
      const body = await dispatchBody(req, res)
      if (!body) return
      if (!botGate('pi-local', res)) return
      const id = textField(body?.id, 80)
      const row = getTaskRow.get(id)
      if (!row || row.status !== 'queued') return response(res, 409, { error: '只能启动待接单任务。' })
      const details = publishDetails(row.work_id, row.platform, undefined, JSON.parse(row.result_json))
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
      if (body.autoStart === true && !botGate('pi-local', res)) return
      const workId = textField(body?.workId, 120)
      const platformIds = Array.isArray(body?.platforms)
        ? [...new Set(body.platforms.map(item => textField(item, 40)).filter(Boolean))]
        : (body?.platform ? [textField(body.platform, 40)] : [])
      const note = textField(body?.note, 500)
      if (!workId || !platformIds.length) return response(res, 400, { error: '请选择要交给 Agent 的作品和至少一个平台。' })
      const issue = scheduleProblem(body, platformIds)
      if (issue) return response(res, 400, { error: issue })
      const snap = catalog()
      if (!snap.data.works.some(w => w.id === workId)) return response(res, 404, { error: '找不到这件作品。' })
      const now = nowBeijing()
      const created = []
      const skipped = []
      const dispatchBatch = randomUUID()
      const drafts = new Map()
      if (body.imageKeys && Object.keys(body.imageKeys).some(key => !platformIds.includes(key) || contentKind(key)==='video')) {
        return response(res,409,{error:'素材类型已变化，请刷新并选择对应的图文渠道。'})
      }
      for (const pid of platformIds) {
        if (contentKind(pid)==='video') continue
        const draft = publishDetails(workId, pid, snap)
        if (!draft || !draft.materialKey || body.imageKeys?.[pid] !== draft.materialKey) return response(res,409,{error:'图文素材缺失或已变化，请刷新并核对所选版本。'})
        const issue = draft.blocked || imageFilesProblem(draft)
        if (issue) return response(res,409,{error:issue})
        const target = accountBindings.select(basePlatform(pid), body.accounts?.[pid], draft.channel, resolveAccountAlias)
        if (!target.binding) return response(res,409,{error:target.error || '请先绑定并选择已核验的发布账号和登录环境。'})
        const prior = latestTaskForChannel.get(workId,pid)
        if (prior) {
          const previous = JSON.parse(getTaskRow.get(prior.id).result_json)
          if (previous.pageCheckpoint || previous.imageReadback || previous.receipt || previous.checkpoint || validSavedPage(previous)) {
            return response(res,409,{error:'该类型已有上传页或回执，请先核对原任务，不能重复入队。'})
          }
        }
        drafts.set(pid,draft)
      }
      for (const pid of platformIds) {
        const details = drafts.get(pid) ?? publishDetails(workId, pid, snap)
        if (!details) { skipped.push({ platform: pid, reason: '未知平台' }); continue }
        if (details.blocked) { skipped.push({ platform: pid, reason: details.blocked }); continue }
        if (findActiveTask.get(workId, pid)) { skipped.push({ platform: pid, reason: '该平台已在 Agent 待发队列中' }); continue }
        const target = accountBindings.select(basePlatform(pid), body.accounts?.[pid], details.channel, resolveAccountAlias)
        if (target.error) { skipped.push({ platform: pid, reason: target.error }); continue }
        const assignment = body.autoStart === true ? assignPiBot(pid, details.channel, target.binding)
          : target.binding ? { accountProtocol: 1, accountBinding: target.binding, expectedAccount: target.binding.account } : {}
        if (assignment.error) { skipped.push({ platform: pid, reason: assignment.error }); continue }
        const id = `task-${randomUUID().slice(0, 8)}`
        if (body.schedules && !assignment.accountBinding) {
          const account = assignment.botBinding?.account || details.channel.account || details.channel.configuredAccount
          if (account) assignment.expectedAccount = account
        }
        const initResult = { ...assignment, dispatchBatch, ...freezeImages(details), ...(body.schedules && { schedule: { at: body.schedules[pid], state: 'requested' } }), autoStart: body.autoStart === true, model: body.model ?? null, message: '已加入队列，等待 Agent 接单', log: [{ at: now, status: 'queued', text: note ? `入队备注：${note}` : '已加入待发队列' }] }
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
      const body = await input(req, token ? 256 * 1024 : 16_384)
      const id = req.method === 'PATCH' ? pathname.slice('/api/agent/tasks/'.length) : textField(body?.id, 80)
      const rowBefore = getTaskRow.get(id)
      const sessionError = await taskSessionUpdateProblem(rowBefore, body || {}, token)
      if (sessionError) return response(res, 409, { error: sessionError })
      const result = transaction(() => updateAgentTask(id, body || {}, token))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (result.cancelled) runner.cancel(id)
      if (rowBefore?.status === 'running' || (body?.scheduleReadback && body.status === 'awaiting_user')) runner.schedule()
      if (result.handOff) handOffTaskSpace(result.handOff)
      for (const item of result.closedSpaces ?? []) {
        cleanupTaskSpaces({ spaceId: item.spaceId, ...(!runningIds().includes(item.id) ? { receiptTask: item.id } : {}) })
      }
      return response(res, 200, { task: hydrateTask(getTaskRow.get(id)), tasks: listAgentTasks(), catalog: catalogPayload() })
    }
    if ((req.method === 'POST' && pathname === '/api/agent/tasks/remove') || (req.method === 'DELETE' && pathname.startsWith('/api/agent/tasks/'))) {
      const body = req.method === 'POST' ? await input(req) : null
      const id = req.method === 'DELETE' ? pathname.slice('/api/agent/tasks/'.length) : textField(body?.id, 80)
      if (!id || !getTaskRow.get(id)) return response(res, 404, { error: '找不到这个 Agent 任务。' })
      if (activeTaskStatuses.has(getTaskRow.get(id).status)) return response(res, 409, { error: '请先取消活动任务。' })
      removeTaskRow.run(id)
      chatUpdates.emit(id)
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
    if (req.method === 'GET' && pathname === '/api/publish-works') {
      return response(res, 200, publishWorksPayload())
    }
    if (req.method === 'GET' && pathname === '/api/publish') {
      if (searchParams.get('method') === 'manual') {
        if (token != null) return response(res, 409, { error:'任务凭据不能用于手动发布。' })
        const result = manualDraft(searchParams.get('workId'), searchParams.get('platform'),
          searchParams.get('scheduledAt') ?? '', searchParams.get('materialKey') ?? '')
        return result.error ? response(res, result.errorStatus, { error:result.error }) : response(res, 200, result.draft)
      }
      const options = searchParams.has('copyFrom') ? { copyFrom: searchParams.get('copyFrom') } : {}
      const draft = publishDetails(searchParams.get('workId'), searchParams.get('platform'), undefined, undefined, options)
      return draft ? response(res, 200, { ...draft, watchEnabled: botEnabled('pi-local') }) : response(res, 404, { error: '找不到该作品或发布平台。' })
    }
    if (req.method === 'POST' && pathname === '/api/publish-title') {
      const body = await requestObject(req, res)
      if (!body) return
      const result = transaction(() => updatePublishTitle(body))
      return result.error ? response(res, result.errorStatus, { error:result.error }) : response(res, 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/publish-copy') {
      const body = await requestObject(req, res, 128 * 1024)
      if (!body) return
      const result = transaction(() => updatePublishCopy(body))
      return result.error ? response(res, result.errorStatus, { error:result.error }) : response(res, 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/publish-manual') {
      const body = await requestObject(req, res)
      if (!body) return
      const result = transaction(() => registerManualPublication(body))
      return result.error ? response(res, result.errorStatus, { error:result.error }) : response(res, 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/publish-watch') {
      if (!botGate('pi-local', res)) return
      const body = await dispatchBody(req, res)
      if (!body) return
      if (!botGate('pi-local', res)) return
      const workId = textField(body.workId, 120)
      const platform = textField(body.platform, 40)
      if (!workId || !platform) return response(res, 400, { error: '请选择要核对的作品和平台。' })
      if (body.method === 'manual' || body.scheduledAt || body.materialKey) return response(res, 409, { error:'手动发布不启动自动核对。' })
      const result = transaction(() => watchPublication(workId, platform, body.model, { accountSelection: body.accounts?.[platform] }))
      if (result.error) return response(res, result.errorStatus, { error: result.error })
      if (result.watching) runner.schedule()
      return response(res, 200, result)
    }
    if (req.method === 'POST' && pathname === '/api/publish-receipt') {
      if (!req.headers['content-type']?.startsWith('application/json')) return response(res, 415, { error: '请提交 JSON 表单。' })
      const body = await input(req)
      const rec = transaction(() => {
        if (body?.method === 'manual' || body?.scheduledAt || body?.materialKey || scheduleTime(body?.submittedAt) > Date.now()) {
          return { errorStatus:409, error:'请通过手动登记接口确认实际发布或预约状态。' }
        }
        if (typeof body?.workId === 'string' && typeof body.platform === 'string' &&
            activeTasksForChannel.all(body.workId, body.platform).some(row => {
              const saved = JSON.parse(row.result_json)
              return row.mode !== 'receipt' || saved.accountBinding || saved.botBinding || saved.lookupOrigin
            })) return { errorStatus:409, error:'请通过原任务核对回执。' }
        if (body?.reportedWorkId != null && !validReportedId(body.reportedWorkId, body.platform)) return {errorStatus:400,error:'作品编号无效。'}
        if (body?.platformTitle !== undefined && !singleLineTitle(body.platformTitle)) return {errorStatus:400,error:'平台实际标题须为不超过 256 字的单行文本。'}
        if (body && !reportedPhases(body)) return {errorStatus:400,error:'上传、审核与发布状态不一致。'}
        if (body?.draftKey != null) {
          const original = publishDetails(body.workId, body.platform)
          if (!body.draftKey || original?.materialKey !== body.draftKey) return {errorStatus:409,error:'素材已变化，请重新核对作品。'}
          const owner = original.channel.account || original.channel.configuredAccount
          if (owner && (!body.account || resolveAccountAlias(body.platform, owner) !== resolveAccountAlias(body.platform, body.account))) return {errorStatus:409,error:'平台账号与原作品不符。'}
        }
        return recordReceipt(body?.workId, body?.platform, body)
      })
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
      const id = body.platform === 'stickers' ? `local-stickers-${randomUUID()}` : `local-${randomUUID()}`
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
      const active = activeTasksForChannel.all(work.id, platform.id)
      const timed = active.find(row => JSON.parse(row.result_json).schedule)
      const original = timed && JSON.parse(timed.result_json)
      if (contentKind(platform.id) !== 'video') {
        const current = publishDetails(work.id, platform.id, undefined, original)?.channel
        if (current?.imageTaskId || (!timed && active.some(row => JSON.parse(row.result_json).imageSet)) ||
            (!current || (platform.id === 'wechat__image_set' && ((body.status !== 'booked' && Object.hasOwn(blockedPublish, body.status)) || body.publishedAt)))) {
          return response(res,409,{error:'图文素材缺失或已有受保护的图文任务，请先核对原任务。'})
        }
      }
      if (timed || body.takeover) {
        const guard = body.takeover
        if (!timed || active.length !== 1 || body.remove || guard?.id !== timed.id || guard.status !== timed.status ||
            guard.updatedAt !== timed.updated_at || guard.at !== original.schedule.at || guard.state !== original.schedule.state) {
          return response(res, 409, { error: '定时任务已变更或未确认手动接管，请重新打开登记窗口。' })
        }
        if (!['awaiting_login','awaiting_user','queued'].includes(timed.status) || runningIds().includes(timed.id) ||
            original.chatRequested || original.receiptImmediate || original.lookupOrigin || original.receipt) {
          return response(res, 409, { error: '任务正在执行或核对，请先停止本轮或等执行结束。' })
        }
      }
      if (body.remove === true) {
        removePlan.run(work.id, platform.id)
        return response(res, 200, catalogPayload())
      }
      const { status } = body
      const baseline = work.channels[platform.id]
      if (typeof status !== 'string' || !Object.hasOwn(states, status) || (status === 'approved' && platform.id !== 'stickers') || (status === 'booked' && platform.id === 'stickers') ||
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
      const account = textField(body.account, 128)
      if (publishedAt && (!liveStates.includes(status) || scheduleTime(publishedAt) > Date.now())) {
        return response(res, 400, { error: '实际发布时间不能在未来。已在平台预约的作品请选择「已预约（手动登记）」。' })
      }
      if (status === 'booked' && (!scheduledAt || !account || (!timed && active.length))) {
        return response(res, 400, { error: '登记预约需要平台账号、预约时间，且不能覆盖其他活动任务。' })
      }
      const frozenAccount = original?.accountBinding?.account || original?.expectedAccount || original?.schedule.account
      if (frozenAccount && (!account || resolveAccountAlias(platform.id,account) !== resolveAccountAlias(platform.id,frozenAccount))) {
        return response(res, 409, { error: '手动接管须保留原任务的平台账号。' })
      }
      const previousDetails = publishDetails(work.id, platform.id)
      const previousChannel = previousDetails?.channel
      if (account && ![previousChannel?.account, previousChannel?.configuredAccount, frozenAccount].includes(account) &&
          !accountsPayload().accounts.some(row => row.platform === basePlatform(platform.id) && (row.account === account || row.canonical === account))) {
        return response(res, 400, { error: '请选择该平台已有的账号。' })
      }
      const plan = { workId: work.id, platform: platform.id, status, scheduledAt, url, account, note: textField(body.note, 1000) }
      if (previousDetails?.reusedFrom || previousChannel?.reusedFrom) plan.reusedFrom = previousDetails?.reusedFrom || previousChannel?.reusedFrom
      const syncable=canSyncPublication(platform.id)
      if (syncable) {
        const title=textField(body.platformTitle,256)
        if (title) plan.platformTitle=title
        if ((previousChannel?.publicationSync || previousChannel?.platformWorkId || previousChannel?.reportedWorkId || previousChannel?.reviewStatus || previousChannel?.uploadStatus) && previousChannel.account===account &&
            previousChannel.status===status && (previousChannel.scheduledAt||'').replace(' ','T')===(scheduledAt||'') &&
            (previousChannel.publishedAt||'').replace(' ','T')===publishedAt && (previousChannel.url||'')===url) {
          for (const key of ['publicationSync','platformWorkId','reportedWorkId','verified','source','receiptEvidence','submittedAt','materialKey','reviewStatus','uploadStatus']) {
            if(previousChannel[key]!==undefined) plan[key]=previousChannel[key]
          }
        }
      }
      for (const [key, choices] of Object.entries(planPhaseChoices(status))) {
        if (!Object.hasOwn(body,key)) continue
        if (!syncable || timed || active.length || previousChannel?.verified || previousChannel?.publicationSync || liveStates.includes(baseline?.status) || status==='skipped') {
          return response(res,409,{error:'渠道已有核对记录或活动任务，无法手动修改分项状态。'})
        }
        if (body[key]==='') delete plan[key]
        else if (choices.includes(body[key])) plan[key]=body[key]
        else return response(res,400,{error:'上传、审核与发布状态不一致。'})
      }
      if (isWritten(contentKind(platform.id))) plan.contentType = contentKind(platform.id)
      if (previousChannel?.accountIdentity && previousChannel.status === plan.status &&
          resolveAccountAlias(platform.id, previousChannel.account) === resolveAccountAlias(platform.id, plan.account) &&
          (previousChannel.publishedAt || '').replace(' ', 'T') === publishedAt && (previousChannel.url || '') === plan.url) {
        plan.accountIdentity = previousChannel.accountIdentity
        if (previousChannel.receiptEvidence) plan.receiptEvidence = previousChannel.receiptEvidence
      }
      if (platform.id === 'stickers') plan.stickerRevision = randomUUID()
      if (publishedAt && status !== 'approved') plan.publishedAt = publishedAt.replace('T', ' ')
      const { finished } = transaction(() => {
        if (timed) {
          const manualTakeover = { at: messageTime(), status, scheduledAt, publishedAt, account }
          plan.manualTaskId = timed.id
          if (platform.id === 'wechat') plan.contentType = 'video'
          saveTaskUpdate(timed, 'cancelled', { message: `已手动接管，停止本地自动跟进 · ${states[status]}` }, null, false, { manualTakeover })
        }
        if(syncable) {
          const old=db.prepare('SELECT payload FROM plans WHERE work_id=? AND platform=?').get(work.id,platform.id)
          if (status==='booked' && !plan.publicationSync) {plan.source='manual';plan.verified=false}
          publicationSync.auditManual(old && JSON.parse(old.payload),plan)
        }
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
      if (timed) runner.schedule()
      for (const item of finished) {
        runner.cancel(item.id)
        cleanupTaskSpaces({ spaceId: item.spaceId, receiptTask: item.id })
      }
      return response(res, 200, catalogPayload())
    }
    return response(res, 404, { error: '找不到这个页面。' })
  } catch (error) {
    if (!res.headersSent && error.message === 'storage_locked') return response(res,409,{error:'工程正在清理制作缓存，请稍后重试。'})
    console.error(error)
    if (!res.headersSent) response(res, 500, { error: '无法读取工作区或保存记录。请查看启动窗口。' })
    else res.destroy()
  }
})
process.on('exit', () => { trafficSync.stop(); stickerSync.stop(); runner.stop(); workReviews.stop(); void botRuntimes?.dispose(); forgetControl() })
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
  abandonToolTurns('工作台已重启，上次未完成的工具请求已停止。')
  if (!botEnabled('pi-local')) runner.pause()
  runner.start()
  refreshMessages()
  stickerSync.start()
  trafficSync.start()
  publicationSync.start()
  workMonitor.start()
  const address = `http://${host}:${server.address().port}`
  console.log(`洞察  ${address}`)
  if (process.argv.includes('--open') && process.platform === 'win32') {
    execFile('rundll32.exe', ['url.dll,FileProtocolHandler', address], error => {
      if (error) console.error(`请在浏览器中打开 ${address}`)
    })
  }
})
