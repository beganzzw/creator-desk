#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { validAccountIdentity, validAccountText } from './account-identity.mjs'
import { basePlatform, beijingMinute, channelsHandoffProblem, nonempty, preflight } from './preflight.mjs'

const base = (process.env.CREATOR_DESK_URL ?? 'http://127.0.0.1:8789').replace(/\/$/, '')

function parseArgs(argv) {
  const positionals = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) flags[key] = true
      else { flags[key] = next; i++ }
    } else {
      positionals.push(token)
    }
  }
  return { command: positionals[0] ?? 'help', rest: positionals.slice(1), flags }
}

async function request(path, body) {
  const res = await fetch(`${base}${path}`, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(process.env.CREATOR_DESK_RUN_TOKEN ? { 'x-desk-run': process.env.CREATOR_DESK_RUN_TOKEN } : {}) },
    body: JSON.stringify(body),
  } : { redirect: 'error' })
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${data?.error ?? res.statusText}`)
  if (!data) throw new Error('工作台未返回有效的 JSON。')
  return data
}

async function api(path, body) {
  try { return await request(path, body) } catch (err) { reject(err.message) }
}

async function readTask(id) {
  if (!nonempty(id) || id === '.' || id === '..') throw new Error('请提供有效的任务 ID。')
  const { task } = await request('/api/agent/tasks/' + encodeURIComponent(id))
  if (task?.id !== id || !nonempty(task.platform) || !nonempty(task.status)) throw new Error('工作台返回的任务 ID 不符或缺少平台、状态。')
  return task
}

function printTasks(tasks) {
  if (!tasks.length) {
    console.log('队列为空。')
    return
  }
  for (const t of tasks) {
    const title = t.details?.work?.title ?? t.workId
    const plat = t.details?.platform?.name ?? t.platform
    console.log(`[${t.id}] ${t.statusLabel} | ${plat} | ${title}`)
    if (t.note) console.log(`    备注: ${t.note}`)
    if (t.result?.message) console.log(`    进展: ${t.result.message}`)
  }
}

const { command, rest, flags } = parseArgs(process.argv.slice(2))

function preflightFailure(code, message) {
  console.log(JSON.stringify({ ok: false, taskId: rest[0] ?? null, next: 'stop', errors: [{ code, message }], warnings: [] }, null, 2))
  process.exitCode = 1
}

function reject(message) {
  console.error(message)
  process.exit(1)
}

function checkPreparation(task, phase) {
  const report = preflight(task, { phase })
  if (!report.ok) reject(JSON.stringify(report, null, 2))
  for (const warning of report.warnings) console.error(`${warning.field} ${warning.message}`)
  return report
}

function imageFile(flag) {
  if (!nonempty(flags[flag])) reject(`--${flag} 须提供 JSON 文件路径。`)
  try {
    const value = JSON.parse(readFileSync(flags[flag], 'utf8').replace(/^\uFEFF/, ''))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch { /* Do not print proof contents on parse errors. */ }
  reject(`--${flag} 无法读取有效的 JSON 对象。`)
}

function receiptIdentity() {
  const { 'native-type': nativeType, 'native-id': nativeId, 'profile-id': profileId } = flags
  if ([nativeType, nativeId, profileId].every(value => value == null)) return
  // Check format locally. The desk also compares all three values to the task's frozen binding.
  if (!nonempty(nativeType) || !validAccountIdentity(nativeType.split('.')[0], { nativeType, nativeId }) ||
      !validAccountText(profileId)) {
    reject('回执须同时传入有效的 --native-type、--native-id 和 --profile-id，原生账号 ID 须符合对应平台格式。')
  }
  return { nativeType, nativeId, profileId }
}

function checkContent(value) {
  const { platform, contentType, nativeType, accountIdentity } = value
  if (!['image_set','article'].includes(contentType) || !nonempty(platform) || !nonempty(nativeType) ||
      !nativeType.startsWith(platform + '.') || !validAccountIdentity(platform, accountIdentity) ||
      !validAccountText(accountIdentity.profileId)) reject('非视频证据的平台、原生类型或账号身份缺失或格式不符。')
}

function readImageReadback() {
  const file = imageFile('image-readback')
  const { materialKey, title, body, orderedHashes, declaration, platformWorkId, platform, contentType, nativeType, accountIdentity } = file
  if (platform != null || contentType != null || nativeType != null || accountIdentity != null) checkContent(file)
  if (![materialKey, title, body].every(nonempty) || !Array.isArray(orderedHashes) || (!orderedHashes.length && contentType !== 'article') ||
      !orderedHashes.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/i.test(hash)) || !nonempty(declaration) || declaration.length > 200 ||
      (platformWorkId !== undefined && !nonempty(platformWorkId))) reject('图片回读须包含素材指纹、标题、正文、按序原图 SHA-256 和声明。')
  return { materialKey, title, body, orderedHashes, declaration, platformWorkId, platform, contentType, nativeType, accountIdentity }
}

function readImageProof() {
  const { platformWorkId, imageProof, contentType = imageProof?.contentType ?? 'image_set' } = imageFile('image-proof')
  if (!nonempty(platformWorkId) || !imageProof || typeof imageProof !== 'object' || Array.isArray(imageProof) || !Object.keys(imageProof).length ||
      flags.status !== 'published' || !beijingMinute(flags.time) ||
      ![flags.account, flags.message, flags['native-type'], flags['native-id'], flags['profile-id']].every(nonempty)) {
    reject('图片回执须提供 platformWorkId、imageProof、published、实际北京时间、账号、核对依据及原生身份和环境。')
  }
  if (contentType !== 'image_set' || imageProof.contentType != null || imageProof.platform != null) {
    checkContent(imageProof)
    const identity = imageProof.accountIdentity
    if (contentType !== imageProof.contentType || platformWorkId !== imageProof.platformWorkId || imageProof.status !== flags.status ||
        imageProof.submittedAt !== flags.time || imageProof.account !== flags.account || identity.nativeId !== flags['native-id'] ||
        identity.nativeType !== flags['native-type'] || identity.profileId !== flags['profile-id']) reject('回执与采证的类型、账号、环境、作品或时间不一致。')
  }
  return { contentType, platformWorkId, imageProof }
}

const videoProof = flags['content-type'] != null || flags['work-id'] != null
if (command !== 'preflight') {
  if (flags['image-readback'] != null && command !== 'await-user') reject('--image-readback 仅适用于 await-user。')
  if (flags['image-proof'] != null && command !== 'complete') reject('--image-proof 仅适用于 complete。')
  if (videoProof && (command !== 'complete' || flags['content-type'] !== 'video' || !nonempty(flags['work-id']) ||
      !/^[\w:-]{1,128}$/.test(flags['work-id']) || flags['image-proof'] != null)) {
    reject('complete 须成对传入 --content-type video --work-id <原生作品ID>，不能与 --image-proof 混用。')
  }
}

const phase = process.env.CREATOR_DESK_PHASE
const receiptPhase = phase === 'receipt'
const phaseCommands = receiptPhase ? ['show', 'preflight', 'confirm-schedule', 'complete'] : ['show', 'preflight', 'schedule-phase', 'checkpoint', 'checkpoint-page', 'await-login', 'await-user', 'fail']
const assigned = process.env.CREATOR_DESK_TASK
if (assigned && (!phaseCommands.includes(command) || rest[0] !== assigned)) {
  const message = '当前自动会话只可在本次分配的任务和执行阶段内操作。'
  if (command !== 'preflight') reject(message)
  preflightFailure('wrong_task', message)
} else if (command === 'preflight') {
  if (rest.length !== 1 || Object.keys(flags).some(key => key !== 'json')) {
    preflightFailure('usage', '用法: desk_queue.mjs preflight <taskId>')
  } else if (phase && !['prepare', 'preparation', 'receipt'].includes(phase)) {
    preflightFailure('wrong_phase', '当前阶段不能预检发布任务。')
  } else {
    try {
      const task = await readTask(rest[0])
      const report = preflight(task, { phase: phase || (assigned ? 'prepare' : undefined) })
      console.log(JSON.stringify(report, null, 2))
      if (!report.ok) process.exitCode = 1
    } catch (err) { preflightFailure('task_unavailable', err.message) }
  }
} else if (command === 'list') {
  const query = new URLSearchParams()
  if (flags.active) query.set('active', '1')
  if (typeof flags.status === 'string') query.set('status', flags.status)
  const qs = query.toString() ? `?${query}` : ''
  const data = await api(`/api/agent/tasks${qs}`)
  if (flags.json) console.log(JSON.stringify(data.tasks, null, 2))
  else printTasks(data.tasks)
} else if (command === 'show') {
  const id = rest[0]
  if (!id) { console.error('用法: desk_queue.mjs show <taskId>'); process.exit(1) }
  const data = await api('/api/agent/tasks/' + encodeURIComponent(id))
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'accounts') {
  const data = await api('/api/accounts')
  const bindings = (data.bindings ?? []).filter(binding => !flags.platform || binding.platform === basePlatform(flags.platform))
  if (flags.json) console.log(JSON.stringify(bindings, null, 2))
  else for (const binding of bindings) console.log(binding.platform + ' | ' + binding.account + ' | ' + binding.profileName + ' | ' + binding.id + ' | revision ' + binding.revision)
} else if (command === 'enqueue') {
  const workId = flags.work
  const platforms = typeof flags.platforms === 'string' ? flags.platforms.split(',').map(s => s.trim()).filter(Boolean) : []
  if (!workId || !platforms.length) {
    console.error('用法: desk_queue.mjs enqueue --work <workId> --platforms <p1,p2> [--note "..."]')
    process.exit(1)
  }
  const accounts = {}
  if (flags.accounts != null) {
    if (typeof flags.accounts !== 'string') { console.error('--accounts 须填写 platform=bindingId，多个目标用逗号分隔。'); process.exit(1) }
    const registry = await api('/api/accounts')
    for (const choice of flags.accounts.split(',')) {
      const [platform, id, extra] = choice.split('=')
      const binding = registry.bindings?.find(row => row.platform === basePlatform(platform) && row.id === id)
      if (extra !== undefined || !platforms.includes(platform) || !binding || accounts[platform]) { console.error('目标账号无效或重复，请先运行 accounts --json 核对。'); process.exit(1) }
      accounts[platform] = { id: binding.id, revision: binding.revision }
    }
  }
  const data = await api('/api/agent/tasks', { workId, platforms, ...(Object.keys(accounts).length && { accounts }), note: typeof flags.note === 'string' ? flags.note : '' })
  console.log(JSON.stringify({ created: data.created, skipped: data.skipped }, null, 2))
} else if (command === 'claim') {
  const id = rest[0]
  if (!id) { console.error('用法: desk_queue.mjs claim <taskId> [--message "..."]'); process.exit(1) }
  const report = checkPreparation(await readTask(id).catch(err => reject(err.message)))
  if (report.next !== 'claim') reject(report.next === 'start_bot' ? '请由工作台启动发布 Bot 核实账号环境。' : '只能手动接取待接单任务。')
  const data = await api('/api/agent/tasks/update', {
    id,
    status: 'running',
    message: typeof flags.message === 'string' ? flags.message : 'Agent 已接单，正在准备发布页',
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'checkpoint') {
  const id = rest[0]
  const taskSpaceId = Number(flags.space)
  const { page: pageLabel, channel: channelId, video: videoId } = flags
  if (!id || !Number.isSafeInteger(taskSpaceId) || taskSpaceId < 1 || typeof pageLabel !== 'string' || !/^p\d+$/.test(pageLabel) ||
      typeof channelId !== 'string' || !/^UC[\w-]{22}$/.test(channelId) || (videoId != null && (typeof videoId !== 'string' || !/^[\w-]{11}$/.test(videoId)))) {
    console.error('用法: desk_queue.mjs checkpoint <taskId> --space <空间ID> --page <标签> --channel <Studio频道ID> [--video <作品ID>]')
    process.exit(1)
  }
  const data = await api('/api/agent/tasks/update', { id, checkpoint: { taskSpaceId, pageLabel, channelId, videoId } })
  console.log(JSON.stringify(data.task.result.checkpoint, null, 2))
} else if (command === 'schedule-phase') {
  const [id, schedulePhase] = rest
  if (!id || !['uploading','setting'].includes(schedulePhase) || rest.length !== 2) reject('用法: schedule-phase <taskId> uploading|setting')
  const data = await api('/api/agent/tasks/update', { id, schedulePhase })
  console.log(data.task.statusLabel)
} else if (command === 'checkpoint-page') {
  const id = rest[0], taskSpaceId = Number(flags.space), pageLabel = flags.page
  if (!id || !Number.isSafeInteger(taskSpaceId) || taskSpaceId < 1 || typeof pageLabel !== 'string' || !/^p\d+$/.test(pageLabel)) {
    console.error('用法: desk_queue.mjs checkpoint-page <taskId> --space <空间ID> --page <实际上传页标签>')
    process.exit(1)
  }
  const data = await api('/api/agent/tasks/update', { id, pageCheckpoint: { taskSpaceId, pageLabel } })
  console.log(JSON.stringify(data.task.result.pageCheckpoint, null, 2))
} else if (command === 'await-login') {
  const id = rest[0]
  const space = Number(flags.space)
  const page = typeof flags.page === 'string' && flags.page.trim()
  const message = typeof flags.message === 'string' && flags.message.trim()
  if (flags.reason != null && !['upload', 'schedule', 'images'].includes(flags.reason)) {
    console.error('--reason 仅支持 upload、schedule 或 images。')
    process.exit(1)
  }
  if (['schedule', 'images'].includes(flags.reason) && (!/^p\d+$/.test(page || '') || typeof flags.space !== 'string')) {
    console.error('定时或图片暂停须提供原空间 ID 和原页面标签（如 p1）。')
    process.exit(1)
  }
  if (!id || typeof flags.space !== 'string' || !/^\d+$/.test(flags.space) || !Number.isSafeInteger(space) || space < 1 || !page || !message) {
    console.error('用法: desk_queue.mjs await-login <taskId> [--reason upload|schedule|images] --space <正整数> --page <label> --message "..."')
    process.exit(1)
  }
  const data = await api('/api/agent/tasks/update', {
    id, status: 'awaiting_login', taskSpaceId: space, pageLabel: page, message,
    ...(flags.reason && { waitReason: flags.reason }),
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'await-user') {
  const id = rest[0]
  const imageReadback = flags['image-readback'] == null ? undefined : readImageReadback()
  const readback = flags['schedule-readback']
  if (!id || (readback != null && !beijingMinute(readback)) || (flags.account != null && (!readback || !nonempty(flags.account)))) {
    console.error('用法: desk_queue.mjs await-user <taskId> [--image-readback <JSON文件路径>] [--schedule-readback <北京时间 YYYY-MM-DDTHH:mm> [--account <实读账号>]] [--space <id>] [--page <label>] [--message "..."]')
    process.exit(1)
  }
  // The task, not a caller-provided platform flag, determines the handoff protocol.
  const task = await readTask(id).catch(err => reject(err.message))
  if (task.status !== 'running') reject('只能交还仍在填写中的任务。')
  checkPreparation(task, 'prepare')
  const problem = channelsHandoffProblem(task, flags.message, flags.account)
  if (problem) reject(problem)
  if (readback !== task.result?.schedule?.at) reject('定时回读须与任务的北京时间一致，非定时任务不可提交定时回读。')
  const data = await api('/api/agent/tasks/update', {
    id,
    status: 'awaiting_user',
    imageReadback,
    ...(readback && { scheduleReadback: readback }),
    ...(flags.account && { scheduleAccount: flags.account.trim() }),
    message: typeof flags.message === 'string' ? flags.message : readback ? '已回读平台定时，请核对后手动提交定时' : imageReadback ? '已回读图片顺序、标题、正文与声明，请核对后手动发布' : '已填好成片与文案，请核对封面/声明后手动点「发布」',
    ...(flags.space != null ? { taskSpaceId: Number(flags.space) } : {}),
    ...(typeof flags.page === 'string' ? { pageLabel: flags.page } : {}),
    ...(typeof flags.screenshot === 'string' ? { screenshotPath: flags.screenshot } : {}),
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'confirm-schedule') {
  const id = rest[0]
  const { at, account, evidence, 'video-id': videoId, 'channel-id': channelId } = flags
  const accountIdentity = receiptIdentity()
  if (!id || !beijingMinute(at) || ![account, evidence].every(nonempty) ||
      ((videoId != null || channelId != null) && ![videoId, channelId].every(nonempty))) {
    console.error('用法: desk_queue.mjs confirm-schedule <taskId> --at <北京时间 YYYY-MM-DDTHH:mm> --account <账号> --evidence <平台定时证据> [--native-type <类型> --native-id <账号ID> --profile-id <环境ID>] [--video-id <作品ID> --channel-id <频道ID>]')
    process.exit(1)
  }
  const data = await api('/api/agent/tasks/update', {
    id, status: 'awaiting_user', scheduleConfirmation: {
      at, account: account.trim(), evidence: evidence.trim(),
      ...(accountIdentity && { accountIdentity }),
      ...(videoId && { videoId, channelId }),
    },
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'complete') {
  const id = rest[0]
  if (receiptPhase && (![flags.account, flags.message].every(value => typeof value === 'string' && value.trim()))) {
    console.error('核对回执须填写平台账号 --account 和平台核对依据 --message。')
    process.exit(1)
  }
  const accountIdentity = receiptIdentity()
  if (!id) reject('complete 须提供任务 ID。')
  if (!['published', 'listed', 'queued'].includes(flags.status)) reject('--status 仅支持 published、listed 或 queued。')
  if (!beijingMinute(flags.time)) reject('--time 须为真实有效的北京时间，格式为 YYYY-MM-DDTHH:mm。')
  const data = await api('/api/agent/tasks/update', {
    id,
    status: 'done',
    message: typeof flags.message === 'string' ? flags.message : '已核对平台发布并回写回执',
    receipt: {
      status: flags.status,
      ...(videoProof && { contentType: 'video', platformWorkId: flags['work-id'] }),
      ...(flags['image-proof'] != null && readImageProof()),
      ...(accountIdentity && { accountIdentity }),
      submittedAt: flags.time,
      url: typeof flags.url === 'string' ? flags.url : '',
      account: typeof flags.account === 'string' ? flags.account : '',
    },
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'fail') {
  const id = rest[0]
  if (!id) { console.error('用法: desk_queue.mjs fail <taskId> --message "..."'); process.exit(1) }
  const data = await api('/api/agent/tasks/update', {
    id,
    status: 'failed',
    message: typeof flags.message === 'string' ? flags.message : '执行受阻，请人工核对',
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'cancel') {
  const id = rest[0]
  if (!id) { console.error('用法: desk_queue.mjs cancel <taskId> [--message "..."]'); process.exit(1) }
  const data = await api('/api/agent/tasks/update', {
    id,
    status: 'cancelled',
    message: typeof flags.message === 'string' ? flags.message : '任务已取消',
  })
  console.log(JSON.stringify(data.task, null, 2))
} else {
  console.log(`洞察 Agent 队列 CLI (${base})
用法:
  list [--active] [--status <st>] [--json]
  show <taskId>
  preflight <taskId>  只读检查任务，输出 JSON，退出码 0 表示无阻断，1 表示停止。
  accounts [--platform <id>] [--json]
  enqueue --work <workId> --platforms <p1,p2> [--accounts <platform=bindingId,...>] [--note "..."]
  claim <taskId> [--message "..."]
  checkpoint <taskId> --space <空间ID> --page <标签> --channel <Studio频道ID> [--video <作品ID>]
  schedule-phase <taskId> uploading|setting
  checkpoint-page <taskId> --space <空间ID> --page <实际上传页标签>
  await-login <taskId> [--reason upload|schedule|images] --space <正整数> --page <label> --message "..."
  await-user <taskId> [--image-readback <JSON文件路径>] [--space <id>] [--page <label>] [--screenshot <path>] [--message "..."] [--schedule-readback <北京时间 YYYY-MM-DDTHH:mm> [--account <实读账号>]]
    视频号视频 --message 须以「微信视频号 <账号名> 的发布页已填好。」开头。
    定时任务未绑定账号且无 configuredAccount 和 expectedAccount 时必须传 --account。
  confirm-schedule <taskId> --at <北京时间 YYYY-MM-DDTHH:mm> --account <账号> --evidence <平台定时证据> [--native-type <类型> --native-id <账号ID> --profile-id <环境ID>] [--video-id <作品ID> --channel-id <频道ID>]
  complete <taskId> --status <published|listed|queued> --time <YYYY-MM-DDTHH:mm> [--content-type video --work-id <原生作品ID>] [--url <url>] [--account <acc>] [--message <核对依据>]
    --time 须为有效北京时间。原生身份 --native-type <类型> --native-id <账号ID> --profile-id <环境ID> 须成组提供。
  complete <taskId> --image-proof <JSON文件路径> --status published --time <YYYY-MM-DDTHH:mm> --account <账号> --message <核对依据> --native-type <类型> --native-id <账号ID> --profile-id <环境ID> [--url <url>]
  fail <taskId> --message "..."
  cancel <taskId> [--message "..."]`)
}
