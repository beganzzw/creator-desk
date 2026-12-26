import childProcess from 'node:child_process'
import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { inspectList, originalStatus, runRecovery, resultFor } from '../scripts/channels-recovery.mjs'
import { parseRecovery, launchChannelsRecovery } from '../agent/channels-recovery.mjs'

const input = Object.freeze({ taskId: 'task-test', profileId: 'Profile 1', account: '测试', nativeId: 'finder_a',
  spaceId: 5, pageLabel: 'p7', title: '当前标题', body: '第一段\n第二段', topics: '#甲 #乙' })
const user = { name: input.account, nativeId: input.nativeId }
const identity = { ...user, nativeType: 'channels.finder' }
const entry = { id: 5, profileId: input.profileId, ownership: 'agent' }

test('原空间仅按唯一 ID、Profile 和控制权判断', () => {
  assert.equal(originalStatus([], input), 'missing')
  assert.equal(originalStatus([entry], input), 'available')
  for (const ownership of ['user','agentDelegatedToUser']) assert.equal(originalStatus([{ ...entry, ownership }], input), 'delegated')
  for (const rows of [[entry,entry], [{ ...entry, profileId: 'Default' }], null]) assert.equal(originalStatus(rows, input), 'unknown')
  assert.equal(originalStatus([entry], {}), 'unknown')
})

function scan(status, { title = input.title, caption = input.body + '\n' + input.topics, section = '视频' } = {}) {
  const node = innerText => ({ innerText })
  const row = { querySelectorAll(selector) {
    if (selector.includes('.short-title')) return title ? [node(title)] : []
    if (selector.includes('.post-title')) return [node(caption)]
    if (selector.includes('.post-status')) return status ? [node(status)] : []
    return []
  } }
  const document = { querySelector: s => s.includes('.post-feed-item') ? row : null,
    querySelectorAll(s) {
      if (s.endsWith('_current')) return [node(section + '(1)')]
      if (s.includes('.post-feed-item')) return [row]
      if (s.endsWith('__nav')) return [node('草稿箱(1)'),node('发布')]
      return []
    } }
  const location = new URL('https://channels.weixin.qq.com/platform/post/list')
  return JSON.parse(JSON.stringify(runInNewContext(`(${inspectList})(job)`, { document, location, job: { ...input, section } })))
}

test('同一条完整标题、正文和话题，按明确状态归类', () => {
  for (const [label, expected] of [['已发布','published'],['审核中','pending'],['定时发布','pending'],['草稿','draft'],['审核未通过','unknown']]) {
    assert.deepEqual(scan(label), { ready: true, tabs: ['草稿箱(1)'], hits: [expected] })
  }
  assert.deepEqual(scan('', { section: '草稿箱' }).hits, ['draft'])
  assert.deepEqual(scan('').hits, ['unknown'])
})

test('单独正文、截断、相似标题、缺话题或增加文字均不能命中', () => {
  for (const change of [{ title: '' }, { title: input.title + '一' }, { caption: input.body },
    { caption: '第一段… #甲 #乙' }, { caption: input.body + ' #乙 #甲' }, { caption: input.body + ' #甲 #乙 额外' }]) {
    assert.deepEqual(scan('已发布', change).hits, [])
  }
})

function fixture(values, newId = 99) {
  const events = []
  const space = { spaceId: newId, page(label) {
    events.push(label)
    return { async goto(url) { events.push(new URL(url).pathname) }, async evaluate() {
      const v = values.shift()
      if (v instanceof Error || !v) throw Error('private data')
      return v
    } }
  }, async finish(options) { events.push(options) } }
  let created = false
  const runtime = {
    async listTaskSpaces() { return created ? [entry, { ...entry, id: newId }] : [entry] },
    async profiles() { return [{ id: input.profileId }] },
    async taskSpace(name, options) {
      assert.match(name, /^Channels recovery /)
      assert.deepEqual(options, { profileId: input.profileId })
      created = true
      return space
    }
  }
  return { runtime, events }
}

test('登录、身份变化、列表未命中与异常均保守处理，并关闭新空间', async () => {
  const empty = { hits: [], tabs: [] }
  for (const [values, outcome] of [ [['login'],'login'], [[user,'login'],'login'],
    [[{ ...user, name: 'other' }],'mismatch'], [[{ ...user, nativeId: 'other' }],'mismatch'],
    [[user,empty,{ ...user, nativeId: 'other' }],'mismatch'], [[user,empty,user],'unknown'],
    [[user, { ...empty, hits: ['draft','pending'] }, user],'unknown'],
    [[user, { ...empty, hits: ['published'] }, user],'published'], [[user,Error()],'unavailable'] ]) {
    const { runtime, events } = fixture(values)
    const r = await runRecovery(input, runtime)
    assert.equal(r.outcome, outcome)
    assert.equal(r.original, 'available')
    assert.deepEqual(r.coverage, { works: false, drafts: false })
    assert.equal(events[0], 'p1')
    assert.deepEqual(events.at(-1), { keep: [] })
    assert.doesNotMatch(JSON.stringify(r), /other|private data/)
  }
})

test('意外返回原空间时不访问也不关闭', async () => {
  const { runtime, events } = fixture([], 5)
  assert.equal((await runRecovery(input, runtime)).outcome, 'unavailable')
  assert.deepEqual(events, [])
})

test('兼容 Ego stderr，拒绝重复、伪造身份、越权 clear 及诊断泄漏', () => {
  const ok = resultFor(input.profileId, 'pending', 'missing', identity)
  const line = extra => 'CHANNELS_RECOVERY=' + JSON.stringify({ ...ok, ...extra })
  assert.deepEqual(parseRecovery(input, '', line({ detail: 'private', extra: 'private' })), ok)
  assert.equal(parseRecovery(input, line(), line()).outcome, 'unavailable')
  for (const extra of [{ outcome: 'clear' }, { profileId: 'Default' }, { identity: { ...identity, nativeId: 'other' } }]) {
    assert.equal(parseRecovery(input, line(extra)).outcome, 'unavailable')
  }
  assert.throws(() => launchChannelsRecovery({ ...input, profileId: '' }, () => {}), /invalid_input/)
})

test('启动器返回原子进程，按启动时的输入核验回调，终止后不采信残留输出', t => {
  const child = { kill: t.mock.fn() }
  let done
  t.mock.method(childProcess, 'execFile', (_, args, options, deliver) => {
    assert.equal(options.shell, false)
    assert.equal(args[0], 'nodejs')
    const encoded = args[2].match(/\?job=([\w-]+)/)[1]
    assert.deepEqual(JSON.parse(Buffer.from(encoded, 'base64url')), input)
    done = deliver
    return child
  })
  const expected = resultFor(input.profileId, 'published', 'available', identity)
  const line = 'CHANNELS_RECOVERY=' + JSON.stringify(expected)
  const job = { ...input, extra: 'private' }
  let answer
  const proc = launchChannelsRecovery(job, r => { answer = r })
  assert.equal(proc, child)
  job.nativeId = 'changed'
  done(null, '', line)
  assert.deepEqual(answer, expected)
  launchChannelsRecovery(input, r => { answer = r }).kill()
  done(Error('private'), line, '')
  assert.equal(child.kill.mock.callCount(), 1)
  assert.deepEqual(answer, resultFor(input.profileId))
})
