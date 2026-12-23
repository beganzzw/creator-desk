import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {createCreativeSessions} from '../creative-sessions.mjs'
import {taskGuards} from '../storage/tasks.mjs'
const beta={provider:'demo',modelId:'beta'},alpha={...beta,modelId:'alpha'}
function env(t,contextFor){
 const dir=mkdtempSync(join(tmpdir(),'desk-models-')),db=new DatabaseSync(':memory:')
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const paths=()=>readdirSync(dir,{recursive:true}).filter(s=>s.endsWith('.jsonl')).map(s=>join(dir,s))
 const entries=id=>readFileSync(paths().find(p=>p.endsWith(id+'.jsonl')),'utf8').trim().split('\n').map(s=>JSON.parse(s))
 const config={models:[alpha,beta],offline:false,override:null,calls:[]}
 const request=async(path,command)=>{
  config.calls.push({path,command});if(config.offline)throw Error('offline')
  if(path.startsWith('/api/models?cwd='))return {modelList:config.models.map(m=>({provider:m.provider,id:m.modelId,secret:'private'})),defaultModel:alpha}
  const id=path.split('/').pop();const m=config.override||entries(id)[1]
  return {data:{sessionId:id,model:{provider:m.provider,id:m.modelId}}}
 }
 const {handle}=createCreativeSessions({db,contextFor,workspace:dir,agentDir:dir,request,catalog:()=>({data:{works:[{id:'one',title:'作品标题'}]}}),transaction:f=>{db.exec('begin');try{const r=f();db.exec(r.error?'rollback':'commit');return r}catch(e){db.exec('rollback');throw e}}})
 const body={action:'create',workId:'one',kind:'script',revision:0,requestId:randomUUID()}
 const prefs={action:'preferences',preferences:{script:beta},revision:0}
 return {handle,db,config,body,prefs,entries,paths}
}
test('偏好仅用于新会话，模型和工作区来自本机，跨类型独立，恢复不改默认模型',async t=>{
 const {handle,config,prefs,body,entries}=env(t)
 assert.ok(!JSON.stringify(await handle(null,null)).includes('private'))
 assert.equal((await handle(prefs)).revision,1);assert.equal((await handle(prefs)).code,409)
 assert.equal((await handle(body)).code,409);body.revision=1
 const {item,url}=await handle(body);assert.deepEqual(item.model,beta);assert.equal(url,'http://127.0.0.1:30141/?session='+item.id)
 const rows=entries(item.id);assert.equal(rows.length,4);assert.equal(rows[3].message.role,'custom');assert.equal(rows[3].message.details.workId,'one');assert.equal(rows[3].parentId,rows[2].id)
 assert.deepEqual((await handle({...body,kind:'code',requestId:randomUUID()})).item.model,alpha)
 await handle({...prefs,revision:1,preferences:{}})
 const resume={action:'resume',workId:'one',id:item.id}
 assert.deepEqual((await handle(resume)).item.model,beta);assert.equal((await handle({...resume,workId:'other'})).code,404)
 assert.ok(config.calls.every(c=>!c.command || c.command.type==='get_state'))
})
test('并发请求只建一次，变更请求、越权字段、任意模型与未知作品失败',async t=>{
 const {handle,body,paths,prefs}=env(t);const [a,b]=await Promise.all([handle(body),handle(body)])
 assert.ok(a.item);assert.equal(a.item.id,b.item.id);assert.equal(paths().length,1)
 assert.equal((await handle({...body,kind:'general'})).code,409)
 for(const fields of [{kind:'constructor'},{workId:'none'},{cwd:'/'},{type:'prompt'},{provider:'unsafe'},{action:'set_model'}])assert.ok((await handle({...body,requestId:randomUUID(),...fields})).error)
 assert.equal((await handle({...prefs,preferences:{script:{...beta,modelId:'no'}}})).code,422)
 assert.equal(paths().length,1)
})
test('无声回退被拦截；Pi 离线仍能查关联，不补建会话',async t=>{
 const {handle,config,body,paths}=env(t);config.override=beta;assert.equal((await handle(body)).code,422)
 config.offline=true;const {items}=await handle(null,'one');assert.equal(items.length,1)
 assert.equal((await handle(body)).code,503);assert.equal(paths().length,1)
 config.offline=false;rmSync(paths()[0]);assert.equal((await handle(body)).code,404);assert.equal(paths().length,0)
})
test('清理期间不会写入 Pi 会话文件和作品关联',async t=>{
 const {handle,db,body,paths}=env(t);const guards=taskGuards(db,'.',()=>[]);guards.reserve(['one'],true)
 assert.equal((await handle(body)).code,409);assert.equal(paths().length,0);assert.deepEqual((await handle(null,'one')).items,[])
})

test('建会前和恢复前核对制作断点，不用过期证据新建或跳转',async t=>{
 let checkpoint='first'
 const {handle,body,paths,entries}=env(t,async()=>({checkpoint,adopted:[],skills:{},progress:{steps:[],next:'复核主片'}}))
 assert.equal((await handle({...body,checkpoint:'older'})).code,409);assert.equal(paths().length,0)
 const {item}=await handle({...body,checkpoint});assert.match(entries(item.id)[3].message.content,/复核主片/)
 checkpoint='second';const resume={action:'resume',id:item.id,workId:'one',checkpoint:'first'}
 assert.equal((await handle(resume)).code,409);assert.equal((await handle({...resume,checkpoint})).item.id,item.id);assert.equal(paths().length,1)
})
