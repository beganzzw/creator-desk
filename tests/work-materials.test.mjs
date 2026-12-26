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
import { avMp4, silentMp4 } from './fixtures/media.mjs'

const temp = mkdtempSync(join(tmpdir(), 'desk-materials-'))
const workspace = join(temp, 'workspace')
const database = join(temp, 'desk.sqlite')
const paths = (prefix, copy = `${prefix}/发布.md`) => ({ video: `${prefix}/成片.mp4`, cover: `${prefix}/封面.png`, copy })
const xhs = paths('小红书素材')
const bilibili = paths('B站素材')
const channels = paths('视频号素材', bilibili.copy)
const youtube = paths('YouTube素材')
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
    env: { ...process.env, CREATOR_DESK_WORKSPACE: workspace, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0',
      LOCALAPPDATA: temp, XDG_STATE_HOME: temp, CREATOR_DESK_STARTUP_SYNC: '0', CREATOR_DESK_CLOSE_SPACE: '0', CREATOR_DESK_HANDOFF_SPACE: '0' },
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
async function request(path, body) {
  const response = await fetch(origin + path, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: response.status, result: await response.json() }
}
async function api(path, body, code = 200) {
  const { status, result } = await request(path, body)
  assert.equal(status, code, `${path} ${JSON.stringify(body)} ${result.error ?? ''}`)
  return result
}
const save = (workId, platform, paths, code) => api('/api/work-materials', { workId, platform, paths }, code)
const publish = (workId, platform) => api(`/api/publish?workId=${workId}&platform=${platform}`)
const createWork = async title => (await api('/api/works', { title, series: '手工' }, 201)).id
const getWork = async id => (await api('/api/catalog')).works.find(w => w.id === id)

function assertSameMaterials(actual, expected) {
  assert.equal(actual.materialKey, expected.materialKey)
  assert.deepEqual(actual.assets, expected.assets)
  assert.deepEqual(actual.draft, expected.draft)
  assert.deepEqual(actual.materials, expected.materials)
}

function putDelivery(episode, title, xhsBody) {
  const folder = `第${episode}期_${title}`
  const pack = `系列/交付/${folder}/发布包`
  put(`${pack}/发布.json`, JSON.stringify({ title, episode, video: '共享.mp4', xhsVideo: '小红书版/成片.mp4', xhsCover: '小红书版/封面.png', xhsBody }))
  put(`${pack}/共享.mp4`, mp4)
  put(`${pack}/cover_16x9.png`, png)
  put(`${pack}/小红书版/成片.mp4`, mp4)
  put(`${pack}/小红书版/封面.png`, png)
  put(`${pack}/发布.md`, '## 小红书\n标题：自动发现\n正文：共享稿\n\n## YouTube\n标题：共享长标题\n简介：YouTube 旧稿')
  return folder
}

before(async () => {
  const legacyFolders = [putDelivery(10, 'Token'), putDelivery(11, '逐项覆盖', '标题：清单短标题\n正文：清单专用稿')]
  put('自媒体工作台/data/catalog-legacy.json', JSON.stringify({ ai: { directory: '系列', series: '系列', legacyFolders } }))
  for (const files of [xhs, bilibili, channels, youtube]) { put(files.video, mp4); put(files.cover, png) }
  put(xhs.copy, '## 小红书\n标题：小红书短标题\n正文：小红书稿\n话题：#猫 #狗\n## B 站\n标题：不可串用的备用稿')
  // Two platforms explicitly select the same file with separate sections.
  put(bilibili.copy, '# 归档标题\n\n## B 站\n**标题**：B站长标题｜系列 第10期\n简介：B站稿\n标签：猫、狗\n## 微信视频号\n短标题：视频号短标题\n正文：视频号稿')
  put(youtube.copy, '\ufeff标题：海外长标题｜系列 第10期\n简介：海外简介\n话题：#English #Video')
  await start()
})
after(async () => { await stop(); rmSync(temp, { recursive: true, force: true }) })

test('each override takes precedence over channel assets, blocks on file loss and restores independently', async () => {
  const id = 'ai-11'
  const work = await getWork(id)
  assert.deepEqual(work.platformMaterials, {})
  const original = await publish(id, 'xhs')
  const other = await publish(id, 'bilibili')
  assert.equal(Object.hasOwn(original, 'edition'), false)
  assert.deepEqual(original.assets.map(a => a.href), [work.channels.xhs.video.href, work.channels.xhs.cover.href])
  assert.equal(original.draft.href, work.copy.href)
  assert.equal(original.materials.title, '清单短标题')
  assert.deepEqual(other.assets.map(a => a.href), [work.video.href, work.cover.href])

  async function checkSelection(selected) {
    const { works } = await save(id, 'xhs', selected)
    const materials = works.find(w => w.id === id).platformMaterials
    assert.deepEqual(Object.keys(materials), ['xhs'])
    const record = materials.xhs
    assert.deepEqual(record.paths, selected)
    for (const kind of ['video', 'cover', 'copy']) {
      if (selected[kind]) assert.match(record[kind].href, /^\/asset\//)
      else assert.equal(record[kind], null)
    }
    const draft = await publish(id, 'xhs')
    assert.equal(draft.blocked, '')
    assert.notEqual(draft.materialKey, original.materialKey)
    assert.deepEqual(draft.assets.map(a => a.href), [
      (record.video ?? work.channels.xhs.video).href, (record.cover ?? work.channels.xhs.cover).href,
    ])
    assert.equal(draft.draft.href, (record.copy ?? work.copy).href)
    assert.equal(draft.materials.title, selected.copy ? '小红书短标题' : '清单短标题')
    assertSameMaterials(await publish(id, 'bilibili'), other)
  }

  for (const [kind, problem] of [['video', /成片文件无效/], ['cover', /封面文件无效/], ['copy', /文案文件无效/]]) {
    await checkSelection({ ...blank, [kind]: xhs[kind] })
    await save(id, 'xhs', xhs)
    // Both the channel and the shared delivery are still available.
    const file = join(workspace, xhs[kind])
    renameSync(file, file + '.withdrawn')
    try {
      const invalid = (await getWork(id)).platformMaterials.xhs
      assert.deepEqual(invalid.paths, xhs)
      assert.equal(invalid[kind], null)
      const blocked = await publish(id, 'xhs')
      assert.match(blocked.materialError, problem)
      assert.match(blocked.blocked, problem)
      assert.deepEqual(blocked.assets, [])
      assert.equal(blocked.draft, null)
      assert.equal(blocked.materials.body, '')
      const refused = await api('/api/agent/tasks', { workId: id, platform: 'xhs' }, 409)
      assert.match(refused.error, problem)
      assertSameMaterials(await publish(id, 'bilibili'), other)
      await checkSelection({ ...xhs, [kind]: '' })
      await save(id, 'xhs', blank)
      assert.deepEqual((await getWork(id)).platformMaterials, {})
      assertSameMaterials(await publish(id, 'xhs'), original)
    } finally { renameSync(file + '.withdrawn', file) }
  }
})

test('omitting copy keeps the override and clearing it restores the channel file ahead of the shared file', async () => {
  const folder = '常规系列/交付/独立文案'
  put(`${folder}/成片.mp4`, mp4)
  put(`${folder}/发布.md`, '标题：通用标题\n正文：通用稿')
  put(`${folder}/小红书发布文案.md`, '标题：平台标题\n正文：平台专用稿')
  const work = (await api('/api/catalog')).works.find(w => w.title === '独立文案')
  const { id } = work
  const { video, cover, copy } = xhs
  await save(id, 'xhs', { video, cover })
  const first = (await getWork(id)).platformMaterials.xhs
  assert.deepEqual(first.paths, { video, cover, copy: '' })
  assert.equal(first.copy, null)
  const dedicated = await publish(id, 'xhs')
  assert.equal(dedicated.draft.href, work.channels.xhs.copyFile.href)
  assert.equal(dedicated.materials.body, '平台专用稿')

  await save(id, 'xhs', { ...blank, copy })
  const copyOnly = await publish(id, 'xhs')
  assert.equal(copyOnly.materials.body, '小红书稿')
  const shared = await publish(id, 'bilibili')
  assert.equal(shared.draft.href, work.copy.href)
  assert.equal(shared.materials.body, '通用稿')
  await save(id, 'xhs', { video, cover })
  assert.deepEqual((await getWork(id)).platformMaterials.xhs.paths, xhs)
  assert.equal((await publish(id, 'xhs')).draft.href, copyOnly.draft.href)
  await save(id, 'xhs', { video: '', cover: '' })
  assert.deepEqual((await getWork(id)).platformMaterials.xhs.paths, { ...blank, copy })
  assertSameMaterials(await publish(id, 'xhs'), copyOnly)
  await save(id, 'xhs', { video, cover, copy: '' })
  assertSameMaterials(await publish(id, 'xhs'), dedicated)
  await save(id, 'xhs', blank)
  assert.deepEqual((await getWork(id)).platformMaterials, {})
})

test('declared platform cut survives caption reuse, missing files and clearing only the video override', async () => {
  const dir = '常规系列/交付/画幅独立/发布包'
  put(`${dir}/成片.mp4`, mp4)
  put(`${dir}/小红书发布文案.md`, '标题：借用标题\n正文：共用说明')
  put(`${dir}/平台画幅.json`, JSON.stringify({ xhs: '16:9', douyin: '9:16' }))
  const work = (await api('/api/catalog')).works.find(w => w.title === '画幅独立')
  const { id } = work
  assert.equal(work.channels.douyin.status, 'pending')
  assert.equal(work.channels.youtube, undefined)
  const read = () => publish(id, 'douyin')
  assert.match((await read()).materialError, /成片_9x16/)
  await save(id, 'douyin', { ...blank, cover: xhs.cover })
  assert.match((await read()).materialError, /成片_9x16/)
  await save(id, 'douyin', { ...blank, cover: xhs.cover, video: xhs.video })
  const custom = await read()
  assert.equal(custom.materialError, '')
  assert.equal(custom.reusedFrom, 'xhs')
  assert.equal(custom.materials.body, '共用说明')
  assert.equal(custom.assets[0].path, resolve(workspace, xhs.video))
  put(`${dir}/成片_9x16.mp4`, mp4)
  await save(id, 'douyin', { ...blank, cover: xhs.cover })
  const restored = await read()
  assert.equal(restored.materialError, '')
  assert.equal(restored.assets[0].path, resolve(workspace, dir, '成片_9x16.mp4'))
  assert.equal(restored.assets[1].path, resolve(workspace, xhs.cover))
  assert.equal((await publish(id, 'youtube')).assets[0].path, resolve(workspace, dir, '成片.mp4'))
})

test('same work ID persists independent platform materials across restart, publish API, extension and CLI', async () => {
  const id = 'ai-10'
  const pack = '系列/交付/第10期_Token/发布包'
  const cases = [
    ['xhs', xhs, '小红书短标题', '小红书稿', '#猫 #狗'],
    ['bilibili', bilibili, 'B站长标题｜系列 第10期', 'B站稿', '猫、狗'],
    ['channels', channels, '视频号短标题', '视频号稿', ''],
    ['youtube', youtube, '海外长标题｜系列 第10期', '海外简介', '#English #Video'],
  ]
  const untouched = await publish(id, 'douyin')
  await Promise.all(cases.map(([platform, files]) => save(id, platform, files)))
  await stop(); await start()
  const { platformMaterials } = await getWork(id)
  assert.deepEqual(Object.keys(platformMaterials).sort(), cases.map(([platform]) => platform).sort())
  assertSameMaterials(await publish(id, 'douyin'), untouched)
  const drafts = {}
  for (const [platform, files, title, body, topics] of cases) {
    const draft = drafts[platform] = await fetchDraft(origin, id, platform)
    const record = platformMaterials[platform]
    assert.equal(Object.hasOwn(draft, 'edition'), false)
    assert.equal(draft.blocked, '')
    assert.deepEqual(record.paths, files)
    assert.equal(draft.draft.href, record.copy.href)
    assert.deepEqual(draft.assets.map(a => a.href), [record.video.href, record.cover.href])
    assert.equal(draft.assets.find(a => a.role === 'video').path, resolve(workspace, files.video))
    assert.equal(pickCoverAsset(draft.assets, adaptable[platform]).path, resolve(workspace, files.cover))
    assert.deepEqual(draft.assets.map(a => a.path), [files.video, files.cover].map(p => resolve(workspace, p)))
    assert.deepEqual([draft.materials.title, draft.materials.body, draft.materials.topics], [title, body, topics])
    for (const kind of ['video', 'cover', 'copy']) {
      const response = await fetch(origin + record[kind].href)
      assert.equal(response.status, 200)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(join(workspace, files[kind])))
    }
  }
  const { created, skipped } = await api('/api/agent/tasks', { workId: id, platforms: Object.keys(drafts) }, 201)
  assert.deepEqual(skipped, [])
  assert.equal(created.length, cases.length)
  for (const taskId of created) {
    const output = execFileSync(process.execPath, [join(import.meta.dirname, '../skills/creator-desk-agent/scripts/desk_queue.mjs'), 'show', taskId], { env: { ...process.env, CREATOR_DESK_URL: origin }, encoding: 'utf8' })
    const task = JSON.parse(output)
    const { watchEnabled, ...materials } = drafts[task.platform]
    assert.equal(watchEnabled, true)
    assert.deepEqual(task.details, materials)
  }
  await save(id, 'xhs', blank)
  const restored = await publish(id, 'xhs')
  assert.deepEqual(restored.assets.map(a => a.path), ['成片.mp4', '封面.png'].map(name => resolve(workspace, pack, '小红书版', name)))
  assert.equal(restored.materials.title, '自动发现')
  // An invalid manifest reference stops only the platform that needs its special cut.
  const cut = join(workspace, pack, '小红书版/成片.mp4')
  renameSync(cut, cut + '.withdrawn')
  try {
    assert.match((await publish(id, 'xhs')).materialError, /小红书专剪/)
    await save(id, 'xhs', { ...blank, cover: xhs.cover })
    assert.match((await publish(id, 'xhs')).materialError, /小红书专剪/)
    await save(id, 'xhs', { ...blank, video: xhs.video })
    const fixed = await publish(id, 'xhs')
    assert.equal(fixed.materialError, '')
    assert.equal(fixed.channel.video.href, fixed.assets.find(a => a.role === 'video').href)
    assert.equal(fixed.channel.cover.href, restored.channel.cover.href)
    assert.equal((await publish(id, 'channels')).blocked, '')
    await save(id, 'xhs', blank)
    assert.match((await publish(id, 'xhs')).materialError, /小红书专剪/)
  } finally { renameSync(cut + '.withdrawn', cut) }

  await save(id, 'douyin', { ...blank, copy: bilibili.copy })
  assert.match((await publish(id, 'douyin')).materialError, /抖音章节/)
  await api('/api/agent/tasks', { workId: id, platform: 'douyin' }, 409)
  await save(id, 'douyin', blank)
  assertSameMaterials(await publish(id, 'douyin'), untouched)
  await save(id, 'youtube', blank)
  const shared = await publish(id, 'youtube')
  assert.deepEqual(shared.assets.map(a => a.path), ['共享.mp4', 'cover_16x9.png'].map(name => resolve(workspace, pack, name)))
  assert.equal(shared.materials.title, '共享长标题')
  assertSameMaterials(await publish(id, 'channels'), drafts.channels)
  assert.deepEqual(Object.keys((await getWork(id)).platformMaterials).sort(), ['bilibili', 'channels'])
})

test('expectedPaths compares only the selected platform and rejects a stale concurrent update atomically', async () => {
  const workId = await createWork('同时编辑')
  const edit = async (platform, paths, expectedPaths) => (await request('/api/work-materials', { workId, platform, paths, expectedPaths })).status
  const outcomes = await Promise.all([edit('xhs', xhs, blank), edit('xhs', youtube, blank), edit('bilibili', bilibili, blank)])
  assert.deepEqual(outcomes.slice(0, 2).sort(), [200, 409])
  assert.equal(outcomes[2], 200)
  const winner = outcomes[0] === 200 ? xhs : youtube
  const current = async () => (await getWork(workId)).platformMaterials
  assert.deepEqual((await current()).xhs.paths, winner)
  assert.equal(await edit('xhs', { ...blank, video: '已经删除.mp4' }, blank), 409)
  assert.equal(await edit('xhs', blank, { ...winner, copy: '' }), 409)
  assert.equal(await edit('xhs', blank, { video: winner.video }), 400)
  assert.deepEqual((await current()).xhs.paths, winner)
  assert.equal(await edit('xhs', blank, winner), 200)
  const remaining = await current()
  assert.equal(Object.hasOwn(remaining, 'xhs'), false)
  assert.deepEqual(remaining.bilibili.paths, bilibili)

  const { video, cover, copy } = bilibili
  assert.equal(await edit('bilibili', { video: '', cover }, { video, cover }), 200)
  assert.deepEqual((await current()).bilibili.paths, { video: '', cover, copy })
})

test('the retired work-editions route cannot write materials', async () => {
  const workId = await createWork('旧接口')
  await api('/api/work-editions', { workId, edition: 'domestic', paths: xhs }, 404)
  assert.deepEqual((await getWork(workId)).platformMaterials, {})
})

test('only registered video platforms accept material overrides', async () => {
  const id = await createWork('平台约束')
  const { platforms } = await api('/api/catalog')
  const videoIds = platforms.map(p => p.id).filter(id => id !== 'stickers' && !id.includes('__'))
  for (const platform of videoIds) await save(id, platform, { ...blank, video: xhs.video })
  const saved = (await getWork(id)).platformMaterials
  assert.deepEqual(Object.keys(saved).sort(), videoIds.sort())
  for (const platform of ['stickers', 'unknown', 'domestic', '__proto__', 'constructor', '', undefined, null, ['xhs'],
    'wechat__image_set', 'xhs__image_set', 'wechat__article', 'zhihu__article']) {
    await save(id, platform, youtube, 400)
  }
  assert.deepEqual((await getWork(id)).platformMaterials, saved)
})

test('video and cover must be present strings and malformed paths never clear saved materials', async () => {
  const id = await createWork('路径表单')
  await save(id, 'xhs', xhs)
  for (const input of [undefined, null, [], { cover: '', copy: '' }, { video: '', copy: '' },
    { ...blank, video: null }, { ...blank, cover: null }, { ...blank, video: 0 }, { ...blank, cover: false },
    { ...blank, copy: null }, { ...blank, copy: [] }, { ...blank, extra: '' }]) {
    await save(id, 'xhs', input, 400)
  }
  assert.deepEqual((await getWork(id)).platformMaterials.xhs.paths, xhs)
})

test('invalid input is atomic, including private files, directories, false extensions and escaping junctions', async () => {
  const id = await createWork('路径约束')
  await save(id, 'xhs', xhs)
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
    ['copy', '../outside/文案.md'], ['copy', join(workspace, xhs.copy)], ['copy', '二进制.md'], ['video', '伪装.mp4'], ['video', xhs.cover], ['video', '目录.mp4'], ['cover', '不存在.png']]) {
    await save(id, 'xhs', { ...youtube, [key]: input }, 400)
  }
  await save('unknown', 'xhs', xhs, 404)
  const { platformMaterials } = await getWork(id)
  assert.deepEqual(Object.keys(platformMaterials), ['xhs'])
  assert.deepEqual(platformMaterials.xhs.paths, xhs)
})

test('a video without an audio track or with a truncated container is refused before it can be published', async () => {
  const id = await createWork('音轨校验')
  put('无声/成片.mp4', silentMp4)
  put('截断/成片.mp4', avMp4.subarray(0, Math.floor(avMp4.length * 0.6)))
  for (const video of ['无声/成片.mp4', '截断/成片.mp4']) {
    const saved = await save(id, 'xhs', { ...blank, video }, 400)
    assert.match(saved.error, /成片/)
  }
  assert.deepEqual((await getWork(id)).platformMaterials, {})
  // A real video with both tracks still passes and stays usable.
  await save(id, 'xhs', { ...blank, video: '正常/成片.mp4' }, 400)
  put('正常/成片.mp4', avMp4)
  await save(id, 'xhs', { ...blank, video: '正常/成片.mp4' })
  const draft = await publish(id, 'xhs')
  assert.equal(draft.blocked, '')
  assert.equal(draft.assets[0].path, resolve(workspace, '正常/成片.mp4'))
})

test('prepared material changes prevent stale handoff and retain the copy used for receipt verification', async () => {
  const id = await createWork('回执文案')
  const copy = '回执/备稿.md'
  put(copy, '短标题：首版\n正文：本次发布原文')
  await save(id, 'channels', { ...blank, copy })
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
  const wechatCopy = '回执/公众号.md'
  put(wechatCopy, '短标题：公众号\n正文：公众号原稿')
  await save(id, 'wechat', { ...blank, copy: wechatCopy })
  const { created: [wechatTask] } = await api('/api/agent/tasks', { workId: id, platform: 'wechat' }, 201)
  await api('/api/agent/tasks/update', { id: wechatTask, status: 'running' })
  await api('/api/agent/tasks/update', { id: wechatTask, status: 'awaiting_login', taskSpaceId: 5, pageLabel: 'p3', message: '需勾选协议' })
  put(copy, '短标题：第四版\n正文：视频号更新')
  assert.equal((await api(`/api/agent/tasks/${wechatTask}`)).task.materialChanged, false)
  put(wechatCopy, '短标题：公众号新版\n正文：暂停期间更新的文案')
  const staleView = (await api(`/api/agent/tasks/${wechatTask}`)).task
  assert.equal(staleView.materialChanged, true)
  await api('/api/agent/resume', { id: wechatTask }, 409)
  const resumed = await api('/api/agent/resume', { id: wechatTask, refreshMaterials: true }, 200)
  const refreshedTask = resumed.catalog.agentTasks.find(t => t.id === wechatTask)
  assert.equal(refreshedTask.materialChanged, false)
  assert.equal(refreshedTask.details.materials.body, '暂停期间更新的文案')
  assert.equal(refreshedTask.result.materialsRefreshed, true)
  assert.equal(refreshedTask.result.resumeAfterLogin, true)
  await api('/api/agent/tasks/update', { id: wechatTask, status: 'cancelled' })
  rmSync(join(workspace, 'launch.json'), { force: true })
})

test('invalidated links block enqueue, manual claim, automatic launch and download only for platforms using them', async () => {
  const id = await createWork('失效文件')
  put('撤回/成片.mp4', mp4)
  const selected = { ...blank, video: '撤回/成片.mp4' }
  for (const platform of ['xhs', 'channels', 'bilibili']) await save(id, platform, selected)
  await save(id, 'youtube', youtube)
  const href = (await getWork(id)).platformMaterials.xhs.video.href
  const { created: [manual, automatic] } = await api('/api/agent/tasks', { workId: id, platforms: ['xhs', 'channels'] }, 201)
  renameSync(join(workspace, '撤回'), join(workspace, '原目录'))
  const external = join(temp, 'withdrawn')
  mkdirSync(external)
  writeFileSync(join(external, '成片.mp4'), mp4)
  symlinkSync(external, join(workspace, '撤回'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await fetch(origin + href)).status, 404)
  const invalid = (await getWork(id)).platformMaterials.xhs
  assert.equal(invalid.video, null)
  assert.deepEqual(invalid.paths, selected)
  const draft = await publish(id, 'xhs')
  assert.match(draft.blocked, /小红书成片文件无效/)
  assert.deepEqual(draft.assets, [])
  assert.match((await api('/api/agent/start', { id: manual }, 409)).error, /成片文件无效/)
  assert.match((await api('/api/agent/tasks/update', { id: manual, status: 'running' }, 409)).error, /成片文件无效/)
  assert.match((await api('/api/agent/tasks', { workId: id, platform: 'bilibili' }, 409)).error, /成片文件无效/)
  const unaffected = await publish(id, 'youtube')
  assert.equal(unaffected.blocked, '')
  assert.equal(unaffected.assets[0].path, resolve(workspace, youtube.video))
  // Simulate a persisted automatic task waiting for a slot when the file disappears.
  await stop()
  const db = new DatabaseSync(database)
  db.prepare("UPDATE agent_tasks SET result_json = json_set(result_json, '$.autoStart', 1) WHERE id = ?").run(automatic)
  db.close()
  await start()
  const { task } = await api(`/api/agent/tasks/${automatic}`)
  assert.equal(task.status, 'failed')
  assert.match(task.result.message, /视频号成片文件无效/)
  assert.equal(existsSync(join(workspace, 'launch.json')), false)
  await save(id, 'xhs', blank)
  assert.equal((await publish(id, 'xhs')).blocked, '')
  assert.match((await publish(id, 'channels')).blocked, /成片文件无效/)
})

test('quality evidence uses scoped range previews and changed assets require a fresh report', async () => {
  const workId = await createWork('质检素材引用')
  put('质检/成片.mp4', mp4)
  await save(workId, 'youtube', { ...blank, video:'质检/成片.mp4' })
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
