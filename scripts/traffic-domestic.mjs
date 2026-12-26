/* Read the supplied agent-owned Page only. The caller owns browser lifecycle and persistence.
 * Native list fields and card order cross-checked with 麦田 847a8fc8, src/account-{bilibili,douyin,xhs}.mjs.
 * complete attests source coverage. In works mode a complete result can include candidates
 * for the caller's independent title check. Honor skipped[].workId during that check.
 * Account mode throws if any page, row, identity or terminal condition cannot be verified.
 */
import { readerReason } from './traffic-reader-errors.mjs'
import { readXhsDetails } from './traffic-xhs-details.mjs'
import { readDouyinDetails } from './traffic-douyin-details.mjs'

const creators = {
  bilibili: 'https://member.bilibili.com/platform/upload-manager/article',
  douyin: 'https://creator.douyin.com/creator-micro/content/manage',
  xhs: 'https://creator.xiaohongshu.com/new/note-manager',
}
export { creators, routeState, readApi, checked, inventory }

const nativeIds = { bilibili: /^BV[0-9A-Za-z]{10}$/, douyin: /^[1-9]\d{0,19}$/, xhs: /^[a-f\d]{24}$/i }
const metricNames = {
  bilibili: ['播放次数', '点赞数', '评论数', '收藏数', '分享数', '投币数', '弹幕数'],
  douyin: ['播放次数', '点赞数', '评论数', '收藏数', '分享数'],
  xhs: ['观看数', '评论数', '点赞数', '收藏数', '分享数'],
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
class ReadError extends Error {}
function fail(reason) { throw new ReadError(reason) }

// This and the other Page callbacks return allowlisted fields only. Browser cookies and raw
// account responses never cross the Page boundary. An expired session can redirect mid-read.
function routeState({ entry, platform }) {
  const loginHosts = { bilibili: 'passport.bilibili.com', douyin: 'sso.douyin.com', xhs: 'www.xiaohongshu.com' }
  const expected = new URL(entry)
  const onCreator = location.origin === expected.origin
  if ((onCreator || location.hostname === loginHosts[platform]) && /(?:^|\/)(?:login|signin|passport)(?:[/.]|$)/i.test(location.pathname)) return 'login_required'
  if (platform === 'bilibili' && location.hostname === loginHosts.bilibili) return 'login_required'
  if (!onCreator) return 'creator_page_unverified'
  // Match login UI, never titles or descriptions inside a work card.
  for (const node of document.querySelectorAll('button,input,[role="dialog"],iframe,[class*="login" i]')) {
    if (!node.getClientRects().length || node.closest('.note-card,[class*="video-card-"],.article-card')) continue
    const text = (node.innerText || node.placeholder || node.title || '').trim()
    if (node.matches('iframe') && platform === 'bilibili' && /^https:\/\/passport\.bilibili\.com\//.test(node.src)) return 'login_required'
    if (/^(?:请先登录|登录后查看|扫码登录|验证码登录|手机号登录|密码登录|登录\/注册|登录创作服务平台)$/.test(text) ||
        (node.matches('[role="dialog"],[class*="login" i]') && /扫码登录|验证码登录|手机号登录|请先登录/.test(text))) return 'login_required'
  }
  return location.pathname.replace(/\/$/, '') === expected.pathname ? 'ready' : 'creator_page_unverified'
}

async function readApi({ platform, entry, pageNumber, timeout = 10000, syncList }) {
  const expected = new URL(entry)
  if (location.origin !== expected.origin || location.pathname.replace(/\/$/, '') !== expected.pathname ||
      (expected.search && location.href !== entry)) return { error: 'creator_page_unverified' }
  const identityUrl = { bilibili: 'https://api.bilibili.com/x/web-interface/nav', douyin: '/web/api/media/user/info/', xhs: '/api/galaxy/user/info' }
  const status = syncList ? 'is_pubing,pubed,not_pubed' : 'pubed'
  const url = pageNumber ? `/x/web/archives?status=${status}&pn=${pageNumber}&ps=50&coop=1` : identityUrl[platform]
  const invalid = pageNumber ? 'list_unverified' : 'account_unverified'
  try {
    const response = await fetch(url, { credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout) })
    if (response.status === 401) return { error: 'login_required' }
    if (response.status === 403) return { error: 'permission_denied' }
    if (!response.ok) return { error: invalid }
    const x = await response.json()
    const code = platform === 'douyin' ? x.status_code : x.code
    if ((platform === 'bilibili' && (code === -101 || (!pageNumber && x.data?.isLogin === false))) ||
        (code !== 0 && /未登录|没有登录|请先登录|登录过期|登录已失效|not logged in/i.test(String(x.message ?? x.msg ?? x.status_msg)))) return { error: 'login_required' }
    if (code !== 0) return { error: invalid }
    if (pageNumber) {
      // The live endpoint represents an empty first page with arc_audits: null.
      const records = x.data?.arc_audits === null && x.data?.page?.count === 0 && pageNumber === 1 ? [] : x.data?.arc_audits
      if (!Array.isArray(records)) return { error: invalid }
      return { total: x.data.page?.count, number: x.data.page?.pn, size: x.data.page?.ps, items: records.map(item => {
        const a = item?.Archive, s = item?.stat
        if (syncList) return { id: a?.bvid, title: a?.title, owner: a?.mid, state: a?.state,
          stateText: a?.state_desc, pubdate: a?.pubdate, ptime: a?.ptime, noPublic: a?.no_public, scheduled: a?.dtime, submitted: a?.submit_time }
        return { id: a?.bvid, title: a?.title, owner: a?.mid, excluded: a?.state < 0,
          time: a?.pubdate, values: [s?.view, s?.like, s?.reply, s?.favorite, s?.share, s?.coin, s?.danmaku] }
      }) }
    }
    const user = platform === 'douyin' ? x.user : x.data
    const id = platform === 'douyin' ? user?.uid : platform === 'xhs' ? user?.userId : user?.mid
    const name = platform === 'douyin' ? user?.nickname : platform === 'xhs' ? user?.userName : user?.uname
    if (platform === 'bilibili' && user?.isLogin !== true) return { error: invalid }
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return { error: invalid }
    if (!(platform === 'xhs' ? /^[a-f\d]{24}$/i : /^[1-9]\d{0,19}$/).test(String(id)) ||
        typeof name !== 'string' || !name.trim() || name.length > 128 || /[\r\n]/.test(name)) return { error: invalid }
    const follower = platform === 'douyin' && Number.isSafeInteger(user.follower_count) && user.follower_count >= 0
      ? { total: user.follower_count, capturedAt: new Date().toISOString(), source: '抖音创作者中心 · 账号信息 follower_count' } : null
    return { id: String(id), name: name.trim(), ...(follower && { follower }) }
  } catch (e) { return { error: e.name === 'TimeoutError' ? 'browser_timeout' : invalid } }
}

// Capture and move within the same verified work list. 'advance' checks the visible IDs
// again before operating its pager. End markers outside the list can belong to sidebars.
function creatorList({ platform, entry, advance, syncList }) {
  if (location.origin + location.pathname.replace(/\/$/, '') !== entry) return { error: 'creator_page_unverified' }
  const xhs = platform === 'xhs'
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const shown = (root, css) => [...root.querySelectorAll(css)].filter(visible)
  const panels = shown(document, xhs ? '.notes-container' : '[class*="manage-v2-card-"]')
  if (panels.length !== 1) return null
  const panel = panels[0]
  const tabs = shown(panel, xhs ? '.tab-list .tab-item--active' : 'button[class*="is-active-"]')
  const tabPattern = xhs ? /^全部(?:笔记)?(?:\s*[（(]?(\d+)[)）]?)?$/ : /^作品\s*[（(](\d+)[)）]$/
  const selected = tabs[0]?.innerText.trim().match(tabPattern)
  if (!tabs.length || (!xhs && tabs.length === 1 && tabs[0].innerText.trim() === '作品')) return null
  if (tabs.length !== 1 || !selected || shown(panel, 'input[type="search"],input[placeholder*="搜索"]').some(el => el.value.trim())) return { error: 'list_filter_unverified' }
  if (syncList) {
    const filters = shown(panel, '[class*="manage-v2-status-select-"][role="combobox"]')
    if (filters.length !== 1 || !/^(审核状态|全部)$/.test(filters[0].innerText.trim())) return { error: 'list_filter_unverified' }
  }
  const lists = shown(panel, xhs ? '.d-tabs-pane .content' : '[class*="list-scroll-"]')
    .filter(el => xhs ? el.parentElement.matches('.d-tabs-pane') : true)
  if (lists.length !== 1) return null
  const list = lists[0]
  const cards = shown(list, xhs ? '.note-card' : '[class*="video-card-"]')
  const items = []
  for (const card of cards) {
    if (xhs) {
      let note
      try { note = JSON.parse(card.getAttribute('data-impression')).noteTarget.value } catch { return { error: 'unreadable_row' } }
      const id = note?.noteId, type = note?.noteType ?? note?.type
      const contentType = ({ video: 'video', normal: 'image_set', image: 'image_set', article: 'article' })[type]
      const status = [...card.querySelectorAll('[class*="note-card__tag"],.note-card__row--tags-placeholder,.note-card__row--time')].map(e => e.innerText).join(' ')
      items.push({ id, contentType, title: card.querySelector('.note-card__title')?.innerText.trim(),
        excluded: /审核中|审核未通过|未通过审核|笔记未通过|定时发布|未发布|草稿|已删除/.test(status),
        time: card.querySelector('.note-card__time')?.innerText.trim(), values: [...card.querySelectorAll('.note-card__stat')].map(el => el.innerText.trim()) })
    } else {
      const key = Object.keys(card).find(k => k.startsWith('__reactFiber'))
      let fiber = card[key], work
      for (let i = 0; fiber && i < 25; i++, fiber = fiber.return) {
        work = Object.values(fiber.memoizedProps || {}).find(p => p && typeof p === 'object' && 'aweme_id' in p && 'desc' in p)
        if (work) break
      }
      if (syncList) {
        if (!work) return { error: 'unreadable_row' }
        const fields = shown(card, '[class*="creator-work-card__publish-"]')
        const status = Object.fromEntries(['in_reviewing','is_delete','is_private','private_status','is_prohibited','is_scheduled','is_draft','state']
          .map(key => [key, work.status?.[key]]))
        const id = Number.isSafeInteger(work.aweme_id) ? String(work.aweme_id) : work.aweme_id
        items.push({ id, owner: work.author?.uid, title: work.item_title?.trim() || work.desc?.trim(),
          photo: Array.isArray(work.images) && work.images.length > 0 || work.aweme_type === 68, video: !!work.video?.play_addr,
          status, statusValue: work.status_value, publishTime: work.publish_time,
          created: work.create_time, scheduleLabel: fields.length === 1 && /^20\d{2}年\d{2}月\d{2}日 \d{2}:\d{2}\r?\n定时发布$/.test(fields[0].innerText.trim()),
          scheduled: work.schedule_time ?? work.scheduled_time, submitted: work.submit_time,
          statusText: shown(card, '[class*="status-"],[class*="statusText"],[class*="status-text"]').map(el => el.innerText.trim()).join(' '),
          publishedText: fields.length === 1 ? fields[0].innerText.trim().split(/\r?\n/u)[0] : '' })
        continue
      }
      if (!work?.status) return { error: 'unreadable_row' }
      const s = work.statistics, time = work.publish_time || work.create_time
      // A published post can have no entered title or caption. Keep the card's displayed
      // placeholder for inventory and ID matches. It is ineligible for title-only matching.
      const title = work.item_title?.trim() || work.desc?.trim() || card.querySelector('[class*="creator-work-card__title-"]')?.innerText.trim()
      items.push({ id: work.aweme_id, title, owner: work.author?.uid, time,
        photo: Array.isArray(work.images) && work.images.length > 0 || work.aweme_type === 68,
        excluded: !!work.status.in_reviewing || !!work.status.is_delete || time * 1000 > Date.now(),
        values: [s?.play_count, s?.digg_count, s?.comment_count, s?.collect_count, s?.share_count] })
    }
  }
  const pagers = shown(panel, '.pagination,[class*="pagination"],[class*="Pagination"]').filter(el => !el.parentElement.closest('.pagination,[class*="pagination"],[class*="Pagination"]'))
  if (pagers.length > 1) return { error: 'pagination_unverified' }
  const pager = pagers[0]
  const buttons = pager ? shown(pager, 'button,[role="button"],li,a').filter(el =>
    !el.closest('form') && (/^(?:下一页|Next Page)$/i.test((el.getAttribute('aria-label') || el.title || el.innerText).trim()) || el.matches('.btn-next,.ant-pagination-next,.semi-page-next'))) : []
  const next = buttons.length === 1 ? buttons[0] : null
  if (pager && !next) return { error: 'pagination_unverified' }
  const disabled = next && !!next.closest('[disabled],[aria-disabled="true"],.disabled,.is-disabled,[class*="-disabled"]')
  const active = pager && shown(pager, '[aria-current="page"],.active,.is-active,.ant-pagination-item-active,.semi-page-item-active')
  const number = active?.length === 1 ? Number(active[0].innerText.trim()) : null
  if (pager && !Number.isSafeInteger(number)) return { error: 'pagination_unverified' }
  const footer = shown(list, '[class*="load-more"],[class*="loading-text"],[class*="no-more"],.end-text')
  const ended = footer.some(el => !el.closest('.note-card,[class*="video-card-"]') && /^(?:没有更多(?:作品|笔记|了)?|暂无更多|已全部加载|已经到底了?)$/.test(el.innerText.trim()))
  const total = selected[1] === undefined ? null : Number(selected[1])
  const empty = !items.length && /^(?:暂无作品|暂无笔记|还没有发布作品|暂无内容|暂无数据)$/.test(list.innerText.trim())
  if (!items.length && !(empty && total === 0)) return null
  const kind = pager ? 'pager' : 'scroll'
  if (advance) {
    if (kind !== advance.kind || JSON.stringify(items.map(item => item.id)) !== advance.signature) return { error: 'list_changed' }
    if (next && !disabled) next.click()
    else if (!pager) list.scrollTop = list.scrollHeight
    else return { error: 'pagination_unverified' }
    return { advanced: true }
  }
  return { items, total, number, kind, ended: ended || !!disabled || empty }
}

async function checked(page, ctx, fn, arg) {
  const state = await page.evaluate(fn, arg)
  if (state?.error) {
    let route
    try { route = await page.evaluate(routeState, ctx) } catch { /* Keep the original reader failure. */ }
    fail(route === 'login_required' ? route : state.error)
  }
  return state
}

function metric(value, display) {
  if (value == null || value === '' || /^[-—]{1,2}$/.test(value)) return null
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value !== 'string') fail('unreadable_metrics')
  const m = value.match(/^(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(万|亿|[KMW])?$/i)
  if (!m || ((m[2] || m[3]) && !display) || (m[2] && !m[3])) fail('unreadable_metrics')
  const scale = { 万: 1e4, 亿: 1e8, K: 1e3, M: 1e6, W: 1e4 }[m[3]?.toUpperCase()] ?? 1
  const n = Math.round(Number(m[1].replaceAll(',', '') + (m[2] || '')) * scale)
  if (!Number.isSafeInteger(n)) fail('unreadable_metrics')
  return n
}

function normalize(item, platform, identity) {
  if (typeof item.id !== 'string' || !nativeIds[platform].test(item.id)) fail('unreadable_id')
  if (item.owner != null && String(item.owner) !== identity.id) fail('work_owner_mismatch')
  if (item.excluded) return null
  const title = item.title?.trim()
  if (!title || item.values.length !== metricNames[platform].length) fail('unreadable_row')
  const metrics = {}, approximateMetrics = []
  for (const [i, label] of metricNames[platform].entries()) {
    metrics[label] = metric(item.values[i], platform === 'xhs')
    if (platform === 'xhs' && /[万亿KMW]$/i.test(item.values[i])) approximateMetrics.push(label)
  }
  if (Object.values(metrics).every(n => n === null)) fail('unreadable_metrics')
  const url = { bilibili: 'https://www.bilibili.com/video/', xhs: 'https://www.xiaohongshu.com/explore/', douyin: `https://www.douyin.com/${item.photo ? 'note' : 'video'}/` }[platform] + item.id
  const contentType = platform === 'douyin' ? (item.photo ? 'image_set' : 'video') : platform === 'bilibili' ? 'video' : item.contentType
  const row = { id: item.id, title, url, metrics, ...(contentType && { contentType }) }
  if (approximateMetrics.length) row.approximateMetrics = approximateMetrics
  const date = typeof item.time === 'number' && item.time > 0 ? new Date(item.time * 1000) :
    typeof item.time === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(item.time) ? new Date(item.time.replace(' ', 'T') + ':00+08:00') : null
  if (date && Number.isFinite(date.getTime())) row.publishedAt = date.toISOString()
  return row
}

function target(work, platform) {
  const id = work?.id, url = work?.url
  if (id && (typeof id !== 'string' || !nativeIds[platform].test(id))) return null
  if (!url) {
    if (id) return { id }
    const title = (work?.platformTitle || work?.title)?.trim().replace(/\s+/gu, ' ')
    return title && !(platform === 'douyin' && title === '无作品描述') ? { title } : null
  }
  let parsed
  try { parsed = new URL(url) } catch { return null }
  const hosts = { bilibili: ['www.bilibili.com','m.bilibili.com','bilibili.com'], douyin: ['www.douyin.com','douyin.com'], xhs: ['www.xiaohongshu.com','xiaohongshu.com'] }
  if (parsed.protocol !== 'https:' || !hosts[platform].includes(parsed.host) || parsed.username || parsed.password) return null
  const paths = { bilibili: /^\/video\/([^/]+)\/?$/, douyin: /^\/(?:video|note)\/([^/]+)\/?$/, xhs: /^\/(?:explore|discovery\/item)\/([^/]+)\/?$/ }
  const linked = parsed.pathname.match(paths[platform])?.[1]
  return linked && nativeIds[platform].test(linked) && (!id || id === linked) ? { id: linked } : null
}

async function inventory(page, ctx, identity, wantedIds, normalizeRow = normalize) {
  const { platform } = ctx, byId = new Map(), seen = new Set()
  let total = null, previous = null, previousKind = null
  for (let pn = 1; pn <= 500; pn++) {
    let state
    if (platform === 'bilibili') {
      state = await checked(page, ctx, readApi, { ...ctx, pageNumber: pn })
      if (state.number !== pn || state.size !== 50 || !Number.isSafeInteger(state.total) || state.total < 0 ||
          state.items.length !== Math.min(50, state.total - (pn - 1) * 50)) fail('pagination_unverified')
      state.kind = 'pager'
      state.ended = pn * 50 >= state.total
    } else {
      const deadline = Date.now() + 10000
      do {
        state = await checked(page, ctx, creatorList, ctx)
        if (state && (JSON.stringify(state.items.map(item => item.id)) !== previous || state.ended)) break
        const route = await page.evaluate(routeState, ctx)
        if (route !== 'ready') fail(route)
        await pause(300)
      } while (Date.now() < deadline)
      if (!state) fail('list_unverified')
      if (state.kind === 'pager' && state.number !== pn) fail('pagination_unverified')
    }
    if (pn > 1 && (total !== state.total || previousKind !== state.kind)) fail('list_changed')
    total = state.total
    const ids = state.items.map(item => item.id), signature = JSON.stringify(ids)
    if (new Set(ids).size !== ids.length) fail('duplicate_id')
    if (state.kind === 'scroll' && previous !== null) {
      const prior = JSON.parse(previous)
      if (prior.some((id, i) => ids[i] !== id)) fail('list_changed')
      if (signature === previous && !state.ended) fail('pagination_stalled')
    }
    for (const item of state.items) {
      if (state.kind === 'pager' && seen.has(item.id)) fail('duplicate_id')
      seen.add(item.id)
      const row = normalizeRow(item, platform, identity)
      if (row) byId.set(row.id, row)
      else byId.delete(item.id)
    }
    if (total !== null && (seen.size > total || state.ended && seen.size !== total ||
        state.kind === 'pager' && !state.ended && seen.size === total)) fail('list_changed')
    if (state.ended || (total !== null && seen.size === total)) return { byId, full: true }
    if (wantedIds?.every(id => byId.has(id))) return { byId, full: false }
    previous = signature
    previousKind = state.kind
    if (platform === 'bilibili') await pause(250)
    else await checked(page, ctx, creatorList, { ...ctx, advance: { kind: state.kind, signature } })
  }
  fail('page_limit')
}

export async function readDomesticFollowers(page, { platform, account }) {
  const entry = { douyin: 'https://creator.douyin.com/creator-micro/home', xhs: 'https://creator.xiaohongshu.com/statistics/fans-data' }[platform]
  if (!entry) fail('unsupported_platform')
  const ctx = { platform, entry }
  await page.goto(entry)
  const identity = await checked(page, ctx, readApi, ctx)
  if (identity.name !== account) fail('account_mismatch')
  let observation = identity.follower
  if (platform === 'xhs') {
    observation = await page.evaluate(async entry => {
      if (location.origin + location.pathname !== entry) return null
      const response = await fetch('/api/galaxy/creator/data/fans/overall_new', { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) })
      if (!response.ok) return null
      const body = await response.json(), capturedAt = new Date().toISOString()
      const data = body.data?.thirty
      if (body.code !== 0 || data?.set_fans_count === false || !Number.isSafeInteger(data?.fans_count) || data.fans_count < 0) return null
      const source = '小红书创作服务平台 · 粉丝分析 thirty.'
      const history = []
      for (const row of Array.isArray(data.fans_list) ? data.fans_list : []) {
        if (row?.set_count === false || row?.set_date === false || !Number.isSafeInteger(row?.count) || row.count < 0 ||
            !Number.isSafeInteger(row.date) || row.date < 1e12 || row.date > Date.parse(capturedAt)) continue
        history.push({ date: new Date(row.date + 28800000).toISOString().slice(0, 10), total: row.count, source: source + 'fans_list' })
      }
      const series = rows => Array.isArray(rows) ? rows.slice(0,31).map(({date,count,set_count,set_date})=>({date,count,set_count,set_date})) : []
      return { gains:series(data.rise_fans_list), losses:series(data.leave_fans_list), capturedAt, total: data.fans_count, source: source + 'fans_count', history }
    }, entry)
    if (observation?.gains) {
      const {pairDays,dailyChanges}=await import('./traffic-fan-changes.mjs')
      const changes=dailyChanges(platform,account,'小红书 · 粉丝分析 · 新增粉丝 / 流失粉丝',observation.capturedAt,pairDays(observation.gains,observation.losses))
      delete observation.gains
      delete observation.losses
      if (changes.length) observation.changes=changes
    }
    const last = await checked(page, ctx, readApi, ctx)
    if (last.id !== identity.id || last.name !== account) fail('account_changed')
  }
  if (!observation) fail('followers_unavailable')
  return { account, accountId: identity.id, ...observation }
}

export async function readDomestic(page, { platform, mode, works = [], account, contentType } = {}) {
  if (!Object.hasOwn(creators, platform)) fail('unsupported_platform')
  if (!['account', 'works'].includes(mode) || !Array.isArray(works) || (mode === 'works' && !works.length) ||
      (account != null && typeof account !== 'string')) fail('invalid_params')
  const ctx = { platform, entry: creators[platform] }
  try {
    await page.goto(ctx.entry)
    const route = await page.evaluate(routeState, ctx)
    if (route !== 'ready') fail(route)
    const identity = await checked(page, ctx, readApi, ctx)
    if (account?.trim() && identity.name !== account.trim()) fail('account_mismatch')
    const targets = mode === 'works' ? works.map(work => target(work, platform)) : []
    const wanted = targets.length && targets.every(t => t?.id) ? targets.map(t => t.id) : null
    const { byId, full } = await inventory(page, ctx, identity, wanted)
    const after = await checked(page, ctx, readApi, ctx)
    if (identity.id !== after.id || identity.name !== after.name) fail('account_changed')
    const eligible = row => !contentType || row.contentType === contentType
    const all = [...byId.values()].filter(eligible)
    if (mode === 'account') {
      const ids = new Set(works.map(work => target(work, platform)?.id).filter(Boolean))
      const unknown = contentType ? [...byId.values()].filter(row => !row.contentType) : []
      return { account: identity.name, accountId: identity.id, complete: !unknown.some(row => !ids.has(row.id)),
        rows: [...all, ...unknown.filter(row => ids.has(row.id))] }
    }
    // complete attests source coverage. A missing or ambiguous request does not change it.
    const rows = new Map(), skipped = [], byTitle = new Map()
    if (targets.some(t => t?.title) && full) {
      for (const row of all) {
        const title = row.title.replace(/\s+/gu, ' ')
        if (!byTitle.has(title)) byTitle.set(title, [])
        byTitle.get(title).push(row)
      }
    }
    const detailUses = new Map()
    for (const [index, t] of targets.entries()) {
      const matches = t?.id ? [byId.get(t.id)].filter(row => row && (!row.contentType || eligible(row))) : byTitle.get(t?.title) ?? []
      // Retain all homonyms so the caller sees the same ambiguity when it checks titles.
      for (const row of matches) rows.set(row.id, row)
      if (matches.length === 1 && platform !== 'bilibili') {
        const row = matches[0]
        detailUses.set(row, (detailUses.get(row) || 0) + 1)
      }
      if (matches.length !== 1) skipped.push({ workId: works[index]?.workId,
        reason: !t ? 'invalid_work_reference' : matches.length > 1 ? 'ambiguous_title' : 'work_not_found' })
    }
    const matched = [...detailUses].filter(([, uses]) => uses === 1).map(([row]) => row)
    matched.sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
    if (platform === 'xhs') await readXhsDetails(page, matched, identity, readApi)
    if (platform === 'douyin' && (!contentType || contentType === 'video')) await readDouyinDetails(page, matched, identity, (p, context) => p.evaluate(readApi, context))
    return { account: identity.name, accountId: identity.id, complete: full, rows: [...rows.values()], skipped }
  } catch (e) {
    if (e instanceof ReadError) throw e
    fail(readerReason(e))
  }
}
