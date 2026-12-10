import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createAgentRunner } from '../agent-runner.mjs'

function makeDb() {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE agent_tasks (
    id TEXT PRIMARY KEY,
    work_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    note TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`)
  return db
}

test('receipt phase exit cleans up leaked receipt space without closing user publishing space', async () => {
  const db = makeDb()
  const now = 1_700_000_000_000
  db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'task-abcd1234', 'work-1', 'xhs', 'prepare', 'awaiting_user', '',
    JSON.stringify({ autoStart: true, taskSpaceId: 55, pageLabel: 'p1', receiptAttempts: 0, receiptNextCheckAt: now - 1000 }),
    '2026-12-07 12:00:00', '2026-12-07 12:00:00',
  )

  const spawned = []
  const cleanups = []
  const runner = createAgentRunner({
    db,
    workspace: process.cwd(),
    address: () => 'http://127.0.0.1:8789',
    now: () => '2026-12-07 12:05:00',
    nowMs: () => now,
    spawnPi: (_cwd, args, opts) => {
      const child = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      spawned.push({ args, env: opts.env, child })
      return child
    },
    cleanupSpaces: (payload) => cleanups.push(payload),
  })

  runner.start()
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].env.CREATOR_DESK_PHASE, 'receipt')
  assert.match(spawned[0].args.at(-1), /receipt task-abcd1234/)
  assert.match(spawned[0].args.at(-1), /space\.finish\(\{ keep: \[\] \}\)/)

  // Simulate receipt child exiting without writing complete (e.g. still pending or leaked tab)
  spawned[0].child.emit('close', 0)
  assert.deepEqual(cleanups, [{ receiptTask: 'task-abcd1234' }])
  assert.equal(cleanups[0].spaceId, undefined)

  runner.stop()
})

test('preparation phase failure hands off recorded space without auto-closing the user publishing space', async () => {
  const db = makeDb()
  db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'task-beef5678', 'work-1', 'douyin', 'prepare', 'queued', '',
    JSON.stringify({ autoStart: true, taskSpaceId: 67, pageLabel: 'p2' }),
    '2026-12-07 12:00:00', '2026-12-07 12:00:00',
  )

  const spawned = []
  const cleanups = []
  const handoffs = []
  const runner = createAgentRunner({
    db,
    workspace: process.cwd(),
    address: () => 'http://127.0.0.1:8789',
    now: () => '2026-12-07 12:05:00',
    spawnPi: (_cwd, args, opts) => {
      const child = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {}
      spawned.push({ args, env: opts.env, child })
      return child
    },
    cleanupSpaces: (payload) => cleanups.push(payload),
    handOffSpace: (payload) => handoffs.push(payload),
  })

  runner.start()
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].env.CREATOR_DESK_PHASE, 'preparation')
  spawned[0].child.emit('close', 1)
  assert.deepEqual(cleanups, [])
  assert.deepEqual(handoffs, [{ spaceId: 67, pageLabel: 'p2' }])
  runner.stop()
})

test('preparation phase timeout kills the child, preserves a resumable page and frees the slot', async () => {
  const db = makeDb()
  db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'task-dead0001', 'work-1', 'wechat', 'prepare', 'queued', '',
    JSON.stringify({ autoStart: true, taskSpaceId: 5, pageLabel: 'p3' }),
    '2026-12-09 09:00:00', '2026-12-09 09:00:00',
  )

  let killed = false
  const handoffs = []
  const runner = createAgentRunner({
    db,
    workspace: process.cwd(),
    address: () => 'http://127.0.0.1:8789',
    now: () => '2026-12-09 09:10:00',
    prepareTimeoutMs: 40,
    spawnPi: () => {
      const child = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {
        killed = true
        setImmediate(() => child.emit('close', null))
      }
      return child
    },
    cleanupSpaces: () => {},
    handOffSpace: (payload) => handoffs.push(payload),
  })

  runner.start()
  await new Promise(resolve => setTimeout(resolve, 120))
  const row = db.prepare('SELECT status, result_json FROM agent_tasks WHERE id = ?').get('task-dead0001')
  assert.equal(killed, true)
  assert.equal(row.status, 'awaiting_login')
  const result = JSON.parse(row.result_json)
  assert.equal(result.interruption, 'timeout')
  assert.equal(result.resumeFromPage, true)
  assert.equal(result.resumeAfterLogin, true)
  assert.match(result.message, /发布准备超时/)
  assert.doesNotMatch(result.message, /已交还|已保存草稿|重新上传/)
  assert.deepEqual(handoffs, [{ spaceId: 5, pageLabel: 'p3' }])
  assert.equal(runner.activeTaskId(), null)
  runner.stop()
})
