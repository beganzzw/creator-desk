import { validAccountIdentity, browserSessionMessages } from './account-bindings.mjs'
import { readXhsList } from './scripts/sync-xhs-list.mjs'
import { createMonitorStore } from './work-monitor-store.mjs'

const hour = 3600000
const labels = {violation:'违规', limited:'限制推荐', removed:'已下架', private:'仅自己可见', deleted:'已删除'}
const validId = value => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value)
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b)
function due(item, now) {
  const age = now - Date.parse(String(item.publishedAt || '').replace(' ','T') + '+08:00')
  const hours = item.error ? 1 : item.flags.length ? 2 : age < 24*hour ? 1 : age < 168*hour ? 6 : age < 720*hour ? 24 : 168
  return !item.checkedAt || now - Date.parse(item.checkedAt) >= hours*hour
}

// Publication receipts are read-only. Each observation belongs to one author and one note.
export function createWorkMonitor({db, plans, binding, titles, legacy, busy, clock=Date.now, read=readXhsList, allowTimer=true}) {
  const store = createMonitorStore(db)
  db.exec(`CREATE TABLE IF NOT EXISTS work_monitor_settings (
    id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL, last_at TEXT NOT NULL, error TEXT NOT NULL);
    INSERT OR IGNORE INTO work_monitor_settings VALUES(1,0,'','')`)
  const prefs = db.prepare('SELECT * FROM work_monitor_settings WHERE id=1')
  const finish = db.prepare('UPDATE work_monitor_settings SET last_at=?,error=? WHERE id=1')
  const known = db.prepare("SELECT native_id FROM traffic_account_ids WHERE platform='xhs' AND account=?")
  const links = db.prepare("SELECT work,account,json_extract(payload,'$.id') AS id FROM traffic_bindings WHERE platform='xhs'")
  const blocked = db.prepare("SELECT 1 FROM traffic_login_blocks WHERE platform='xhs' AND account=?")
  let timer, running=false, stopped=false
  function targets() {
    const names = titles()
    const candidates = new Map(legacy().map(p=>[p.workId,p]))
    for (const {payload} of plans.all()) {
      const p=JSON.parse(payload)
      if (p.platform==='xhs') candidates.set(p.workId,p)
    }
    const matches = new Map(links.all().map(l=>[l.work,l]))
    const result=[], seen=new Map()
    for (const p of candidates.values()) {
      if (p.status!=='published') continue
      const workId=p.workId, link=matches.get(workId), account=p.account || link?.account || ''
      const accountBinding=account && binding('xhs',account) || undefined
      const identities = new Set([accountBinding?.nativeId,known.get(account)?.native_id,p.accountIdentity?.nativeId,p.publicationSync?.nativeId].filter(Boolean))
      const nativeId=accountBinding?.nativeId || known.get(account)?.native_id
      const ids = new Set([p.platformWorkId,p.publicationSync?.id,p.reportedWorkId,link?.id].filter(Boolean))
      const id=ids.values().next().value || ''
      let issue=''
      if (!account || !validAccountIdentity('xhs',{nativeType:'xhs.user',nativeId})) issue='缺少已核实的小红书账号'
      else if (identities.size!==1 || link && link.account!==account) issue='账号与历史记录冲突'
      else if (!validId(id)) issue='缺少有效的笔记编号'
      else if (ids.size!==1) issue='笔记编号与历史记录冲突'
      const key=JSON.stringify([workId,nativeId || account,id])
      const target={key,workId,account,id,issue,nativeId,accountBinding,publishedAt:p.publishedAt,title:names.get(workId) || p.platformTitle || workId}
      if (id && seen.has(id)) target.issue=seen.get(id).issue='同一笔记关联了多件作品'
      seen.set(id,target)
      result.push(target)
    }
    return result
  }
  function item(t) {
    const {workId,title,account,id}=t, state=store.get(t.key)
    return {workId,title,account,id,...state,error:t.issue || state.error || ''}
  }
  function state() {
    const {enabled,last_at:lastAt,error}=prefs.get()
    return {enabled:!!enabled,lastAt,error,running,items:targets().map(item)}
  }
  function notices(now) {
    const result=[]
    for (const t of targets()) {
      const event=store.notices(t.key)[0]
      if (!event) continue
      const pending=event.flags.length>0
      result.push({id:`work-monitor:xhs:${t.workId}`,key:`${t.id}:${event.at}`,at:now,
        title:t.title,platform:'xhs',category:'作品状态',pending,preference:pending?'failure':'published',
        summary:`小红书 · ${pending?event.flags.map(f=>labels[f]).join('、'):'已恢复'} · ${t.account}`,
        action:'查看作品',target:{kind:'work',workId:t.workId}})
    }
    return result
  }
  const canRun = auto => !stopped && (!auto || prefs.get().enabled)
  const stamp = () => new Date(clock()).toISOString()
  async function run(auto=false) {
    if (running || !canRun(auto) || busy()) return false
    running=true
    try {
      const all=targets(), now=clock()
      const accounts=new Set(all.filter(t=>!auto || due({...item(t),publishedAt:t.publishedAt},now)).map(t=>t.account))
      if (!accounts.size && auto) return false
      let failures=0
      function fail(t,error) { store.fail(t.key,error,stamp()); failures++ }
      for (const account of accounts) {
        if (!canRun(auto)) break
        const batch=all.filter(t=>t.account===account && !t.issue)
        for (const t of all) if (t.account===account && t.issue) fail(t,t.issue)
        if (!batch.length) continue
        const {nativeId,accountBinding}=batch[0]
        let view, problem
        try {
          if (auto && blocked.get(account)) throw Error('login_required')
          view=await read({platform:'xhs',monitor:true,account,nativeId,accountBinding,interactive:!auto})
          if (!validAccountIdentity('xhs',view?.identity) || view.identity.nativeId!==nativeId || !view.identity.profileId ||
            accountBinding && view.identity.profileId!==accountBinding.profileId || view.account!==account || !Array.isArray(view.rows)) problem='未核实小红书账号或作品列表'
        } catch (e) { problem=Object.hasOwn(browserSessionMessages,e.message)?browserSessionMessages[e.message]:'读取小红书作品列表失败' }
        if (!canRun(auto)) break
        const current=new Map(targets().map(t=>[t.workId,t]))
        for (const t of batch) {
          if (!same(current.get(t.workId),t)) { failures++; continue }
          if (problem) { fail(t,problem); continue }
          const rows=view.rows.filter(r=>r.id===t.id)
          if (rows.length!==1) { fail(t,rows.length?'笔记编号重复':'本次列表未找到该笔记'); continue }
          const m=rows[0].monitor
          if (!Array.isArray(m?.flags) || m.flags.some(f=>!Object.hasOwn(labels,f)) || typeof m.clear!=='boolean' ||
              typeof m.evidence!=='string' || m.clear && m.flags.length) { fail(t,'无法核实笔记状态'); continue }
          store.record(t.key,{flags:Object.keys(labels).filter(f=>m.flags.includes(f)),clear:m.clear,evidence:m.evidence.slice(0,500)},stamp())
        }
      }
      if (canRun(auto)) finish.run(stamp(),failures?`${failures} 件作品未能核实状态`:'')
      return true
    } catch { finish.run(stamp(),'作品状态检测失败'); return false }
    finally { running=false }
  }
  function request(body) {
    if (Object.keys(body).length===1 && typeof body.enabled==='boolean') {
      db.prepare('UPDATE work_monitor_settings SET enabled=? WHERE id=1').run(Number(body.enabled))
    } else if (Object.keys(body).length) return {failure:'检测参数无效'}
    else if (running || stopped || busy()) return {failure:'正在执行其他采集或发布任务'}
    else void run()
    return state()
  }
  return {state,notices,request,run,active:()=>running,
    start(){ if (allowTimer && !timer) timer=setInterval(()=>void run(true),60000).unref() },
    stop(){ stopped=true; clearInterval(timer) }}
}
