import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { parseYoutubeTask, runYoutubeReceipt, youtubeReplyId } from '../scripts/youtube-receipt.mjs'

const id = 'task-a1b2', channelId = 'UC' + '1'.repeat(22), otherChannel = 'UC' + '2'.repeat(22), videoId = 'AbCdEfGhIjK'
const profileId = 'profile-youtube', title = '合成频道回执作品'
const params = new URLSearchParams({ task: id, desk: 'http://127.0.0.1:8789' })
function task() {
  return { id, platform: 'youtube', status: 'awaiting_user', mode: 'prepare', result: {
    accountBinding: { version: 1, id: 'account-fixture', platform: 'youtube', account: '旧频道名称', profileId, profileName: '测试环境',
      nativeType: 'youtube.channel', nativeId: channelId, displayName: '旧频道名称', verifiedAt: '2026-12-10 09:00:00', revision: 1 },
    preparedMaterials: { title, body: '合成文案' }, expectedAccount: '旧全局 Pi 频道',
    botBinding: { channelId, account: '旧频道名称' }, checkpoint: { channelId, videoId },
  }, details: { channel: { account: '旧全局频道', configuredAccount: '旧全局频道' } } }
}
function element(innerText = '', selectors = {}, extra = {}) {
  return { innerText, getClientRects: () => [1], querySelectorAll: selector => selectors[selector] || [], querySelector: selector => selectors[selector]?.[0],
    click() { throw Error('fixture must not publish') }, hasAttribute: () => false, getAttribute: () => null, closest: () => null,
    scrollIntoView() {}, ...extra }
}
function fixture(options = {}) {
  const state = { gets: [], opens: [], visits: [], finishes: [], listCalls: 0 }
  let location
  const page = {
    async goto(url, config) {
      assert.ok(config.timeout > 0 && config.timeout <= 15000)
      state.visits.push(url)
      location = new URL(url === 'https://studio.youtube.com/' ? `https://studio.youtube.com/channel/${options.channelId || channelId}` : url)
      if (options.gotoHangs) return new Promise(() => {})
    },
    async evaluate(fn, arg) {
      const selectors = {
        'ytcp-navigation-drawer :is(#channel-title, #channel-name, #entity-name)': [element(options.name || '当前频道昵称')],
      }
      if (location.pathname.startsWith('/video/')) {
        selectors['ytcp-video-metadata-editor, ytcp-video-info'] = [element('', {}, { video: {
          videoId, channelId: options.detailChannelId || options.channelId || channelId, title: options.detailTitle || title,
          privacy: options.privacy || 'VIDEO_PRIVACY_PUBLIC', timePublishedSeconds: options.noTime ? undefined : 1796867688, isDraft: options.draft === true,
        } })]
        selectors['a[href*="youtu"], #video-url'] = [element('', {}, { localName: 'a', href: `https://www.youtube.com/watch?v=${videoId}` })]
      } else if (location.pathname.includes('/videos/')) {
        const row = element('', { '#video-title': [element(title)], '.tablecell-visibility': [element('公开')] }, { videoId })
        selectors['ytcp-video-section-content'] = [element('', { 'ytcp-video-row': location.pathname.endsWith('/upload') ? [row] : [], '.no-content-header': [element('No content available')] })]
        selectors['ytcp-table-footer :is(#navigate-after, #next-page)'] = [element('', {}, { disabled: true })]
      }
      const result = runInNewContext(`(${fn})(arg)`, { arg, location, document: element('', selectors), getComputedStyle: () => ({ visibility: 'visible' }) })
      return result == null ? result : JSON.parse(JSON.stringify(result))
    },
  }
  const space = { spaceId: 81, page: label => { assert.equal(label, 'p1'); return page }, async finish(args) { state.finishes.push(args) } }
  const dependencies = {
    fetch: async (url, config) => { state.gets.push([String(url), config.method]); return { ok: true, json: async () => ({ task: options.task || task() }) } },
    profiles: async () => { if (options.profilesThrow) throw Error('private-error'); return options.profiles ?? [{ id: profileId }] },
    listTaskSpaces: async () => { state.listCalls++; return options.spaces ?? [{ id: 81, profileId: options.lateWrongProfile && state.listCalls > 1 ? 'other' : profileId }] },
    taskSpace: async (...args) => { state.opens.push(args); if (options.lateOpen) return new Promise(resolve => { state.resolveOpen = () => resolve(space) }); return space },
  }
  return { state, dependencies, run: () => runYoutubeReceipt(params, { ...dependencies, timeoutMs: options.timeoutMs || 3000 }) }
}

test('account binding overrides legacy global channel text while keeping the task botBinding/checkpoint', () => {
  const parsed = parseYoutubeTask(task())
  assert.equal(parsed.context.channelId, channelId)
  assert.equal(parsed.context.videoId, videoId)
  assert.deepEqual(parsed.context.expectedAccounts, [])
  const conflict = task(); conflict.result.botBinding.channelId = otherChannel
  assert.equal(parseYoutubeTask(conflict).outcome, 'account_mismatch')
  const checkpoint = task(); checkpoint.result.checkpoint.channelId = otherChannel
  assert.equal(parseYoutubeTask(checkpoint).outcome, 'account_mismatch')
  for (const change of [t => { t.result.accountBinding = null }, t => { t.result.accountBinding.nativeType = 'youtube.name' },
    t => { t.result.accountBinding.nativeId = 'not-a-channel' }, t => { t.result.checkpoint.videoId = 'bad-video-id' }]) {
    const t = task(); change(t)
    assert.equal(parseYoutubeTask(t).outcome, 'unavailable')
  }
})

test('bound YouTube returns observed channel identity and nickname in a new exact-profile space', async () => {
  const f = fixture(), result = await f.run()
  assert.equal(result.receipt.account, '当前频道昵称')
  assert.deepEqual(result.receipt.accountIdentity, { nativeType: 'youtube.channel', nativeId: channelId, profileId })
  assert.equal(result.receipt.videoId, videoId)
  assert.equal(result.receipt.channelId, channelId)
  assert.equal(result.receipt.submittedAt, '2026-12-10T09:54')
  assert.deepEqual(f.state.opens[0][1], { profileId })
  assert.equal(f.state.opens.length, 1)
  assert.equal(f.state.listCalls, 2)
  assert.deepEqual(f.state.visits, ['https://studio.youtube.com/', `https://studio.youtube.com/video/${videoId}/edit`])
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
})

test('same name on a different native channel never reads the checkpoint video or emits a receipt', async () => {
  const f = fixture({ channelId: otherChannel })
  assert.deepEqual(await f.run(), { outcome: 'account_mismatch' })
  assert.deepEqual(f.state.visits, ['https://studio.youtube.com/'])
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
})

test('profile absence, unavailable listing or missing/mismatched metadata fail closed before navigation', async () => {
  for (const options of [{ profiles: [] }, { profilesThrow: true }, { profiles: [{ id: 'other' }] },
    { spaces: [] }, { spaces: [{ id: 81 }] }, { spaces: [{ id: 81, profileId: 'other' }] }]) {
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
  const changed = fixture({ lateWrongProfile: true })
  assert.deepEqual(await changed.run(), { outcome: 'unavailable', reason: 'profile_unavailable' })
})

test('bound title-list path works without a bot snapshot; unbound tasks keep default-space behavior', async () => {
  const t = task(); delete t.result.botBinding; delete t.result.checkpoint
  const f = fixture({ task: t }), result = await f.run()
  assert.equal(result.receipt.videoId, videoId)
  assert.deepEqual(result.receipt.accountIdentity, { nativeType: 'youtube.channel', nativeId: channelId, profileId })
  const legacy = task(); delete legacy.result.accountBinding
  const old = fixture({ task: legacy, profilesThrow: true })
  assert.ok((await old.run()).receipt)
  assert.equal(old.state.opens[0].length, 1)
  assert.equal(old.state.listCalls, 0)
})

test('scheduled/private/draft videos do not produce published receipts', async () => {
  for (const [options, outcome] of [[{ privacy: 'VIDEO_PRIVACY_SCHEDULED' }, 'scheduled'],
    [{ privacy: 'VIDEO_PRIVACY_PRIVATE' }, 'private'], [{ privacy: 'VIDEO_PRIVACY_PRIVATE', draft: true }, 'draft']]) {
    const f = fixture(options)
    assert.equal((await f.run()).outcome, outcome)
    assert.deepEqual(f.state.finishes, [{ keep: [] }])
  }
})

test('damaged or unknown account protocols never open any YouTube space', async () => {
  for (const protocol of [1, 0, 2, null, '1']) {
    const t = task(); t.result.accountProtocol = protocol
    if (protocol === 1) delete t.result.accountBinding
    const f = fixture({ task: t })
    assert.deepEqual(await f.run(), { outcome: 'unavailable', reason: 'binding_unverified' })
    assert.deepEqual(f.state.opens, [])
    assert.deepEqual(f.state.visits, [])
  }
})

test('timeouts close reader-owned spaces, including spaces arriving after timeout', async () => {
  const f = fixture({ gotoHangs: true, timeoutMs: 40 })
  assert.equal((await f.run()).outcome, 'unavailable')
  assert.deepEqual(f.state.finishes, [{ keep: [] }])
  const late = fixture({ lateOpen: true, timeoutMs: 40 })
  assert.equal((await late.run()).reason, 'profile_unavailable')
  late.state.resolveOpen(); await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(late.state.visits, [])
  assert.deepEqual(late.state.finishes, [{ keep: [] }])
})

test('taskless import is silent; task-bearing URL emits YOUTUBE_RECEIPT_JSON', async () => {
  const file = new URL('../scripts/youtube-receipt.mjs', import.meta.url), exec = promisify(execFile)
  const silent = await exec(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(file.href)})`])
  assert.equal(silent.stdout, '')
  file.search = params.toString()
  const output = await exec(process.execPath, ['--input-type=module', '-e', `globalThis.fetch=async()=>({ok:true,json:async()=>({task:{status:'done'}})});globalThis.taskSpace=()=>{throw Error('must not open')};await import(${JSON.stringify(file.href)})`])
  assert.equal(output.stdout.trim().split(/\r?\n/).length, 1)
  assert.match(output.stdout, /^YOUTUBE_RECEIPT_JSON=/)
})

test('standalone YouTube links identify candidates, never arbitrary hosts or questions', () => {
  for (const link of [`https://youtu.be/${videoId}?si=x`, `https://www.youtube.com/shorts/${videoId}`, `https://youtube.com/watch?v=${videoId}`]) assert.equal(youtubeReplyId(link), videoId)
  for (const link of [`https://youtube.com.fake.invalid/shorts/${videoId}`, `https://youtube.com/shorts/${videoId}？`, `https://youtu.be/${videoId}?`, `https://youtube.com/watch?v=${videoId}&v=${videoId}`, `不要核对 https://youtu.be/${videoId}`]) assert.equal(youtubeReplyId(link), '')
})
test('historical task uses its human link after follow-up messages, checking account and title including spacing', async () => {
  const t = task(); t.result = { expectedAccount: '合成账号', preparedMaterials: {title: '测试 #a #b', body: '测试'}, log: [
    {text: `人工回复：https://www.youtube.com/shorts/${videoId}`}, {text: '人工回复：你进行核对啊'} ] }; t.details = {}
  const options = {task:t, name:'合成账号', detailTitle:'测试 #a  #b'}
  const f = fixture(options)
  assert.equal((await f.run()).receipt.videoId, videoId)
  assert.equal(f.state.visits.length, 2)
  assert.equal((await fixture({...options,name:'另一个账号'}).run()).outcome, 'account_mismatch')
  assert.equal((await fixture({...options,detailTitle:'别的作品'}).run()).outcome, 'video_mismatch')
  assert.equal((await fixture({...options,privacy:'VIDEO_PRIVACY_PRIVATE'}).run()).outcome, 'private')
  t.result.log.push({text: '人工回复：https://youtu.be/12345678901'})
  assert.equal(parseYoutubeTask(t).outcome, 'ambiguous')
  const bound = task(); bound.result.receiptVideoId = '12345678901'
  assert.equal(parseYoutubeTask(bound).outcome, 'video_mismatch')
})
