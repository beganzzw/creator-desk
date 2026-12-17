import { readXhsList } from './scripts/sync-xhs-list.mjs'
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
function eligible(p, now, auto) {
  if (!p.account || p.platform!=='xhs' || p.contentType && p.contentType!=='video' || p.imageTaskId) return false
  if (waiting.has(p.status)) return true
  // Only repair recent, unverified local entries. Never reopen a native receipt.
  return !auto && p.status==='published' && !p.verified && !p.platformWorkId && !p.receiptEvidence && !p.url && time(p.publishedAt)>now-24*60*minute
}
export function reconcile({plan, title, rows, now, duplicateTitle, reserved}) {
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
  if (!plan.publicationSync && norm(r.title)!==norm(title)) throw Error('平台标题与本地不一致')
  if (!ids.length && !r.complete) throw Error('平台列表不完整，无法确认唯一标题')
  if (!ids.length && r.title!==title && time(plan.scheduledAt)!==time(r.at)) throw Error('标题与预约时间均不一致')
  if (plan.status==='published' && r.status==='published' && time(plan.publishedAt)===time(r.at)) return plan
  if (plan.status==='published' && r.status!=='booked') throw Error('保留已有发布登记')
  const at=time(r.at)
  if (['booked','published'].includes(r.status) && (!Number.isFinite(at) || (r.status==='booked' ? at<=now : at>now))) throw Error('平台时间与状态不符，等待核实')
  if (!ids.length && r.status!=='booked' && !(Math.abs(time(plan.scheduledAt || plan.submittedAt)-at)<=60*minute)) throw Error('同名笔记与原登记时间差距过大')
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
  } else if (['cancelled','failed'].includes(r.status)) {
    if (!plan.publicationSync || !ids.length) throw Error('需先核实原预约身份')
    next.status='pending';delete next.scheduledAt;delete next.publishedAt;delete next.submittedAt;delete next.reportedWorkId
    next.note=[plan.note,r.status==='failed'?'平台审核未通过':'平台已取消预约'].filter(Boolean).join(' · ')
  } else throw Error('平台状态不明确')
  return next
}

export function createPublicationSync({db,transaction,plans,savePlan,binding,active,drafts,clock=Date.now,read=readXhsList,enabled=true}) {
  db.exec(`CREATE TABLE IF NOT EXISTS publication_sync_state(id INTEGER PRIMARY KEY,automatic INTEGER NOT NULL,last TEXT);
    INSERT OR IGNORE INTO publication_sync_state VALUES(1,1,NULL);
    CREATE TABLE IF NOT EXISTS publication_sync_history(seq INTEGER PRIMARY KEY,at TEXT,work_id TEXT,platform TEXT,old TEXT,current TEXT,evidence TEXT)`)
  const prefs=db.prepare('SELECT * FROM publication_sync_state WHERE id=1')
  const history=db.prepare('INSERT INTO publication_sync_history(at,work_id,platform,old,current,evidence) VALUES(?,?,?,?,?,?)')
  const known=db.prepare("SELECT native_id FROM traffic_account_ids WHERE platform='xhs' AND account=?")
  const bound=db.prepare("SELECT work,account,json_extract(payload,'$.id') AS id FROM traffic_bindings WHERE platform='xhs'")
  const blocked=db.prepare("SELECT 1 FROM traffic_login_blocks WHERE platform='xhs' AND account=?")
  let running=false,timer,stopped=false,nextCheck=0
  const all=()=>plans.all().map(x=>JSON.parse(x.payload)).filter(p=>p.platform==='xhs')
  function state(){const s=prefs.get();return {running,automatic:Boolean(s.automatic),platforms:[{id:'xhs',name:'小红书'}],last:JSON.parse(s.last)}}
  function accountFor(account){
    const b=binding('xhs',account),id=known.get(account)?.native_id
    if (id && b && id!==b.nativeId) throw Error('绑定账号与历史采集身份冲突')
    const nativeId=b?.nativeId || id
    if (!native(nativeId)) throw Error('缺少已核实的小红书账号，请先绑定')
    return {account,nativeId,accountBinding:b || undefined}
  }
  async function run(auto) {
    const issues=[]; let changed=0,checked=0,loginRequired=false
    try {
      const candidates=all().filter(p=>eligible(p,clock(),auto))
      const before=drafts()
      for(const account of new Set(candidates.map(p=>p.account))){
        if(stopped || auto&&!state().automatic) break
        try {
          if(auto && blocked.get(account)) throw Error('等待登录后核对')
          const job=accountFor(account)
          const batch=candidates.filter(p=>p.account===account)
          const view=await read({...job,interactive:!auto})
          if(stopped || auto&&!state().automatic) break
          if(view.identity?.nativeType!=='xhs.user' || !view.identity.profileId || view.identity.nativeId!==job.nativeId || view.account!==account || !Array.isArray(view.rows)) throw Error('小红书账号或列表未核实')
          const rows=view.rows.map(r=>({...r,status:({scheduled:'booked',reviewing:'queued'})[r.status] || r.status,at:r.time?.slice(0,16),complete:view.complete===true}))
          const committed=transaction(()=>{
            if(!same(job,accountFor(account))) throw Error('读取期间账号绑定发生变化')
            const current=all(),after=drafts(),links=bound.all();let count=0
            for(const p of batch){
              const id=p.workId,d=before.get(id),title=p.platformTitle||d?.title
              checked++
              let next
              try {
                if(!d || !same(p,current.find(x=>x.workId===id)) || !same(d,after.get(id)) || active(id)) throw Error('任务、登记或素材已变更，暂不覆盖')
                if(p.materialKey && p.materialKey!==d.materialKey) throw Error('登记后素材有变更，需核对原稿')
                if(d.protected || d.account && d.account!==account || p.accountIdentity && p.accountIdentity.nativeId!==job.nativeId || p.publicationSync?.nativeId && p.publicationSync.nativeId!==job.nativeId) throw Error('已有发布证据或账号冲突')
                const reserved=new Set([...links.filter(l=>l.work!==id).map(l=>l.id),...current.filter(x=>x.workId!==id).flatMap(x=>[x.platformWorkId,x.reportedWorkId,x.publicationSync?.id])])
                const duplicateTitle=[...after].some(([key,o])=>key!==id && norm(o.title)===norm(title)) || current.some(o=>o.workId!==id && norm(o.platformTitle)===norm(title))
                next=reconcile({plan:p,title,rows,now:clock(),duplicateTitle,reserved})
                if(next===p) continue
                if(links.some(l=>l.work===id && (l.id && l.id!==next.publicationSync.id || l.account!==account))) throw Error('与既有流量记录冲突')
                next.publicationSync.nativeId=job.nativeId
                next.accountIdentity=view.identity
              }catch(e){issues.push(`${title||id} · ${e.message}`);continue}
              if(same(p,next)) continue
              const json=JSON.stringify(next)
              history.run(new Date(clock()).toISOString(),id,'xhs',JSON.stringify(p),json,JSON.stringify(next.publicationSync))
              savePlan.run(id,'xhs',json);count++
            }
            return {count}
          })
          changed+=committed.count
        }catch(e){
          if(e.message==='login_required') loginRequired=true
          const reasons={login_required:'小红书登录已失效，请在绑定的浏览器环境登录',account_mismatch:'登录账号与绑定身份不一致',account_unverified:'未能确认登录账号',unverified_result:'无法核实笔记管理列表',profile_unavailable:'绑定的浏览器环境不可用',browser_control_required:'浏览器未授权读取',browser_unavailable:'浏览器不可用'}
          issues.push(`${account} · ${reasons[e.message] || e.message}`)
        }
      }
    } catch {issues.push('本地记录读取异常，请重试')}
    finally {
      running=false
      const last={at:new Date(clock()).toISOString(),checked,changed,issues,loginRequired,message:`小红书核对 ${checked} 条，更新 ${changed} 条`}
      db.prepare('UPDATE publication_sync_state SET last=? WHERE id=1').run(JSON.stringify(last))
      nextCheck=clock()+(issues.length?30:10)*minute
    }
  }
  function auditManual(previous,plan){
    if(!previous || previous.status===plan.status && previous.scheduledAt===plan.scheduledAt && previous.platformTitle===plan.platformTitle) return
    history.run(new Date(clock()).toISOString(),plan.workId,'xhs',JSON.stringify(previous),JSON.stringify(plan),JSON.stringify({source:'manual'}))
  }
  function request(body,auto=false){
    if(typeof body?.automatic==='boolean'){
      db.prepare('UPDATE publication_sync_state SET automatic=? WHERE id=1').run(Number(body.automatic));return state()
    }
    if(!['all','xhs'].includes(body?.platform)) return {error:'暂不支持该平台的预约核对'}
    if(!running&&!stopped){running=true;void run(auto)}
    return state()
  }
  function tick(){
    if(running||stopped||!state().automatic||state().last?.loginRequired) return
    const now=clock(), pending=all().filter(p=>eligible(p,now,true))
    const last=Date.parse(state().last?.at)||0
    const due=pending.some(p=>time(p.scheduledAt)<=now && time(p.scheduledAt)>last)
    if(pending.length && (due || now>=nextCheck && now-last>=10*minute)) request({platform:'all'},true)
  }
  return {state,request,auditManual,active:()=>running,start(){if(enabled&&!timer)timer=setInterval(tick,minute).unref()},stop(){stopped=true;clearInterval(timer)},tick}
}
