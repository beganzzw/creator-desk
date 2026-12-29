import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deskOrigin, detectPlatformFromUrl, fetchPublishWorks, orderPublishWorks, registerPublishWatch, slot } from '../chrome-extension/desk-api.js'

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

test('fetchPublishWorks reads /api/publish-works and detectPlatformFromUrl maps creator URLs safely', async t => {
  const platforms = [
    { id: 'xhs', basePlatform: 'xhs', contentType: 'video', upload: 'https://creator.xiaohongshu.com/publish/publish?source=official&target=video' },
    { id: 'xhs__image_set', basePlatform: 'xhs', contentType: 'image_set', upload: 'https://creator.xiaohongshu.com/publish/publish?source=official&target=image' },
    { id: 'zhihu', basePlatform: 'zhihu', contentType: 'video', upload: 'https://www.zhihu.com/upload-video' },
    { id: 'zhihu__article', basePlatform: 'zhihu', contentType: 'article', upload: 'https://zhuanlan.zhihu.com/write' },
    { id: 'douyin', basePlatform: 'douyin', contentType: 'video', upload: 'https://editor.invalid/creator-micro/content/upload' },
  ]
  const payload = { platforms, series: ['系列'], works: [] }
  const mock = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, `${deskOrigin}/api/publish-works`)
    return Response.json(payload)
  })
  assert.deepEqual(await fetchPublishWorks(deskOrigin), payload)
  assert.equal(mock.mock.callCount(), 1)

  assert.deepEqual(detectPlatformFromUrl('https://creator.xiaohongshu.com/publish/publish?target=image', platforms), {
    basePlatform: 'xhs', preferredContentType: 'image_set', origin: 'https://creator.xiaohongshu.com',
  })
  assert.deepEqual(detectPlatformFromUrl('https://creator.xiaohongshu.com/new/note-manager', platforms), {
    basePlatform: 'xhs', preferredContentType: '', origin: 'https://creator.xiaohongshu.com',
  })
  assert.deepEqual(detectPlatformFromUrl('https://zhuanlan.zhihu.com/write', platforms), {
    basePlatform: 'zhihu', preferredContentType: 'article', origin: 'https://zhuanlan.zhihu.com',
  })
  assert.deepEqual(detectPlatformFromUrl('https://editor.invalid/creator-micro/content/upload', platforms), {
    basePlatform: 'douyin', preferredContentType: 'video', origin: 'https://editor.invalid',
  })
  assert.deepEqual(detectPlatformFromUrl('https://mp.weixin.qq.com/cgi-bin/appmsg?action=edit&type=77'), {
    basePlatform: 'wechat', preferredContentType: 'image_set', origin: 'https://mp.weixin.qq.com',
  })
  assert.deepEqual(detectPlatformFromUrl('https://t.bilibili.com/'), {
    basePlatform: 'bilibili', preferredContentType: 'image_set', origin: 'https://t.bilibili.com',
  })
  assert.equal(detectPlatformFromUrl('http://creator.xiaohongshu.com/publish/publish', platforms), null)
  assert.equal(detectPlatformFromUrl('chrome-extension://abc/panel.html', platforms), null)
  assert.equal(detectPlatformFromUrl('https://example.com/', platforms), null)
  assert.equal(detectPlatformFromUrl('', platforms), null)
})

test('多类型平台按具体编辑页识别视频、图文和文章，通用入口不猜类型', () => {
  for (const [base, host, paths] of [
    ['channels','channels.weixin.qq.com',{'/platform/post/create':'video','/platform/post/create/':'video','/platform/post/list':'video','/platform/post/finderNewLifeCreate':'image_set','/platform/post/finderNewLifePostList':'image_set','/platform/post/createOther':'','/':''}],
    ['douyin','creator.douyin.com',{'/creator-micro/content/upload':'video','/creator-micro/content/post/video':'video','/creator-micro/content/publish':'video','/creator-micro/content/upload?default-tab=3':'image_set','/creator-micro/content/post/image':'image_set','/creator-micro/content/manage':''}],
    ['kuaishou','cp.kuaishou.com',{'/article/publish/video':'video','/article/publish/image':'image_set','/article/manage/video':'video','/':''}],
    ['wechat','mp.weixin.qq.com',{'/cgi-bin/appmsg?action=edit&type=15':'video','/cgi-bin/appmsg?action=edit&type=77':'image_set','/cgi-bin/appmsg?action=edit&type=10':'article','/cgi-bin/home':''}],
    ['xhs','creator.xiaohongshu.com',{'/publish/publish?target=image':'image_set','/publish/publish?target=video':'video','/new/note-manager':''}],
    ['bilibili','member.bilibili.com',{'/platform/upload/video/frame':'video','/platform/upload/text/edit':'article'}],
    ['zhihu','www.zhihu.com',{'/upload-video':'video','/write':'article','/pin/create':'image_set','/':''}],
  ]) {
    const origin = 'https://' + host
    const mixed = ['video','image_set','article'].map(contentType => ({basePlatform:base,contentType,upload:origin+'/'}))
    for (const [path, type] of Object.entries(paths)) {
      for (const sources of [mixed, []]) assert.deepEqual(detectPlatformFromUrl(origin+path,sources),
        {basePlatform:base,preferredContentType:type,origin},base+path)
    }
  }
  assert.equal(detectPlatformFromUrl('https://studio.youtube.com/').preferredContentType,'video')
  assert.equal(detectPlatformFromUrl('https://www.youtube.com/').preferredContentType,'image_set')
})

test('视频号当前可发的四期置前，切换类型不丢已预约作品，旧接口的预约时间不参与比较', () => {
  const works = [28,27,26,21,24,23,25,22].map((episode,i) => ({
    id:String(episode),series:'知识',episodeNumber:episode,videoUpdatedAt:100-i,activityAt:1000-i,
    channels:[{contentType:'video',ready:episode>=25},{contentType:'image_set',ready:true}],
  }))
  works.push({id:'随笔',series:'随笔',videoUpdatedAt:10,activityAt:99999,channels:[{contentType:'video',ready:true}]})
  const input = structuredClone(works)
  const ids = kind => orderPublishWorks(works,kind).map(w=>w.id)
  assert.deepEqual(ids('video'),['28','27','26','25','随笔','24','23','22','21'])
  assert.deepEqual(ids('image_set'),['28','27','26','25','24','23','22','21','随笔'])
  assert.deepEqual(ids(''),ids('image_set'))
  assert.deepEqual(works,input)
})

test('跨系列保留制作时间顺序，系列内按期号，同期按制作时间，图文与无期号作品保留', () => {
  const works = [
    {id:'older',series:'A',episode:'3',materialUpdatedAt:40},
    {id:'essay',series:'B',materialUpdatedAt:30},
    {id:'v2',series:'A',episodeNumber:10,materialUpdatedAt:20},
    {id:'v1',series:'A',episodeNumber:10,materialUpdatedAt:15},
    {id:'untitled',series:'C',materialUpdatedAt:0},
  ]
  const expected = ['v2','essay','v1','older','untitled']
  assert.deepEqual(orderPublishWorks(works).map(w=>w.id),expected)
  assert.deepEqual(orderPublishWorks([...works].reverse()).map(w=>w.id),expected)
  const inputs = [{id:'unrelated',episodeNumber:1,materialUpdatedAt:4},{id:'new',episodeNumber:31,materialUpdatedAt:1}]
  assert.deepEqual(orderPublishWorks(inputs).map(w=>w.id),['unrelated','new'])
})

test('后台轮询期间不禁用读取按钮，主动点击不被吞且在切换作品时取消', async t => {
  const listeners = new Map()
  const makeNode = (extra = {}) => ({
    hidden: false, disabled: false, value: '', textContent: '', open: false,
    addEventListener(type, fn) { listeners.set(this, [...(listeners.get(this) || []), [type, fn]]) },
    querySelector() { return makeNode() },
    ...extra,
  })
  const elements = {
    account: makeNode({ value: '验收账号' }), status: makeNode(), submittedAt: makeNode(),
    url: makeNode(), reportedWorkId: makeNode(), scheduledAt: makeNode(),
  }
  const receiptDetails = makeNode()
  const receiptForm = makeNode({ elements })
  const extraForm = makeNode({ elements: { collection: makeNode(), category: makeNode(), visibility: makeNode() }, reset() {} })
  const nodes = {
    'receipt-form': receiptForm,
    'extra-form': extraForm,
    'match-title': makeNode(),
    'match-title-label': makeNode({ hidden: true }),
    'remember': makeNode(),
    'scope': makeNode(),
    'preferences': makeNode(),
    'receipt': makeNode({ querySelector: sel => sel === 'details' ? receiptDetails : null }),
    'read-result': makeNode(),
    'feedback': makeNode(),
    'read-feedback': makeNode(),
    'extra-feedback': makeNode(),
    'receipt-feedback': makeNode(),
    'opt-topics': makeNode({ checked: false }),
  }
  const stepNode = makeNode()
  let pollFn = null
  const origSetInterval = globalThis.setInterval
  t.mock.method(globalThis, 'setInterval', fn => { pollFn = fn; return 1 })
  t.mock.method(globalThis, 'setTimeout', fn => { queueMicrotask(fn); return 1 })
  globalThis.document = {
    hidden: false,
    getElementById: id => nodes[id] || null,
    querySelector: sel => sel === '[data-step=extra]' ? stepNode : null,
  }

  let permCalls = 0, permResult = true, createCalls = 0
  let releaseBg = null, bgStarted = null, bgDone = null
  const createdUrl = 'https://channels.weixin.qq.com/platform/post/list'
  let activeTab = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://channels.weixin.qq.com/platform/post/create' }
  const sessionData = {}
  const feedbackCalls = []
  let scriptCalls = 0
  globalThis.chrome = {
    permissions: {
      async contains() { return true },
      async request() { permCalls++; return permResult },
    },
    storage: {
      local: { async get() { return {} }, async set() {} },
      session: { async get() { return { ...sessionData } }, async set(items) { Object.assign(sessionData, items) } },
    },
    tabs: {
      async query() { return [activeTab] },
      async create({ url }) {
        createCalls++
        activeTab = { id: 20, windowId: 1, active: true, status: 'complete', url }
        return activeTab
      },
      async get(id) { return activeTab.id === id ? activeTab : null },
    },
    scripting: {
      async executeScript({ world, target }) {
        scriptCalls++
        if (world === 'MAIN') {
          if (target.tabId === 10) {
            bgStarted?.()
            await new Promise(resolve => { releaseBg = resolve })
          }
          return [{ documentId: `doc-${target.tabId}`, result: [] }]
        }
        if (target.tabId === 10) {
          return [{ documentId: 'doc-10', result: { status: 'booked', account: '验收账号', scheduledAt: '2099-12-21T00:00', platformWorkId: 'stale-bg', submittedAt: '', url: '' } }]
        }
        return [{ documentId: 'doc-20', result: { status: 'booked', account: '验收账号', scheduledAt: '2099-12-21T00:00', platformWorkId: 'export/fresh123', submittedAt: '', url: '' } }]
      },
    },
  }
  t.after(() => {
    delete globalThis.document
    delete globalThis.chrome
    void origSetInterval
  })

  const { publishingTools } = await import(`../chrome-extension/publishing-tools.js?test=${Date.now()}`)
  let task = { windowId: 1, tabId: 10, startedAt: Date.now(), workId: 'w-1', platform: 'channels', materialKey: 'k1' }
  let draft = {
    work: { id: 'w-1', series: '测试' },
    platform: { id: 'channels', name: '微信视频号', upload: 'https://channels.weixin.qq.com/platform/post/create' },
    contentType: 'video', materialKey: 'k1', scheduledAt: '2099-12-21T00:00',
    materials: { title: '合成标题', body: '正文', topics: '' }, channel: {},
  }
  const tools = publishingTools({
    context: () => ({ task, draft, ready: true, choices: ['验收账号'], busy: false }),
    feedback(id, text, tone) { feedbackCalls.push([id, text, tone]); nodes[id].textContent = text },
    setStep() {},
    updateReceipt() {},
  })

  // 1. Background poll runs without disabling #read-result; explicit click queues & supersedes poll.
  const started = new Promise(resolve => { bgStarted = resolve })
  bgDone = pollFn()
  await started
  assert.equal(nodes['read-result'].disabled, false, 'background poll must not disable the explicit read button')
  const explicitClick = nodes['read-result'].onclick()
  assert.equal(permCalls, 1, 'explicit click must request permission inside click gesture')
  assert.equal(nodes['read-result'].disabled, true, 'explicit click locks button until completion')
  await nodes['read-result'].onclick()
  assert.equal(permCalls, 1, 'second click while queued must not re-request permission')
  releaseBg()
  await bgDone
  await explicitClick
  for (let i = 0; i < 40 && (createCalls === 0 || nodes['read-result'].disabled); i++) {
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(createCalls, 1, 'queued explicit read must open manager tab')
  assert.equal(activeTab.url, createdUrl)
  assert.equal(elements.reportedWorkId.value, 'export/fresh123', 'explicit read must replace superseded background result')
  assert.equal(nodes['read-result'].disabled, false)

  // 2. Switching work (reset) cancels a queued explicit read without leaving button stuck or unhandled rejection.
  tools.reset()
  elements.reportedWorkId.value = ''
  activeTab = { id: 10, windowId: 1, active: true, status: 'complete', url: 'https://channels.weixin.qq.com/platform/post/create' }
  permResult = false
  const started2 = new Promise(resolve => { bgStarted = resolve })
  const bg2 = pollFn()
  await started2
  nodes['read-result'].onclick()
  assert.equal(permCalls, 2)
  assert.equal(nodes['read-result'].disabled, true)
  task = { ...task, workId: 'w-2', startedAt: Date.now() + 1 }
  tools.reset()
  releaseBg()
  await bg2
  for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(createCalls, 1, 'cancelled queued read must not open a manager tab for the previous work')
  assert.equal(nodes['read-result'].disabled, false, 'button must not remain stuck disabled after reset')
  assert.ok(scriptCalls >= 3)
})
