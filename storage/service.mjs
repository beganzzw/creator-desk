import { randomUUID } from 'node:crypto'
import { statfs, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { discover } from './discovery.mjs'
import { inspectCache, removeCache, archiveEvidence } from './files.mjs'
import { acquire, busyReason } from './locks.mjs'
import { taskGuards, digest, folderFor } from './tasks.mjs'
import { batchSize, createAudit, matchesTail } from './audit.mjs'

const stamp = () => new Date().toISOString()
const conflict = (message,code=409) => { throw Object.assign(new Error(message),{httpStatus:code}) }
const reason = e => e?.message || '无法验证工程'
async function volume(path) {
  const {blocks,bavail,bsize} = await statfs(path)
  return {total:blocks*bsize,free:bavail*bsize}
}
function summary(project) {
  const {signature,...info} = project
  return {...info,directory:project.supported ? `${project.relativePath}/${folderFor(project)}` : '',bytes:0,fileCount:0,removed:0,removedBytes:0}
}
const categories = [
  {id:'exports',label:'旧版成片副本',description:'仅移除与交付包逐字节相同的 v1 工作区导出，保留当前 v2 验收文件。重新验收旧版前需从 outputs 复制回原文件名。'},
  {id:'clips',label:'重复剪辑片段',description:'仅移除拼接清单、正式和预剪镜头表均未引用，且与在用片段完全相同的副本。保留清单引用和独有片段。'},
  {id:'mix',label:'混音中间文件',description:'保留旁白、音乐和混音脚本。重新生成这组 WAV 需运行原版混音流程。'},
]
function scoped(project,category) {
  if (category===undefined) return project
  if (category==='purge') {
    if (!project.purge) conflict('作品目录或归属已变化，请重新扫描。')
    return {...project,supported:true,cacheKind:'project',category,categoryLabel:'彻底删除作品',reason:project.purge.reason || '',
      removal:{...project.purge,keep:[],purge:true}}
  }
  if (category==='project') {
    if (!project.removal) conflict('工程归属或交付目录已变化，请重新扫描。')
    return {...project,supported:true,cacheKind:'project',category,categoryLabel:'删除制作工程',reason:project.removal.reason || ''}
  }
  const group=categories.find(c=>c.id===category)
  if (!group || project.cacheKind!=='webpack') conflict('不支持该深度清理类别。',400)
  return {...project,cacheKind:'deep',category,categoryLabel:group.label,description:group.description}
}
// Only count confirmed unlinks. The estimate excludes preparation and final readback.
function measureRate(item) {
  item.phase='deleting'
  const samples=[[performance.now(),item.removed]]
  const timer=setInterval(()=>{
    const now=performance.now()
    samples.push([now,item.removed])
    while (samples.length>2 && now-samples[1][0]>=8000) samples.shift()
    const [start,count]=samples[0]
    const speed=(item.removed-count)*1000/(now-start)
    const stalled=samples.length>=4 && samples.at(-4)[1]===item.removed
    item.filesPerSecond=speed>0 && item.remaining>0 && !stalled ? speed : null
    item.etaSeconds=item.filesPerSecond ? Math.ceil(item.remaining/speed) : null
  },1000)
  return ()=>{clearInterval(timer);delete item.filesPerSecond;delete item.etaSeconds}
}
const adapters = {archiveEvidence,discover,inspectCache,removeCache,acquire,busyReason,volume}
export function createStorage({root,db,catalog,handoffs,executing=()=>[],io=adapters,ttl=5*60_000}) {
  const audit = createAudit(db), guards = taskGuards(db,root,executing)
  let scan=null, projects=[], active=null, plan=null, controller
  const previews = new Map()
  function idle() { if (active) conflict('已有存储任务正在运行。') }
  function run(job,operation) {
    active = job
    controller = new AbortController()
    const {signal} = controller
    setImmediate(async () => {
      try {
        await operation(signal)
        job.status = signal.aborted ? 'cancelled' : 'done'
      } catch (e) {
        job.status = signal.aborted ? 'cancelled' : 'failed'
        if (!signal.aborted) job.error = reason(e)
      } finally {
        job.current = ''; job.finishedAt = stamp()
        for (const item of job.items ?? []) if (['pending','running'].includes(item.status)) {
          item.status = item.removed ? 'partial' : 'skipped'; item.reason = job.error || '已取消，未执行'
        }
        active = null
        if (job.kind === 'cleanup') {
          try { audit.persist(job) } catch (e) { console.error('清理记录保存失败',e) }
        }
      }
    })
  }
  function taskKey(project,source) {
    const state = guards.snapshot(project,source)
    if (state.reason) throw new Error(state.reason)
    return state.digest
  }
  async function verifyRemoval(project,source,signal,locked,item) {
    const {verifyDelivery}=await import('./project-delivery.mjs')
    const {removal,workIds,relativePath,projectId}=project
    const task=taskKey(project,source)
    const args={root,relativePath,workIds,cacheKind:'project',category:project.category,removal,signal}
    if (!locked) {
      const busy=await io.busyReason(args)
      if (busy) throw new Error(busy)
    }
    if (project.category==='purge') {
      const signature=digest(['purge',projectId,relativePath,workIds,removal,project.signature,task])
      const manifest=await io.inspectCache(args)
      if (manifest.reason || !manifest.files.length || manifest.category!=='purge') throw Error(manifest.reason || '缺少作品文件清单')
      const old=audit.recent(projectId,'purge')
      if (old && (old.signature!==signature || !matchesTail(old,manifest))) throw Error('中断后目录或作品发生变化，禁止续删')
      Object.assign(item,{directory:'',fileCount:manifest.files.length,bytes:manifest.bytes})
      return {item,manifest,signature,task,project,protectedLayout:removal}
    }
    const delivery=await verifyDelivery({root,row:project,catalog:source,signal})
    if (!delivery.signature || !Object.keys(delivery.keepHashes??{}).length) throw new Error('未核实独立交付文件')
    const signature=digest([projectId,relativePath,workIds,removal,project.versions,delivery.signature,task])
    const protectedLayout={...removal,keepHashes:delivery.keepHashes}
    const manifest=await io.inspectCache({...args,removal:protectedLayout})
    if (manifest.reason) throw new Error(manifest.reason)
    const old=audit.recent(projectId,'project')
    if (old) {
      if (old.signature!==signature || !matchesTail(old,manifest)) throw new Error('中断后工程、交付或剩余清单已变化，禁止续删')
      item.resumed=true
    }
    manifest.category='project'
    Object.assign(item,{directory:'',fileCount:manifest.files.length,bytes:manifest.bytes})
    if (manifest.archive?.length) item.archive = { count:manifest.archive.length,
      bytes:manifest.archive.reduce((sum,f)=>sum+f.bytes,0), directory:removal.keep[0]+'/工程核验归档/正式交付' }
    return {item,manifest,signature,task,project,protectedLayout,deliverySignature:delivery.signature,delivery}
  }
  async function verify(project,source,signal,locked=false) {
    const item = summary(project)
    if (!project.supported || project.reason) return {item:{...item,reason:project.reason || '未适配'}}
    const args = {root,relativePath:project.relativePath,cacheKind:project.cacheKind,category:project.category,totalFrames:project.totalFrames,workIds:project.workIds,signal}
    try {
      if (project.cacheKind==='project') return await verifyRemoval(project,source,signal,locked,item)
      if (!project.signature || (!['webpack','deep'].includes(project.cacheKind) && (!project.published || !Number.isSafeInteger(project.totalFrames) || project.totalFrames <= 0))) throw new Error('缺少发布记录或剪辑依据')
      const task = taskKey(project,source)
      const signature = digest([project.projectId,project.relativePath,project.workIds,project.signature,task,...(project.category?[project.category]:[])])
      if (!locked) {
        const busy = await io.busyReason(args)
        if (busy) throw new Error(busy)
      }
      const old = audit.recent(project.projectId,project.category)
      let manifest = await io.inspectCache(args)
      if (project.category && old && manifest.files.length) {
        if (old.signature!==signature) throw new Error('中断后工程、任务或剪辑版本已变化，禁止续清')
        const suffix=old.pending && old.files.length===manifest.files.length+1 ? old.files.slice(1) : old.files
        if (manifest.directoryId!==old.directoryId || digest(suffix)!==digest(manifest.files)) throw new Error('中断后剩余文件身份变化')
        item.resumed=true
      }
      if (manifest.reason && manifest.reason !== '无缓存' && old) {
        if (old.signature !== signature) throw new Error('中断后工程、任务或剪辑版本已变化，禁止续清')
        manifest = await io.inspectCache({...args,remaining:old})
        // Only the pending unlink can have completed without a committed result.
        if (manifest.reason && old.pending && old.files[0]?.name === old.pending && old.files.length > 1) {
          manifest = await io.inspectCache({...args,remaining:{...old,files:old.files.slice(1)}})
        }
        item.resumed = true
      }
      if (manifest.reason || !manifest.files.length) return {item:{...item,reason:manifest.reason || '无缓存'}}
      if (project.category) manifest.category=project.category
      const paths = manifest.files.map(f=>f.name)
      const markerCount = Number(paths[0] === '.sig')
      Object.assign(item,{bytes:manifest.bytes,fileCount:paths.length,markerCount,pngCount:['webpack','deep'].includes(project.cacheKind)?0:paths.length-markerCount,packCount:project.cacheKind==='webpack'?paths.length:0})
      return {item,manifest,signature,task,project}
    } catch (e) { return {item:{...item,reason:reason(e)},failed:true} }
  }
  async function lookup(id,signal) {
    const source = catalog()
    const rows = await io.discover({root,catalog:source,signal,onProgress:()=>{},projectIds:[id]})
    const matching = rows.filter(p=>p.projectId===id)
    if (matching.length !== 1) throw new Error('工程映射已变化或存在冲突')
    return {project:matching[0],source}
  }
  async function inventory(row,source,signal,locked=false) {
    const {item}=await verify(row,source,signal,locked)
    if (row.purge && !row.purge.reason) {
      const state=guards.snapshot(scoped(row,'purge'),source)
      if (state.reason) item.purge={...row.purge,reason:state.reason}
    }
    if (row.removal) {
      const state=guards.snapshot(scoped(row,'project'),source)
      if (state.reason) item.removal={...row.removal,reason:state.reason}
      const duplicate=state.qualityId && handoffs?.duplicateQuality(state.qualityId)
      if (duplicate) {
        item.duplicateQuality=duplicate
        item.reason=item.removal.reason='重复质检排队超过 7 天 · 同一交接已验收'
      }
    }
    if (row.cacheKind==='webpack') {
      item.deep=[]
      for (const group of categories) {
        signal?.throwIfAborted()
        const checked=await verify(scoped(row,group.id),source,signal,locked)
        item.deep.push({...group,bytes:checked.item.bytes,count:checked.item.fileCount,reason:checked.item.reason,paths:checked.manifest?.files.map(f=>f.name)??[]})
      }
    }
    return item
  }
  function startScan() {
    idle(); plan=null
    scan = {id:randomUUID(),kind:'scan',at:stamp(),status:'running',progress:'读取作品目录'}
    run(scan,async signal => {
      const source = catalog(), result=[]
      const rows = await io.discover({root,catalog:source,signal,onProgress:text=>{scan.progress=text}})
      const completed = new Map()
      for (const job of audit.history()) for (const item of job.items) {
        if (item.cacheKind==='project' && item.category!=='purge' && item.status==='done' && item.readback && !completed.has(item.projectId)) completed.set(item.projectId,item)
      }
      for (const row of rows) {
        signal.throwIfAborted(); scan.progress=row.relativePath || row.title
        const item = await inventory(row,source,signal)
        const deleted=completed.get(row.projectId)
        if (!row.removal && deleted && digest(deleted.workIds)===digest(row.workIds) &&
            (row.relativePath===deleted.relativePath || deleted.removal.keep.includes(row.relativePath))) {
          const missing=await Promise.all(deleted.removal.roots.map(dir=>lstat(join(root,dir)).then(()=>false,e=>e.code==='ENOENT')))
          if (missing.every(Boolean)) {
            item.reason='制作工程已删除'
            item.supported=false
            delete item.deep
          }
        }
        result.push(item)
      }
      signal.throwIfAborted()
      projects=result; scan.progress=''
    })
    return {id:scan.id}
  }
  function preview(ids,category) {
    idle()
    if (!Array.isArray(ids) || !ids.length || ids.length>500 || new Set(ids).size!==ids.length || ids.some(id=>typeof id!=='string' || !projects.some(p=>p.projectId===id))) conflict('请选择本次扫描中的工程。',400)
    if (category==='purge') {
      const row=projects.find(p=>p.projectId===ids[0])
      if (ids.length!==1 || !row.purge || row.purge.reason) conflict(row.purge?.reason || '只能选择一件目录归属明确的作品。',400)
    } else if (category==='project') {
      const row=projects.find(p=>p.projectId===ids[0])
      if (ids.length!==1 || !row.removal || row.removal.reason) conflict(row.removal?.reason || '请选择单个有独立交付目录的制作工程。',400)
    } else if (category!==undefined && (ids.length!==1 || !projects.find(p=>p.projectId===ids[0]).deep?.some(d=>d.id===category))) conflict('请选择单个工程和有效类别。',400)
    plan=null
    const job={id:randomUUID(),kind:'preview',status:'running',at:stamp(),items:ids.map(id=>({...projects.find(p=>p.projectId===id),status:'pending'}))}
    previews.set(job.id,job)
    if (previews.size>12) previews.delete(previews.keys().next().value)
    run(job,async signal=>{
      const ready=[]
      for (const item of job.items) {
        signal.throwIfAborted(); item.status='running';job.current=item.title
        if (category==='project' || category==='purge') Object.assign(item,{category,cacheKind:'project',bytes:0,fileCount:0,directory:''})
        try {
          const {project,source}=await lookup(item.projectId,signal)
          if (category==='purge' && (!project.purge || digest(item.purge)!==digest(project.purge) || item.title!==project.title)) throw Error('作品范围已变化，请重新扫描')
          if (category==='project' && digest(item.removal)!==digest(project.removal)) throw new Error('工程范围已变化，请重新扫描')
          const checked=await verify(scoped(project,category),source,signal)
          delete item.deep
          Object.assign(item,checked.item)
          if (!checked.manifest) {item.status=checked.failed?'failed':item.reason==='无缓存'?'empty':'skipped';continue}
          item.status='ready';item.paths=checked.manifest.files.map(f=>f.name)
          ready.push(checked)
        } catch(e) {item.status='failed';item.reason=reason(e)}
      }
      signal.throwIfAborted()
      if (ready.length) {
        job.planId=randomUUID();job.expiresAt=new Date(Date.now()+ttl).toISOString()
        plan={id:job.planId,previewId:job.id,expires:Date.parse(job.expiresAt),ready,items:job.items}
      }
    })
    return {jobId:job.id}
  }
  async function execute(job,item,expected) {
    const {project}=expected
    let {signature,manifest}=expected
    let lock,started=false,writing=false,free
    const deleting=project.cacheKind==='project'
    if (deleting) item.phase='checking'
    const location=deleting?root:join(root,project.relativePath)
    guards.reserve(project.workIds,project.category==='purge')
    try {
      lock=await io.acquire({root,...project})
      const current=await lookup(project.projectId)
      const fresh=await verify(scoped(current.project,project.category),current.source,undefined,true)
      if (!fresh.manifest || fresh.signature!==signature || digest(fresh.manifest)!==digest(manifest)) throw new Error(fresh.item.reason || '预检后工程、任务或文件已变化')
      free=(await io.volume(location)).free
      if (taskKey(project,catalog())!==expected.task) throw new Error('预检后任务或发布状态已变化')
      await lock.check()
      if (deleting && manifest.archive?.length) {
        const before=expected.delivery
        await io.archiveEvidence({root,relativePath:project.relativePath,removal:expected.protectedLayout,manifest})
        await lock.check()
        const after=await verify(project,catalog(),undefined,true)
        if (!after.manifest) throw new Error(after.item.reason || '归档后预检失败')
        const parents=new Set(), hashes=new Map(Object.entries(before.keepHashes))
        for (const {target,sha256} of manifest.archive) {
          hashes.set(target,sha256)
          const parts=target.split('/')
          while (parts.length>1) { parts.pop(); parents.add(parts.join('/')) }
        }
        const unchanged=Object.entries(before.inventory).every(([path,id])=>{
          const next=after.delivery.inventory[path]
          return parents.has(path) ? next && next.split(':',3).join(':')===id.split(':',3).join(':') : next===id
        })
        if (!unchanged || after.delivery.references!==before.references || after.task!==expected.task || after.manifest.archive ||
          Object.keys(after.delivery.inventory).some(p=>!Object.hasOwn(before.inventory,p) && !parents.has(p) && !hashes.has(p)) ||
          hashes.size!==Object.keys(after.delivery.keepHashes).length || [...hashes].some(([p,h])=>after.delivery.keepHashes[p]!==h) ||
          !manifest.sourceId || after.manifest.sourceId!==manifest.sourceId || digest(after.manifest.files)!==digest(manifest.files)) throw new Error('核验归档或原交付文件发生变化，未删除工程')
        expected=after
        signature=after.signature
        manifest=after.manifest
        item.archive.verified=true
        await lock.check()
      }
      const record=audit.start(job,item,signature,manifest)
      started=true
      let nextCheck=0, meter
      async function checkProcesses() {
        await lock.check()
        nextCheck=performance.now()+250
      }
      try {
        await io.removeCache({root,relativePath:project.relativePath,cacheKind:project.cacheKind,category:project.category,removal:expected.protectedLayout,manifest,
          async onRetry() { await checkProcesses() },
          async beforeEach(file) {
            if (!deleting || performance.now()>=nextCheck || item.removed%batchSize===0) await checkProcesses()
            else lock.assertHeld?.()
            record.before(file); writing=true
            if (deleting && !meter) meter=measureRate(item)
          },
          async onRemoved(file) { record.after(file); writing=false },
        })
        item.status='done'
      } catch(e) {
        item.status=item.removed || writing?'partial':'failed';item.reason=reason(e)
      }
      if (deleting) {
        meter?.();item.phase='readback'
        record.flush(writing)
        if (project.category==='purge') {
          if (item.status!=='done' || item.removed!==manifest.files.length) return
          try { await lstat(join(root,project.relativePath)); throw Error('作品目录仍存在') }
          catch (e) { if (e.code!=='ENOENT') throw e }
          if (catalog().data.works.some(w=>project.workIds.includes(w.id))) throw Error('作品仍被工作台识别，需核对其他来源')
          projects=projects.filter(p=>p.projectId!==project.projectId)
          item.readback=true
          return
        }
        const {verifyDelivery}=await import('./project-delivery.mjs')
        const source=catalog()
        const kept=await verifyDelivery({root,row:project,catalog:source})
        if (kept.signature!==expected.deliverySignature || taskKey(project,source)!==expected.task) throw new Error('交付包或作品档案发生变化')
        const remaining=manifest.files.slice(item.removed)
        if (remaining.length) {
          const check=await io.inspectCache({root,...project,removal:expected.protectedLayout})
          if (check.reason || digest(check.files)!==digest(remaining)) throw new Error('删除后剩余文件清单不一致')
        } else {
          for (const dir of project.removal.roots) {
            try { await lstat(join(root,dir)); throw new Error(`制作目录仍存在 ${dir}`) }
            catch (e) { if(e.code!=='ENOENT') throw e }
          }
        }
        if (writing) record.flush()
        item.readback=true
        const index=projects.findIndex(p=>p.projectId===project.projectId)
        const original=projects[index]
        projects[index]={...original,projectBytes:Math.max(0,original.projectBytes-item.removedBytes),bytes:0,fileCount:0,deep:[],
          reason:remaining.length?'需重新预检剩余文件':'制作工程已删除',removal:remaining.length?original.removal:undefined}
        return
      }
      const after=await lookup(project.projectId)
      if (after.project.reason || after.project.signature!==project.signature || taskKey(scoped(after.project,project.category),after.source)!==expected.task) throw new Error(after.project.reason || '成片、交付素材、映射或回执状态变化')
      const remaining=manifest.files.slice(item.removed)
      const reread=await io.inspectCache({root,...project,remaining:remaining.length?{files:remaining,directoryId:manifest.directoryId}:undefined})
      if (project.category && project.category!=='exports' && reread.directoryId!==manifest.directoryId) throw new Error('清理后保留文件或重建依赖变化')
      if (remaining.length ? reread.reason || digest(reread.files)!==digest(remaining) : reread.reason!=='无缓存') throw new Error('目录剩余清单不一致')
      item.readback=true
      const index=projects.findIndex(p=>p.projectId===item.projectId)
      projects[index]=after.project.cacheKind==='webpack'?await inventory(after.project,after.source,undefined,true):{...summary(after.project),reason:remaining.length?'需重新预检剩余文件':'无缓存'}
    } catch(e) {
      item.status=started?'readback_failed':'failed';item.reason=reason(e)
      if (started) item.readback=false
    } finally {
      try {
        delete item.phase
        if (free!=null) item.freeDelta=(await io.volume(location)).free-free
      } finally { try {await lock?.release()} finally {guards.release()} }
    }
  }
  function cleanup(id,confirm,deleteProject=false,purgeTitle=null) {
    if (typeof id!=='string' || !id || confirm!==true) conflict('需要预检单和明确确认。',400)
    if (plan?.id!==id || plan.expires<=Date.now()) conflict('预检单已过期、已使用或已变更，请重新预检。')
    idle()
    const purging=plan.ready.some(entry=>entry.project.category==='purge')
    if (purging || purgeTitle!==null) {
      if (!purging || deleteProject || plan.ready.length!==1 || typeof purgeTitle!=='string' || !purgeTitle.trim() || purgeTitle!==plan.ready[0].project.title)
        conflict('彻底删除作品需要单独确认并输入完整作品标题。',400)
    } else if (plan.ready.some(entry=>entry.project.cacheKind==='project')!==deleteProject) conflict('删除制作工程需要单独确认。',400)
    const selected=plan;plan=null
    const items=selected.items.map(({paths,...i})=>({...i,status:i.status==='ready'?'pending':i.status}))
    const job={id:randomUUID(),kind:'cleanup',at:stamp(),status:'running',items}
    audit.begin(job)
    run(job,async signal=>{
      for (const expected of selected.ready) {
        signal.throwIfAborted()
        const item=items.find(i=>i.projectId===expected.project.projectId)
        item.status='running';job.current=item.title;audit.persist(job)
        await execute(job,item,expected)
        audit.persist(job)
        if (item.status==='readback_failed') throw new Error('清理回读失败，已停止后续工程。')
      }
    })
    return {jobId:job.id}
  }
  return {
    active:()=>Boolean(active),scan:startScan,preview,cleanup,
    cancelDuplicate(projectId,id,key) {
      idle()
      const row=projects.find(p=>p.projectId===projectId)
      const match=row?.duplicateQuality
      if (scan?.status!=='done' || !match || match.id!==id || match.key!==key || !row.workIds.includes(match.workId))
        conflict('未找到本次扫描的重复质检，请重新扫描。')
      const result=handoffs.cancelDuplicateQuality(id,key)
      if (result.error) conflict(result.error)
      return startScan()
    },
    async projects(){
      // A scan can finish while statfs is pending. Read both fields only afterwards.
      const space=await io.volume(root)
      return {scan:scan && {...scan},projects,volume:space,job:active?.kind==='scan'?null:active}
    },
    job(id){return active?.id===id?active:previews.get(id)??audit.get(id)},
    history:audit.history,manifest:audit.manifest,
    cancel(id){
      if (id && plan?.previewId===id) { plan=null; previews.get(id).status='cancelled' }
      else if (active?.id===id && id) controller.abort()
      else conflict('任务已结束或不存在。')
      return {id}
    },
  }
}
