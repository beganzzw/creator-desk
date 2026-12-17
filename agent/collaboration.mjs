import { randomUUID } from 'node:crypto'

const labels = { quality: '素材质检', repair: '素材修复', review: '作品复盘', reviewlater: '定时复盘' }
const ended = new Set(['failed', 'cancelled', 'stopped', 'rejected', 'done'])
const published = task => task.status === 'done' && task.result?.receipt?.status === (task.platform === 'stickers' ? 'listed' : 'published')

// server.mjs writes Beijing wall time. The platform's submittedAt can precede verification by days.
function milliseconds(value) {
  if (typeof value !== 'string') return Number(value)
  const iso = value.replace(' ', 'T')
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : `${iso}+08:00`)
}

export function createCollaboration({ db, handoffs, workReviews, catalog, workHandoffPacket,
  runQualityHandoff, runRepairHandoff, botEnabled, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_collaboration (
    task_id TEXT NOT NULL, tool TEXT NOT NULL, work_id TEXT NOT NULL, platform TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE, job_id TEXT, recheck_id TEXT, due INTEGER,
    status TEXT NOT NULL, detail TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(task_id, tool)
  )`)
  const read = db.prepare('SELECT * FROM agent_collaboration WHERE task_id=? AND tool=?')
  const list = db.prepare('SELECT * FROM agent_collaboration WHERE task_id=? ORDER BY rowid')
  const pending = db.prepare(`SELECT * FROM agent_collaboration WHERE status IN ('waiting','scheduled','queued','running','awaiting_review') ORDER BY rowid`)
  const insert = db.prepare(`INSERT OR IGNORE INTO agent_collaboration(task_id,tool,work_id,platform,request_id,status,detail,at)
    VALUES(?,?,?,?,?,'queued',?,?)`)
  const update = db.prepare(`UPDATE agent_collaboration SET job_id=?,recheck_id=?,due=?,status=?,detail=?,at=? WHERE request_id=?`)
  const stamp = () => new Date(milliseconds(now())).toISOString()
  const busy = db.prepare("SELECT 1 FROM bot_handoffs WHERE bot_id=? AND status='running' LIMIT 1")
  const active = new Set()
  let stopped = false, pumping = false

  function save(row, status, detail, changes = {}) {
    if (row.status === status && row.detail === detail && !Object.keys(changes).length) return
    Object.assign(row, changes, { status, detail, at: stamp() })
    update.run(row.job_id, row.recheck_id, row.due, status, detail, row.at, row.request_id)
  }

  function taskFor(row) {
    const task = db.prepare(`SELECT status,platform,updated_at AS updatedAt,result_json FROM agent_tasks
      WHERE id=? AND work_id=? AND platform=?`).get(row.task_id, row.work_id, row.platform)
    return task && { ...task, result: JSON.parse(task.result_json) }
  }

  function review(row, task) {
    if (!row.job_id) {
      if (!task || ['cancelled', 'stopped'].includes(task.status)) return save(row, 'cancelled', '原任务已停止或不存在，未执行复盘。')
      if (!botEnabled('local-review')) return save(row, 'stopped', '复盘 Bot 已停止。')
      if (!published(task)) return save(row, 'waiting', '等待原任务核实发布回执。')
      if (row.tool === 'reviewlater') {
        if (row.due == null) {
          const log = task.result.log
          const verified = Array.isArray(log) && log.find(entry => entry.status === 'done')
          const due = milliseconds(verified?.at || task.updatedAt) + 86_400_000
          if (!Number.isFinite(due)) return save(row, 'failed', '无法确定发布核实时间。')
          save(row, 'scheduled', `已安排在 ${new Date(due + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')}（北京时间）复盘。`, { due })
        }
        if (milliseconds(now()) < row.due) return
      }
      const { code, body } = workReviews.create({ workId: row.work_id, requestId: row.request_id,
        instructions: `复盘本作品在 ${row.platform} 的发布表现。` })
      // A 409 may contain another request's live review. Never attach it to this task.
      if (code === 409 && body.review?.status === 'running') return save(row, 'queued', '等待该作品当前复盘结束。')
      if (body.error || !body.review?.id) return save(row, 'failed', body.error || '无法创建复盘。')
      save(row, 'running', '正在复盘。', { job_id: body.review.id })
    }
    const job = workReviews.get(row.job_id)
    if (!job) return save(row, 'failed', '找不到复盘记录。')
    if (job.status === 'running') return
    if (job.status === 'done' && job.report?.trim()) return save(row, 'done', '复盘报告已返回。')
    const status = ['cancelled', 'stopped'].includes(job.status) ? job.status : 'failed'
    save(row, status, job.error || (status === 'failed' ? '未取得复盘报告。' : '复盘已停止。'))
  }

  function createJob(row) {
    if (row.job_id) return handoffs.createQualityFromRepair(row.job_id, `${row.request_id}-recheck`)
    if (row.tool === 'repair') {
      const source = read.get(row.task_id, 'quality')
      const job = source?.job_id && handoffs.get(source.job_id)
      if (job?.status !== 'done' || job.report?.type !== 'media-quality' || job.workId !== row.work_id || job.platform !== row.platform)
        return { error: '请先取得本任务的质检报告。' }
      return handoffs.createRepair(job.id, row.request_id)
    }
    const snap = catalog()
    const work = snap.data.works.find(item => item.id === row.work_id)
    if (!work) return { error: '找不到任务对应的作品。' }
    return handoffs.create({ workId: row.work_id, platform: row.platform, botId: 'local-quality',
      instructions: '检查本任务的平台素材并交回质检报告。', requestId: row.request_id,
      packet: workHandoffPacket(work, row.platform, snap) })
  }

  function media(row) {
    const repairing = row.tool === 'repair' && !row.recheck_id
    const bot = repairing ? 'local-repair' : 'local-quality'
    const label = repairing ? '素材修复' : row.tool === 'repair' ? '修复后复检' : '素材质检'
    const id = row.recheck_id || row.job_id
    let job = id && handoffs.get(id)
    if (id && !job) return save(row, 'failed', '找不到交接记录。')
    if (job?.status === 'done') {
      if (job.report?.type !== (repairing ? 'media-repair' : 'media-quality')) return save(row, 'failed', `${label}未返回有效报告。`)
      if (!repairing) {
        if (job.review?.decision === 'accepted') return save(row, 'done', `${label}报告已人工验收。`)
        if (job.review?.decision === 'rejected') return save(row, 'rejected', `${label}报告已退回。`)
        return save(row, 'awaiting_review', `${label}报告已返回，待人工验收。`)
      }
      if (!botEnabled('local-quality') || !botEnabled(bot)) return save(row, 'stopped', 'Bot 已停止，未发起复检。')
      const next = createJob(row)
      if (next.error) return save(row, 'failed', next.error)
      save(row, 'queued', '等待修复后复检。', { recheck_id: next.handoff.id })
      return media(row)
    }
    if (job && ended.has(job.status)) return save(row, job.status, job.result || `${label}已停止。`)
    if (!botEnabled(bot)) return save(row, 'stopped', `${label} Bot 已停止。`)
    if (!job) {
      const created = createJob(row)
      if (created.error) return save(row, 'failed', created.error)
      save(row, 'queued', `等待${label}。`, { job_id: created.handoff.id })
      return media(row)
    }
    if (job.status === 'running' || active.has(job.id)) return save(row, 'running', `正在执行${label}。`)
    if (job.status !== 'queued') return save(row, 'failed', `${label}状态异常。`)
    // Share the single local worker with handoffs started from the HTTP routes.
    if (busy.get(bot)) return
    const start = repairing ? handoffs.startRepair(job.id) : handoffs.startQuality(job.id)
    if (start.error) return save(row, 'failed', start.error)
    save(row, 'running', `正在执行${label}。`)
    void execute(start, repairing).catch(() => {
      if (!stopped) save(row, 'failed', `${label}结果同步失败。`)
    })
  }

  async function execute(start, repairing) {
    const id = start.handoff.id
    active.add(id)
    let error
    try {
      const result = await (repairing ? runRepairHandoff(start) : runQualityHandoff(start))
      error = result?.error
    } catch { error = '本地执行器异常。' }
    finally { active.delete(id) }
    if (stopped) return
    // Cancellation revokes the run token. Only the persisted handoff can confirm a result.
    if (handoffs.get(id)?.status === 'running') {
      const reason = error || '本地执行器未交回报告。'
      if (repairing) handoffs.finishRepair(id, start.runToken, undefined, reason)
      else handoffs.finishQuality(id, start.runToken, undefined, reason)
    }
    pump()
  }

  function advance(row, task) {
    if (ended.has(row.status)) return
    try {
      if (row.tool === 'review' || row.tool === 'reviewlater') {
        review(row, task || (!row.job_id && taskFor(row)))
      } else {
        if (!task && row.status !== 'awaiting_review') {
          const parent = db.prepare('SELECT status FROM agent_tasks WHERE id=? AND work_id=? AND platform=?')
            .get(row.task_id, row.work_id, row.platform)
          if (!parent || ['cancelled', 'stopped'].includes(parent.status)) {
            return save(row, 'cancelled', '原任务已停止或不存在，协作已取消。')
          }
        }
        media(row)
      }
    } catch { save(row, 'failed', `${labels[row.tool]}调度失败。`) }
  }

  function pump() {
    if (stopped || pumping) return
    pumping = true
    try { for (const row of pending.all()) advance(row) }
    finally { pumping = false }
  }

  function request(task, tool, defer = false) {
    if (stopped) return { error: '协作调度已停止。' }
    if (!task?.id || !task.workId || !task.platform || !Object.hasOwn(labels, tool)) return { error: '任务或协作工具无效。' }
    if (['cancelled', 'stopped'].includes(task.status)) return { error: '原任务已停止。' }
    const existing = read.get(task.id, tool)
    if (!existing) {
      if (tool === 'review' && !published(task)) return { error: '请先核实本任务已发布。' }
      if (tool === 'repair') {
        const source = read.get(task.id, 'quality')
        if (!source?.job_id || !handoffs.get(source.job_id)?.report) return { error: '请先取得本任务的质检报告。' }
        if (typeof runRepairHandoff !== 'function') return { error: '未接入本地修复执行器。' }
      }
      const bots = tool === 'repair' ? ['local-repair', 'local-quality'] : [tool === 'quality' ? 'local-quality' : 'local-review']
      if (bots.some(bot => !botEnabled(bot))) return { error: '协作 Bot 已停止。' }
      insert.run(task.id, tool, task.workId, task.platform, randomUUID(), `等待${labels[tool]}。`, stamp())
    }
    const row = existing || read.get(task.id, tool)
    if (!defer) advance(row, task)
    const current = read.get(task.id, tool)
    return ['failed', 'cancelled', 'stopped', 'rejected'].includes(current.status) ? { error: current.detail } : { detail: current.detail }
  }

  function get(taskId) {
    return list.all(taskId).map(({ tool, status, detail, at, job_id, recheck_id, request_id }) =>
      ({ tool, status, detail, at, id: recheck_id || job_id || request_id }))
  }

  return { request, pump, get, stop() { stopped = true } }
}
