// List membership is independent of task ownership, messages and publication evidence.
export function createSessionHistory(db, lookup) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_session_history(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('archived','deleted')),
    changed_at TEXT NOT NULL)`)
  const all = db.prepare('SELECT id,state FROM agent_session_history')
  const read = db.prepare('SELECT state FROM agent_session_history WHERE id=? AND kind=?')
  const save = db.prepare(`INSERT INTO agent_session_history VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state,changed_at=excluded.changed_at`)
  const restore = db.prepare('DELETE FROM agent_session_history WHERE id=? AND kind=?')
  function change(input) {
    const {id,kind,action,previous,updatedAt} = input
    if (!['publish','handoff','review'].includes(kind) || !['archive','restore','delete'].includes(action) ||
        !['active','archived'].includes(previous) || typeof id !== 'string' || !id || id.length > 128 ||
        typeof updatedAt !== 'string' || !updatedAt || Object.keys(input).length !== 5) return {errorStatus:400,error:'会话操作参数无效。'}
    const task = lookup(kind,id)
    if (!task) return {errorStatus:404,error:'找不到这条会话。'}
    const state = read.get(id,kind)?.state || 'active'
    if (task.updatedAt !== updatedAt || state !== previous || (action === 'restore' && state !== 'archived') || (action === 'archive' && state !== 'active')) {
      return {errorStatus:409,error:'会话状态已变化，请刷新后再试。'}
    }
    if (task.status !== 'done' || task.busy || task.result?.chatRequested || task.result?.restartRequest || task.result?.receiptImmediate ||
        (kind === 'handoff' && (task.review && task.review.decision !== 'accepted' ||
          task.report && !task.review && task.packet?.botProfile?.resultType !== 'media-repair' ||
          task.report?.items?.some(item => item.status === 'failed')))) {
      return {errorStatus:409,error:'仅可整理已完成且没有待处理事项的会话。'}
    }
    const next = {restore:'active',archive:'archived',delete:'deleted'}[action]
    if (next === 'active') restore.run(id,kind)
    else save.run(id,kind,next,new Date().toISOString())
    return {id,state:next}
  }
  return {change, states:() => Object.fromEntries(all.all().map(row => [row.id,row.state]))}
}
