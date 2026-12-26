import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {query,tools} from '../desk-mcp.mjs'

const secret='private-example'
const channel={status:'booked',scheduledAt:'2026-12-21T13:00',reviewStatus:'reviewing',source:'manual',url:`https://example.invalid/${secret}`,copyText:secret}
const work={id:'one',series:'AI 知识',title:'标题',episode:'07',video:secret,channels:{wechat:channel,wechat__article:{status:'skipped'}}}
const snap={workId:'one',platform:'wechat',account:'a',metrics:{阅读:0,收藏:null},units:{阅读:'次'},source:{title:'管理页',url:secret},capturedAt:'2026-12-21 09:00'}
const review={id:'review-'+'a'.repeat(36),workId:'one',status:'done',packet:secret,report:`已完成 https://example.invalid/${secret} D:\\${secret}`}
const catalog={works:[work,{...work,id:'two'}],snapshots:[{...snap,capturedAt:'2026-12-20 08:30',metrics:{阅读:3}},snap,{...snap,account:'b'}],agentTasks:[secret],reviewSessions:[review]}
const read=async path=>{assert.equal(path,'catalog');return catalog}
test('保留同名作品和渠道，手动预约不升级为已核实',async()=>{
 const works=await query('list_works',{series:'AI知识',episode:7,limit:1},read)
 assert.equal(works.total,2);assert.equal(works.nextOffset,1)
 const result=await query('list_plans',{workId:'one',platform:'wechat',date:'2026-12-21'},read)
 assert.equal(result.total,1);assert.equal(result.items[0].verified,false);assert.equal(result.items[0].reviewStatus,'reviewing');assert.ok(!JSON.stringify([works,result]).includes(secret))
})
test('保留零、空缺、单位和账号，最新快照不叠加',async()=>{
 const result=await query('get_metrics',{},read);assert.equal(result.total,2);assert.deepEqual(result.items[0].metrics,snap.metrics);assert.deepEqual(result.items[0].units,snap.units)
 assert.equal((await query('get_metrics',{history:true,account:'a'},read)).total,2);assert.ok(!JSON.stringify(result).includes(secret))
})
test('核对状态和报告只读脱敏，拒绝跨作品报告',async()=>{
 const result=await query('get_sync_status',{platform:'wechat__article'},async path=>{assert.equal(path,'publication-sync');return {platforms:[{id:'wechat',last:{issues:[`错误 https://example.invalid/${secret}`],suggestions:[secret]}}]}})
 assert.equal(result.platforms.length,1);assert.ok(!JSON.stringify(result).includes(secret))
 const args={reviewId:review.id};const reports=await query('list_reviews',args,async path=>path==='catalog'?catalog:{review})
 assert.match(reports.items[0].excerpt,/已完成/);assert.ok(!JSON.stringify(reports).includes(secret))
 await assert.rejects(query('list_reviews',args,async path=>path==='catalog'?catalog:{review:{...review,workId:'two'}}))
})
test('拒绝任意请求、越界分页和未知工具',async()=>{
 for(const [name,args] of [['list_plans',{url:'http://example.invalid'}],['list_works',{limit:31}],['list_reviews',{reviewId:'../'}],['publish',{}]]) await assert.rejects(query(name,args,()=>assert.fail()),/无效/)
})
test('stdio 握手、通知、工具列表与禁止写入',()=>{
 const input=['initialize','notifications/initialized','tools/list','tools/call'].map((method,i)=>JSON.stringify({jsonrpc:'2.0',id:i===1?undefined:i,method,params:{name:'publish'}})).join('\n')+'\n'
 const run=spawnSync(process.execPath,[fileURLToPath(new URL('../desk-mcp.mjs',import.meta.url))],{input,encoding:'utf8',timeout:5000})
 assert.equal(run.status,0);const [init,list,error]=run.stdout.trim().split('\n').map(JSON.parse)
 assert.equal(init.result.protocolVersion,'2025-11-25');assert.deepEqual(list.result.tools,tools);assert.ok(tools.every(t=>t.annotations.readOnlyHint));assert.equal(error.error.code,-32602)
})

const args={workId:'one',platform:'wechat'}
const draft={work,platform:{id:'wechat'},channel:{local:true,materialKey:'old'},materialKey:'new',materials:{title:'稿件',body:'文'.repeat(3000)+'😀',topics:'#测试',sourceText:secret},assets:[{role:'video',path:`D:\\${secret}\\a.mp4`},{role:'cover',href:'/asset/cover.a',path:`D:\\${secret}\\a.png`}]}
function fixture(data=draft) {
 return async path=>{
   if(path==='catalog')return catalog
   assert.equal(path,'publish?workId=one&platform=wechat')
   return data
 }
}
test('当前稿不当作线上版本；清单隐藏目录，正文按码点分段并拒绝变更',async()=>{
 const load=fixture(), m=await query('get_materials',args,load)
 assert.equal(m.registrationMatch,false);assert.equal(m.assets[1].previewIndex,1);assert.equal(m.assets[0].fileName,'a.mp4')
 const copy=await query('get_copy',{...args,expectedKey:m.currentKey},load)
 assert.equal(copy.nextOffset,3000);assert.equal((await query('get_copy',{...args,offset:3000},load)).body,'😀')
 assert.ok(!JSON.stringify([copy,m]).includes(secret))
 await assert.rejects(query('get_copy',{...args,expectedKey:'old'},load),/变化/)
 assert.equal((await query('get_materials',args,fixture({...draft,channel:{}}))).registrationMatch,null)
})
test('未登记发布的专用素材可供读取，不计入发布记录和评论渠道',async()=>{
 const target={workId:'one',platform:'douyin'}
 const load=async path=>{
   if(path==='catalog')return {works:[{...work,platformMaterials:{douyin:{paths:{video:secret}}}}]}
   assert.equal(path,'publish?workId=one&platform=douyin')
   return {...draft,platform:{id:'douyin'},channel:{status:'pending'}}
 }
 const item=(await query('list_works',{workId:'one'},load)).items[0]
 assert.deepEqual(item.materialPlatforms,['douyin'])
 assert.equal(item.channels.includes('douyin'),false)
 assert.equal((await query('list_plans',target,load)).total,0)
 const manifest=await query('get_materials',target,load)
 assert.equal(manifest.registeredKey,null)
 assert.equal((await query('get_copy',{...target,expectedKey:manifest.currentKey},load)).draftTitle,'稿件')
 await assert.rejects(query('list_comments',target,load),/不存在/)
 assert.ok(!JSON.stringify([item,manifest]).includes(secret))
})
test('图文稿按已登记指纹比对，不用当前指纹自证；拒绝跨渠道和跨作品',async()=>{
 const article={...args,platform:'wechat__article'}
 const load=async path=>path==='catalog'?catalog:{...draft,contentType:'article',channel:{materialKey:'new',submittedMaterialKey:'old'}}
 assert.equal((await query('get_materials',article,load)).registrationMatch,false)
 await assert.rejects(query('get_copy',args,load),/类型/)
 await assert.rejects(query('get_copy',args,fixture({...draft,work:{id:'other'}})),/作品/)
 await assert.rejects(query('get_copy',{platform:'wechat'},read),/ID/)
 await assert.rejects(query('get_materials',{...args,platform:'xhs'},read),/不存在/)
})
test('封面只能从同一稿清单读取，禁止路径、外链、过期图片及越界索引',async t=>{
 const sharp=(await import('sharp')).default
 const data=await sharp({create:{width:1000,height:500,channels:3,background:'#fff'}}).png().toBuffer()
 const fetch=t.mock.method(globalThis,'fetch',async (url,opts)=>{
  assert.equal(url,'http://127.0.0.1:8789/asset/cover.a');assert.equal(opts.redirect,'error');assert.equal(opts.method,undefined)
  return new Response(data,{headers:{'content-type':'image/png','content-length':String(data.length)}})
 })
 for(const href of ['https://example.invalid','/asset/../file','/asset/video.a','/asset/cover.a?x'])await assert.rejects(query('get_cover',args,fixture({...draft,assets:[{role:'cover',href}]})))
 await assert.rejects(query('get_cover',{...args,index:2},fixture()))
 assert.equal(fetch.mock.callCount(),0)
 const img=await query('get_cover',args,fixture());assert.equal(img.previewWidth,768);assert.equal(img.previewHeight,384)
 assert.ok(!JSON.stringify(img).includes('base64'))
 await assert.rejects(query('get_cover',args,fixture({...draft,assets:[{...draft.assets[1],sha256:'0'.repeat(64)}]})),/无法预览/)
})
test('抖音缓存不暴露作者、联系方式、ID；未采集不同于已采集为空',async()=>{
 const a={workId:'one',platform:'douyin'}
 const load=cache=>async path=>{
   if(path==='catalog')return {works:[{...work,channels:{douyin:{}}}]}
   assert.equal(path,'work-comments?workId=one&platform=douyin');return cache
 }
 for(const status of ['idle','empty','unavailable']) assert.equal((await query('list_comments',a,load({status,items:[]}))).cacheStatus,status)
 const cache={status:'cached',items:[{author:secret,id:secret,text:'联系 13812345678 @user test@example.com',replies:[{text:'收到',isAuthor:true}]}]}
 const rows=await query('list_comments',{...a,includeReplies:true},load(cache))
 assert.equal(rows.total,2);assert.equal(rows.items[1].isCreator,true);assert.doesNotMatch(JSON.stringify(rows),/private-example|13812345678|@/)
 await assert.rejects(query('list_comments',args,read),/抖音/)
})

test('文章展示封面可独立预览，保留插图顺序并拒绝过期预览清单',async t=>{
 const sharp=(await import('sharp')).default
 const bytes=await sharp({create:{width:90,height:38,channels:3,background:'red'}}).png().toBuffer()
 const cover={name:'封面.png',href:'/asset/cover.demo',title:'通用封面'}
 const a={workId:'one',platform:'wechat__article'}
 const load=async path=>path==='catalog'?catalog:{...draft,contentType:'article',channel:{covers:[cover]},assets:[{role:'image',order:1}]}
 const manifest=await query('get_materials',a,load)
 assert.deepEqual(manifest.assets.map(x=>[x.role,x.previewIndex,x.order]),[['cover',1,undefined],['image',2,1]])
 assert.equal(manifest.assets[0].displayOnly,true)
 t.mock.method(globalThis,'fetch',async url=>{assert.equal(url,'http://127.0.0.1:8789/asset/cover.demo');return new Response(bytes,{headers:{'content-length':String(bytes.length),'content-type':'image/png'}})})
 const args={...a,expectedKey:manifest.currentKey,expectedPreviewKey:manifest.previewKey}
 assert.equal((await query('get_cover',args,load)).width,90)
 cover.sha256='a'.repeat(64);await assert.rejects(query('get_cover',args,load),/封面清单已变化/)
})
