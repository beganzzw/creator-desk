import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { createAgentRunner } from '../agent-runner.mjs'
const binding = { version: 1, id: 'synthetic-account', platform: 'douyin', account: '合成账号', profileId: 'synthetic-b', profileName: '合成环境', nativeType: 'douyin.uid', nativeId: '9007199254740993001', displayName: '合成账号', verifiedAt: '2025-01-02 12:00:00', revision: 1 }
function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE agent_tasks(id TEXT PRIMARY KEY, work_id TEXT, platform TEXT, mode TEXT, status TEXT, updated_at TEXT, result_json TEXT)')
  const probes = [], children = [], cleanups = []
  const runner = createAgentRunner({ db, workspace: tmpdir(), address: () => 'http://127.0.0.1:1', now: () => '2025-01-02 12:00:00',
    prepareTimeoutMs: 2000, cleanupSpaces: value => cleanups.push(value), handOffSpace() {},
    verifySession(input, done) { probes.push({ input, done }); return { kill() {} } },
    spawnPi(_cwd, args) { const child = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => setImmediate(() => child.emit('close', 0)); children.push({ child, args }); return child },
  })
  const insert = (id, fields = {}) => db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id, 'douyin', 'prepare', 'queued', '2025-01-02 11:00:00', JSON.stringify({ autoStart: true, accountProtocol: 1, accountBinding: binding, ...fields }))
  const row = id => db.prepare('SELECT * FROM agent_tasks WHERE id=?').get(id)
  return { db, probes, children, cleanups, runner, insert, row, close() { runner.stop(); db.close() } }
}
const ok = (spaceId = 901) => ({ status: 'ok', profileId: binding.profileId, taskSpaceId: spaceId, pageLabel: 'p1', identity: { nativeType: binding.nativeType, nativeId: binding.nativeId, name: binding.displayName } })
async function until(check) { const end = Date.now() + 1000; while (!check()) { if (Date.now() > end) assert.fail('Synthetic runner state missing'); await new Promise(resolve => setTimeout(resolve, 5)) } }

test('preparation starts Pi only after frozen Profile and native ID verification; new handoff order is explicit', () => {
  const f = fixture()
  try {
    f.insert('task-aa01'); f.runner.start()
    assert.equal(f.children.length, 0)
    assert.equal(f.probes[0].input.profileId, binding.profileId)
    f.probes[0].done(ok())
    assert.equal(f.children.length, 1)
    assert.equal(JSON.parse(f.row('task-aa01').result_json).taskSpaceId, 901)
    assert.match(f.children[0].args.join('\n'), /不要提前 handOff/)
    assert.match(f.children[0].args.join('\n'), /checkpoint-page/)
  } finally { f.close() }
})

test('a wrong native identity preserves the verified execution location without starting Pi', () => {
  const f = fixture()
  try {
    f.insert('task-aa02'); f.runner.start()
    f.probes[0].done({ ...ok(), status: 'error', identity: undefined, reason: 'account_mismatch' })
    assert.equal(f.children.length, 0)
    assert.equal(f.row('task-aa02').status, 'awaiting_login')
    assert.equal(JSON.parse(f.row('task-aa02').result_json).taskSpaceId, 901)
    assert.match(JSON.parse(f.row('task-aa02').result_json).message, /实际账号与任务绑定账号不一致/)
    assert.equal(f.cleanups.length, 0)
  } finally { f.close() }
})

test('cancelled preflight cleans both its namespace and a late returned space, without overwriting the next task', async () => {
  const f = fixture()
  try {
    f.insert('task-aa03'); f.insert('task-aa04'); f.runner.start()
    f.db.prepare("UPDATE agent_tasks SET status='cancelled' WHERE id='task-aa03'").run()
    f.runner.cancel('task-aa03')
    f.probes[0].done(ok())
    await until(() => f.probes.length === 2)
    assert.equal(f.row('task-aa03').status, 'cancelled')
    assert.equal(JSON.parse(f.row('task-aa03').result_json).taskSpaceId, undefined)
    assert.ok(f.cleanups.some(value => value.preparationTask === 'task-aa03' && value.profileId === binding.profileId))
    assert.ok(f.cleanups.some(value => value.spaceId === 901 && value.profileId === binding.profileId))
    const next = f.row('task-aa04').result_json
    f.probes[0].done(ok())
    assert.equal(f.runner.activeTaskId(), 'task-aa04')
    assert.equal(f.row('task-aa04').result_json, next)
    assert.equal(f.children.length, 0)
  } finally { f.close() }
})

test('unknown binding protocol does not start a browser or Pi', () => {
  const f = fixture()
  try {
    f.insert('task-aa05', { accountProtocol: 2 }); f.runner.start()
    assert.equal(f.probes.length, 0)
    assert.equal(f.children.length, 0)
    assert.equal(f.row('task-aa05').status, 'failed')
  } finally { f.close() }
})
