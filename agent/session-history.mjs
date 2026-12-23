// List membership is independent of task ownership, messages and publication evidence.
export function createSessionHistory(db, lookup, inventory) {
  db.exec(`CREATE TABLE IF NOT EXISTS agent_session_history(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('archived','deleted')),
    changed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS publish_issue_actions(
      task_id TEXT NOT NULL, task_updated TEXT NOT NULL, decision TEXT NOT NULL CHECK(decision IN ('handled','ignored')),
      decided_at TEXT NOT NULL, PRIMARY KEY(task_id,task_updated));
    CREATE TABLE IF NOT EXISTS session_list_settings(id INTEGER PRIMARY KEY CHECK(id=1),days INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS session_list_versions(id TEXT PRIMARY KEY,updated TEXT NOT NULL,restored INTEGER NOT NULL)`)
  const all = db.prepare('SELECT id,state FROM agent_session_history')
  const read = db.prepare('SELECT state FROM agent_session_history WHERE id=? AND kind=?')
  const save = db.prepare(`INSERT INTO agent_session_history VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET state=excluded.state,changed_at=excluded.changed_at`)
  const restore = db.prepare('DELETE FROM agent_session_history WHERE id=? AND kind=?')
  const decision = db.prepare('SELECT decision,decided_at AS decidedAt FROM publish_issue_actions WHERE task_id=? AND task_updated=?')
  const resolution = (id,updatedAt) => decision.get(id,updatedAt)
  function resolve(input) {
    const {id,action,updatedAt,kind,previous}=input
    if (kind!=='publish' || typeof id!=='string' || !id || previous!=='active' || typeof updatedAt!=='string' || !updatedAt || Object.keys(input).length!==5) return invalid()
    const task=lookup(kind,id)
    if (!task || task.status!=='failed' || task.updatedAt!==updatedAt || task.superseded || resolution(id,updatedAt) ||
        !eligible(kind,{...task,superseded:true})) return conflict()
    db.prepare('INSERT INTO publish_issue_actions VALUES(?,?,?,?)').run(id,updatedAt,action,new Date().toISOString())
    return store(id,kind,'archived',updatedAt)
  }
  const version = db.prepare('SELECT * FROM session_list_versions WHERE id=?')
  const remember = db.prepare('INSERT OR REPLACE INTO session_list_versions VALUES(?,?,?)')
  const days = () => db.prepare('SELECT days FROM session_list_settings').get()?.days ?? 0
  const conflict = () => ({errorStatus:409,error:'会话状态已变化或仍有待处理事项，请刷新后再试。'})
  const invalid = () => ({errorStatus:400,error:'会话操作参数无效。'})
  function eligible(kind, task) {
    return (['done','cancelled'].includes(task.status) || kind==='publish' && task.status==='failed' && task.superseded) && !task.busy && !task.canResume && !task.canCheckPublished &&
      !task.awaitingUpload && !task.receiptChecking && !task.result?.chatRequested && !task.result?.restartRequest && !task.result?.receiptImmediate &&
      !(kind === 'handoff' && (task.review && task.review.decision !== 'accepted' ||
        task.report && !task.review && task.packet?.botProfile?.resultType !== 'media-repair' ||
        task.report?.items?.some(item => item.status === 'failed')))
  }
  function age(task) {
    const raw = task.updatedAt.replace(' ','T')
    return (Date.now()-Date.parse(/Z$|[+-]\d\d:?\d\d$/.test(raw) ? raw : raw+'+08:00'))/86400000
  }
  function stateFor(kind,task,id) {
    const v = version.get(id)
    if (v?.updated === task.updatedAt && v.restored) return 'active'
    const stored = (!v || v.updated === task.updatedAt) && read.get(id,kind)?.state
    return stored || (inventory && (kind !== 'thread' || age(task)>=7) ? 'archived' : 'active')
  }
  function store(id,kind,next,updatedAt) {
    if (next === 'active') restore.run(id,kind)
    else save.run(id,kind,next,new Date().toISOString())
    remember.run(id,updatedAt,Number(next==='active'))
    return {id,state:next}
  }
  function snapshot(rows) {
    const states = {}, manageable = []
    for (const {kind,task} of rows) if (eligible(kind,task)) {
      const state = stateFor(kind,task,task.id)
      if (state !== 'active') states[task.id]=state
      if (state !== 'deleted') manageable.push(task.id)
    }
    return {sessionHistory:states,sessionManageable:manageable,sessionRetention:days()}
  }
  function expire() {
    const limit=days()
    if (limit) for (const {kind,task} of inventory()) {
      if (eligible(kind,task) && age(task)>=limit && stateFor(kind,task,task.id)==='archived') store(task.id,kind,'deleted',task.updatedAt)
    }
    return {days:limit}
  }
  // The server wraps this whole operation in one write transaction, including all batch checks.
  function change(input) {
    if (['handled','ignored'].includes(input.action)) return resolve(input)
    if (input.action==='retention') {
      if (!inventory || ![0,7,30,90].includes(input.days) || input.confirm!==true || Object.keys(input).length!==4) return invalid()
      if (input.previous!==days()) return conflict()
      db.prepare('INSERT OR REPLACE INTO session_list_settings VALUES(1,?)').run(input.days)
      return expire()
    }
    if (input.items) {
      if (!Array.isArray(input.items) || !input.items.length || input.items.length>1000 || Object.keys(input).length!==2 ||
          input.items.some(i=>!i || typeof i!=='object' || 'action' in i) || new Set(input.items.map(i=>i.id)).size!==input.items.length) return invalid()
      const rows=inventory && new Map(inventory().map(({kind,task})=>[kind+':'+task.id,task]))
      const batch=input.items.map(item=>check({...item,action:input.action},rows))
      return batch.find(item=>item.error) || {items:batch.map(item=>store(...item))}
    }
    const result=check(input)
    return result.error ? result : store(...result)
  }
  function check(input,rows) {
    const {id,kind,action,previous,updatedAt}=input
    if (!['publish','handoff','review','thread'].includes(kind) || !['archive','restore','delete'].includes(action) ||
        !['active','archived'].includes(previous) || typeof id!=='string' || !id || id.length>128 ||
        kind==='thread' && !/^thread:[^:]+:[^:]+$/.test(id) || typeof updatedAt!=='string' || !updatedAt || Object.keys(input).length!==5) return invalid()
    const task=rows ? rows.get(kind+':'+id) : lookup(kind,id)
    if (!task) return {errorStatus:404,error:'找不到这条会话。'}
    if (task.updatedAt!==updatedAt || !eligible(kind,task) || stateFor(kind,task,id)!==previous ||
        action==='restore' && previous!=='archived' || action==='archive' && previous!=='active') return conflict()
    return [id,kind,{restore:'active',archive:'archived',delete:'deleted'}[action],updatedAt]
  }
  return {change, snapshot, expire, resolution, states:() => Object.fromEntries(all.all().map(row => [row.id,row.state]))}
}
