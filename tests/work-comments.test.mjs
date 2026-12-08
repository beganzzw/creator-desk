import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createWorkComments } from '../work-comments.mjs'

const videoId = '7712345678901234567', url = `https://www.douyin.com/video/${videoId}`
const selection = { workId: 'vlog-day10', platform: 'douyin' }
const account = '测试账号'
const channel = () => ({ status: 'published', account, url })
const work = (id = selection.workId, douyin = channel()) => ({ id, channels: { douyin } })
const snapshot = () => ({ ...selection, platformWorkId: videoId, account, match: 'id' })
const item = (id, replyCount = 0) => ({ id, text: `正文 ${id}`, author: '读者', isAuthor: false,
  createdAt: '2026-06-10T12:00:00+08:00', replyCount, canLoadReplies: replyCount > 0, replies: [] })
const page = (items, nextCursor = null) => ({ items, hasMore: nextCursor !== null, nextCursor, source: '抖音评论' })
function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const data = { works: [work()], snapshots: [snapshot(), snapshot()] }
  const calls = [], pages = []
  const service = createWorkComments({ db, catalog: () => data, reader(input) {
    calls.push(input)
    const response = pages.shift()
    assert.ok(response, 'unexpected provider call')
    if (response instanceof Error) throw response
    return response
  } })
  const get = async () => (await service.request('GET', selection)).body
  const post = async (action, fields) => (await service.request('POST', { ...selection, action, ...fields })).body
  return { get, post, calls, pages, data, db, service }
}

test('verifies the current published work, native ID, URL and account before every read', async t => {
  const f = fixture(t)
  assert.deepEqual(await f.get(), { items: [], status: 'idle', message: '尚未读取评论。', hasMore: false, source: '', updatedAt: null, url })
  f.data.works[0].channels.douyin.url += '?share=local'
  assert.equal((await f.get()).url, url)
  const note = url.replace('/video/', '/note/')
  f.data.works[0].channels.douyin.url = note + '?share=local'
  assert.equal((await f.get()).url, note)
  for (const patch of [{ account: '另一账号' }, { configuredAccount: '其他' }, { status: 'prepared' }, { platformWorkId: '123' },
    { platformWorkId: Number(videoId) }, { url: `https://www.douyin.com.attacker.test/video/${videoId}` },
    { url: `https://www.douyin.com@elsewhere.example/video/${videoId}` }, { url: `https://creator.douyin.com/${videoId}` }]) {
    f.data.works = [work(selection.workId, { ...channel(), ...patch })]
    assert.equal((await f.post('refresh')).status, 'unavailable')
  }
  f.data.works = [work()]
  f.data.snapshots.push({ ...snapshot(), platformWorkId: '123' })
  assert.equal((await f.get()).status, 'unavailable')
  f.data.snapshots = [snapshot()]
  f.data.works.push(work('duplicate'))
  assert.equal((await f.get()).status, 'unavailable')
  f.data.works = [work()]
  f.data.snapshots.push({ ...snapshot(), workId: 'another' })
  assert.equal((await f.get()).status, 'unavailable')
  f.data.works = [work(selection.workId, { status: 'published', account })]
  f.data.snapshots = [snapshot(), snapshot()]
  assert.equal((await f.get()).url, url)
  f.data.snapshots[0].match = f.data.snapshots[1].match = 'exact_title'
  assert.equal((await f.post('refresh')).status, 'unavailable')
  f.data.snapshots = []
  f.data.works = [work(selection.workId, { status: 'published', url, configuredAccount: account })]
  assert.equal((await f.get()).status, 'unavailable')
  assert.equal(f.calls.length, 0)
})

test('root and reply pages use independent private cursors and deduplicate overlapping IDs', async t => {
  const f = fixture(t)
  f.pages.push(page([item('a', 3), item('a', 3)], 'root2'), page([item('r1'), item('r1')], 17),
    page([item('a', 3), item('b')]), page([item('r1'), { ...item('r2'), isAuthor: true }]))
  assert.equal((await f.post('refresh')).status, 'ok')
  await f.post('replies', { commentId: 'a' })
  const roots = await f.post('more')
  assert.equal(roots.hasMore, false)
  assert.deepEqual(roots.items.map(i => i.id), ['a', 'b'])
  assert.equal(roots.items[0].hasMoreReplies, true)
  assert.equal(roots.items[0].replies.length, 1)
  const full = await f.post('replies', { commentId: 'a' })
  assert.deepEqual(full.items[0].replies.map(r => [r.id, r.isAuthor]), [['r1', false], ['r2', true]])
  assert.equal(full.items[0].hasMoreReplies, false)
  assert.deepEqual(Object.keys(full.items[0]).sort(), [...Object.keys(item('a')), 'hasMoreReplies'].sort())
  assert.deepEqual(Object.keys(full).sort(), ['items', 'status', 'message', 'source', 'updatedAt', 'url', 'hasMore'].sort())
  assert.deepEqual(f.calls, [[null, null], ['a', null], [null, 'root2'], ['a', 17]].map(([commentId, cursor]) => ({ videoId, account, url, commentId, cursor })))
  assert.equal((await f.post('more')).status, 'error')
  for (const id of ['r1', 'foreign', 'a', 'b']) assert.equal((await f.post('replies', { commentId: id })).status, 'error')
  assert.equal(f.calls.length, 4)
  assert.deepEqual((await f.get()).items, full.items)
  f.pages.push(page([]))
  assert.equal((await f.post('refresh')).status, 'empty')
  assert.deepEqual((await f.get()).items, [])
})

test('an expand control without a visible count can load its thread once', async t => {
  const f = fixture(t)
  f.pages.push(page([{ ...item('parent'), canLoadReplies: true }]), page([item('reply')]))
  const roots = await f.post('refresh')
  assert.equal(roots.items[0].hasMoreReplies, true)
  const loaded = await f.post('replies', { commentId: 'parent' })
  assert.equal(loaded.items[0].replies[0].id, 'reply')
  assert.equal(loaded.items[0].hasMoreReplies, false)
})

test('provider errors, malformed pages and cursor loops preserve the last successful cache and retry position', async t => {
  const f = fixture(t)
  f.pages.push(page([item('a', 1)], 'next'))
  const first = await f.post('refresh')
  const row = () => f.db.prepare('SELECT payload FROM work_comments').get().payload
  const saved = row()
  for (const [action, bad] of [['refresh', Error('请登录抖音账号。')], ['more', page([item('b')], 'next')],
    ['more', page([item('b'), { id: 'broken' }])], ['replies', { ...page([]), hasMore: true }]]) {
    f.pages.push(bad)
    const view = await f.post(action, action === 'replies' ? { commentId: 'a' } : {})
    assert.equal(view.status, 'error')
    assert.equal(view.updatedAt, first.updatedAt)
    assert.equal(view.hasMore, true)
    assert.deepEqual(view.items, first.items)
    assert.equal(row(), saved)
    if (bad instanceof Error) assert.equal(view.message, bad.message)
  }
  f.pages.push(page([item('b')]))
  assert.equal((await f.post('more')).items.length, 2)
  assert.equal(f.calls.at(-1).cursor, 'next')
})

test('a concurrent read cannot advance a cursor twice or expose a cache after rebinding', async t => {
  const f = fixture(t)
  f.pages.push(page([item('a')], 'two'))
  await f.post('refresh')
  const gate = Promise.withResolvers()
  f.pages.push(gate.promise)
  const pending = f.post('more')
  assert.equal(f.service.active(), true)
  assert.equal((await f.post('refresh')).status, 'busy')
  assert.equal((await f.get()).items.length, 1)
  f.data.works[0].channels.douyin.account = '新账号'
  f.data.snapshots = []
  assert.deepEqual((await f.get()).items, [])
  gate.resolve(page([item('wrong')]))
  const changed = await pending
  assert.equal(changed.status, 'unavailable')
  assert.deepEqual(changed.items, [])
  assert.equal(f.service.active(), false)
  assert.equal((await f.get()).status, 'idle')
})

test('independent services sharing SQLite cannot overwrite a more recent successful read', async t => {
  const f = fixture(t)
  const gate = Promise.withResolvers()
  f.pages.push(gate.promise)
  const slow = f.post('refresh')
  const other = createWorkComments({ db: f.db, catalog: () => f.data, reader: () => page([item('new')]) })
  await other.request('POST', { ...selection, action: 'refresh' })
  gate.resolve(page([item('old')]))
  const stale = await slow
  assert.equal(stale.status, 'busy')
  assert.deepEqual(stale.items, (await f.get()).items)
  assert.deepEqual(stale.items.map(i => i.id), ['new'])
})

test('HTTP source checks, service stop guard and durable cache use the actual server routes', { timeout: 30_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-comments-')), database = join(dir, 'desk.sqlite')
  let child, origin, db
  async function start() {
    child = fork(join(import.meta.dirname, 'fixtures/publish-watch-server.mjs'), [], {
      execArgv: ['--experimental-test-module-mocks', '--import', new URL('./fixtures/work-comments-reader.mjs', import.meta.url).href],
      env: { ...process.env, CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0', LOCALAPPDATA: dir, XDG_STATE_HOME: dir },
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    })
    for await (const line of createInterface({ input: child.stdout })) {
      const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (match) { origin = match[1]; return }
    }
    throw Error('测试工作台启动失败。')
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit'); child.kill(); await exited
  }
  t.after(async () => { await stop(); db?.close(); rmSync(dir, { recursive: true, force: true }) })
  await start()
  db = new DatabaseSync(database)
  db.prepare('INSERT INTO works VALUES(?,?,?)').run(selection.workId, 'Day10', '测试')
  db.prepare('INSERT INTO plans VALUES(?,?,?)').run(selection.workId, 'douyin', JSON.stringify({ ...selection, ...channel() }))
  const endpoint = '/api/work-comments', query = endpoint + '?' + new URLSearchParams(selection)
  const post = (fields, headers, signal) => fetch(origin + endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ ...selection, action: 'refresh', ...fields }), signal })
  const get = async path => (await fetch(origin + path)).json()
  for (const foreign of ['https://example.org', 'null', 'chrome-extension://test']) {
    assert.equal((await post({}, { origin: foreign })).status, 403)
    assert.equal((await fetch(origin + query, { headers: { origin: foreign } })).status, 403)
  }
  assert.equal((await fetch(origin + query, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  const invalidHost = httpRequest(origin + query, { headers: { Host: 'untrusted.localhost' } })
  const denied = once(invalidHost, 'response'); invalidHost.end()
  const [res] = await denied; res.resume(); assert.equal(res.statusCode, 403)
  assert.equal((await post({}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post({}, { 'x-desk-run': 'task' })).status, 409)
  for (const fields of [{ url }, { account }, { videoId }, { cursor: 'private' }, { action: 'delete' }, { action: 'replies' }, { platform: 'xhs' }]) {
    assert.equal((await post(fields)).status, 400)
  }
  assert.equal((await fetch(origin + query + '&workId=second')).status, 400)
  assert.equal((await get(query)).status, 'idle')
  const controller = new AbortController()
  const inProvider = once(child, 'message')
  const pending = post({}, {}, controller.signal)
  assert.deepEqual((await inProvider)[0], { videoId, account, url, cursor: null, commentId: null })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal((await get('/api/service')).activeTasks, 1)
  const token = JSON.parse(readFileSync(join(dir, 'creator-desk', `desk-${new URL(origin).port}.control.json`))).token
  assert.equal((await fetch(origin + '/api/service/stop', { method: 'POST', headers: { 'x-desk-control': token } })).status, 409)
  const busy = await post({})
  assert.equal(busy.status, 409)
  assert.equal((await busy.json()).status, 'busy')
  child.send(page([item('private-comment')], 'private-cursor'))
  while ((await get('/api/service')).activeTasks) await new Promise(resolve => setTimeout(resolve, 10))
  const saved = await get(query)
  assert.equal(saved.status, 'cached')
  assert.equal(saved.items[0].id, 'private-comment')
  assert.equal(saved.hasMore, true)
  assert.ok(!JSON.stringify(saved).includes('private-cursor'))
  assert.ok(!JSON.stringify(await get('/api/catalog')).includes('private-comment'))
  await stop(); await start()
  assert.deepEqual(await get(query), saved)
  const nextRead = once(child, 'message')
  const more = post({ action: 'more' })
  assert.equal((await nextRead)[0].cursor, 'private-cursor')
  child.send(page([item('another')]))
  assert.equal((await (await more).json()).items.length, 2)
  const conflict = { ...snapshot(), account: '冲突账号' }
  db.prepare('INSERT INTO traffic_snapshots VALUES(?,?,?,?,?)').run(selection.workId, 'douyin', conflict.account, 1, JSON.stringify(conflict))
  const blocked = await get(query)
  assert.equal(blocked.status, 'unavailable')
  assert.deepEqual(blocked.items, [])
})
