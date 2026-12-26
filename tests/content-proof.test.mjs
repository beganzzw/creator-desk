import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { imageVisual } from '../scripts/wechat-image-receipt.mjs'
import { contentPrompt, contentRoutes, contentReadbackProblem, contentReceiptProblem } from '../agent/content-proof.mjs'
import { contentFiles, collectContentReadback, collectContentProof } from '../scripts/content-editor.mjs'

const ids = {xhs:['xhs.user','a'.repeat(24)], douyin:['douyin.uid','123'], bilibili:['bilibili.mid','456'],
  channels:['channels.finder','channel'], youtube:['youtube.channel','UC'+'a'.repeat(22)], wechat:['wechat.original','gh_abc'],
  zhihu:['zhihu.user','alice'], kuaishou:['kuaishou.user','abc']}
const bytes = await Promise.all(['red','blue'].map(background => sharp({create:{width:48,height:48,channels:3,background}}).png().toBuffer()))
const images = await Promise.all(bytes.map(async (data,i) => ({order:i+1,name:`${i}.png`,href:`/asset/${i}`,width:48,height:48,
  sha256:createHash('sha256').update(data).digest('hex'),visual:await imageVisual(data)})))
function fixture(key='xhs__image_set', illustrated=false) {
  const [platform,contentType] = key.split('__'), [nativeType,nativeId] = ids[platform]
  const accountIdentity = {nativeType,nativeId,profileId:'Profile 1'}
  const accountBinding = {...accountIdentity,version:1,id:'binding',platform,revision:1,account:'A',displayName:'A',profileName:'A',verifiedAt:'2025-01-01'}
  const withImages = illustrated || contentType === 'image_set'
  const materials = {title:'同名',body:illustrated ? '甲![](0.png)乙![](1.png)丙' : '第一段\n\n第二段'}
  const imageSet = {...materials,materialKey:'key',images:withImages ? structuredClone(images) : []}
  const result = {contentType,imageSet,accountBinding,taskSpaceId:7,pageLabel:'p3',pageCheckpoint:{taskSpaceId:7,pageLabel:'p3'}}
  const task = {id:'t',platform:key,status:'running',result,details:{platform:{id:platform},contentType,materials,materialKey:'key',images:structuredClone(imageSet.images)}}
  const row = {platform,contentType,nativeType:contentRoutes[key][3],accountIdentity,platformWorkId:'abc-01',status:'published',submittedAt:'2025-01-01T10:20',account:'A'}
  const page = {...structuredClone(row),...materials,spaceId:7,label:'p3',declaration:'含AI生成内容',images:withImages ? bytes : [],...(illustrated && {bodyParts:['甲','乙','丙']})}
  return {task,result,row,page}
}
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(),'content-proof-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  return dir
}
async function delivery(key,illustrated) {
  const data = fixture(key,illustrated), {task,result,row,page} = data
  result.imageReadback = await collectContentReadback(task,page)
  task.status = 'awaiting_user'
  const proof = await collectContentProof(task,row,page)
  return {...data,proof,receipt:{...proof,status:row.status,submittedAt:row.submittedAt,account:row.account,accountIdentity:row.accountIdentity}}
}
for (const key of ['douyin','xhs','channels','bilibili','kuaishou','youtube','zhihu'].map(p=>p+'__image_set')
  .concat(['wechat','xhs','bilibili','zhihu'].map(p=>p+'__article'))) {
  test(`${key} prepares and accepts only matching native publication`, async () => {
    const {task,result,receipt} = await delivery(key)
    delete result.pageCheckpoint
    const prep = contentPrompt({...task,status:'running',result:{...result,imageReadback:null}},'prepare')
    assert.ok(prep.includes(contentRoutes[key][1]) && prep.includes('checkpoint-page') && prep.includes('--image-readback'))
    assert.match(contentPrompt(task,'receipt'),/collectContentProof.*--image-proof/)
    assert.equal(contentReadbackProblem(result,result.imageReadback,key),'')
    assert.equal(contentReceiptProblem(result,receipt,key),'')
    for (const patch of [{nativeType:'video'},{platform:'other'},{contentType:result.contentType==='article'?'image_set':'article'},
      {body:'第一段'},{accountIdentity:{...receipt.accountIdentity,nativeId:'wrong'}},{accountIdentity:{...receipt.accountIdentity,profileId:'other'}}]) {
      assert.ok(contentReadbackProblem(result,{...result.imageReadback,...patch},key))
      assert.ok(contentReceiptProblem(result,{...receipt,imageProof:{...receipt.imageProof,...patch}},key))
    }
    for (const patch of [{contentType:'video'},{status:'queued'},{platformWorkId:'other'},{submittedAt:'2025-01-01T10:21'},
      {accountIdentity:{...receipt.accountIdentity,profileId:'other'}}]) assert.ok(contentReceiptProblem(result,{...receipt,...patch},key))
    assert.ok(contentReceiptProblem(result,receipt,'wechat__image_set'))
    assert.throws(()=>contentPrompt({...task,platform:'wechat__image_set'},'prepare'))
  })
}

test('original bytes, checkpoint, resume, order, recompression and article positions', async t => {
  const {task,result,page} = fixture(), dir = temp(t)
  const files = task.details.images.map((img,i) => { img.path=join(dir,img.name); writeFileSync(img.path,bytes[i]); return img.path })
  page.empty = true
  assert.deepEqual(await contentFiles(task,page),files)
  writeFileSync(files[0],bytes[1])
  await assert.rejects(contentFiles(task,page),/原图/)
  result.resumeFromPage = true
  await assert.rejects(contentFiles(task,page),/恢复/)
  await assert.rejects(collectContentReadback(task,{...page,images:[...bytes].reverse()}))
  await collectContentReadback(task,{...page,images:[await sharp(bytes[0]).jpeg().toBuffer(),bytes[1]]})
  await collectContentReadback(task,{...page,singleText:`${page.title}\n\n${page.body}`})
  delete result.pageCheckpoint
  await assert.rejects(collectContentReadback(task,page),/登记/)
  const a = await delivery('wechat__article',true)
  await assert.rejects(collectContentProof(a.task,a.row,{...a.page,bodyParts:['甲乙','','丙']}))
  await assert.rejects(collectContentProof(a.task,{...a.row,platformWorkId:'wrong'},a.page))
  a.receipt.imageProof.images.reverse()
  assert.ok(contentReceiptProblem(a.result,a.receipt,a.task.platform))
})

test('schedule confirmation is separate from publication',async () => {
  const {task,result,receipt} = await delivery('xhs__article')
  result.schedule = {state:'filled',at:'2099-12-01T10:10'}
  assert.match(contentPrompt(task,'receipt'),/confirm-schedule/)
  assert.match(contentPrompt(task,'prepare'),/--schedule-readback/)
  assert.ok(contentReceiptProblem(result,receipt,task.platform))
  result.schedule.at = receipt.submittedAt
  assert.equal(contentReceiptProblem(result,receipt,task.platform),'')
  result.schedule.platformWorkId = 'wrong'
  assert.ok(contentReceiptProblem(result,receipt,task.platform))
})

const skill = new URL('../skills/creator-desk-agent/',import.meta.url)
const mirror = new URL('../../.pi/skills/creator-desk-agent/',import.meta.url)
test('bundled skill documents video proof and matches the workspace copy when installed', () => {
  if (existsSync(mirror)) {
    for (const file of ['SKILL.md','scripts/desk_queue.mjs']) assert.deepEqual(readFileSync(new URL(file,skill)),readFileSync(new URL(file,mirror)))
  }
  assert.match(readFileSync(new URL('SKILL.md',skill),'utf8'),/details.requiresVideoProof.*--content-type video --work-id/)
})

test('CLI posts typed readback, publication and paired video proof, rejects mixed flags before HTTP',async t => {
  const requests = [], dir = temp(t), file = join(dir,'证据.json')
  const preparing = fixture('xhs__article').task
  preparing.result.schedule = { state:'requested', at:'2099-12-01T10:10' }
  const server = createServer(async (req,res) => {
    if (req.method === 'GET') {
      assert.equal(req.url, '/api/agent/tasks/t')
      assert.equal(req.headers['x-desk-run'], undefined)
      return res.end(JSON.stringify({ task: preparing }))
    }
    let body = ''
    for await (const chunk of req) body+=chunk
    requests.push(JSON.parse(body))
    res.end('{"task":{}}')
  })
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const run = (command,...args) => promisify(execFile)(process.execPath,[fileURLToPath(new URL('scripts/desk_queue.mjs',skill)),command,'t',...args],
    {env:{...process.env,CREATOR_DESK_TASK:'t',CREATOR_DESK_PHASE:command==='complete'?'receipt':'prepare',CREATOR_DESK_URL:`http://127.0.0.1:${server.address().port}`}})
  const {result,proof,receipt} = await delivery('xhs__article')
  const invalid = structuredClone(result.imageReadback)
  invalid.accountIdentity.nativeId = '123'
  writeFileSync(file,JSON.stringify(invalid))
  await assert.rejects(run('await-user','--image-readback',file,'--schedule-readback','2099-12-01T10:10'), /账号身份/)
  assert.equal(requests.length,0)
  writeFileSync(file,JSON.stringify(result.imageReadback))
  await run('await-user','--space','7','--page','p3','--image-readback',file,'--schedule-readback','2099-12-01T10:10')
  assert.deepEqual(requests[0].imageReadback,result.imageReadback)
  assert.equal(requests[0].scheduleReadback,'2099-12-01T10:10')
  writeFileSync(file,JSON.stringify(proof))
  const {nativeId,nativeType,profileId} = receipt.accountIdentity
  const complete = (...args) => run('complete','--status','published','--time',receipt.submittedAt,'--account','A','--message','实际公开',
    '--native-id',nativeId,'--native-type',nativeType,'--profile-id',profileId,...args)
  await complete('--image-proof',file)
  assert.deepEqual(requests[1].receipt,{...receipt,url:''})
  const video = ['--content-type','video','--work-id','BV1_abc-2']
  await complete(...video)
  assert.equal(requests[2].receipt.contentType,'video')
  assert.equal(requests[2].receipt.platformWorkId,'BV1_abc-2')
  assert.equal(requests[2].receipt.imageProof,undefined)
  await complete()
  assert.equal(requests[3].receipt.contentType,undefined)
  for (const args of [video.slice(0,2),video.slice(2),[...video,'--image-proof',file],['--content-type','article','--work-id','123'],
    ['--image-proof',file,'--native-id','wrong']]) await assert.rejects(complete(...args))
  assert.equal(requests.length,4)
})
