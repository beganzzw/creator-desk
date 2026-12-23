import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { decideDouyinReceipt, firstParagraph, inspectDouyinList, parseDouyinPublishedTime, parseDouyinTask, runDouyinReceipt } from '../scripts/douyin-receipt.mjs'

// Synthetic values; execute the actual serialized reader, without a platform/browser.
const id = 'task-a1b2', uid = '7141234567890123456', aweme = '7581234567890123456', profileId = 'profile-douyin'
const entry = 'https://creator.douyin.com/creator-micro/content/manage'
const now = Date.parse('2026-12-10T02:10:00Z'), published = 1796867688
const params = new URLSearchParams({ task: id, desk: 'http://127.0.0.1:8789' })
const copy = value => structuredClone(value)
function task() {
  return { id, platform: 'douyin', mode: 'prepare', status: 'awaiting_user', result: {
    accountBinding: { version: 1, id: 'account-1', platform: 'douyin', account: '旧昵称', profileId, profileName: '抖音环境',
      nativeType: 'douyin.uid', nativeId: uid, displayName: '旧昵称', verifiedAt: '2026-12-10 09:00:00', revision: 1 },
    preparedMaterials: { title: '合成作品标题', body: '合成文案首段\n\n合成第二段。' }, expectedAccount: '旧昵称', handedOffAt: '2026-12-10 09:18:55',
  }, details: { channel: { account: '另一个历史昵称' } } }
}
const context = () => parseDouyinTask(task()).context
function view() {
  return { identity: { nativeType: 'douyin.uid', nativeId: uid, name: '当前昵称' }, ready: true, activeTab: '已发布',
    rows: [{ id: aweme, owner: uid, title: '合成作品标题', desc: '合成文案首段\n\n合成第二段。', publishTime: published,
      status: { in_reviewing: false, is_delete: false, private_status: 0 }, photo: false }] }
}
const decide = evidence => decideDouyinReceipt(context(), evidence, now)

test('bound tasks ignore historical nicknames and require a verified snapshot and handoff', () => {
  assert.equal(context().binding.nativeId, uid)
  for (const change of [t => { t.platform = 'xhs' }, t => { t.status = 'done' }, t => { t.id = 'task-abc/path' },
    t => { t.result.accountBinding = null }, t => { t.result.accountBinding.version = 2 },
    t => { t.result.accountBinding.nativeType = 'douyin.user' }, t => { t.result.accountBinding.nativeId = Number(uid) },
    t => { t.result.accountBinding.profileId = '' }, t => { t.result.handedOffAt = '2026-02-30 09:00' }]) {
    const t = task(); change(t)
    assert.equal(parseDouyinTask(t).outcome, 'unavailable')
  }
  const t = task(); t.result.manualPublished = true; delete t.result.handedOffAt
  assert.equal(parseDouyinTask(t).context.manualPublished, true)
  delete t.result.preparedMaterials
  t.mode = 'receipt'; t.details.materials = { title: '回执标题', body: '' }
  assert.equal(parseDouyinTask(t).context.title, '回执标题')
})

test('published receipt preserves 64-bit IDs, native nickname, Beijing minute and real seconds', () => {
  const result = decide(view())
  assert.equal(result.outcome, 'published')
  assert.deepEqual({ ...result.receipt, evidence: undefined }, { status: 'published', account: '当前昵称', submittedAt: '2026-12-10T09:54',
    url: `https://www.douyin.com/video/${aweme}`, nativeId: aweme, evidence: undefined,
    accountIdentity: { nativeType: 'douyin.uid', nativeId: uid, profileId } })
  assert.match(result.receipt.evidence, /1796867688.*2026-12-10 09:54:48/u)
  assert.ok(result.receipt.evidence.includes(uid))
  const photo = view(); photo.rows[0].photo = true
  assert.equal(decide(photo).receipt.url, `https://www.douyin.com/note/${aweme}`)
})

test('same nickname with a different native UID, type or row author fails closed', () => {
  for (const change of [v => { v.identity.nativeId = '7141234567890123457' },
    v => { v.identity.nativeType = 'xhs.user' }, v => { v.rows[0].owner = '7141234567890123457' }]) {
    const v = view(); change(v)
    assert.equal(decide(v).outcome, 'account_mismatch')
  }
  const renamed = view(); renamed.identity.name = '第三个昵称'
  assert.equal(decide(renamed).receipt.account, '第三个昵称')
})

test('unsafe numeric native IDs are refused, string 64-bit IDs remain exact', () => {
  for (const field of ['id', 'owner']) {
    const v = view(); v.rows[0][field] = Number(v.rows[0][field])
    assert.equal(decide(v).outcome, 'unavailable')
  }
  const v = view(); v.identity.nativeId = Number(uid)
  assert.equal(decide(v).outcome, 'unavailable')
  for (const invalid of ['', '0', '-1', '123.0', '1e10', '9'.repeat(21)]) {
    const v = view(); v.rows[0].id = invalid
    assert.equal(decide(v).outcome, 'unavailable')
  }
})

test('exact title OR original first paragraph matches; no prefix, placeholder or fuzzy match', () => {
  assert.equal(firstParagraph('  合成 首段 \n\n下一段'), '合成 首段')
  const caption = view(); caption.rows[0].title = ''
  assert.ok(decide(caption).receipt)
  const title = view(); title.rows[0].desc = '完全不同文案'
  assert.ok(decide(title).receipt)
  for (const text of ['合成文案', '合成文案首段续集', '无作品描述', '合成文案首段 #额外标签']) {
    const v = view(); v.rows[0].title = '合成作品标题续集'; v.rows[0].desc = text
    assert.equal(decide(v).reason, 'recent_list_only')
  }
  const duplicate = view(); duplicate.rows.push({ ...copy(duplicate.rows[0]), id: '7581234567890123457', publishTime: published - 86400 })
  assert.equal(decide(duplicate).outcome, 'ambiguous')
  duplicate.rows[1].title = ''; duplicate.rows[1].status.is_delete = true
  assert.equal(decide(duplicate).outcome, 'ambiguous')
})

test('review, deletion, privacy, scheduling, draft and unknown status cannot attest published', () => {
  for (const status of [null, {}, 'published', { in_reviewing: false }, { in_reviewing: true, is_delete: false },
    { in_reviewing: false, is_delete: true }, { in_reviewing: false, is_delete: false, private_status: 1 },
    { in_reviewing: false, is_delete: false, is_private: true }, { in_reviewing: false, is_delete: false, state: 'unknown' }]) {
    const v = view(); v.rows[0].status = status
    assert.equal(decide(v).outcome, 'unavailable')
  }
  for (const [field, outcome] of [['is_draft', 'draft'], ['is_scheduled', 'scheduled']]) {
    const v = view(); v.rows[0].status[field] = true
    assert.equal(decide(v).outcome, outcome)
  }
  for (const statusText of ['审核未通过', '待发布', '已下架', '仅自己可见']) {
    const v = view(); v.rows[0].statusText = statusText
    assert.equal(decide(v).outcome, 'unavailable')
  }
  for (const field of ['is_draft', 'is_scheduled']) {
    const v = view(); v.rows[0].status[field] = 'unknown'
    assert.equal(decide(v).outcome, 'unavailable')
  }
  const v = view(); v.activeTab = '全部'
  assert.equal(decide(v).reason, 'published_tab_unverified')
  v.activeTab = '已发布'; v.unreadable = true
  assert.equal(decide(v).reason, 'list_unverified')
})

test('manual published permits old actual time; ordinary receipt permits the handoff second; future/unknown always fail', () => {
  const v = view(); v.rows[0].publishTime = published - 86400
  assert.equal(decide(v).reason, 'before_handoff')
  const manual = { ...context(), manualPublished: true, handedOffAt: '' }
  assert.ok(decideDouyinReceipt(manual, v, now).receipt)
  assert.match(decideDouyinReceipt(manual, v, now).receipt.evidence, /手动已发核对/u)
  for (const time of [undefined, null, '', 0, '今天', published + 0.1, now / 1000 + 1, published * 1000, Number.MAX_SAFE_INTEGER]) {
    v.rows[0].publishTime = time
    assert.equal(decideDouyinReceipt(manual, v, now).outcome, 'no_time', String(time))
  }
  v.rows[0].publishTime = Date.parse('2026-12-10T01:18:55Z') / 1000
  assert.equal(decide(v).outcome, 'published')
  v.rows[0].publishTime -= 1
  assert.equal(decide(v).reason, 'before_handoff')
})

function element(innerText = '', selectors = {}, extra = {}) {
  return { innerText, getClientRects: () => [1], querySelectorAll: selector => selectors[selector] || [], closest: () => null,
    click() { throw Error('reader must never click') }, ...extra }
}
function documentFor(options, state) {
  const works = options.works ?? view().rows.map(row => ({ aweme_id: row.id, author: { uid: row.owner, secret: 'private-author' },
    item_title: row.title, desc: row.desc, publish_time: options.createOnly ? undefined : row.publishTime,
    create_time: options.createOnly ? published : 123, status_value: options.createOnly ? options.statusValue ?? 102 : undefined, status: row.status,
    statistics: { play_count: 99999 }, cookie: 'private-cookie', images: options.photo ? [{}] : [] }))
  const cards = works.map(work => element('无关时长 00:48\n无关播放量 9999', {
    '[class*="status-"],[class*="statusText"],[class*="status-text"]': options.statusText ? [element(options.statusText)] : [],
    '[class*="creator-work-card__publish-"]': options.createOnly ? [element(options.publishedText ?? '2026年12月10日 09:54')] : [],
  }, {
    __reactFiberFixture: { memoizedProps: { data: work }, return: null },
  }))
  const list = element(options.empty ? '暂无作品' : '', { '[class*="video-card-"]': cards })
  Object.defineProperty(list, 'scrollTop', { set() { throw Error('must not scroll') } })
  const panel = element('', {
    'button[class*="is-active-"],[role="tab"][aria-selected="true"],.semi-select-selection-text,.ant-select-selection-item': [element(options.nativeFilter ? '作品 (1)' : options.tab || '已发布')],
    'button[class*="is-active-"]': options.nativeFilter ? [element('作品 (1)')] : [],
    '[class*="manage-v2-status-select-"][role="combobox"]': options.nativeFilter ? [element(state.publishedSelected ? '已发布' : '审核状态', {}, {
      click() { state.clicks.push('open-published-filter'); state.filterOpen = true },
    })] : [],
    '[class*="list-scroll-"]': [list],
  })
  return element('', { '[class*="manage-v2-card-"]': [panel],
    '[role="listbox"] [role="option"]': state.filterOpen ? [element('已发布', {}, {
      click() { state.clicks.push('select-published-option'); state.filterOpen = false; state.publishedSelected = true },
    })] : [],
  })
}
function fixture(options = {}) {
  const state = { visits: [], gets: [], api: [], opens: [], finishes: [], listCalls: 0, clicks: [], filterOpen: false, publishedSelected: false }
  let location
  const page = {
    async goto(url, config) { assert.ok(config.timeout > 0 && config.timeout <= 15000); state.visits.push(url); location = new URL(options.route || url); if (options.gotoHangs) return new Promise(() => {}) },
    async evaluate(fn, arg) {
      if (options.evaluateHangs) return new Promise(() => {})
      const result = await runInNewContext(`(${fn})(arg)`, { arg, location, document: documentFor(options, state), URL, AbortSignal,
        getComputedStyle: () => ({ visibility: 'visible' }), fetch: async (url, config) => {
          state.api.push([url, config.method]); assert.equal(config.redirect, 'error'); assert.equal(config.credentials, 'same-origin')
          if (options.login) return { status: 401 }
          return { ok: true, json: async () => ({ status_code: 0, user: { uid: options.apiUid ?? uid, nickname: options.apiName || '当前昵称', token: 'private-token' } }) }
        } })
      return result == null ? result : JSON.parse(JSON.stringify(result))
    },
  }
  const space = { spaceId: 71, page: label => { assert.equal(label, 'p1'); return page }, async finish(args) { state.finishes.push(args) } }
  const dependencies = {
    fetch: async (url, config) => { state.gets.push([String(url), config.method]); assert.equal(config.redirect, 'error'); return { ok: true, json: async () => ({ task: options.task || task() }) } },
    profiles: async () => { if (options.profilesThrow) throw Error('private-error'); return options.profiles ?? [{ id: profileId }] },
    listTaskSpaces: async () => { state.listCalls++; return options.spaces ?? [{ id: 71, profileId: options.lateWrongProfile && state.listCalls > 1 ? 'other' : profileId }] },
    taskSpace: async (...args) => { state.opens.push(args); if (options.lateOpen) return new Promise(resolve => { state.resolveOpen = () => resolve(space) }); return space },
  }
  return { state, page, dependencies, run: () => runDouyinReceipt(params, { ...dependencies, timeoutMs: options.timeoutMs || 3000 }) }
}

test('serialized callback reads native UID/fiber fields only, preserving 64-bit strings and photos', async () => {
  for (const photo of [false, true]) {
    const f = fixture({ photo })
    await f.page.goto(entry, { timeout: 1000 })
    const observed = await f.page.evaluate(inspectDouyinList)
    assert.ok(decide(observed).receipt)
    assert.equal(observed.rows[0].photo, photo)
    assert.ok(!JSON.stringify(observed).includes('private-'))
    assert.ok(!JSON.stringify(observed).includes('statistics'))
    assert.deepEqual(f.state.api, [['/web/api/media/user/info/', 'GET']])
  }
  const rejected = fixture({ statusText: '审核未通过' }); await rejected.page.goto(entry, { timeout: 1000 })
  assert.equal(decide(await rejected.page.evaluate(inspectDouyinList)).outcome, 'unavailable')
  const unsafe = fixture({ apiUid: Number(uid) }); await unsafe.page.goto(entry, { timeout: 1000 })
  assert.equal(await unsafe.page.evaluate(inspectDouyinList), null)
  const noPublishTime = fixture({ works: [{ aweme_id: aweme, desc: '合成文案首段', author: { uid }, item_title: '合成作品标题',
    create_time: published, status: { in_reviewing: false, is_delete: false } }] })
  await noPublishTime.page.goto(entry, { timeout: 1000 })
  assert.equal(decide(await noPublishTime.page.evaluate(inspectDouyinList)).outcome, 'no_time')
})

test('create_time requires native published state, selected published filter and the dedicated displayed publication time', () => {
  assert.equal(parseDouyinPublishedTime('2026年12月10日 09:54').time, '2026-12-10T09:54:00')
  for (const text of ['2026年02月30日 09:54', '今天 09:54', '上传于2026年12月10日 09:54', '2026年12月10日 09:54 私密']) {
    assert.equal(parseDouyinPublishedTime(text), null)
  }
  const evidence = view(); evidence.publishedFilterVerified = true
  Object.assign(evidence.rows[0], { publishTime: null, createTime: published, statusValue: 102, publishedText: '2026年12月10日 09:54' })
  const result = decide(evidence)
  assert.equal(result.outcome, 'published')
  assert.equal(result.receipt.submittedAt, '2026-12-10T09:54')
  assert.match(result.receipt.evidence, /create_time 1796867688/u)
  assert.doesNotMatch(result.receipt.evidence, /平台 publish_time/u)
  for (const change of [v => { delete v.publishedFilterVerified }, v => { delete v.rows[0].statusValue },
    v => { v.rows[0].statusValue = 141 }, v => { delete v.rows[0].publishedText },
    v => { v.rows[0].publishedText = '2026年12月10日 09:53' }, v => { v.rows[0].publishedText = '2026年12月10日 09:54:47' },
    v => { v.rows[0].createTime = Number.MAX_SAFE_INTEGER }]) {
    const invalid = copy(evidence); change(invalid)
    assert.ok(!decide(invalid).receipt)
  }
  const ordinary = { ...context(), handedOffAt: '2026-12-10T09:54:48' }
  assert.ok(decideDouyinReceipt(ordinary, evidence, now).receipt)
  ordinary.handedOffAt = '2026-12-10T09:54:49'
  assert.equal(decideDouyinReceipt(ordinary, evidence, now).reason, 'before_handoff')
  const future = copy(evidence); future.rows[0].createTime = now / 1000 + 1
  assert.equal(decide(future).outcome, 'no_time')
})

test('native management adapter selects only the published status filter and corroborates create_time against the publish field', async t => {
  const started = performance.now(); t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  const f = fixture({ nativeFilter: true, createOnly: true })
  const result = await f.run()
  assert.equal(result.outcome, 'published')
  assert.deepEqual(f.state.clicks, ['open-published-filter', 'select-published-option'])
  assert.equal(result.receipt.nativeId, aweme)
  assert.equal(result.receipt.submittedAt, '2026-12-10T09:54')
  assert.match(result.receipt.evidence, /create_time/u)
  assert.deepEqual(f.state.visits, [entry])
  const mismatch = fixture({ nativeFilter: true, createOnly: true, apiUid: '7141234567890123457' })
  assert.equal((await mismatch.run()).outcome, 'account_mismatch')
  assert.deepEqual(mismatch.state.clicks, [])
  const badTime = fixture({ nativeFilter: true, createOnly: true, publishedText: '2026年12月10日 09:53' })
  assert.equal((await badTime.run()).outcome, 'no_time')
})

test('runner requests bound profile, verifies actual space twice, visits only fixed route and closes', async t => {
  const started = performance.now(); t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  const f = fixture(), result = await f.run()
  assert.equal(result.outcome, 'published')
  assert.deepEqual(f.state.gets, [['http://127.0.0.1:8789/api/agent/tasks/task-a1b2', 'GET']])
  assert.equal(f.state.opens.length, 1)
  assert.match(f.state.opens[0][0], /^Douyin receipt task-a1b2 /)
  assert.deepEqual(f.state.opens[0][1], { profileId })
  assert.deepEqual(f.state.visits, [entry])
  assert.ok(f.state.api.every(([url, method]) => url === '/web/api/media/user/info/' && method === 'GET'))
  assert.equal(f.state.listCalls, 2)
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
})

test('missing profiles, unavailable profiles, missing/mismatched actual profile never navigate or retry default', async () => {
  for (const options of [{ profiles: [] }, { profilesThrow: true }, { profiles: [{ id: 'other' }] },
    { profiles: [{ id: profileId }, { id: profileId }] }, { spaces: [] }, { spaces: [{ id: 71 }] },
    { spaces: [{ id: 71, profileId: 'other' }] }, { spaces: [{ id: '71', profileId }] }]) {
    const f = fixture(options)
    assert.deepEqual(await f.run(), { outcome: 'unavailable', reason: 'profile_unavailable' })
    assert.deepEqual(f.state.visits, [])
    assert.ok(f.state.opens.length <= 1)
    if (f.state.opens.length) assert.deepEqual(f.state.finishes, [{ keep: [] }])
  }
  for (const key of ['profiles', 'listTaskSpaces']) {
    const f = fixture(); f.dependencies[key] = undefined
    assert.equal((await f.run()).reason, 'profile_unavailable')
    assert.deepEqual(f.state.visits, [])
  }
})

test('runner refuses same nickname wrong UID, login, and late profile mismatch and always closes', async t => {
  const started = performance.now(); t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  for (const [options, expected] of [[{ apiUid: '7141234567890123457' }, 'account_mismatch'], [{ login: true }, 'login'],
    [{ lateWrongProfile: true }, 'unavailable']]) {
    const f = fixture(options), result = await f.run()
    assert.equal(result.outcome, expected)
    if (options.lateWrongProfile) assert.equal(result.reason, 'profile_unavailable')
    assert.deepEqual(f.state.finishes, [{ keep: [] }])
  }
})

test('invalid module parameters never contact arbitrary hosts; legacy tasks do not call profile APIs', async t => {
  for (const data of [{ task: id, desk: 'http://evil.invalid' }, { task: 'task-abc/path', desk: params.get('desk') },
    { task: id, desk: 'http://127.0.0.1:65536' }]) {
    const f = fixture()
    assert.equal((await runDouyinReceipt(new URLSearchParams(data), f.dependencies)).outcome, 'unavailable')
    assert.deepEqual(f.state.gets, [])
  }
  const legacy = task(); delete legacy.result.accountBinding; legacy.result.expectedAccount = '当前昵称'
  assert.equal(parseDouyinTask(legacy).reason, 'target_account_conflict')
  delete legacy.details.channel.account
  assert.equal(parseDouyinTask({ ...legacy, result: { ...legacy.result, expectedAccount: '' } }).reason, 'target_account_missing')
  const f = fixture({ task: legacy, profilesThrow: true })
  const started = performance.now(); t.mock.method(Date, 'now', () => now + Math.floor(performance.now() - started))
  assert.equal((await f.run()).outcome, 'published')
  assert.equal(f.state.opens[0].length, 1)
  assert.equal(f.state.listCalls, 0)
  assert.ok(!Object.hasOwn(decideDouyinReceipt(parseDouyinTask(legacy).context, view(), now).receipt, 'accountIdentity'))
})

test('damaged or unknown account protocols never open any task space', async () => {
  for (const protocol of [1, 0, 2, null, '1']) {
    const t = task(); t.result.accountProtocol = protocol
    if (protocol === 1) delete t.result.accountBinding
    const f = fixture({ task: t })
    assert.deepEqual(await f.run(), { outcome: 'unavailable', reason: 'binding_unverified' })
    assert.deepEqual(f.state.opens, [])
  }
})

test('timeouts and late space creation close only the reader-owned page', async () => {
  for (const failure of ['gotoHangs', 'evaluateHangs']) {
    const f = fixture({ [failure]: true, timeoutMs: 40 })
    assert.equal((await f.run()).reason, 'timeout')
    assert.deepEqual(f.state.finishes, [{ keep: [] }])
  }
  const f = fixture({ lateOpen: true, timeoutMs: 40 })
  assert.equal((await f.run()).reason, 'timeout')
  f.state.resolveOpen(); await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(f.state.visits, [])
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
})

test('import without task is silent; task-bearing URL emits exactly DOUYIN_RECEIPT_JSON', async () => {
  const file = new URL('../scripts/douyin-receipt.mjs', import.meta.url), exec = promisify(execFile)
  const silent = await exec(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(file.href)})`])
  assert.equal(silent.stdout, '')
  file.search = params.toString()
  const output = await exec(process.execPath, ['--input-type=module', '-e', `globalThis.fetch=async()=>({ok:true,json:async()=>({task:{status:'done'}})});globalThis.taskSpace=()=>{throw Error('must not open')};await import(${JSON.stringify(file.href)})`])
  assert.equal(output.stdout.trim().split(/\r?\n/).length, 1)
  assert.match(output.stdout, /^DOUYIN_RECEIPT_JSON=/)
  assert.equal(JSON.parse(output.stdout.trim().slice('DOUYIN_RECEIPT_JSON='.length)).outcome, 'unavailable')
})
