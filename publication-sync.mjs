import { createHash } from 'node:crypto'
import { readXhsList } from './scripts/sync-xhs-list.mjs'
import { basePlatform, contentKind, canSyncPublication, publicationPlatforms as platforms } from './content-key.mjs'
import { validAccountIdentity, browserSessionMessages } from './account-bindings.mjs'
import { nativeTypes } from './scripts/browser-account-session.mjs'
const minute = 60000
const native = id => typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id)
function time(value) {
  const wall = value?.replace(' ','T')
  if (!/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(wall)) return NaN
  const ms = Date.parse(wall+'+08:00')
  return isFinite(ms) && new Date(ms+28800000).toISOString().slice(0,16) === wall ? ms : NaN
}
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
const norm = title => title?.trim().normalize('NFC').replace(/(?<=[a-zA-Z]) +(?=\p{Script=Han})|(?<=\p{Script=Han}) +(?=[a-zA-Z])/gu,'')
const waiting = new Set(['booked','queued','review'])
const unverifiedManual = p => !p.verified && !p.platformWorkId && !p.receiptEvidence && !p.url && !p.publicationSync?.id
function eligible(p, now) {
  if (!p.account || !canSyncPublication(p.platform) || p.contentType && p.contentType!==contentKind(p.platform) || p.imageTaskId) return false
  if (waiting.has(p.status)) return true
  // Reconcile recent unverified manual entries with platform truth automatically. Never reopen a native receipt.
  return p.status==='published' && unverifiedManual(p) && time(p.publishedAt)>now-24*60*minute
}
// An observation can update moderation without replacing the original appointment.
// Never bind a rejection to a work by title, or infer cancellation from a missing card.
function moderationTransition(plan, row, now) {
  if (!waiting.has(plan.status)) return
  const known = plan.publicationSync?.id || plan.platformWorkId || plan.reportedWorkId
  const identified = row.id && row.id === known
  const scheduled = plan.status === 'booked'
  if (row.status === 'failed' || row.status === 'cancelled') {
    if (!identified || !plan.publicationSync?.id && !plan.platformWorkId && !plan.materialKey) throw Error('需先核实原预约或审核作品编号')
    const failed = row.status === 'failed'
    const next = {...plan, status:'pending', platformTitle:row.title || plan.platformTitle,
      publicationSync:{id:row.id, title:row.title || plan.platformTitle, status:row.status,
        observedAt:new Date(now).toISOString(), previousScheduledAt:plan.scheduledAt || ''}}
    delete next.reviewStatus
    if (failed && row.reviewStatus==='failed') next.reviewStatus='failed'
    if (!failed) delete next.scheduledAt
    if (row.uploadStatus==='uploaded') next.uploadStatus='uploaded'
    return next
  }
  if (scheduled && row.status==='queued') {
    if (!identified || !Number.isFinite(time(plan.scheduledAt)) || row.at && !(time(row.at)<=now)) {
      throw Error('审核中，未核实原预约编号或送审时间，保留原预约')
    }
    return {...plan, reviewStatus:'reviewing', platformTitle:row.title || plan.platformTitle,
      ...(row.uploadStatus==='uploaded' && {uploadStatus:'uploaded'}),
      publicationSync:{id:row.id,title:row.title || plan.platformTitle,status:'queued',at:row.at || '',reviewStatus:'reviewing'}}
  }
  if (!scheduled && row.status==='booked' && identified && time(row.at)>now) {
    return observedPhases({...plan,status:'booked',scheduledAt:row.at.replace(' ','T'),platformTitle:row.title || plan.platformTitle,
      publicationSync:{id:row.id,title:row.title || plan.platformTitle,status:'booked',at:row.at}}, row)
  }
}

function observedPhases(next,row) {
  if (row.reviewStatus==='failed' || row.reviewStatus==='reviewing' && row.status==='published' ||
      row.reviewStatus==='approved' && row.status==='queued') throw Error('平台审核与发布状态冲突，保留原登记')
  if (row.uploadStatus==='uploaded') next.uploadStatus='uploaded'
  if (row.status==='queued') next.reviewStatus='reviewing'
  else if (['reviewing','approved'].includes(row.reviewStatus)) next.reviewStatus=row.reviewStatus
  else if (row.status==='published' && next.reviewStatus!=='approved') delete next.reviewStatus
  if (row.reviewStatus) next.publicationSync.reviewStatus=row.reviewStatus
  if (row.uploadStatus==='uploaded') next.publicationSync.uploadStatus='uploaded'
  return next
}

export function moderationNotices(plans,titles,now) {
  const items=[]
  for (const {payload} of plans) {
    const p=JSON.parse(payload), evidence=p.publicationSync
    if (p.status!=='pending' || !canSyncPublication(p.platform) || !evidence?.id || !evidence.observedAt ||
        !['failed','cancelled'].includes(evidence.status)) continue
    const failure=evidence.status==='failed'
    const kind=contentKind(p.platform)
    const label=kind==='image_set'?'图片':kind==='article'?'文章':'视频'
    items.push({id:`moderation:${p.workId}:${p.platform}`,key:`${evidence.status}:${evidence.id}:${evidence.observedAt}`,
      title:titles.get(p.workId) || p.platformTitle || p.workId, platform:basePlatform(p.platform), category:'发布核对',at:now,
      summary:`${label} · ${failure?(p.reviewStatus==='failed'?'审核未通过':'发布失败'):'平台已取消预约'} · ${p.account}`,pending:true,
      preference:failure?'failure':'attention',action:'查看作品',target:{kind:'work',workId:p.workId}})
  }
  return items
}

export function reconcile({plan, title, rows, now, duplicateTitle, reserved, pinPublished=false}) {
  const ids = [plan.platformWorkId,plan.reportedWorkId,plan.publicationSync?.id].filter(Boolean)
  if (plan.url) {
    const id = plan.url.match(/^https:\/\/(?:www\.)?xiaohongshu\.com\/(?:explore|discovery\/item)\/([a-f0-9]{24})(?:[?#/]|$)/i)?.[1]
    if (!id) throw Error('原链接无法确定笔记 ID')
    ids.push(id)
  }
  if (new Set(ids).size>1 || ids.some(id=>!native(id))) throw Error('原笔记 ID 冲突')
  if (!ids.length && (!title || duplicateTitle)) throw Error('本地标题缺失或同名')
  const matches = rows.filter(r=>ids.length ? r.id===ids[0] : norm(r.title)===norm(title))
  if (matches.length!==1) throw Error(matches.length?'平台有多条匹配记录':'本次列表未找到完全匹配的笔记')
  const r=matches[0]
  if (!native(r.id) || reserved.has(r.id) || rows.filter(x=>x.id===r.id).length!==1 || r.contentType!=='video' || !r.title) throw Error('作品类型或笔记 ID 冲突')
  if (!plan.publicationSync?.id && norm(r.title)!==norm(title)) throw Error('平台标题与本地不一致')
  if (!ids.length && !r.complete) throw Error('平台列表不完整，无法确认唯一标题')
  if (!ids.length && r.title!==title && time(plan.scheduledAt)!==time(r.at)) throw Error('标题与预约时间均不一致')
  const transition=moderationTransition(plan,r,now)
  if (transition) return transition
  const manualOverride = unverifiedManual(plan) && r.title===title && (plan.status==='published' || plan.source==='manual' && waiting.has(plan.status))
  const samePublication=plan.status==='published' && r.status==='published' && time(plan.publishedAt)===time(r.at)
  if (samePublication && !pinPublished) return plan
  if (plan.status==='published' && !samePublication && r.status!=='booked' && !manualOverride) throw Error('保留已有发布登记')
  const at=time(r.at)
  if (['booked','published'].includes(r.status) && (!Number.isFinite(at) || (r.status==='booked' ? at<=now : at>now))) throw Error('平台时间与状态不符，等待核实')
  if (r.status==='queued' && r.at && (!Number.isFinite(at) || at>now)) throw Error('平台时间与状态不符，等待核实')
  if (!ids.length && r.status!=='booked' && !manualOverride && !(Math.abs(time(samePublication ? plan.publishedAt : plan.scheduledAt || plan.submittedAt)-at)<=60*minute)) throw Error('同名笔记与原登记时间差距过大')
  const next={...plan,platformTitle:r.title,publicationSync:{id:r.id,status:r.status,at:r.at,title:r.title}}
  if (r.status==='booked') {
    next.status='booked';next.scheduledAt=r.at.replace(' ','T')
    delete next.publishedAt
    if (plan.status==='published') delete next.submittedAt
  } else if (r.status==='published') {
    next.status='published';next.platformWorkId=r.id;next.publishedAt=r.at.replace('T',' ')
    next.url=`https://www.xiaohongshu.com/explore/${r.id}`
    next.receiptEvidence=`小红书笔记管理已发布 · ${r.title} · ${r.id} · ${next.publishedAt} 北京时间`
    next.source='platform';next.verified=true
  } else if (r.status==='queued') {
    next.status='queued';delete next.publishedAt;delete next.scheduledAt
    if (Number.isFinite(at)) next.submittedAt=r.at.replace('T',' ')
  } else throw Error('平台状态不明确')
  return observedPhases(next,r)
}

const plain = text => String(text || '').normalize('NFC').replace(/\s+/gu,' ').trim()
export function reconcileWechat({plan,title,draft,rows,now,duplicateTitle,reserved}) {
  const wx=basePlatform(plan.platform)==='wechat',kind=contentKind(plan.platform)
  const ids=[plan.platformWorkId,plan.reportedWorkId,plan.publicationSync?.id].filter(Boolean)
  const validId=wx?/^[1-9]\d{0,19}:[1-9]\d{0,2}$/:/^(?:export\/)?[\w-]{1,128}$/
  if(new Set(ids).size>1 || ids.some(id=>!validId.test(id))) throw Error('原作品编号冲突')
  const caption=plain(draft.body),withTags=plain(`${caption} ${draft.topics||''}`)
  const matches=rows.filter(r=>r.contentType===kind && (ids.length ? r.id===ids[0] :
    r.title ? plain(r.title)===plain(title) : !wx && caption.length>=12 && [caption,withTags].includes(plain(r.body))))
  // Channels can replace the scheduled export ID on publication. Require the original
  // booking (synced or unverified manual with export ID), exact minute, unique short title and full caption.
  const prior=plan.publicationSync, exportId=id=>/^export\/[\w-]{20,120}$/.test(id)
  const syncedBooking=Boolean(prior?.status==='booked' && exportId(prior.id) &&
    prior.nativeId && prior.nativeId===plan.accountIdentity?.nativeId && prior.contentType==='video' &&
    plain(prior.title)===plain(title) && time(prior.at)===time(plan.scheduledAt))
  const manualBooking=Boolean(!prior && plan.source==='manual' && exportId(plan.reportedWorkId) &&
    (!plan.contentType || plan.contentType==='video') && Number.isFinite(time(plan.scheduledAt)))
  const bookingId=syncedBooking ? prior.id : manualBooking ? plan.reportedWorkId : ''
  if(!wx && !matches.length && plan.status==='booked' && bookingId &&
    !plan.verified && !plan.platformWorkId && !plan.receiptEvidence && !plan.url && !duplicateTitle &&
    title && !reserved.has(bookingId) && !rows.some(row=>row.id===bookingId) && caption.length>=12) {
    const scheduledMs=time(plan.scheduledAt)
    const candidates=rows.filter(row=>row.contentType==='video' && (plain(row.title)===plain(title) || [caption,withTags].includes(plain(row.body))))
    const [row]=candidates
    if(candidates.length===1 && row.status==='published' && exportId(row.id) && time(row.at)===scheduledMs &&
      plain(row.title)===plain(title) && [caption,withTags].includes(plain(row.body))) matches.push(row)
  }
  if(matches.length!==1) throw Error(matches.length?'同类型作品不唯一':'列表中没有匹配的同类型作品')
  const r=matches[0],at=time(r.at),expected=time(plan.scheduledAt || plan.submittedAt)
  if(!plan.publicationSync?.id && (duplicateTitle || !title)) throw Error('本地作品同名或标题缺失')
  if(!plan.publicationSync?.id && r.title && plain(r.title)!==plain(title)) throw Error('平台标题不一致')
  if(r.id && (!validId.test(r.id) || reserved.has(r.id) || rows.filter(v=>v.id===r.id).length!==1)) throw Error('平台作品编号无效或已被占用')
  if(plan.url && plan.url!==r.url) throw Error('原作品链接与平台不一致')
  const manualOverride = unverifiedManual(plan) && (plan.status==='published' || plan.source==='manual' && waiting.has(plan.status))
  const channelsCorroborated = !wx && Boolean(r.id) && Boolean(r.title) && plain(r.title)===plain(title) &&
    caption.length>=12 && [caption,withTags].includes(plain(r.body))
  if(plan.status==='published' && !manualOverride) {
    if(r.status==='booked') throw Error(`后台显示预约 ${r.at}，与本地已发布登记冲突，请核实`)
    if(r.status!=='published' || at!==time(plan.publishedAt)) throw Error('保留已有发布登记，平台时间或状态不一致')
    return plan
  }
  if(!wx && !r.title && (!caption || ![caption,withTags].includes(plain(r.body)))) throw Error('视频号完整描述不一致')
  const transition=moderationTransition(plan,r,now)
  if (transition) return transition
  if(!Number.isFinite(at) || !plan.publicationSync?.id && !manualOverride && !(Math.abs(at-expected)<=(plan.status==='booked'?0:5*minute))) throw Error('平台时间与登记时间不符')
  if(!wx && !ids.length && !r.complete && !channelsCorroborated) throw Error('视频列表不完整，无法确认唯一作品')
  if(r.status==='booked' && (at<=now || !manualOverride && plan.status!=='booked')) throw Error('平台仍显示预约，等待核实')
  if(r.status==='published' && !manualOverride && plan.status==='booked' && at<expected) throw Error('发表时间早于预约时间')
  if(r.status==='published' && at>now) throw Error('实际发表时间不能在未来')
  if(!['booked','published','queued'].includes(r.status)) throw Error('平台状态不明确')
  if(r.status==='queued' && (at>now || !r.id)) throw Error('审核记录缺少有效时间或作品编号')
  if(wx && r.status==='published' && !r.url) throw Error('未确认公众号公开链接')
  if(r.status==='published' && !r.id) throw Error('已匹配视频描述与时间，缺少平台作品编号，保留原登记')
  if(r.url && !(wx ? /^https:\/\/mp\.weixin\.qq\.com\/s\/[\w-]{1,128}$/ : /^https:\/\/(?:channels\.weixin\.qq\.com\/(?:web\/)?feed|weixin\.qq\.com\/sph)\/[\w-]{1,128}$/).test(r.url)) throw Error('未确认公开链接')
  const next={...plan,platformTitle:r.title||title,publicationSync:{id:r.id||'',status:r.status,at:r.at,title:r.title||title,contentType:kind}}
  next.status=r.status
  if(r.status==='published') {
    if(bookingId && bookingId!==r.id) next.publicationSync.bookingId=bookingId
    next.publishedAt=r.at.replace('T',' ');next.platformWorkId=r.id
    if(r.url) next.url=r.url
    next.receiptEvidence=`${wx?'公众号':'视频号'}已发表 · ${next.platformTitle} · ${r.id} · ${next.publishedAt} 北京时间`
    next.source='platform';next.verified=true
  } else {
    delete next.publishedAt
    if(r.status==='booked') {
      next.scheduledAt=r.at.replace(' ','T')
      if(plan.status==='published') delete next.submittedAt
    } else {delete next.scheduledAt;next.submittedAt=r.at.replace('T',' ')}
  }
  return observedPhases(next,r)
}

const nativePatterns = {
  douyin:/^[1-9]\d{0,19}$/, bilibili:/^BV[A-Za-z0-9]{10}$/, youtube:/^[\w-]{11}$/,
  zhihu:/^[1-9]\d{0,31}$/, kuaishou:/^[A-Za-z0-9][\w-]{0,127}$/,
}
function publicLinks(key,id) {
  switch(key) {
    case 'douyin':return [`https://www.douyin.com/video/${id}`]
    case 'douyin__image_set':return [`https://www.douyin.com/note/${id}`]
    case 'bilibili':return [`https://www.bilibili.com/video/${id}`]
    case 'youtube':return [`https://www.youtube.com/watch?v=${id}`,`https://www.youtube.com/shorts/${id}`]
    case 'zhihu':return [`https://www.zhihu.com/zvideo/${id}`,`https://www.zhihu.com/pin/${id}`]
    case 'zhihu__article':return [`https://zhuanlan.zhihu.com/p/${id}`]
    case 'kuaishou':return [`https://www.kuaishou.com/short-video/${id}`]
    default:return []
  }
}

// A reported ID narrows the search. Only a previous native observation permits
// following a schedule change or a long review without initial time agreement.
export function reconcileNative({plan,title,rows,now,duplicateTitle,reserved}) {
  const key=plan.platform,platform=basePlatform(key),kind=contentKind(key)
  const valid=id=>typeof id==='string' && nativePatterns[platform]?.test(id)
  const prior=plan.publicationSync?.id
  const ids=[prior,plan.reportedWorkId,plan.platformWorkId].filter(Boolean)
  if(!canSyncPublication(key) || plan.contentType && plan.contentType!==kind || ids.some(id=>!valid(id)) || new Set(ids).size>1) throw Error('原作品编号或渠道冲突')
  if(!plain(title) || !ids.length && duplicateTitle) throw Error('本地标题缺失或同名')
  const matches=rows.filter(r=>r.contentType===kind && (ids.length?r.id===ids[0]:plain(r.title)===plain(title)))
  if(matches.length!==1) throw Error(matches.length?'平台存在同名或重复记录':'未找到具有明确状态和时间的同类型作品')
  const r=matches[0],at=time(r.at),links=publicLinks(key,r.id)
  if(!valid(r.id) || reserved.has(r.id) || rows.filter(o=>o.id===r.id).length!==1) throw Error('作品编号无效、重复或已被占用')
  if(!ids.length && !r.complete) throw Error('列表不完整，无法确认唯一标题')
  const biliCore=platform==='bilibili' && plan.reportedWorkId===r.id && plan.status==='booked' && !duplicateTitle
    ? title.trim().replace(/\s*[｜|][^｜|]{1,60}第\s*\d{1,4}\s*[期集]$/u,'').trim() : ''
  const omittedSeries=biliCore.length>=8 && plain(biliCore)===plain(r.title) &&
    !rows.some(o=>o.id!==r.id && [plain(title),plain(biliCore)].includes(plain(o.title)))
  if(!plain(r.title) || !prior && plain(r.title)!==plain(title) && !omittedSeries) throw Error('平台标题不一致')
  if(plan.url && !links.includes(plan.url) || r.url && !links.includes(r.url)) throw Error('作品链接与编号或类型冲突')
  const transition=moderationTransition(plan,r,now)
  if (transition) return transition
  if(!['booked','queued','published'].includes(r.status) || !Number.isFinite(at) || (r.status==='booked')!==(at>now)) throw Error('平台状态或时间不明确')
  if(r.status==='published' && !links.includes(r.url)) throw Error('缺少已核实的作品链接')
  const manualOverride = unverifiedManual(plan) && (plan.status==='published' || plan.source==='manual' && waiting.has(plan.status))
  if(plan.status==='published' && !manualOverride) {
    if(r.status==='published' && at===time(plan.publishedAt)) return plan
    throw Error('平台状态或时间与已发布登记冲突，保留原登记')
  }
  if(!manualOverride) {
    const booked=plan.status==='booked',expected=time(booked?plan.scheduledAt:plan.submittedAt)
    if(!Number.isFinite(expected)) throw Error('缺少原预约或提交时间')
    if(booked && r.status==='queued' || !booked && r.status==='booked') throw Error('平台审核与预约状态冲突，保留原登记')
    if(r.status!=='booked' && at<expected || !prior && Math.abs(at-expected)>(booked?0:60*minute)) throw Error('平台时间与原登记不符')
  }
  const next={...plan,status:r.status,platformTitle:r.title,publicationSync:{id:r.id,title:r.title,status:r.status,at:r.at,contentType:kind}}
  if(r.status==='published') {
    next.platformWorkId=r.id;next.publishedAt=r.at.replace('T',' ');next.url=r.url
    next.source='platform';next.verified=true
    next.receiptEvidence=`${platforms[platform]}已发布 · ${r.title} · ${r.id} · ${next.publishedAt} 北京时间`
  } else if(r.status==='booked') {
    next.scheduledAt=r.at.replace(' ','T')
    delete next.publishedAt
    if(plan.status==='published') delete next.submittedAt
  } else {
    delete next.publishedAt;delete next.scheduledAt
    next.submittedAt=r.at.replace('T',' ')
  }
  return observedPhases(next,r)
}

async function readPlatform(job) {
  if(job.platform==='xhs') return readXhsList(job)
  const {readNativeList}=await import('./scripts/sync-native-list.mjs')
  return readNativeList(job)
}
export function createPublicationSync({db,transaction,plans,savePlan,binding,active,drafts,clock=Date.now,read=readPlatform,enabled=true}) {
  db.exec(`CREATE TABLE IF NOT EXISTS publication_sync_state(id INTEGER PRIMARY KEY,automatic INTEGER NOT NULL,last TEXT);
    INSERT OR IGNORE INTO publication_sync_state VALUES(1,1,NULL);
    CREATE TABLE IF NOT EXISTS publication_sync_history(seq INTEGER PRIMARY KEY,at TEXT,work_id TEXT,platform TEXT,old TEXT,current TEXT,evidence TEXT)`)
  const prefs=db.prepare('SELECT * FROM publication_sync_state WHERE id=1')
  const history=db.prepare('INSERT INTO publication_sync_history(at,work_id,platform,old,current,evidence) VALUES(?,?,?,?,?,?)')
  const known=db.prepare('SELECT native_id FROM traffic_account_ids WHERE platform=? AND account=?')
  const bound=db.prepare("SELECT work,platform,account,json_extract(payload,'$.id') AS id FROM traffic_bindings")
  const unblock=db.prepare('DELETE FROM traffic_login_blocks WHERE platform=? AND account=?')
  let running=false,timer,stopped=false,current=''
  const all=()=>plans.all().map(x=>JSON.parse(x.payload)).filter(p=>canSyncPublication(p.platform))
  function state(){
    const s=prefs.get(),last=JSON.parse(s.last),pending=all().filter(p=>eligible(p,clock(),true))
    const results=last?.results || (last?{xhs:last}:{})
    return {running,current,automatic:Boolean(s.automatic),platforms:Object.entries(platforms).map(([id,name])=>({id,name,
      pending:pending.filter(p=>basePlatform(p.platform)===id).length,last:results[id]||null})),last}
  }
  function accountFor(platform,account){
    const b=binding(platform,account),id=known.get(platform,account)?.native_id
    if(id && b && id!==b.nativeId) throw Error('绑定账号与历史采集身份冲突')
    const nativeId=b?.nativeId || id
    if(!validAccountIdentity(platform,{nativeType:nativeTypes[platform],nativeId})) throw Error('缺少已核实的账号，请先绑定')
    return {platform,account,nativeId,accountBinding:b || undefined}
  }
  const canRun=auto=>!stopped && (!auto || Boolean(prefs.get().automatic))
  async function scan(platform,auto,candidates,confirmation){
    const suggestions=[]
    const issues=[],workIssues=[],materialChanges=[],loginAccounts=[]
    let changed=0,checked=0
    current=platform
    for(const account of new Set(candidates.map(p=>p.account))){
      if(!canRun(auto)) break
      let job
      try {
        // A past traffic failure is not evidence of the current browser session.
        job=accountFor(platform,account)
        const batch=candidates.filter(p=>p.account===account)
        const channels=[...new Set(batch.map(p=>p.platform))]
        const snapshot=()=>new Map(channels.map(k=>[k,drafts(k)]))
        const before=snapshot()
        const targets=nativePatterns[platform]?batch.map(p=>({
          id:p.publicationSync?.id || p.platformWorkId || p.reportedWorkId || '',
          title:p.platformTitle || before.get(p.platform).get(p.workId)?.title || '',contentType:contentKind(p.platform),
        })):[]
        const view=await read({...job,targets,interactive:!auto})
        if(!canRun(auto)) break
        if(!validAccountIdentity(platform,view.identity) || !view.identity.profileId || view.identity.nativeId!==job.nativeId ||
          job.accountBinding && view.identity.profileId!==job.accountBinding.profileId || view.account!==account || !Array.isArray(view.rows)) throw Error('账号、环境或作品列表未核实')
        const rows=view.rows.map(r=>({...r,status:({scheduled:'booked',reviewing:'queued'})[r.status] || r.status,at:platform==='xhs'?r.time?.slice(0,16):r.time,complete:view.complete===true || r.complete===true && Boolean(nativePatterns[platform])}))
        const result=transaction(()=>{
          if(!same(job,accountFor(platform,account))) throw Error('读取期间账号绑定发生变化')
          unblock.run(platform,account)
          const saved=all().filter(p=>basePlatform(p.platform)===platform),after=snapshot(),links=bound.all().filter(l=>basePlatform(l.platform)===platform)
          let count=0
          for(const p of batch){
            const id=p.workId,key=p.platform,d=before.get(key).get(id),title=p.platformTitle||d?.title
            const own=o=>o.workId===id && o.platform===key
            checked++
            let next
            try {
              if(!d || !same(p,saved.find(own)) || !same(d,after.get(key).get(id)) || active(id,key)) throw Error('任务、登记或素材已变更，暂不覆盖')
              if(p.materialKey && p.materialKey!==d.materialKey) { materialChanges.push({workId:id,platform:key,title:title||id,account}); throw Error('登记后素材有变更，需核对原稿') }
              if(d.protected || d.account && d.account!==account || p.accountIdentity && (p.accountIdentity.nativeId!==job.nativeId || p.accountIdentity.profileId && p.accountIdentity.profileId!==view.identity.profileId) || p.publicationSync?.nativeId && p.publicationSync.nativeId!==job.nativeId) throw Error('已有发布证据或账号冲突')
              const reserved=new Set([...links.filter(l=>l.work!==id||l.platform!==key).map(l=>l.id),...saved.filter(x=>!own(x)).flatMap(x=>[x.platformWorkId,x.reportedWorkId,x.publicationSync?.id])])
              const duplicateTitle=[...after.get(key)].some(([k,o])=>k!==id && (norm(o.title)===norm(title) || platform==='channels' && d.body && plain(o.body)===plain(d.body))) || saved.some(o=>o.platform===key && !own(o) && norm(o.platformTitle)===norm(title))
              const match=platform==='xhs'?reconcile:nativePatterns[platform]?reconcileNative:reconcileWechat
              // A different title plus a different status is a suggestion only.
              // Regenerate the full evidence on explicit confirmation, never trust client fields.
              const alternate=d.workTitle
              const unbound=platform==='xhs' && p.status==='published' && !p.platformTitle && !p.reportedWorkId &&
                !p.publicationSync && !p.platformWorkId && !p.url && !p.verified && !p.receiptEvidence && p.source==='manual' &&
                !links.some(l=>l.work===id && l.platform===key) && !duplicateTitle && title && alternate
              const unique=unbound && !rows.some(r=>norm(r.title)===norm(title)) &&
                ![...after.get(key)].some(([k,o])=>k!==id && [o.title,o.workTitle].some(t=>norm(t)===norm(alternate))) &&
                !saved.some(o=>!own(o) && norm(o.platformTitle)===norm(alternate))
              const options={plan:p,title,draft:d,rows,now:clock(),duplicateTitle,reserved,pinPublished:platform==='xhs'}
              const proposed=unique ? rows.filter(r=>r.complete && r.contentType==='video' && r.title &&
                (r.title===alternate && r.status==='booked' || r.status==='published' && r.verifiedBy==='已发布' && time(r.at)===time(p.publishedAt))) : []
              if(proposed.length===1){
                const [row]=proposed
                if([...after.get(key)].some(([k,o])=>k!==id && [o.title,o.workTitle].some(t=>norm(t)===norm(row.title))) ||
                  saved.some(o=>!own(o) && norm(o.platformTitle)===norm(row.title))) throw Error('候选标题已关联其他作品')
                next=reconcile({...options,title:row.title})
                const {id:noteId,at,status}=next.publicationSync
                const token=createHash('sha256').update(JSON.stringify([p,d,view.identity,row])).digest('hex')
                if(confirmation!==token){
                  suggestions.push({token,workId:id,account,title,platformTitle:row.title,noteId,at,status,publishedAt:p.publishedAt,duration:row.duration})
                  throw Error(status==='booked'?'平台预约与本地已发布登记冲突':'同一发布时间的笔记标题不同，待确认')
                }
                next.publicationSync.confirmedByOperator=true
              } else {
                if(confirmation) throw Error('候选笔记或原登记已变化，请重新同步')
                next=match(options)
              }
              if(next===p) continue
              if(links.some(l=>l.work===id && l.platform===key && (l.id && l.id!==next.publicationSync.id || l.account!==account))) throw Error('与既有流量记录冲突')
              next.publicationSync.nativeId=job.nativeId
              next.accountIdentity=view.identity
            }catch(e){
              const issue=`${title||id} · ${e.message}`
              issues.push(issue)
              workIssues.push({workId:id,platform:key,title:d?.workTitle||title||id,platformTitle:title||'',message:e.message,issue})
              continue
            }
            if(same(p,next)) continue
            const json=JSON.stringify(next)
            history.run(new Date(clock()).toISOString(),id,key,JSON.stringify(p),json,JSON.stringify(next.publicationSync))
            savePlan.run(id,key,json);saved[saved.findIndex(own)]=next;count++
          }
          return {count}
        })
        changed+=result.count
      }catch(e){
        if(e.message==='login_required') loginAccounts.push(account)
        issues.push(`${account} · ${e.message==='login_required'?`${platforms[platform]}需要登录（${job?.accountBinding ? "绑定" : "默认"}浏览器环境）`:browserSessionMessages[e.message] || (e.message==='unverified_result'?'平台列表未能核实，请检查作品管理页':null) || (/^[\p{Script=Han}，、]+$/u.test(e.message)?e.message:'平台读取或本地保存失败，请重试')}`)
      }
    }
    return {at:new Date(clock()).toISOString(),checked,changed,issues,...(workIssues.length?{workIssues}:{}),...(materialChanges.length?{materialChanges}:{}),...(suggestions.length?{suggestions}:{}),loginRequired:loginAccounts.length>0,loginAccounts,...(auto && loginAccounts.length && {loginPageNeeded:true})}
  }
  async function run(auto,ids,confirmation){
    const results=Object.fromEntries(state().platforms.filter(p=>p.last).map(p=>[p.id,p.last]))
    const issues=[];let changed=0,checked=0,loginRequired=false
    try {
      for(const id of ids){
        if(!canRun(auto)) break
        const candidates=all().filter(p=>basePlatform(p.platform)===id && (confirmation ? p.workId===confirmation.workId : eligible(p,clock(),auto)))
        if(!candidates.length) continue
        const result=await scan(id,auto,candidates,confirmation?.token)
        if((auto || confirmation) && results[id]?.suggestions?.length) {
          const remaining=results[id].suggestions.filter(s=>s.workId!==confirmation?.workId && all().some(p=>p.workId===s.workId && p.platform===id && p.status==='published' && !p.verified && !p.platformTitle))
          if(remaining.length) result.suggestions=[...remaining,...(result.suggestions||[])]
        }
        if(auto && result.loginPageNeeded && results[id]?.loginRequired && !results[id].loginPageNeeded &&
          result.loginAccounts.every(account=>results[id].loginAccounts?.includes(account))) delete result.loginPageNeeded
        results[id]=result;changed+=result.changed;checked+=result.checked;loginRequired ||= result.loginRequired
        issues.push(...result.issues.map(message=>`${platforms[id]} · ${message}`))
      }
    }catch{issues.push('本地记录读取异常，请重试')}
    finally{
      running=false;current=''
      const last={at:new Date(clock()).toISOString(),checked,changed,issues,loginRequired,results,message:`${ids.length===1?platforms[ids[0]]:'全部平台'}核对 ${checked} 条，更新 ${changed} 条`}
      db.prepare('UPDATE publication_sync_state SET last=? WHERE id=1').run(JSON.stringify(last))
    }
  }
  function auditManual(previous,plan){
    if(!previous || previous.status===plan.status && previous.scheduledAt===plan.scheduledAt && previous.platformTitle===plan.platformTitle && previous.uploadStatus===plan.uploadStatus && previous.reviewStatus===plan.reviewStatus) return
    history.run(new Date(clock()).toISOString(),plan.workId,plan.platform,JSON.stringify(previous),JSON.stringify(plan),JSON.stringify({source:'manual'}))
  }
  function rebindMaterial(body) {
    const id = typeof body?.workId === 'string' ? body.workId : ''
    const key = typeof body?.platform === 'string' ? body.platform : ''
    const currentPlan = all().find(p => p.workId === id && p.platform === key)
    const currentDraft = drafts(key).get(id)
    if (!currentPlan || !currentDraft?.materialKey) return {error:'找不到待核对的作品或当前素材。'}
    if (currentPlan.verified || currentPlan.platformWorkId || currentPlan.publicationSync?.id) return {error:'已有平台作品证据，不能直接更新素材指纹。'}
    if (currentPlan.account && currentDraft.account && currentPlan.account !== currentDraft.account) return {error:'平台账号已变化，请先核对账号。'}
    const next = {...currentPlan, materialKey:currentDraft.materialKey, materialReboundAt:new Date(clock()).toISOString()}
    history.run(new Date(clock()).toISOString(), id, key, JSON.stringify(currentPlan), JSON.stringify(next), JSON.stringify({source:'operator',action:'rebind-material'}))
    savePlan.run(id,key,JSON.stringify(next))
    return {ok:true,workId:id,platform:key}
  }
  function request(body,auto=false){
    if(body?.action === 'rebind-material') {
      const result = rebindMaterial(body)
      if (result.error) return result
      if (!running && !stopped) { running=true; void run(false,[basePlatform(body.platform)]) }
      return state()
    }
    if(body?.confirmBooking!==undefined){
      const suggestion=state().platforms.find(p=>p.id==='xhs')?.last?.suggestions?.find(s=>s.token===body.confirmBooking)
      if(auto || body.platform!=='xhs' || !suggestion || running || stopped || !all().some(p=>p.workId===suggestion.workId && p.platform==='xhs' && p.status==='published')) return {error:'候选已失效或核对进行中，请重新同步'}
      running=true;void run(false,['xhs'],suggestion);return state()
    }
    if(typeof body?.automatic==='boolean'){
      db.prepare('UPDATE publication_sync_state SET automatic=? WHERE id=1').run(Number(body.automatic));return state()
    }
    if(typeof body?.platform!=='string' || body.platform!=='all' && !Object.hasOwn(platforms,body.platform)) return {error:'暂不支持该平台的预约核对'}
    if(!running&&!stopped){running=true;void run(auto,body.platform==='all'?Object.keys(platforms):[body.platform])}
    return state()
  }
  function tick(){
    if(running||stopped) return
    const s=state();if(!s.automatic) return
    const now=clock(),pending=all().filter(p=>eligible(p,now,true))
    const due=s.platforms.filter(({id,pending:count,last})=>{
      if(!count) return false
      const at=Date.parse(last?.at)||0
      return now-at>=(last?.issues?.length?30:10)*minute || pending.some(p=>basePlatform(p.platform)===id && time(p.scheduledAt)<=now && time(p.scheduledAt)>at)
    }).map(p=>p.id)
    if(due.length){running=true;void run(true,due)}
  }
  return {state,request,auditManual,active:()=>running,start(){if(enabled&&!timer)timer=setInterval(tick,minute).unref()},stop(){stopped=true;clearInterval(timer)},tick}
}
