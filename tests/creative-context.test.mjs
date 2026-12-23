import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {workContext,sessionContext,publicContext} from '../creative-context.mjs'
import {query} from '../desk-mcp.mjs'

function fixture(t) {
 const workspace=mkdtempSync(join(tmpdir(),'desk-a6-')); t.after(()=>rmSync(workspace,{recursive:true,force:true}))
 const work={id:'a',series:'AI 知识大赏',episode:'21',topic:'结束标记',title:'标题'},works=[work]
 const root=join(workspace,'ai知识大赏','白板','episodes')
 for(const name of ['21-结束标记','21-上下文压缩']) mkdirSync(join(root,name),{recursive:true})
 mkdirSync(join(workspace,'ai知识大赏','交付','第21期_结束标记'),{recursive:true})
 mkdirSync(join(workspace,'.pi'))
 const configure=overrides=>writeFileSync(join(workspace,'.pi','creator-desk-series.json'),JSON.stringify({version:1,whiteboard:{series:'AI知识大赏',skills:{video:'whiteboard-video',script:'whiteboard-video'},overrides}}))
 configure({})
 const items=[{workId:'a',kind:'script',id:'v2',version:2,revision:3,content:'候选稿',adopted:false},{workId:'a',kind:'script',id:'v1',version:1,revision:3,content:'定稿',adopted:true},{workId:'b',kind:'script',id:'other',adopted:true}]
 return {workspace,root,work,works,configure,items,read:()=>workContext({workspace,work,works,drafts:{list:()=>({items})}})}
}
test('同一期只使用确切工程，交接不注入正文或错误作品，运营不触发制作 Skill',t=>{
 const {read}=fixture(t);const c=read()
 assert.equal(c.project,'ai知识大赏/白板/episodes/21-结束标记');assert.equal(c.delivery,'ai知识大赏/交付/第21期_结束标记')
 assert.equal(publicContext(c,'analysis').skill,null);assert.equal(publicContext(c,'video').skill,'whiteboard-video')
 assert.deepEqual(c.adopted.map(x=>x.id),['v1']);assert.ok(!JSON.stringify(publicContext(c,'video')).includes('episodes/'))
 const msg=sessionContext(c,'video');assert.match(msg,/script V1/);assert.doesNotMatch(msg,/候选稿|定稿|上下文压缩/)
})
test('新建作品继承规范，不根据标题猜工程；单件覆盖不影响其他系列',t=>{
 const {read,work,configure}=fixture(t);delete work.episode;delete work.topic;work.title='第21期 结束标记'
 assert.equal(read().status,'unlinked');assert.equal(read().skills.script,'whiteboard-video')
 configure({a:{project:'21-结束标记',skills:{script:null}}});assert.equal(read().status,'matched');assert.equal(publicContext(read(),'script').skill,null)
 work.series='其他';assert.equal(read().status,'unconfigured');assert.equal(read().project,undefined)
})
test('拒绝跨期、越界、目录链接、归属冲突及缺失工程',t=>{
 const {configure,read,root,workspace}=fixture(t)
 for(const project of ['22-结束标记','21-../private','21-x\\secret','21-/','21-`run`']) {configure({a:{project}});assert.equal(read().status,'invalid')}
 configure({b:{project:'21-结束标记'}});assert.equal(read().status,'conflict');assert.equal(read().project,undefined)
 configure({a:{project:'21-新工程'}});assert.equal(read().status,'missing')
 symlinkSync(workspace,join(root,'21-新工程'),'junction');assert.equal(read().status,'missing')
})
test('新版候选不顶替旧版，跨页读取遇到撤销采用立即停止',async t=>{
 const {items,read}=fixture(t);items[1].content='字'.repeat(3001)
 const api=async path=>path.startsWith('creative-context?')?publicContext(read(),'video'):{items}
 const args={workId:'a',kind:'video'};const ctx=await query('get_work_context',args,api)
 const r=ctx.adopted[0];const pin={workId:'a',adoptedOnly:true,draftId:r.id,expectedRevision:r.revision}
 assert.equal((await query('list_drafts',pin,api)).items[0].nextStart,3000)
 items[1].adopted=false;await assert.rejects(query('list_drafts',{...pin,start:3000},api),/版本已变化/)
 assert.equal((await query('get_work_context',args,api)).hasAdoptedScript,false)
 await assert.rejects(query('get_work_context',{...args,workId:'other'},api),/不一致/)
 await assert.rejects(query('get_work_context',{...args,path:'../'},api))
})
