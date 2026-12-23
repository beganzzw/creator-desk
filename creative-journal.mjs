import {createHash} from 'node:crypto'

const digest=s=>createHash('sha256').update(JSON.stringify(s)).digest('hex')
const problem=(error,code=400)=>({error,code})
const stale=()=>problem('续做记录、工程或采用版本已变化，请刷新后核对。',409)
const text=(s,n)=>typeof s==='string' && s.trim() && s.length<=n && !/[\x00-\x08\x0b-\x1f]/.test(s)
const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)
function changes(before,after) {
  if(!before || !after) return []
  return [...new Set([...Object.keys(before),...Object.keys(after)])].filter(k=>before[k]!==after[k])
    .map(k=>`${!before[k]?'新增':!after[k]?'移除':'修改'} · ${k}`)
}
export function createJournal({db,transaction}) {
  db.exec(`CREATE TABLE IF NOT EXISTS creative_journal(
    seq INTEGER PRIMARY KEY,work_id TEXT NOT NULL,type TEXT NOT NULL,session_id TEXT,
    request_id TEXT UNIQUE,request_hash TEXT,payload TEXT NOT NULL,files TEXT,stamp TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS creative_journal_work ON creative_journal(work_id,seq)`)
  const last=db.prepare('SELECT seq,files,stamp FROM creative_journal WHERE work_id=? ORDER BY seq DESC LIMIT 1')
  const note=db.prepare("SELECT seq,payload,stamp FROM creative_journal WHERE work_id=? AND type='note' ORDER BY seq DESC LIMIT 1")
  const decision=db.prepare("SELECT seq,type,payload FROM creative_journal WHERE work_id=? AND type IN ('decision','clear') ORDER BY seq DESC LIMIT 1")
  const history=db.prepare('SELECT payload FROM creative_journal WHERE work_id=? ORDER BY seq DESC LIMIT 30')
  const existing=db.prepare('SELECT request_hash,payload FROM creative_journal WHERE request_id=?')
  const insert=db.prepare('INSERT INTO creative_journal(work_id,type,session_id,request_id,request_hash,payload,files,stamp) VALUES(?,?,?,?,?,?,?,?)')
  const state=new WeakMap()
  function attach(context,files) {
    if(context.status==='unconfigured') return context
    const {workId}=context,previous=last.get(workId),latest=note.get(workId),chosen=decision.get(workId)
    const revision=previous?.seq??0,stamp=digest([context.checkpoint,files])
    const delta=changes(previous?.files && JSON.parse(previous.files),files)
    const journal={revision,latest:latest?JSON.parse(latest.payload):null,decision:chosen?.type==='decision'?JSON.parse(chosen.payload):null,
      changes:delta,stale:!!latest && (latest.stamp!==stamp || chosen?.seq>latest.seq),history:history.all(workId).map(r=>JSON.parse(r.payload))}
    const result={...context,journal,checkpoint:digest([stamp,revision]).slice(0,24)}
    state.set(result,{stamp,files,previous})
    return result
  }
  function append(c,type,fields={},sessionId=null,requestId=null,requestHash=null) {
    const {stamp,files}=state.get(c)
    const payload={type,at:new Date().toISOString(),...fields,changes:c.journal.changes}
    insert.run(c.workId,type,sessionId,requestId,requestHash,JSON.stringify(payload),JSON.stringify(files),stamp)
    return {item:payload}
  }
  // Called inside the session transaction. No API read creates history.
  function snapshot(c,row) {
    const s=state.get(c)
    if(!s?.files || s.previous?.stamp===s.stamp) return
    if((last.get(c.workId)?.seq??0)!==c.journal.revision) return stale()
    return append(c,'snapshot',{kind:row.kind},row.id)
  }
  async function save(body,context,findSession) {
    const {workId,action,requestId,revision,checkpoint}=body
    const common=['workId','action','requestId','revision','checkpoint']
    const extra=action==='note'?['sessionId','done','next','position']:action==='decision'?['text']:action==='clear'?[]:null
    if(!extra || !text(workId,200) || !uuid(requestId) || !Number.isSafeInteger(revision) || revision<0 || !text(checkpoint,64) ||
       Object.keys(body).some(k=>![...common,...extra].includes(k))) return problem('续做记录参数无效。')
    if(action==='note' && (!uuid(body.sessionId)||!text(body.done,600)||!text(body.next,600)||body.position!==undefined&&!text(body.position,100))) return problem('请核对会话、完成内容、工作位置和下一步。')
    if(action==='decision' && !text(body.text,600)) return problem('决定不能为空或超过 600 字。')
    const signature=digest([...common,...extra].map(k=>body[k]))
    const replay=r=>r.request_hash===signature?{item:JSON.parse(r.payload),replayed:true}:problem('请求编号已使用。',409)
    const old=existing.get(requestId)
    if(old) return replay(old)
    const session=action==='note'?findSession(body.sessionId,workId):null
    if(action==='note' && !session) return problem('会话与作品不匹配。',403)
    const c=await context(workId)
    if(!c?.journal || c.workId!==workId) return problem('未找到可记录的作品。',404)
    if(action==='note' && !state.get(c)?.files) return problem('工程证据不足，请先核对绑定和文件。',409)
    return transaction(()=>{
      const again=existing.get(requestId)
      if(again) return replay(again)
      if(c.checkpoint!==checkpoint || c.journal.revision!==revision || (last.get(workId)?.seq??0)!==revision) return stale()
      if(action==='clear'&&!c.journal.decision) return stale()
      const fields=session?{kind:session.kind,done:body.done.trim(),next:body.next.trim(),position:body.position?.trim()}:action==='decision'?{text:body.text.trim()}:{}
      return append(c,action,fields,session?.id??null,requestId,signature)
    })
  }
  return {attach,snapshot,save}
}
