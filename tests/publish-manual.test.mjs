import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { avMp4 } from './fixtures/media.mjs'

const dir = mkdtempSync(join(tmpdir(), 'chrome-manual-'))
const database = join(dir, 'desk.sqlite')
const folder = join(dir, '系列/交付/作品')
const image = join(folder, '图文/共享/原图/01.png')
const article = join(folder, '文章/文章.md')
const manifest = JSON.parse(readFileSync(new URL('../chrome-extension/manifest.json', import.meta.url)))
const extension = 'chrome-extension://' + createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
  .slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)))
const account = '测试账号'
const future = '2099-12-01T10:00', past = '2025-01-02T18:00'
const endpoint = '/api/publish-manual'
let db, child, origin, workId
async function request(path, body, status = 200, headers = {}) {
  const res = await fetch(origin + path, { method:body ? 'POST' : 'GET', body:JSON.stringify(body),
    headers:{ origin:extension, 'content-type':'application/json', ...headers } })
  const data = await res.json()
  assert.equal(res.status, status, `${path} ${JSON.stringify(data).slice(0, 300)}`)
  return data
}
const draft = (platform, extra = {}, status) => request('/api/publish?' + new URLSearchParams({ workId, platform, method:'manual', ...extra }), undefined, status)
const plan = platform => JSON.parse(db.prepare('SELECT payload FROM plans WHERE work_id=? AND platform=?').get(workId, platform)?.payload ?? 'null')
const tasks = () => db.prepare('SELECT * FROM agent_tasks').all()
const payload = ({channelId:platform, contentType, materialKey, scheduledAt}) => ({ workId, platform, contentType, materialKey, scheduledAt, account,
  ...(scheduledAt ? {status:'booked'} : {status:'published', submittedAt:past}) })
const png = background => sharp({create:{width:40,height:50,channels:3,background}}).png().toBuffer()

before(async () => {
  for (const sub of ['图文/共享/原图','文章','发布包']) mkdirSync(join(folder,sub), { recursive:true })
  writeFileSync(image, await png('red'))
  writeFileSync(join(folder,'图文/共享/发布.md'), '标题：图片标题\n正文：图组正文')
  writeFileSync(article, '# 文章标题\n\n第一段')
  writeFileSync(join(folder,'发布包/成片.mp4'), avMp4)
  writeFileSync(join(folder,'微信公众号发布文案.md'), '标题：视频标题\n正文：视频正文')
  const mocks = [['traffic-sync','createTrafficSync'], ['sticker-sync','createStickerSync']]
    .map(([name, factory]) => [new URL(`../${name}.mjs`, import.meta.url).href, factory])
  const prelude = `import { mock } from 'node:test';
    for (const [url, factory] of ${JSON.stringify(mocks)}) {
      const actual = await import(url);
      mock.module(url, { exports: { [factory]: options => ({ ...actual[factory](options), start() {}, stop() {} }) } });
    }`
  child = spawn(process.execPath, ['--experimental-test-module-mocks','--import',`data:text/javascript,${encodeURIComponent(prelude)}`,
    join(import.meta.dirname,'fixtures/publish-watch-server.mjs')], {stdio:['ignore','pipe','inherit'],env:{...process.env,
      CREATOR_DESK_WORKSPACE:dir, CREATOR_DESK_DB:database, CREATOR_DESK_PORT:'0', LOCALAPPDATA:dir, XDG_STATE_HOME:dir,
      CREATOR_DESK_CLOSE_SPACE:'0', CREATOR_DESK_HANDOFF_SPACE:'0'} })
  for await (const line of createInterface({input:child.stdout})) {
    const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; break }
  }
  assert.ok(origin)
  db = new DatabaseSync(database)
  db.exec('PRAGMA busy_timeout=5000')
  const catalog = await request('/api/catalog', undefined, 200, {origin})
  workId = catalog.works[0].id
  for (const name of [account,'另一个账号']) await request('/api/accounts',{action:'add',platform:'wechat',account:name},200,{origin})
})
beforeEach(() => {
  db.prepare('DELETE FROM plans WHERE work_id=?').run(workId)
})
after(async () => {
  if (child?.exitCode === null && !child.signalCode) { const exit = once(child,'exit'); child.kill(); await exit }
  db?.close()
  rmSync(dir,{recursive:true,force:true})
})

test('只读手动草稿绑定作品、类型、物理平台、素材与北京时间，不派发任务', async () => {
  const preflight = await fetch(origin + endpoint, {method:'OPTIONS',headers:{origin:extension}})
  assert.equal(preflight.status,204)
  assert.equal(preflight.headers.get('access-control-allow-origin'),extension)
  for (const contentType of ['video','image_set','article']) {
    const platform = contentType === 'video' ? 'wechat' : `wechat__${contentType}`
    const d = await draft(platform,{scheduledAt:future})
    assert.equal(d.platform.id,'wechat')
    assert.equal(d.channelId,platform)
    assert.equal(d.contentType,contentType)
    assert.equal(d.scheduledAt,future)
    for (const field of ['title','body','topics']) assert.equal(typeof d.materials[field],'string')
    assert.match(d.materialKey,/^[a-f0-9]{64}$/)
    assert.equal(d.images.length,contentType === 'image_set' ? 1 : 0)
    if (d.images.length) {
      assert.match(d.images[0].href,/^\/asset\//)
      assert.equal(createHash('sha256').update(readFileSync(d.images[0].path)).digest('hex'), d.images[0].sha256)
      assert.equal(d.channel.statusLabel,'已备稿')
      const refreshed = await draft(platform,{materialKey:d.channel.materialKey,scheduledAt:future})
      assert.equal(refreshed.sourceMaterialKey,d.channel.materialKey)
      assert.notEqual(refreshed.materialKey,d.channel.materialKey)
      assert.equal(refreshed.materialKey,d.materialKey)
      await request(endpoint,{...payload(d),materialKey:d.channel.materialKey},409)
    }
    await draft(platform,{scheduledAt:future,materialKey:d.materialKey})
    await draft(platform,{materialKey:'stale'},409)
    assert.equal(plan(platform),null)
  }
  for (const scheduledAt of [past,'2099-02-29T12:00',future+'Z']) await draft('wechat',{scheduledAt},400)
  await draft('douyin__article',{},404)
  await draft('stickers',{},400)
  assert.deepEqual(tasks(),[])
})

test('图文和文章入口与原生编辑器匹配，定时视频保留视频地址', async () => {
  const entries = {
    douyin__image_set:'https://creator.douyin.com/', xhs__image_set:'https://creator.xiaohongshu.com/publish/publish?source=official&target=image',
    wechat__image_set:'https://mp.weixin.qq.com/', channels__image_set:'https://channels.weixin.qq.com/',
    kuaishou__image_set:'https://cp.kuaishou.com/', bilibili__image_set:'https://t.bilibili.com/',
    youtube__image_set:'https://www.youtube.com/', zhihu__image_set:'https://www.zhihu.com/',
    xhs__article:'https://creator.xiaohongshu.com/publish/publish?source=official', wechat__article:'https://mp.weixin.qq.com/',
    bilibili__article:'https://member.bilibili.com/platform/upload/text/edit', zhihu__article:'https://zhuanlan.zhihu.com/write',
    xhs:'https://creator.xiaohongshu.com/publish/publish?source=official&target=video',
  }
  for (const [platform, expected] of Object.entries(entries)) {
    const d = await draft(platform,{scheduledAt:future})
    assert.equal(d.platform.upload,expected)
    assert.equal(d.platform.id,platform.split('__')[0])
    assert.ok(d.channel.statusLabel)
  }
})

test('手动登记拒绝越权、伪造证据、跨渠道复用、错误账号及素材变更', async () => {
  const platform = 'wechat__image_set'
  const body = payload(await draft(platform))
  await request(endpoint,body,403,{origin:'chrome-extension://other'})
  await request(endpoint,body,409,{'x-desk-run':'token'})
  await request(endpoint,body,403,{authorization:'Bearer test'})
  await request(endpoint,body,415,{'content-type':'text/plain'})
  for (const extra of [{verified:true},{taskId:'forged'},{imageProof:{}},{account:'未知账号'},{submittedAt:future},{url:'https://example.org/'},{materialKey:''}]) {
    await request(endpoint,{...body,...extra},400)
  }
  await request(endpoint,{...body,platform:'xhs__image_set'},409)
  await request(endpoint,{...body,contentType:'article'},409)
  await request('/api/publish-receipt', body,409)
  await request('/api/publish-watch', body,409)
  writeFileSync(image, await png('blue'))
  await request(endpoint,body,409)
  assert.equal(plan(platform),null)
  assert.deepEqual(tasks(),[])
  const result = await request(endpoint,payload(await draft(platform)))
  assert.equal(result.verified,false)
  assert.equal(result.source,'manual')
  assert.equal(plan(platform).publishedAt,past.replace('T',' '))
  for (const field of ['imageTaskId','accountIdentity','receiptEvidence','imageProof']) assert.equal(plan(platform)[field],undefined)
  await request(endpoint,body,409)
})

test('原账号与活动任务受保护，文章登记不生成 Bot 回执', async () => {
  const platform = 'wechat__article'
  db.prepare('INSERT INTO plans VALUES (?,?,?)').run(workId,platform,JSON.stringify({workId,platform,status:'prepared',account}))
  const body = payload(await draft(platform))
  await request(endpoint,{...body,account:'另一个账号'},409)
  db.prepare('INSERT INTO agent_tasks VALUES (?,?,?,?,?,?,?,?,?)').run('task-test',workId,platform,'prepare','awaiting_user','','{}',past,past)
  const snapshot = tasks()
  await request(endpoint,body,409)
  assert.deepEqual(tasks(),snapshot)
  db.prepare('DELETE FROM agent_tasks WHERE id=?').run('task-test')
  writeFileSync(article,'# 文章标题\n\n更新正文')
  await request(endpoint,body,409)
  await request(endpoint,payload(await draft(platform)))
  assert.equal(plan(platform).contentType,'article')
  assert.deepEqual(tasks(),[])
})

test('小红书立即视频用原素材换取预约指纹，已有回执任务时拒绝转换', async () => {
  const platform = 'xhs'
  await request('/api/accounts',{action:'add',platform,account},200,{origin})
  const original = await request('/api/publish?' + new URLSearchParams({workId,platform}))
  const options = {scheduledAt:future,materialKey:original.materialKey}
  const d = await draft(platform,options)
  assert.equal(d.sourceMaterialKey,original.materialKey)
  assert.notEqual(d.materialKey,original.materialKey)
  assert.equal(plan(platform),null)
  const body = {...payload(d),reportedWorkId:'0123456789abcdef01234567'}
  await request(endpoint,{...body,materialKey:original.materialKey},409)
  db.prepare('INSERT INTO agent_tasks VALUES (?,?,?,?,?,?,?,?,?)').run('xhs-watch',workId,platform,'receipt','awaiting_user','','{}',past,past)
  try {
    const before = tasks()
    await draft(platform,options,409)
    await request(endpoint,body,409)
    assert.deepEqual(tasks(),before)
    assert.equal(plan(platform),null)
  } finally { db.prepare('DELETE FROM agent_tasks WHERE id=?').run('xhs-watch') }
  await request(endpoint,body)
  const saved = plan(platform)
  assert.equal(saved.status,'booked')
  assert.equal(saved.scheduledAt,future)
  assert.equal(saved.reportedWorkId,body.reportedWorkId)
  assert.equal(saved.verified,false)
  await draft(platform,options,409)
  assert.deepEqual(plan(platform),saved)
})

test('普通立即视频保留旧 watch 和回执，打开 watch 后仍可读取草稿', async () => {
  const platform = 'channels'
  const d = await draft(platform)
  const watch = await request('/api/publish-watch',{workId,platform})
  assert.equal(watch.watching,true)
  await draft(platform,{materialKey:d.materialKey})
  await request(endpoint,payload(d),409)
  await request('/api/publish-receipt',{workId,platform,status:'published',submittedAt:past})
  assert.equal(tasks().find(row => row.id === watch.taskId).status,'done')
})

test('同一作品的图文、文章可独立预约，且不能覆盖对方记录', async () => {
  const before = tasks()
  for (const platform of ['wechat__article','wechat__image_set']) {
    const body = payload(await draft(platform,{scheduledAt:future}))
    await request(endpoint,body)
    assert.equal(plan(platform).contentType,body.contentType)
    assert.equal(plan(platform).verified,false)
    assert.equal(plan(platform).scheduledAt,future)
    assert.equal(plan(platform).status,'booked')
    assert.equal(plan(platform).publishedAt,undefined)
  }
  assert.equal(plan('wechat'),null)
  assert.deepEqual(tasks(),before)
})

test('定时视频重新核对成片，拒绝旧指纹和活动 Bot 任务', async () => {
  const platform = 'wechat'
  const body = payload(await draft(platform,{scheduledAt:future}))
  const file = join(folder,'发布包/成片.mp4')
  writeFileSync(file,Buffer.concat([avMp4,Buffer.alloc(8)]))
  try { await request(endpoint,body,409) } finally { writeFileSync(file,avMp4) }
  const current = payload(await draft(platform,{scheduledAt:future}))
  db.prepare('INSERT INTO agent_tasks VALUES (?,?,?,?,?,?,?,?,?)').run('task-video',workId,platform,'prepare','awaiting_user','','{}',past,past)
  const before = tasks()
  await request(endpoint,current,409)
  await request('/api/publish-receipt',{workId,platform,status:'published',submittedAt:past,account},409)
  assert.equal(plan(platform),null)
  assert.deepEqual(tasks(),before)
  db.prepare('DELETE FROM agent_tasks WHERE id=?').run('task-video')
})

test('预约仅写 booked，不允许提前转已发布或覆盖已登记预约', async () => {
  const platform = 'wechat'
  const body = payload(await draft(platform,{scheduledAt:future}))
  const before = tasks()
  await request(endpoint,{...body,status:'published',submittedAt:past},400)
  await request(endpoint,{...body,submittedAt:past},400)
  await request(endpoint,{...body,scheduledAt:''},409)
  const saved = await request(endpoint,body)
  assert.equal(saved.status,'booked')
  assert.equal(plan(platform).scheduledAt,future)
  assert.equal(plan(platform).publishedAt,undefined)
  assert.equal(plan(platform).submittedAt,undefined)
  await request(endpoint,body,409)
  await request('/api/publish-receipt',{workId,platform,status:'published',submittedAt:past},409)
  assert.equal(plan(platform).status,'booked')
  assert.deepEqual(tasks(),before)
})

test('待审核记录保留人工来源和报告编号，不能作为已发布或平台验证证据',async()=>{
  const platform='wechat__image_set'
  const body={...payload(await draft(platform)),status:'queued',reportedWorkId:'wx_123'}
  for(const extra of [{platformWorkId:'forged'},{reportedWorkId:'bad/path'},{submittedAt:future},{submittedAt:''}]) await request(endpoint,{...body,...extra},400)
  const before=tasks()
  await request(endpoint,body)
  const entry=plan(platform)
  assert.equal(entry.status,'queued')
  assert.equal(entry.submittedAt,past.replace('T',' '))
  assert.equal(entry.verified,false)
  assert.equal(entry.source,'manual')
  assert.equal(entry.reportedWorkId,'wx_123')
  assert.equal(entry.platformWorkId,undefined)
  assert.equal(entry.publishedAt,undefined)
  assert.deepEqual(tasks(),before)
})

test('审核和上传观察与预约并存，不能伪造审核失败、提前公开或平台认证',async()=>{
  const platform='wechat',body=payload(await draft(platform,{scheduledAt:future}))
  for(const extra of [{reviewStatus:'failed'},{uploadStatus:'uploading'},{publicationStatus:'published'},{verified:true}]) await request(endpoint,{...body,...extra},400)
  await request(endpoint,{...body,reviewStatus:'reviewing',uploadStatus:'uploaded'})
  const saved=plan(platform)
  assert.equal(saved.verified,false);assert.equal(saved.status,'booked');assert.equal(saved.reviewStatus,'reviewing');assert.equal(saved.uploadStatus,'uploaded')
  const c=await (await fetch(origin+'/api/catalog')).json()
  const channel=c.works.find(w=>w.id===workId).channels[platform]
  assert.equal(channel.publicationStatus,'booked');assert.equal(channel.scheduledAt,future);assert.equal(channel.reviewStatus,'reviewing')
})

test('作品登记可独立保存上传和审核观察，拒绝矛盾的分项状态',async()=>{
  const platform='wechat',address='/api/plans',base={workId,platform,account,status:'booked',scheduledAt:future}
  await request(address,{...base,uploadStatus:'failed'},400,{origin})
  await request(address,{...base,reviewStatus:'failed'},400,{origin})
  const result=await request(address,{...base,uploadStatus:'uploaded',reviewStatus:'reviewing'},200,{origin})
  const c=result.works.find(w=>w.id===workId).channels[platform]
  assert.equal(c.uploadStatus,'uploaded');assert.equal(c.reviewStatus,'reviewing');assert.equal(c.publicationStatus,'booked');assert.equal(c.verified,false)
  await request(address,{...base,reviewStatus:'approved'},200,{origin})
  assert.equal(plan(platform).reviewStatus,'approved');assert.equal(plan(platform).uploadStatus,'uploaded')
})

test('抖音历史管理页回执按原时刻和原 ID 登记，不冒充已验证的原生回执', async () => {
  const platform='douyin', reportedWorkId='7123456789012345692'
  await request('/api/accounts',{action:'add',platform,account},200,{origin})
  const d=await request('/api/publish?'+new URLSearchParams({workId,platform}))
  const body={workId,platform,status:'published',account,submittedAt:past,reportedWorkId,url:'https://www.douyin.com/video/'+reportedWorkId,draftKey:d.materialKey}
  await request('/api/publish-receipt',{...body,draftKey:'stale'},409)
  await request('/api/publish-receipt',body)
  const saved=plan(platform)
  assert.equal(saved.publishedAt,past.replace('T',' '))
  assert.equal(saved.reportedWorkId,reportedWorkId)
  assert.notEqual(saved.verified,true)
  assert.equal(saved.platformWorkId,undefined)
})
