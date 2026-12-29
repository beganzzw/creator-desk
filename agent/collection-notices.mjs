import { liveStates, platforms, states } from '../catalog.mjs'
import { readerReason } from '../scripts/traffic-reader-errors.mjs'

const names = new Map(platforms.map(p => [p.id, p.name]))
const key = (...parts) => JSON.stringify(parts)
const label = (platform, account) => [names.get(platform) || platform, account].filter(Boolean).join(' · ')

// Traffic timestamps are Beijing local with milliseconds. Plans also accept datetime-local minutes.
function localTime(value) {
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)(:\d\d)?(?:\.\d+)?$/.exec(value ?? '')
  return match && `${match[1]} ${match[2]}${match[3] || ':00'}`
}

const conflicts = new Map([
  ['account_mismatch', '平台账号与采集账号不符。'],
  ['account_changed', '平台登录账号已切换。'],
  ['profile_mismatch', '登录环境与任务绑定不符。'],
  ['work_owner_mismatch', '作品归属与当前账号不符。'],
])

// Older tasks can contain raw reader diagnostics. The detail also keys failures without a reason.
function trafficDetail(message, title) {
  if (typeof message !== 'string' || message.length > 240 || /令牌|密钥|密码|口令/.test(message)) return title
  if (/\p{Script=Han}/u.test(message) && /^(?:[\p{Script=Han}\d ，。、：；！？（）“”《》]|\bID\b)+$/u.test(message)) return message
  const code = /^读取失败（([a-z_]+)）。$/.exec(message)?.[1] ?? message
  return readerReason(code) === code ? message : title
}

function trafficNotices(traffic, now) {
  const notices = new Map()
  function login(platform, account, time) {
    const id = 'traffic:login:' + key(platform, account)
    const at = localTime(time)
    const previous = notices.get(id)
    if (previous && (!at || previous.at >= at)) return
    notices.set(id, { id, key: 'login_required', title: '采集需要登录', category: '数据采集', platform,
      pending: true, at: at || now, summary: `${label(platform, account)} 需要登录后继续采集。`,
      action: '查看采集', target: { kind: 'traffic' }, preference: 'attention' })
  }

  // task is a focus pointer when a batch exists. lastAutomaticBatch is historical.
  const current = traffic.batch?.entries ?? (traffic.task ? [{ status: traffic.status, message: traffic.message, ...traffic.task }] : [])
  const waiting = traffic.waitingBatch?.entries ?? (traffic.waitingTask ? [traffic.waitingTask] : [])
  for (const task of [...current, ...waiting]) {
    const { platform, account, status, mode = 'works', report } = task
    const done = status === 'done'
    if (!done && status !== 'failed' && status !== 'awaiting_login') continue
    // Successful retries retain lastFailure. Only a current reader result can establish a conflict.
    const rawReason = done ? report?.followerError : task.lastFailure?.reason
    const reason = rawReason && readerReason(rawReason) === rawReason ? rawReason : undefined
    const time = task.updatedAt || (!done && task.lastFailure?.at) || task.startedAt
    if (status === 'awaiting_login' || reason === 'login_required') {
      login(platform, account, time)
      continue
    }
    const subject = label(platform, account)
    const at = localTime(time) || now
    if (conflicts.has(reason)) {
      const id = 'account:' + key(platform, account)
      notices.set(id, { id, key: reason, title: '账号异常', category: '账号', platform, pending: true, at,
        summary: `${subject} ${conflicts.get(reason)}`, action: '查看账号', target: { kind: 'accounts' }, preference: 'attention' })
      continue
    }
    const id = 'traffic:' + key(platform, account, mode)
    const title = done ? '数据采集完成' : '数据采集失败'
    const detail = trafficDetail(task.message || (!done && task.lastFailure?.message), title)
    const warning = done && reason ? '粉丝数据未能核实。' : ''
    notices.set(id, { id, key: done ? key(status, task.id || time, reason) : key(status, reason || detail),
      title, category: '数据采集', platform, pending: !done, at, summary: `${subject} ${detail}${warning}`,
      action: done ? '查看数据' : '查看采集', target: { kind: 'traffic' }, preference: done ? 'collection' : 'failure' })
  }
  // Login blocks survive replacement of the task and can appear on many works and the inventory.
  for (const row of traffic.schedule ?? []) {
    if (row.needsLogin === true) login(row.platform, row.account, row.lastAttemptAt)
  }
  for (const row of traffic.accounts ?? []) {
    if (row.schedule?.needsLogin === true) login(row.platform, row.account, row.schedule.lastAttemptAt)
  }
  return [...notices.values()]
}

function workNotices(db, now, eligible = []) {
  // Scanned works need not have a manual works row.
  const titles = new Map(eligible.map(item => [item.workId, item.title]))
  const rows = db.prepare(`SELECT p.work_id, p.platform, p.payload, w.title,
      json_extract(t.result_json, '$.receipt.status') AS receipt_status,
      json_extract(t.result_json, '$.receipt.submittedAt') AS receipt_time
    FROM plans p LEFT JOIN works w ON w.id = p.work_id
    LEFT JOIN agent_tasks t ON t.work_id = p.work_id AND t.platform = p.platform
      AND t.status = 'done' AND json_valid(t.result_json)
      AND json_extract(t.result_json, '$.receipt.status') = json_extract(p.payload, '$.status')
    WHERE p.platform <> 'stickers' AND json_valid(p.payload)
    ORDER BY p.work_id, p.platform`).all()
  const notices = []
  for (const group of Map.groupBy(rows, row => key(row.work_id, row.platform)).values()) {
    const { work_id: workId, platform, payload, title } = group[0]
    const plan = JSON.parse(payload)
    const status = plan?.status
    if (!Object.hasOwn(states, status) || plan.imageTaskId) continue
    const published = liveStates.includes(status)
    const recorded = localTime(published ? plan.publishedAt || plan.submittedAt : plan.submittedAt)
    if (group.some(row => row.receipt_status && (!recorded || !row.receipt_time || localTime(row.receipt_time) === recorded))) continue
    const scheduled = status === 'planned' && localTime(plan.scheduledAt)
    notices.push({ id: 'work:' + key(workId, platform), key: key(status, scheduled || recorded),
      title: '作品状态变化', category: '作品状态', platform, pending: false, at: recorded || now,
      summary: `《${title || titles.get(workId) || workId}》在${names.get(platform) || platform}${states[status]}${scheduled ? `（${scheduled}）` : ''}。`,
      action: '查看作品', target: { kind: 'work', workId }, preference: published ? 'published' : status === 'prepared' ? 'ready' : 'none' })
  }
  return notices
}

function stickerNotices({ status, report, login, message }, now) {
  // These early exits in sticker-sync.finish keep the previous run's report.
  if (status === 'failed' && /^(上次核对已中断|未能读取微信表情平台)/.test(message)) report = null
  const needsLogin = status === 'awaiting_login' || (status === 'failed' && report?.loginRequired === true)
  const unmatched = report?.unmatchedTitles ?? []
  if (!needsLogin && status !== 'failed' && !(status === 'done' && (report?.unbound || unmatched.length))) return []
  const title = needsLogin ? '微信表情同步需要登录' : '微信表情同步异常'
  // lastCheckedAt is the last successful album check, possibly from an earlier run.
  return [{ id: 'stickers:sync', key: needsLogin ? key('login', login?.account) :
    key(status, report?.errors, report?.partial, report?.unbound, [...unmatched].sort(), !report && message),
    title, category: '微信表情', platform: 'stickers', pending: true, at: now, summary: message || title,
    action: '查看表情', target: { kind: 'stickers' }, preference: needsLogin || status === 'done' ? 'attention' : 'failure' }]
}

export function collectionNotices(db, now, traffic, stickers) {
  const albums = traffic?.stickerTraffic ? trafficNotices(traffic.stickerTraffic, now) : []
  return [...trafficNotices(traffic ?? {}, now), ...albums, ...workNotices(db, now, traffic?.eligible), ...stickerNotices(stickers ?? {}, now)]
}
