// Page lifecycle, scheduling and persistence belong to the caller. A result is one
// current account observation. Only native IDs verified by the creator surface are returned.
const homes = {
  zhihu: 'https://www.zhihu.com/creator/followers',
  channels: 'https://channels.weixin.qq.com/platform',
  wechat: 'https://mp.weixin.qq.com/',
  youtube: 'https://studio.youtube.com/',
  bilibili: 'https://member.bilibili.com/platform/home',
}
const sources = {
  channels: '视频号助手 · 首页 · 账号资料 · 关注者',
  wechat: '微信公众平台 · 首页 · 总用户数',
  youtube: 'YouTube Studio · 频道信息中心 · 当前订阅人数',
  bilibili: '哔哩哔哩 · 登录账号统计 /x/web-interface/nav/stat · data.follower',
}

// Evaluate identity and total in one synchronous DOM observation. Each selector is
// restricted to the same dashboard route and account component as the live reading.
function dashboard({ platform, home, account }) {
  const url = new URL(home)
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
  const unique = (root, selector) => {
    const matches = shown(root, selector)
    return matches.length === 1 ? matches[0] : null
  }
  const text = el => el?.innerText?.trim() || ''
  const path = location.pathname.replace(/\/$/, '')
  if (platform === 'youtube' && location.origin === 'https://accounts.google.com') return { error: 'login_required' }
  if (location.origin !== url.origin) return { error: 'creator_page_unverified' }
  if (/\/(?:login|signin)(?:\/|$)/i.test(path) || /(?:^|\n)(?:登录视频号助手|扫码登录|微信公众平台登录|微信扫一扫，选择公众平台账号登录)(?:\s|$)/u.test(document.body?.innerText || '') ||
      shown(document, 'iframe').some(el => /^https:\/\/open\.weixin\.qq\.com\/connect\/qrconnect\b/.test(el.src))) return { error: 'login_required' }

  let name, accountId, raw
  if (platform === 'channels' && path === '/platform') {
    const profile = unique(document, '.finder-info-container')
    if (!profile) return null
    name = text(unique(profile, 'h2.finder-nickname'))
    accountId = text(unique(profile, '.finder-uniq-id-wrap')).match(/^视频号\s*ID\s*[:：]\s*(\S+)$/u)?.[1]
    if (!accountId) return null
    const labels = shown(profile, '.second-info > span:first-child').filter(el => text(el) === '关注者')
    if (labels.length === 1) raw = text(unique(labels[0].parentElement, ':scope > .finder-info-num'))
  } else if (platform === 'wechat' && path === '/cgi-bin/home') {
    name = text(unique(document, '.mp_account_box .acount_box-nickname'))
    const card = unique(document, '.weui-desktop-user_num')
    const value = card && unique(card, ':scope > .weui-desktop-user_sum')
    if (value && text(card).split(/\r?\n/).map(line => line.trim()).join('\n') === `总用户数\n${text(value)}`) raw = text(value)
  } else if (platform === 'youtube' && /^\/channel\/UC[\w-]{22}$/.test(path)) {
    accountId = path.split('/').at(-1)
    name = text(unique(document, 'ytcp-navigation-drawer #entity-name'))
    const labels = shown(document, 'ytcd-channel-facts-item .subscribers-title').filter(el => /^(?:当前订阅人数|Current subscribers)$/i.test(text(el)))
    if (labels.length === 1) raw = text(unique(labels[0].parentElement, ':scope > .metric-value-big'))
  } else return null
  if (!name) return null
  if (name !== account) return { error: 'account_mismatch' }
  const total = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw ?? '') ? Number(raw.replaceAll(',', '')) : null
  if (!Number.isSafeInteger(total)) return { pending: 'followers_unavailable', accountId }
  return { account: name, ...(accountId && { accountId }), total, capturedAt: new Date().toISOString() }
}

async function bilibili({ home, account }) {
  if (location.hostname === 'passport.bilibili.com') return { error: 'login_required' }
  if (location.origin + location.pathname.replace(/\/$/, '') !== home) return { error: 'creator_page_unverified' }
  const get = async endpoint => {
    const response = await fetch('https://api.bilibili.com/x/web-interface/' + endpoint, {
      credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
    })
    if (response.status === 401) return { code: -101 }
    return response.ok ? response.json() : null
  }
  let stage = 'account_unverified'
  try {
    const before = await get('nav')
    if (before?.code === -101 || before?.data?.isLogin === false) return { error: 'login_required' }
    const user = before?.data
    if (before?.code !== 0 || user?.isLogin !== true || typeof user.uname !== 'string' || !Number.isSafeInteger(user.mid) || user.mid < 1) return { error: stage }
    if (user.uname !== account) return { error: 'account_mismatch' }
    stage = 'followers_unavailable'
    const stat = await get('nav/stat'), capturedAt = new Date().toISOString()
    if (stat?.code === -101) return { error: 'login_required' }
    const total = stat?.data?.follower
    if (stat?.code !== 0 || !Number.isSafeInteger(total) || total < 0) return { error: stage }
    stage = 'account_unverified'
    const after = await get('nav')
    if (after?.code === -101 || after?.data?.isLogin === false) return { error: 'login_required' }
    if (after?.code !== 0 || after?.data?.isLogin !== true) return { error: stage }
    if (after.data.mid !== user.mid || after.data.uname !== account) return { error: 'account_changed' }
    return { account, accountId: String(user.mid), total, capturedAt }
  } catch { return { error: stage } }
}

// The dashboard drawer exposes a display name. Tie the configured handle to the
// very same native channel ID, using the public header only for identity.
function publicChannelIdentity({ accountId, name, handle }) {
  const url = `https://www.youtube.com/channel/${accountId}`
  if (location.origin + location.pathname !== url) return 'account_unverified'
  const canonical = document.querySelectorAll('link[rel="canonical"]')
  const ids = document.querySelectorAll('meta[itemprop="identifier"]')
  if (canonical.length !== 1 || ids.length !== 1) return null
  if (canonical[0].href !== url || ids[0].content !== accountId) return 'account_mismatch'
  const visible = (root, css) => [...root.querySelectorAll(css)].filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
  const headers = visible(document, 'yt-page-header-renderer')
  if (headers.length !== 1) return null
  const titles = visible(headers[0], '.ytPageHeaderViewModelTitle h1')
  const handles = visible(headers[0], '.ytPageHeaderViewModelContentMetadata .ytContentMetadataViewModelMetadataText')
    .map(el => el.innerText.trim()).filter(text => /^@[^\s@]+$/u.test(text))
  if (titles.length !== 1 || handles.length !== 1) return null
  return titles[0].innerText.trim() === name && handles[0] === handle ? 'verified' : 'account_mismatch'
}

async function verifyYouTubeHandle(page, accountId, name, handle) {
  await page.goto(`https://www.youtube.com/channel/${accountId}`)
  const deadline = Date.now() + 9000
  do {
    const state = await page.evaluate(publicChannelIdentity, { accountId, name, handle })
    if (state === 'verified') return
    if (state) throw Error(state)
    await new Promise(resolve => setTimeout(resolve, 275))
  } while (Date.now() < deadline)
  throw Error('account_unverified')
}

async function zhihuFollowers({home,account}) {
  if (location.origin+location.pathname!==home) return {error:'creator_page_unverified'}
  const read=async path=>{
    const r=await fetch(path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(6500)})
    return r.ok ? r.json() : null
  }
  const me=await read('/api/v4/me')
  if (!me || !/^[a-f0-9]{32}$/i.test(me.id)) return {error:'account_unverified'}
  if (me.name!==account) return {error:'account_mismatch'}
  const path='/api/v4/creators/analysis/aggregation/tab/follow'
  const [summary,detail]=await Promise.all([read(path),read(path+'/detail').catch(()=>null)])
  const last=await read('/api/v4/me')
  if (last?.id!==me.id || last.name!==account) return {error:'account_changed'}
  const total=summary?.follow?.total
  if (summary?.type!=='follow' || !Number.isSafeInteger(total) || total<0) return {error:'followers_unavailable'}
  const rows=Array.isArray(detail?.List)?detail.List.slice(0,31).map(r=>({date:r.date,gained:r.post_follow,lost:r.cancel_follow})):[]
  return {account,accountId:me.id,total,rows,capturedAt:new Date().toISOString(),source:'知乎 · 关注者分析'}
}

export async function readOtherFollowers(page, { platform, account }) {
  if (!Object.hasOwn(homes, platform)) throw Error('unsupported_platform')
  if (typeof account !== 'string' || !account.trim()) throw Error('account_unverified')
  const qualified = platform === 'youtube' && /^(.+) \((@[^\s@()]+)\)$/u.exec(account)
  const home = homes[platform], request = { platform, account: qualified ? qualified[1] : account, home }
  await page.goto(home)
  if (platform==='zhihu') {
    const {rows,...result}=await page.evaluate(zhihuFollowers,request)
    if (result.error) throw Error(result.error)
    const {dailyChanges}=await import('./traffic-fan-changes.mjs')
    return {...result,changes:dailyChanges(platform,account,result.source,result.capturedAt,rows)}
  }
  const deadline = Date.now() + 9000
  let reason = 'account_unverified', seenId
  do {
    const result = await page.evaluate(platform === 'bilibili' ? bilibili : dashboard, request)
    if (result?.error) throw Error(result.error)
    if (seenId && result?.accountId && seenId !== result.accountId) throw Error('account_changed')
    if (result?.accountId) seenId = result.accountId
    if (Number.isSafeInteger(result?.total)) {
      if (qualified) await verifyYouTubeHandle(page, result.accountId, result.account, qualified[2])
      return { ...result, account, source: sources[platform] }
    }
    if (result?.pending) reason = result.pending
    await new Promise(resolve => setTimeout(resolve, 275))
  } while (Date.now() < deadline)
  throw Error(reason)
}
