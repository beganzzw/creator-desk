export const scheduleLabels = {
  requested: '等待上传', preparing: '准备上传', uploading: '作品上传中', setting: '设置平台定时中',
  login: '待你登录', manualCheck: '待人工核实', inspectUpload: '待确认上传', inspectImages: '待核对图片组', adjust: '待调整定时',
  resumePage: '核对原页中', resumeQueue: '等待继续原页', verifyTime: '待核对预约',
  filled: '待你确认预约', confirmed: '已预约', due: '待核对发布结果', checking: '正在核对发布结果',
}

function displayPhase(task, state, due) {
  const r = task.result
  if (state === 'confirmed') return due ? (task.receiptChecking ? 'checking' : 'due') : 'confirmed'
  if (task.status === 'awaiting_login') {
    if (r.backgroundCheck?.outcome === 'login') return 'login'
    if (r.waitReason === 'schedule') return 'adjust'
    if (r.waitReason === 'images') return 'inspectImages'
    if (r.waitReason === 'upload' || task.awaitingUpload) return 'inspectUpload'
    if (!r.waitReason && r.sessionVerifiedAt && (r.pageCheckpoint || r.checkpoint)) return 'manualCheck'
    return 'login'
  }
  if (state === 'filled') return 'filled'
  const resume = r.resumeAfterLogin || r.resumeFromPage || r.resumeFromCheckpoint || r.recoveryDraftOnly
  if (task.status === 'queued') return resume ? 'resumeQueue' : 'requested'
  if (task.status !== 'running') return 'verifyTime'
  if (r.schedulePhase === 'setting' || r.schedulePhase === 'uploading') return r.schedulePhase
  return resume ? 'resumePage' : 'preparing'
}

export const scheduleCaption = schedule => `${schedule.label} · ${Number(schedule.at.slice(5, 7))}月${Number(schedule.at.slice(8, 10))}日 ${schedule.at.slice(11)}`

export function taskSchedule(task, now = Date.now()) {
  const schedule = task.result?.schedule
  if (!schedule || ['cancelled', 'failed'].includes(task.status) || ['published', 'listed'].includes(task.result.receipt?.status)) return null
  const { at, state } = schedule
  if (!['requested', 'filled', 'confirmed'].includes(state) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) return null
  const date = new Date(`${at}Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== at) return null
  const deadline = Date.parse(`${at}+08:00`)
  const status = displayPhase(task, state, now >= deadline)
  return { ...schedule, deadline, status, label: scheduleLabels[status] }
}

// One timer per catalog, even when many cards and dialogs share it.
export function scheduleStore(tasks, bookings = []) {
  const listeners = new Set()
  let snapshot, timer
  function read() {
    const now = Date.now()
    if (snapshot && now < snapshot.next) return snapshot
    const byTask = new Map(), byWork = new Map()
    let next = Infinity
    for (const task of tasks) {
      const schedule = taskSchedule(task, now)
      if (!schedule) continue
      byTask.set(task, schedule)
      if (schedule.status === 'confirmed') next = Math.min(next, schedule.deadline)
      if (!task.workId || !task.platform) continue
      if (!byWork.has(task.workId)) byWork.set(task.workId, new Map())
      const platforms = byWork.get(task.workId)
      const previous = platforms.get(task.platform)
      const updated = Date.parse((task.updatedAt || task.createdAt || '').replace(' ', 'T')) || 0
      if (!previous || updated > previous.updated) platforms.set(task.platform, { ...schedule, updated })
    }
    for (const { workId, id, at, deadline, label } of bookings) {
      if (!byWork.has(workId)) byWork.set(workId, new Map())
      const platforms = byWork.get(workId)
      if (platforms.has(id)) continue
      const due = now >= deadline
      if (deadline > now) next = Math.min(next, deadline)
      platforms.set(id, { at, status: due ? 'due' : 'booked', label: due ? '到期待核对' : label })
    }
    snapshot = { byTask, byWork, next }
    return snapshot
  }
  function arm() {
    const { next } = read()
    if (Number.isFinite(next)) timer = setTimeout(() => {
      arm()
      for (const listener of listeners) listener()
    }, Math.min(2147483647, Math.max(0, next - Date.now())))
  }
  function subscribe(listener) {
    listeners.add(listener)
    if (listeners.size === 1) arm()
    return () => {
      listeners.delete(listener)
      if (!listeners.size) clearTimeout(timer)
    }
  }
  return { read, subscribe }
}
