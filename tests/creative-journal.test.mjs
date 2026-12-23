import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,rmSync,readFileSync,readdirSync} from 'node:fs'
import {createJournal} from '../creative-journal.mjs'
import {createCreativeSessions} from '../creative-sessions.mjs'
import {publicContext} from '../creative-context.mjs'
import {query,tools} from '../desk-mcp.mjs'

function fixture(t) {
 const db=new DatabaseSync(':memory:'),dir=mkdtempSync(join(tmpdir(),'desk-journal-'))
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 function transaction(fn){db.exec('begin immediate');try{const r=fn();db.exec(r.error?'rollback':'commit');return r}catch(e){db.exec('rollback');throw e}}
 const journal=createJournal({db,transaction}),files={'工程/旁白.json':'first'}
 const workId='demo',kind='video',catalog=()=>({data:{works:[{id:workId,title:'样片'},{id:'other',title:'其他'}]}})
 const contextFor=w=>journal.attach({workId:w.id,checkpoint:'base',status:'matched',skills:{},adopted:[],bindingKey:'key'}, {...files})
 const context=()=>contextFor({id:workId})
 const request=async(path,cmd)=>cmd?{data:{sessionId:path.split('/').pop(),model:{provider:'demo',id:'beta'}}}:{modelList:[{provider:'demo',id:'beta'}],defaultModel:{provider:'demo',modelId:'beta'}}
 const service=createCreativeSessions({db,agentDir:dir,workspace:dir,transaction,catalog,contextFor,journal,request})
 const write=(action,extra)=>{const c=context();return {workId,action,requestId:randomUUID(),checkpoint:c.checkpoint,revision:c.journal.revision,...extra}}
 const create=async()=> (await service.handle(write('create',{revision:0,kind}))).item.id
 return {db,files,context,write,create,handle:service.handle,dir,workId}
}
test('建会快照与实际变化、AI 记录、人工决定相互独立，跨模型可续做',async t=>{
 const {context,files,write,create,handle,dir,workId}=fixture(t)
 const sessionId=await create();assert.equal(context().journal.history.length,1)
 const session=readdirSync(dir,{recursive:true}).find(x=>x.endsWith('.jsonl'));assert.ok(readFileSync(join(dir,session),'utf8').includes('sessionId='+sessionId))
 files['工程/旁白.json']='second';files['制作/audio/timing.json']='timing'
 const body=write('note',{sessionId,position:'第 6 镜',done:'完成局部样片',next:'核对第 7 镜'})
 const result=await handle(body);assert.deepEqual(result.item.changes,['修改 · 工程/旁白.json','新增 · 制作/audio/timing.json'])
 assert.equal((await handle(body)).replayed,true);assert.equal((await handle({...body,next:'覆盖'})).code,409)
 assert.equal(context().journal.decision,null);assert.equal(context().journal.stale,false)
 await handle(write('decision',{text:'保留开场'}));await create()
 const c=await query('get_work_context',{workId,kind:'video'},async()=>publicContext(context(),'video'))
 assert.equal(c.journal.stale,true);assert.equal(c.journal.latest.next,'核对第 7 镜');assert.equal(c.journal.decision.text,'保留开场');assert.equal(c.journal.history,undefined)
 delete files['工程/旁白.json'];assert.equal(context().journal.stale,true)
 const clear=write('clear');await handle(clear);assert.equal(context().journal.decision,null);assert.equal(context().journal.history[1].text,'保留开场')
 assert.equal(context().journal.latest.done,body.done);assert.equal(context().journal.stale,true)
})
test('旧版本、跨作品、未绑定会话、额外字段、读权限写入均被拒绝',async t=>{
 const {files,context,write,create,handle}=fixture(t);const sessionId=await create();const b=write('note',{sessionId,done:'完成',next:'核对'})
 for(const fields of [{sessionId:randomUUID()},{workId:'other'},{approved:true},{done:''},{text:'越权'}])assert.ok((await handle({...b,...fields})).error)
 const d=write('decision',{text:'采用蓝色'});files.x='changed';assert.equal((await handle(d)).code,409);assert.equal((await handle(b)).code,409)
 assert.equal(context().journal.latest,null);assert.equal(context().journal.decision,null)
 assert.equal(tools.some(t=>t.name==='record_progress'),false)
})
test('并发更新只保留首个决定；读取、继续原会话不重复写入未变化的快照',async t=>{
 const {workId,context,write,create,handle,db}=fixture(t);const id=await create()
 const r=await Promise.all(['甲','乙'].map(text=>handle(write('decision',{text}))))
 assert.equal(r.filter(x=>x.code===409).length,1);assert.equal(context().journal.decision.text,'甲')
 assert.ok((await handle({action:'resume',workId,id,checkpoint:context().checkpoint})).url)
 assert.equal(db.prepare('select count(*) n from creative_journal').get().n,2)
})
