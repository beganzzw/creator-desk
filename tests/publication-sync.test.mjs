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
 assert.equal(change({status:'queued',at:'2026-02-01 09:59'}).status,'queued')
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
 f.sync=createPublicationSync({db,savePlan,plans,active:()=>f.active,clock:()=>f.now,transaction:fn=>fn(),binding:()=>null,drafts:()=>new Map([['work',{title:row.title}]]),read:async()=>{
 f.calls++;f.race?.();return {identity:{nativeId:f.wrong? id:nativeId,nativeType:'xhs.user',profileId:'default'},account,complete:true,rows:[{...row,time:row.at,status:'scheduled'}]}
 }})
 return f
}
const wait=()=>new Promise(resolve=>setImmediate(resolve))
test('audit, dedupe, no automatic changes to legacy live reports, switch and due checks',async()=>{
 const f=fixture();f.sync.tick();assert.equal(f.calls,0);f.sync.request({platform:'all'});f.sync.request({platform:'xhs'});await wait();assert.equal(f.calls,1);assert.equal(f.plan().status,'booked');assert.equal(f.sync.state().last.changed,1)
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
