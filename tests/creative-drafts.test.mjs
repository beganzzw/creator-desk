import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createCreativeDrafts,preflight} from '../creative-drafts.mjs'
import {taskGuards} from '../storage/tasks.mjs'
import {query} from '../desk-mcp.mjs'

function fixture(t) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close())
  const work={id:'one',title:'测试',channels:{xhs:{status:'prepared'},channels:{status:'prepared'}}}
  const draft={materialKey:'v1',assets:[{role:'video',title:'成片',path:'private'}],materials:{title:'测试',body:'正文'}}
  const catalog=()=>({data:{works:[work,{...work,id:'two'}]}})
  const service=()=>createCreativeDrafts({db,catalog,publishDetails:()=>draft,transaction:fn=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec(r.error?'ROLLBACK':'COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}},active:()=>false})
  const {list,run}=service()
  const save=(fields={})=>run({workId:'one',action:'save',title:'标题',author:'测试',content:'第一版',kind:'script',revision:0,requestId:randomUUID(),...fields})
  const decide=(id,revision,action='adopt',workId='one')=>run({id,revision,action,workId},true)
  return {db,service,save,decide,list,run,draft,work}
}
test('并发写冲突、幂等请求、独立渠道和人工版本恢复',t=>{
 const {save,decide,service,list,run}=fixture(t),requestId=randomUUID()
 const first=save({requestId}).item
 assert.equal(save({requestId}).replayed,true);assert.equal(save({requestId,content:'改写'}).code,409)
 assert.equal(save().code,409);assert.equal(decide(first.id,1,'adopt','two').code,409)
 assert.ok(run({action:'adopt',workId:'one',id:first.id,revision:1}).error)
 assert.ok(decide(first.id,1).items[0].adopted)
 assert.equal(save({revision:1}).code,409)
 const second=save({revision:2,content:'第二版'}).item
 assert.equal(second.version,2);assert.equal(second.adoptedId,first.id);assert.equal(second.adopted,false)
 assert.equal(decide(first.id,2,'undo').code,409)
 assert.ok(decide(second.id,3).items[0].adopted)
 assert.equal(decide(second.id,4,'undo').items[0].adoptedId,null)
 assert.ok(decide(first.id,5).items[1].adopted)
 assert.equal(service().list('one').items[1].content,'第一版')
 for(const platform of ['xhs','channels']) assert.equal(save({kind:'copy',platform}).item.version,1)
 assert.equal(list('two').items.length,0)
})
test('采用与候选分开读取，MCP 不暴露决策或删除',async t=>{
 const {save,decide,list}=fixture(t);const first=save().item;decide(first.id,1);save({revision:2,content:'候选'})
 const read=async path=>{assert.equal(path,'creative-drafts?workId=one');return list('one')}
 const args={workId:'one',kind:'script'};const r=await query('list_drafts',args,read)
 assert.equal(r.revision,3);assert.equal(r.items[0].content,undefined)
 assert.equal((await query('list_drafts',{...args,adoptedOnly:true},read)).items[0].content,'第一版')
 for(const name of ['save_draft','adopt','delete'])await assert.rejects(query(name,args,read))
 const input=JSON.stringify({jsonrpc:'2.0',method:'tools/list',id:1})+'\n'
 const r2=spawnSync(process.execPath,[fileURLToPath(new URL('../desk-mcp.mjs',import.meta.url)),'--allow-drafts'],{input,encoding:'utf8'})
 assert.deepEqual(JSON.parse(r2.stdout).result.tools.filter(t=>!t.annotations.readOnlyHint).map(t=>t.name),['save_draft'])
})
test('素材快照不泄露路径，登记、采用都重新核对版本',t=>{
 const {save,draft,decide}=fixture(t);const args={kind:'material',platform:'xhs'}
 assert.equal(save({...args,expectedKey:'old'}).code,409)
 const m=save({...args,expectedKey:'v1'}).item;assert.ok(!JSON.stringify(m).includes('private'))
 draft.materialKey='new';assert.equal(decide(m.id,1).code,409)
})
test('多渠道计划只保存候选，拒绝无效时间、重复渠道、外部任务字段和越权操作',t=>{
 const {save,decide,work}=fixture(t);const p={platform:'xhs',action:'publish',scheduledAt:'2027-02-28T16:00'},skip={platform:'channels',action:'skip'}
 for(const plans of [[],[p,p],[{...p,scheduledAt:'2027-02-29T16:00'}],[{...p,platform:'other'}],[{...p,action:'skip'}],[{...p,force:true}]]) assert.ok(save({kind:'plan',plans}).error)
 assert.ok(save({adopted:true}).error);assert.ok(save({kind:'copy'}).error)
 const m=save({kind:'plan',plans:[p,skip]}).item;assert.ok(decide(m.id,1).items[0].adopted)
 assert.deepEqual(work.channels,{xhs:{status:'prepared'},channels:{status:'prepared'}})
})
test('仅设平台素材也能预检与保存快照，删除配置后不能采用旧稿',t=>{
 const {work,run,save,decide}=fixture(t)
 work.platformMaterials={youtube:{paths:{video:'备用.mp4'}}}
 const platform='youtube'
 assert.deepEqual(run({workId:'one',action:'preflight',platform}).errors,[])
 const first=save({kind:'material',platform,expectedKey:'v1'}).item
 assert.equal(first.materials[0].platform,platform)
 assert.equal(work.channels[platform],undefined)
 delete work.platformMaterials[platform]
 assert.equal(decide(first.id,1).code,409)
 assert.ok(run({workId:'one',action:'preflight',platform}).error)
})
test('已有草稿阻止彻底删除；清理锁阻止插入',t=>{
 const {db,work,save}=fixture(t);const g=taskGuards(db,'.',()=>[])
 g.reserve(['one'],true);assert.throws(()=>save(),/storage_locked/);g.release();assert.ok(save().item)
 const project={category:'purge',cacheKind:'project',workIds:['one'],title:work.title,removal:{roots:['foo'],workId:'one'}}
 assert.match(g.snapshot(project,{data:{works:[work]}}).reason,/禁止彻底删除/)
})
test('预检不把预约状态、平台规范与图文类型混淆',t=>{
 const {draft}=fixture(t);draft.materials.title='超'.repeat(21);draft.materials.body='长'.repeat(301)
 assert.ok(preflight(draft,'xhs').errors.length);assert.ok(preflight(draft,'channels').errors.length)
 assert.ok(preflight(draft,'wechat').errors.length);assert.equal(preflight(draft,'wechat__article').errors.length,0)
 assert.equal(preflight({...draft,blocked:'已预约'},'wechat__article',true).errors.length,2)
})

test('创作稿索引按作品、渠道分组，不返回正文；已采用旧版和最新候选互不覆盖',t=>{
 const {save,service,decide}=fixture(t)
 const desk=service();assert.deepEqual(desk.summary().items,[])
 const v1=save().item;decide(v1.id,1);const v2=save({revision:2,title:'候选'}).item
 for(const platform of ['channels','xhs']) save({kind:'copy',platform})
 save({workId:'two'})
 const items=desk.summary().items;assert.equal(items.length,4)
 assert.ok(items.every(r=>!('content' in r) && !('payload' in r)))
 assert.deepEqual(items.map(r=>r.adoptedId),[null,null,null,v1.id]);assert.equal(items[3].id,v2.id)
 assert.equal(items[3].adoptedVersion,1);assert.equal(items[3].title,'候选')
 decide(v1.id,3,'undo');assert.equal(desk.summary().items[3].adoptedVersion,null)
})
