import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { accountEntries, nativeTypes, inspectAccount, main } from '../scripts/browser-account-session.mjs'
import { launchBrowserSession, readBrowserSession, readBrowserProfiles } from '../browser-session.mjs'

const profileId = 'profile-a'
const identity = { nativeType: 'douyin.uid', nativeId: '712345678901234567', name: '当前名字' }
const body = (id = identity.nativeId, name = identity.name) => ({ status_code: 0, user: { uid: id, nickname: name, token: 'DO_NOT_RETURN' } })
const input = extra => ({ action: 'inspect', platform: 'douyin', profileId, ...extra })
function element(innerText, extra = {}) {
  return { innerText, getClientRects: () => [{}], matches: () => false, closest: () => null, querySelectorAll: () => [], ...extra }
}
function browserPage(platform, options = {}) {
  const calls = []
  let current = options.url ?? accountEntries[platform]
  const nodes = () => typeof options.nodes === 'function' ? options.nodes(current) : options.nodes ?? {}
  const document = {
    body: { innerText: options.bodyText ?? '' },
    querySelectorAll: selector => nodes()[selector] ?? [],
    querySelector: selector => nodes()[selector]?.[0] ?? null,
  }
  return {
    label: 'p1', calls,
    async goto(url, opts) { calls.push(['goto', url, opts]); current = options.navigate ? options.navigate(url) : url },
    async evaluate(fn, arg) {
      calls.push(['evaluate', fn.name])
      if (options.evaluateError) throw options.evaluateError
      const loc = new URL(current)
      return vm.runInNewContext(`(${fn.toString()})(__argument)`, {
        __argument: arg, location: loc, URL, AbortSignal, document,
        window: options.window ?? {}, getComputedStyle: () => ({ visibility: 'visible' }),
        fetch: async (url, opts) => {
          calls.push(['fetch', url, opts])
          assert.equal(opts.method, 'GET')
          assert.equal(opts.redirect, 'error')
          assert.equal(opts.cache, 'no-store')
          if (options.fetchError) throw options.fetchError
          return { ok: (options.status ?? 200) === 200, status: options.status ?? 200, text: async () => options.settings, json: async () => options.api ?? body() }
        },
      }, { timeout: 1000 })
    },
  }
}
function fixture(options = {}) {
  const calls = [], spaces = new Map(), metadata = new Map(), pages = []
  let next = 100
  function add(row, labels = ['p1']) {
    metadata.set(row.id, { ownership: 'agent', createdBy: 'agent', name: `existing-${row.id}`, ...row })
    const page = browserPage(options.platform ?? 'douyin', options.page)
    pages.push(page)
    const space = {
      spaceId: row.id,
      async pages() { calls.push(['pages', row.id]); return labels.map(label => ({ label })) },
      page(label) { calls.push(['page', row.id, label]); return page },
      async handOff() {
        calls.push(['handOff', row.id])
        if (options.handoffError) throw Error('SECRET handoff error')
        metadata.get(row.id).ownership = 'agentDelegatedToUser'
      },
      async finish(opts) {
        calls.push(['finish', row.id, opts])
        if (options.cleanupError) throw Error('SECRET cleanup error')
        metadata.delete(row.id)
      },
    }
    spaces.set(row.id, space)
    return space
  }
  if (options.original) add(options.original, options.originalLabels)
  const runtime = {
    async profiles() {
      calls.push(['profiles'])
      if (options.profilesError) throw Error('SECRET profile error')
      return options.profiles ?? [{ id: profileId, name: '合成环境', isDefault: true, secret: 'DO_NOT_RETURN' }]
    },
    async listTaskSpaces() { calls.push(['list']); return [...metadata.values()].map(row => ({ ...row })) },
    async taskSpace(name, opts) {
      calls.push(['taskSpace', name, opts])
      if (typeof name === 'number') {
        if (!spaces.has(name)) throw Error('missing')
        if (metadata.get(name).ownership !== 'agent') throw Object.assign(Error('SDK paused'), { code: 'EGO_USER_CONTROL' })
        return spaces.get(name)
      }
      const id = next++
      return add({ id, name, profileId: options.createdProfile ?? opts.profileId, ...options.createdMetadata })
    },
    async takeOverTaskSpace(id) { calls.push(['takeOver', id]); metadata.get(id).ownership = 'agent'; return spaces.get(id) },
    async claimTaskSpace(id) { calls.push(['claim', id]); metadata.get(id).ownership = 'agent'; return spaces.get(id) },
  }
  return { runtime, calls, pages, metadata }
}
const events = (f, name) => f.calls.filter(call => call[0] === name)
const youtubeIdentity = { nativeType: 'youtube.channel', nativeId: 'UC' + 'a'.repeat(22), name: '当前频道' }
const knownVideoId = 'AbCde123_-x'
const editorUrl = id => `https://studio.youtube.com/video/${id}/edit`
const youtubeInput = extra => ({ action: 'prepare', taskId: 'task-yt123', platform: 'youtube', profileId,
  taskSpaceId: 7, pageLabel: 'p1', resume: true, expected: youtubeIdentity, videoId: knownVideoId, ...extra })
function youtubePageOptions(extra = {}) {
  const options = { channelId: youtubeIdentity.nativeId, ...extra }
  options.navigate = url => {
    if (url === accountEntries.youtube) return options.login ? 'https://accounts.google.com/signin' : `https://studio.youtube.com/channel/${options.channelId}`
    if (url.startsWith('https://studio.youtube.com/video/')) return options.editorLogin ? 'https://accounts.google.com/signin' : options.editorRedirect ?? url
    return url
  }
  options.nodes = url => ({
    'ytcp-navigation-drawer #entity-name': [element(options.name ?? youtubeIdentity.name)],
    'ytcp-video-metadata-editor, ytcp-video-info': new URL(url).pathname.startsWith('/video/') ?
      (options.editorVideos ?? [{ videoId: knownVideoId, channelId: youtubeIdentity.nativeId }]).map(video => element('', { video })) : [],
  })
  return options
}

test('nativeType identifiers agree with the platform contract; stickers has no stable identity adapter', async () => {
  assert.deepEqual(nativeTypes, {
    douyin: 'douyin.uid', xhs: 'xhs.user', bilibili: 'bilibili.mid', youtube: 'youtube.channel',
    channels: 'channels.finder', kuaishou: 'kuaishou.user', zhihu: 'zhihu.user', wechat: 'wechat.original',
  })
  assert.deepEqual(await inspectAccount({}, 'stickers'), { error: 'unsupported_platform' })
})

test('identity-only domestic GETs return stable IDs and never the raw account payload', async () => {
  const cases = [
    ['douyin', body('9007199254740993123'), '/web/api/media/user/info/', '9007199254740993123'],
    ['xhs', { code: 0, data: { userId: '567b42a9a40e18478db520c5', userName: '小红书', token: 'DO_NOT_RETURN' } }, '/api/galaxy/user/info', '567b42a9a40e18478db520c5'],
    ['bilibili', { code: 0, data: { isLogin: true, mid: 77099792, uname: 'B站', token: 'DO_NOT_RETURN' } }, 'https://api.bilibili.com/x/web-interface/nav', '77099792'],
    ['zhihu', { id: 'a'.repeat(32), name: '知乎', token: 'DO_NOT_RETURN' }, '/api/v4/me', 'a'.repeat(32)],
  ]
  for (const [platform, api, url, nativeId] of cases) {
    const page = browserPage(platform, { api })
    const result = await inspectAccount(page, platform)
    assert.equal(result.nativeType, nativeTypes[platform])
    assert.equal(result.nativeId, nativeId)
    assert.equal(typeof result.nativeId, 'string')
    assert.deepEqual(page.calls.filter(row => row[0] === 'fetch').map(row => row[1]), [url])
    assert.doesNotMatch(JSON.stringify(result), /token|DO_NOT_RETURN/)
    assert.equal(page.calls.some(row => row[0] === 'goto'), false)
  }
})

test('unsafe numeric identities are rejected before conversion for all numeric API readers', async () => {
  for (const value of [9007199254740993, Infinity, NaN, 1.5, 0, -1, null, {}, '1e19', '0', '900719925474099312345']) {
    const result = await inspectAccount(browserPage('douyin', { api: body(value) }), 'douyin')
    assert.deepEqual(result, { error: 'account_unverified' }, String(value))
  }
  assert.equal((await inspectAccount(browserPage('douyin', { api: body(123) }), 'douyin')).nativeId, '123')
  assert.deepEqual(await inspectAccount(browserPage('bilibili', { api: { code: 0, data: { isLogin: true, mid: 9007199254740993, uname: '名字' } } }), 'bilibili'), { error: 'account_unverified' })
})

test('auth failures, foreign origin and wrong route never fabricate identity or fetch another surface', async () => {
  for (const [options, error] of [
    [{ status: 401 }, 'login_required'], [{ status: 403 }, 'permission_denied'],
    [{ api: { status_code: 8, status_msg: '请先登录' } }, 'login_required'],
    [{ api: { status_code: 8, user: body().user } }, 'account_unverified'],
    [{ url: 'https://attacker.example/creator-micro/home' }, 'creator_page_unverified'],
    [{ url: 'https://creator.douyin.com/unrelated' }, 'creator_page_unverified'],
    [{ url: 'https://sso.douyin.com/' }, 'login_required'],
    [{ fetchError: Object.assign(Error('SECRET'), { name: 'TimeoutError' }) }, 'browser_timeout'],
  ]) {
    const page = browserPage('douyin', options)
    assert.deepEqual(await inspectAccount(page, 'douyin'), { error })
    if (options.url) assert.equal(page.calls.some(row => row[0] === 'fetch'), false)
  }
})

test('YouTube requires both a channel route and an entity name; nickname alone is insufficient', async () => {
  const platform = 'youtube', id = 'UC' + 'a'.repeat(22)
  const nodes = { 'ytcp-navigation-drawer #entity-name': [element('频道名字')] }
  assert.deepEqual(await inspectAccount(browserPage(platform, { url: `https://studio.youtube.com/channel/${id}/videos/upload`, nodes }), platform),
    { nativeType: 'youtube.channel', nativeId: id, name: '频道名字' })
  assert.deepEqual(await inspectAccount(browserPage(platform, { nodes }), platform), { error: 'account_unverified' })
  nodes['ytcp-navigation-drawer #entity-name'].push(element('另一个频道'))
  assert.deepEqual(await inspectAccount(browserPage(platform, { url: `https://studio.youtube.com/channel/${id}`, nodes }), platform), { error: 'account_unverified' })
})

test('Channels ID and nickname must be read from the same unambiguous account container', async () => {
  const id = element('视频号ID:\nsphDemo12345678')
  const parent = { querySelectorAll: () => [id] }
  const name = element('视频号名字', { closest: () => parent })
  const nodes = { '.finder-info-container h2.finder-nickname': [name] }
  const result = await inspectAccount(browserPage('channels', { nodes }), 'channels')
  assert.deepEqual(result, { nativeType: 'channels.finder', nativeId: 'sphDemo12345678', name: '视频号名字' })
  id.innerText = '视频号ID:'
  assert.deepEqual(await inspectAccount(browserPage('channels', { nodes }), 'channels'), { error: 'account_unverified' })
})

test('Kuaishou requires rendered Vue personalInfo userId and rejects unsafe Numbers and competing identities', async () => {
  const make = userId => element('快手名字\n其他内容', { __vue__: { $data: { personalInfo: { userId, userName: '快手名字', token: 'DO_NOT_RETURN' } } } })
  for (const [value, ok] of [['9007199254740993123', true], [123, true], [9007199254740993, false], [undefined, false]]) {
    const result = await inspectAccount(browserPage('kuaishou', { nodes: { '*': [make(value)] } }), 'kuaishou')
    assert.deepEqual(result, ok ? { nativeType: 'kuaishou.user', nativeId: String(value), name: '快手名字' } : { error: 'account_unverified' })
  }
  assert.deepEqual(await inspectAccount(browserPage('kuaishou', { nodes: { '*': [make('123'), make('456')] } }), 'kuaishou'), { error: 'account_unverified' })
})

test('Wechat requires gh_ original ID plus wx.data/DOM nickname agreement and excludes uin/token', async () => {
  const nodes = { '.mp_account_box .acount_box-nickname': [element('公众号名字')] }
  for (const [data, ok] of [
    [{ user_name: 'gh_test123', nick_name: '公众号名字', uin: 123, token: 'DO_NOT_RETURN' }, true],
    [{ user_name: '自定义微信号', nick_name: '公众号名字' }, false],
    [{ nick_name: '公众号名字' }, false],
    [{ user_name: 'gh_test123', nick_name: '别的名字' }, false],
    [{ user_name: 'gh_test123', nick_name: '公众号名字', nickname: '冲突名字' }, false],
  ]) {
    const result = await inspectAccount(browserPage('wechat', { url: 'https://mp.weixin.qq.com/cgi-bin/home?token=SECRET', nodes, window: { wx: { data } } }), 'wechat')
    assert.deepEqual(result, ok ? { nativeType: 'wechat.original', nativeId: 'gh_test123', name: '公众号名字' } : { error: 'account_unverified' })
    assert.doesNotMatch(JSON.stringify(result), /uin|token|SECRET|DO_NOT_RETURN/)
  }
})

test('profiles action is space-free, allowlisted and reports errors without leaking exceptions', async () => {
  const f = fixture()
  assert.deepEqual(await main({ action: 'profiles' }, f.runtime), { profiles: [{ id: profileId, name: '合成环境', isDefault: true }] })
  assert.deepEqual(f.calls, [['profiles']])
  for (const opts of [{ profilesError: true }, { profiles: [{ id: profileId }] }, { profiles: [{ id: profileId, name: 'a', isDefault: true }, { id: profileId, name: 'b', isDefault: false }] }]) {
    assert.deepEqual(await main({ action: 'profiles' }, fixture(opts).runtime), { profiles: [], error: 'profiles_unavailable' })
  }
})

test('unknown or omitted profiles never fall back to the default or create a space', async () => {
  for (const id of ['Profile 404', undefined, '', 1]) {
    const f = fixture()
    assert.deepEqual(await main(input({ profileId: id }), f.runtime), { status: 'error', profileId: typeof id === 'string' ? id : '', reason: 'profile_unavailable' })
    assert.equal(events(f, 'taskSpace').length, 0)
  }
})

test('a normal inspect uses the selected profile, checks identity only and closes its space', async () => {
  const f = fixture(), result = await main(input(), f.runtime)
  assert.deepEqual(result, { status: 'ok', profileId, identity })
  assert.deepEqual(events(f, 'taskSpace')[0][2], { profileId })
  assert.equal(events(f, 'finish').length, 1)
  assert.deepEqual(events(f, 'finish')[0][2], { keep: [] })
  assert.equal(f.metadata.size, 0)
})

test('expected identity strictly compares type and ID, allowing a changed name', async () => {
  for (const expected of [
    { nativeType: identity.nativeType, nativeId: identity.nativeId, name: '以前名字' },
    { nativeType: identity.nativeType, nativeId: '999' },
    { nativeType: 'bilibili.mid', nativeId: identity.nativeId },
  ]) {
    const f = fixture(), result = await main(input({ expected }), f.runtime)
    assert.equal(result.status, expected.nativeType === identity.nativeType && expected.nativeId === identity.nativeId ? 'ok' : 'error')
    if (result.status === 'error') assert.equal(result.reason, 'account_mismatch')
    assert.equal(events(f, 'finish').length, 1)
  }
  const f = fixture()
  assert.equal((await main(input({ expected: { ...identity, nativeId: 712345678901234567 } }), f.runtime)).reason, 'invalid_input')
  assert.equal(events(f, 'taskSpace').length, 0)
})

test('space action verifies metadata and page existence without identity, navigation, claim or new space', async () => {
  const f = fixture({ original: { id: 7, profileId, ownership: 'agent' }, originalLabels: ['p2'] })
  const result = await main({ action: 'space', profileId, taskSpaceId: 7, pageLabel: 'p2', expected: { nativeId: null } }, f.runtime)
  assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 7, pageLabel: 'p2' })
  assert.deepEqual(events(f, 'taskSpace'), [['taskSpace', 7, undefined]])
  for (const name of ['takeOver', 'claim', 'page', 'finish', 'handOff']) assert.equal(events(f, name).length, 0, name)
  assert.deepEqual(f.pages[0].calls, [])
})

test('delegated and user-owned spaces report a control requirement with metadata-verified coordinates, without SDK attach', async () => {
  for (const ownership of ['agentDelegatedToUser', 'user']) for (const action of ['space', 'inspect', 'prepare']) {
    const f = fixture({ original: { id: 7, profileId, ownership } })
    const result = await main(input({ action, taskId: 'task-123', taskSpaceId: 7, pageLabel: 'p1' }), f.runtime)
    assert.deepEqual(result, { status: 'error', profileId, taskSpaceId: 7, pageLabel: 'p1', reason: 'browser_control_required' })
    for (const name of ['taskSpace', 'pages', 'takeOver', 'claim', 'finish', 'handOff']) assert.equal(events(f, name).length, 0, name)
    assert.deepEqual(f.pages[0].calls, [])
  }
})

test('missing, unverified and cross-profile spaces are rejected before accessing their pages', async () => {
  for (const [original, reason] of [
    [undefined, 'task_space_unavailable'],
    [{ id: 7 }, 'task_space_profile_unverified'],
    [{ id: 7, profileId: 'Profile 2' }, 'task_space_profile_mismatch'],
  ]) {
    for (const action of ['space', 'inspect', 'prepare']) {
      const f = fixture({ original })
      const result = await main(input({ action, taskId: 'task-1', taskSpaceId: 7, pageLabel: 'p1' }), f.runtime)
      assert.equal(result.reason, reason)
      assert.equal('taskSpaceId' in result, false)
      assert.equal(events(f, 'taskSpace').length, 0)
      assert.equal(events(f, 'finish').length, 0)
    }
  }
  const f = fixture({ original: { id: 7, profileId }, originalLabels: ['p2'] })
  assert.equal((await main({ action: 'space', profileId, taskSpaceId: 7, pageLabel: 'p1' }, f.runtime)).reason, 'resume_page_missing')
  assert.equal(events(f, 'taskSpace').length, 1)
})

test('inspect with an existing page preserves it and performs identity checking in a disposable space', async () => {
  const f = fixture({ original: { id: 7, profileId, ownership: 'agent' } })
  const result = await main(input({ taskSpaceId: 7, pageLabel: 'p1', resume: true, expected: identity }), f.runtime)
  assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 7, pageLabel: 'p1', identity })
  assert.deepEqual(f.pages[0].calls, [])
  assert.equal(events(f, 'takeOver').length, 0)
  assert.equal(events(f, 'claim').length, 0)
  assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
  assert.equal(f.metadata.has(7), true)
})

test('new prepare retains the verified execution space and uses the exact task name', async () => {
  const f = fixture()
  const result = await main(input({ action: 'prepare', taskId: 'task-123' }), f.runtime)
  assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1', identity })
  assert.deepEqual(events(f, 'taskSpace'), [['taskSpace', '风筝发布 task-123', { profileId }]])
  assert.equal(events(f, 'finish').length, 0)
  assert.equal(f.metadata.has(100), true)
  assert.deepEqual(f.pages[0].calls.filter(row => row[0] === 'goto').map(row => row[1]), [accountEntries.douyin])
})

test('first prepare identity failures retain the verified execution page for explicit correction and resume', async () => {
  for (const [page, expected, reason] of [
    [{}, { ...identity, nativeId: '999' }, 'account_mismatch'],
    [{ api: body(undefined, '') }, undefined, 'account_unverified'],
  ]) {
    const f = fixture({ page })
    const result = await main(input({ action: 'prepare', taskId: 'task-123', ...(expected && { expected }) }), f.runtime)
    assert.deepEqual(result, { status: 'error', profileId, taskSpaceId: 100, pageLabel: 'p1', reason })
    assert.equal(events(f, 'finish').length, 0)
    assert.equal(f.metadata.has(100), true)
    assert.equal('identity' in result, false)
  }
})

test('a first wrong-account prepare can resume the same execution page after a manual account correction', async () => {
  const options = { page: { api: body('999') } }, f = fixture(options)
  const failed = await main(input({ action: 'prepare', taskId: 'task-123', expected: identity }), f.runtime)
  assert.deepEqual(failed, { status: 'error', profileId, taskSpaceId: 100, pageLabel: 'p1', reason: 'account_mismatch' })
  options.page.api = body()
  const resumed = await main(input({ action: 'prepare', taskId: 'task-123', taskSpaceId: 100, pageLabel: 'p1', resume: true, expected: identity }), f.runtime)
  assert.deepEqual(resumed, { status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1', identity })
  assert.equal(f.pages[0].calls.filter(row => row[0] === 'goto').length, 1)
  assert.deepEqual(events(f, 'finish').map(row => row[1]), [101])
  assert.equal(f.metadata.has(100), true)
})

test('existing-page account errors preserve the original coordinates and dispose only the independent check', async () => {
  for (const action of ['inspect', 'prepare']) for (const [page, reason] of [[{ api: body('999') }, 'account_mismatch'], [{ api: body(undefined, '') }, 'account_unverified']]) {
    const f = fixture({ original: { id: 7, profileId }, page })
    const result = await main(input({ action, taskId: 'task-123', taskSpaceId: 7, pageLabel: 'p1', expected: identity, ...(action === 'prepare' && { resume: true }) }), f.runtime)
    assert.deepEqual(result, { status: 'error', profileId, taskSpaceId: 7, pageLabel: 'p1', reason })
    assert.deepEqual(f.pages[0].calls, [])
    assert.equal(f.metadata.has(7), true)
    assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
  }
})

test('prepare resumes by ownership only with resume=true and never navigates the original editing page', async () => {
  for (const ownership of ['agent', 'agentDelegatedToUser', 'user']) {
    const f = fixture({ original: { id: 7, profileId, ownership }, originalLabels: ['p3'] })
    const result = await main(input({ action: 'prepare', taskId: 'task-123', taskSpaceId: 7, pageLabel: 'p3', resume: true }), f.runtime)
    assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 7, pageLabel: 'p3', identity })
    assert.equal(events(f, 'takeOver').length, Number(ownership === 'agentDelegatedToUser'))
    assert.equal(events(f, 'claim').length, Number(ownership === 'user'))
    assert.deepEqual(f.pages[0].calls, [])
    assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
    assert.equal(f.metadata.has(7), true)
  }
  const f = fixture({ original: { id: 7, profileId, ownership: 'agentDelegatedToUser' } })
  await main(input({ action: 'prepare', taskId: 'task-123', taskSpaceId: 7, pageLabel: 'p1' }), f.runtime)
  assert.equal(events(f, 'takeOver').length, 0)
  assert.deepEqual(f.pages[0].calls, [])
})

test('prepare resume rejects a missing original page and never starts another execution space', async () => {
  const f = fixture({ original: { id: 7, profileId, ownership: 'agentDelegatedToUser' }, originalLabels: [] })
  assert.equal((await main(input({ action: 'prepare', taskId: 'task-123', taskSpaceId: 7, pageLabel: 'p1', resume: true }), f.runtime)).reason, 'resume_page_missing')
  assert.equal(events(f, 'taskSpace').filter(row => typeof row[1] === 'string').length, 0)
})

test('a reused execution name without its explicit space ID is rejected', async () => {
  const f = fixture({ original: { id: 7, profileId, name: '风筝发布 task-123' } })
  assert.equal((await main(input({ action: 'prepare', taskId: 'task-123' }), f.runtime)).reason, 'task_space_required')
  assert.equal(events(f, 'taskSpace').length, 0)
})

test('created-space profile metadata is verified before navigation; wrong or missing metadata is not touched', async () => {
  for (const createdMetadata of [{ profileId: 'Profile 2' }, { profileId: undefined }]) {
    const f = fixture({ createdMetadata })
    const result = await main(input(), f.runtime)
    assert.equal(result.reason, createdMetadata.profileId ? 'task_space_profile_mismatch' : 'task_space_profile_unverified')
    assert.equal('taskSpaceId' in result, false)
    assert.deepEqual(f.pages[0].calls, [])
    assert.equal(events(f, 'finish').length, 0)
  }
})

test('login hands off and retains the actual login space for inspect and prepare', async () => {
  for (const action of ['inspect', 'prepare']) {
    const f = fixture({ page: { status: 401 } })
    const result = await main(input({ action, taskId: 'task-123' }), f.runtime)
    assert.deepEqual(result, { status: 'awaiting_login', profileId, taskSpaceId: 100, pageLabel: 'p1', reason: 'login_required' })
    assert.equal(events(f, 'handOff').length, 1)
    assert.equal(events(f, 'finish').length, 0)
    assert.equal('identity' in result, false)
  }
})

test('prepare login on resume hands off the original execution space and closes only its identity check', async () => {
  const f = fixture({ original: { id: 7, profileId, ownership: 'agentDelegatedToUser' }, originalLabels: ['p3'], page: { status: 401 } })
  const result = await main(input({ action: 'prepare', taskId: 'task-123', taskSpaceId: 7, pageLabel: 'p3', resume: true }), f.runtime)
  assert.deepEqual(result, { status: 'awaiting_login', profileId, taskSpaceId: 7, pageLabel: 'p3', reason: 'login_required' })
  assert.deepEqual(events(f, 'handOff').map(row => row[1]), [7])
  assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
  assert.deepEqual(f.pages[0].calls, [])
  assert.equal(f.metadata.get(7).ownership, 'agentDelegatedToUser')
})

test('identity errors and failed handoffs clean only the new space; cleanup failures are visible', async () => {
  for (const [opts, reason] of [
    [{ page: { status: 403 } }, 'permission_denied'],
    [{ page: { status: 401 }, handoffError: true }, 'login_handoff_failed'],
    [{ cleanupError: true }, 'cleanup_failed'],
  ]) {
    const f = fixture({ original: { id: 7, profileId }, ...opts })
    const result = await main(input({ taskSpaceId: 7, pageLabel: 'p1' }), f.runtime)
    assert.deepEqual(result, { status: 'error', profileId, taskSpaceId: 7, pageLabel: 'p1', reason })
    assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
    assert.equal(f.metadata.has(7), true)
    assert.deepEqual(f.pages[0].calls, [])
  }
})

test('a user-control stop performs no further page operation or cleanup', async () => {
  const f = fixture({ page: { evaluateError: Object.assign(Error('SECRET'), { code: 'EGO_USER_CONTROL' }) } })
  assert.equal((await main(input(), f.runtime)).reason, 'browser_control_required')
  assert.equal(events(f, 'finish').length, 0)
  assert.equal(events(f, 'handOff').length, 0)
})

test('YouTube recovery requires a valid known video ID and frozen native channel binding', async () => {
  for (const extra of [
    { videoId: 'short' }, { videoId: 'AbCde123_!x' }, { videoId: knownVideoId + '\n' }, { videoId: 123 },
    { action: 'inspect' }, { platform: 'douyin' }, { expected: undefined },
    { expected: { nativeType: 'douyin.uid', nativeId: youtubeIdentity.nativeId } },
    { expected: { nativeType: 'youtube.channel', nativeId: 'nickname' } },
  ]) {
    const f = fixture({ platform: 'youtube', page: youtubePageOptions() })
    assert.equal((await main(youtubeInput(extra), f.runtime)).reason, 'invalid_input')
    assert.equal(events(f, 'taskSpace').length, 0)
  }
})

test('a missing YouTube space is recovered by verified channel and native video fields, without an upload path', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions() })
  const result = await main(youtubeInput(), f.runtime)
  assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1', identity: youtubeIdentity, recoveredVideoId: knownVideoId })
  assert.deepEqual(events(f, 'taskSpace')[0][2], { profileId })
  assert.match(events(f, 'taskSpace')[0][1], /^风筝发布 task-yt123 恢复 AbCde123_-x /)
  assert.deepEqual(f.pages[0].calls.map(row => row.slice(0, 2)), [
    ['goto', accountEntries.youtube], ['evaluate', 'identityView'],
    ['goto', editorUrl(knownVideoId)], ['evaluate', 'youtubeVideoView'],
  ])
  assert.equal(events(f, 'finish').length, 0)
  assert.equal('requestedVideoId' in result, false)
})

test('a missing original page recovers into another execution space while preserving the original space', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 7, profileId, name: '风筝发布 task-yt123' }, originalLabels: [] })
  const result = await main(youtubeInput(), f.runtime)
  assert.equal(result.status, 'ok')
  assert.equal(result.taskSpaceId, 100)
  assert.equal(result.recoveredVideoId, knownVideoId)
  assert.deepEqual(f.pages[0].calls, [])
  assert.equal(f.metadata.has(7), true)
  assert.equal(events(f, 'finish').length, 0)
})

test('known-video recovery also handles a missing saved space reference', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions() })
  const result = await main(youtubeInput({ taskSpaceId: undefined, pageLabel: undefined }), f.runtime)
  assert.equal(result.status, 'ok')
  assert.equal(result.recoveredVideoId, knownVideoId)
})

test('a usable original YouTube page is never navigated or replaced when a known video ID is supplied', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 7, profileId }, originalLabels: ['p3'] })
  const result = await main(youtubeInput({ pageLabel: 'p3' }), f.runtime)
  assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 7, pageLabel: 'p3', identity: youtubeIdentity })
  assert.deepEqual(f.pages[0].calls, [])
  assert.deepEqual(f.pages[1].calls.filter(row => row[0] === 'goto').map(row => row[1]), [accountEntries.youtube])
  assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
})

test('known video IDs cannot bypass missing profiles, missing profile metadata or cross-profile spaces', async () => {
  for (const [options, extra, reason] of [
    [{}, { profileId: 'Profile 404' }, 'profile_unavailable'],
    [{ original: { id: 7 } }, {}, 'task_space_profile_unverified'],
    [{ original: { id: 7, profileId: 'Profile 2' } }, {}, 'task_space_profile_mismatch'],
  ]) {
    const f = fixture({ platform: 'youtube', page: youtubePageOptions(), ...options })
    const result = await main(youtubeInput(extra), f.runtime)
    assert.equal(result.reason, reason)
    assert.equal(events(f, 'taskSpace').length, 0)
    assert.equal('recoveredVideoId' in result, false)
  }
  const f = fixture({ platform: 'youtube', page: youtubePageOptions(), createdMetadata: { profileId: 'Profile 2' } })
  assert.equal((await main(youtubeInput(), f.runtime)).reason, 'task_space_profile_mismatch')
  assert.deepEqual(f.pages[0].calls, [])
})

test('a missing page in a user-controlled space cannot trigger replacement recovery', async () => {
  for (const ownership of ['agentDelegatedToUser', 'user', 'unassigned']) for (const resume of [false, true]) {
    const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 7, profileId, ownership }, originalLabels: [] })
    const result = await main(youtubeInput({ resume }), f.runtime)
    assert.equal(result.status, 'error')
    assert.equal(result.reason, resume && ownership !== 'unassigned' ? 'resume_page_missing' : 'browser_control_required')
    assert.equal(events(f, 'taskSpace').filter(row => typeof row[1] === 'string').length, 0)
    assert.equal('recoveredVideoId' in result, false)
    assert.deepEqual(f.pages[0].calls, [])
  }
  const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 7, profileId } })
  f.runtime.taskSpace = async () => { throw Object.assign(Error('user took control'), { code: 'EGO_USER_CONTROL' }) }
  assert.equal((await main(youtubeInput(), f.runtime)).reason, 'browser_control_required')
  assert.equal(f.metadata.size, 1)
})

test('occupied execution names cannot be bypassed by choosing a recovery name', async () => {
  for (const name of ['风筝发布 task-yt123', `风筝发布 task-yt123 恢复 ${knownVideoId} 11111111-1111-1111-1111-111111111111`, '洞察发布 task-yt123']) {
    const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 9, profileId, name } })
    assert.equal((await main(youtubeInput(), f.runtime)).reason, 'task_space_required')
    assert.equal(events(f, 'taskSpace').length, 0)
    assert.deepEqual(f.pages[0].calls, [])
  }
  const f = fixture({ platform: 'youtube', page: youtubePageOptions() })
  f.runtime.taskSpace = async () => { throw Object.assign(Error('occupied'), { code: 'EGO_TASK_SPACE_NAME_IN_USE' }) }
  assert.equal((await main(youtubeInput(), f.runtime)).reason, 'task_space_required')
})

test('wrong native channel prevents opening the known-video edit URL', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions({ channelId: 'UC' + 'b'.repeat(22) }) })
  const result = await main(youtubeInput(), f.runtime)
  assert.deepEqual(result, { status: 'error', profileId, taskSpaceId: 100, pageLabel: 'p1', requestedVideoId: knownVideoId, reason: 'account_mismatch' })
  assert.deepEqual(f.pages[0].calls.filter(row => row[0] === 'goto').map(row => row[1]), [accountEntries.youtube])
  assert.equal(events(f, 'finish').length, 0)
})

test('recovery requires the editor route and native video/channel fields to agree', async () => {
  for (const [options, reason] of [
    [{ editorRedirect: editorUrl('ZZZZZZZZZZZ') }, 'video_mismatch'],
    [{ editorVideos: [{ videoId: 'ZZZZZZZZZZZ', channelId: youtubeIdentity.nativeId }] }, 'video_mismatch'],
    [{ editorVideos: [{ videoId: knownVideoId, channelId: 'UC' + 'b'.repeat(22) }] }, 'account_mismatch'],
    [{ editorVideos: [{ videoId: knownVideoId }] }, 'video_unverified'],
    [{ editorVideos: [] }, 'video_unverified'],
    [{ editorVideos: [{ videoId: knownVideoId, channelId: youtubeIdentity.nativeId }, { videoId: 'ZZZZZZZZZZZ', channelId: youtubeIdentity.nativeId }] }, 'video_mismatch'],
  ]) {
    const f = fixture({ platform: 'youtube', page: youtubePageOptions(options) })
    const result = await main(youtubeInput(), f.runtime)
    assert.equal(result.reason, reason)
    assert.equal(result.taskSpaceId, 100)
    assert.equal(result.requestedVideoId, knownVideoId)
    assert.equal('recoveredVideoId' in result, false)
    assert.equal('identity' in result, false)
    assert.equal(events(f, 'finish').length, 0)
  }
})

test('login before channel verification preserves a requested video without claiming editor recovery', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions({ login: true }) })
  const result = await main(youtubeInput(), f.runtime)
  assert.deepEqual(result, { status: 'awaiting_login', profileId, taskSpaceId: 100, pageLabel: 'p1', requestedVideoId: knownVideoId, reason: 'login_required' })
  assert.deepEqual(f.pages[0].calls.filter(row => row[0] === 'goto').map(row => row[1]), [accountEntries.youtube])
  assert.deepEqual(events(f, 'handOff').map(row => row[1]), [100])
  assert.equal(events(f, 'finish').length, 0)
})

test('login continuations recover the same requested video in the retained space without starting an upload', async () => {
  for (const initialLogin of ['login', 'editorLogin']) {
    const options = youtubePageOptions({ [initialLogin]: true }), f = fixture({ platform: 'youtube', page: options })
    const waiting = await main(youtubeInput(), f.runtime)
    assert.equal(waiting.status, 'awaiting_login')
    assert.equal(waiting.requestedVideoId, knownVideoId)
    assert.equal(waiting.recoveredVideoId, undefined)
    options[initialLogin] = false
    const result = await main(youtubeInput({ taskSpaceId: waiting.taskSpaceId, pageLabel: waiting.pageLabel, recoverKnownVideo: true }), f.runtime)
    assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1', identity: youtubeIdentity, recoveredVideoId: knownVideoId })
    assert.deepEqual(events(f, 'takeOver').map(row => row[1]), [100])
    assert.deepEqual(events(f, 'finish').map(row => row[1]), [101])
    assert.deepEqual(f.pages[0].calls.filter(row => row[0] === 'goto').map(row => row[1]),
      initialLogin === 'login' ? [accountEntries.youtube, editorUrl(knownVideoId)] : [accountEntries.youtube, editorUrl(knownVideoId), editorUrl(knownVideoId)])
    assert.equal(f.metadata.has(100), true)
  }
})

test('a pending recovery cannot switch video IDs and a verified recovery editor is not navigated again', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions() })
  const recovered = await main(youtubeInput(), f.runtime)
  const before = f.pages[0].calls.filter(row => row[0] === 'goto').length
  assert.equal((await main(youtubeInput({ taskSpaceId: recovered.taskSpaceId, videoId: 'ZZZZZZZZZZZ', recoverKnownVideo: true }), f.runtime)).reason, 'video_mismatch')
  assert.equal(f.pages[0].calls.filter(row => row[0] === 'goto').length, before)
  assert.deepEqual(await main(youtubeInput({ taskSpaceId: recovered.taskSpaceId, recoverKnownVideo: true }), f.runtime), recovered)
  assert.equal(f.pages[0].calls.filter(row => row[0] === 'goto').length, before)
})

test('known-video continuation requires an explicit Boolean flag with a video ID and resume=true', async () => {
  for (const extra of [
    { recoverKnownVideo: true, videoId: undefined }, { recoverKnownVideo: true, resume: false },
    { recoverKnownVideo: true, resume: undefined }, { recoverKnownVideo: 'true' },
    { recoverKnownVideo: 1 }, { recoverKnownVideo: null },
  ]) {
    const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 7, profileId } })
    assert.equal((await main(youtubeInput(extra), f.runtime)).reason, 'invalid_input')
    assert.equal(events(f, 'taskSpace').length, 0)
    assert.deepEqual(f.pages[0].calls, [])
  }
})

test('a recovery-looking space name never grants navigation without the explicit continuation flag', async () => {
  for (const recoverKnownVideo of [undefined, false]) {
    const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 7, profileId,
      name: `风筝发布 task-yt123 恢复 ${knownVideoId} 11111111-1111-1111-1111-111111111111` } })
    const result = await main(youtubeInput({ recoverKnownVideo }), f.runtime)
    assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 7, pageLabel: 'p1', identity: youtubeIdentity })
    assert.deepEqual(f.pages[0].calls, [])
    assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
  }
})

test('explicit continuation uses the parent-selected recovery page after checking the frozen native channel', async () => {
  const f = fixture({ platform: 'youtube', page: youtubePageOptions(), original: { id: 7, profileId, name: '父任务登记的恢复空间' } })
  const result = await main(youtubeInput({ recoverKnownVideo: true }), f.runtime)
  assert.deepEqual(result, { status: 'ok', profileId, taskSpaceId: 7, pageLabel: 'p1', identity: youtubeIdentity, recoveredVideoId: knownVideoId })
  assert.deepEqual(f.pages[0].calls.filter(row => row[0] === 'goto').map(row => row[1]), [editorUrl(knownVideoId)])
  assert.deepEqual(events(f, 'finish').map(row => row[1]), [100])
  const wrong = fixture({ platform: 'youtube', page: youtubePageOptions({ channelId: 'UC' + 'b'.repeat(22) }), original: { id: 7, profileId } })
  const refused = await main(youtubeInput({ recoverKnownVideo: true }), wrong.runtime)
  assert.equal(refused.reason, 'account_mismatch')
  assert.equal(refused.requestedVideoId, knownVideoId)
  assert.deepEqual(wrong.pages[0].calls, [])
})

test('optional attempt UUIDs scope execution and inspection names without appearing in results', async () => {
  const attemptId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  for (const invalid of ['', null, 123, 'run-token', attemptId + '\n']) {
    const f = fixture()
    assert.equal((await main(input({ action: 'prepare', taskId: 'task-123', attemptId: invalid }), f.runtime)).reason, 'invalid_input')
    assert.equal(events(f, 'taskSpace').length, 0)
  }
  const execution = fixture()
  const prepared = await main(input({ action: 'prepare', taskId: 'task-123', attemptId }), execution.runtime)
  assert.equal(prepared.status, 'ok')
  assert.equal(events(execution, 'taskSpace')[0][1], `风筝发布 task-123 ${attemptId}`)
  assert.equal('attemptId' in prepared, false)
  const inspection = fixture()
  const inspected = await main(input({ taskId: 'task-123', attemptId }), inspection.runtime)
  assert.equal(inspected.status, 'ok')
  assert.equal(events(inspection, 'taskSpace')[0][1], `风筝账号核验 task-123 ${attemptId}`)
  assert.equal('attemptId' in inspected, false)
  const noTask = fixture()
  assert.equal((await main(input({ attemptId }), noTask.runtime)).status, 'ok')
  assert.match(events(noTask, 'taskSpace')[0][1], /^风筝账号核验 douyin /)
})

test('login continuation checks under the new attempt while preserving the previous attempt recovery space', async () => {
  const firstAttempt = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', nextAttempt = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const options = youtubePageOptions({ login: true }), f = fixture({ platform: 'youtube', page: options })
  const waiting = await main(youtubeInput({ attemptId: firstAttempt }), f.runtime)
  assert.equal(waiting.status, 'awaiting_login')
  assert.equal(waiting.requestedVideoId, knownVideoId)
  const originalName = f.metadata.get(waiting.taskSpaceId).name
  assert.ok(originalName.startsWith(`风筝发布 task-yt123 ${firstAttempt} 恢复 ${knownVideoId} `))
  options.login = false
  const recovered = await main(youtubeInput({ taskSpaceId: waiting.taskSpaceId, pageLabel: waiting.pageLabel,
    recoverKnownVideo: true, attemptId: nextAttempt }), f.runtime)
  assert.equal(recovered.recoveredVideoId, knownVideoId)
  assert.equal(recovered.taskSpaceId, waiting.taskSpaceId)
  assert.equal(f.metadata.get(waiting.taskSpaceId).name, originalName)
  assert.equal(events(f, 'taskSpace').find(row => row[1] === `风筝账号核验 task-yt123 ${nextAttempt}`)?.length > 0, true)
  assert.deepEqual(events(f, 'finish').map(row => row[1]), [101])
  assert.equal('attemptId' in recovered, false)
})

function bridgeFixture(t, handler) {
  const invocations = []
  t.mock.method(childProcess, 'execFile', (binary, args, opts, callback) => {
    const script = new URL(args[2].match(/^await import\('([^']+)'\)$/)[1])
    const job = JSON.parse(Buffer.from(script.searchParams.get('input64'), 'base64url').toString('utf8'))
    const child = new EventEmitter()
    child.kill = () => { child.killed = true; return true }
    const invocation = { binary, args, opts, callback, job, child }
    invocations.push(invocation)
    queueMicrotask(() => handler?.(invocation))
    return child
  })
  return invocations
}
const marker = result => 'BROWSER_ACCOUNT_JSON=' + JSON.stringify(result)

test('bridge uses structured arguments, env binary, a 70 second bound and strips unknown output fields', async t => {
  const old = process.env.CREATOR_DESK_EGO_BROWSER
  process.env.CREATOR_DESK_EGO_BROWSER = 'C:/path with spaces/ego-browser.exe'
  t.after(() => old === undefined ? delete process.env.CREATOR_DESK_EGO_BROWSER : process.env.CREATOR_DESK_EGO_BROWSER = old)
  const calls = bridgeFixture(t, ({ callback, job }) => callback(null, 'unrelated SECRET log\n' + marker({ status: 'ok', profileId, identity: { ...identity, token: 'SECRET' }, token: 'SECRET' }), ''))
  const malicious = "task'); process.exit(); //`$(echo SECRET)\n中文"
  const result = await readBrowserSession(input({ taskId: malicious }))
  assert.deepEqual(result, { status: 'ok', profileId, identity })
  assert.equal(calls[0].binary, process.env.CREATOR_DESK_EGO_BROWSER)
  assert.equal(calls[0].opts.shell, false)
  assert.equal(calls[0].opts.timeout, 70000)
  assert.equal(calls[0].opts.maxBuffer, 128 * 1024)
  assert.equal(calls[0].job.taskId, malicious)
  assert.doesNotMatch(calls[0].args[2], /process.exit|echo SECRET|中文/)
  assert.doesNotMatch(JSON.stringify(result), /SECRET|token/)
})

test('login always hands off a fresh official entry, even when already signed in', async t => {
  const f = fixture({ profiles: [{ id: profileId, name: '指定环境', isDefault: false }] })
  bridgeFixture(t, async ({ callback, job }) => callback(null, marker(await main(job, f.runtime))))
  for (const taskSpaceId of [100, 101]) {
    assert.deepEqual(await readBrowserSession(input({ action: 'login' })), {
      status: 'awaiting_login', reason: 'login_required', profileId, taskSpaceId, pageLabel: 'p1',
    })
    assert.deepEqual(f.pages.at(-1).calls, [['goto', accountEntries.douyin, { timeout: 15000 }]])
    assert.deepEqual(events(f, 'taskSpace').at(-1)[2], { profileId })
    assert.equal(f.metadata.get(taskSpaceId).ownership, 'agentDelegatedToUser')
  }
  assert.equal(events(f, 'finish').length, 0)
})

test('check reads current identity and repeated signed-out checks never hand off or touch the login space', async t => {
  const page = { api: body('123', '新名字') }
  const f = fixture({ page, original: { id: 7, profileId, ownership: 'agentDelegatedToUser' } })
  bridgeFixture(t, async ({ callback, job }) => callback(null, marker(await main(job, f.runtime))))
  const check = () => readBrowserSession(input({ action: 'check' }))
  assert.deepEqual(await check(), { status: 'ok', profileId, identity: { ...identity, nativeId: '123', name: '新名字' } })
  page.status = 401
  for (let i = 0; i < 2; i++) assert.deepEqual(await check(), { status: 'error', profileId, reason: 'login_required' })
  assert.deepEqual(events(f, 'finish'), [100, 101, 102].map(id => ['finish', id, { keep: [] }]))
  assert.deepEqual([...f.metadata.keys()], [7])
  assert.deepEqual(f.pages[0].calls, [])
  for (const name of ['handOff', 'takeOver', 'claim']) assert.equal(events(f, name).length, 0)
})

test('login and check reject extra parameters before launch and before runtime access', async t => {
  const calls = bridgeFixture(t, ({ callback }) => callback(null, ''))
  const f = fixture()
  for (const action of ['login', 'check']) {
    for (const extra of [{ taskSpaceId: 7 }, { pageLabel: 'p1' }, { url: 'https://example.org/' },
      { expected: identity }, { resume: false }, { taskId: 'old' }, { videoId: knownVideoId }, { platform: ['douyin'] }]) {
      const job = input({ action, ...extra })
      const error = { status: 'error', profileId, reason: 'invalid_input' }
      assert.deepEqual(await readBrowserSession(job), error)
      assert.deepEqual(await main(job, f.runtime), error)
    }
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(f.calls, [])
})

test('login and check require an available profile and a verified new space', async () => {
  for (const action of ['login', 'check']) {
    for (const [options, reason] of [
      [{ profiles: [] }, 'profile_unavailable'],
      [{ createdProfile: 'other' }, 'task_space_profile_mismatch'],
      [{ original: { id: 100, profileId } }, 'task_space_required'],
    ]) {
      const f = fixture(options)
      assert.deepEqual(await main(input({ action }), f.runtime), { status: 'error', profileId, reason })
      for (const name of ['pages', 'handOff', 'finish']) assert.equal(events(f, name).length, 0)
    }
  }
})

test('failed login handoff and failed checks dispose their space and report cleanup errors', async () => {
  for (const [action, options, reason] of [
    ['login', { handoffError: true }, 'login_handoff_failed'],
    ['check', { page: { status: 403 } }, 'permission_denied'],
    ['check', { cleanupError: true }, 'cleanup_failed'],
  ]) {
    const f = fixture(options)
    assert.deepEqual(await main(input({ action }), f.runtime), { status: 'error', profileId, reason })
    assert.deepEqual(events(f, 'finish'), [['finish', 100, { keep: [] }]])
  }
})

test('bridge rejects mixed login and check responses', async t => {
  const coordinates = { taskSpaceId: 100, pageLabel: 'p1' }
  let response
  bridgeFixture(t, ({ callback }) => callback(null, marker({ profileId, ...response })))
  for (const [action, value] of [
    ['login', { status: 'ok', identity }],
    ['login', { status: 'error', reason: 'login_required', ...coordinates }],
    ['check', { status: 'awaiting_login', reason: 'login_required', ...coordinates }],
    ['check', { status: 'ok', identity, ...coordinates }],
  ]) {
    response = value
    assert.equal((await readBrowserSession(input({ action }))).reason, 'unverified_result')
  }
})

test('bridge profile listing uses no implicit inspect and filters profile fields', async t => {
  const calls = bridgeFixture(t, ({ callback }) => callback(null, marker({ profiles: [{ id: profileId, name: '合成环境', isDefault: true, token: 'SECRET' }] }), ''))
  assert.deepEqual(await readBrowserProfiles(), { profiles: [{ id: profileId, name: '合成环境', isDefault: true }] })
  assert.deepEqual(calls[0].job, { action: 'profiles' })
})

test('bridge accepts space action with no identity and rejects a different returned page', async t => {
  const calls = bridgeFixture(t, ({ callback, job }) => callback(null, marker({ status: 'ok', profileId, taskSpaceId: 7, pageLabel: job.pageLabel === 'p1' ? 'p1' : 'p9' }), ''))
  assert.deepEqual(await readBrowserSession({ action: 'space', profileId, taskSpaceId: 7, pageLabel: 'p1' }), { status: 'ok', profileId, taskSpaceId: 7, pageLabel: 'p1' })
  assert.equal((await readBrowserSession({ action: 'space', profileId, taskSpaceId: 7, pageLabel: 'p2' })).reason, 'unverified_result')
  assert.equal(calls.length, 2)
})

test('bridge rejects malformed, duplicate, overbounded, unsafe and mismatched account results', async t => {
  const good = { status: 'ok', profileId, identity }
  const replies = [
    ['no marker'], ['BROWSER_ACCOUNT_JSON={'], [marker(good) + '\n' + marker(good)],
    [marker({ ...good, profileId: 'Profile 2' })],
    [marker({ ...good, identity: { ...identity, nativeId: 9007199254740993 } })],
    [marker({ ...good, identity: { ...identity, nativeId: 123 } })],
    [marker({ status: 'error', profileId, reason: 'SECRET raw message' })],
    ['x'.repeat(128 * 1024 + 1) + marker(good)],
  ]
  let next = 0
  bridgeFixture(t, ({ callback }) => callback(null, replies[next++][0], ''))
  for (const _ of replies) assert.equal((await readBrowserSession(input())).reason, 'unverified_result')
})

test('bridge preserves recoverable error coordinates, rejects unrelated spaces, and retains no identity on failure', async t => {
  bridgeFixture(t, ({ callback, job }) => callback(null, marker({ status: 'error', profileId, taskSpaceId: 7, pageLabel: 'p1',
    reason: job.action === 'prepare' ? 'account_unverified' : 'browser_control_required', debug: 'SECRET' }), ''))
  assert.deepEqual(await readBrowserSession(input({ action: 'prepare', taskId: 'task-123' })),
    { status: 'error', profileId, taskSpaceId: 7, pageLabel: 'p1', reason: 'account_unverified' })
  assert.deepEqual(await readBrowserSession({ action: 'space', profileId, taskSpaceId: 7, pageLabel: 'p1' }),
    { status: 'error', profileId, taskSpaceId: 7, pageLabel: 'p1', reason: 'browser_control_required' })
  assert.equal((await readBrowserSession(input({ taskSpaceId: 8, pageLabel: 'p1' }))).reason, 'unverified_result')
})

test('bridge independently enforces expected identity and original-space correspondence', async t => {
  bridgeFixture(t, ({ callback }) => callback(null, marker({ status: 'ok', profileId, taskSpaceId: 8, pageLabel: 'p1', identity }), ''))
  assert.deepEqual(await readBrowserSession(input({ expected: { ...identity, nativeId: '999' } })),
    { status: 'error', profileId, taskSpaceId: 8, pageLabel: 'p1', reason: 'account_mismatch' })
  assert.equal((await readBrowserSession(input({ taskSpaceId: 7, pageLabel: 'p1' }))).reason, 'unverified_result')
})

test('bridge preserves verified recovery coordinates and separates requested from recovered video IDs', async t => {
  const replies = [
    { status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1', identity: youtubeIdentity, recoveredVideoId: knownVideoId, secret: 'SECRET' },
    { status: 'awaiting_login', profileId, taskSpaceId: 100, pageLabel: 'p1', requestedVideoId: knownVideoId, reason: 'login_required' },
    { status: 'error', profileId, taskSpaceId: 100, pageLabel: 'p1', requestedVideoId: knownVideoId, reason: 'video_unverified' },
  ]
  let next = 0
  const invocations = bridgeFixture(t, ({ callback }) => callback(null, marker(replies[next++]), ''))
  assert.deepEqual(await readBrowserSession(youtubeInput()), { status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1', identity: youtubeIdentity, recoveredVideoId: knownVideoId })
  assert.deepEqual(await readBrowserSession(youtubeInput()), replies[1])
  assert.deepEqual(await readBrowserSession(youtubeInput()), replies[2])
  assert.equal(invocations[0].job.videoId, knownVideoId)
  assert.equal(invocations[0].job.expected.nativeId, youtubeIdentity.nativeId)
})

test('bridge rejects recovery claims with wrong video IDs, unsupported inputs or inconsistent result states', async t => {
  const good = { status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1', identity: youtubeIdentity, recoveredVideoId: knownVideoId }
  const awaiting = { status: 'awaiting_login', profileId, taskSpaceId: 100, pageLabel: 'p1', requestedVideoId: knownVideoId, reason: 'login_required' }
  const cases = [
    [{ ...good, recoveredVideoId: 'ZZZZZZZZZZZ' }, {}],
    [{ ...good, recoveredVideoId: 123 }, {}],
    [{ ...good, requestedVideoId: knownVideoId }, {}],
    [{ ...good, status: 'error', reason: 'video_unverified', identity: undefined }, {}],
    [{ ...good, status: 'awaiting_login', reason: 'login_required', identity: undefined }, {}],
    [{ ...good, identity: undefined }, {}],
    [{ ...good, pageLabel: undefined }, {}],
    [{ ...good, recoveredVideoId: undefined }, {}],
    [{ ...awaiting, requestedVideoId: 'ZZZZZZZZZZZ' }, {}],
    [{ ...awaiting, requestedVideoId: undefined }, {}],
    [{ ...awaiting, status: 'ok' }, {}],
    [{ ...awaiting, status: 'error', reason: 'task_space_profile_mismatch' }, {}],
    [good, { videoId: undefined }],
    [{ ...good, recoveredVideoId: knownVideoId + '\n' }, { videoId: knownVideoId + '\n' }],
    [good, { expected: undefined }],
    [good, { expected: { nativeType: 'douyin.uid', nativeId: youtubeIdentity.nativeId } }],
    [good, { action: 'inspect' }],
    [good, { platform: 'douyin' }],
  ]
  let next = 0
  bridgeFixture(t, ({ callback }) => callback(null, marker(cases[next++][0]), ''))
  for (const [, extra] of cases) assert.equal((await readBrowserSession(youtubeInput(extra))).reason, 'unverified_result')
})

test('bridge rejects a recovered editor in a different native channel and retains only a requested video', async t => {
  bridgeFixture(t, ({ callback }) => callback(null, marker({ status: 'ok', profileId, taskSpaceId: 100, pageLabel: 'p1',
    identity: { ...youtubeIdentity, nativeId: 'UC' + 'b'.repeat(22) }, recoveredVideoId: knownVideoId }), ''))
  assert.deepEqual(await readBrowserSession(youtubeInput()), { status: 'error', profileId, taskSpaceId: 100, pageLabel: 'p1',
    requestedVideoId: knownVideoId, reason: 'account_mismatch' })
})

test('bridge and runner fixture recover through login using the returned coordinates and frozen video ID', async t => {
  const options = youtubePageOptions({ editorLogin: true }), f = fixture({ platform: 'youtube', page: options })
  bridgeFixture(t, async ({ callback, job }) => callback(null, marker(await main(job, f.runtime)), ''))
  const waiting = await readBrowserSession(youtubeInput())
  assert.equal(waiting.status, 'awaiting_login')
  assert.equal(waiting.requestedVideoId, knownVideoId)
  assert.equal(waiting.recoveredVideoId, undefined)
  options.editorLogin = false
  const recovered = await readBrowserSession(youtubeInput({ taskSpaceId: waiting.taskSpaceId, pageLabel: waiting.pageLabel, recoverKnownVideo: true }))

  assert.deepEqual(recovered, { status: 'ok', profileId, taskSpaceId: waiting.taskSpaceId, pageLabel: waiting.pageLabel,
    identity: youtubeIdentity, recoveredVideoId: knownVideoId })
})

test('bridge forwards the explicit continuation flag and attempt UUID, preserving only protocol results', async t => {
  const attemptId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const calls = bridgeFixture(t, ({ callback, job }) => callback(null, marker({ status: 'ok', profileId,
    taskSpaceId: job.taskSpaceId, pageLabel: job.pageLabel, identity: youtubeIdentity, recoveredVideoId: job.videoId, attemptId }), ''))
  const result = await readBrowserSession(youtubeInput({ recoverKnownVideo: true, attemptId }))
  assert.equal(calls[0].job.recoverKnownVideo, true)
  assert.equal(calls[0].job.attemptId, attemptId)
  assert.equal(result.recoveredVideoId, knownVideoId)
  assert.equal('requestedVideoId' in result, false)
  assert.equal('attemptId' in result, false)
  for (const extra of [{ recoverKnownVideo: 'true' }, { recoverKnownVideo: true, resume: false }, { recoverKnownVideo: true, videoId: undefined }]) {
    assert.equal((await readBrowserSession(youtubeInput(extra))).reason, 'invalid_input')
  }
  assert.equal(calls.length, 1)
})

test('bridge exposes only safe process errors and profiles failures', async t => {
  const errors = [Object.assign(Error('SECRET stdout token'), { code: 'ENOENT' }), Object.assign(Error('SECRET'), { killed: true }),
    Object.assign(Error('SECRET too much output'), { killed: true, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })]
  bridgeFixture(t, ({ callback }) => callback(errors.shift(), 'SECRET stdout', 'SECRET stderr'))
  assert.deepEqual(await readBrowserSession(input()), { status: 'error', profileId, reason: 'reader_unavailable' })
  assert.deepEqual(await readBrowserProfiles(), { profiles: [], error: 'browser_timeout' })
  assert.deepEqual(await readBrowserSession(input()), { status: 'error', profileId, reason: 'unverified_result' })
})

test('launch returns the original killable child and delivers one sanitized result even after timeout kill', async t => {
  const invocations = bridgeFixture(t)
  let called = 0, observed
  const child = launchBrowserSession(input(), result => { called++; observed = result })
  assert.equal(child, invocations[0].child)
  const originalKill = child.kill
  assert.equal(child.kill(), true)
  assert.equal(child.kill, originalKill)
  // execFile also calls child.kill for its own timeout/output bound. Intercepting
  // kill to suppress callbacks would leave readBrowserSession's Promise hanging.
  invocations[0].callback(Object.assign(Error('SECRET stderr'), { killed: true }), '', '')
  invocations[0].callback(null, marker({ status: 'ok', profileId, identity }), '')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(called, 1)
  assert.deepEqual(observed, { status: 'error', profileId, reason: 'browser_timeout' })
  launchBrowserSession(input(), result => { called++; observed = result })
  invocations[1].callback(null, marker({ status: 'ok', profileId, identity }), '')
  invocations[1].callback(null, marker({ status: 'ok', profileId, identity }), '')
  assert.equal(called, 2)
  assert.deepEqual(observed, { status: 'ok', profileId, identity })
})
test('WeChat settings fallback verifies the original ID against this same UIN without exposing credentials', async () => {
  const url = 'https://mp.weixin.qq.com/cgi-bin/home'
  const href = 'https://mp.weixin.qq.com/cgi-bin/settingpage?action=index&t=setting/index&token=PRIVATE'
  const wx = { uin: '123', data: { uin: 123, nick_name: '公众号名字', user_name: '自定义帐号' } }
  for (const [link, settings, ok] of [
    [href, `uin:"123", original_username:'gh_abc'`, true],
    [href, `uin:"456", original_username:'gh_abc'`, false],
    [href, `uin:"123", original_username:'gh_abc',original_username:'gh_other'`, false],
    [href.replace('mp.weixin.qq.com','example.org'), `uin:"123", original_username:'gh_abc'`, false],
  ]) {
    const nodes = { '.mp_account_box .acount_box-nickname':[element('公众号名字')], 'a[href*="/cgi-bin/settingpage"]':[element('设置',{href:link})] }
    const page=browserPage('wechat',{url, nodes, window:{wx},settings})
    assert.deepEqual(await inspectAccount(page,'wechat'),ok ? { name:'公众号名字',nativeId:'gh_abc',nativeType:'wechat.original' } : {error:'account_unverified'})
    if (link !== href) assert.equal(page.calls.some(r => r[0]==='fetch'),false)
  }
})
