import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { after, test } from 'node:test'
import { avMp4 } from './fixtures/media.mjs'
import { promisify } from 'node:util'
import { contentRoutes } from '../agent/content-proof.mjs'
import { preflight } from '../skills/creator-desk-agent/scripts/preflight.mjs'
import { accountBindingPlatforms, validAccountBinding } from '../account-bindings.mjs'

const app = resolve(import.meta.dirname, '..')
const skill = join(app, 'skills/creator-desk-agent')
const mirror = resolve(app, '../.pi/skills/creator-desk-agent')
const installations = existsSync(mirror) ? [skill, mirror] : [skill]
const tmp = mkdtempSync(join(tmpdir(), 'desk-queue-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const path = join(tmp, '素材 1.mp4'), empty = join(tmp, '空文件')
writeFileSync(path, 'fixture')
writeFileSync(empty, '')
const id = 'task-abc'
const at = '2031-02-03T08:00', target = Date.parse(at + '+08:00')
const codes = report => report.errors.map(issue => issue.code)
const native = { douyin: 'uid', bilibili: 'mid', wechat: 'original', channels: 'finder', youtube: 'channel' }
const nativeIds = { xhs: 'a'.repeat(24), wechat: 'gh_abc', youtube: 'UC' + 'x'.repeat(22) }
const binding = platform => ({ version: 1, id: 'b', revision: 1, platform, account: '甲', profileId: 'p',
  profileName: '环境', displayName: '甲', verifiedAt: '2025-05-01', nativeType: `${platform}.${native[platform] ?? 'user'}`, nativeId: nativeIds[platform] ?? '123' })
function video(platform = 'channels') {
  return { id, platform, status: 'running', mode: 'prepare', result: {}, details: { blocked: '', platform: { id: platform },
    materialKey: 'k', assets: [{ role: 'video', path }], materials: { title: '一条测试短标题', body: '测试内容', topics: '' } } }
}
function written(key) {
  const [platform, contentType = 'image_set'] = key.split('__')
  const task = video(platform)
  task.platform = key
  const image = { order: 1, name: '1.png', href: '/asset/1', width: 30, height: 50,
    sha256: createHash('sha256').update('fixture').digest('hex') }
  const images = contentType === 'article' ? [] : [image]
  const files = images.map(img => ({ ...img, path, role: 'image' }))
  Object.assign(task.details, { contentType, images: files, assets: files })
  Object.assign(task.result, { contentType, accountBinding: binding(platform), imageSet: { images, materialKey: 'k', ...task.details.materials } })
  return task
}

test('all native content routes, historical WeChat images, ordinary videos and text-only articles stay distinct', () => {
  for (const key of [...Object.keys(contentRoutes), 'wechat__image_set', 'wechat']) {
    const task = written(key), report = preflight(task)
    assert.deepEqual(report.errors, [], key)
    assert.equal(report.route, ['wechat__image_set', 'wechat'].includes(key) ? 'wechat_image_set' : 'non_video')
    delete task.result.accountBinding
    assert.ok(codes(preflight(task)).includes('invalid_binding'))
  }
  assert.equal(preflight(video('wechat')).route, 'video')
  assert.equal(preflight(video('stickers')).route, 'stickers')
  const task = written('wechat__image_set')
  task.details.images[0].order = 2
  assert.ok(codes(preflight(task)).includes('snapshot_changed'))
  task.result.contentType = 'video'
  assert.ok(codes(preflight(task)).includes('content_conflict'))
  assert.equal(preflight(written('douyin__article')).next, 'stop')
  assert.equal(preflight({ ...video(), result: { imageSet: {} } }).next, 'stop')
})

test('recovery takes priority over scheduling while retaining every applicable guide', () => {
  const task = written('xhs__article')
  const check = (now = target - 1) => preflight(task, { now })
  task.result.scheduledAt = at
  assert.equal(check().scheduled, false)
  task.result.schedule = { state: 'requested', at }
  assert.equal(check().route, 'scheduled')
  task.result.pageCheckpoint = { taskSpaceId: 1, pageLabel: 'p1' }
  assert.equal(check().route, 'resume_from_page')
  task.result.resumeAfterLogin = true
  assert.equal(check().route, 'resume_after_login')
  task.result.recoveryDraftOnly = true
  assert.equal(check().next, 'recovery_draft')
  assert.deepEqual(check().references, ['references/non-video.md', 'references/schedule.md', 'references/recovery.md'])
  assert.deepEqual(codes(check(target)), ['schedule_expired'])
  task.result.schedule.at = '2031-02-30T12:00'
  assert.deepEqual(codes(check()), ['invalid_schedule'])
})

test('receipt ignores subsequent file loss and draft changes but never unlocks preparation', () => {
  const task = written('wechat__image_set')
  task.status = 'awaiting_user'
  task.details = { blocked: '已上传', materialError: '已移走', assets: [{ path: empty }] }
  task.result.preparationKey = 'k'
  task.result.schedule = { state: 'filled', at, readback: at }
  const report = preflight(task, { now: target - 1 })
  assert.equal(report.next, 'confirm_schedule')
  assert.deepEqual(report.warnings.map(w => w.code), ['blocked', 'material_changed'])
  assert.equal(preflight(task, { phase: 'preparation', now: target - 1 }).next, 'stop')
  task.result.schedule.state = 'confirmed'
  assert.equal(preflight(task, { now: target - 1 }).next, 'wait_schedule')
  assert.equal(preflight(task, { now: target }).next, 'receipt')
  assert.equal(preflight(video(), { phase: 'receipt' }).next, 'stop')
})

test('copy limits agree with the editor, count code points and keep advice separate from hard limits', async () => {
  // A standalone desk checkout can predate the extension's shared limit table.
  const editor = new URL('../chrome-extension/title-limits.js', import.meta.url)
  const limits = { channels: 16, wechat: 64, youtube: 100, douyin: 30, xhs: 20, bilibili: 80 }
  const titleLimit = existsSync(editor) ? (await import(editor.href)).titleLimit : undefined
  for (const [key, limit] of Object.entries(limits)) {
    if (titleLimit) assert.equal(titleLimit(key), limit, key)
    const task = video(key)
    task.details.materials.title = '🐕'.repeat(limit)
    assert.deepEqual([preflight(task).errors, preflight(task).warnings], [[], []])
    task.details.materials.title += '一'
    const result = preflight(task), hard = ['channels', 'xhs'].includes(key)
    assert.equal(result.ok, !hard)
    assert.equal((hard ? result.errors : result.warnings)[0].code, 'title_length')
  }
  const task = video()
  task.details.materials.title = '五个汉字啊'
  assert.deepEqual(codes(preflight(task)), ['title_length'])
  assert.equal(preflight(video('kuaishou')).ok, true)
  const wechat = video('wechat')
  wechat.details.materials.body = '甲'.repeat(299) + '\n乙'
  assert.deepEqual(codes(preflight(wechat)), ['body_length'])
  const article = written('wechat__article')
  article.details.materials.body = article.result.imageSet.body = wechat.details.materials.body
  assert.equal(preflight(article).ok, true)
  const copy = video('douyin')
  Object.assign(copy.details.materials, { title: 'AI 画面演绎', body: '使用 AI 生成画面或配音', topics: ['#AI画面演绎'], firstComment: '发布说明：草稿' })
  const result = preflight(copy)
  assert.equal(result.ok, true)
  assert.deepEqual(result.warnings.map(w => w.field), ['title', 'body', 'topics', 'firstComment'])
  assert.match(result.warnings[1].message, /使用 AI 生成画面或配音/)
  assert.deepEqual(preflight({ ...copy, details: { ...copy.details, materials: { title: 'AI 为什么这样回答' } } }).warnings, [])
})

test('preparation rejects a missing, empty, relative or directory asset and incorrect protocol or binding', () => {
  const task = video()
  task.details.assets.push({ path: join(tmp, 'missing') }, { path: empty }, { path: tmp }, { path: 'relative' }, {})
  task.result = { preparationKey: 'changed', accountProtocol: 1 }
  const report = preflight(task)
  assert.deepEqual(codes(report), ['invalid_binding', 'material_changed', 'missing_asset', 'empty_asset', 'empty_asset', 'asset_path', 'asset_path'])
  assert.equal(report.errors.at(-1).field, 'assets[5].path')
  for (const result of [{ accountProtocol: 2 }, { accountProtocol: 1, accountBinding: {} }, { accountBinding: binding('xhs') }]) {
    assert.ok(codes(preflight({ ...video(), result })).includes('invalid_binding'))
  }
  const queued = { ...video(), status: 'queued', result: { accountProtocol: 1, accountBinding: binding('channels') } }
  assert.equal(preflight(queued).next, 'start_bot')
  for (const field of ['revision', 'nativeId', 'profileId', 'verifiedAt']) {
    const bad = structuredClone(queued)
    delete bad.result.accountBinding[field]
    assert.deepEqual(codes(preflight(bad)), ['invalid_binding'])
  }
  queued.result.accountBinding.nativeType = 'channels.photo'
  assert.deepEqual(codes(preflight(queued)), ['invalid_binding'])
})

test('preflight and desk enforce the same native identity and bounded text on every platform', () => {
  const invalid = { bilibili: '0', douyin: '01', xhs: '123', wechat: '原始账号', youtube: '123' }
  for (const platform of accountBindingPlatforms) {
    const task = video(platform)
    const valid = task.result.accountBinding = binding(platform)
    assert.equal(preflight(task).ok, true, platform)
    for (const patch of [{ nativeId: invalid[platform] ?? ' ' }, { profileId: 'p ' }, { displayName: 'A\nB' }, { account: 'a'.repeat(129) }]) {
      task.result.accountBinding = { ...valid, ...patch }
      assert.equal(validAccountBinding(task.result.accountBinding, platform), false)
      assert.deepEqual(codes(preflight(task)), ['invalid_binding'], platform)
    }
  }
})

async function fixture(t) {
  const state = { task: video(), requests: [] }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const data of req) body += data
    state.requests.push({ method: req.method, path: req.url, token: req.headers['x-desk-run'], body: body && JSON.parse(body) })
    res.statusCode = state.status ?? 200
    res.end(state.raw ?? JSON.stringify({ task: state.task }))
  })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  t.after(() => new Promise(ok => server.close(ok)))
  state.run = (args, phase = '', dir = skill) => promisify(execFile)(process.execPath, [join(dir, 'scripts/desk_queue.mjs'), ...args], {
    env: { ...process.env, CREATOR_DESK_URL: `http://127.0.0.1:${server.address().port}`, CREATOR_DESK_TASK: phase ? id : '',
      CREATOR_DESK_PHASE: phase, CREATOR_DESK_RUN_TOKEN: 'fixture-token' }, timeout: 10000 })
  return state
}

async function failure(promise, code) {
  await assert.rejects(promise, err => {
    assert.equal(err.code, 1)
    const result = JSON.parse(err.stdout)
    assert.equal(result.ok, false)
    assert.equal(result.next, 'stop')
    assert.ok(codes(result).includes(code))
    return true
  })
}

test('preflight is GET only, excludes the run token, binds the assigned task and always returns JSON', async t => {
  const f = await fixture(t), args = ['preflight', id]
  await failure(f.run(['preflight', 'other'], 'preparation'), 'wrong_task')
  await failure(f.run(['preflight']), 'usage')
  await failure(f.run([...args, '--image-proof', 'invalid']), 'usage')
  await failure(f.run(args, 'survey'), 'wrong_phase')
  assert.equal(f.requests.length, 0)
  for (const dir of installations) {
    const { stdout } = await f.run(args, 'preparation', dir)
    assert.equal(JSON.parse(stdout).route, 'video')
    assert.doesNotMatch(stdout, /fixture-token|素材 1.mp4/)
  }
  f.task.details.blocked = '已在审核'
  await failure(f.run(args), 'blocked')
  f.task.status = 'awaiting_user'
  assert.equal(JSON.parse((await f.run(args, 'receipt')).stdout).next, 'receipt')
  await failure(f.run(args, 'preparation'), 'wrong_phase')
  f.task.id = 'other'
  await failure(f.run(args), 'task_unavailable')
  f.raw = 'not json'
  await failure(f.run(args), 'task_unavailable')
  f.status = 404
  await failure(f.run(args), 'task_unavailable')
  assert.ok(f.requests.every(r => r.method === 'GET' && r.path === `/api/agent/tasks/${id}` && !r.body && !r.token))
})

test('claim rechecks current state before POST even if a previous preflight succeeded', async t => {
  const f = await fixture(t)
  f.task.status = 'queued'
  assert.equal(JSON.parse((await f.run(['preflight', id])).stdout).next, 'claim')
  f.task.details.blocked = '已提交'
  await assert.rejects(f.run(['claim', id]), /blocked/)
  f.task.details.blocked = ''
  f.task.result.autoStart = true
  await assert.rejects(f.run(['claim', id]), /Bot/)
  f.task.result.autoStart = false
  await f.run(['claim', id])
  assert.deepEqual(f.requests.map(r => r.method), ['GET', 'GET', 'GET', 'GET', 'POST'])
  assert.equal(f.requests.at(-1).body.status, 'running')
})

test('handoff checks fresh preparation details and never posts after a stop', async t => {
  const f = await fixture(t)
  const run = (...args) => f.run(['await-user', id, ...args], 'prepare')
  f.task = video('youtube')
  assert.equal(JSON.parse((await f.run(['preflight', id], 'prepare')).stdout).ok, true)
  f.task.details.blocked = '已发布'
  await assert.rejects(run(), /blocked/)
  f.task.details.blocked = ''
  f.task.materialChanged = true
  await assert.rejects(run(), /material_changed/)
  f.task.materialChanged = false
  f.task.result.accountBinding = { ...binding('youtube'), nativeId: '123' }
  await assert.rejects(run(), /invalid_binding/)
  f.task = video('douyin')
  await assert.rejects(run('--schedule-readback', at), /定时/)
  f.task.result.schedule = { state: 'requested', at }
  await assert.rejects(run(), /定时/)
  f.task.result.schedule.at = '2020-02-01T15:00'
  await assert.rejects(run('--schedule-readback', f.task.result.schedule.at), /schedule_expired/)
  f.task = written('xhs__article')
  const evidence = join(tmp, 'readback.json')
  writeFileSync(evidence, JSON.stringify({ platform: 'xhs', contentType: 'article', nativeType: 'xhs.article',
    accountIdentity: { nativeType: 'xhs.user', nativeId: '123', profileId: 'p' } }))
  await assert.rejects(run('--image-readback', evidence), /账号身份/)
  f.task.details.materials.body += 'changed'
  await assert.rejects(run(), /snapshot_changed/)
  assert.ok(f.requests.every(r => r.method === 'GET' && !r.token))
})

test('channels handoff rejects an absent or mismatched account before any POST and supports scheduled handoff', async t => {
  const f = await fixture(t)
  f.task.result.expectedAccount = '我的 账号'
  const handoff = (...args) => f.run(['await-user', id, '--space', '9', '--page', 'p1', ...args], 'preparation')
  const message = '微信视频号 我的 账号 的发布页已填好。请核对。'
  await assert.rejects(handoff(), /视频号/)
  for (const value of ['', '已填好', '微信视频号   的发布页已填好。', '微信视频号 乙 的发布页已填好。']) {
    await assert.rejects(handoff('--message', value), /视频号/)
  }
  await assert.rejects(handoff('--message', message, '--schedule-readback', at, '--account', '别人'), /账号/)
  f.task.status = 'cancelled'
  await assert.rejects(handoff('--message', message), /填写中/)
  assert.ok(f.requests.every(r => r.method === 'GET'))
  f.task.status = 'running'
  f.task.result.schedule = { at, state: 'requested' }
  await handoff('--message', message, '--schedule-readback', at, '--account', '我的 账号')
  delete f.task.result.schedule
  assert.equal(f.requests.at(-1).body.message, message)
  assert.equal(f.requests.at(-1).token, 'fixture-token')
  f.task.result.accountBinding = binding('channels')
  await handoff('--message', '微信视频号 新昵称 的发布页已填好。')
  f.task = video('douyin')
  await handoff()
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 3)
})

test('complete rejects impossible dates, unknown statuses and partial identities before HTTP, preserves valid receipts', async t => {
  const f = await fixture(t), valid = '2024-02-29T23:59'
  const complete = (status, time, ...args) => f.run(['complete', id, '--account', '甲', '--message', '平台证据', '--status', status, '--time', time, ...args], 'receipt')
  for (const value of ['2025-02-29T12:00', '2024-02-29T24:00', '2024-02-29T23:60', '2024-02-29 23:59', valid + 'Z']) {
    await assert.rejects(complete('published', value), /--time/)
  }
  await assert.rejects(complete('draft', valid), /--status/)
  const flags = ['--native-type', 'channels.finder', '--native-id', '123', '--profile-id', 'p']
  for (const args of [flags.slice(2), flags.slice(0, 4), flags.slice(4), [...flags.slice(0, 5), '  '],
      [...flags.slice(0, 5), 'p '], ['--native-type', 'youtube.channel', ...flags.slice(2)],
      ['--native-type', 'channels.photo', ...flags.slice(2)]]) {
    await assert.rejects(complete('published', valid, ...args), /--native-type/)
  }
  await assert.rejects(f.run(['confirm-schedule', id, '--at', at, '--account', '甲', '--evidence', '平台证据',
    '--native-type', 'youtube.channel', '--native-id', '123', '--profile-id', 'p'], 'receipt'), /--native-type/)
  assert.equal(f.requests.length, 0)
  for (const status of ['published', 'queued', 'listed']) await complete(status, valid)
  await complete('published', valid, ...flags)
  assert.deepEqual(f.requests.at(-1).body.receipt.accountIdentity, { nativeType: 'channels.finder', nativeId: '123', profileId: 'p' })
  assert.equal(f.requests[0].body.receipt.accountIdentity, undefined)
  assert.ok(f.requests.every(r => r.method === 'POST' && r.body.receipt.submittedAt === valid))
})

async function isolatedDesk(t) {
  const dir = mkdtempSync(join(tmp, 'workspace-')), pack = join(dir, '系列/交付/合成视频号作品/发布包')
  mkdirSync(pack, { recursive: true })
  writeFileSync(join(pack, '成片.mp4'), avMp4)
  writeFileSync(join(pack, '微信视频号发布文案.md'), '短标题：合成视频号作品\n正文：本地隔离测试正文，不连接任何平台。')
  const env = { ...process.env, CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: join(dir, 'desk.sqlite'), CREATOR_DESK_PORT: '0',
    CREATOR_DESK_CLOSE_SPACE: '0', CREATOR_DESK_HANDOFF_SPACE: '0', CREATOR_DESK_AUTO_UPDATE: '0', LOCALAPPDATA: dir, XDG_STATE_HOME: dir,
    CREATOR_DESK_TASK: '', CREATOR_DESK_PHASE: '', CREATOR_DESK_RUN_TOKEN: '' }
  const mocks = [['traffic-sync', 'createTrafficSync'], ['sticker-sync', 'createStickerSync']]
    .map(([name, factory]) => [new URL(`../${name}.mjs`, import.meta.url).href, factory])
  const isolation = `import { mock } from 'node:test';
    for (const [url, factory] of ${JSON.stringify(mocks)}) {
      const actual = await import(url);
      mock.module(url, { exports: { [factory]: opts => ({ ...actual[factory](opts), start() {}, stop() {} }) } });
    }`
  const child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', `data:text/javascript,${encodeURIComponent(isolation)}`,
    join(import.meta.dirname, 'fixtures/publish-watch-server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit')
      child.kill()
      await stopped
    }
  })
  let origin
  for await (const line of createInterface({ input: child.stdout })) {
    const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; break }
  }
  assert.ok(origin)
  const run = async (...args) => {
    const command = [join(installations.at(-1), 'scripts/desk_queue.mjs'), ...args]
    const { stdout } = await promisify(execFile)(process.execPath, command, { env: { ...env, CREATOR_DESK_URL: origin }, timeout: 5000 })
    return JSON.parse(stdout)
  }
  const catalog = await (await fetch(origin + '/api/catalog')).json()
  const work = catalog.works.find(item => item.title === '合成视频号作品')
  assert.ok(work)
  const { created: [taskId] } = await run('enqueue', '--work', work.id, '--platforms', 'channels')
  return { run, origin, workId: work.id, taskId }
}

test('isolated desk API keeps the actual task intact until a valid Channels handoff', { timeout: 30000 }, async t => {
  const { run, taskId } = await isolatedDesk(t)
  const before = await run('show', taskId)
  assert.equal((await run('preflight', taskId)).next, 'claim')
  assert.deepEqual(await run('show', taskId), before)
  assert.equal((await run('claim', taskId)).status, 'running')
  assert.equal((await run('preflight', taskId)).route, 'video')
  await assert.rejects(run('await-user', taskId, '--message', '已填好'), /视频号/)
  assert.equal((await run('show', taskId)).status, 'running')
  const message = '微信视频号 合成账号 的发布页已填好。请手动确认。'
  const handed = await run('await-user', taskId, '--message', message)
  assert.equal(handed.result.message, message)
  assert.equal(handed.status, 'awaiting_user')
  assert.equal((await run('preflight', taskId)).next, 'receipt')
})

test('plan changes block claim and handoff at the CLI and inside the API transaction', { timeout: 30000 }, async t => {
  const { run, taskId, origin, workId } = await isolatedDesk(t)
  const post = (route, body) => fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const plan = async status => {
    const response = await post('/api/plans', { workId, platform: 'channels', status,
      ...(status === 'published' && { publishedAt: '2024-01-01T12:00' }) })
    assert.equal(response.status, 200, await response.text())
  }
  const message = '微信视频号 合成账号 的发布页已填好。请手动确认。'
  const refused = async (status, expected) => {
    const before = await run('show', taskId)
    assert.equal(before.status, expected)
    assert.ok(before.details.blocked)
    const response = await post('/api/agent/tasks/update', { id: taskId, status, message })
    assert.equal(response.status, 409)
    assert.equal((await response.json()).error, before.details.blocked)
    assert.deepEqual(await run('show', taskId), before)
  }
  await plan('skipped')
  await refused('running', 'queued')
  await plan('prepared')
  assert.equal((await run('claim', taskId)).status, 'running')
  for (const status of ['skipped', 'review', 'published']) {
    await plan(status)
    await assert.rejects(run('await-user', taskId, '--message', message), /blocked/)
    await refused('awaiting_user', 'running')
  }
})

test('the packaged and workspace skills ship identical scripts and reachable references', () => {
  const files = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).files
  const manifest = files.filter(p => p.startsWith('skills/creator-desk-agent/')).map(p => p.slice('skills/creator-desk-agent/'.length))
  const entries = ['SKILL.md', ...['references', 'scripts'].flatMap(folder => readdirSync(join(skill, folder)).map(name => `${folder}/${name}`))]
  assert.deepEqual(manifest.sort(), entries.sort())
  const allowlist = readFileSync(join(app, 'skills/.npmignore'), 'utf8').split(/\r?\n/)
  for (const file of [...entries, 'scripts/', 'references/']) {
    assert.ok(allowlist.includes('!creator-desk-agent/' + file), `Missing from skills/.npmignore: ${file}`)
  }
  const main = readFileSync(join(skill, 'SKILL.md'), 'utf8')
  assert.ok(Buffer.byteLength(main) <= 8192)
  assert.match(main, /node \$cli preflight \$taskId/)
  for (const file of entries) {
    if (installations.includes(mirror)) assert.deepEqual(readFileSync(join(skill, file)), readFileSync(join(mirror, file)))
    if (!file.endsWith('.md')) continue
    if (file.startsWith('references/')) assert.ok(main.includes(`(${file})`), file)
    for (const [, link] of readFileSync(join(skill, file), 'utf8').matchAll(/\]\(([^)]+\.md)\)/g)) {
      if (link.startsWith('~') || link.startsWith('https:')) continue
      const local = relative(skill, resolve(skill, file, '..', link)).replaceAll('\\', '/')
      assert.ok(entries.includes(local), `${file} -> ${link}`)
    }
  }
})
