import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createPublicationSync, reconcile } from '../publication-sync.mjs'
const now=Date.parse('2026-02-01T10:00+08:00'),account='账号',nativeId='a'.repeat(24),id='b'.repeat(24)
const plan={platform:'xhs',workId:'work',account,status:'published',source:'manual',verified:false,publishedAt:'2026-02-01 09:59',submittedAt:'2026-02-01 09:59'}
const row={id,title:'唯一标题',contentType:'video',at:'2026-02-02 10:00',status:'booked',complete:true}
const opts={plan,now,title:row.title,rows:[row],reserved:new Set()}
test('correction removes false live times, preserves provenance, subsequent edits follow native ID',()=>{
 const booked=reconcile(opts)
 assert.equal(booked.scheduledAt,'2026-02-02T10:00');assert.equal(booked.verified,false);assert.equal(booked.publishedAt,undefined);assert.equal(booked.submittedAt,undefined)
 const change=r=>reconcile({...opts,plan:booked,rows:[{...row,complete:false,title:'修改后',...r}]})
 assert.equal(change({at:'2026-02-02 23:11'}).scheduledAt,'2026-02-02T23:11')
 const reviewing=change({status:'queued',at:'2026-02-01 09:59'})
 assert.equal(reviewing.status,'booked');assert.equal(reviewing.scheduledAt,booked.scheduledAt);assert.equal(reviewing.reviewStatus,'reviewing')
 assert.equal(change({status:'cancelled',at:'2026-02-01 09:59'}).scheduledAt,undefined)
 const published=change({status:'published',at:'2026-02-01 09:58'})
 assert.equal(published.platformWorkId,id);assert.equal(published.publishedAt,'2026-02-01 09:58');assert.equal(published.verified,true)
})
test('no transition on absence, ambiguity, future live time, mismatched type, reused id or partial list',()=>{
 for(const mod of [{rows:[]},{rows:[row,row]},{title:'相近标题'},{duplicateTitle:true},{reserved:new Set([id])},{plan:{...plan,reportedWorkId:nativeId}},...['unknown','published'].map(status=>({rows:[{...row,status}]})),...[{contentType:'image_set'},{complete:false},{at:'2026-02-30 00:01'},{at:'2025-01-01 00:00'}].map(r=>({rows:[{...row,...r}]}))]) assert.throws(()=>reconcile({...opts,...mod}))
})
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE plans(work TEXT PRIMARY KEY,platform TEXT,payload TEXT);CREATE TABLE traffic_bindings(work,account,platform,payload);CREATE TABLE traffic_account_ids(platform,account,native_id);CREATE TABLE traffic_login_blocks(platform,account);INSERT INTO traffic_account_ids VALUES('xhs','账号','${nativeId}')`)
 const savePlan=db.prepare('INSERT OR REPLACE INTO plans VALUES(?,?,?)'),plans=db.prepare('SELECT payload FROM plans');const put=p=>savePlan.run('work','xhs',JSON.stringify(p));put(plan)
 const f={calls:0,put,db,plan:()=>JSON.parse(plans.get().payload),now}
 f.sync=createPublicationSync({db,savePlan,plans,active:()=>f.active,clock:()=>f.now,transaction:fn=>fn(),binding:()=>null,drafts:()=>new Map([['work',{title:row.title,workTitle:f.workTitle}]]),read:async()=>{
 f.calls++;if(f.loginFail) throw Error('login_required');f.race?.();return {identity:{nativeId:f.wrong? id:nativeId,nativeType:'xhs.user',profileId:'default'},account,complete:true,rows:[{...row,time:row.at,status:'scheduled',...f.remote}]}
 }})
 return f
}
const wait=()=>new Promise(resolve=>setImmediate(resolve))
test('audit, dedupe, automatic reconciliation of recent manual entries while skipping legacy/verified live reports, switch and due checks',async()=>{
 const f=fixture()
 // Legacy (>24h) manual or verified live reports stay untouched on automatic ticks.
 f.put({...plan,publishedAt:'2026-01-20 09:59'});f.sync.tick();assert.equal(f.calls,0)
 f.put({...plan,verified:true,platformWorkId:id});f.sync.tick();assert.equal(f.calls,0)
 // Recent (<=24h) unverified manual entry is automatically corrected to platform truth on tick.
 f.put(plan);f.sync.tick();f.sync.request({platform:'xhs'});await wait();assert.equal(f.calls,1);assert.equal(f.plan().status,'booked');assert.equal(f.sync.state().last.changed,1)
 f.sync.request({automatic:false});f.now+=20*60000;f.sync.tick();assert.equal(f.calls,1);f.sync.request({automatic:true});f.sync.tick();await wait();assert.equal(f.calls,2);assert.equal(f.sync.state().last.changed,0);assert.equal(f.db.prepare('select count(*) as n from publication_sync_history').get().n,1)
 f.now=Date.parse('2026-02-02T10:01+08:00');f.sync.tick();await wait();assert.equal(f.plan().status,'booked');assert.equal(f.sync.state().last.issues.length,1)
})
test('account mismatch, concurrent plan edit and active tasks block updates',async()=>{
 for(const mode of ['wrong','race','active']) {const f=fixture();f[mode]=mode==='race'?()=>f.put({...plan,note:'changed'}):true;f.sync.request({platform:'all'});await wait();assert.equal(f.plan().status,'published');assert.equal(f.sync.state().last.issues.length,1)}
})
test('a Latin-to-Han spacing change requires matching appointment, preserves exact native title',()=>{
 const t={...opts,title:'AI回答',plan:{...plan,status:'booked',scheduledAt:'2026-02-02T10:00'},rows:[{...row,title:'AI 回答'}]}
 assert.equal(reconcile(t).platformTitle,'AI 回答')
 assert.throws(()=>reconcile({...t,plan:{...t.plan,scheduledAt:'2026-02-02T10:01'}}))
 assert.throws(()=>reconcile({...t,title:'AI回 答'}))
 assert.throws(()=>reconcile({...t,duplicateTitle:true}))
})
test('already published with matching timestamp remains unchanged on a manual scan',()=>{
 assert.equal(reconcile({...opts,rows:[{...row,status:'published',at:plan.publishedAt}]}),plan)
})
test('login required keeps automatic retry alive and recovers after the user logs in',async()=>{
 const f=fixture()
 f.put({workId:'work',platform:'xhs',account,status:'booked',scheduledAt:'2026-02-02T10:00'})
 f.loginFail=true
 f.sync.tick();await wait()
 assert.equal(f.calls,1);assert.equal(f.sync.state().last.results.xhs.loginPageNeeded,true);assert.equal(f.sync.state().last.results.xhs.loginRequired,true);assert.match(f.sync.state().last.results.xhs.issues[0],/登录/)
 f.now+=31*60000;f.sync.tick();await wait()
 assert.equal(f.calls,2);assert.equal(f.sync.state().last.results.xhs.loginRequired,true)
 f.loginFail=false
 f.now+=31*60000;f.sync.tick();await wait()
 assert.equal(f.calls,3);assert.equal(f.plan().status,'booked');assert.equal(f.sync.state().last.results.xhs.loginRequired,false);assert.deepEqual(f.sync.state().last.results.xhs.issues,[])
})

test('automatic checks verify sessions despite traffic flags and only clear the verified account',async()=>{
 const f=fixture()
 f.db.exec("INSERT INTO traffic_login_blocks VALUES ('xhs','账号'),('wechat','账号'),('xhs','其他')")
 const blocks=()=>f.db.prepare('SELECT count(*) n FROM traffic_login_blocks').get().n
 f.loginFail=true
 f.sync.tick();await wait()
 assert.equal(f.calls,1);assert.equal(blocks(),3)
 assert.match(f.sync.state().last.results.xhs.issues[0],/默认浏览器环境/)
 f.loginFail=false;f.wrong=true
 f.now+=31*60000;f.sync.tick();await wait()
 assert.equal(blocks(),3)
 f.wrong=false;f.workTitle='作品名称';f.remote={title:'不匹配的笔记标题'}
 f.now+=31*60000;f.sync.tick();await wait()
 const result=f.sync.state().last.results.xhs
 assert.equal(f.calls,3);assert.equal(blocks(),2)
 assert.equal(f.db.prepare("SELECT 1 FROM traffic_login_blocks WHERE platform='xhs' AND account='账号'").get(),undefined)
 assert.equal(result.loginRequired,false)
 assert.equal(result.workIssues[0].title,'作品名称')
 assert.equal(result.workIssues[0].platformTitle,row.title)
 assert.equal(result.workIssues[0].issue,result.issues[0])
 assert.equal(result.changed,0)
})

import {reconcileWechat} from '../publication-sync.mjs'
const timer={workId:'w',platform:'wechat__image_set',contentType:'image_set',account,status:'booked',scheduledAt:'2026-02-01T09:59'}
const image={title:'图片标题',contentType:'image_set',at:'2026-02-01 09:59',status:'published',id:'123:1',url:'https://mp.weixin.qq.com/s/example'}
const wxArgs={plan:timer,draft:{},rows:[image],now,title:image.title,reserved:new Set()}
test('公众号同名不同类型隔离，原生编号时间链接和唯一性缺一不可',()=>{
 const p=reconcileWechat({...wxArgs,rows:[image,{...image,contentType:'article',id:'123:2'}]})
 assert.equal(p.verified,true);assert.equal(p.platformWorkId,'123:1');assert.equal(p.publishedAt,image.at)
 for(const mod of [{rows:[image,image]},{reserved:new Set([image.id])},{duplicateTitle:true},...['id','url','title'].map(k=>({rows:[{...image,[k]:''}]})),...[{at:'2026-02-01 09:58'},{contentType:'video'},{url:image.url+'?tempkey=secret'},{status:'unknown'}].map(r=>({rows:[{...image,...r}]}))])assert.throws(()=>reconcileWechat({...wxArgs,...mod}))
 const booked={...image,status:'booked',id:'',url:'',at:'2026-02-02 10:00'}
 assert.equal(reconcileWechat({...wxArgs,plan:{...timer,scheduledAt:booked.at},rows:[booked]}).status,'booked')
 // Platform truth overrides unverified manual entry, while verified native receipt stays protected.
 const corrected=reconcileWechat({...wxArgs,plan:{...timer,status:'published',source:'manual',verified:false,publishedAt:'2026-02-01 09:00',submittedAt:'2026-02-01 09:00'},rows:[booked]})
 assert.equal(corrected.status,'booked');assert.equal(corrected.scheduledAt,'2026-02-02T10:00');assert.equal(corrected.publishedAt,undefined);assert.equal(corrected.submittedAt,undefined)
 assert.throws(()=>reconcileWechat({...wxArgs,plan:{...timer,status:'published',verified:true,receiptEvidence:'已核实',publishedAt:'2026-02-01 09:00'},rows:[booked]}),/冲突/)
})
test('视频号短标题与完整描述同时吻合且带原生编号时，部分列表也可直接用平台预约更正手填记录',()=>{
 const body='这是用来核对平台标题和正文的测试作品，短标题和完整说明分别保存。'
 const topics='#示例系列 #模型参数'
 const r={title:'测试模型要占多少硬盘',body:`${body} ${topics}`,contentType:'video',at:'2026-02-02 13:00',status:'booked',id:'export/'+'b'.repeat(50),complete:false}
 const manualPlan={workId:'ai-17',platform:'channels',contentType:'video',account,status:'published',source:'manual',verified:false,publishedAt:'2026-02-01 09:50',submittedAt:'2026-02-01 09:50'}
 const fixed=reconcileWechat({plan:manualPlan,draft:{body,topics},rows:[r],now,title:r.title,reserved:new Set()})
 assert.equal(fixed.status,'booked');assert.equal(fixed.scheduledAt,'2026-02-02T13:00');assert.equal(fixed.publicationSync.id,r.id);assert.equal(fixed.publishedAt,undefined);assert.equal(fixed.submittedAt,undefined)
 // Mismatched caption on an incomplete list still rejects.
 assert.throws(()=>reconcileWechat({plan:manualPlan,draft:{body:'完全不同的正文内容用于验证保护'},rows:[r],now,title:r.title,reserved:new Set()}),/不完整/)
})
test('视频号无标题必须全文匹配，管理观察不能替代原生编号',()=>{
 const body='用于匹配的完整发布描述和全部话题 #测试', r={...image,contentType:'video',url:'',title:'',body,complete:true,id:'export/'+'a'.repeat(50)}
 const args={...wxArgs,plan:{...timer,platform:'channels',contentType:'video'},draft:{body},rows:[r]}
 assert.equal(reconcileWechat(args).platformWorkId,r.id)
 for(const patch of [{id:''},{complete:false},{body:body.slice(0,12)}])assert.throws(()=>reconcileWechat({...args,rows:[{...r,...patch}]}))
})
test('跨平台核对按逻辑渠道审计，登录失败不阻断其他平台，单平台不清空历史',async()=>{
 const db=new DatabaseSync(':memory:');db.exec(`CREATE TABLE plans(work,platform,payload,PRIMARY KEY(work,platform));CREATE TABLE traffic_bindings(work,account,platform,payload);CREATE TABLE traffic_account_ids(platform,account,native_id);CREATE TABLE traffic_login_blocks(platform,account);INSERT INTO traffic_account_ids VALUES('xhs','账号','${nativeId}'),('wechat','账号','gh_demo')`)
 const savePlan=db.prepare('INSERT OR REPLACE INTO plans VALUES(?,?,?)'),plans=db.prepare('SELECT payload FROM plans'),calls=[]
 for(const key of ['xhs','wechat__image_set','wechat__article']) savePlan.run('w',key,JSON.stringify({...timer,platform:key,contentType:key.split('__')[1]||'video'}))
 const sync=createPublicationSync({db,plans,savePlan,clock:()=>now,transaction:fn=>fn(),binding:()=>null,active:()=>false,drafts:()=>new Map([['w',{title:image.title}]]),read:async({platform})=>{
  calls.push(platform);if(platform==='xhs') throw Error('login_required')
  return {identity:{nativeId:'gh_demo',nativeType:'wechat.original',profileId:'1'},account,rows:[{...image,time:image.at},{...image,id:'123:2',time:image.at,contentType:'article',url:image.url+'2'}]}
 }})
 sync.request({platform:'all'});await wait();assert.deepEqual(calls,['xhs','wechat']);assert.equal(sync.state().last.changed,2);assert.equal(sync.state().last.loginRequired,true)
 assert.deepEqual(db.prepare('select platform from publication_sync_history order by platform').all().map(r=>r.platform),['wechat__article','wechat__image_set'])
 sync.request({platform:'wechat'});await wait();assert.equal(sync.state().last.changed,0);assert.equal(sync.state().platforms[0].last.loginRequired,true);assert.equal(sync.state().platforms[1].pending,0)
 db.close()
})
test('改标题后候选只读，确认时重新核对账号、预约和笔记，变动或伪造不会覆盖',async()=>{
 for(const status of ['scheduled','published']) {
  const f=fixture();f.workTitle='作品原名';f.remote={title:status==='scheduled'?f.workTitle:'完全不同的标题',status,...(status==='published'?{time:plan.publishedAt,verifiedBy:'已发布'}:{})}
  const run=async token=>{f.sync.request({platform:'xhs',...(token && {confirmBooking:token})});await wait();return f.sync.state().last.results.xhs}
  const initial=await run();assert.equal(initial.changed,0);assert.deepEqual(f.plan(),plan)
  const token=initial.suggestions[0].token;assert.ok(f.sync.request({platform:'xhs',confirmBooking:'fake'}).error)
  f.remote.id='c'.repeat(24);const changed=await run(token);assert.deepEqual(f.plan(),plan);assert.equal(changed.changed,0)
  const accepted=await run(changed.suggestions[0].token);assert.equal(accepted.changed,1);assert.equal(f.plan().publicationSync.id,f.remote.id);assert.equal(f.plan().platformTitle,f.remote.title);assert.equal(f.plan().status,status==='scheduled'?'booked':'published');assert.ok(f.sync.request({platform:'xhs',confirmBooking:token}).error)
 }
})

import {moderationNotices} from '../publication-sync.mjs'
import {createMessageCenter} from '../agent/message-center.mjs'
import {publicationPhases} from '../chrome-extension/publication-state.mjs'
test('同一预约的审核变化独立审计，失败只提醒一次，重新登记后关闭',async()=>{
 const f=fixture(),run=async()=>{f.sync.request({platform:'xhs'});await wait()}
 const scheduledAt='2026-02-02T10:00'
 f.put({workId:'work',platform:'xhs',account,status:'booked',scheduledAt,reportedWorkId:id})
 f.remote={reviewStatus:'reviewing',uploadStatus:'uploaded'}
 await run()
 assert.deepEqual(publicationPhases(f.plan()),{publicationStatus:'booked',uploadStatus:'uploaded',reviewStatus:'reviewing'})
 await run();assert.equal(f.sync.state().last.changed,0)
 f.remote={reviewStatus:'approved'};await run();assert.equal(f.plan().reviewStatus,'approved');assert.equal(f.plan().scheduledAt,scheduledAt)
 f.remote={status:'failed',reviewStatus:'failed',time:null};await run()
 assert.equal(f.plan().scheduledAt,scheduledAt);assert.equal(f.plan().status,'pending');assert.equal(f.plan().reviewStatus,'failed');assert.equal(f.plan().publishedAt,undefined)
 assert.equal(f.db.prepare('select count(*) n from publication_sync_history').get().n,3)
 f.db.exec('CREATE TABLE sticker_reminders(id INTEGER PRIMARY KEY,unread)')
 const center=createMessageCenter(f.db),at='2026-02-01 10:00:00'
 const sync=()=>center.sync(moderationNotices([{payload:JSON.stringify(f.plan())}],new Map([['work','标题']]),at),at)
 center.sync([],at);sync();sync()
 assert.equal(center.snapshot().pendingCount,1);assert.equal(center.snapshot().groups[0].events.length,1)
 assert.equal(center.snapshot().groups[0].target.workId,'work')
 f.put({...plan,status:'prepared'});sync();assert.equal(center.snapshot().pendingCount,0)
 f.db.close()
})
test('历史发布事实不推断上传时间、审核通过或新预约',()=>{
 assert.deepEqual(publicationPhases({status:'published',reviewStatus:'reviewing'}),{publicationStatus:'published'})
 assert.deepEqual(publicationPhases({status:'prepared'}),{publicationStatus:'unpublished'})
 assert.deepEqual(publicationPhases({status:'queued'}),{publicationStatus:'unpublished',reviewStatus:'reviewing'})
})
test('视频号预约转发表换号须同账号、同分钟、唯一标题和完整正文，无其他回执',()=>{
 const title='视频号测试标题',body='足够长的唯一视频号正文，原始文案完整一致',at='2026-02-01 09:59'
 const bookingId='export/'+'a'.repeat(50),id='export/'+'b'.repeat(50)
 const prior={id:bookingId,nativeId,status:'booked',at,title,contentType:'video'}
 const p={platform:'channels',accountIdentity:{nativeId},status:'booked',scheduledAt:at.replace(' ','T'),publicationSync:prior,reportedWorkId:bookingId}
 const r={id,title,body,contentType:'video',status:'published',at}
 const args={plan:p,title,draft:{body},rows:[r],now,reserved:new Set()}
 const next=reconcileWechat(args)
 assert.equal(next.platformWorkId,id);assert.equal(next.publicationSync.bookingId,bookingId);assert.equal(next.verified,true)
 for(const patch of [{verified:true},{platformWorkId:bookingId},{accountIdentity:{nativeId:'other'}},{receiptEvidence:'prior'}])assert.throws(()=>reconcileWechat({...args,plan:{...p,...patch}}))
 for(const patch of [{body:'另一个视频'},{title:'另一标题'},{at:'2026-02-01 09:58'},{status:'booked'},{id:'invalid'}])assert.throws(()=>reconcileWechat({...args,rows:[{...r,...patch}]}))
 for(const patch of [{duplicateTitle:true},{reserved:new Set([id])},{rows:[r,{...r,id:'other'}]}])assert.throws(()=>reconcileWechat({...args,...patch}))
})
test('视频号手动预约带预约期 export 编号且到点前未同步过时，发表换号也可按同分钟、唯一短标题和完整正文核对',()=>{
 const title='AI怎么知道谁追谁',body='给“你追我”加上“其实”。看两颗星一起转，留意它们之间的夹角。',topics='#AI知识大赏 #旋转位置编码',at='2026-02-01 06:00'
 const bookingId='export/'+'c'.repeat(50),id='export/'+'d'.repeat(50)
 const p={platform:'channels',contentType:'video',source:'manual',verified:false,status:'booked',scheduledAt:at.replace(' ','T'),url:'',reportedWorkId:bookingId}
 const r={id,title,body:`${body} ${topics}`,contentType:'video',status:'published',at,complete:false}
 const args={plan:p,title,draft:{body,topics},rows:[r],now,reserved:new Set()}
 const next=reconcileWechat(args)
 assert.equal(next.status,'published');assert.equal(next.platformWorkId,id);assert.equal(next.publishedAt,at)
 assert.equal(next.publicationSync.bookingId,bookingId);assert.equal(next.verified,true);assert.equal(next.source,'platform')
 for(const patch of [{source:'platform'},{reportedWorkId:'short'},{verified:true},{platformWorkId:bookingId},{receiptEvidence:'prior'},{url:'https://weixin.qq.com/sph/abc'}]) {
  assert.throws(()=>reconcileWechat({...args,plan:{...p,...patch}}))
 }
 for(const patch of [{body:'另一条正文'},{title:'另一标题'},{at:'2026-02-01 06:01'},{status:'booked'},{id:'invalid'}]) {
  assert.throws(()=>reconcileWechat({...args,rows:[{...r,...patch}]}))
 }
 for(const patch of [{duplicateTitle:true},{reserved:new Set([bookingId])},{reserved:new Set([id])},{rows:[r,{...r,id:'export/'+'e'.repeat(50)}]},{rows:[r,{id:bookingId,contentType:'video',status:'booked',at:'2026-02-02 06:00',title:'另一标题',body:'另一正文'}]}]) {
  assert.throws(()=>reconcileWechat({...args,...patch}))
 }
})
