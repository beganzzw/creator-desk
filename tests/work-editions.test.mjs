import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { fetchDraft } from '../chrome-extension/desk-api.js'
import { adaptable, pickCoverAsset } from '../chrome-extension/creator-page.js'
import { editionForPlatform, editionLabels } from '../work-editions.mjs'
import { avMp4, silentMp4 } from './fixtures/media.mjs'

const temp = mkdtempSync(join(tmpdir(), 'desk-editions-'))
const workspace = join(temp, 'workspace')
const database = join(temp, 'desk.sqlite')
const pack = '系列/交付/第10期_Token/发布包'
const paths = (prefix, copy = `${prefix}/发布.md`) => ({ video: `${prefix}/成片.mp4`, cover: `${prefix}/封面.png`, copy })
const domestic = paths('国内素材')
const overseas = paths('海外素材')
const blank = { video: '', cover: '', copy: '' }
const mp4 = avMp4
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1RkAAAAASUVORK5CYII=', 'base64')
let child, origin
function put(path, data) {
  const file = join(workspace, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}
async function start() {
  child = spawn(process.execPath, ['--experimental-test-module-mocks', join(import.meta.dirname, 'fixtures/publish-watch-server.mjs')], {
    env: { ...process.env, CREATOR_DESK_WORKSPACE: workspace, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0', LOCALAPPDATA: temp, XDG_STATE_HOME: temp, CREATOR_DESK_CLOSE_SPACE: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  for await (const line of createInterface({ input: child.stdout })) {
    const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; return }
  }
  throw Error('工作台未启动')
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  child.kill()
  await exit
}
async function api(path, body, code = 200) {
  const response = await fetch(origin + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json()
  assert.equal(response.status, code, JSON.stringify(result.error))
  return result
}
const save = (workId, edition, paths, code) => api('/api/work-editions', { workId, edition, paths }, code)
const publish = (workId, platform) => api(`/api/publish?workId=${workId}&platform=${platform}`)
const createWork = async title => (await api('/api/works', { title, series: '手工' }, 201)).id

before(async () => {
  put('自媒体工作台/data/catalog-legacy.json', JSON.stringify({ ai: { directory: '系列', series: '系列', legacyFolders: ['第10期_Token'] } }))
  put(`${pack}/发布.json`, JSON.stringify({ title: 'Token', episode: 10, video: '共享.mp4', xhsVideo: '小红书版/成片.mp4', xhsCover: '小红书版/封面.png' }))
  put(`${pack}/共享.mp4`, mp4)
  put(`${pack}/cover_16x9.png`, png)
  put(`${pack}/小红书版/成片.mp4`, mp4)
  put(`${pack}/小红书版/封面.png`, png)
  put(`${pack}/发布.md`, '## 小红书\n标题：自动发现\n正文：共享稿\n\n## YouTube\n标题：共享长标题\n简介：YouTube 旧稿')
  for (const edition of [domestic, overseas]) { put(edition.video, mp4); put(edition.cover, png) }
  put(domestic.copy, '# 归档标题\n\n## 小红书\n标题：国内短标题\n正文：小红书稿\n话题：#猫 #狗\n## B 站\n**标题**：国内长标题｜系列 第10期\n简介：B站稿\n标签：猫、狗\n## 微信视频号\n短标题：视频号短标题\n正文：视频号稿')
  put(overseas.copy, '\ufeff标题：海外长标题｜系列 第10期\n简介：海外简介\n话题：#English #Video')
  await start()
})
after(async () => { await stop(); rmSync(temp, { recursive: true, force: true }) })

test('same work ID persists both editions across restart and the publish API, extension and CLI receive platform-specific assets', async () => {
  const id = 'ai-10'
  assert.deepEqual(editionLabels, { domestic: '国内版', overseas: '海外版' })
  const catalog = await api('/api/catalog')
  for (const { id } of catalog.platforms) assert.equal(editionForPlatform(id), id === 'youtube' ? 'overseas' : 'domestic')
  const work = catalog.works.find(w => w.id === id)
  assert.deepEqual(work.editions.domestic, { video: null, cover: null, copy: null, paths: blank })
  const defaultDraft = await publish(id, 'xhs')
  assert.deepEqual(defaultDraft.assets.map(a => a.href), [work.channels.xhs.video.href, work.channels.xhs.cover.href])
  assert.equal(defaultDraft.materials.title, '自动发现')
  await Promise.all([save(id, 'domestic', domestic), save(id, 'overseas', overseas)])
  await stop(); await start()
  const editions = (await api('/api/catalog')).works.find(w => w.id === id).editions
  const drafts = {}
  for (const [platform, files, title, body, topics] of [
    ['xhs', paths(`${pack}/小红书版`), '国内短标题', '小红书稿', '#猫 #狗'],
    ['bilibili', domestic, '国内长标题｜系列 第10期', 'B站稿', '猫、狗'],
    ['channels', domestic, '视频号短标题', '视频号稿', ''],
    ['youtube', overseas, '海外长标题｜系列 第10期', '海外简介', '#English #Video'],
  ]) {
    const draft = drafts[platform] = await fetchDraft(origin, id, platform)
    assert.equal(draft.assets.find(a => a.role === 'video').path, resolve(workspace, files.video))
    assert.equal(pickCoverAsset(draft.assets, adaptable[platform]).path, resolve(workspace, files.cover))
    assert.equal(draft.blocked, '')
    const editionPaths = platform === 'youtube' ? overseas : domestic
    assert.deepEqual(editions[draft.edition].paths, editionPaths)
    assert.equal(draft.draft.href, editions[draft.edition].copy.href)
    assert.deepEqual(draft.assets.map(a => a.path), [files.video, files.cover].map(p => resolve(workspace, p)))
    assert.deepEqual([draft.materials.title, draft.materials.body, draft.materials.topics], [title, body, topics])
    for (const asset of draft.assets) assert.deepEqual(Buffer.from(await (await fetch(origin + asset.href)).arrayBuffer()), readFileSync(asset.path))
  }
  const { created } = await api('/api/agent/tasks', { workId: id, platforms: Object.keys(drafts) }, 201)
  for (const taskId of created) {
    const output = execFileSync(process.execPath, [join(import.meta.dirname, '../skills/creator-desk-agent/scripts/desk_queue.mjs'), 'show', taskId], { env: { ...process.env, CREATOR_DESK_URL: origin }, encoding: 'utf8' })
    const task = JSON.parse(output)
    const { watchEnabled, ...materials } = drafts[task.platform]
    assert.equal(watchEnabled, true)
    assert.deepEqual(task.details, materials)
  }
  // An invalid manifest reference stops only the platform that needs its special cut.
  const cut = join(workspace, pack, '小红书版/成片.mp4')
  renameSync(cut, cut + '.withdrawn')
  try {
    assert.match((await publish(id, 'xhs')).materialError, /小红书专剪/)
    assert.equal((await publish(id, 'channels')).blocked, '')
  } finally { renameSync(cut + '.withdrawn', cut) }
  assert.match((await publish(id, 'douyin')).materialError, /抖音章节/)
  await api('/api/agent/tasks', { workId: id, platform: 'douyin' }, 409)
  await save(id, 'overseas', blank)
  const shared = await publish(id, 'youtube')
  assert.equal(shared.assets[0].path, resolve(workspace, pack, '共享.mp4'))
  assert.equal(shared.materials.title, '共享长标题')
  assert.equal((await publish(id, 'channels')).materialKey, drafts.channels.materialKey)
})

test('expectedPaths compares only the selected edition and rejects a stale concurrent update atomically', async () => {
  const workId = await createWork('同时编辑')
  const edit = (edition, paths, expectedPaths) => fetch(origin + '/api/work-editions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workId, edition, paths, expectedPaths }),
  })
  const outcomes = await Promise.all([edit('domestic', domestic, blank), edit('domestic', overseas, blank), edit('overseas', overseas, blank)])
  assert.deepEqual(outcomes.slice(0, 2).map(r => r.status).sort(), [200, 409])
  assert.equal(outcomes[2].status, 200)
  const winner = outcomes[0].ok ? domestic : overseas
  const current = async () => (await api('/api/catalog')).works.find(w => w.id === workId).editions
  assert.deepEqual((await current()).domestic.paths, winner)
  assert.equal((await edit('domestic', { ...blank, video: '已经删除.mp4' }, blank)).status, 409)
  assert.equal((await edit('domestic', blank, { video: winner.video })).status, 400)
  assert.deepEqual((await current()).domestic.paths, winner)
  assert.equal((await edit('domestic', blank, winner)).status, 200)
  assert.deepEqual((await current()).overseas.paths, overseas)
})

test('invalid input is atomic, including private files, directories, false extensions and escaping junctions', async () => {
  const id = await createWork('路径约束')
  await save(id, 'domestic', domestic)
  put('.pi/笔记.md', '隐藏目录')
  put('自媒体工作台/data/私有.md', '私有状态')
  put('secret.txt', '私有')
  put('伪装.mp4', 'text')
  put('二进制.md', Buffer.from([0, 255]))
  mkdirSync(join(workspace, '目录.mp4'))
  const external = join(temp, 'outside')
  mkdirSync(external); writeFileSync(join(external, '文案.md'), '越界文件')
  symlinkSync(external, join(workspace, '链接'), process.platform === 'win32' ? 'junction' : 'dir')
  for (const [key, input] of [['copy', '.pi/笔记.md'], ['copy', '自媒体工作台/data/私有.md'], ['copy', 'secret.txt'], ['copy', '链接/文案.md'],
    ['copy', '../outside/文案.md'], ['copy', join(workspace, domestic.copy)], ['copy', '二进制.md'], ['video', '伪装.mp4'], ['video', domestic.cover], ['video', '目录.mp4'], ['cover', '不存在.png']]) {
    await save(id, 'domestic', { ...overseas, [key]: input }, 400)
  }
  await save(id, '__proto__', domestic, 400)
  await save(id, 'domestic', { video: null }, 400)
  await save('unknown', 'domestic', domestic, 404)
  const work = (await api('/api/catalog')).works.find(w => w.id === id)
  assert.deepEqual(work.editions.domestic.paths, domestic)
  assert.deepEqual(work.editions.overseas.paths, blank)
})

test('a video without an audio track or with a truncated container is refused before it can be published', async () => {
  const id = await createWork('音轨校验')
  put('无声/成片.mp4', silentMp4)
  put('截断/成片.mp4', avMp4.subarray(0, Math.floor(avMp4.length * 0.6)))
  for (const video of ['无声/成片.mp4', '截断/成片.mp4']) {
    const saved = await save(id, 'domestic', { ...blank, video }, 400)
    assert.match(saved.error, /成片/)
  }
  const work = (await api('/api/catalog')).works.find(w => w.id === id)
  assert.deepEqual(work.editions.domestic.paths, blank)
  // A real video with both tracks still passes and stays usable.
  await save(id, 'domestic', { ...blank, video: '正常/成片.mp4' }, 400)
  put('正常/成片.mp4', avMp4)
  await save(id, 'domestic', { ...blank, video: '正常/成片.mp4' })
  const draft = await publish(id, 'xhs')
  assert.equal(draft.blocked, '')
  assert.equal(draft.assets[0].path, resolve(workspace, '正常/成片.mp4'))
})

test('prepared material changes prevent stale handoff and retain the copy used for receipt verification', async () => {
  const id = await createWork('回执文案')
  const copy = '回执/备稿.md'
  put(copy, '短标题：首版\n正文：本次发布原文')
  await save(id, 'domestic', { ...blank, copy })
  const { created: [task] } = await api('/api/agent/tasks', { workId: id, platform: 'channels' }, 201)
  const update = (status, code) => api('/api/agent/tasks/update', { id: task, status }, code)
  await update('running')
  put(copy, '短标题：新版\n正文：更新后的正文')
  await update('awaiting_user', 409)
  await update('cancelled')
  const { taskId } = await api('/api/publish-watch', { workId: id, platform: 'channels' })
  put(copy, '短标题：第三版\n正文：稍后的草稿')
  assert.equal((await api(`/api/agent/tasks/${taskId}`)).task.details.materials.body, '更新后的正文')
  assert.equal((await publish(id, 'channels')).materials.body, '稍后的草稿')

  // Waiting-login task detects material change, blocks plain resume, and allows explicit refreshMaterials resume.
  const { created: [wechatTask] } = await api('/api/agent/tasks', { workId: id, platform: 'wechat' }, 201)
  await api('/api/agent/tasks/update', { id: wechatTask, status: 'running' })
  await api('/api/agent/tasks/update', { id: wechatTask, status: 'awaiting_login', taskSpaceId: 5, pageLabel: 'p3', message: '需勾选协议' })
  put(copy, '短标题：第四版\n正文：暂停期间更新的文案')
  const staleView = (await api(`/api/agent/tasks/${wechatTask}`)).task
  assert.equal(staleView.materialChanged, true)
  await api('/api/agent/resume', { id: wechatTask }, 409)
  const resumed = await api('/api/agent/resume', { id: wechatTask, refreshMaterials: true }, 200)
  const refreshedTask = resumed.catalog.agentTasks.find(t => t.id === wechatTask)
  assert.equal(refreshedTask.materialChanged, false)
  assert.equal(refreshedTask.result.materialsRefreshed, true)
  assert.equal(refreshedTask.result.resumeAfterLogin, true)
  await api('/api/agent/tasks/update', { id: wechatTask, status: 'cancelled' })
  rmSync(join(workspace, 'launch.json'), { force: true })
})

test('invalidated links block prepare at enqueue, manual claim, automatic launch and download; other editions stay usable', async () => {
  const id = await createWork('失效文件')
  put('撤回/成片.mp4', mp4)
  const paths = { ...blank, video: '撤回/成片.mp4' }
  const { works } = await save(id, 'domestic', paths)
  const href = works.find(w => w.id === id).editions.domestic.video.href
  const { created: [manual, automatic] } = await api('/api/agent/tasks', { workId: id, platforms: ['xhs', 'channels'] }, 201)
  renameSync(join(workspace, '撤回'), join(workspace, '原目录'))
  const external = join(temp, 'withdrawn')
  mkdirSync(external)
  writeFileSync(join(external, '成片.mp4'), mp4)
  symlinkSync(external, join(workspace, '撤回'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await fetch(origin + href)).status, 404)
  const invalid = (await api('/api/catalog')).works.find(w => w.id === id).editions.domestic
  assert.equal(invalid.video, null)
  assert.deepEqual(invalid.paths, paths)
  const draft = await publish(id, 'xhs')
  assert.match(draft.blocked, /国内版成片文件无效/)
  assert.deepEqual(draft.assets, [])
  await api('/api/agent/start', { id: manual }, 409)
  await api('/api/agent/tasks/update', { id: manual, status: 'running' }, 409)
  await api('/api/agent/tasks', { workId: id, platform: 'bilibili' }, 409)
  assert.equal((await publish(id, 'youtube')).blocked, '')
  // Simulate a persisted automatic task waiting for a slot when the file disappears.
  await stop()
  const db = new DatabaseSync(database)
  db.prepare("UPDATE agent_tasks SET result_json = json_set(result_json, '$.autoStart', 1) WHERE id = ?").run(automatic)
  db.close()
  await start()
  const { task } = await api(`/api/agent/tasks/${automatic}`)
  assert.equal(task.status, 'failed')
  assert.match(task.result.message, /国内版成片文件无效/)
  assert.equal(existsSync(join(workspace, 'launch.json')), false)
  await save(id, 'domestic', blank)
  assert.equal((await publish(id, 'xhs')).blocked, '')
})

test('quality evidence uses scoped range previews and changed assets require a fresh report', async () => {
  const workId = await createWork('质检素材引用')
  put('质检/成片.mp4', mp4)
  await save(workId, 'overseas', { ...blank, video:'质检/成片.mp4' })
  const registry = '/api/agent/handoff-bots'
  const jobs = '/api/agent/handoffs'
  const registered = await api(registry, {action:'register',name:'素材检查器'}, 201)
  const botId = registered.bot.id
  const all = await api(registry)
  const quality = all.bots.find(item => item.id === 'local-quality').profile
  await api(registry, {action:'configure',id:botId,expectedRevision:0,profile:quality})
  await api(registry, {action:'configure',id:botId,expectedRevision:0,profile:quality}, 409)
  const {handoff:job} = await api(jobs, {workId,botId,platform:'youtube',instructions:'核对成片'}, 201)
  assert.equal(job.packet.assets[0].fingerprint.size,mp4.length)
  const worker = async (action,body,code=200) => {
    const response = await fetch(origin+`/api/agent/handoff-worker/${action}`,{method:'POST',headers:{'Content-Type':'application/json',authorization:`Bearer ${registered.token}`},body:JSON.stringify(body)})
    const result = await response.json()
    assert.equal(response.status,code,JSON.stringify(result))
    return result
  }
  const lease = await worker('claim',{})
  const report = {type:'media-quality',version:1,summary:'音轨和素材可读，画面待核对。',checks:[
    {id:'audio',label:'音轨',status:'passed',detail:'AAC',assetIndex:0},
    {id:'visual',label:'画面',status:'unverified',detail:'人工核对'}],issues:[]}
  const finished = await worker('finish',{id:job.id,leaseToken:lease.leaseToken,status:'done',result:report.summary,report})
  assert.equal(finished.handoff.review,null)
  const url=origin+`/api/agent/handoffs/${job.id}/assets/0`
  const part=await fetch(url,{headers:{Range:'bytes=0-31'}})
  assert.equal(part.status,206)
  assert.deepEqual(Buffer.from(await part.arrayBuffer()),mp4.subarray(0,32))
  assert.equal((await fetch(url,{headers:{Range:'bytes=999999999-'}})).status,416)
  assert.equal((await fetch(origin+`/api/agent/handoffs/${job.id}/assets/8`)).status,404)
  await api(`${jobs}/update`,{id:job.id,action:'review',decision:'accepted'},400)
  put('质检/成片.mp4',Buffer.concat([mp4,Buffer.from('changed')]))
  assert.equal((await fetch(url)).status,409)
  await api(`${jobs}/update`,{id:job.id,action:'review',decision:'accepted',note:'人工已核对'},409)
  const {handoff:next}=await api(`${jobs}/recheck`,{id:job.id,requestId:'quality-new-version'},201)
  assert.notEqual(next.id,job.id)
  // The rejected changed media cannot be silently replaced in the original snapshot.
  assert.equal(next.packet.previousHandoffId,job.id)
  assert.equal((await api(`${jobs}?workId=${workId}`)).handoffs.find(item=>item.id===job.id).packet.assets[0].fingerprint.size,mp4.length)
})
