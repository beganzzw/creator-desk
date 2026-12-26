import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scheduleStore, taskSchedule } from '../ui/publish-schedule.mjs'

const at = '2026-12-03T00:05'
const deadline = Date.parse('2026-12-02T16:05:00Z')
const task = state => ({ workId: 'w', platform: 'youtube', status: 'awaiting_user', result: { schedule: { at, state } } })

test('confirmed changes at the Beijing minute without a catalog refresh', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: deadline - 60000 })
  const item = task('confirmed')
  const store = scheduleStore([item])
  const updates = []
  const stop = store.subscribe(() => updates.push(store.read().byTask.get(item).label))
  const check = (status, label) => {
    const { byTask, byWork } = store.read()
    for (const display of [byTask.get(item), byWork.get('w').get('youtube')]) {
      assert.equal(display.status, status)
      assert.equal(display.label, label)
    }
  }
  check('confirmed', '已预约')
  t.mock.timers.tick(59999)
  check('confirmed', '已预约')
  assert.deepEqual(updates, [])
  t.mock.timers.tick(1)
  check('due', '待核对发布结果')
  t.mock.timers.tick(86400000)
  check('due', '待核对发布结果')
  assert.deepEqual(updates, ['待核对发布结果'])
  assert.equal(item.result.schedule.state, 'confirmed')
  stop()
})

test('unconfirmed schedules remain pending even after the requested time', () => {
  for (const now of [deadline - 1, deadline, deadline + 60000]) {
    assert.equal(taskSchedule(task('requested'), now).label, '待核对预约')
    assert.equal(taskSchedule(task('filled'), now).label, '待你确认预约')
  }
})

test('live receipts, invalid times and inactive tasks do not become due', () => {
  for (const status of ['published', 'listed']) {
    const item = task('confirmed')
    item.result.receipt = { status }
    assert.equal(taskSchedule(item, deadline), null)
  }
  for (const status of ['failed', 'cancelled']) assert.equal(taskSchedule({ ...task('confirmed'), status }, deadline), null)
  const invalid = task('confirmed')
  invalid.result.schedule.at = '2026-02-30T00:05'
  assert.equal(taskSchedule(invalid, deadline), null)
  assert.equal(taskSchedule(task('due'), deadline), null)
})

test('schedule preparation reports only observed progress and prioritizes user blockers', () => {
  for (const [status, patch, label] of [
    ['queued',{},'等待上传'],['running',{pageCheckpoint:{}},'准备上传'],
    ['running',{schedulePhase:'uploading'},'作品上传中'],['running',{schedulePhase:'setting'},'设置平台定时中'],
    ['awaiting_login',{schedulePhase:'uploading'},'待你登录'],
    ['awaiting_login',{sessionVerifiedAt:'2026-12-14 15:32:20',pageCheckpoint:{pageLabel:'p2'}},'待人工核实'],
    ['awaiting_login',{waitReason:'schedule',schedulePhase:'setting'},'待调整定时'],
    ['awaiting_login',{waitReason:'images'},'待核对图片组'],['awaiting_login',{waitReason:'upload'},'待确认上传'],
    ['running',{resumeFromPage:true},'核对原页中'],['queued',{resumeAfterLogin:true},'等待继续原页']
  ]) {
    const item = task('requested')
    item.status = status
    Object.assign(item.result, patch)
    assert.equal(taskSchedule(item,deadline-1).label,label)
  }
  assert.equal(taskSchedule({...task('confirmed'),receiptChecking:true},deadline).label,'正在核对发布结果')
})
