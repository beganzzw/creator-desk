import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readOtherFollowers } from '../scripts/traffic-followers-other.mjs'

const account = '示例账号'
const channelId = 'UC' + 'x'.repeat(22)
const urls = {
  channels: 'https://channels.weixin.qq.com/platform', wechat: 'https://mp.weixin.qq.com/cgi-bin/home',
  youtube: `https://studio.youtube.com/channel/${channelId}`, bilibili: 'https://member.bilibili.com/platform/home',
}
function el(innerText = '', selectors = {}) {
  return { innerText, getClientRects: () => [1], querySelectorAll: css => selectors[css] ?? [] }
}
function read(platform, document, extra = {}, requestedAccount = account, publicDoc) {
  let current = new URL(urls[platform])
  const page = { async goto(url) {
    if (new URL(url).origin === 'https://www.youtube.com') {
      assert.equal(url, `https://www.youtube.com/channel/${channelId}`)
      current = new URL(url)
      document = publicDoc
    }
  }, async evaluate(fn, arg) {
    return runInNewContext(`(${fn})(arg)`, { arg, URL, AbortSignal, location: current, document,
      getComputedStyle: () => ({ visibility: 'visible' }), ...extra })
  } }
  return readOtherFollowers(page, { platform, account: requestedAccount })
}
function labeled(text, selector, value) {
  return { ...el(text), parentElement: el('', { [selector]: [el(value)] }) }
}
function channels(label, raw = '1,002') {
  const profile = el('', { 'h2.finder-nickname': [el(account)], '.finder-uniq-id-wrap': [el('视频号 ID: native-id')],
    '.second-info > span:first-child': [labeled(label, ':scope > .finder-info-num', raw)] })
  return { ...el('', { '.finder-info-container': [profile] }), body: el('作品观看数\n7200\n关注者\n720') }
}
function wechat(label, raw) {
  const box = el(`${label}\n${raw}`, { ':scope > .weui-desktop-user_sum': [el(raw)] })
  return { ...el('', { '.mp_account_box .acount_box-nickname': [el(account)], '.weui-desktop-user_num': [box] }), body: el('昨日新增关注(人)\n48') }
}
function youtube(...labels) {
  return { ...el('', { 'ytcp-navigation-drawer #entity-name': [el(account)], 'ytcd-channel-facts-item .subscribers-title': labels.map(([label, raw]) => labeled(label, ':scope > .metric-value-big', raw)) }), body: el('最新视频\n观看次数\n127') }
}
function expireAfterFirstRead(t) {
  let now = 0
  t.mock.method(Date, 'now', () => (now += 10000))
}

test('creator dashboard totals preserve exact values, native IDs and measured zero', async () => {
  for (const [platform, document, total, id] of [['channels', channels('关注者'), 1002, 'native-id'],
    ['wechat', wechat('总用户数', '3'), 3, undefined], ['youtube', youtube(['当前订阅人数', '0']), 0, channelId]]) {
    const r = await read(platform, document)
    assert.equal(r.account, account)
    assert.equal(r.accountId, id)
    assert.equal(r.total, total)
    assert.ok(r.source && Number.isFinite(Date.parse(r.capturedAt)))
  }
})
test('decoy work counts, period changes, placeholders, rounded totals and ambiguous cards fail closed', async t => {
  expireAfterFirstRead(t)
  await Promise.all([
    ['channels', channels('观看数')], ['channels', channels('关注者', '--')], ['channels', channels('关注者', '2万')],
    ['wechat', wechat('昨日新增关注(人)', '2')], ['youtube', youtube(['Views', '200'])],
    ['youtube', youtube(['Current subscribers', '1'], ['Current subscribers', '1'])],
  ].map(([p, doc]) => assert.rejects(read(p, doc), /followers_unavailable/)))
})
test('wrong account, sign-in redirect and video-specific Studio pages cannot produce an observation', async t => {
  expireAfterFirstRead(t)
  const doc = youtube(['当前订阅人数', '42'])
  doc.querySelectorAll('ytcp-navigation-drawer #entity-name')[0].innerText = '其他账号'
  await assert.rejects(read('youtube', doc), /account_mismatch/)
  await assert.rejects(read('youtube', doc, { location: new URL('https://accounts.google.com/signin') }), /login_required/)
  await assert.rejects(read('youtube', doc, { location: new URL(urls.youtube + '/videos/upload') }), /account_unverified/)
})

test('qualified YouTube account requires the Studio name and the same public channel ID, header name and handle', async t => {
  expireAfterFirstRead(t)
  const fullName = `${account} (@fixture-handle)`
  const run = (name, handles, id = channelId, canonicalId = channelId, config = fullName) => {
    const header = el('', { '.ytPageHeaderViewModelTitle h1': [el(name)],
      '.ytPageHeaderViewModelContentMetadata .ytContentMetadataViewModelMetadataText': handles.map(handle => el(handle)) })
    const publicDoc = el('', { 'link[rel="canonical"]': [{ href: `https://www.youtube.com/channel/${canonicalId}` }],
      'meta[itemprop="identifier"]': [{ content: id }], 'yt-page-header-renderer': [header] })
    return read('youtube', youtube(['当前订阅人数', '0']), {}, config, publicDoc)
  }
  const result = await run(account, ['@fixture-handle', '1'])
  assert.equal(result.account, fullName)
  assert.equal(result.accountId, channelId)
  assert.equal(result.total, 0)
  await assert.rejects(run(account, ['@other']), /account_mismatch/)
  await assert.rejects(run('other', ['@fixture-handle']), /account_mismatch/)
  await assert.rejects(run(account, ['@fixture-handle'], 'wrong-id'), /account_mismatch/)
  await assert.rejects(run(account, ['@fixture-handle'], channelId, 'wrong-id'), /account_mismatch/)
  await assert.rejects(run(account, ['@fixture-handle', '@other']), /account_unverified/)
  await assert.rejects(run(account, [], channelId, channelId, 'other (@fixture-handle)'), /account_mismatch/)
})

function bili(stat, after = { mid: 123 }) {
  let identities = 0
  async function fetch(url, options) {
    assert.equal(options.credentials, 'include')
    assert.equal(options.redirect, 'error')
    if (url === 'https://api.bilibili.com/x/web-interface/nav/stat') return { ok: true, json: async () => ({ code: 0, data: stat }) }
    assert.equal(url, 'https://api.bilibili.com/x/web-interface/nav')
    const data = { isLogin: true, uname: account, mid: 123, ...(identities++ && after) }
    return { ok: true, json: async () => ({ code: 0, data }) }
  }
  return read('bilibili', {}, { fetch })
}
test('Bilibili accepts only data.follower from the authenticated account, bracketed by matching identities', async () => {
  const r = await bili({ follower: 0, following: 82, view: 1000 })
  assert.equal(r.total, 0)
  assert.equal(r.accountId, '123')
  await assert.rejects(bili({ following: 82, view: 1000 }), /followers_unavailable/)
  await assert.rejects(bili({ follower: -1 }), /followers_unavailable/)
  await assert.rejects(bili({ follower: 17 }, { mid: 124 }), /account_changed/)
  await assert.rejects(bili({ follower: 17 }, { isLogin: false }), /login_required/)
})
