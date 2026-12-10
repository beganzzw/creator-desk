import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { createAgentRunner } from '../agent-runner.mjs'

function fixture(options = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE agent_tasks(id TEXT PRIMARY KEY, work_id TEXT, platform TEXT, mode TEXT, status TEXT, updated_at TEXT, result_json TEXT)')
  const children = [], handoffs = [], cleanups = []
  const runner = createAgentRunner({ db, workspace: tmpdir(), address: () => 'http://127.0.0.1:1',
    now: () => '2025-02-02 12:00:00', prepareTimeoutMs: 2000,
    handOffSpace: value => handoffs.push(value), cleanupSpaces: value => cleanups.push(value),
    spawnPi(_cwd, args, { env }) {
      const child = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => setImmediate(() => child.emit('close', null))
      children.push({ child, args, token: env.CREATOR_DESK_RUN_TOKEN })
      return child
    }, ...options,
  })
  function insert(id, status = 'queued', result = {}, mode = 'prepare') {
    db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, `synthetic-${id}`, 'wechat', mode, status,
      '2025-02-02 11:00:00', JSON.stringify({ autoStart: true, ...result }))
  }
  const row = id => db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(id)
  const result = id => JSON.parse(row(id).result_json)
  return { db, runner, children, handoffs, cleanups, insert, row, result,
    close() { runner.stop(); db.close() } }
}
async function until(check) {
  const deadline = Date.now() + 2000
  while (!check()) {
    if (Date.now() > deadline) assert.fail('Synthetic runner did not reach the expected state')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}
const saved = { taskSpaceId: 908, pageLabel: 'p7', preparationKey: 'synthetic-key', expectedAccount: '合成测试账号',
  preparedMaterials: { title: '合成作品标题', body: '合成正文' } }

test('generic preparation exit preserves its page and snapshots without scheduling another upload', async () => {
  const f = fixture()
  try {
    f.insert('task-aa01', 'queued', saved)
    f.runner.start()
    const first = f.children[0]
    assert.equal(f.runner.owns('task-aa01', first.token), true)
    first.child.emit('close', 1)
    await until(() => f.runner.activeTaskId() === null)
    assert.equal(f.row('task-aa01').status, 'awaiting_login')
    const result = f.result('task-aa01')
    for (const [key, value] of Object.entries(saved)) assert.deepEqual(result[key], value)
    assert.equal(result.resumeFromPage, true)
    assert.equal(result.resumeAfterLogin, true)
    assert.equal(result.interruption, 'exit')
    assert.match(result.message, /后台准备已停止，原页面位置已保留，可继续原页或核对已发/)
    assert.doesNotMatch(result.message, /已交还|已保存草稿|重新派发|重新上传/)
    assert.equal(result.checkpoint, undefined)
    assert.equal(f.runner.owns('task-aa01', first.token), false)
    assert.deepEqual(f.handoffs, [{ spaceId: 908, pageLabel: 'p7' }])
    assert.deepEqual(f.cleanups, [])
    assert.equal(f.children.length, 1)
  } finally { f.close() }
})

test('generic preparation timeout revokes before killing and late exits cannot affect the next slot', async () => {
  const f = fixture({ prepareTimeoutMs: 30 })
  try {
    f.insert('task-aa02', 'queued', saved)
    f.insert('task-aa03')
    f.runner.start()
    const first = f.children[0]
    let revokedAtKill = false
    first.child.kill = () => {
      revokedAtKill = !f.runner.owns('task-aa02', first.token)
      setImmediate(() => first.child.emit('close', null))
    }
    await until(() => f.children.length === 2)
    assert.equal(revokedAtKill, true)
    assert.equal(f.row('task-aa02').status, 'awaiting_login')
    assert.equal(f.result('task-aa02').interruption, 'timeout')
    assert.equal(f.runner.activeTaskId(), 'task-aa03')
    const snapshot = f.row('task-aa02').result_json
    first.child.emit('close', 0)
    assert.equal(f.row('task-aa02').result_json, snapshot)
    assert.equal(f.runner.activeTaskId(), 'task-aa03')
    assert.equal(f.runner.owns('task-aa03', first.token), false)
  } finally { f.close() }
})

test('restart parks generic saved pages, classifies missing pages and leaves ended tasks alone', () => {
  const f = fixture()
  try {
    f.insert('task-aa04', 'running', saved)
    f.insert('task-aa05', 'running', { ...saved, taskSpaceId: '908' })
    f.insert('task-aa06', 'running', { ...saved, pageLabel: 'p7-extra' })
    f.insert('task-aa07', 'cancelled', saved)
    f.insert('task-aa08', 'done', saved)
    f.runner.start()
    assert.equal(f.children.length, 0)
    assert.equal(f.row('task-aa04').status, 'awaiting_login')
    assert.equal(f.result('task-aa04').interruption, 'restart')
    assert.equal(f.result('task-aa04').resumeFromPage, true)
    assert.equal(f.result('task-aa04').resumeAfterLogin, true)
    for (const id of ['task-aa05', 'task-aa06']) {
      assert.equal(f.row(id).status, 'failed')
      assert.equal(f.result(id).interruption, 'restart')
      assert.match(f.result(id).message, /无法自动恢复，请先核查平台状态/)
      assert.doesNotMatch(f.result(id).message, /已交还|已保存草稿|重新派发|重新上传/)
      assert.equal(f.result(id).resumeFromPage, undefined)
    }
    assert.equal(f.row('task-aa07').status, 'cancelled')
    assert.equal(f.row('task-aa08').status, 'done')
    assert.deepEqual(f.handoffs, [{ spaceId: 908, pageLabel: 'p7' }])
  } finally { f.close() }
})

test('checkpoint restart keeps its existing checkpoint resume semantics', () => {
  const f = fixture()
  try {
    const checkpoint = { taskSpaceId: 909, pageLabel: 'p8', channelId: 'UC0000000000000000000000', videoId: 'AbCdEfGhIjK' }
    f.insert('task-aa09', 'running', { ...saved, taskSpaceId: 909, pageLabel: 'p8', checkpoint })
    f.runner.start()
    assert.equal(f.children.length, 1)
    assert.equal(f.row('task-aa09').status, 'running')
    assert.deepEqual(f.result('task-aa09').checkpoint, checkpoint)
    assert.equal(f.result('task-aa09').resumeFromCheckpoint, true)
    assert.equal(f.result('task-aa09').resumeFromPage, undefined)
  } finally { f.close() }
})

test('a content failure already written by the agent is not promoted by its subsequent exit', () => {
  const f = fixture()
  try {
    f.insert('task-aa10', 'queued', saved)
    f.runner.start()
    const failure = { ...f.result('task-aa10'), interruption: 'content_failure', message: '合成标题校验未通过' }
    f.db.prepare("UPDATE agent_tasks SET status = 'failed', result_json = ? WHERE id = ?").run(JSON.stringify(failure), 'task-aa10')
    f.children[0].child.emit('close', 1)
    assert.equal(f.row('task-aa10').status, 'failed')
    assert.deepEqual(f.result('task-aa10'), failure)
    assert.equal(f.handoffs.length, 0)
  } finally { f.close() }
})
