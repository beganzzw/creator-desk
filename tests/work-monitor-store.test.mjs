import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createMonitorStore } from '../work-monitor-store.mjs'

const at = i => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()
const key = 'work:1/platform'
const empty = { flags: [], checkedAt: '', observedAt: '', error: '', evidence: '', history: [] }
function setup(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, store: createMonitorStore(db) }
}

test('首次检查失败没有观测，首次正常只进历史', t => {
  const { store } = setup(t)
  assert.deepEqual(store.get(key), empty)
  store.fail(key, new Error('超时'), at(0))
  assert.deepEqual(store.get(key), { ...empty, checkedAt: at(0), error: '超时' })
  store.record(key, { flags: [], evidence: '已发布', clear: false }, at(1))
  store.record(key, { flags: [], evidence: '正常', clear: true }, at(2))
  assert.deepEqual(store.get(key), { ...empty, checkedAt: at(2), observedAt: at(2), evidence: '正常',
    history: [{ at: at(1), flags: [], evidence: '已发布' }] })
  assert.deepEqual(store.notices(key), [])
})

test('异常按集合去重，失败和普通已发布保留有效异常，明确恢复才通知', t => {
  const { db, store } = setup(t)
  const flags = ['violation', 'limited']
  const first = { at: at(1), flags, evidence: '违规限流' }
  store.record(key, { flags: ['limited', 'violation', 'limited'], evidence: first.evidence, clear: false }, at(1))
  store.record(key, { flags, evidence: '仍限流', clear: false }, at(2))
  store.fail(key, '登录失效', at(3))
  const state = { flags, observedAt: at(2), evidence: '仍限流', history: [first] }
  assert.deepEqual(store.get(key), { ...state, checkedAt: at(3), error: '登录失效' })
  store.record(key, { flags: [], evidence: '已发布', clear: false }, at(4))
  assert.deepEqual(store.get(key), { ...state, checkedAt: at(4), error: '' })
  assert.deepEqual(store.notices(key), [first])
  store.record(key, { flags: [], evidence: '恢复', clear: true }, at(5))
  const reopened = createMonitorStore(db)
  const history = [{ at: at(5), flags: [], evidence: '恢复' }, first]
  assert.deepEqual(reopened.get(key), { ...empty, checkedAt: at(5), observedAt: at(5), evidence: '恢复', history })
  assert.deepEqual(reopened.notices(key), history)
})

test('不同作品隔离，保留全部变化，消息只取最新十条', t => {
  const { store } = setup(t)
  const history = []
  for (let i = 0; i < 16; i++) {
    const flags = i ? [['removed'], ['private'], ['deleted']][i % 3] : []
    const evidence = String(i)
    store.record(key, { flags, evidence, clear: false }, at(i))
    history.unshift({ at: at(i), flags, evidence })
  }
  store.record('other', { flags: ['limited'], evidence: '限流', clear: false }, at(17))
  assert.deepEqual(store.get(key).history, history)
  assert.deepEqual(store.notices(key), history.slice(0, 10))
  assert.deepEqual(store.notices('other'), [{ at: at(17), flags: ['limited'], evidence: '限流' }])
})

test('历史写入失败时一起回滚当前状态', t => {
  const { db, store } = setup(t)
  db.exec(`CREATE TRIGGER reject_event BEFORE INSERT ON work_monitor_history BEGIN SELECT RAISE(ABORT, 'blocked'); END`)
  assert.throws(() => store.record(key, { flags: ['removed'], evidence: '下架', clear: false }, at(1)), /blocked/)
  assert.deepEqual(store.get(key), empty)
})
