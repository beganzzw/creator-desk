import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { createAgentRunner } from '../agent-runner.mjs'

function fixture(options = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE agent_tasks(id TEXT PRIMARY KEY, work_id TEXT, platform TEXT, mode TEXT, status TEXT, updated_at TEXT, result_json TEXT)')
  const children = []
  const runner = createAgentRunner({ db, workspace: tmpdir(), address: () => 'http://127.0.0.1:8789', now: () => '2026-12-10 12:00:00',
    cleanupSpaces() {}, handOffSpace() {}, receiptTimeoutMs: 2000,
    spawnPi(_cwd, _args, { env }) {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.kill = () => setImmediate(() => child.emit('close', 0))
      children.push({ child, token: env.CREATOR_DESK_RUN_TOKEN })
      return child
    }, ...options,
  })
  const insert = (id = 'task-abc', platform = 'channels') => db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'work', platform, 'prepare', 'awaiting_user', '2026-12-10 11:00:00', JSON.stringify({ autoStart: true, receiptAttempts: 0, receiptNextCheckAt: 0 }))
  const result = (id = 'task-abc') => JSON.parse(db.prepare('SELECT result_json FROM agent_tasks WHERE id = ?').get(id).result_json)
  return { db, runner, children, insert, result, close() { runner.stop(); db.close() } }
}
async function until(check) {
  const end = Date.now() + 1500
  while (!check()) {
    if (Date.now() > end) assert.fail('核对状态未在时限内更新')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('the assistant answer is kept for the session while secrets are hidden', async () => {
  const f = fixture()
  try {
    f.insert(); f.runner.start()
    const { child, token } = f.children[0]
    child.stdout.write('private-fixture-cookie\n```text\nDESK_RECEIPT_OUTCOME=not_found\n```\n这次未找到唯一作品。\n')
    child.emit('close', 0)
    await until(() => f.runner.activeTaskId() === null)
    const saved = f.result()
    assert.match(saved.message, /未找到/)
    assert.equal(saved.receiptChecks.at(-1).outcome, 'not_found')
    assert.equal(saved.receiptChecks.at(-1).reader, 'pi')
    assert.ok(!JSON.stringify(saved).includes('private-fixture-cookie'))
    assert.ok(!JSON.stringify(saved).includes(token))
    assert.equal(saved.agentReplies.length, 1)
    assert.equal(saved.agentReplies[0].phase, 'receipt')
    assert.match(saved.agentReplies[0].text, /这次未找到唯一作品/)
    assert.doesNotMatch(saved.agentReplies[0].text, /DESK_RECEIPT_OUTCOME/)
  } finally { f.close() }
})

test('conflicting outcome markers do not invent a login failure', async () => {
  const f = fixture()
  try {
    f.insert(); f.runner.start()
    const { child } = f.children[0]
    child.stdout.write('DESK_RECEIPT_OUTCOME=login\nDESK_RECEIPT_OUTCOME=ambiguous\n')
    child.emit('close', 0)
    await until(() => f.runner.activeTaskId() === null)
    assert.equal(f.result().receiptChecks.at(-1).outcome, 'no_result')
    assert.doesNotMatch(f.result().message, /请先登录/)
  } finally { f.close() }
})

test('a cancelled native read cannot write a receipt or diagnostic after the next task takes the slot', async () => {
  let callback, commits = 0
  const f = fixture({ readPublished(_task, _address, done) { callback = done; return { kill() {} } }, commitReceipt() { commits++ } })
  try {
    f.insert('task-abc', 'xhs'); f.insert('task-def', 'channels'); f.runner.start()
    f.db.prepare("UPDATE agent_tasks SET status='cancelled' WHERE id='task-abc'").run()
    f.runner.cancel('task-abc')
    callback({ receipt: { status: 'published' } })
    await until(() => f.runner.checkingReceipt('task-def'))
    callback({ receipt: { status: 'published' } })
    assert.equal(commits, 0)
    assert.equal(f.result().receiptChecks, undefined)
    assert.equal(f.runner.activeTaskId(), 'task-def')
  } finally { f.close() }
})

test('native recovery timeouts free the slot and reject late receipts after another task starts', async () => {
  let callback, commits = 0
  const f = fixture({ concurrency:1, receiptTimeoutMs: 30,
    readPublished(_task, _address, done) { callback = done; return { kill() { setImmediate(() => done(null)) } } },
    commitReceipt() { commits++ },
  })
  try {
    f.insert('task-abc', 'wechat')
    f.db.prepare("UPDATE agent_tasks SET result_json = json_set(result_json, '$.receiptRecovery', json('true'), '$.manualPublished', json('true'), '$.receiptMaterials', json(?)) WHERE id = ?")
      .run(JSON.stringify({ title: '合成已发作品', body: '合成核对正文' }), 'task-abc')
    f.insert('task-def', 'channels')
    f.runner.start()
    await until(() => f.runner.checkingReceipt('task-def'))
    const saved = f.result()
    callback({ receipt: { status: 'published', account: '合成账号' } })
    assert.equal(commits, 0)
    assert.deepEqual(f.result(), saved)
    assert.equal(f.runner.activeTaskId(), 'task-def')
    assert.equal(saved.receiptRecovery, true)
    assert.equal(saved.manualPublished, true)
    assert.deepEqual(saved.receiptMaterials, { title: '合成已发作品', body: '合成核对正文' })
    assert.equal(saved.receiptChecks.at(-1).outcome, 'timeout')
    assert.equal(saved.receiptChecks.at(-1).reader, 'native-wechat')
    assert.match(saved.message, /核对超时/)
  } finally { f.close() }
})


test('legacy Douyin receipt uses the native reader and pauses automatic checks for a missing target', async () => {
  let calls = 0
  const f = fixture({
    readDouyin(_task, _address, done) {
      calls++
      setImmediate(() => done({ outcome: 'unavailable', reason: 'target_account_missing' }))
      return { kill() {} }
    },
    commitReceipt() { assert.fail('missing target must not write a receipt') },
  })
  try {
    f.insert('task-abc', 'douyin')
    f.runner.start()
    await until(() => f.result().receiptNextCheckAt === -1)
    assert.equal(f.result().receiptChecks.at(-1).reader, 'native-douyin')
    assert.equal(f.result().receiptChecks.at(-1).reason, 'target_account_missing')
    assert.match(f.result().message, /缺少可核实的目标账号/)
    f.runner.schedule()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls, 1)
    assert.equal(f.children.length, 0)
    f.db.prepare("UPDATE agent_tasks SET result_json=json_set(result_json,'$.receiptImmediate',1,'$.receiptNextCheckAt',0) WHERE id='task-abc'").run()
    f.runner.schedule()
    await until(() => calls === 2 && f.result().receiptNextCheckAt === -1)
  } finally { f.close() }
})
