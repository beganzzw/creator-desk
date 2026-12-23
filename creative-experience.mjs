import {createHash,randomUUID} from 'node:crypto'
import {contentKind} from './content-key.mjs'

const series='ai知识大赏'
const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s/g,'')
const eligible=w=>norm(w?.series)===series
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const fail=(error,code=400)=>({error,code})
const short=(s,n=128)=>typeof s==='string'?s.slice(0,n):''
const categories=['general','idea','script','video','copy']
const common=['观看数','播放次数','播放量','观看次数','阅读人数','曝光数','封面点击率','2秒退出率','5秒完播率','完播率','平均观看时长','点赞数','收藏数','分享数','评论数','涨粉数','分享人数','点赞人数','留言条数']
const source=g=>short(g.source?.title??g.source)
const time=s=>typeof s==='string'?Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(s)?s:s.replace(' ','T')+'+08:00'):NaN
function metrics(s) {
  const rows=[]
  for(const g of [s,...(Array.isArray(s.metricGroups)?s.metricGroups:[])]) {
    for(const name of common) {
      const value=g?.metrics?.[name]
      if(!Number.isFinite(value)) continue
      rows.push({name,value,unit:short(g.units?.[name],12),approximate:Array.isArray(g.approximateMetrics)&&g.approximateMetrics.includes(name),window:short(g.window),source:source(g)||source(s)})
    }
  }
  return rows.slice(0,20)
}
// Keep latest per work and logical channel. Conflicting identities never compete for recency.
export function evidence(work,works,snapshots,reviews) {
  if(!eligible(work)) return []
  const peers=new Map(works.filter(w=>w.id!==work.id && eligible(w)).map(w=>[w.id,w]))
  const samples=new Map(),reports=new Map()
  for(const r of reviews) if(r.status==='done' && peers.has(r.workId) && !reports.has(r.workId)) reports.set(r.workId,r.id)
  for(const s of snapshots) {
    const w=peers.get(s.workId),p=w?.channels?.[s.platform],at=time(s.capturedAt)
    if(!p || p.accountIdentity?.nativeId && s.accountIdentity?.nativeId && p.accountIdentity.nativeId!==s.accountIdentity.nativeId || p.status!=='published' || !p.account || s.account!==p.account || !Number.isFinite(at) || at>Date.now() ||
       s.contentType && s.contentType!==contentKind(s.platform) || p.platformWorkId && s.platformWorkId!==p.platformWorkId ||
       p.publishedAt && !(at>=time(p.publishedAt))) continue
    const key=JSON.stringify([s.workId,s.platform]),prior=samples.get(key)
    const id=s.platformWorkId||null,owner=s.accountIdentity?.nativeId||null
    if(prior?.conflict) continue
    if(prior && (prior.id && id && prior.id!==id || prior.owner && owner && prior.owner!==owner)) {samples.set(key,{conflict:true});continue}
    const latest=!prior || at>prior.at?{s,p,at}:prior
    samples.set(key,{...latest,id:id||prior?.id,owner:owner||prior?.owner})
  }
  const rows=new Map([...peers.values()].map(w=>[w.id,{workId:w.id,title:short(w.title,180),episode:w.episode,reviewId:reports.get(w.id),samples:[]}]))
  for(const {s,p,conflict} of samples.values()) {
    if(conflict) continue
    const values=metrics(s)
    if(!values.length) continue
    rows.get(s.workId).samples.push({platform:s.platform,account:short(s.account),capturedAt:s.capturedAt,publishedAt:p.publishedAt||null,
      verified:p.verified===true,match:short(s.match),source:source(s),metrics:values})
  }
  return [...rows.values()].filter(w=>w.reviewId||w.samples.length).sort((a,b)=>Number(b.episode)-Number(a.episode)||a.workId.localeCompare(b.workId))
}
export function experienceFor(exp,kind,platform) {
  if(!exp) return
  const types={idea:['idea','script'],script:['script','idea'],video:['video','script'],code:['video'],copy:['copy'],review:categories,analysis:categories,general:categories}[kind]||[]
  const rules=exp.rules.filter(r=>(!platform||!r.platform||r.platform===platform)&&(r.category==='general'||types.includes(r.category)))
  const works=exp.works.map(w=>({...w,samples:w.samples.filter(s=>!platform||s.platform===platform)})).filter(w=>w.samples.length||(!platform&&w.reviewId))
  return {revision:exp.revision,rules,works}
}
export function createExperience({db,transaction}) {
  db.exec(`CREATE TABLE IF NOT EXISTS creative_experience(seq INTEGER PRIMARY KEY,series TEXT NOT NULL,work_id TEXT NOT NULL,
    action TEXT NOT NULL,rule_id TEXT NOT NULL,request_id TEXT UNIQUE NOT NULL,signature TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS creative_experience_series ON creative_experience(series,seq)`)
  const records=db.prepare('SELECT seq,action,rule_id,payload FROM creative_experience WHERE series=? ORDER BY seq DESC')
  const find=db.prepare('SELECT seq,signature FROM creative_experience WHERE request_id=?')
  const insert=db.prepare('INSERT INTO creative_experience(series,work_id,action,rule_id,request_id,signature,payload) VALUES(?,?,?,?,?,?,?)')
  function current() {
    const rows=records.all(series),retired=new Set(rows.filter(r=>r.action==='retire').map(r=>r.rule_id))
    return {revision:rows[0]?.seq??0,rules:rows.filter(r=>r.action==='experience'&&!retired.has(r.rule_id)).map(r=>JSON.parse(r.payload))}
  }
  function platforms(data) {
    const names=new Map(data.platforms.map(p=>[p.id,p.name]))
    return [...new Set(data.works.filter(eligible).flatMap(w=>Object.keys(w.channels)))].map(id=>({id,name:names.get(id)||id}))
  }
  function read(work,data,snapshots,reviews) {
    if(!eligible(work)) return
    return {...current(),platforms:platforms(data),works:evidence(work,data.works,snapshots,reviews)}
  }
  function save(body,data) {
    const {workId,action,revision,requestId,category,platform,text,id}=body,work=data.works.find(w=>w.id===workId)
    const add=action==='experience',fields=['workId','action','revision','requestId',...(add?['category','platform','text']:['id'])]
    if(!eligible(work)||!add&&action!=='retire'||!Number.isSafeInteger(revision)||typeof requestId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(requestId)||
       Object.keys(body).length!==fields.length||fields.some(k=>!Object.hasOwn(body,k))) return fail('系列经验参数无效。')
    if(add && (!categories.includes(category)||platform!==''&&!platforms(data).some(p=>p.id===platform)||typeof text!=='string'||!text.trim()||text.length>400||/[\x00-\x08\x0b-\x1f]/.test(text))) return fail('请核对经验内容、类别和适用平台。')
    return transaction(()=>{
      const previous=find.get(requestId),signature=digest(fields.map(k=>body[k]))
      if(previous) return previous.signature===signature?{revision:previous.seq,replayed:true}:fail('请求编号已使用。',409)
      const state=current()
      if(revision!==state.revision) return fail('系列经验已更新，请重新核对。',409)
      if(!add&&!state.rules.some(r=>r.id===id)) return fail('该经验已失效。',409)
      if(add && state.rules.length>=100) return fail('系列已有 100 条有效经验，请先整理。')
      if(add && state.rules.some(r=>r.platform===platform&&r.category===category&&r.text===text.trim())) return fail('该范围已有相同经验。')
      const ruleId=add?randomUUID():id,at=new Date().toISOString()
      const payload=add?{id:ruleId,workId,title:short(work.title,180),episode:work.episode,category,platform,text:text.trim(),at}:{id,at}
      const result=insert.run(series,workId,action,ruleId,requestId,signature,JSON.stringify(payload))
      return {revision:Number(result.lastInsertRowid)}
    })
  }
  return {read,save}
}
