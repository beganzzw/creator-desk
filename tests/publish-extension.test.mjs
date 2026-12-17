import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deskOrigin, registerPublishWatch, slot } from '../chrome-extension/desk-api.js'

const selection = { workId: 'work-a', platform: 'xhs' }
const upload = 'https://creator.xiaohongshu.com/publish/publish'
const watching = { taskId: 'task-a', status: 'awaiting_user', watching: true, message: '已安排后台核对。' }

test('worker opens or reuses the platform before registering and records both outcomes', async t => {
  const records = {}
  let listener, tabOpen = false, createFails = false, panelFails = false, blocked = false
  let watchEnabled = true, response = watching, materialKey = 'first'
  const operations = []
  const event = { addListener() {} }
  const session = { get: async () => records, set: async items => Object.assign(records, items) }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === `${deskOrigin}/api/publish-watch`) {
      assert.equal(options.method, 'POST')
      assert.deepEqual(JSON.parse(options.body), selection)
      operations.push('watch')
      return Response.json(response)
    }
    assert.equal(url, `${deskOrigin}/api/publish?workId=work-a&platform=xhs`)
    return Response.json({ watchEnabled, materialKey, platform: { name: '小红书', upload }, blocked: blocked && '已有发布记录。' })
  })
  globalThis.chrome = {
    runtime: { onInstalled: event, onStartup: event, onMessage: { addListener(fn) { listener = fn } } },
    windows: { onRemoved: event }, storage: { session },
    sidePanel: { async open() { if (panelFails) throw Error('panel unavailable') } },
    tabs: {
      async get() { return tabOpen ? { id: 9, url: upload } : null },
      async create() {
        if (createFails) throw Error('tab unavailable')
        operations.push('create')
        tabOpen = true
        return { id: 9 }
      },
      async update() { operations.push('reuse'); return { id: 9 } },
    },
  }
  t.after(() => { delete globalThis.chrome })
  await import('../chrome-extension/worker.js')
  async function open() {
    const sender = { tab: { windowId: 7, id: 2 }, frameId: 0, url: deskOrigin + '/' }
    const result = await new Promise(reply => listener({ type: 'startPublish', ...selection }, sender, reply))
    await new Promise(resolve => setImmediate(resolve))
    return result
  }
  assert.equal((await open()).watch.watching, true)
  assert.equal(records[slot(7)].freshTab, true)
  assert.deepEqual(operations.splice(0), ['create', 'watch'])
  watchEnabled = false
  assert.equal((await open()).watch.status, 'bot_stopped')
  assert.deepEqual(operations.splice(0), ['reuse'])
  assert.equal(records[slot(7)].watch.message, '')
  watchEnabled = true
  response = { taskId: 'other', status: 'running', watching: false, message: '尚未启动核对。' }
  assert.equal((await open()).watch.watching, false)
  assert.deepEqual(operations.splice(0), ['reuse', 'watch'])
  assert.equal(records[slot(7)].freshTab, false)
  assert.equal(records[slot(7)].watch.message, response.message)
  materialKey = 'edited'
  assert.equal((await open()).ok, true)
  assert.deepEqual(operations.splice(0), ['create', 'watch'])
  assert.equal(records[slot(7)].materialKey, 'edited')
  assert.equal(records[slot(7)].freshTab, true)
  tabOpen = false
  panelFails = true
  const fallback = await open()
  assert.equal(fallback.ok, true)
  assert.equal(records[slot(7)].freshTab, false)
  assert.deepEqual(operations.splice(0), ['create', 'watch'])
  tabOpen = false
  createFails = true
  assert.equal((await open()).ok, false)
  blocked = true
  assert.equal((await open()).ok, false)
  assert.deepEqual(operations, [])
})

test('missing API, malformed JSON, incomplete task or network error cannot confirm a watch', async t => {
  for (const result of [() => new Response('not found', { status: 404 }), () => Response.json({ watching: true }),
    () => Response.json({ error: '维护中' }, { status: 503 }), () => { throw Error('offline') }]) {
    const mock = t.mock.method(globalThis, 'fetch', async () => result())
    const watch = await registerPublishWatch(deskOrigin, selection)
    assert.equal(watch.watching, false)
    assert.match(watch.message, /无法确认/)
    mock.mock.restore()
  }
})

test('only a stopped Bot race silently skips registration', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({code:'BOT_STOPPED', error:'发布 Bot已停止，请先启动。'}, {status:409}))
  assert.equal((await registerPublishWatch(deskOrigin, selection, false)).status, 'bot_stopped')
  assert.equal(mock.mock.callCount(), 0)
  assert.equal((await registerPublishWatch(deskOrigin, selection)).message, '')
  assert.equal(mock.mock.callCount(), 1)
})
