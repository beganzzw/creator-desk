import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {createExperience,evidence} from '../creative-experience.mjs'
import {publicContext,withProgress} from '../creative-context.mjs'
import {query,tools} from '../desk-mcp.mjs'

const channel={status:'published',publishedAt:'2025-01-02 10:00',account:'账号',platformWorkId:'p'}
const current={id:'current',series:'AI 知识大赏',episode:'03',title:'本期',channels:{xhs:channel}}
const other={...current,id:'other',title:'同一期号不同作品',series:'ai知识大赏'}
const foreign={...current,id:'foreign',series:'其他'}
const works=[current,other,foreign],data={works,platforms:[{id:'xhs',name:'小红书'}]}
const snap={workId:'other',platform:'xhs',capturedAt:'2025-01-03 12:00',platformWorkId:'p',account:'账号',metrics:{观看数:0,评论数:null},units:{观看数:'次'},source:{title:'原生',url:'private'},metricGroups:[{source:'诊断',window:'截至昨日',metrics:{完播率:12},units:{完播率:'%'},approximateMetrics:['完播率']}]}
const reviews=[{workId:'other',id:'review',status:'done'},{workId:'other',id:'draft',status:'running'},{workId:'foreign',id:'hidden',status:'done'}]
function env(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close())
 const svc=createExperience({db,transaction:f=>f()})
 const read=()=>svc.read(current,data,[snap],reviews)
 const add=(fields={})=>({workId:'other',action:'experience',category:'copy',platform:'xhs',revision:read().revision,requestId:randomUUID(),text:'仅用于小红书',...fields})
 const save=b=>svc.save(b,data)
 return {read,save,add,svc}
}
test('只取同系列其他作品各渠道最近快照，保留零、近似、来源与窗口，不累加、不泄漏',()=>{
 const rows=evidence(current,works,[snap,{...snap,capturedAt:'2025-01-03 10:00',metrics:{观看数:900}},...['current','foreign'].map(workId=>({...snap,workId}))],reviews)
 assert.equal(rows.length,1);assert.equal(rows[0].workId,'other');assert.equal(rows[0].reviewId,'review')
 const s=rows[0].samples[0];assert.equal(s.verified,false);assert.deepEqual(s.metrics.map(m=>m.value),[0,12]);assert.equal(s.metrics[1].window,'截至昨日');assert.equal(s.metrics[1].approximate,true);assert.ok(!JSON.stringify(rows).includes('private'))
})
test('不混账号、原生 ID、内容类型、未发布和未来数据；身份歧义不强取最新',()=>{
 for(const bad of [{account:'别的账号'},{platformWorkId:'x'},{contentType:'image_set'},{capturedAt:'2099-01-01 18:00'},{capturedAt:'2025-01-02 09:59'}]) assert.equal(evidence(current,works,[{...snap,...bad}],[]).length,0)
 const peer=fields=>[current,{...other,channels:{xhs:{...channel,...fields}}}]
 assert.equal(evidence(current,peer({status:'booked'}),[snap],[]).length,0)
 assert.equal(evidence(current,peer({platformWorkId:null}),[snap,{...snap,platformWorkId:'z'}],[]).length,0)
})
test('确认经验跨作品生效，按工作类型和平台过滤，撤销使旧断点失效且请求幂等',async t=>{
 const {read,save,add,svc}=env(t);const b=add();assert.equal(save(b).revision,1);assert.equal(save(b).replayed,true);assert.equal(save({...b,text:'替换'}).code,409)
 const ctx=()=>withProgress({workId:current.id,adopted:[],skills:{},experience:read()},null)
 const before=ctx();assert.equal(publicContext(before,'script').experience.rules.length,0);assert.equal(publicContext(before,'copy').experience.rules[0].workId,'other');assert.equal(svc.read(foreign,data,[],[]),undefined)
 const q=(section,opts={})=>query('get_series_experience',{workId:'current',kind:'copy',section,...opts},async()=>publicContext(ctx(),'copy',true))
 assert.equal((await q('rules',{platform:'wechat'})).total,0);assert.equal((await q('samples')).items[0].metrics[0].value,0);assert.equal((await q('reviews')).items[0].reviewId,'review')
 assert.equal(save({workId:'current',action:'retire',revision:1,requestId:randomUUID(),id:read().rules[0].id}).revision,2)
 assert.equal(read().rules.length,0);assert.notEqual(before.checkpoint,ctx().checkpoint);await assert.rejects(q('rules',{expectedRevision:1}),/已更新/)
 assert.ok(tools.find(t=>t.name==='get_series_experience').annotations.readOnlyHint)
})
test('拒绝跨系列写入、未知平台、空白文本、过期版本和额外字段',t=>{
 const {read,save,add}=env(t)
 for(const bad of [{workId:'foreign'},{category:'bad'},{platform:'other'},{text:' '},{text:'a'.repeat(401)},{approved:true},{revision:10}]) assert.ok(save(add(bad)).error)
 assert.equal(read().revision,0)
})
