import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'publish-watch-'))
const database = join(dir, 'desk.sqlite')
const manifest = JSON.parse(readFileSync(new URL('../chrome-extension/manifest.json', import.meta.url)))
const extensionId = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)
  .replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)))
const extension = `chrome-extension://${extensionId}`
let db, child, origin

async function start() {
  // Disable unrelated background readers even when synthetic plans resemble published works.
  const background = [['../traffic-sync.mjs', 'createTrafficSync'], ['../sticker-sync.mjs', 'createStickerSync']]
    .map(([path, factory]) => [new URL(path, import.meta.url).href, factory])
  const isolation = `import { mock } from 'node:test';
    for (const [url, factory] of ${JSON.stringify(background)}) {
      const actual = await import(url);
      mock.module(url, { exports: { [factory]: options => ({ ...actual[factory](options), start() {}, stop() {} }) } });
    }`
  child = spawn(process.execPath, ['--experimental-test-module-mocks', '--import', `data:text/javascript,${encodeURIComponent(isolation)}`,
    join(import.meta.dirname, 'fixtures/publish-watch-server.mjs')], {
    env: { ...process.env, CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0',
      LOCALAPPDATA: dir, XDG_STATE_HOME: dir, CREATOR_DESK_CLOSE_SPACE: '0', CREATOR_DESK_HANDOFF_SPACE: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  for await (const line of createInterface({ input: child.stdout })) {
    const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; return }
  }
  throw new Error('测试工作台未启动')
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  child.kill()
  await exit
}
async function request(path, body, headers = {}, method = 'POST') {
  const res = await fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  return { code: res.status, data: await res.json() }
}
const watch = (workId, fields = {}, headers) => request('/api/publish-watch', { workId, platform: 'channels', ...fields }, headers)
const update = (id, patch, headers) => request('/api/agent/tasks/update', { id, ...patch }, headers)
const row = id => db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id)
function work(id, series = id) { db.prepare('INSERT INTO works VALUES (?, ?, ?)').run(id, id, series) }
function plan(workId, fields, platform = 'channels') {
  db.prepare('INSERT OR REPLACE INTO plans VALUES (?, ?, ?)').run(workId, platform, JSON.stringify({ workId, platform, ...fields }))
}

before(async () => {
  await start()
  db = new DatabaseSync(database)
  db.exec('PRAGMA busy_timeout = 5000')
})
after(async () => { await stop(); db?.close(); rmSync(dir, { recursive: true, force: true }) })

test('only existing trusted browser origins can register a watch, with valid JSON and no runner token', async () => {
  work('auth')
  const preflight = await fetch(origin + '/api/publish-watch', { method: 'OPTIONS', headers: { origin: extension } })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), extension)
  for (const untrusted of ['chrome-extension://other', 'https://example.org']) {
    assert.equal((await watch('auth', {}, { origin: untrusted })).code, 403)
  }
  // fetch supplies its own Host header. Send the invalid host on the wire.
  const wrongHost = httpRequest(origin + '/api/publish-watch', { method: 'POST', headers: { host: 'wrong.example' } })
  const reply = once(wrongHost, 'response')
  wrongHost.end()
  const [denied] = await reply
  denied.resume()
  assert.equal(denied.statusCode, 403)
  assert.equal((await watch('auth', {}, { 'x-desk-run': 'other' })).code, 409)
  assert.equal((await watch('auth', {}, { 'content-type': 'text/plain' })).code, 415)
  assert.equal((await watch('')).code, 400)
  assert.equal((await watch('unknown')).code, 404)
  assert.equal((await watch('auth', { platform: 'unknown' })).code, 404)
  assert.equal((await watch('auth', { model: { provider: 'test', id: 'unknown' } })).code, 400)
  assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks').get().n, 0)
  assert.equal((await watch('auth', { model: { provider: 'test', id: 'selected' } }, { origin: extension })).code, 200)
  const result = JSON.parse(db.prepare('SELECT result_json FROM agent_tasks').get().result_json)
  assert.deepEqual(result.model, { provider: 'test', id: 'selected' })
})

test('account registry adds, merges and resets aliases without changing work records', async () => {
  work('account-owner', 'series')
  plan('account-owner', { status: 'published', account: '原账号' }, 'bilibili')
  const added = await request('/api/accounts', { action: 'add', platform: 'bilibili', account: '别名账号' })
  assert.equal(added.code, 200)
  assert.ok(added.data.accounts.accounts.some(row => row.platform === 'bilibili' && row.account === '别名账号'))
  const merged = await request('/api/accounts', { action: 'merge', platform: 'bilibili', aliases: ['原账号', '别名账号'], canonical: '原账号' })
  assert.equal(merged.code, 200)
  const alias = merged.data.accounts.accounts.find(row => row.account === '别名账号')
  assert.equal(alias.canonical, '原账号')
  assert.equal(JSON.parse(db.prepare("SELECT payload FROM plans WHERE work_id='account-owner' AND platform='bilibili'").get().payload).account, '原账号')
  const reset = await request('/api/accounts', { action: 'reset', platform: 'bilibili', account: '别名账号' })
  assert.equal(reset.code, 200)
  assert.equal(reset.data.accounts.accounts.some(row => row.platform === 'bilibili' && row.account === '别名账号'), false)
})

test('concurrent requests reuse one watch and report existing tasks and channel states accurately', async () => {
  work('duplicate')
  const responses = await Promise.all(Array.from({ length: 8 }, () => watch('duplicate')))
  const { taskId } = responses[0].data
  for (const { code, data } of responses) {
    assert.equal(code, 200)
    assert.deepEqual(Object.keys(data).sort(), ['message', 'status', 'taskId', 'watching'])
    assert.equal(data.taskId, taskId)
    assert.equal(data.watching, true)
    assert.equal(data.status, 'awaiting_user')
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks WHERE work_id = ?').get('duplicate').n, 1)
  const saved = row(taskId)
  assert.equal(saved.mode, 'receipt')
  assert.equal(saved.status, 'awaiting_user')
  const result = JSON.parse(saved.result_json)
  assert.equal(result.autoStart, true)
  assert.equal(result.model, null)
  assert.equal(result.handedOffAt, saved.created_at)
  assert.equal((await update(taskId, { status: 'queued' })).code, 409)
  assert.equal((await request('/api/agent/start', { id: taskId })).code, 409)
  assert.equal((await request('/api/agent/resume', { id: taskId })).code, 409)
  for (const [status, automatic, watching] of [['queued', false, false], ['running', true, false], ['awaiting_login', true, false], ['awaiting_user', false, false], ['awaiting_user', true, true]]) {
    db.prepare("UPDATE agent_tasks SET mode = 'prepare', status = ?, result_json = ? WHERE id = ?").run(status, JSON.stringify({ autoStart: automatic }), taskId)
    const { data } = await watch('duplicate')
    assert.deepEqual([data.taskId, data.status, data.watching], [taskId, status, watching])
    assert.equal(JSON.parse(row(taskId).result_json).autoStart, automatic)
  }
  for (const status of ['queued', 'review', 'uploaded', 'published', 'listed', 'skipped']) {
    plan('duplicate', { status })
    const { data } = await watch('duplicate')
    assert.deepEqual([data.taskId, data.status, data.watching], [null, status, false])
  }
})

test('local sticker records distinguish approval from review and listing', async () => {
  const data = join(dir, '自媒体工作台', 'data')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'catalog-legacy.json'), JSON.stringify({ stickers: {
    directory: '专辑', series: '表情包', sourcePath: '表情.md',
  } }))
  const statuses = ['审核通过', '审核通过 · 待上架', '待上架', '审核中', '待审核', '已上架']
  writeFileSync(join(dir, '表情.md'), statuses.map((status, i) => `| ${i + 1}期 | 表情${i} | ${status} | 20 | — | — | — |`).join('\n'))
  const { works } = await fetch(origin + '/api/catalog').then(res => res.json())
  const actual = statuses.map((_, i) => works.find(work => work.id === `stickers-${i + 1}期`).channels.stickers.status)
  assert.deepEqual(actual, ['approved', 'approved', 'approved', 'review', 'queued', 'listed'])
})

test('approved is a sticker-only manual state and blocks a second upload or watch', async () => {
  const workId = 'approved-album'
  work(workId)
  for (const platform of ['xhs', 'channels', 'stickers']) {
    const { code } = await request('/api/plans', { workId, platform, status: 'approved' })
    assert.equal(code, platform === 'stickers' ? 200 : 400)
  }
  assert.equal((await request('/api/plans', { workId, platform: 'xhs', status: ['approved'] })).code, 400)
  assert.equal((await request('/api/publish-receipt', { workId, platform: 'stickers', status: 'queued', submittedAt: '2025-01-01T12:00' })).code, 409)
  const draft = await fetch(`${origin}/api/publish?workId=${workId}&platform=stickers`).then(res => res.json())
  assert.equal(draft.channel.status, 'approved')
  assert.match(draft.blocked, /上架/)
  const { data } = await watch(workId, { platform: 'stickers' })
  assert.deepEqual([data.status, data.watching, data.taskId], ['approved', false, null])
  assert.equal((await request('/api/plans', { workId, platform: 'stickers', status: 'listed' })).code, 400)
})

test('trusted account selection respects channel configuration, series, platform, and conflicting published evidence', async () => {
  const series = 'series'
  for (const id of ['previous', 'draft', 'same', 'current', 'configured', 'direct-conflict', 'ambiguous']) work(id, series)
  work('unrelated')
  plan('unrelated', { account: '外部账号', status: 'published' })
  plan('previous', { account: '历史账号', status: 'published' })
  plan('previous', { account: '外部账号', status: 'published' }, 'xhs')
  plan('draft', { account: '其他账号', status: 'prepared' })
  plan('current', { account: '本期账号', status: 'prepared' })
  plan('configured', { configuredAccount: '配置账号', status: 'planned' })
  plan('direct-conflict', { account: '甲', configuredAccount: '乙', status: 'planned' })
  for (const [id, expected] of [['same', '历史账号'], ['current', '本期账号'], ['configured', '配置账号'], ['direct-conflict', '']]) {
    const { data } = await watch(id, { expectedAccount: '请求自报的账号' })
    assert.equal(JSON.parse(row(data.taskId).result_json).expectedAccount, expected)
  }
  plan('draft', { account: '其他账号', status: 'published' })
  const { data } = await watch('ambiguous')
  assert.equal(JSON.parse(row(data.taskId).result_json).expectedAccount, '')
})

test('restart launches only receipt verification, preserving account, evidence and the five-second opening tolerance', async () => {
  work('verify', 'verified series')
  work('prior verified', 'verified series')
  plan('prior verified', { status: 'published', account: '目标账号' })
  const { data: { taskId } } = await watch('verify')
  await stop()
  // A platform time is minute-precision. Simulate a watch registered two seconds after midnight.
  db.prepare(`UPDATE agent_tasks SET result_json = json_set(result_json, '$.handedOffAt', '2025-01-02 00:00:02', '$.receiptNextCheckAt', 0) WHERE id = ?`).run(taskId)
  await start()
  const launch = JSON.parse(readFileSync(join(dir, 'launch.json')))
  assert.equal(launch.id, taskId)
  assert.equal(launch.phase, 'receipt')
  assert.ok(!launch.args.includes('--model') && !launch.args.includes('--provider'))
  assert.match(launch.args.at(-1), /expectedAccount/)
  assert.equal((await watch('verify')).data.taskId, taskId)
  const headers = { 'x-desk-run': launch.token }
  const receipt = { account: '目标账号', status: 'published', submittedAt: '2025-01-01T23:59', evidence: '作品管理页显示目标账号、唯一作品与发布时间。' }
  for (const patch of [{ account: '别的账号' }, { evidence: '' }, { submittedAt: '2025-01-01T23:58' }, { submittedAt: '2099-01-01T00:00' }, { url: 'https://other.example/' }]) {
    assert.equal((await update(taskId, { status: 'done', receipt: { ...receipt, ...patch } }, headers)).code, 409)
  }
  assert.equal((await update(taskId, { status: 'done', receipt }, { 'x-desk-run': 'wrong' })).code, 409)
  db.prepare("UPDATE agent_tasks SET result_json = json_set(result_json, '$.handedOffAt', '2025-01-02 00:00:06') WHERE id = ?").run(taskId)
  assert.equal((await update(taskId, { status: 'done', receipt }, headers)).code, 409)
  db.prepare("UPDATE agent_tasks SET result_json = json_set(result_json, '$.handedOffAt', '2025-01-02 00:00:02'), mode = 'prepare' WHERE id = ?").run(taskId)
  assert.equal((await update(taskId, { status: 'done', receipt }, headers)).code, 409)
  db.prepare("UPDATE agent_tasks SET mode = 'receipt' WHERE id = ?").run(taskId)
  assert.equal((await update(taskId, { status: 'done', receipt }, headers)).code, 200)
  assert.equal(row(taskId).status, 'done')
  const { data } = await watch('verify')
  assert.deepEqual([data.status, data.watching], ['published', false])
})

test('cancelling an active watch revokes its token and permits a new watch', async () => {
  work('cancel')
  const { data: { taskId } } = await watch('cancel')
  await stop()
  db.prepare("UPDATE agent_tasks SET result_json = json_set(result_json, '$.receiptNextCheckAt', 0) WHERE id = ?").run(taskId)
  await start()
  const launch = JSON.parse(readFileSync(join(dir, 'launch.json')))
  assert.equal(launch.id, taskId)
  assert.equal((await update(taskId, { status: 'cancelled' })).code, 200)
  const receipt = { account: '账号', status: 'published', submittedAt: row(taskId).created_at.slice(0, 16).replace(' ', 'T'), evidence: '平台记录' }
  assert.equal((await update(taskId, { status: 'done', receipt }, { 'x-desk-run': launch.token })).code, 409)
  assert.equal(row(taskId).status, 'cancelled')
  assert.notEqual((await watch('cancel')).data.taskId, taskId)
})

test('immediate YouTube check shows a draft outcome and later writes a verified Studio receipt', async () => {
  work('studio-reader')
  const { data: { taskId } } = await watch('studio-reader', { platform: 'youtube' })
  const path = join(dir, `${taskId}.json`)
  db.prepare("UPDATE agent_tasks SET result_json = json_set(result_json, '$.receiptAttempts', 8, '$.receiptNextCheckAt', ?) WHERE id = ?")
    .run(Date.now() + 4 * 60 * 60_000, taskId)
  async function waitUntil(check) {
    for (let i = 0; i < 100; i++) {
      if (check()) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.fail('核对结果未更新')
  }
  writeFileSync(path, JSON.stringify({ outcome: 'draft' }))
  const queued = await request('/api/agent/check-receipt', { id: taskId })
  assert.equal(queued.code, 200)
  assert.equal(queued.data.task.result.receiptImmediate, true)
  await waitUntil(() => JSON.parse(row(taskId).result_json).message.includes('草稿'))
  assert.equal(row(taskId).status, 'awaiting_user')
  assert.equal(JSON.parse(row(taskId).result_json).receiptAttempts, 1)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM plans WHERE work_id = 'studio-reader'").get().n, 0)

  const submittedAt = row(taskId).created_at.slice(0, 16).replace(' ', 'T')
  writeFileSync(path, JSON.stringify({ receipt: { status: 'published', submittedAt, account: 'Studio 账号',
    url: 'https://youtube.com/shorts/AbCdEfGhIjK', evidence: 'YouTube Studio 核实发布时间' } }))
  assert.equal((await request('/api/agent/check-receipt', { id: taskId })).code, 200)
  await waitUntil(() => row(taskId).status === 'done')
  const saved = JSON.parse(db.prepare("SELECT payload FROM plans WHERE work_id = 'studio-reader' AND platform = 'youtube'").get().payload)
  assert.equal(saved.status, 'published')
  assert.equal(saved.publishedAt, submittedAt.replace('T', ' '))
  assert.equal(saved.account, 'Studio 账号')
})

test('immediate Xiaohongshu and WeChat checks register native evidence on the original task and reject another account', async () => {
  for (const [platform, url] of [['xhs', 'https://www.xiaohongshu.com/explore/0123456789abcdef01234567'], ['wechat', 'https://mp.weixin.qq.com/s/native-receipt']]) {
    const id = `native-${platform}`
    work(id)
    plan(id, { status: 'prepared', account: '目标账号' }, platform)
    const { data: { taskId } } = await watch(id, { platform })
    const path = join(dir, `${taskId}.json`)
    const result = () => JSON.parse(row(taskId).result_json)
    async function waitUntil(check) {
      for (let i = 0; i < 100; i++) {
        if (check()) return
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.fail('原任务的发布核对未结束')
    }
    writeFileSync(path, JSON.stringify({ outcome: 'login' }))
    assert.equal((await request('/api/agent/check-receipt', { id: taskId })).code, 200)
    await waitUntil(() => result().message.includes('请先登录'))
    assert.equal(row(taskId).status, 'awaiting_user')
    const receipt = { status: 'published', submittedAt: row(taskId).created_at.slice(0, 16).replace(' ', 'T'),
      account: '其他账号', url, evidence: '创作者后台同一作品的状态、作品 ID 和平台时间' }
    writeFileSync(path, JSON.stringify({ receipt }))
    assert.equal((await request('/api/agent/check-receipt', { id: taskId })).code, 200)
    await waitUntil(() => result().message.includes('账号'))
    assert.equal(row(taskId).status, 'awaiting_user')
    assert.equal(JSON.parse(db.prepare('SELECT payload FROM plans WHERE work_id = ? AND platform = ?').get(id, platform).payload).status, 'prepared')

    writeFileSync(path, JSON.stringify({ receipt: { ...receipt, account: '目标账号' } }))
    const clicked = await Promise.all([request('/api/agent/check-receipt', { id: taskId }), request('/api/agent/check-receipt', { id: taskId })])
    assert.ok(clicked.every(response => response.code === 200))
    await waitUntil(() => row(taskId).status === 'done')
    assert.equal(result().receipt.account, '目标账号')
    assert.equal(result().receipt.evidence, receipt.evidence)
    assert.equal(result().receiptAttempts, 1)
    const saved = JSON.parse(db.prepare('SELECT payload FROM plans WHERE work_id = ? AND platform = ?').get(id, platform).payload)
    assert.equal(saved.publishedAt, receipt.submittedAt.replace('T', ' '))
    assert.equal(saved.status, 'published')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_tasks WHERE work_id = ? AND platform = ?').get(id, platform).n, 1)
  }
})

test('immediate check-receipt wakes backed-off or manual tasks and manualPublished allows earlier platform timestamps', async () => {
  work('manual-check', 'manual series')
  work('manual-prior', 'manual series')
  plan('manual-prior', { status: 'published', account: '手动账号' })
  // 1. Trigger manualPublished check on a channel that has no task yet.
  const first = await request('/api/agent/check-receipt', { workId: 'manual-check', platform: 'youtube', manualPublished: true })
  assert.equal(first.code, 200)
  const taskId = first.data.task.id
  assert.equal(first.data.task.status, 'awaiting_user')
  assert.equal(first.data.task.autoStart, true)
  assert.equal(first.data.task.result.manualPublished, true)
  assert.ok(first.data.task.result.receiptNextCheckAt <= Date.now() + 1000)
  // Wait briefly for the mock runner to launch receipt phase and verify YouTube Studio hint is present.
  await new Promise(resolve => setTimeout(resolve, 120))
  const launch = JSON.parse(readFileSync(join(dir, 'launch.json')))
  assert.equal(launch.id, taskId)
  assert.equal(launch.phase, 'receipt')
  assert.match(launch.args.at(-1), /studio\.youtube\.com\/video\//)
  // Even though submittedAt is earlier than handedOffAt, manualPublished allows completion while enforcing account & URL.
  const headers = { 'x-desk-run': launch.token }
  assert.equal((await update(taskId, { status: 'done', receipt: { account: '手动账号', status: 'published', submittedAt: '2025-01-01T08:00', url: 'https://bad.example/x', evidence: 'Studio' } }, headers)).code, 409)
  assert.equal((await update(taskId, { status: 'done', receipt: { account: '手动账号', status: 'published', submittedAt: '2025-01-01T08:00', url: 'https://youtube.com/shorts/AbCdEfGhIjK', evidence: 'YouTube Studio 核实发布时间' } }, headers)).code, 200)
  assert.equal(row(taskId).status, 'done')

  // 2. Existing manual awaiting_user task (autoStart: false) can be woken via { id }.
  work('wake-me')
  const { data: { created: [wakeId] } } = await request('/api/agent/tasks', { workId: 'wake-me', platform: 'xhs' })
  assert.equal((await request('/api/agent/check-receipt', { id: wakeId })).code, 409)
  await update(wakeId, { status: 'running' })
  await update(wakeId, { status: 'awaiting_user' })
  const woken = await request('/api/agent/check-receipt', { id: wakeId })
  assert.equal(woken.code, 200)
  assert.equal(woken.data.task.autoStart, true)
  assert.ok(woken.data.task.result.receiptNextCheckAt <= Date.now() + 1000)
  await update(wakeId, { status: 'cancelled' })
})

test('a bound Pi Bot preserves its channel and resumes the same YouTube draft after restart', async () => {
  await stop()
  await start()
  const channelId = 'UC0000000000000000000000'
  const account = 'Studio 频道'
  const videoId = 'AbCdEfGhIjK'
  const accountFile = join(dir, 'studio-account.json')
  const bind = () => request('/api/agent/bots/bind', { id: 'pi-local', channelId: '来自客户端的值' })
  const result = id => JSON.parse(row(id).result_json)
  const launchFile = join(dir, 'launch.json')
  async function waitFor(check) {
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
      const value = check()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail('Bot 未进入预期状态')
  }
  const launchFor = (id, previousToken) => waitFor(() => {
    const task = row(id)
    assert.ok(!['failed', 'awaiting_login'].includes(task.status), result(id).message)
    if (!existsSync(launchFile)) return
    const launch = JSON.parse(readFileSync(launchFile))
    return launch.id === id && launch.token !== previousToken && launch
  })

  writeFileSync(accountFile, JSON.stringify({ channelId, account }))
  assert.equal((await request('/api/agent/bots/bind', { id: 'pi-local' }, { origin: 'https://other.invalid' })).code, 403)
  const bound = await bind()
  assert.equal(bound.code, 200)
  assert.equal(bound.data.catalog.agentBots[0].binding.channelId, channelId)
  work('bot-draft')
  const send = () => request('/api/agent/tasks', { workId: 'bot-draft', platform: 'youtube', autoStart: true })
  const created = await send()
  assert.equal(created.code, 201)
  const [id] = created.data.created
  assert.equal(created.data.tasks.find(task => task.id === id).botId, 'pi-local')
  assert.equal(result(id).botBinding.channelId, channelId)
  const initial = await launchFor(id)
  const initialHeaders = { 'x-desk-run': initial.token }
  const checkpoint = { channelId, taskSpaceId: 55, pageLabel: 'p1' }
  assert.equal((await update(id, { checkpoint })).code, 409)
  assert.equal((await update(id, { checkpoint: { ...checkpoint, channelId: 'wrong' } }, initialHeaders)).code, 400)
  assert.equal((await update(id, { status: 'awaiting_user' }, initialHeaders)).code, 409)
  assert.equal((await update(id, { checkpoint }, initialHeaders)).code, 200)
  assert.equal((await update(id, { checkpoint: { ...checkpoint, videoId } }, initialHeaders)).code, 200)
  assert.equal((await update(id, { checkpoint: { ...checkpoint, videoId: 'zyxwvutsrqp' } }, initialHeaders)).code, 409)
  assert.equal((await send()).code, 409)

  writeFileSync(accountFile, JSON.stringify({ channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa', account: '另一个频道' }))
  assert.equal((await bind()).code, 200)
  assert.equal(result(id).botBinding.channelId, channelId)
  await stop()
  await start()
  await waitFor(() => row(id).status === 'awaiting_login')
  assert.match(result(id).message, /频道与任务绑定的频道不一致/)
  assert.deepEqual(result(id).checkpoint, { ...checkpoint, videoId })
  writeFileSync(accountFile, JSON.stringify({ channelId, account }))
  assert.equal((await request('/api/agent/resume', { id })).code, 200)
  const resumed = await launchFor(id, initial.token)
  assert.match(resumed.args.join('\n'), /恢复阶段不得重新选择成片或再次上传/)
  assert.equal(result(id).resumeFromCheckpoint, true)
  assert.equal((await update(id, { status: 'awaiting_user' }, initialHeaders)).code, 409)
  assert.equal((await update(id, { status: 'awaiting_user' }, { 'x-desk-run': resumed.token })).code, 200)
  assert.equal(result(id).checkpoint.videoId, videoId)

  // Restart releases the stand-in Pi child. The real Studio reader runs in its own receipt phase.
  await stop()
  await start()
  const receipt = { status: 'published', account, channelId, videoId, url: `https://youtube.com/shorts/${videoId}`,
    submittedAt: result(id).handedOffAt.slice(0, 16).replace(' ', 'T'), evidence: 'Studio 作品 ID 和发布时间' }
  const receiptFile = join(dir, `${id}.json`)
  writeFileSync(receiptFile, JSON.stringify({ receipt: { ...receipt, videoId: 'zyxwvutsrqp' } }))
  assert.equal((await request('/api/agent/check-receipt', { id })).code, 200)
  await waitFor(() => result(id).message.includes('与 Bot 登记的草稿不一致'))
  assert.equal(row(id).status, 'awaiting_user')
  writeFileSync(receiptFile, JSON.stringify({ receipt }))
  assert.equal((await request('/api/agent/check-receipt', { id })).code, 200)
  await waitFor(() => row(id).status === 'done')
  assert.equal(result(id).receipt.videoId, videoId)
  assert.equal((await request('/api/agent/check-receipt', { id })).code, 409)
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_tasks WHERE work_id = 'bot-draft'").get().n, 1)
  assert.equal(db.prepare("SELECT count(*) AS n FROM plans WHERE work_id = 'bot-draft'").get().n, 1)
})

test('any work can be handed to temporary or registered bots, with work-scoped claims and durable results', async () => {
  const workId = 'handoff-work'
  work(workId)
  plan(workId, { status: 'published', account: '已发布账号', publishedAt: '2025-01-01 09:00' }, 'youtube')
  const originalPlan = db.prepare('SELECT payload FROM plans WHERE work_id = ? AND platform = ?').get(workId, 'youtube').payload
  const jobs = '/api/agent/handoffs'
  const bots = '/api/agent/handoff-bots'
  const payload = { workId, instructions: '整理这件作品并回报结果。', requestId: 'local-request' }
  const manual = await request(jobs, { ...payload, botName: '临时校对 Bot' })
  assert.equal(manual.code, 201)
  const manualId = manual.data.handoff.id
  assert.equal(manual.data.handoff.status, 'manual')
  assert.match(manual.data.handoff.copyText, /临时校对 Bot/)
  assert.equal(manual.data.handoff.packet.work.id, workId)
  assert.equal((await request(jobs, { ...payload, botName: '临时校对 Bot' })).data.handoff.id, manualId)
  assert.equal((await request(jobs, { ...payload, instructions: '改派其他操作' })).code, 409)
  assert.equal((await request(`${jobs}/update`, { id: manualId, status: 'done', result: '校对完成' })).data.handoff.result, '校对完成')

  const author = (await request(bots, { action: 'register', name: '本机编排 Bot' })).data
  const other = (await request(bots, { action: 'register', name: '另一个 Bot' })).data
  const getBots = await request(bots, undefined, {}, 'GET')
  assert.equal(getBots.data.bots.filter(bot => !bot.builtIn).length, 2)
  assert.ok(getBots.data.bots.every(bot => !Object.hasOwn(bot, 'token')))
  assert.notEqual(db.prepare('SELECT token_hash AS token FROM handoff_bots WHERE id = ?').get(author.bot.id).token, author.token)
  const automated = await request(jobs, { ...payload, requestId: 'bot-request', botId: author.bot.id, platform: 'youtube' })
  assert.equal(automated.code, 201)
  const id = automated.data.handoff.id
  assert.equal(automated.data.handoff.status, 'queued')
  assert.equal(automated.data.handoff.packet.platform.id, 'youtube')
  assert.equal((await request(`${jobs}/update`, { id, status: 'done', result: '结果' })).code, 409)
  const worker = (action, data, token) => request(`/api/agent/handoff-worker/${action}`, data, { authorization: `Bearer ${token}` })
  assert.equal((await worker('claim', {}, 'incorrect')).code, 401)
  assert.equal((await worker('claim', {}, other.token)).data.handoff, null)
  assert.equal((await request('/api/catalog', undefined, { authorization: `Bearer ${author.token}` }, 'GET')).code, 403)
  const claims = await Promise.all([worker('claim', {}, author.token), worker('claim', {}, author.token)])
  assert.equal(claims.filter(item => item.data.handoff).length, 1)
  const lease = claims.find(item => item.data.handoff).data
  assert.equal(lease.handoff.id, id)
  assert.equal((await worker('renew', { id, leaseToken: lease.leaseToken }, other.token)).code, 409)
  assert.equal((await worker('renew', { id, leaseToken: lease.leaseToken }, author.token)).code, 200)
  await stop()
  await start()
  assert.equal((await worker('claim', {}, author.token)).data.handoff, null)
  db.prepare('UPDATE bot_handoffs SET lease_until = 1 WHERE id = ?').run(id)
  const current = (await worker('claim', {}, author.token)).data
  assert.notEqual(current.leaseToken, lease.leaseToken)
  const completed = { id, status: 'done', result: '已整理，交回结论。'.repeat(1000) }
  assert.equal((await worker('finish', { ...completed, leaseToken: lease.leaseToken }, author.token)).code, 409)
  const finish = () => worker('finish', { ...completed, leaseToken: current.leaseToken }, author.token)
  assert.equal((await finish()).data.handoff.result, completed.result)
  assert.equal((await finish()).code, 200)
  const saved = await request(`${jobs}?workId=${workId}`, undefined, {}, 'GET')
  assert.equal(saved.data.handoffs.filter(job => job.status === 'done').length, 2)
  assert.equal((await request(bots, { action: 'revoke', id: author.bot.id })).code, 200)
  assert.equal((await worker('claim', {}, author.token)).code, 401)
  assert.equal(db.prepare('SELECT payload FROM plans WHERE work_id = ? AND platform = ?').get(workId, 'youtube').payload, originalPlan)
})

const legacyTimeout = '填表超过时限未完成，已终止后台任务并交还浏览器空间。请核对原页面后重试。'
async function seedRecovery(workId, id, patch = {}, status = 'failed', mode = 'prepare', platform = 'wechat') {
  work(workId)
  plan(workId, { status: 'pending', account: '合成核对账号', body: '标题：合成核对标题\n正文：合成核对正文' }, platform)
  const details = await fetch(`${origin}/api/publish?workId=${workId}&platform=${platform}`).then(res => res.json())
  const result = { autoStart: true, taskSpaceId: 908, pageLabel: 'p7', preparationKey: details.materialKey,
    message: legacyTimeout, log: [{ at: '2025-02-02 11:00:00', status: 'awaiting_login', text: '微信公众号「合成核对账号」已上传视频，等待人工验证。' }], ...patch }
  db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, workId, platform, mode, status, '合成任务备注',
    JSON.stringify(result), '2025-02-02 11:00:00', '2025-02-02 11:10:00')
  return result
}
async function recoveryView(id) { return (await fetch(`${origin}/api/agent/tasks/${id}`).then(res => res.json())).task }
async function waitRecovery(check) {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() > deadline) assert.fail('Synthetic recovery did not reach its expected state')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('failed preparation checks publication on the original task with explicit consent and no preparation launch', async () => {
  const id = 'task-c001', workId = 'synthetic-receipt-recovery'
  const previous = await seedRecovery(workId, id)
  const view = await recoveryView(id)
  assert.equal(view.canResume, true)
  assert.equal(view.canCheckPublished, true)
  const before = row(id).result_json
  assert.equal((await request('/api/agent/check-receipt', { id })).code, 409)
  assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: 'true' })).code, 409)
  assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true }, { 'x-desk-run': 'old-synthetic-token' })).code, 409)
  assert.equal(row(id).result_json, before)
  const launchPath = join(dir, 'launch.json')
  const launchBefore = existsSync(launchPath) ? readFileSync(launchPath, 'utf8') : null
  const receipt = { status: 'published', account: '合成核对账号', submittedAt: '2025-02-02T11:05',
    url: 'https://mp.weixin.qq.com/s/synthetic-recovery-article', evidence: '合成管理页精确作品、账号、发表状态和平台时间' }
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ receipt }))
  const response = await request('/api/agent/check-receipt', { id, manualPublished: true })
  assert.equal(response.code, 200)
  const waiting = response.data.task
  assert.equal(waiting.id, id)
  assert.equal(waiting.status, 'awaiting_user')
  assert.equal(waiting.result.receiptRecovery, true)
  assert.equal(waiting.result.manualPublished, true)
  assert.equal(waiting.result.receiptImmediate, true)
  assert.equal(waiting.result.receiptAttempts, 0)
  assert.equal(waiting.result.expectedAccount, '合成核对账号')
  assert.equal(waiting.result.preparedMaterials, undefined)
  assert.equal(waiting.result.handedOffAt, undefined)
  assert.equal(waiting.result.receiptMaterials.title, '合成核对标题')
  assert.deepEqual(waiting.result.log[0], previous.log[0])
  assert.ok(waiting.result.log.some(entry => entry.status === 'failed' && entry.text === legacyTimeout))
  // The reader appends its diagnostic after the receipt transaction commits.
  await waitRecovery(() => row(id).status === 'done' && JSON.parse(row(id).result_json).receiptChecks?.length)
  const completed = JSON.parse(row(id).result_json)
  assert.equal(completed.receipt.url, receipt.url)
  assert.equal(completed.receiptChecks.at(-1).reader, 'native-wechat')
  assert.equal(completed.preparedMaterials, undefined)
  assert.equal(completed.handedOffAt, undefined)
  assert.equal(row(id).mode, 'prepare')
  assert.equal(row(id).platform, 'wechat')
  assert.equal(row(id).note, '合成任务备注')
  assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks WHERE work_id = ?').get(workId).n, 1)
  assert.equal(existsSync(launchPath) ? readFileSync(launchPath, 'utf8') : null, launchBefore)
  assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 409)
})

test('failed page resume preserves snapshots, account and platform and requires explicit material refresh', async () => {
  const id = 'task-c002', workId = 'synthetic-page-recovery'
  const preparedMaterials = { title: '合成旧快照', body: '合成旧正文', topics: '', sourceText: '合成旧文案' }
  const previous = await seedRecovery(workId, id, { interruption: 'timeout', expectedAccount: '合成核对账号', preparedMaterials })
  plan(workId, { status: 'pending', account: '合成核对账号', body: '标题：合成新标题\n正文：暂停后更改' }, 'wechat')
  const view = await recoveryView(id)
  assert.equal(view.materialChanged, true)
  assert.equal(view.canResume, true)
  const before = row(id).result_json
  assert.equal((await request('/api/agent/resume', { id })).code, 409)
  assert.equal((await request('/api/agent/resume', { id, taskSpaceId: 999 })).code, 400)
  assert.equal(row(id).result_json, before)
  const responses = await Promise.all([request('/api/agent/resume', { id, refreshMaterials: true }), request('/api/agent/resume', { id, refreshMaterials: true })])
  assert.deepEqual(responses.map(value => value.code).sort(), [200, 409])
  await waitRecovery(() => existsSync(join(dir, 'launch.json')) && JSON.parse(readFileSync(join(dir, 'launch.json'))).id === id)
  const launch = JSON.parse(readFileSync(join(dir, 'launch.json')))
  assert.equal(launch.phase, 'preparation')
  assert.match(launch.args.at(-1), /恢复期间不得重新选择成片、再次上传/)
  const resumed = JSON.parse(row(id).result_json)
  assert.deepEqual(resumed.preparedMaterials, preparedMaterials)
  assert.equal(resumed.expectedAccount, previous.expectedAccount)
  assert.equal(resumed.taskSpaceId, previous.taskSpaceId)
  assert.equal(resumed.pageLabel, previous.pageLabel)
  assert.equal(resumed.resumeFromPage, true)
  assert.equal(resumed.resumeAfterLogin, true)
  assert.equal(resumed.materialsRefreshed, true)
  assert.notEqual(resumed.preparationKey, previous.preparationKey)
  assert.equal(row(id).platform, 'wechat')
  assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks WHERE work_id = ?').get(workId).n, 1)
  // Agent validation failure must clear the old system-interruption classification.
  assert.equal((await update(id, { status: 'failed', message: '合成内容校验失败' }, { 'x-desk-run': launch.token })).code, 200)
  assert.equal(JSON.parse(row(id).result_json).interruption, 'content_failure')
  assert.equal((await recoveryView(id)).canResume, false)
  assert.equal((await recoveryView(id)).canCheckPublished, false)
  await stop()
  await start()
  assert.equal((await update(id, { status: 'awaiting_user' }, { 'x-desk-run': launch.token })).code, 409)
})

test('recovery rejects content failures, ended tasks, missing pages, newer attempts and blocked channels', async () => {
  let sequence = 0xc100
  for (const [status, patch, mode] of [
    ['failed', { message: '合成标题不符合要求' }, 'prepare'],
    ['failed', { interruption: 'content_failure' }, 'prepare'],
    ['failed', { interruption: 'materials_changed' }, 'prepare'],
    ['cancelled', { interruption: 'timeout' }, 'prepare'],
    ['done', { interruption: 'timeout' }, 'prepare'],
    ['failed', { interruption: 'timeout' }, 'receipt'],
  ]) {
    const id = `task-${(sequence++).toString(16)}`
    await seedRecovery(`synthetic-reject-${id}`, id, patch, status, mode)
    const before = row(id).result_json
    const view = await recoveryView(id)
    assert.equal(view.canResume, false)
    assert.equal(view.canCheckPublished, false)
    assert.equal((await request('/api/agent/resume', { id })).code, 409)
    assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 409)
    assert.equal(row(id).result_json, before)
  }
  for (const patch of [{ taskSpaceId: 0 }, { taskSpaceId: '908' }, { pageLabel: 'p7-other' }, { pageLabel: '' }]) {
    const id = `task-${(sequence++).toString(16)}`
    await seedRecovery(`synthetic-no-page-${id}`, id, patch)
    assert.equal((await recoveryView(id)).canResume, false)
    assert.equal((await request('/api/agent/resume', { id })).code, 409)
  }
  for (const otherStatus of ['queued', 'awaiting_login', 'awaiting_user', 'failed', 'cancelled', 'done']) {
    const id = `task-${(sequence++).toString(16)}`, otherId = `task-${(sequence++).toString(16)}`, workId = `synthetic-newer-${id}`
    await seedRecovery(workId, id)
    db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(otherId, workId, 'wechat', 'prepare', otherStatus, '', '{}', '2025-02-02 12:00:00', '2025-02-02 12:00:00')
    assert.equal((await recoveryView(id)).canResume, false)
    assert.equal((await recoveryView(id)).canCheckPublished, false)
    assert.equal((await request('/api/agent/resume', { id })).code, 409)
    assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 409)
    assert.equal(row(otherId).status, otherStatus)
  }
  // A prior active attempt also conflicts even when this failed task is the newest row.
  const conflictWork = 'synthetic-older-active'
  await seedRecovery(conflictWork, 'task-c201')
  db.prepare("UPDATE agent_tasks SET status = 'awaiting_login' WHERE id = 'task-c201'").run()
  db.prepare('INSERT INTO agent_tasks SELECT ?, work_id, platform, mode, ?, note, result_json, created_at, updated_at FROM agent_tasks WHERE id = ?')
    .run('task-c202', 'failed', 'task-c201')
  assert.equal((await request('/api/agent/resume', { id: 'task-c202' })).code, 409)
  assert.equal((await request('/api/agent/check-receipt', { id: 'task-c202', manualPublished: true })).code, 409)
  for (const status of ['uploaded', 'queued', 'review', 'published', 'listed', 'skipped', 'approved']) {
    const id = `task-${(sequence++).toString(16)}`, workId = `synthetic-blocked-${id}`
    await seedRecovery(workId, id)
    plan(workId, { status }, 'wechat')
    const view = await recoveryView(id)
    assert.equal(view.canResume, false)
    assert.equal(view.canCheckPublished, false)
    assert.equal((await request('/api/agent/resume', { id })).code, 409)
    assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 409)
  }
})

test('system-interrupted awaiting-login tasks can check publication but ordinary login waits cannot', async () => {
  for (const [id, patch] of [
    ['task-c401', { message: '请登录平台', interruption: undefined }],
    ['task-c402', { message: '请登录平台', interruption: undefined, resumeFromPage: true }],
    ['task-c403', { interruption: 'timeout' }],
  ]) {
    await seedRecovery(`synthetic-login-only-${id}`, id, { ...patch, taskSpaceId: 9401 }, 'awaiting_login')
    const before = row(id).result_json
    assert.equal((await recoveryView(id)).canCheckPublished, false)
    assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 409)
    assert.equal(row(id).result_json, before)
  }
  for (const [id, platform, patch, receiptFields] of [
    ['task-c404', 'wechat', { interruption: 'timeout', resumeFromPage: true, resumeAfterLogin: true }, {}],
    ['task-c405', 'youtube', { interruption: 'exit', resumeFromCheckpoint: true,
      botBinding: { channelId: 'UC2222222222222222222222', account: '合成核对账号' },
      checkpoint: { channelId: 'UC2222222222222222222222', videoId: 'CdEfGhIjKlM', taskSpaceId: 9405, pageLabel: 'p5' } },
    { channelId: 'UC2222222222222222222222', videoId: 'CdEfGhIjKlM' }],
  ]) {
    const workId = `synthetic-interrupted-login-${id}`
    await seedRecovery(workId, id, { ...patch, taskSpaceId: 9405 }, 'awaiting_login', 'prepare', platform)
    assert.equal((await recoveryView(id)).canCheckPublished, true)
    assert.equal((await request('/api/agent/check-receipt', { id })).code, 409)
    const receipt = { status: 'published', account: '合成核对账号', submittedAt: '2025-02-02T11:05',
      url: platform === 'wechat' ? 'https://mp.weixin.qq.com/s/synthetic-login-recovery' : 'https://youtu.be/CdEfGhIjKlM',
      evidence: '合成平台作品、账号、发表时间与状态', ...receiptFields }
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ receipt }))
    assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 200)
    await waitRecovery(() => row(id).status === 'done')
    const result = JSON.parse(row(id).result_json)
    assert.equal(result.receiptRecovery, true)
    assert.equal(result.preparedMaterials, undefined)
    assert.equal(result.handedOffAt, undefined)
    assert.ok(!result.log.some(entry => entry.status === 'failed'))
    assert.ok(result.log.some(entry => entry.status === 'awaiting_login'))
    assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks WHERE work_id = ?').get(workId).n, 1)
  }
  const oldId = 'task-c406', workId = 'synthetic-interrupted-login-newer'
  await seedRecovery(workId, oldId, { interruption: 'restart', resumeFromPage: true }, 'awaiting_login')
  db.prepare('INSERT INTO agent_tasks SELECT ?, work_id, platform, mode, ?, note, result_json, created_at, updated_at FROM agent_tasks WHERE id = ?')
    .run('task-c407', 'cancelled', oldId)
  assert.equal((await recoveryView(oldId)).canCheckPublished, false)
  assert.equal((await request('/api/agent/check-receipt', { id: oldId, manualPublished: true })).code, 409)
  plan(workId, { status: 'published' }, 'wechat')
  assert.equal((await request('/api/agent/check-receipt', { id: oldId, manualPublished: true })).code, 409)
})

test('receipt recovery prefers the existing prepared snapshot and keeps bound checkpoint receipt checks strict', async () => {
  const id = 'task-c301', workId = 'synthetic-bound-recovery', channelId = 'UC1111111111111111111111', videoId = 'BcDeFgHiJkL'
  const preparedMaterials = { title: '合成已上传标题', body: '合成已上传正文', topics: '', sourceText: '' }
  const checkpoint = { channelId, videoId, taskSpaceId: 910, pageLabel: 'p9' }
  const botBinding = { channelId, account: '合成核对账号' }
  await seedRecovery(workId, id, { interruption: 'exit', preparedMaterials, botBinding, checkpoint }, 'failed', 'prepare', 'youtube')
  const receipt = { status: 'published', account: '合成核对账号', channelId, videoId: 'WrongVideo1',
    url: `https://youtu.be/${videoId}`, submittedAt: '2025-02-02T11:05', evidence: '合成 Studio 草稿作品 ID 与发布时间' }
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ receipt }))
  assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 200)
  await waitRecovery(() => JSON.parse(row(id).result_json).message.includes('与 Bot 登记的草稿不一致'))
  assert.equal(row(id).status, 'awaiting_user')
  let result = JSON.parse(row(id).result_json)
  assert.deepEqual(result.receiptMaterials, preparedMaterials)
  assert.deepEqual(result.preparedMaterials, preparedMaterials)
  assert.deepEqual(result.botBinding, botBinding)
  assert.deepEqual(result.checkpoint, checkpoint)
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ receipt: { ...receipt, videoId } }))
  assert.equal((await request('/api/agent/check-receipt', { id })).code, 200)
  await waitRecovery(() => row(id).status === 'done')
  result = JSON.parse(row(id).result_json)
  assert.equal(result.receipt.videoId, videoId)
  assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks WHERE work_id = ?').get(workId).n, 1)
})


test('extension account choices are read-only and manual receipts reject another platforms account', async () => {
  const added = await request('/api/accounts', { action: 'add', platform: 'douyin', account: '合成抖音账号' })
  assert.equal(added.code, 200)
  const accounts = await fetch(origin + '/api/accounts', { headers: { origin: extension } })
  assert.equal(accounts.status, 200)
  assert.equal(accounts.headers.get('access-control-allow-origin'), extension)
  assert.ok((await accounts.json()).accounts.some(row => row.platform === 'douyin' && row.account === '合成抖音账号'))
  assert.equal((await request('/api/accounts', { action: 'add', platform: 'xhs', account: '不应写入' }, { origin: extension })).code, 403)
  const foreign = await fetch(origin + '/api/accounts', { headers: { origin: 'chrome-extension://other' } })
  assert.equal(foreign.status, 403)
  const control = db.prepare("UPDATE bot_runtime_controls SET enabled=? WHERE bot_id='pi-local'")
  control.run(0)
  try {
    work('manual-extension-account')
    const draft = await fetch(origin + '/api/publish?workId=manual-extension-account&platform=xhs', {headers:{origin:extension}})
    assert.equal((await draft.json()).watchEnabled, false)
    const race = await watch('manual-extension-account', {platform:'xhs'})
    assert.equal(race.code, 409)
    assert.equal(race.data.code, 'BOT_STOPPED')
    const body = { workId: 'manual-extension-account', platform: 'xhs', status: 'published', submittedAt: '2025-01-02T18:00', account: '合成抖音账号' }
    assert.equal((await request('/api/publish-receipt', body, { origin: extension })).code, 400)
    assert.equal((await request('/api/accounts', { action: 'add', platform: 'xhs', account: '合成小红书账号' })).code, 200)
    assert.equal((await request('/api/publish-receipt', { ...body, account: '合成小红书账号' }, { origin: extension })).code, 200)
    assert.equal(db.prepare("SELECT count(*) n FROM agent_tasks WHERE work_id='manual-extension-account'").get().n, 0)
  } finally { control.run(1) }
})

test('conversational Shorts link wakes the original receipt task and rejects another video before a conversational recheck', async () => {
  const result = taskId => JSON.parse(row(taskId).result_json)
  const id = 'task-a7a7a7a7', workId = 'synthetic-link-receipt', videoId = 'ABCdef12345', account = '合成频道'
  work(workId)
  plan(workId, { status: 'pending', account, body: '标题：合成标题\n正文：测试' }, 'youtube')
  const saved = { handedOffAt: '2025-01-02 11:10:00', preparedMaterials: { title: '合成标题', body: '测试' }, expectedAccount: account, autoStart: false }
  db.prepare('INSERT INTO agent_tasks VALUES (?,?,?,?,?,?,?,?,?)').run(id, workId, 'youtube', 'receipt', 'awaiting_user', '', JSON.stringify(saved), '2025-01-02 11:00:00', '2025-01-02 11:10:00')
  const attempt = async (reply, candidate) => {
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({receipt: {account, status:'published',submittedAt:'2025-01-03T11:10',videoId:candidate,channelId:'UC'+'a'.repeat(22),url:`https://youtube.com/shorts/${candidate}`,evidence:'合成平台记录'}}))
    const r = await request('/api/agent/reply', {id,reply,status:'awaiting_user',updatedAt:row(id).updated_at})
    assert.equal(r.data.action, 'chat', JSON.stringify(r.data))
    assert.equal(r.data.task.result.chatRequested.tool, 'planning')
  }
  await attempt(`麻烦去后台查一下 https://www.youtube.com/shorts/${videoId} 现在公开了没`, '11111111111')
  // The reader appends the observation before recording the final message and task version.
  await waitRecovery(() => {
    const current = result(id), last = current.receiptChecks?.at(-1)
    return last?.outcome === 'write_rejected' && last.detail && current.message === last.detail
  })
  assert.equal(row(id).status,'awaiting_user')
  assert.equal(result(id).receiptVideoId, videoId)
  await attempt('你进行核对啊',videoId)
  await waitRecovery(() => result(id).receiptChecks?.length === 2)
  assert.equal(result(id).receiptChecks.at(-1).reader, 'native-youtube')
  await waitRecovery(() => row(id).status === 'done')
  assert.equal(result(id).receipt.videoId,videoId)
})

test('detail receipt distinguishes cached UI keys from real task IDs and preserves paused upload', async () => {
  work('detail-check')
  const target = { workId:'detail-check', platform:'xhs', manualPublished:true }
  const {data:{taskId}} = await watch(target.workId,{platform:'xhs'})
  db.prepare("UPDATE agent_tasks SET mode='prepare', status='awaiting_login', result_json=? WHERE id=?").run(JSON.stringify({waitReason:'upload',autoStart:true}),taskId)
  const before = row(taskId)
  for(const body of [target,{...target,id:'detail-check:xhs'}]) {
    const reply=await request('/api/agent/check-receipt',body)
    assert.equal(reply.code,409)
    assert.match(reply.data.error,/待确认上传.*未固定发布账号/)
  }
  assert.equal((await request('/api/agent/check-receipt',{...target,id:taskId})).code,400)
  assert.deepEqual(row(taskId),before)
  assert.equal(db.prepare('SELECT count(*) n FROM agent_tasks WHERE work_id=?').get(target.workId).n,1)
})
