import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import {productionProgress} from '../creative-progress.mjs'
import {withProgress,sessionContext} from '../creative-context.mjs'
import {query} from '../desk-mcp.mjs'

function fixture(t) {
 const root=mkdtempSync(join(tmpdir(),'desk-resume-'));t.after(()=>rmSync(root,{recursive:true,force:true}))
 const context={workId:'one',bindingKey:'b',status:'matched',skills:{video:'whiteboard-video'},project:'ai知识大赏/白板/episodes/22-验证',delivery:'ai知识大赏/交付/第22期_验证',adopted:[]}
 const pack=context.delivery+'/发布包',work='ai知识大赏/白板/build/22-验证/work',video=pack+'/主片.mp4',timing=work+'/audio/timing.json',source=context.project+'/旁白.json'
 function write(path,value){const file=join(root,path);mkdirSync(dirname(file),{recursive:true});const text=typeof value==='string'?value:JSON.stringify(value);writeFileSync(file,text);return createHash('sha256').update(text).digest('hex')}
 write(source,{scenes:[{lines:['第一句。']},{lines:['2.5%']}]});write(work+'/audio/mix.wav','audio');write(context.project+'/board.js','source');write(pack+'/发布.json',{episode:22,video:'主片.mp4'})
 const report={schemaVersion:1,inputs:{video:{sha256:write(video,'video')},timing:{sha256:write(timing,{captions:[{text:'第一句',start:0,end:1},{text:'2.5%',start:1,end:2}]})}},machineChecksPassed:true,overall:'needs_review',acceptancePassed:false,checks:[{id:'decode',status:'pass'},{id:'thumbnail_readability',status:'needs_review'},{id:'private',status:'skipped'}]}
 const update=()=>write(pack+'/验收/report.json',report);update()
 return {root,context,source,video,timing,report,pack,write,update,read:()=>productionProgress(root,context,join(root,video))}
}
test('主片和时间轴均吻合才引用机器结果，人工复核和跳过单列，断点不暴露源文件',async t=>{
 const {read,context,root,write,source}=fixture(t);const p=await read();assert.equal(p.state,'machine_passed');assert.equal(p.pendingCount,1);assert.equal(p.skipped,1)
 const c=withProgress(context,p);assert.equal(withProgress(context,await read()).checkpoint,c.checkpoint);assert.match(sessionContext(c,'video'),/主片断点/)
 const value=await query('get_work_context',{workId:'one',kind:'video'},async()=>({...c,kind:'video'}));assert.equal(value.progress.state,'machine_passed');assert.ok(!JSON.stringify(value).includes(root));assert.ok(!JSON.stringify(value).includes('episodes/'))
 write(source,{scenes:[{lines:['第一句']},{lines:['25%']}]});const q=await read();assert.equal(q.difference,2);assert.notEqual(withProgress(context,q).checkpoint,c.checkpoint)
})
test('同大小替换主片、改动时间轴、错误报告、机器失败都不得复用通过结论',async t=>{
 const {read,video,write,timing,report,update,pack}=fixture(t)
 write(video,'other');assert.equal((await read()).state,'stale');write(video,'video')
 report.checks.push({status:'fail'});update();assert.equal((await read()).state,'failed')
 write(timing,{captions:[{text:'替换',start:0,end:1}]});assert.equal((await read()).state,'stale')
 write(pack+'/验收/report.json','{');assert.equal((await read()).state,'unknown')
})
test('不按期号搜索，不接受目录越界、链接或仅旧版验收',async t=>{
 const {read,pack,root,context,write}=fixture(t)
 rmSync(join(root,pack,'验收'),{recursive:true});write(pack+'/发布包验收.json',{machineChecksPassed:true});assert.equal((await read()).state,'unverified')
 write(pack+'/发布.json',{video:'../其他.mp4'});assert.equal((await read()).state,'incomplete')
 symlinkSync(root,join(root,pack,'验收'),'junction');assert.equal((await read()).state,'unknown')
 context.status='conflict';assert.deepEqual((await read()).steps,[]);context.status='unconfigured';assert.equal(await read(),null)
})

test('只跟踪已绑定的固定文件，实际改写和新增可区分，不收集任意私有文件',async t=>{
 const {root,context,video,write}=fixture(t);const scan=async()=>{const tracked={};await productionProgress(root,context,join(root,video),tracked);return tracked}
 const a=await scan();write(context.project+'/board.js','another');write(context.project+'/README.md','design');write(context.project+'/私人.md','not tracked');const b=await scan()
 assert.ok(a['工程/board.js']);assert.notEqual(a['工程/board.js'],b['工程/board.js']);assert.ok(b['工程/README.md']);assert.equal(b['工程/私人.md'],undefined);assert.deepEqual(b,await scan())
})
