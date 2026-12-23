import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
const directory = mkdtempSync(join(tmpdir(), 'desk-retry-'))
let db, child, origin

before(async () => {
  writeFileSync(join(directory, 'session.json'), JSON.stringify({ profiles: [{ id: 'profile-a', name: '合成环境', isDefault: true }],
    identity: { nativeType: 'douyin.uid', nativeId: '9007199254740993001', name: '合成账号' } }))
  child = spawn(process.execPath, ['--experimental-test-module-mocks', join(import.meta.dirname, 'fixtures/account-profile-server.mjs')], {
    env: { ...process.env, CREATOR_DESK_WORKSPACE: directory, CREATOR_DESK_DB: join(directory, 'desk.sqlite'), CREATOR_DESK_PORT: '0',
      LOCALAPPDATA: directory, CREATOR_DESK_CLOSE_SPACE: '0', CREATOR_DESK_HANDOFF_SPACE: '0', CREATOR_DESK_AUTO_UPDATE: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  for await (const line of createInterface({ input: child.stdout })) {
    const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; break }
  }
  db = new DatabaseSync(join(directory, 'desk.sqlite'))
  db.exec('PRAGMA busy_timeout=5000')
})
after(async () => {
  if (child?.exitCode === null) { const ended = once(child, 'exit'); child.kill(); await ended }
  db?.close(); rmSync(directory, { recursive: true, force: true })
})

async function request(path, body) {
  const res = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { origin, 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  return { code: res.status, data: await res.json() }
}
const task = id => db.prepare('SELECT * FROM agent_tasks WHERE id=?').get(id)
const result = id => JSON.parse(task(id).result_json)
const binding = { version: 1, id: 'synthetic-binding', platform: 'douyin', account: '合成账号', profileId: 'profile-a', profileName: '合成环境',
  nativeType: 'douyin.uid', nativeId: '9007199254740993001', displayName: '合成账号', verifiedAt: '2025-01-02 12:00:00', revision: 1 }
function seed(id, status, fields = {}, workId = 'synthetic-target') {
  const payload = JSON.stringify({ accountProtocol: 1, accountBinding: binding, expectedAccount: binding.account,
    model: { provider: 'synthetic', id: 'fixture' }, message: '合成失败原因', ...fields })
  db.prepare('INSERT INTO agent_tasks (id, work_id, platform, mode, status, note, result_json, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, workId, 'douyin', 'prepare', status, '合成备注', payload, '2025-01-02 11:00:00', '2025-01-02 11:00:00')
}

test('re-dispatch keeps the frozen account snapshot, note and model while preserving the failed record', async () => {
  db.prepare('INSERT INTO works VALUES (?,?,?)').run('synthetic-target', '合成作品甲', '合成系列')
  db.prepare('INSERT INTO plans VALUES (?,?,?)').run('synthetic-target', 'douyin', JSON.stringify({ workId: 'synthetic-target', platform: 'douyin', status: 'prepared', title: '合成标题', account: '合成账号' }))
  seed('task-failed', 'failed', { interruption: 'content_failure' })
  assert.equal((await request('/api/agent/retry', { id: 'task-failed', reply: '改' })).code, 400)
  assert.match((await request('/api/agent/retry', { id: 'task-failed' })).data.error, /请填写回复/)
  const retried = await request('/api/agent/retry', { id: 'task-failed', reply: '已把成片换成海外版，按新素材重新准备。' })
  assert.equal(retried.code, 201)
  const created = task(retried.data.created)
  const saved = JSON.parse(created.result_json)
  assert.deepEqual(saved.accountBinding, binding)
  assert.equal(saved.accountProtocol, 1)
  assert.equal(saved.retryOf, 'task-failed')
  assert.equal(saved.retryDepth, 1)
  assert.equal(saved.autoStart, true)
  assert.equal(saved.userReply, '已把成片换成海外版，按新素材重新准备。')
  assert.deepEqual(saved.model, { provider: 'synthetic', id: 'fixture' })
  assert.equal(created.note, '合成备注')
  assert.equal(task('task-failed').status, 'failed')
  assert.equal(result('task-failed').message, '合成失败原因')
  assert.equal(result('task-failed').userReply, '已把成片换成海外版，按新素材重新准备。')
  assert.equal(result('task-failed').retryDepth, 1)
  // The new task is active, so a second dispatch must wait.
  assert.equal((await request('/api/agent/retry', { id: 'task-failed', reply: '另一条回复' })).code, 409)
  assert.equal((await request('/api/agent/tasks/update', { id: retried.data.created, status: 'cancelled' })).code, 200)
  // The same reply cannot repeat the same failure; a new one can proceed.
  assert.equal((await request('/api/agent/retry', { id: 'task-failed', reply: '已把成片换成海外版，按新素材重新准备。' })).code, 409)
  const again = await request('/api/agent/retry', { id: 'task-failed', reply: '已确认平台无草稿，可以重新上传。' })
  assert.equal(again.code, 201)
  assert.equal(JSON.parse(task(again.data.created).result_json).retryDepth, 2)
  // The runner may have claimed this synthetic attempt before the response reached us.
  assert.equal((await request('/api/agent/tasks/update', { id: again.data.created, status: 'cancelled' })).code, 200)
})

test('a reply can be recorded without dispatching, and the retry chain stops at three', async () => {
  db.prepare('INSERT INTO works VALUES (?,?,?)').run('synthetic-record', '合成作品丙', '合成系列')
  db.prepare('INSERT INTO plans VALUES (?,?,?)').run('synthetic-record', 'douyin', JSON.stringify({ workId: 'synthetic-record', platform: 'douyin', status: 'prepared', title: '合成标题三', account: '合成账号' }))
  seed('task-record', 'failed', { retryDepth: 3 }, 'synthetic-record')
  const recorded = await request('/api/agent/retry', { id: 'task-record', reply: '已改好封面，稍后手动发布。', dispatch: false })
  assert.equal(recorded.code, 200)
  assert.equal(result('task-record').userReply, '已改好封面，稍后手动发布。')
  assert.equal(task('task-record').status, 'failed')
  const blocked = await request('/api/agent/retry', { id: 'task-record', reply: '再试一次自动准备。' })
  assert.equal(blocked.code, 409)
  assert.match(blocked.data.error, /3 次/)
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_tasks WHERE json_extract(result_json,'$.retryOf')='task-record'").get().n, 0)
})

test('only failed or cancelled tasks can be dispatched again', async () => {
  db.prepare('INSERT INTO works VALUES (?,?,?)').run('synthetic-other', '合成作品乙', '合成系列')
  db.prepare('INSERT INTO plans VALUES (?,?,?)').run('synthetic-other', 'douyin', JSON.stringify({ workId: 'synthetic-other', platform: 'douyin', status: 'prepared', title: '合成标题二', account: '合成账号' }))
  seed('task-done', 'done', {}, 'synthetic-other')
  seed('task-running', 'running', {}, 'synthetic-other')
  seed('task-corrupt', 'failed', { accountProtocol: 2 }, 'synthetic-other')
  // Any status can record a reply into its session, but only failed/cancelled dispatch.
  const doneReply = await request('/api/agent/retry', { id: 'task-done', reply: '已改好素材。' })
  assert.equal(doneReply.code, 200)
  assert.equal(doneReply.data.task.result.userReply, '已改好素材。')
  assert.equal(task('task-done').status, 'done')
  const runningReply = await request('/api/agent/retry', { id: 'task-running', reply: '平台已手动登录。', dispatch: true })
  assert.equal(runningReply.code, 200)
  assert.equal(result('task-running').userReply, '平台已手动登录。')
  assert.equal(result('task-running').retryOf, undefined)
  assert.equal((await request('/api/agent/retry', { id: 'missing', reply: '已改好素材。' })).code, 404)
  assert.match((await request('/api/agent/retry', { id: 'task-corrupt', reply: '已改好素材。' })).data.error, /账号环境记录不完整/)
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_tasks WHERE id='task-corrupt'").get().n, 1)
  assert.equal(result('task-corrupt').retryOf, undefined)
})

test('chat-stream sends partial and final updates on the original task', async () => {
  seed('task-stream', 'done', {}, 'synthetic-other')
  const queued = await request('/api/agent/retry', { id: 'task-stream', reply: '请解释当前任务状态。' })
  assert.equal(Boolean(queued.data.task.result.chatRequested), true)
  const stream = await fetch(origin + '/api/agent/tasks/task-stream/chat-stream', { signal: AbortSignal.timeout(5000) })
  assert.match(stream.headers.get('content-type'), /text\/event-stream/)
  const events = createInterface({ input: Readable.fromWeb(stream.body) })
  let sawDraft = false
  let final
  for await (const line of events) {
    if (!line.startsWith('data: ')) continue
    const event = JSON.parse(line.slice(6))
    if (event.chatDraft === '正在生成') {
      assert.equal(event.pending, true)
      assert.equal(event.agentReplies, undefined)
      sawDraft = true
    }
    if (!event.pending) final = event
  }
  assert.equal(sawDraft, true)
  assert.equal(final.chatDraft, '')
  assert.equal(final.agentReplies.at(-1).text, '合成最终答复。')
  assert.equal(task('task-stream').status, 'done')
})
