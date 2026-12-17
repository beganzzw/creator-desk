import { taskSchedule } from '../ui/publish-schedule.mjs'

// Project only fields needed for display. In particular, keep conversation
// history, image data and the body of prepared materials inside SQLite.
const fields = {
  dispatchBatch: 'dispatchBatch', schedule: 'schedule', schedulePhase: 'schedulePhase', waitReason: 'waitReason',
  sessionVerifiedAt: 'sessionVerifiedAt', pageCheckpoint: 'pageCheckpoint', checkpoint: 'checkpoint',
  resumeAfterLogin: 'resumeAfterLogin', resumeFromPage: 'resumeFromPage', resumeFromCheckpoint: 'resumeFromCheckpoint',
  recoveryDraftOnly: 'recoveryDraftOnly', manualPublished: 'manualPublished', receiptRecovery: 'receiptRecovery',
  lookupOrigin: 'lookupOrigin', receiptImmediate: 'receiptImmediate', receiptNextCheckAt: 'receiptNextCheckAt',
  outcome: 'receiptChecks[#-1].outcome', reason: 'receiptChecks[#-1].reason', receiptStatus: 'receipt.status',
  backgroundOutcome: 'backgroundCheck.outcome',
  preparedTitle: 'preparedMaterials.title', receiptTitle: 'receiptMaterials.title', retryOf: 'retryOf',
}
const paths = Object.values(fields).map(path => `'$.${path}'`).join(',')
const names = Object.keys(fields)

// The server uses insertion order for retries. A later chat update on the old
// task must not revive it, even when the replacement has been cancelled.
const tasks = `
  WITH latest AS (SELECT max(rowid) AS n, max(rowid) FILTER (WHERE status='done') AS finished
    FROM agent_tasks GROUP BY work_id, platform)
  SELECT t.id, t.work_id, t.platform, t.mode, t.status, t.created_at, t.updated_at,
    w.title, CASE WHEN json_valid(p.payload) THEN json_extract(p.payload,'$.status') END AS plan,
    CASE WHEN t.status <> 'done' AND json_valid(t.result_json) THEN json_extract(t.result_json,${paths}) END AS result,
    CASE WHEN json_valid(d.result_json) THEN
      json_extract(d.result_json,'$.receipt.status','$.preparedMaterials.title','$.schedule.at') END AS completion
  FROM latest JOIN agent_tasks t ON t.rowid=latest.n
  LEFT JOIN works w ON w.id=t.work_id
  LEFT JOIN plans p ON p.work_id=t.work_id AND p.platform=t.platform
  LEFT JOIN agent_tasks d ON d.rowid=latest.finished AND (t.status='done' OR p.payload IS NULL)
  WHERE t.status <> 'cancelled'`

// Never select packet bodies, report prose, drafts or model traces. Only the
// latest review per work can generate a new failure or a report notification.
const reviews = `
  SELECT r.id,r.work_id,r.status,r.updated_at, r.report <> '' AS has_report,
    coalesce(w.title, CASE WHEN json_valid(r.packet_json) THEN json_extract(r.packet_json,'$.work.title') END) AS title
  FROM (SELECT max(rowid) AS n FROM work_reviews GROUP BY work_id) latest
  JOIN work_reviews r ON r.rowid=latest.n LEFT JOIN works w ON w.id=r.work_id
  WHERE r.status <> 'cancelled'`

const handoffs = `
  SELECT h.id,h.work_id,h.platform,h.bot_id,h.status,h.lease_until,h.updated_at,
    w.title, CASE WHEN json_valid(h.packet) THEN
      json_extract(h.packet,'$.sourceHandoffId','$.botProfile.resultType','$.work.title') END AS context,
    CASE WHEN json_valid(r.report_json) THEN json_extract(r.report_json,'$.type','$.items') END AS report,
    r.review_json
  FROM bot_handoffs h LEFT JOIN handoff_reports r ON r.handoff_id=h.id
  LEFT JOIN works w ON w.id=h.work_id
  WHERE h.status <> 'cancelled' ORDER BY h.rowid DESC`

function parse(text) {
  try { return JSON.parse(text) } catch { return null }
}

function beijing(value) {
  if (!/(Z|[+-]\d\d:\d\d)$/.test(value)) return value.replace('T', ' ').slice(0, 19)
  return new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
}

function state(key, summary, preference = 'none', pending = false) {
  return { key, summary, preference, pending, ...(preference === 'none' && { notify: false }) }
}

const attention = (key, summary) => state(key, summary, 'attention', true)
const failure = summary => state('failed', summary, 'failure', true)
const live = status => status === 'published' || status === 'listed'
const waitLabels = new Map([['upload', '待确认上传结果'], ['images', '待核对图片组'], ['schedule', '待调整定时']])

const backgroundLabels = new Map([
  ['published', '发现发布候选作品，待核实公开页回执'], ['scheduled', '发现预约候选记录，待核实预约时间'],
  ['pending', '发现待审核记录，等待审核结果'], ['draft', '发现草稿，待核实原页面'],
  ['uploaded', '发现上传素材，待核实作品状态'], ['unknown', '未能确认作品状态'], ['unavailable', '暂时无法读取后台'],
])

// A survey updates the existing task. Only actionable blockers raise an alert.
function backgroundState(outcome, manual) {
  if (outcome === 'login') return attention('wait:login', '后台核对需要登录平台')
  if (outcome === 'mismatch') return attention('survey:mismatch', '后台核对发现冲突，待核实账号和作品')
  const label = backgroundLabels.get(outcome)
  if (label) return state(`survey:${outcome}`, `后台核对：${label}`, 'none', manual)
}

function publishState(row, r, now) {
  const { status, mode, plan } = row
  const receipt = row.receipt || r.receiptStatus
  if (status === 'done') {
    if (live(receipt)) return state(receipt, receipt === 'listed' ? '已登记上架回执' : '已登记发布回执', 'published')
    if (receipt === 'queued' && !live(plan)) return state('submitted', '已提交，待平台审核')
    return
  }
  // A separate registration closes the channel, but is not this task's receipt.
  if (live(plan) || live(receipt) || ['skipped', 'queued', 'review', 'approved', 'uploaded'].includes(plan)) return
  if (status === 'failed') return failure(mode === 'receipt' ? '回执核对失败' : '发布任务失败，待处理')

  if (!row.result) return attention('invalid', '任务记录异常，待核实当前状态')
  const schedule = taskSchedule({ status, result: r }, now)
  const time = schedule?.at.replace('T', ' ')
  if (status === 'awaiting_login') {
    const reason = waitLabels.has(r.waitReason) ? r.waitReason :
      !r.waitReason && r.sessionVerifiedAt && (r.pageCheckpoint || r.checkpoint) ? 'manual' : 'login'
    const survey = backgroundState(r.backgroundOutcome, true)
    if (survey) return time ? { ...survey, summary: `${survey.summary}，定时目标 ${time}` } : survey
    const label = waitLabels.get(reason) || (reason === 'manual' ? '待人工核实原页面' : '待登录平台')
    return attention(`wait:${reason}`, time ? `${label}，定时目标 ${time}` : label)
  }
  if (status === 'queued' || status === 'running') {
    if (schedule) return state(`${schedule.status}:${time}`, `${schedule.label}，定时目标 ${time}`)
    return state(status, status === 'queued' ? '等待接单' : '正在准备发布')
  }
  if (status !== 'awaiting_user') return
  if (schedule?.status === 'confirmed') return state(`confirmed:${time}`, `平台已确认预约 ${time}`, 'ready')
  const reason = r.reason || r.outcome
  if (r.receiptNextCheckAt === -1) return attention('paused', '回执核对已暂停')
  if (reason === 'login') return attention('receipt:login', '核对回执需要登录平台')
  if (['account_mismatch', 'account_verification_failed', 'target_account_conflict', 'target_account_missing'].includes(reason)) {
    return attention('receipt:account', '回执账号待核实')
  }
  const survey = backgroundState(r.backgroundOutcome, false)
  if (survey?.pending) return survey
  if (schedule && now >= schedule.deadline) {
    const summary = `已到定时时间 ${time}，待核对发布结果`
    return { ...attention(`due:${time}`, survey ? `${summary} · ${survey.summary}` : summary), at: `${time}:00` }
  }
  if (survey) return survey
  if (mode === 'receipt' || r.manualPublished || r.receiptRecovery || r.lookupOrigin || r.receiptImmediate) {
    return state('verify', time ? `待核对平台预约 ${time}` : '待核对发布回执')
  }
  if (r.schedule && schedule?.status !== 'filled') return attention('verifyTime', '待核对预约时间和平台状态')
  // A single POST either schedules every selected platform or none. Retries
  // are separate single-task requests, even if they land in the same second.
  return { ...state(time ? `filled:${time}` : 'ready', time ? `已填好，待确认预约 ${time}` : '已填好，待确认发布', 'ready', true),
    ...(!r.retryOf && { batch: `${row.work_id}:${r.dispatchBatch || row.created_at}:${time ? 'scheduled' : 'prepare'}` }) }
}

function handoffState(row, category, now) {
  const { status, type } = row
  if (status === 'manual') return attention('manual', '人工交接待回填结果')
  if (status === 'failed') return failure(`${category}失败，待处理`)
  if (status === 'queued' || (status === 'running' && row.lease_until <= now)) return state('queued', `${category}等待接单`)
  if (status === 'running') return state('running', `${category}进行中`)
  if (status !== 'done') return
  if (type === 'media-quality') {
    if (!row.review_json) return attention('awaiting_review', '质检报告已返回，待人工验收')
    const review = parse(row.review_json)
    if (review?.decision === 'rejected') return { ...state('rejected', '质检报告已退回', 'failure'), at: beijing(review.at || row.updated_at) }
    return
  }
  if (type === 'media-repair') {
    const { items } = row
    if (Array.isArray(items) && items.some(item => item?.status === 'failed')) return failure('修复报告中有失败项')
    if (Array.isArray(items) && items.some(item => item?.status === 'manual')) return attention('manual_repair', '修复报告中有待人工处理项')
    return state('report', '修复报告已返回', 'ready')
  }
  return state('done', '交接已完成', 'ready')
}

export function publishNotices(db, now) {
  const clock = Date.parse(now.replace(' ', 'T') + '+08:00')
  const notices = [], titles = new Map()
  function add(row, kind, category, action, current) {
    if (row.title) titles.set(row.work_id, row.title)
    if (!current) return
    const { id, work_id: workId, platform } = row
    notices.push({ id: `${kind}:${id}`, title: row.title, category, ...(platform && { platform }),
      at: beijing(row.updated_at), action, target: { kind, id, workId }, ...current })
  }

  for (const row of db.prepare(reviews).all()) {
    const current = row.status === 'running' ? state('running', '正在复盘作品') :
      row.status === 'failed' ? failure('作品复盘失败') : row.has_report ? state('done', '复盘报告已生成', 'ready') : null
    add(row, 'review', '复盘', row.has_report ? '查看报告' : '查看复盘', current)
  }
  const linked = new Set(), retried = new Set()
  for (const row of db.prepare(handoffs).all()) {
    const [source, expected, title] = parse(row.context) || []
    const [reportType, items] = parse(row.report) || []
    row.title ||= title
    row.type = reportType
    row.items = items
    const type = reportType || expected
    const category = type === 'media-quality' || row.bot_id === 'local-quality' ? '质检' :
      type === 'media-repair' || row.bot_id === 'local-repair' ? '修复' : '交接'
    if (source) linked.add(source)
    const group = JSON.stringify([row.work_id, row.platform, row.bot_id])
    const current = handoffState(row, category, clock)
    if (linked.has(row.id) || (current?.preference === 'failure' && row.bot_id && retried.has(group))) continue
    retried.add(group)
    add(row, 'handoff', category, row.type ? '查看报告' : '查看交接', current)
  }
  const materials = new Map()
  for (const row of db.prepare(tasks).all()) {
    const values = parse(row.result)
    const r = values ? Object.fromEntries(names.map((name, i) => [name, values[i]])) : {}
    const [receipt, preparedTitle, scheduledAt] = parse(row.completion) || []
    row.receipt = receipt
    const title = preparedTitle || r.preparedTitle || r.receiptTitle
    if (typeof title === 'string' && title.trim()) materials.set(row.work_id, title)
    const category = r.schedule || scheduledAt ? '定时发布' : row.mode === 'receipt' ? '回执核对' : '发布'
    add(row, 'publish', category, '查看任务', publishState(row, r, clock))
  }
  for (const item of notices) {
    const { workId } = item.target
    item.title ||= titles.get(workId) || materials.get(workId) || workId
  }
  return notices
}
