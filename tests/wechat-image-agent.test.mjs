import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { PassThrough } from 'node:stream'
import { createAgentRunner } from '../agent-runner.mjs'

const binding = { version: 1, revision: 1, platform: 'wechat', account: '测试', id: 'b', displayName: '测试', profileId: 'env', profileName: 'test', verifiedAt: '2026-01-01', nativeType: 'wechat.original', nativeId: 'gh_test' }
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-image-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function run(t, change = () => {}, status = 'queued', platform = 'wechat') {
  const workspace = temporary(t)
  const images = [1, 2].map(order => {
    const name = `0${order}.png`
    writeFileSync(join(workspace, name), name)
    return { order, name, sha256: createHash('sha256').update(name).digest('hex'), width: 1080, height: 1440, href: `/asset/${order}` }
  })
  const imageSet = { images, materialKey: 'key', title: '同名', body: '第一段\n\n第二段' }
  const saved = { autoStart: true, accountBinding: binding, contentType: 'image_set', imageSet, receiptNextCheckAt: 0 }
  const details = { materialKey: 'key', contentType: 'image_set', materials: { title: imageSet.title, body: imageSet.body }, images: images.map(i => ({ ...i, path: join(workspace, i.name) })) }
  details.platform = { id: platform.split('__')[0] }
  change(saved, details)
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE agent_tasks(id TEXT PRIMARY KEY, work_id TEXT, platform TEXT, mode TEXT, status TEXT, updated_at TEXT, result_json TEXT)')
  db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?)').run('task-abc', 'work', platform, 'prepare', status, '', JSON.stringify(saved))
  const calls = []
  const runner = createAgentRunner({ db, workspace, now: () => '2026-01-01', address: () => 'http://127.0.0.1:1',
    publishDetails(...args) { calls.push(['details', ...args]); return details },
    verifySession(input, done) { calls.push(['session', input]); done({ status: 'ok', identity: input.expected, profileId: 'env', taskSpaceId: 7, pageLabel: 'p1' }) },
    readPublished() { calls.push(['video']) }, commitReceipt() {}, cleanupSpaces() {}, handOffSpace() {},
    spawnPi(_cwd, args) {
      calls.push(['pi', args.slice(-3).join('\n')])
      return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} })
    },
  })
  t.after(() => { runner.stop(); db.close() })
  runner.start()
  const row = db.prepare('SELECT * FROM agent_tasks').get()
  return { calls, saved, status: row.status, result: JSON.parse(row.result_json), prompt: calls.find(c => c[0] === 'pi')?.[1] }
}

function article(saved, details) {
  saved.contentType = details.contentType = 'article'
  saved.imageSet.images = details.images = []
}

for (const status of ['queued', 'awaiting_user']) {
  test(`logical WeChat image keys retain the native scripts (${status})`, t => {
    const { calls, prompt } = run(t, undefined, status, 'wechat__image_set')
    assert.equal(calls.find(([kind]) => kind === 'session')[1].platform, 'wechat')
    assert.match(prompt, status === 'queued' ? /wechat-image-editor/ : /wechat-image-receipt/)
  })
  test(`scheduled article without images uses the article protocol (${status})`, t => {
    const { calls, prompt } = run(t, (s, d) => {
      article(s, d)
      s.schedule = { at: '2099-01-01T10:00', state: status === 'queued' ? 'requested' : 'filled' }
    }, status, 'wechat__article')
    assert.match(prompt, /wechat\.article/)
    assert.match(prompt, status === 'queued' ? /--schedule-readback 2099-01-01T10:00/ : /confirm-schedule task-abc/)
    assert.doesNotMatch(prompt, /wechat-image-|YouTube|成片/)
    assert.equal(calls.find(([kind]) => kind === 'session')[1].platform, 'wechat')
  })
  test(`XHS images use the base identity and logical content route (${status})`, t => {
    const { calls, prompt } = run(t, s => {
      s.accountBinding = { ...binding, platform: 'xhs', nativeType: 'xhs.user', nativeId: 'a'.repeat(24) }
    }, status, 'xhs__image_set')
    assert.equal(calls.find(([kind]) => kind === 'session')[1].platform, 'xhs')
    assert.match(prompt, /xhs__image_set/)
    assert.match(prompt, status === 'queued' ? /--image-readback/ : /--image-proof/)
    assert.ok(!calls.some(([kind]) => kind === 'video'))
  })
}

test('scheduled WeChat images check acceptance before collecting public proof', t => {
  const { prompt } = run(t, s => { s.schedule = { at: '2099-01-01T10:00', state: 'filled' } }, 'awaiting_user', 'wechat__image_set')
  assert.match(prompt, /confirm-schedule task-abc/)
  assert.doesNotMatch(prompt, /collectImageProofFromPages|--image-proof|YouTube/)
})

test('inconsistent logical keys cannot fall back to video readers', t => {
  for (const change of [s => { delete s.contentType; delete s.imageSet }, () => {}]) {
    assert.deepEqual(run(t, change, 'awaiting_user', 'wechat__article').calls, [])
  }
  assert.equal(run(t, article, 'queued', 'wechat__image_set').status, 'failed')
})

test('first preparation passes the queued snapshot and only the image protocol', t => {
  const { calls, saved, prompt } = run(t)
  assert.deepEqual(calls[0], ['details', 'work', 'wechat', undefined, saved])
  assert.equal(calls[1][1].profileId, 'env')
  for (const word of ['wechat-image-editor.mjs', 'checkpoint-page', '--image-readback', '--reason images']) assert.ok(prompt.includes(word))
  assert.doesNotMatch(prompt, /成片|--reason upload|YouTube/)
})
test('image recovery never repeats file selection', t => {
  const { prompt, calls } = run(t, s => Object.assign(s, { resumeAfterLogin: true, taskSpaceId: 7, pageLabel: 'p1', pageCheckpoint: { taskSpaceId: 7, pageLabel: 'p1' } }))
  assert.equal(calls[1][1].resume, true)
  assert.match(prompt, /禁止再次选文件/)
  assert.doesNotMatch(prompt, /checkpoint-page|成片/)
})
for (const [label, change] of Object.entries({
  binding: s => delete s.accountBinding, fingerprint: (_, d) => { d.materialKey = 'other' },
  resume: s => Object.assign(s, { resumeAfterLogin: true, preparationKey: 'old' }),
  missing: (_, d) => rmSync(d.images[0].path), replacement: (_, d) => writeFileSync(d.images[0].path, 'changed'),
  order: (_, d) => d.images.reverse(), body: (_, d) => { d.materials.body += '!' },
  fallback: (_, d) => { d.contentType = 'video' }, snapshot: s => delete s.imageSet,
})) test(`block before opening the browser: ${label}`, t => {
  const { status, calls } = run(t, change)
  assert.equal(status, 'failed')
  assert.deepEqual(calls.map(c => c[0]), ['details'])
})
test('image receipt skips generic published reader even when local originals are gone', t => {
  const { calls, prompt } = run(t, (_, d) => rmSync(d.images[0].path), 'awaiting_user')
  assert.deepEqual(calls.map(c => c[0]), ['session', 'pi'])
  assert.equal(calls[0][1].action, 'inspect')
  assert.match(prompt, /wechat-image-receipt.mjs/)
  assert.match(prompt, /--image-proof/)
  assert.doesNotMatch(prompt, /listed|checkpoint-page|--image-readback/)
})
test('unbound image receipt stays pending without fallback', t => {
  const { calls, status } = run(t, s => delete s.accountBinding, 'awaiting_user')
  assert.deepEqual(calls, [])
  assert.equal(status, 'awaiting_user')
})
test('historical wechat videos retain both routes', t => {
  function video(s, d) { delete s.contentType; delete s.imageSet; d.contentType = 'video' }
  assert.match(run(t, video).prompt, /成片/)
  assert.deepEqual(run(t, video, 'awaiting_user').calls, [['video']])
})

test('CLI posts the image envelopes and rejects invalid or cross-phase files locally', async t => {
  const dir = temporary(t), file = join(dir, '回读 文件.json'), bodies = []
  const imageReadback = { materialKey: 'k', title: '标题', body: '正文\n\n二', orderedHashes: ['b'.repeat(64), 'a'.repeat(64)], declaration: '已声明', platformWorkId: '123:1' }
  const images = imageReadback.orderedHashes.map((sha256, i) => ({ order: i + 1, sha256, path: join(dir, `${i}.png`) }))
  for (const image of images) writeFileSync(image.path, image.sha256)
  const task = { id: 'task-abc', platform: 'wechat__image_set', status: 'running',
    result: { accountBinding: binding, contentType: 'image_set', imageSet: { ...imageReadback, images } },
    details: { materialKey: 'k', contentType: 'image_set', materials: imageReadback, images } }
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      assert.equal(req.url, '/api/agent/tasks/task-abc')
      assert.equal(req.headers['x-desk-run'], undefined)
      return res.end(JSON.stringify({ task }))
    }
    let body = ''
    for await (const chunk of req) body += chunk
    bodies.push([req.url, req.headers['x-desk-run'], JSON.parse(body)])
    res.end('{"task":{}}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const cli = fileURLToPath(new URL('../skills/creator-desk-agent/scripts/desk_queue.mjs', import.meta.url))
  const invoke = (phase, command, ...args) => promisify(execFile)(process.execPath, [cli, command, 'task-abc', ...args], { env: { ...process.env,
    CREATOR_DESK_TASK: 'task-abc', CREATOR_DESK_URL: `http://127.0.0.1:${server.address().port}`, CREATOR_DESK_PHASE: phase, CREATOR_DESK_RUN_TOKEN: 'test' } })
  writeFileSync(file, '\uFEFF' + JSON.stringify({ ...imageReadback, status: 'done' }))
  await invoke('preparation', 'await-user', '--image-readback', file, '--space', '7', '--page', 'p1')
  assert.deepEqual(bodies[0].slice(0, 2), ['/api/agent/tasks/update', 'test'])
  assert.deepEqual(bodies[0][2].imageReadback, imageReadback)
  assert.equal(bodies[0][2].status, 'awaiting_user')
  await invoke('preparation', 'await-login', '--reason', 'images', '--space', '7', '--page', 'p1', '--message', '乱序')
  assert.equal(bodies[1][2].waitReason, 'images')
  const proof = { platformWorkId: '123:1', imageProof: { nativeType: 'image_set', imageCount: 2 } }
  writeFileSync(file, JSON.stringify(proof))
  const args = ['--image-proof', file, '--status', 'published', '--time', '2026-12-01T10:10', '--account', '测试', '--native-type', binding.nativeType, '--native-id', binding.nativeId, '--profile-id', 'env', '--message', '核对']
  await invoke('receipt', 'complete', ...args)
  assert.deepEqual(bodies[2][2].receipt, { ...proof, contentType: 'image_set', status: 'published', submittedAt: '2026-12-01T10:10', account: '测试', url: '', accountIdentity: { nativeType: binding.nativeType, nativeId: binding.nativeId, profileId: 'env' } })
  await assert.rejects(invoke('preparation', 'complete', ...args))
  await assert.rejects(invoke('preparation', 'await-user', '--image-readback', file))
  writeFileSync(file, '{')
  await assert.rejects(invoke('receipt', 'complete', ...args))
  assert.equal(bodies.length, 3)
})
