#!/usr/bin/env node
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

async function api(path, body) {
  const res = await fetch(`${base}${path}`, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(process.env.CREATOR_DESK_RUN_TOKEN ? { 'x-desk-run': process.env.CREATOR_DESK_RUN_TOKEN } : {}) },
    body: JSON.stringify(body),
  } : {})
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    console.error(`HTTP ${res.status}: ${data.error ?? res.statusText}`)
    process.exit(1)
  }
  return data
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

const receiptPhase = process.env.CREATOR_DESK_PHASE === 'receipt'
const phaseCommands = receiptPhase ? ['show', 'complete'] : ['show', 'checkpoint', 'checkpoint-page', 'await-login', 'await-user', 'fail']
if (process.env.CREATOR_DESK_TASK && (!phaseCommands.includes(command) || rest[0] !== process.env.CREATOR_DESK_TASK)) {
  console.error('当前自动会话只可在本次分配的任务和执行阶段内操作。')
  process.exit(1)
}

if (command === 'list') {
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
  const bindings = (data.bindings ?? []).filter(binding => !flags.platform || binding.platform === flags.platform)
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
      const binding = registry.bindings?.find(row => row.platform === platform && row.id === id)
      if (extra !== undefined || !platforms.includes(platform) || !binding || accounts[platform]) { console.error('目标账号无效或重复，请先运行 accounts --json 核对。'); process.exit(1) }
      accounts[platform] = { id: binding.id, revision: binding.revision }
    }
  }
  const data = await api('/api/agent/tasks', { workId, platforms, ...(Object.keys(accounts).length && { accounts }), note: typeof flags.note === 'string' ? flags.note : '' })
  console.log(JSON.stringify({ created: data.created, skipped: data.skipped }, null, 2))
} else if (command === 'claim') {
  const id = rest[0]
  if (!id) { console.error('用法: desk_queue.mjs claim <taskId> [--message "..."]'); process.exit(1) }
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
  if (!id || typeof flags.space !== 'string' || !/^\d+$/.test(flags.space) || !Number.isSafeInteger(space) || space < 1 || !page || !message) {
    console.error('用法: desk_queue.mjs await-login <taskId> --space <正整数> --page <label> --message "..."')
    process.exit(1)
  }
  const data = await api('/api/agent/tasks/update', {
    id, status: 'awaiting_login', taskSpaceId: space, pageLabel: page, message,
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'await-user') {
  const id = rest[0]
  if (!id) { console.error('用法: desk_queue.mjs await-user <taskId> [--space <id>] [--page <label>] [--message "..."]'); process.exit(1) }
  const data = await api('/api/agent/tasks/update', {
    id,
    status: 'awaiting_user',
    message: typeof flags.message === 'string' ? flags.message : '已填好成片与文案，请核对封面/声明后手动点「发布」',
    ...(flags.space != null ? { taskSpaceId: Number(flags.space) } : {}),
    ...(typeof flags.page === 'string' ? { pageLabel: flags.page } : {}),
    ...(typeof flags.screenshot === 'string' ? { screenshotPath: flags.screenshot } : {}),
  })
  console.log(JSON.stringify(data.task, null, 2))
} else if (command === 'complete') {
  const id = rest[0]
  if (receiptPhase && (![flags.account, flags.message].every(value => typeof value === 'string' && value.trim()))) {
    console.error('核对回执须填写平台账号 --account 和平台核对依据 --message。')
    process.exit(1)
  }
  if (!id || !flags.status || !flags.time) {
    console.error('用法: desk_queue.mjs complete <taskId> --status <published|listed|queued> --time <YYYY-MM-DDTHH:mm> [--url <url>] [--account <acc>]')
    process.exit(1)
  }
  const data = await api('/api/agent/tasks/update', {
    id,
    status: 'done',
    message: typeof flags.message === 'string' ? flags.message : '已核对平台发布并回写回执',
    receipt: {
      status: flags.status,
      ...(typeof flags['native-type'] === 'string' && typeof flags['native-id'] === 'string' && typeof flags['profile-id'] === 'string' && {
        accountIdentity: { nativeType: flags['native-type'], nativeId: flags['native-id'], profileId: flags['profile-id'] },
      }),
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
  accounts [--platform <id>] [--json]
  enqueue --work <workId> --platforms <p1,p2> [--accounts <platform=bindingId,...>] [--note "..."]
  claim <taskId> [--message "..."]
  checkpoint <taskId> --space <空间ID> --page <标签> --channel <Studio频道ID> [--video <作品ID>]
  checkpoint-page <taskId> --space <空间ID> --page <实际上传页标签>
  await-login <taskId> --space <正整数> --page <label> --message "..."
  await-user <taskId> [--space <id>] [--page <label>] [--screenshot <path>] [--message "..."]
  complete <taskId> --status <published|listed|queued> --time <YYYY-MM-DDTHH:mm> [--url <url>] [--account <acc>] [--message <核对依据>]
  fail <taskId> --message "..."
  cancel <taskId> [--message "..."]`)
}
