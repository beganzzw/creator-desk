import { randomUUID, createHash } from 'node:crypto'
import {contentKind} from './content-key.mjs'
import {imageFilesProblem} from './agent/image-set.mjs'

const kinds=['script','copy','review','plan','material']
const plain=(s,n)=>typeof s==='string' && s.trim().length>0 && s.length<=n && !s.includes('\0')
const exact=(v,keys)=>v && typeof v==='object' && !Array.isArray(v) && Object.keys(v).every(k=>keys.includes(k))
const issue=(error,code=400)=>({error,code})
const conflict=()=>issue('草稿版本已变化，请重新读取后再操作。',409)
const validTime=s=>typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s) && Number.isFinite(Date.parse(s+'Z')) && new Date(s+'Z').toISOString().slice(0,16)===s
const count=s=>Array.from((s??'').trim()).length

// Checks local files and copy only. Never navigates to a platform or creates a publish task.
export function preflight(d,platform,active=false) {
  const errors=[],warnings=[]
  const kind=contentKind(platform),assets=d?.assets??[],title=count(d?.materials?.title),body=count(d?.materials?.body)
  const n=role=>assets.filter(a=>a.role===role).length
  if(!d || d.materialError || !d.materialKey) errors.push('当前素材缺失或无效')
  if(active) errors.push('已有活动任务')
  if(d?.blocked && !d.materialError) errors.push('当前渠道状态不允许重复发布')
  if(!title) errors.push('缺少标题')
  if(!body) (kind==='video'?warnings:errors).push('缺少正文')
  if(kind==='video' && n('video')!==1) errors.push('需要一份视频成片')
  if(kind==='video' && !n('cover')) warnings.push('未找到封面')
  if(kind==='image_set' && !n('image')) errors.push('缺少图组')
  if(platform==='wechat__image_set' && (n('image')<5 || n('image')>8)) warnings.push('图组不在建议的 5–8 张范围')
  if(platform==='wechat' && body>300) errors.push('公众号视频简介超过 300 字')
  if(platform==='channels' && (title<6 || title>16)) errors.push('视频号短标题需 6–16 字')
  if(platform==='channels' && n('cover')<2) warnings.push('未找到两张候选封面')
  if(['xhs','xhs__image_set'].includes(platform) && title>20) errors.push('小红书标题超过 20 字')
  if(platform==='youtube' && title>100) warnings.push('YouTube 标题超过建议的 100 字符')
  return {platform,scope:'current_local_draft',materialKey:d?.materialKey||null,status:d?.channel?.status,titleLength:title,bodyLength:body,
    images:n('image'),covers:n('cover'),errors,warnings,unchecked:['平台账号与登录','平台最终限制及声明','画面、时长与封面比例']}
}

export function createCreativeDrafts({db,catalog,publishDetails,transaction,active}) {
  // Append only. A decision changes the selected version, never its text or the live work.
  db.exec(`CREATE TABLE IF NOT EXISTS creative_drafts (
    seq INTEGER PRIMARY KEY,work_id TEXT NOT NULL,kind TEXT NOT NULL,platform TEXT NOT NULL,
    id TEXT NOT NULL UNIQUE,version INTEGER NOT NULL,created TEXT NOT NULL,payload TEXT NOT NULL,
    request_id TEXT UNIQUE,request_hash TEXT,UNIQUE(work_id,kind,platform,version));
    CREATE TABLE IF NOT EXISTS creative_decisions (
    seq INTEGER PRIMARY KEY,work_id TEXT NOT NULL,kind TEXT NOT NULL,platform TEXT NOT NULL,
    draft_id TEXT NOT NULL,action TEXT NOT NULL,created TEXT NOT NULL)`)
  const drafts=db.prepare('SELECT * FROM creative_drafts WHERE work_id=? ORDER BY seq DESC')
  const decisions=db.prepare('SELECT * FROM creative_decisions WHERE work_id=? ORDER BY seq')
  const duplicate=db.prepare('SELECT request_hash,id FROM creative_drafts WHERE request_id=?')
  const add=db.prepare('INSERT INTO creative_drafts(work_id,kind,platform,id,version,created,payload,request_id,request_hash) VALUES(?,?,?,?,?,?,?,?,?)')
  const choose=db.prepare('INSERT INTO creative_decisions(work_id,kind,platform,draft_id,action,created) VALUES(?,?,?,?,?,?)')
  function list(workId) {
    const streams=new Map()
    function stream(row) {
      const key=JSON.stringify([row.kind,row.platform])
      if(!streams.has(key)) streams.set(key,{revision:0,adoptedId:null})
      return streams.get(key)
    }
    const rows=drafts.all(workId)
    for(const row of rows) stream(row).revision++
    for(const row of decisions.all(workId)) {
      const s=stream(row);s.revision++;s.adoptedId=row.action==='adopt'?row.draft_id:null
    }
    return {items:rows.map(row=>({workId,id:row.id,kind:row.kind,platform:row.platform,version:row.version,createdAt:row.created,
      ...JSON.parse(row.payload),...stream(row),adopted:stream(row).adoptedId===row.id}))}
  }
  function run(body,decision=false) {
    const {workId,action,kind,platform='',revision}=body
    if(!plain(workId,200)) return issue('请选择作品。')
    const scan=catalog(),work=scan.data.works.find(w=>w.id===workId)
    if(!work) return issue('未找到对应作品。',404)
    const valid=p=>plain(p,64) && p!=='stickers' && (Object.hasOwn(work.channels,p) || Object.hasOwn(work.platformMaterials??{},p))
    const get=p=>{
      const d=publishDetails(workId,p,scan)
      if(d?.images && imageFilesProblem(d)) return null
      return d
    }
    if(action==='preflight') {
      if(!exact(body,['workId','action','platform']) || !valid(platform)) return issue('请选择有效渠道。')
      return {workId,...preflight(get(platform),platform,active(workId,platform))}
    }
    if(decision) {
      if(!exact(body,['action','workId','id','revision']) || !['adopt','undo'].includes(action)) return issue('决定无效。')
      const item=list(workId).items.find(i=>i.id===body.id)
      if(!item || item.revision!==revision || item.adopted===(action==='adopt')) return conflict()
      if(action==='adopt') {
        for(const m of item.materials??[]) {
          const current=valid(m.platform) && get(m.platform)
          if(!current || current.materialError || current.materialKey!==m.materialKey) return issue('素材已变化，请重新保存版本。',409)
        }
        if(item.platform && !valid(item.platform) || item.plans?.some(p=>!valid(p.platform))) return issue('作品渠道已变化。',409)
      }
      choose.run(workId,item.kind,item.platform,item.id,action,new Date().toISOString())
      return list(workId)
    }
    const fields=['action','workId','kind','platform','revision','title','content','author','requestId']
    if(kind==='material') fields.push('expectedKey')
    if(kind==='plan') fields.push('plans')
    if(action!=='save' || !exact(body,fields) || !kinds.includes(kind) || !Number.isSafeInteger(revision) || revision<0 ||
      !plain(body.title,200) || !plain(body.content,30000) || !plain(body.author,100) || !plain(body.requestId,100) || !/^[\w-]{8,100}$/.test(body.requestId) ||
      (['material','copy'].includes(kind)?!valid(platform):platform!=='')) return issue('请检查草稿类型、渠道、标题、正文、作者和版本。')
    const hash=createHash('sha256').update(JSON.stringify(fields.map(k=>body[k]))).digest('hex')
    const saved=duplicate.get(body.requestId)
    const all=list(workId).items
    if(saved) return saved.request_hash===hash ? {item:all.find(i=>i.id===saved.id),replayed:true} : issue('请求编号已用于其他草稿。',409)
    const latest=all.find(i=>i.kind===kind && i.platform===platform)
    if((latest?.revision??0)!==revision) return conflict()
    const payload={title:body.title,content:body.content,author:body.author}
    if(kind==='material') {
      const d=get(platform)
      if(!d?.materialKey || d.materialError || d.materialKey!==body.expectedKey ||
        contentKind(platform)==='video' && !d.assets.some(a=>a.role==='video')) return issue('素材无效或版本已变化。',409)
      payload.materials=[{platform,materialKey:d.materialKey,assets:d.assets.map(a=>({role:a.role,label:a.title??a.name??a.role}))}]
    }
    if(kind==='plan') {
      const p=body.plans
      if(!Array.isArray(p) || !p.length || p.length>24 || p.some(i=>!exact(i,['platform','action','scheduledAt']) || !valid(i.platform) ||
        !['publish','skip'].includes(i.action) || i.scheduledAt!==undefined && (i.action==='skip' || !validTime(i.scheduledAt))) ||
        new Set(p.map(i=>i.platform)).size!==p.length) return issue('发布计划的渠道、动作或北京时间无效。')
      payload.plans=p
    }
    const id=randomUUID()
    add.run(workId,kind,platform,id,(latest?.version??0)+1,new Date().toISOString(),JSON.stringify(payload),body.requestId,hash)
    return {item:list(workId).items[0]}
  }
  // One summary per stream; never send all draft bodies to the work list.
  const summaries=db.prepare(`WITH latest AS (
    SELECT max(seq) seq FROM creative_drafts GROUP BY work_id,kind,platform
  ), picks AS (
    SELECT max(seq) seq FROM creative_decisions GROUP BY work_id,kind,platform
  ) SELECT d.work_id workId,d.kind,d.platform,d.id,d.version,d.created createdAt,
    json_extract(d.payload,'$.title') title,a.id adoptedId,a.version adoptedVersion
    FROM latest JOIN creative_drafts d ON latest.seq=d.seq
    LEFT JOIN (SELECT c.* FROM picks JOIN creative_decisions c ON c.seq=picks.seq WHERE c.action='adopt') p
      ON p.work_id=d.work_id AND p.kind=d.kind AND p.platform=d.platform
    LEFT JOIN creative_drafts a ON a.id=p.draft_id ORDER BY d.seq DESC`)
  return {summary:()=>({items:summaries.all()}),list,run:(body,decision)=>body.action==='preflight' ? run(body,false) : transaction(()=>run(body,decision))}
}
