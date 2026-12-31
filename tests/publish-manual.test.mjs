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
const soloFolder = join(dir, '系列/交付/纯图文文章')
const image = join(folder, '图文/共享/原图/01.png')
const article = join(folder, '文章/文章.md')
const manifest = JSON.parse(readFileSync(new URL('../chrome-extension/manifest.json', import.meta.url)))
const extension = 'chrome-extension://' + createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
  .slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)))
const account = '测试账号'
const future = '2099-12-01T10:00', past = '2025-01-02T18:00'
const endpoint = '/api/publish-manual'
let db, child, origin, workId, soloWorkId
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
  for (const sub of ['图文/小红书/原图','文章/微信公众号']) mkdirSync(join(soloFolder, sub), { recursive:true })
  writeFileSync(join(soloFolder,'图文/小红书/原图/01.png'), await png('blue'))
  writeFileSync(join(soloFolder,'图文/小红书/发布.md'), '标题：小红书专属图\n正文：小红书图组原创正文')
  writeFileSync(join(soloFolder,'文章/微信公众号/文章.md'), '# 公众号专属长文\n\n公众号原创文章段落')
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
    const match = /^风筝\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; break }
  }
  assert.ok(origin)
  db = new DatabaseSync(database)
  db.exec('PRAGMA busy_timeout=5000')
  const catalog = await request('/api/catalog', undefined, 200, {origin})
  workId = catalog.works.find(w => w.title === '作品').id
  soloWorkId = catalog.works.find(w => w.title === '纯图文文章').id
  for (const name of [account,'另一个账号']) await request('/api/accounts',{action:'add',platform:'wechat',account:name},200,{origin})
})
beforeEach(() => {
  db.prepare('DELETE FROM plans').run()
  db.prepare('DELETE FROM publish_titles').run()
  db.prepare('DELETE FROM publish_copies').run()
})
after(async () => {
  if (child?.exitCode === null && !child.signalCode) { const exit = once(child,'exit'); child.kill(); await exit }
  db?.close()
  rmSync(dir,{recursive:true,force:true})
})

test('独立专辑可新建和撤销登记，两个流量接口分开读取且禁止表情自动策略', async () => {
  const local = (path, body, status) => request(path, body, status, { origin })
  const album = await local('/api/works', { title: '插画专辑', series: '表情', platform: 'stickers' }, 201)
  const find = catalog => catalog.works.find(w => w.id === album.id)
  assert.deepEqual(find(album.catalog).channels, { stickers: { status: 'pending' } })
  await local('/api/accounts', { action: 'add', platform: 'stickers', account })
  const record = { workId: album.id, platform: 'stickers', account, status: 'listed', publishedAt: past }
  const listed = find(await local('/api/plans', record))
  assert.equal(listed.channels.stickers.status, 'listed')
  const media = await local('/api/traffic-sync')
  const albums = await local('/api/sticker-traffic')
  assert.equal(media.eligible.some(e => e.platform === 'stickers'), false)
  assert.deepEqual(albums.eligible.map(e => e.workId), [album.id])
  assert.equal(albums.strategy, 'off')
  await local('/api/sticker-traffic', { action: 'settings', strategy: 'smart' }, 400)
  await local('/api/sticker-traffic', { action: 'start', mode: 'works', platform: 'xhs', workIds: [album.id] }, 400)
  assert.deepEqual(await local('/api/sticker-traffic'), albums)
  assert.deepEqual(await local('/api/traffic-sync'), media)
  const reset = find(await local('/api/plans', { ...record, remove: true }))
  assert.deepEqual(reset.channels, { stickers: { status: 'pending' } })
  assert.deepEqual(tasks(), [])
})

const titlePath = '/api/publish-title'
const ordinary = platform => request('/api/publish?' + new URLSearchParams({workId,platform}))

test('各类型标题独立覆盖，原稿不变，预约重新绑定新指纹，清空还原', async () => {
  const platforms = ['wechat','wechat__image_set','wechat__article','xhs__image_set','zhihu__article']
  const originals = new Map()
  for (const platform of platforms) originals.set(platform,await ordinary(platform))
  for (const [platform, original] of originals) {
    const old = await draft(platform,{scheduledAt:future})
    assert.equal(old.sourceMaterialKey,original.materialKey)
    const title = `短题${platforms.indexOf(platform)}`
    const change = {workId,platform,materialKey:old.sourceMaterialKey,title}
    assert.deepEqual(await request(titlePath,change),{ok:true})
    await request(titlePath,change,409)
    const fresh = await ordinary(platform)
    assert.equal(fresh.materials.title,title)
    assert.equal(fresh.originalTitle,original.materials.title)
    assert.equal(fresh.materials.originalTitle,original.materials.title)
    assert.equal(fresh.materials.body,original.materials.body)
    assert.equal(fresh.materials.sourceText,original.materials.sourceText)
    assert.notEqual(fresh.materialKey,original.materialKey)
    const next = await draft(platform,{scheduledAt:future,materialKey:fresh.materialKey})
    assert.equal(next.sourceMaterialKey,fresh.materialKey)
    assert.notEqual(next.materialKey,old.materialKey)
    await draft(platform,{scheduledAt:future,materialKey:old.materialKey},409)
    assert.equal(plan(platform),null)
  }
  const catalog = await request('/api/catalog',undefined,200,{origin})
  for (const [platform,original] of originals) {
    const current = await ordinary(platform)
    assert.equal(current.materials.title,`短题${platforms.indexOf(platform)}`)
    if (platform.includes('__')) assert.equal(catalog.works.find(w=>w.id===workId).channels[platform].materialKey,current.materialKey)
    await request(titlePath,{workId,platform,sourceMaterialKey:current.materialKey,title:''})
    const reset = await ordinary(platform)
    assert.equal(reset.materialKey,original.materialKey)
    assert.deepEqual(reset.materials,original.materials)
  }
  assert.equal(readFileSync(article,'utf8'),'# 文章标题\n\n第一段')
})

test('改题遵守助手来源、任务凭据、单行与逻辑渠道字数限制', async () => {
  const platform = 'xhs__image_set'
  const body = {workId,platform,materialKey:(await ordinary(platform)).materialKey,title:'🍜'.repeat(20)}
  const preflight = await fetch(origin+titlePath,{method:'OPTIONS',headers:{origin:extension}})
  assert.equal(preflight.status,204)
  assert.equal(preflight.headers.get('access-control-allow-origin'),extension)
  await request(titlePath,body,403,{origin:'https://example.invalid'})
  await request(titlePath,body,409,{'x-desk-run':'token'})
  await request(titlePath,body,415,{'content-type':'text/plain'})
  for (const title of [null,123,'换\n行',body.title+'字']) await request(titlePath,{...body,title},400)
  await request(titlePath,body)
  const unlimited = 'zhihu__article'
  const articleChange = {workId,platform:unlimited,materialKey:(await ordinary(unlimited)).materialKey}
  await request(titlePath,{...articleChange,title:'文'.repeat(257)},400)
  await request(titlePath,{...articleChange,title:'文'.repeat(256)})
})

test('手动预约保存平台实际标题，拒绝旧指纹及提交后改题', async () => {
  const platform = 'wechat__article'
  const old = await draft(platform,{scheduledAt:future})
  await request(titlePath,{workId,platform,materialKey:old.sourceMaterialKey,title:'覆盖标题'})
  await request(endpoint,payload(old),409)
  const current = await draft(platform,{scheduledAt:future})
  await request(endpoint,{...payload(current),platformTitle:42},400)
  await request(endpoint,{...payload(current),platformTitle:'文'.repeat(257)},400)
  await request(endpoint,{...payload(current),platformTitle:'平台实际标题'})
  assert.equal(plan(platform).platformTitle,'平台实际标题')
  assert.equal(plan(platform).materialKey,current.sourceMaterialKey)
  await request(titlePath,{workId,platform,materialKey:current.sourceMaterialKey,title:''},409)
  assert.equal((await ordinary(platform)).materials.title,'覆盖标题')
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

test('商店和本地发布助手分别校验来源，商店版可保存回执，其他扩展和越界路由仍拒绝', async () => {
  const store = 'chrome-extension://ligjncfjhmioogipfleepicecbipbcjh'
  assert.notEqual(store, extension)
  for (const allowed of [store, extension]) {
    for (const [method, path] of [['GET','/api/accounts'],['GET','/api/publish-works'],['OPTIONS',endpoint]]) {
      const res = await fetch(origin + path, {method, headers:{origin:allowed}})
      assert.equal(res.status, method === 'OPTIONS' ? 204 : 200)
      assert.equal(res.headers.get('access-control-allow-origin'), allowed)
      await res.arrayBuffer()
    }
    await request('/api/catalog', undefined, 403, {origin:allowed})
  }
  const platform = 'wechat__image_set'
  const query = new URLSearchParams({workId,platform,method:'manual'})
  const body = payload(await request('/api/publish?' + query, undefined, 200, {origin:store}))
  for (const foreign of [store.slice(0,-1)+'a', store + '.example.com', store + '/', 'null']) {
    await request(endpoint, body, 403, {origin:foreign})
  }
  assert.equal(plan(platform), null)
  assert.equal((await request(endpoint, body, 200, {origin:store})).status, 'published')
  assert.equal(plan(platform).publishedAt, past.replace('T',' '))
  assert.deepEqual(tasks(), [])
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

test('同一作品的小红书视频已预约时，图文回读可独立绑定时间及笔记 ID', async () => {
  await request('/api/accounts',{action:'add',platform:'xhs',account},200,{origin})
  const before = tasks()
  const video = await draft('xhs',{scheduledAt:future})
  await request(endpoint,{...payload(video),reportedWorkId:'0123456789abcdef01234567'})
  const savedVideo = plan('xhs')
  const platform = 'xhs__image_set', scheduledAt = '2099-12-01T10:20'
  const original = await draft(platform)
  const booking = await draft(platform,{scheduledAt,materialKey:original.sourceMaterialKey})
  assert.equal(booking.sourceMaterialKey,original.sourceMaterialKey)
  assert.notEqual(booking.materialKey,original.materialKey)
  assert.equal(plan(platform),null)
  const body = {...payload(booking),reportedWorkId:'123456789abcdef012345678',reviewStatus:'reviewing'}
  await request(endpoint,{...body,materialKey:original.materialKey},409)
  await request(endpoint,body)
  const saved = plan(platform)
  assert.equal(saved.status,'booked')
  assert.equal(saved.reviewStatus,'reviewing')
  assert.equal(saved.scheduledAt,scheduledAt)
  assert.equal(saved.reportedWorkId,body.reportedWorkId)
  assert.equal(saved.contentType,'image_set')
  assert.equal(saved.verified,false)
  assert.equal(saved.publishedAt,undefined)
  assert.deepEqual(plan('xhs'),savedVideo)
  assert.deepEqual(tasks(),before)
})

test('重复登记不能给已验证记录补写标题或覆盖原证据', async () => {
  const platform = 'wechat'
  const receipt = {workId,platform,status:'published',submittedAt:past}
  const saved = {...receipt,verified:true,source:'platform',receiptEvidence:'平台核对'}
  db.prepare('INSERT INTO plans VALUES (?,?,?)').run(workId,platform,JSON.stringify(saved))
  await request('/api/publish-receipt',receipt)
  await request('/api/publish-receipt',{...receipt,platformTitle:'文'.repeat(257)},400)
  await request('/api/publish-receipt',{...receipt,platformTitle:'新标题'},409)
  await request('/api/publish-receipt',{...receipt,account},409)
  assert.deepEqual(plan(platform),saved)
})

test('普通立即视频保留旧 watch 和回执，打开 watch 后仍可读取草稿', async () => {
  const platform = 'channels'
  const d = await draft(platform)
  const watch = await request('/api/publish-watch',{workId,platform})
  assert.equal(watch.watching,true)
  await draft(platform,{materialKey:d.materialKey})
  await request(endpoint,payload(d),409)
  await request(titlePath,{workId,platform,materialKey:d.sourceMaterialKey,title:'活动中'},409)
  const receipt = {workId,platform,status:'published',submittedAt:past,platformTitle:'视频实际标题'}
  await request('/api/publish-receipt',{...receipt,platformTitle:['无效']},400)
  await request('/api/publish-receipt',receipt)
  assert.equal(plan(platform).platformTitle,receipt.platformTitle)
  await request('/api/publish-receipt',{...receipt,platformTitle:'不同标题'},409)
  await request('/api/publish-receipt',{workId,platform,status:'published',submittedAt:past})
  assert.equal(plan(platform).platformTitle,receipt.platformTitle)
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

test('无专属视频文案时自动复用他平台文案，支持切换来源、微调正文话题与恢复原稿', async () => {
  const copyPath = '/api/publish-copy'
  const dy = await ordinary('douyin')
  assert.equal(dy.copySource.mode, 'reused')
  assert.equal(dy.copySource.platform, 'wechat')
  assert.equal(dy.reusedFrom, 'wechat')
  assert.equal(dy.materials.title, '视频标题')
  assert.equal(dy.materials.body, '视频正文')
  assert.equal(dy.adapted, false)
  // 拒绝第三方来源、任务凭据、旧指纹和超限标题
  await request(copyPath, { workId, platform: 'douyin', materialKey: dy.materialKey, body: '黑客' }, 403, { origin: 'https://evil.example' })
  await request(copyPath, { workId, platform: 'douyin', materialKey: dy.materialKey, body: '任务' }, 409, { 'x-desk-run': 'tok' })
  await request(copyPath, { workId, platform: 'douyin', materialKey: 'stale', body: '旧指纹' }, 409)
  await request(copyPath, { workId, platform: 'douyin', materialKey: dy.materialKey, title: '超长'.repeat(40) }, 400)
  // 切换为仅作品标题
  const noneRes = await request(copyPath, { workId, platform: 'douyin', materialKey: dy.materialKey, sourcePlatform: '__none__' })
  assert.equal(noneRes.draft.copySource.mode, 'fallback')
  assert.equal(noneRes.draft.materials.title, '作品')
  assert.equal(noneRes.draft.materials.body, '')
  assert.notEqual(noneRes.draft.materialKey, dy.materialKey)
  // 切回微信公众号文案并微调标题/正文/话题，不污染微信原稿
  const backRes = await request(copyPath, {
    workId, platform: 'douyin', materialKey: noneRes.draft.materialKey,
    sourcePlatform: 'wechat', title: '抖音改题', body: '抖音改后正文', topics: '#抖音测试 #跨平台',
  })
  assert.equal(backRes.draft.copySource.mode, 'reused')
  assert.equal(backRes.draft.materials.title, '抖音改题')
  assert.equal(backRes.draft.materials.body, '抖音改后正文')
  assert.equal(backRes.draft.materials.topics, '#抖音测试 #跨平台')
  assert.equal(backRes.draft.adapted, true)
  const wx = await ordinary('wechat')
  assert.equal(wx.materials.title, '视频标题')
  assert.equal(wx.materials.body, '视频正文')
  assert.equal(wx.adapted, false)
  // 恢复原稿回到自动复用状态
  const resetRes = await request(copyPath, { workId, platform: 'douyin', materialKey: backRes.draft.materialKey, reset: true })
  assert.equal(resetRes.draft.materialKey, dy.materialKey)
  assert.equal(resetRes.draft.adapted, false)
  assert.equal(resetRes.draft.materials.body, '视频正文')
})

test('同平台的视频素材只改变视频指纹，保留微调和图文、文章原稿，不给纯文字作品增加视频渠道', async () => {
  const platform = 'wechat'
  const read = key => request('/api/publish?' + new URLSearchParams({ workId, platform:key }))
  const set = (id, paths, status=200) => request('/api/work-materials', { workId:id, platform, paths }, status, {origin})
  const paths = { video:'备用.mp4', cover:'备用.png' }
  writeFileSync(join(dir,paths.video),avMp4)
  writeFileSync(join(dir,paths.cover),await png('purple'))
  assert.match((await set(soloWorkId,paths,400)).error,/没有视频渠道/)
  const before = await read(platform)
  const {draft:edited} = await request('/api/publish-copy', { workId, platform, materialKey:before.materialKey,
    title:'视频微调', body:'新正文', topics:'#新话题' })
  const article = await read('wechat__article')
  const images = await read('wechat__image_set')
  await set(workId, paths)
  const updated = await read(platform)
  assert.notEqual(updated.materialKey, edited.materialKey)
  assert.deepEqual(updated.materials, edited.materials)
  assert.deepEqual(await read('wechat__article'), article)
  assert.deepEqual(await read('wechat__image_set'), images)
  await request('/api/publish-copy', {workId,platform,materialKey:edited.materialKey,title:'过期更改'},409)
  await set(workId, {video:'',cover:''})
  assert.equal((await read(platform)).materialKey, edited.materialKey)
  assert.equal(db.prepare('SELECT count(*) n FROM work_platform_materials').get().n,0)
  assert.equal(plan(platform),null)
})

test('文章与图文跨平台自动复用同类型素材与文案，登记回执不报缺目录且隔离视频类型', async () => {
  await request('/api/accounts', { action: 'add', platform: 'zhihu', account }, 200, { origin })
  // 纯图文/文章作品不能复用成视频
  const soloVideo = await request('/api/publish?' + new URLSearchParams({ workId: soloWorkId, platform: 'douyin' }))
  assert.match(soloVideo.materialError, /缺少视频/)
  // 知乎文章自动复用公众号文章
  const zh = await request('/api/publish?' + new URLSearchParams({ workId: soloWorkId, platform: 'zhihu__article' }))
  assert.equal(zh.copySource.mode, 'reused')
  assert.equal(zh.reusedFrom, 'wechat__article')
  assert.equal(zh.materials.title, '公众号专属长文')
  assert.match(zh.materials.body, /公众号原创文章段落/)
  // 公众号图文自动复用小红书图文（含原图与指纹）
  const wxImg = await request('/api/publish?' + new URLSearchParams({ workId: soloWorkId, platform: 'wechat__image_set' }))
  assert.equal(wxImg.copySource.mode, 'reused')
  assert.equal(wxImg.reusedFrom, 'xhs__image_set')
  assert.equal(wxImg.images.length, 1)
  assert.equal(wxImg.materials.title, '小红书专属图')
  // 图文/文章不允许空正文，允许微调正文且原渠道不变
  await request('/api/publish-copy', { workId: soloWorkId, platform: 'zhihu__article', materialKey: zh.materialKey, body: '   ' }, 400)
  const edited = await request('/api/publish-copy', {
    workId: soloWorkId, platform: 'zhihu__article', materialKey: zh.materialKey,
    title: '知乎专栏适配题', body: '知乎专栏适配正文',
  })
  assert.equal(edited.draft.materials.title, '知乎专栏适配题')
  assert.equal(edited.draft.materials.body, '知乎专栏适配正文')
  assert.equal(edited.draft.adapted, true)
  const srcWx = await request('/api/publish?' + new URLSearchParams({ workId: soloWorkId, platform: 'wechat__article' }))
  assert.equal(srcWx.materials.title, '公众号专属长文')
  assert.match(srcWx.materials.body, /公众号原创文章段落/)
  // 手动登记知乎复用文章的已发布回执，刷新 catalog 后无缺目录错误
  const manualZh = await request('/api/publish?' + new URLSearchParams({ workId: soloWorkId, platform: 'zhihu__article', method: 'manual' }))
  assert.equal(manualZh.sourceMaterialKey, edited.draft.materialKey)
  await request(endpoint, {
    workId: soloWorkId, platform: 'zhihu__article', contentType: 'article',
    materialKey: manualZh.materialKey, scheduledAt: '', status: 'published', submittedAt: past, account,
  })
  const savedPlan = JSON.parse(db.prepare('SELECT payload FROM plans WHERE work_id=? AND platform=?').get(soloWorkId, 'zhihu__article').payload)
  assert.equal(savedPlan.reusedFrom, 'wechat__article')
  const cat = await request('/api/catalog', undefined, 200, { origin })
  const zhChannel = cat.works.find(w => w.id === soloWorkId).channels.zhihu__article
  assert.equal(zhChannel.status, 'published')
  assert.deepEqual(zhChannel.assetErrors ?? [], [])
})

test('扩展选作品接口 /api/publish-works 仅返回轻量自媒体作品，排除微信表情且不泄露路径或分析数据', async () => {
  const local = (path, body, status = 200) => request(path, body, status, { origin })
  const album = await local('/api/works', { title: '纯表情测试专辑', series: '表情', platform: 'stickers' }, 201)

  const extRes = await fetch(origin + '/api/publish-works', { headers: { origin: extension } })
  assert.equal(extRes.status, 200)
  assert.equal(extRes.headers.get('access-control-allow-origin'), extension)
  const data = await extRes.json()

  // 拒绝外来 Origin，且不允许扩展向该只读接口发 POST
  const foreign = await fetch(origin + '/api/publish-works', { headers: { origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } })
  assert.equal(foreign.status, 403)
  const extPost = await fetch(origin + '/api/publish-works', { method: 'POST', headers: { origin: extension, 'content-type': 'application/json' }, body: '{}' })
  assert.equal(extPost.status, 403)

  // 严格排除微信表情平台和纯表情作品
  assert.equal(data.platforms.some(p => p.id === 'stickers' || p.basePlatform === 'stickers'), false)
  assert.equal(data.works.some(w => w.id === album.id), false)
  assert.equal(data.works.some(w => w.channels.some(ch => ch.id === 'stickers' || ch.basePlatform === 'stickers')), false)

  // 校验字段结构与零泄露
  const raw = JSON.stringify(data)
  assert.equal(raw.includes(dir), false)
  assert.equal(raw.includes(folder), false)
  for (const forbidden of ['snapshots', 'followerSnapshots', 'followerChanges', 'agentTasks', 'creativeDrafts', 'copyFile']) {
    assert.equal(raw.includes(`"${forbidden}"`), false, `should not leak ${forbidden}`)
  }

  const mainWork = data.works.find(w => w.id === workId)
  const soloWork = data.works.find(w => w.id === soloWorkId)
  assert.ok(mainWork && soloWork)
  assert.ok(Number.isFinite(mainWork.materialUpdatedAt) && mainWork.materialUpdatedAt > 0)
  assert.equal(mainWork.activityAt, mainWork.materialUpdatedAt)
  assert.equal(soloWork.videoUpdatedAt, 0)
  assert.ok(Number.isFinite(soloWork.materialUpdatedAt) && soloWork.materialUpdatedAt > 0, '纯图文和文章也有制作时间')
  assert.equal(soloWork.activityAt, soloWork.materialUpdatedAt)
  assert.equal(typeof mainWork.episodeNumber, 'number')
  assert.ok(!mainWork.coverHref || mainWork.coverHref.startsWith('/asset/'))
  const mainWx = mainWork.channels.find(c => c.id === 'wechat')
  assert.equal(mainWx.ready, true)
  assert.equal(mainWx.hasOwnCopy, true)
  assert.equal(mainWx.configured, true)
  const mainImg = mainWork.channels.find(c => c.id === 'xhs__image_set')
  assert.equal(mainImg.contentType, 'image_set')
  assert.equal(mainImg.ready, true)
  // 纯图文/文章作品不应列出视频渠道
  assert.equal(soloWork.channels.some(c => c.contentType === 'video'), false)
  assert.equal(soloWork.channels.find(c => c.id === 'xhs__image_set')?.ready, true)
  assert.equal(soloWork.channels.find(c => c.id === 'zhihu__article')?.ready, true)

  // 未来预约改变渠道状态，不能推进这件作品的制作时间或打乱其他平台的选稿顺序。
  const bookedDraft = await draft('wechat', { scheduledAt: future })
  await request(endpoint, payload(bookedDraft))
  const afterBook = await request('/api/publish-works')
  const ranks = index => index.works.map(w => [w.id, w.materialUpdatedAt, w.activityAt])
  assert.deepEqual(ranks(afterBook), ranks(data))
  const bookedWork = afterBook.works.find(w => w.id === workId)
  assert.ok(bookedWork.materialUpdatedAt < Date.parse(`${future}+08:00`))
  const bookedWx = bookedWork.channels.find(c => c.id === 'wechat')
  assert.equal(bookedWx.status, 'booked')
  assert.equal(bookedWx.blocked, true)
  assert.equal(bookedWx.ready, false)
  assert.equal(bookedWx.scheduledAt, future)
  const receipt = plan('wechat')
  for (const [field, status] of [['publishedAt','published'], ['submittedAt','queued']]) {
    const updated = { ...receipt, status, scheduledAt:'', [field]:future }
    db.prepare('UPDATE plans SET payload=? WHERE work_id=? AND platform=?').run(JSON.stringify(updated), workId, 'wechat')
    assert.deepEqual(ranks(await request('/api/publish-works')), ranks(data), field)
  }
})
