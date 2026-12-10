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
  child = spawn(process.execPath, ['--experimental-test-module-mocks', join(import.meta.dirname, 'fixtures/publish-watch-server.mjs')], {
    env: { ...process.env, CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0',
      LOCALAPPDATA: dir, XDG_STATE_HOME: dir, CREATOR_DESK_CLOSE_SPACE: '0' },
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
