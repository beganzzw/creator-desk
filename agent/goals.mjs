// Install once per DatabaseSync writer, after creating agent_tasks. TEMP triggers
// belong to this connection, so other tools can still open and write the database.
import { isVideoTask } from './background-check.mjs'
import { sanitize } from '../agent-events.mjs'

const states = new Set(['queued', 'running', 'awaiting_login', 'awaiting_user', 'done', 'failed', 'cancelled'])
const checks = new Set(['completed', 'draft', 'private', 'scheduled', 'login', 'video_mismatch', 'ambiguous',
  'not_found', 'no_time', 'account_mismatch', 'account_verification_failed', 'execution_failed',
  'no_result', 'process_error', 'unavailable', 'published', 'queued'])
const interruptions = new Set(['timeout', 'exit', 'restart', 'pause', 'account_verification', 'materials_changed',
  'materials_unavailable', 'blocked', 'content_failure'])
const uploads = new Set(['progress', 'processing', 'ready', 'empty', 'unknown', 'mismatch', 'unavailable'])
const text = value => typeof value === 'string' && value.trim() !== ''
const timestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null
const identifier = value => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value) ? value : null

function publicText(value) {
  if (!text(value)) return ''
  // An arbitrary log line may contain an entire cookie header or a signed URL.
  if (/(?:bearer\s|cookie|authorization|password|passwd|secret|token|api[_ -]?key|sessionid|https?:\/\/|[a-z]:[\\/]|密码|密钥|凭据)/i.test(value)) return '[已隐藏]'
  return sanitize(value, 160)
}

function parseResult(row) {
  try { return JSON.parse(row.result_json) ?? {} } catch { return {} }
}

function project(row, r) {
  const receiptOnly = row.mode === 'receipt'
  const account = r.accountBinding?.account || r.expectedAccount || r.botBinding?.account
  const video = isVideoTask(row.platform, r)
  const upload = video ? r.uploadObservation?.outcome : null
  const check = Array.isArray(r.receiptChecks) ? r.receiptChecks.at(-1)?.outcome : null
  const receipt = r.receipt
  const prepared = !receiptOnly && !r.receiptRecovery && !r.lookupOrigin && text(r.preparedMaterials?.title)
  const materials = text(r.preparationKey) || text(r.preparedMaterials?.title) || text(r.receiptMaterials?.title)
  const identity = r.sessionIdentity, binding = r.accountBinding
  const verified = timestamp(r.sessionVerifiedAt) && (!binding || (text(binding.nativeId) &&
    binding.nativeId === identity?.nativeId && binding.nativeType === identity?.nativeType))
  const loginFailed = r.interruption === 'account_verification' || ['login', 'account_mismatch', 'account_verification_failed'].includes(check)
  const live = ['published', 'listed'].includes(receipt?.status) && row.status === 'done' &&
    timestamp(receipt.submittedAt) && text(receipt.account) && (text(receipt.evidence) || check === 'completed') &&
    (binding || !account || account === receipt.account)
  const retryOf = identifier(r.retryOf)
  return {
    goal: { type: receiptOnly ? 'verify_receipt' : 'publish_work', workId: row.work_id, platform: row.platform,
      targetAccount: publicText(account) || null, finalSubmit: 'user' },
    objectiveState: live ? 'done' : row.status === 'cancelled' ? 'cancelled' : ['failed','done'].includes(row.status) ? 'blocked' : row.status,
    state: states.has(row.status) ? row.status : 'unknown',
    // null means no conclusive evidence. Never parse prompts, replies or log prose.
    progress: {
      materialsChecked: ['materials_unavailable', 'materials_changed'].includes(r.interruption) ? false : materials ? true : null,
      loginVerified: loginFailed ? false : verified ? true : null,
      ...(!video ? { imagesUploaded: r.imageReadback && r.imageSet?.images?.length !== 0 ? true : null } : {
      videoUploaded: upload === 'ready' ? true : upload === 'progress' ? false : r.priorUploadEvidence?.outcome === 'ready' ? true : null,
      coverUploaded: typeof r.coverUploaded === 'boolean' ? r.coverUploaded : null,
      }),
      formCompleted: (prepared || !!r.imageReadback) && ['awaiting_user', 'done'].includes(row.status) ? true : null,
      publicationVerified: live ? true : receipt?.status === 'queued' || ['draft', 'private', 'scheduled'].includes(check) ? false : null,
    },
    recovery: {
      retryOf: retryOf === row.id ? null : retryOf,
      hasSavedPage: Number.isSafeInteger(r.taskSpaceId) && r.taskSpaceId > 0 && text(r.pageLabel) && /^p\d+$/.test(r.pageLabel),
      hasCheckpoint: text(r.checkpoint?.pageLabel) || text(r.pageCheckpoint?.pageLabel),
      hasVideoId: video && typeof r.checkpoint?.videoId === 'string' && /^[\w-]{11}$/.test(r.checkpoint.videoId),
      receiptRecovery: r.receiptRecovery === true, awaitingUpload: row.status === 'awaiting_login' && r.waitReason === 'upload',
      interruption: interruptions.has(r.interruption) ? r.interruption : null,
      uploadOutcome: uploads.has(upload) ? upload : null, lastCheck: checks.has(check) ? check : null,
    },
  }
}

export function createGoalStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_goals (
      task_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_goal_events (
      seq INTEGER PRIMARY KEY, task_id TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL,
      at TEXT NOT NULL, snapshot TEXT, source_key TEXT, UNIQUE(task_id, source_key)
    );
    CREATE INDEX IF NOT EXISTS agent_goal_history ON agent_goal_events(task_id, seq DESC);
  `)
  const read = db.prepare('SELECT snapshot, updated_at FROM agent_goals WHERE task_id = ?')
  const write = db.prepare(`INSERT INTO agent_goals VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET
    snapshot = excluded.snapshot, updated_at = excluded.updated_at`)
  const append = db.prepare(`INSERT INTO agent_goal_events(task_id,kind,detail,at,snapshot,source_key)
    VALUES (?,?,?,?,?,?) ON CONFLICT(task_id,source_key) DO NOTHING`)
  const imported = db.prepare('SELECT 1 FROM agent_goal_events WHERE task_id = ? AND source_key = ?')
  const history = db.prepare(`SELECT seq, task_id AS taskId, kind, detail, at, snapshot FROM agent_goal_events
    WHERE task_id = ? ORDER BY seq DESC LIMIT ?`)

  function atomic(fn) {
    db.exec('SAVEPOINT agent_goal_sync')
    try {
      const value = fn()
      db.exec('RELEASE agent_goal_sync')
      return value
    } catch (error) {
      db.exec('ROLLBACK TO agent_goal_sync; RELEASE agent_goal_sync')
      throw error
    }
  }

  function get(id) {
    const saved = read.get(id)
    if (!saved) return null
    const snapshot = JSON.parse(saved.snapshot)
    // Resolve against durable snapshots, even if a parent was deleted from
    // agent_tasks or backfilled after its children. Never copy parent progress.
    const seen = new Set([id])
    let rootTaskId = id, parent = snapshot.recovery.retryOf
    while (parent) {
      if (seen.has(parent)) { rootTaskId = id; break }
      seen.add(parent)
      const ancestor = read.get(parent)
      if (!ancestor) { rootTaskId = parent; break }
      const { goal, recovery } = JSON.parse(ancestor.snapshot)
      if (goal.workId !== snapshot.goal.workId || goal.platform !== snapshot.goal.platform) break
      rootTaskId = parent
      parent = recovery.retryOf
    }
    return { taskId: id, rootTaskId, ...snapshot, updatedAt: saved.updated_at }
  }

  function events(id, limit = 60) {
    const count = Number.isSafeInteger(limit) ? Math.min(500, Math.max(0, limit)) : 60
    return history.all(id, count).map(({ snapshot, ...event }) => snapshot ? { ...event, snapshot: JSON.parse(snapshot) } : event)
  }

  function record(id, kind, detail, at) {
    if (!read.get(id)) return false
    const name = identifier(kind)
    if (!name || publicText(name) !== name) throw new TypeError('Invalid event kind')
    append.run(id, name, publicText(detail), timestamp(at) ?? new Date().toISOString(), null, null)
    return true
  }

  // A trigger already runs inside its originating statement. Opening another
  // savepoint there would fail with SQLITE_BUSY. Explicit sync uses atomic().
  function apply(row) {
    const r = parseResult(row), id = row.id
    const saved = read.get(id)
    const next = project(row, r), snapshot = JSON.stringify(next)
    const at = timestamp(row.updated_at) ?? timestamp(row.created_at) ?? new Date().toISOString()
    const changes = []
    if (!saved && Array.isArray(r.log)) {
      let previous
      for (const entry of r.log) {
        if (!states.has(entry?.status) || !timestamp(entry.at) || entry.status === previous) continue
        changes.push([entry.at, 'status', entry.status])
        previous = entry.status
      }
    }
    if (Array.isArray(r.receiptChecks)) {
      for (const entry of r.receiptChecks) {
        if (!checks.has(entry?.outcome) || !timestamp(entry.at)) continue
        changes.push([entry.at, 'receipt_check', entry.outcome, Number.isSafeInteger(entry.attempt) ? entry.attempt : null])
      }
    }
    if (next.recovery.uploadOutcome && timestamp(r.uploadObservation.at)) {
      changes.push([r.uploadObservation.at, 'upload', next.recovery.uploadOutcome])
    }
    for (const entry of changes.sort(([a], [b]) => a.localeCompare(b))) {
      const [time, kind, detail] = entry
      const key = JSON.stringify(entry)
      if (!imported.get(id, key)) append.run(id, kind, detail, time, null, key)
    }
    if (saved?.snapshot === snapshot) return
    write.run(id, snapshot, at)
    append.run(id, 'snapshot', next.state, at, snapshot, null)
  }

  const tasks = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_tasks'").get()
  if (tasks) {
    const fields = ['id', 'work_id', 'platform', 'mode', 'status', 'result_json', 'created_at', 'updated_at']
    db.function('desk_sync_goal', { varargs: true }, (...values) => {
      apply(Object.fromEntries(fields.map((field, i) => [field, values[i]])))
      return null
    })
    atomic(() => {
      for (const operation of ['INSERT', 'UPDATE']) {
        db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS desk_goal_${operation} AFTER ${operation} ON main.agent_tasks
          BEGIN SELECT desk_sync_goal(${fields.map(field => `NEW.${field}`).join(',')}); END`)
      }
      for (const row of db.prepare(`SELECT ${fields.join(',')} FROM agent_tasks ORDER BY rowid`).iterate()) apply(row)
    })
  }
  return { sync: row => atomic(() => { apply(row); return get(row.id) }), get, events, record }
}
