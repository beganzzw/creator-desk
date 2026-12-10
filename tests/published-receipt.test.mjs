import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { decidePublishedReceipt, inspectPublishedList, normalizeTitle, parseBeijingTime, parseTaskEvidence, runPublishedReceipt } from '../scripts/published-receipt.mjs'

// Captured DOM shapes with synthetic accounts, titles and work IDs, with unrelated counters,
// duration labels and relative dates. No real desk, browser or platform is contacted.
const id = 'task-a1b2', noteId = '0123456789abcdef01234567', userId = '1234567890abcdef12345678'
const xhsTitle = '示例作品，哪个词需要两格？'
const wxTitle = '为什么「示例甲」占两格，「示例乙」却要五格？'
const wxPublic = 'https://mp.weixin.qq.com/s/ExampleReceipt123456789'
const wxTime = 'https://mp.weixin.qq.com/cgi-bin/mpunderline?appmsg_id=2247000001&item_idx=1&send_time=1796867688'
const now = Date.parse('2026-12-10T02:10:00Z')
const params = new URLSearchParams({ task: id, desk: 'http://127.0.0.1:8789' })
const copy = value => structuredClone(value)
function task(platform = 'xhs') {
  return { id, platform, mode: 'prepare', status: 'awaiting_user', result: {
    preparedMaterials: { title: platform === 'xhs' ? xhsTitle : wxTitle },
    expectedAccount: platform === 'xhs' ? '测试创作者' : '测试公众号',
    handedOffAt: '2026-12-10 09:18:55', log: [],
    taskSpaceId: 99, pageLabel: 'original-publish-page',
  }, details: { channel: {} } }
}
const context = platform => parseTaskEvidence(task(platform)).context
function view(platform = 'xhs') {
  return platform === 'xhs' ? { identity: { name: '测试创作者', pageName: '测试创作者', id: userId },
    activeTab: '已发布', ready: true, rows: [{ title: xhsTitle, nativeId: noteId, status: '', time: '2026-12-10 09:19' }] }
    : { identity: { name: '测试公众号', pageName: '测试公众号' }, ready: true,
      rows: [{ title: wxTitle, status: '已发表', url: wxPublic, timeLinks: [wxTime] }] }
}
const decide = (platform, evidence) => decidePublishedReceipt(context(platform), evidence, now)

test('task evidence uses prepared title or receipt-watch fallback and requires supported awaiting_user tasks', () => {
  assert.equal(parseTaskEvidence(task()).context.title, xhsTitle)
  const watch = task()
  watch.mode = 'receipt'
  delete watch.result.preparedMaterials
  watch.details.materials = { title: xhsTitle }
  assert.equal(parseTaskEvidence(watch).context.title, xhsTitle)
  watch.result.manualPublished = true
  delete watch.result.handedOffAt
  assert.equal(parseTaskEvidence(watch).context.manualPublished, true)
  for (const change of [t => { t.status = 'done' }, t => { t.platform = 'youtube' },
    t => { t.id = 'task-injected/path' }, t => { t.result.preparedMaterials.title = '  ' },
    t => { delete t.result.preparedMaterials; t.details.materials = { title: xhsTitle } },
    t => { t.result.handedOffAt = '2026-02-30 09:00:00' }]) {
    const t = task(); change(t)
    assert.equal(parseTaskEvidence(t).outcome, 'unavailable')
  }
  assert.equal(parseTaskEvidence(task(), 'task-other').outcome, 'unavailable')
})

test('canonical preparation log accounts must agree with every configured account', () => {
  for (const [platform, label, name] of [['xhs', '小红书', '测试创作者'], ['wechat', '微信公众号', '测试公众号']]) {
    const t = task(platform)
    delete t.result.expectedAccount
    t.result.log = [{ status: 'awaiting_user', text: `${label}「${name}」的发布页已填好。成片、封面和文案已核对。` }]
    assert.equal(parseTaskEvidence(t).context.expectedAccount, name)
    t.details.channel.account = name
    t.details.channel.configuredAccount = name
    assert.equal(parseTaskEvidence(t).context.expectedAccount, name)
    for (const field of ['account', 'configuredAccount']) {
      const conflict = copy(t); conflict.details.channel[field] = '另一个账号'
      assert.equal(parseTaskEvidence(conflict).outcome, 'account_mismatch')
    }
    t.result.expectedAccount = '另一个账号'
    assert.equal(parseTaskEvidence(t).outcome, 'account_mismatch')
  }
  for (const entry of [{ status: 'running', text: '小红书「其他账号」的发布页已填好。' },
    { status: 'awaiting_login', text: '小红书「其他账号」请登录。' },
    { status: 'awaiting_user', text: '文案提到小红书「其他账号」的故事。' },
    { status: 'awaiting_user', text: '微信公众号「其他账号」的发布页已填好。' }]) {
    const t = task(); t.result.log = [entry]
    assert.equal(parseTaskEvidence(t).context.expectedAccount, '测试创作者')
    delete t.result.expectedAccount
    assert.equal(parseTaskEvidence(t).outcome, 'unavailable')
  }
  const t = task(); t.result.expectedAccount = { name: '测试创作者' }
  assert.equal(parseTaskEvidence(t).outcome, 'unavailable')
})

test('explicit interrupted-preparation receipt recovery uses its snapshot and only verified upload log identities', () => {
  const t = task('wechat')
  delete t.result.preparedMaterials
  delete t.result.expectedAccount
  delete t.result.handedOffAt
  t.result.receiptRecovery = true
  t.result.manualPublished = true
  t.result.receiptMaterials = { title: wxTitle }
  t.result.log = [{ status: 'awaiting_login', text: '微信公众号「测试公众号」已上传示例成片。请确认后继续。' }]
  const parsed = parseTaskEvidence(t)
  assert.equal(parsed.context.expectedAccount, '测试公众号')
  assert.equal(parsed.context.title, wxTitle)
  assert.equal(decidePublishedReceipt(parsed.context, view('wechat'), now).receipt.status, 'published')
  for (const change of [r => { delete r.result.receiptRecovery }, r => { delete r.result.manualPublished },
    r => { delete r.result.receiptMaterials }, r => { r.result.log[0].text = '微信公众号「测试公众号」请先登录。' }]) {
    const invalid = copy(t); change(invalid)
    assert.equal(parseTaskEvidence(invalid).outcome, 'unavailable')
  }
  const mismatch = copy(t); mismatch.result.expectedAccount = '其他公众号'
  assert.equal(parseTaskEvidence(mismatch).outcome, 'account_mismatch')
  t.result.preparedMaterials = { title: '已交还的原题' }
  assert.equal(parseTaskEvidence(t).context.title, '已交还的原题')
})

test('calendar parsing rejects rollover, relative dates, timezone strings and missing precision', () => {
  assert.equal(parseBeijingTime('2026-12-10 09:54:48').at, 1796867688000)
  assert.equal(parseBeijingTime('2024-02-29 00:00').precision, 60_000)
  for (const value of ['', undefined, '今天 09:54', '2026-02-29 09:00', '2026-04-31 09:00',
    '2026-12-10 24:00', '2026-12-10 09:60', '2026-12-10 09:54:60', '2026-12-10T09:54:48Z', '2026-1-1 09:54']) {
    assert.equal(parseBeijingTime(value), null, String(value))
  }
})

test('xhs unique published row yields real native ID and minute time without an invented public URL', () => {
  const result = decide('xhs', view())
  assert.deepEqual({ ...result.receipt, evidence: undefined }, { status: 'published', account: '测试创作者',
    submittedAt: '2026-12-10T09:19', nativeId: noteId, evidence: undefined })
  assert.match(result.receipt.evidence, /未遍历历史分页/)
  assert.match(result.receipt.evidence, /2026-12-10 09:19（北京时间）/)
  assert.doesNotMatch(result.receipt.evidence, /09:19:00/)
  assert.match(result.receipt.evidence, new RegExp(userId))
})

test('identity is observed independently; another account cannot register the same work', () => {
  for (const platform of ['xhs', 'wechat']) {
    for (const identity of [{ name: '其他账号', pageName: '其他账号', id: userId },
      { name: context(platform).expectedAccount, pageName: '其他账号', id: userId }]) {
      const v = view(platform); v.identity = identity
      assert.equal(decide(platform, v).outcome, 'account_mismatch')
    }
    const other = { ...context(platform), expectedAccount: '其他账号' }
    assert.equal(decidePublishedReceipt(other, view(platform), now).outcome, 'account_mismatch')
    const v = view(platform); delete v.identity.pageName
    assert.equal(decide(platform, v).outcome, 'unavailable')
  }
  const v = view(); v.identity.id = 'not-a-real-user-id'
  assert.equal(decide('xhs', v).outcome, 'unavailable')
})

test('titles compare exact normalized whitespace, never substrings or similar punctuation', () => {
  assert.equal(normalizeTitle(' \n 一\t 二  '), '一 二')
  const v = view(); v.rows[0].title = ` \n${xhsTitle}\t `
  assert.ok(decide('xhs', v).receipt)
  for (const title of [xhsTitle.slice(0, -1), xhsTitle + '续集', xhsTitle.replace('，', ','), '示例作品']) {
    v.rows[0].title = title
    assert.equal(decide('xhs', v).outcome, 'unavailable')
  }
  for (const platform of ['xhs', 'wechat']) {
    const duplicate = view(platform); duplicate.rows.push(copy(duplicate.rows[0]))
    if (platform === 'xhs') duplicate.rows[1].nativeId = 'a'.repeat(24)
    assert.equal(decide(platform, duplicate).outcome, 'ambiguous')
    // Even an older loaded homonym is reported, not silently discarded.
    duplicate.rows[1].time = '2026-12-09 09:00'
    assert.equal(decide(platform, duplicate).outcome, 'ambiguous')
  }
})

test('missing or invalid platform times, future timestamps and invalid native IDs withhold receipts', () => {
  for (const time of ['', '今天 09:19', '2026-02-30 09:19', '2026-12-11 09:19']) {
    const v = view(); v.rows[0].time = time
    assert.equal(decide('xhs', v).outcome, 'no_time')
  }
  for (const nativeId of ['', null, 123, noteId + '/edit', 'z'.repeat(24)]) {
    const v = view(); v.rows[0].nativeId = nativeId
    assert.equal(decide('xhs', v).outcome, 'unavailable')
  }
  for (const links of [[], [wxTime.replace('1796867688', '0')], [wxTime.replace('1796867688', 'NaN')],
    [wxTime.replace('1796867688', '1796867688.5')], [wxTime.replace('1796867688', '9999999999')],
    [wxTime + '&send_time=1796867688']]) {
    const v = view('wechat'); v.rows[0].timeLinks = links
    assert.equal(decide('wechat', v).outcome, 'no_time')
  }
  for (const link of [wxTime.replace('2247000001', 'NaN'), wxTime.replace('item_idx=1', 'item_idx=0'),
    wxTime.replace('mp.weixin.qq.com', 'other.invalid'), wxTime.replace('/cgi-bin/mpunderline', '/cgi-bin/draft')]) {
    const v = view('wechat'); v.rows[0].timeLinks = [link]
    assert.equal(decide('wechat', v).outcome, 'unavailable')
  }
})

test('draft, scheduled, review and wrong tab are not published, including wechat card status', () => {
  for (const platform of ['xhs', 'wechat']) {
    for (const [status, outcome] of [['草稿', 'draft'], ['定时发布', 'scheduled'], ['待发表', 'scheduled'],
      ['审核中', 'unavailable'], ['已删除', 'unavailable'], ['未发布', 'unavailable']]) {
      const v = view(platform); v.rows[0].status = status
      assert.equal(decide(platform, v).outcome, outcome)
    }
  }
  const wx = view('wechat'); wx.rows[0].status = ''
  assert.equal(decide('wechat', wx).outcome, 'unavailable')
  const xhs = view(); xhs.activeTab = '全部'
  assert.equal(decide('xhs', xhs).outcome, 'unavailable')
})

test('handoff excludes old records while minute precision and receipt opening tolerance remain explicit', () => {
  const v = view(); v.rows[0].time = '2026-12-10 09:17'
  assert.equal(decide('xhs', v).reason, 'before_handoff')
  const sameMinute = { ...context('xhs'), handedOffAt: '2026-12-10T09:19:58' }
  assert.ok(decidePublishedReceipt(sameMinute, view(), now).receipt)
  const wx = { ...context('wechat'), handedOffAt: '2026-12-10T09:54:52' }
  assert.equal(decidePublishedReceipt(wx, view('wechat'), now).reason, 'before_handoff')
  assert.ok(decidePublishedReceipt({ ...wx, mode: 'receipt' }, view('wechat'), now).receipt)
  for (const [platform, nextMinute] of [['xhs', '09:20'], ['wechat', '09:55']]) {
    const watch = { ...context(platform), mode: 'receipt', handedOffAt: `2026-12-10T${nextMinute}:02` }
    assert.ok(decidePublishedReceipt(watch, view(platform), now).receipt)
    watch.handedOffAt = `2026-12-10T${nextMinute}:06`
    assert.equal(decidePublishedReceipt(watch, view(platform), now).reason, 'before_handoff')
    const manual = { ...watch, manualPublished: true, handedOffAt: '' }
    assert.ok(decidePublishedReceipt(manual, view(platform), now).receipt)
    assert.match(decidePublishedReceipt(manual, view(platform), now).receipt.evidence, /手动已发核对/)
    assert.equal(decidePublishedReceipt({ ...manual, expectedAccount: '另一个账号' }, view(platform), now).outcome, 'account_mismatch')
    const duplicate = view(platform); duplicate.rows.push(copy(duplicate.rows[0]))
    assert.equal(decidePublishedReceipt(manual, duplicate, now).outcome, 'ambiguous')
    const noTime = view(platform)
    noTime.rows[0].time = ''; noTime.rows[0].timeLinks = []
    assert.equal(decidePublishedReceipt(manual, noTime, now).outcome, 'no_time')
  }
})

test('wechat send_time, not 今天, supplies Beijing seconds, and only observed allowlisted URLs are returned', () => {
  const v = view('wechat'), result = decide('wechat', v)
  assert.equal(result.receipt.submittedAt, '2026-12-10T09:54')
  assert.equal(result.receipt.nativeId, '2247000001:1')
  assert.equal(result.receipt.url, wxPublic)
  assert.match(result.receipt.evidence, /2026-12-10 09:54:48/)
  for (const url of ['https://evil.invalid/s/id', 'https://mp.weixin.qq.com.evil.invalid/s/id',
    'https://user@mp.weixin.qq.com/s/id', wxPublic + '?token=secret', wxPublic + '#fragment']) {
    v.rows[0].url = url
    assert.ok(decide('wechat', v).receipt)
    assert.ok(!Object.hasOwn(decide('wechat', v).receipt, 'url'))
  }
  const missing = view('wechat'); missing.rows = []; missing.verifiedEmpty = true
  assert.equal(decide('wechat', missing).outcome, 'unavailable')
  const empty = view(); empty.rows = []
  assert.equal(decide('xhs', empty).outcome, 'unavailable')
  empty.verifiedEmpty = true
  assert.equal(decide('xhs', empty).outcome, 'not_found')
})

// Small selector fixtures execute the actual serialized callback. Counters and aggregate
// card text are present so parsing the whole card or anchor would fail these checks.
function element(innerText = '', selectors = {}, extra = {}) {
  return { innerText, getClientRects: () => [1], querySelectorAll: selector => selectors[selector] || [],
    closest: () => null, matches: () => false, parentElement: { closest: () => null }, ...extra }
}
function documentFor(platform, options, state) {
  const selectors = {}
  if (platform === 'xhs') {
    const published = element('已发布', {}, { click() { state.clicks.push('已发布'); state.active = true } })
    selectors['.d-topbar-default .user-info .name-box'] = [element(options.pageName || '测试创作者')]
    selectors['.tab-item'] = [element('全部'), published, element('草稿箱', {}, { click() { throw Error('draft tab clicked') } })]
    selectors['.tab-item.tab-item--active'] = [state.active ? published : element('全部')]
    const rows = options.rows || view().rows
    selectors['.note-card'] = rows.map(row => element(`00:48\n${row.title}\n${row.time}\n13\n0\n1\n1\n0`, {
      '.note-card__title': [element(row.title)], '.note-card__time': [element(row.time)],
      '[class*="note-card__tag"],.note-card__row--tags-placeholder,.note-card__row--time': [element(row.status)],
    }, { getAttribute: name => name === 'data-impression' ? JSON.stringify({ noteTarget: { value: { noteId: row.nativeId } }, unrelatedSecret: 'never-return' }) : null }))
  } else {
    selectors['.weui-desktop-account__info .acount_box-nickname'] = [element(options.pageName || '测试公众号')]
    selectors['.weui-desktop-person_info .weui-desktop_name'] = [element(options.profileName || '测试公众号')]
    selectors['.mp_account_box .acount_box-nickname'] = [element(options.nativePageName || '测试公众号')]
    selectors['.publish_hover_content'] = (options.rows || view('wechat').rows).map(row => {
      const title = element(row.title + '\n原创', { ':scope > span:first-child': [element(row.title)] }, { href: row.url })
      const record = element(`00:58\n${row.title}\n原创\n0`, {
        'a.weui-desktop-mass-appmsg__title': [title],
        'a[href*="send_time="]': (row.timeLinks || []).map(href => element('详情', {}, { href: href + '&token=private-token&lang=zh_CN' })),
      })
      return element(`今天 09:54\n${row.status}\n${record.innerText}`, {
        '.weui-desktop-mass-media': [record], '.weui-desktop-mass__status_text': [element(row.status)],
      })
    })
  }
  return { ...element('', selectors), body: element('今天 09:54\n业务数据') }
}
function stubEgo(platform = 'xhs', options = {}) {
  const state = { active: false, clicks: [], visits: [], requests: [], api: [], finishes: [], labels: [], evaluations: [] }
  let location
  const page = {
    async goto(url, config) {
      state.visits.push(url)
      assert.ok(config.timeout > 0 && config.timeout <= 15_000)
      if (options.gotoHangs) return new Promise(() => {})
      location = new URL(platform === 'wechat' ? 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&token=private-token' : url)
    },
    async evaluate(fn, arg) {
      state.evaluations.push(arg)
      if (options.evaluateHangs) return new Promise(() => {})
      const value = await runInNewContext(`(${fn})(arg)`, {
        arg, location, document: documentFor(platform, options, state), URL, AbortSignal,
        window: { wx: { data: options.nativeData || {} } },
        getComputedStyle: () => ({ visibility: 'visible' }),
        fetch: async (url, config) => {
          state.api.push([url, config.method])
          assert.equal(config.credentials, 'same-origin')
          assert.equal(config.redirect, 'error')
          if (options.apiStatus === 401) return { status: 401 }
          return { ok: true, json: async () => ({ code: 0, data: {
            userName: options.apiName || '测试创作者', userId: options.switchId && state.api.length > 1 ? 'a'.repeat(24) : userId,
            cookie: 'api-secret', token: 'api-secret',
          } }) }
        },
      })
      return value == null ? value : JSON.parse(JSON.stringify(value))
    },
  }
  const space = { spaceId: 72, page(label) { state.labels.push(label); return page }, async finish(value) {
    state.finishes.push(value)
    if (options.finishHangs) return new Promise(() => {})
  } }
  const dependencies = {
    fetch: async (url, config) => {
      state.requests.push([String(url), config.method])
      assert.equal(config.redirect, 'error')
      if (options.taskHangs) return new Promise(() => {})
      return { ok: true, json: async () => options.jsonHangs ? new Promise(() => {}) : { task: options.task || task(platform) } }
    },
    profiles: async () => { if (options.profilesThrow) throw Error('private-error'); return options.profiles ?? [{ id: 'profile-receipt' }] },
    listTaskSpaces: async () => options.spaces ?? [{ id: 72, profileId: 'profile-receipt' }],
    inspectAccount: async (page, platform) => {
      assert.equal(platform, 'wechat'); state.nativeReads = (state.nativeReads || 0) + 1
      if (options.realNative) return (await import('../scripts/browser-account-session.mjs')).inspectAccount(page, platform)
      return options.nativeIdentity || { error: 'account_unverified' }
    },
    taskSpace: async (name, config) => {
      state.name = name
      state.openConfig = config
      if (options.openHangs) return new Promise(() => {})
      if (options.lateOpen) return new Promise(resolve => { state.resolveOpen = () => resolve(space) })
      return space
    },
  }
  return { state, page, dependencies, run: () => runPublishedReceipt(params, { ...dependencies, timeoutMs: options.timeoutMs || 3000 }) }
}

test('serialized readers use real selectors and omit API extras and wechat session query parameters', async () => {
  for (const platform of ['xhs', 'wechat']) {
    const f = stubEgo(platform)
    await f.page.goto(platform === 'xhs' ? 'https://creator.xiaohongshu.com/new/note-manager' : 'https://mp.weixin.qq.com/', { timeout: 1000 })
    f.state.active = true
    const observed = await f.page.evaluate(inspectPublishedList, { platform })
    const result = decide(platform, observed)
    assert.ok(result.receipt)
    assert.equal(observed.rows[0].title, platform === 'xhs' ? xhsTitle : wxTitle)
    assert.ok(!JSON.stringify(observed).includes('secret'))
    assert.ok(!JSON.stringify(observed).includes('private-token'))
    assert.equal(f.state.clicks.length, 0)
  }
})

test('ego runner reads only the original task and a new fixed-route page, selects published, and always closes it', async t => {
  const started = performance.now()
  t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  for (const platform of ['xhs', 'wechat']) {
    const f = stubEgo(platform), result = await f.run()
    assert.ok(result.receipt)
    assert.deepEqual(f.state.requests, [['http://127.0.0.1:8789/api/agent/tasks/task-a1b2', 'GET']])
    assert.equal(f.state.name, `Published receipt ${id}`)
    assert.deepEqual(f.state.labels, ['p1'])
    assert.deepEqual(f.state.visits, [platform === 'xhs' ? 'https://creator.xiaohongshu.com/new/note-manager' : 'https://mp.weixin.qq.com/'])
    assert.deepEqual(f.state.clicks, platform === 'xhs' ? ['已发布'] : [])
    assert.ok(f.state.api.every(([url, method]) => url === '/api/galaxy/user/info' && method === 'GET'))
    assert.deepEqual(f.state.finishes, [{ keep: [] }])
    assert.ok(!JSON.stringify(f.state).includes('original-publish-page'))
  }
})

test('runner closes its page on login, identity mismatch and changed native identity', async () => {
  for (const [options, expected] of [[{ apiStatus: 401 }, 'login'], [{ apiName: '其他账号' }, 'account_mismatch'],
    [{ pageName: '其他账号' }, 'account_mismatch'], [{ switchId: true }, 'account_mismatch']]) {
    const f = stubEgo('xhs', options)
    assert.equal((await f.run()).outcome, expected)
    assert.deepEqual(f.state.finishes, [{ keep: [] }])
  }
})

test('invalid context and unsupported desk addresses open no page and send no requests to arbitrary paths', async () => {
  for (const data of [{ task: 'task-abc/../../plans', desk: params.get('desk') }, { task: id, desk: 'http://localhost:8789' },
    { task: id, desk: 'https://127.0.0.1:8789' }, { task: id, desk: 'http://127.0.0.1:65536' },
    { task: id, desk: 'http://127.0.0.1:8789/editor' }, { task: id, desk: 'http://127.0.0.1:8789@evil.invalid' }]) {
    const f = stubEgo()
    assert.equal((await runPublishedReceipt(new URLSearchParams(data), f.dependencies)).outcome, 'unavailable')
    assert.deepEqual(f.state.requests, [])
    assert.equal(f.state.name, undefined)
  }
  const invalid = task(); invalid.result.expectedAccount = ''; invalid.details.channel.account = ''
  const f = stubEgo('xhs', { task: invalid })
  assert.equal((await f.run()).outcome, 'unavailable')
  assert.equal(f.state.name, undefined)
})

test('timeouts cover task fetch, JSON body, space creation, navigation, evaluation and cleanup', async () => {
  for (const failure of ['taskHangs', 'jsonHangs', 'openHangs', 'gotoHangs', 'evaluateHangs']) {
    const f = stubEgo('xhs', { [failure]: true, timeoutMs: 40 }), start = performance.now()
    assert.deepEqual(await f.run(), { outcome: 'unavailable', reason: 'timeout' }, failure)
    assert.ok(performance.now() - start < 1000, failure)
    assert.equal(f.state.finishes.length, ['gotoHangs', 'evaluateHangs'].includes(failure) ? 1 : 0)
  }
  const f = stubEgo('xhs', { apiStatus: 401, finishHangs: true, timeoutMs: 40 })
  assert.deepEqual(await f.run(), { outcome: 'unavailable', reason: 'timeout' })
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
})

test('late space creation is still closed and never navigated after timeout', async () => {
  const f = stubEgo('xhs', { lateOpen: true, timeoutMs: 40 })
  assert.equal((await f.run()).reason, 'timeout')
  f.state.resolveOpen()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
  assert.deepEqual(f.state.visits, [])
})

function boundTask(platform = 'xhs') {
  const t = task(platform)
  t.result.accountBinding = { version: 1, id: 'account-fixture', platform, account: '旧昵称', profileId: 'profile-receipt', profileName: '测试环境',
    nativeType: platform === 'xhs' ? 'xhs.user' : 'wechat.original', nativeId: platform === 'xhs' ? userId : 'gh_ReceiptFixture',
    displayName: '旧昵称', verifiedAt: '2026-12-10 09:00:00', revision: 1 }
  t.result.expectedAccount = '历史昵称甲'
  t.details.channel = { account: '历史昵称乙', configuredAccount: '历史昵称丙' }
  return t
}

test('bound xhs uses native user ID; stale or changed nickname cannot block the same identity', () => {
  const ctx = parseTaskEvidence(boundTask()).context
  assert.ok(ctx)
  const v = view(); Object.assign(v.identity, { nativeType: 'xhs.user', nativeId: userId, name: '当前昵称', pageName: '旧页面昵称' })
  const result = decidePublishedReceipt(ctx, v, now)
  assert.equal(result.receipt.account, '当前昵称')
  assert.deepEqual(result.receipt.accountIdentity, { nativeType: 'xhs.user', nativeId: userId, profileId: 'profile-receipt' })
  v.identity.nativeId = 'a'.repeat(24)
  assert.equal(decidePublishedReceipt(ctx, v, now).outcome, 'account_mismatch')
  v.identity.nativeId = userId; v.identity.nativeType = 'wechat.original'
  assert.equal(decidePublishedReceipt(ctx, v, now).outcome, 'account_mismatch')
  delete v.identity.nativeId
  assert.equal(decidePublishedReceipt(ctx, v, now).outcome, 'unavailable')
})

test('malformed bindings never fall back to legacy name-based receipt checks', () => {
  for (const change of [t => { t.result.accountBinding = null }, t => { t.result.accountBinding.platform = 'wechat' },
    t => { t.result.accountBinding.profileId = '' }, t => { t.result.accountBinding.nativeId = 123 },
    t => { t.result.accountBinding.nativeType = 'xhs.nickname' }]) {
    const t = boundTask(); change(t)
    assert.deepEqual(parseTaskEvidence(t), { outcome: 'unavailable', reason: 'binding_unverified' })
  }
})

test('bound readers validate requested AND actual profiles before navigation and never retry default', async () => {
  for (const options of [{ profiles: [] }, { profilesThrow: true }, { profiles: [{ id: 'other' }] },
    { profiles: [{ id: 'profile-receipt' }, { id: 'profile-receipt' }] }, { spaces: [] }, { spaces: [{ id: 72 }] },
    { spaces: [{ id: 72, profileId: 'other' }] }, { spaces: [{ id: '72', profileId: 'profile-receipt' }] }]) {
    const f = stubEgo('xhs', { task: boundTask(), ...options })
    assert.deepEqual(await f.run(), { outcome: 'unavailable', reason: 'profile_unavailable' })
    assert.deepEqual(f.state.visits, [])
    if (f.state.name) {
      assert.deepEqual(f.state.openConfig, { profileId: 'profile-receipt' })
      assert.deepEqual(f.state.finishes, [{ keep: [] }])
    }
  }
  for (const field of ['profiles', 'listTaskSpaces']) {
    const f = stubEgo('xhs', { task: boundTask() }); f.dependencies[field] = undefined
    assert.equal((await f.run()).reason, 'profile_unavailable')
    assert.deepEqual(f.state.visits, [])
  }
})

test('damaged or unknown account protocols never open any published-receipt space', async () => {
  for (const protocol of [1, 0, 2, null, '1']) {
    const t = task(); t.result.accountProtocol = protocol
    if (protocol !== 1) t.result.accountBinding = boundTask().result.accountBinding
    const f = stubEgo('xhs', { task: t })
    assert.deepEqual(await f.run(), { outcome: 'unavailable', reason: 'binding_unverified' })
    assert.equal(f.state.name, undefined)
    assert.deepEqual(f.state.visits, [])
  }
})

test('bound xhs runner returns native identity and accepts API/page nickname changes', async t => {
  const started = performance.now(); t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  const f = stubEgo('xhs', { task: boundTask(), apiName: '新昵称', pageName: '旧昵称' })
  const result = await f.run()
  assert.equal(result.receipt.account, '新昵称')
  assert.deepEqual(result.receipt.accountIdentity, { nativeType: 'xhs.user', nativeId: userId, profileId: 'profile-receipt' })
  assert.deepEqual(f.state.openConfig, { profileId: 'profile-receipt' })
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
  const other = boundTask(); other.result.accountBinding.nativeId = 'a'.repeat(24)
  assert.equal((await stubEgo('xhs', { task: other }).run()).outcome, 'account_mismatch')
})

test('bound wechat requires inspectAccount strong original ID and cannot substitute a nickname', async t => {
  const started = performance.now(); t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  const nativeIdentity = { nativeType: 'wechat.original', nativeId: 'gh_ReceiptFixture', name: '当前公众号' }
  const f = stubEgo('wechat', { task: boundTask('wechat'), nativeIdentity })
  const result = await f.run()
  assert.equal(result.receipt.account, '当前公众号')
  assert.deepEqual(result.receipt.accountIdentity, { nativeType: 'wechat.original', nativeId: 'gh_ReceiptFixture', profileId: 'profile-receipt' })
  assert.ok(f.state.nativeReads > 1)
  assert.ok(result.receipt.evidence.includes('gh_ReceiptFixture'))
  for (const [identity, outcome] of [[{ error: 'account_unverified' }, 'unavailable'],
    [{ name: '测试公众号' }, 'unavailable'], [{ ...nativeIdentity, nativeId: 'gh_OtherFixture' }, 'account_mismatch']]) {
    const bad = stubEgo('wechat', { task: boundTask('wechat'), nativeIdentity: identity })
    assert.equal((await bad.run()).outcome, outcome)
    assert.deepEqual(bad.state.finishes, [{ keep: [] }])
  }
})

test('bound wechat integrates the actual identity inspector against wx.data; same nickname cannot mask another original ID', async t => {
  const started = performance.now(); t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  for (const [nativeData, expected] of [[{ user_name: 'gh_ReceiptFixture', nick_name: '测试公众号' }, 'published'],
    [{ user_name: 'gh_OtherFixture', nick_name: '测试公众号' }, 'account_mismatch'], [{ nick_name: '测试公众号' }, 'unavailable']]) {
    const f = stubEgo('wechat', { task: boundTask('wechat'), realNative: true, nativeData })
    const result = await f.run()
    if (expected === 'published') assert.equal(result.receipt.accountIdentity.nativeId, 'gh_ReceiptFixture')
    else assert.equal(result.outcome, expected)
    assert.deepEqual(f.state.finishes, [{ keep: [] }])
  }
})

test('import without task is silent; task-bearing executable import emits exactly the receipt protocol', async () => {
  const file = new URL('../scripts/published-receipt.mjs', import.meta.url)
  const exec = promisify(execFile)
  const silent = await exec(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(file.href)})`])
  assert.equal(silent.stdout, '')
  const executable = new URL(file); executable.search = params.toString()
  const fakeTask = task(); fakeTask.status = 'done'
  const source = `globalThis.fetch = async (url, init) => {
    if (init.method !== 'GET' || String(url) !== 'http://127.0.0.1:8789/api/agent/tasks/task-a1b2') throw Error('unexpected request');
    return {ok:true,json:async()=>(${JSON.stringify({ task: fakeTask })})};
  };
  globalThis.taskSpace = () => { throw Error('must not open browser') };
  await import(${JSON.stringify(executable.href)});`
  const output = await exec(process.execPath, ['--input-type=module', '-e', source])
  const lines = output.stdout.trim().split(/\r?\n/)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^PUBLISHED_RECEIPT_JSON=/)
  assert.equal(JSON.parse(lines[0].slice('PUBLISHED_RECEIPT_JSON='.length)).outcome, 'unavailable')
})
