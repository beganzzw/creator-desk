import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createAgentRunner } from '../agent-runner.mjs'

const at = '2031-02-03T08:00'
const target = Date.parse('2031-02-03T00:00Z')
const schedule = { at, state: 'filled', readback: at }
function fixture(t, status, extra = {}, options = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE agent_tasks(id TEXT PRIMARY KEY, work_id TEXT, platform TEXT, mode TEXT, status TEXT, updated_at TEXT, result_json TEXT)')
  db.prepare("INSERT INTO agent_tasks VALUES ('task-abc','w','douyin','prepare',?,NULL,?)").run(status,
    JSON.stringify({ autoStart: true, schedule, receiptAttempts: 3, receiptNextCheckAt: 0, ...extra }))
  const state = { time: target - 3600000, children: [], reads: 0, commits: 0 }
  const runner = createAgentRunner({ db, workspace: process.cwd(), address: () => 'http://localhost', now: () => 'now', nowMs: () => state.time,
    cleanupSpaces() {}, handOffSpace() {}, commitReceipt() { state.commits++ },
    readDouyin(task, address, cb) { state.reads++; state.finishRead = cb },
    spawnPi(cwd, args) {
      const child = Object.assign(new EventEmitter(), { args, stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} })
      state.children.push(child)
      return child
    }, ...options })
  t.after(() => { runner.stop(); db.close() })
  return Object.assign(state, { runner, db, row() { return db.prepare('SELECT * FROM agent_tasks').get() }, result() { return JSON.parse(this.row().result_json) } })
}

test('expiry before launch and during asynchronous account checks blocks preparation', t => {
  const requested = { at, state: 'requested' }
  const f = fixture(t, 'queued', { schedule: requested, firstUploadRequest: true })
  f.time = target
  f.runner.start()
  assert.equal(f.result().firstUploadAttempted, undefined)
  let verified
  const g = fixture(t, 'queued', { schedule: requested, botBinding: { channelId: 'channel' } }, { verifyYoutubeAccount(cb) { verified = cb } })
  g.runner.start()
  g.time = target + 1
  verified({ channelId: 'channel' })
  for (const x of [f, g]) {
    assert.equal(x.children.length, 0)
    assert.equal(x.row().status, 'awaiting_login')
    assert.equal(x.result().waitReason, 'schedule')
  }
})

test('preparation and chat distinguish scheduled acceptance from public release', t => {
  const f = fixture(t, 'queued', { schedule: { at, state: 'requested' } })
  f.runner.start()
  const prompt = f.children[0].args.at(-1)
  for (const text of ['--schedule-readback', '--reason schedule', '--account', '时区', at]) assert.ok(prompt.includes(text))
  const confirmed = { ...schedule, state: 'confirmed', confirmedAt: 'test-time' }
  const g = fixture(t, 'awaiting_user', { schedule: { ...confirmed, evidence: 'omit' }, chatRequested: { text: '发了吗' } })
  g.runner.start()
  const chat = g.children[0].stdin.read().toString()
  assert.ok(chat.includes(JSON.stringify(confirmed)))
  assert.match(chat, /三者都不代表已发布/)
})

test('early Pi proof preserves the server message, attempts and target even after process failure', t => {
  const f = fixture(t, 'awaiting_user')
  f.runner.start()
  assert.equal(f.reads, 0)
  const child = f.children[0]
  assert.match(child.args.at(-1), /confirm-schedule/)
  assert.doesNotMatch(child.args.at(-1), /complete task-abc/)
  f.db.prepare("UPDATE agent_tasks SET result_json=json_set(result_json,'$.schedule.state','confirmed','$.message','accepted','$.receiptNextCheckAt',?,'$.receiptAttempts',0)").run(target)
  child.emit('close', 1)
  const saved = f.result()
  assert.equal(saved.message, 'accepted')
  assert.equal(saved.receiptAttempts, 0)
  assert.equal(saved.receiptNextCheckAt, target)
  assert.equal(saved.receiptChecks.at(-1).outcome, 'confirmed')
  assert.equal(f.row().status, 'awaiting_user')
})

test('inconclusive pre-check reserves the target, then rejects a queued native receipt', t => {
  const f = fixture(t, 'awaiting_user')
  f.runner.start()
  assert.equal(f.result().receiptNextCheckAt, target)
  f.children[0].emit('close', 0)
  assert.equal(f.result().receiptAttempts, 3)
  assert.equal(f.result().receiptNextCheckAt, target)
  f.time = target
  f.runner.start()
  assert.equal(f.reads, 1)
  f.finishRead({ receipt: { status: 'queued' } })
  assert.equal(f.commits, 0)
  assert.equal(f.result().receiptAttempts, 4)
  assert.equal(f.row().status, 'awaiting_user')
})

test('a short lead time caps initialization and unrelated dates do not change routing', t => {
  const f = fixture(t, 'awaiting_user', { receiptNextCheckAt: null })
  f.time = target - 1
  f.runner.start()
  assert.equal(f.result().receiptNextCheckAt, target)
  for (const value of [undefined, { at, state: 'planned' }, { at: '2031-02-30T12:00', state: 'filled' }]) {
    const g = fixture(t, 'awaiting_user', { schedule: value, scheduledAt: at })
    g.runner.start()
    assert.equal(g.reads, 1)
  }
})

const roots = ['../skills']
if (existsSync(resolve(import.meta.dirname, '../../.pi/skills/creator-desk-agent'))) roots.push('../../.pi/skills')
for (const root of roots) test(`CLI request bodies and validation in ${root}`, async t => {
  const requests = []
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      assert.equal(req.url, '/api/agent/tasks/task-abc')
      assert.equal(req.headers['x-desk-run'], undefined)
      return res.end(JSON.stringify({ task: { id: 'task-abc', platform: 'douyin', status: 'running',
        result: { schedule: { state: 'requested', at } },
        details: { assets: [{ role: 'video', path: import.meta.filename }], materials: { title: '合成定时样片' } } } }))
    }
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url, body: JSON.parse(body), token: req.headers['x-desk-run'] })
    res.end('{"task":{}}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const id = 'task-abc'
  const cli = resolve(import.meta.dirname, root, 'creator-desk-agent/scripts/desk_queue.mjs')
  const run = (phase, cmd, ...flags) => promisify(execFile)(process.execPath, [cli, cmd, id, ...flags], { env: { ...process.env,
    CREATOR_DESK_TASK: id, CREATOR_DESK_PHASE: phase, CREATOR_DESK_RUN_TOKEN: 'test', CREATOR_DESK_URL: `http://127.0.0.1:${server.address().port}` } })
  const page = ['--space', '11', '--page', 'p1', '--message', 'paused']
  await run('preparation', 'await-login', ...page, '--reason', 'schedule')
  await run('preparation', 'await-user', '--schedule-readback', at, '--account', 'A')
  const proof = ['--at', at, '--account', 'A', '--evidence', 'record']
  const channel = 'UC' + 'a'.repeat(22)
  await assert.rejects(run('receipt', 'confirm-schedule', ...proof, '--native-type', 'youtube.channel', '--native-id', '123', '--profile-id', 'P'), /--native-type/)
  await run('receipt', 'confirm-schedule', ...proof, '--native-type', 'youtube.channel', '--native-id', channel, '--profile-id', 'P', '--video-id', 'V', '--channel-id', channel)
  await assert.rejects(run('preparation', 'await-login', ...page, '--reason', 'bad'))
  await assert.rejects(run('preparation', 'await-user', '--schedule-readback', '2031-02-30T08:00'))
  await assert.rejects(run('preparation', 'confirm-schedule', ...proof))
  await assert.rejects(run('receipt', 'confirm-schedule', ...proof, '--native-id', 'N'))
  await assert.rejects(run('receipt', 'confirm-schedule', ...proof, '--channel-id', 'C'))
  assert.equal(requests.length, 3)
  assert.ok(requests.every(r => r.path === '/api/agent/tasks/update' && r.token === 'test'))
  assert.equal(requests[0].body.waitReason, 'schedule')
  assert.equal(requests[1].body.scheduleAccount, 'A')
  assert.equal(requests[1].body.scheduleReadback, at)
  assert.deepEqual(requests[2].body, { id, status: 'awaiting_user', scheduleConfirmation: { at, account: 'A', evidence: 'record',
    accountIdentity: { nativeType: 'youtube.channel', nativeId: channel, profileId: 'P' }, videoId: 'V', channelId: channel } })
})
