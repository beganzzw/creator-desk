import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
