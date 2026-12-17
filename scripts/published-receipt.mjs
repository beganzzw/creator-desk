// ego-browser nodejs -e "await import(fileUrl + '?task=task-id&desk=http://127.0.0.1:8789')"
// Only a task-bearing import executes. No desk writes, editor visits, uploads or submissions.
const entries = Object.freeze({
  xhs: 'https://creator.xiaohongshu.com/new/note-manager',
  wechat: 'https://mp.weixin.qq.com/',
})
const unavailable = reason => ({ outcome: 'unavailable', ...(reason && { reason }) })
const accountName = value => typeof value === 'string' && value.trim().length <= 100 && !/[\r\n]/u.test(value) ? value.trim() : ''
export const normalizeTitle = value => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : ''

// Shared by the three receipt readers. Importing this module without a task never runs it.
// A malformed snapshot is an error, never permission to use the default browser profile.
export function receiptBinding(task) {
  const result = task?.result ?? {}
  const binding = result.accountBinding
  if (Object.hasOwn(result, 'accountProtocol') && (result.accountProtocol !== 1 || binding === undefined)) throw new Error('binding_unverified')
  if (binding === undefined) return null
  if (!binding || binding.version !== 1 || binding.platform !== task.platform ||
      !(typeof binding.profileId === 'string' && binding.profileId.trim() === binding.profileId && binding.profileId.length > 0) ||
      typeof binding.nativeType !== 'string' || !binding.nativeType.trim() ||
      typeof binding.nativeId !== 'string' || !binding.nativeId.trim()) throw new Error('binding_unverified')
  if (task.platform === 'youtube' && (binding.nativeType !== 'youtube.channel' || !/^UC[\w-]{22}$/.test(binding.nativeId))) throw new Error('binding_unverified')
  if (task.platform === 'xhs' && (binding.nativeType !== 'xhs.user' || !/^[a-f\d]{24}$/i.test(binding.nativeId))) throw new Error('binding_unverified')
  if (task.platform === 'douyin' && (binding.nativeType !== 'douyin.uid' || !/^[1-9]\d{0,19}$/.test(binding.nativeId))) throw new Error('binding_unverified')
  if (task.platform === 'wechat' && (binding.nativeType !== 'wechat.original' || !/^gh_[A-Za-z0-9_-]{1,128}$/.test(binding.nativeId))) throw new Error('binding_unverified')
  return binding
}

export class ReceiptProfileUnavailable extends Error {}
export async function verifyReceiptProfile(binding, listProfiles = globalThis.profiles) {
  if (!binding) return
  try {
    if (typeof listProfiles !== 'function') throw new Error()
    const listed = await listProfiles()
    if (!Array.isArray(listed) || listed.filter(profile => profile?.id === binding.profileId).length !== 1) throw new Error()
  } catch { throw new ReceiptProfileUnavailable('profile_unavailable') }
}

export async function verifyReceiptSpace(binding, space, listSpaces = globalThis.listTaskSpaces) {
  if (!binding) return
  try {
    const spaceId = space?.spaceId ?? space?.id
    if (spaceId == null || typeof listSpaces !== 'function' || space?.spaceId != null && space?.id != null && space.spaceId !== space.id) throw new Error()
    const listed = await listSpaces()
    const matches = Array.isArray(listed) ? listed.filter(entry => entry?.id === spaceId) : []
    if (matches.length !== 1 || matches[0].profileId !== binding.profileId) throw new Error()
  } catch { throw new ReceiptProfileUnavailable('profile_unavailable') }
}

export function checkReceiptIdentity(binding, identity) {
  if (!binding) return null
  if (!identity || typeof identity.nativeType !== 'string' || typeof identity.nativeId !== 'string' || !identity.nativeId) return unavailable('account_unverified')
  return identity.nativeType === binding.nativeType && identity.nativeId === binding.nativeId ? null : { outcome: 'account_mismatch' }
}

export const receiptAccountIdentity = (binding, identity) => ({ nativeType: identity.nativeType, nativeId: identity.nativeId, profileId: binding.profileId })

// Validate calendar dates by round trip; Date.parse alone accepts e.g. February 30.
export function parseBeijingTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(value)) return null
  const full = value.replace(' ', 'T') + (value.length === 16 ? ':00' : '')
  const at = Date.parse(full + '+08:00')
  if (!Number.isFinite(at) || !/^20\d{2}-/.test(full) || new Date(at + 28_800_000).toISOString().slice(0, 19) !== full) return null
  return { at, time: full, precision: value.length === 16 ? 60_000 : 1000 }
}

// Preparation messages must start with the actual platform and 「account」, not a quoted
// title, an arbitrary mention elsewhere in a log, or a previous login/failure message.
export function parseTaskEvidence(task, id = task?.id) {
  if (!/^task-[\da-f]+$/i.test(id || '') || task?.id !== id || !Object.hasOwn(entries, task?.platform) || task.status !== 'awaiting_user') return unavailable('task_unverified')
  let binding
  try { binding = receiptBinding(task) } catch { return unavailable('binding_unverified') }
  const surveyLookup = binding && task.mode==='prepare' && task.result?.lookupOrigin && task.result?.backgroundCheck?.outcome==='published' && task.result.backgroundCheck.candidateId && !task.materialChanged
  const recoveringReceipt = task.mode === 'prepare' && task.result?.receiptRecovery === true && task.result?.manualPublished === true
  const title = normalizeTitle(task.result?.preparedMaterials?.title ??
    (recoveringReceipt ? task.result?.receiptMaterials?.title : task.mode === 'receipt' || surveyLookup ? task.details?.materials?.title : undefined))
  if (!title) return unavailable('title_missing')
  const names = new Set()
  const channel = task.details?.channel
  for (const value of binding ? [] : [task.result?.expectedAccount, channel?.account, channel?.configuredAccount]) {
    if (value == null || value === '') continue
    const name = accountName(value)
    if (!name) return unavailable('account_unverified')
    names.add(name)
  }
  const pattern = task.platform === 'xhs' ? /^(?:小红书|小红书创作服务平台)\s*「([^「」\r\n]+)」(?=\s|[，,。.:：！!]|的|已|$)/u
    : /^(?:微信公众号|微信公众平台|公众号|微信)\s*「([^「」\r\n]+)」(?=\s|[，,。.:：！!]|的|已|$)/u
  const log = !binding && Array.isArray(task.result?.log) ? task.result.log : []
  for (const entry of log) {
    if (typeof entry?.text !== 'string' || (entry.status !== 'awaiting_user' && !(recoveringReceipt && entry.status === 'awaiting_login'))) continue
    const message = entry.text.trim()
    const match = pattern.exec(message)
    if (!match || (entry.status === 'awaiting_login' && !/^(?:的)?(?:已上传|已核对)/u.test(message.slice(match[0].length).trim()))) continue
    const name = accountName(match[1])
    if (!name) return unavailable('account_unverified')
    names.add(name)
  }
  if (!binding && names.size > 1) return { outcome: 'account_mismatch' }
  if (!binding && !names.size) return unavailable('account_unverified')
  const manualPublished = task.result?.manualPublished === true
  const handoff = parseBeijingTime(task.result?.handedOffAt || ((surveyLookup || binding && task.result?.schedule?.source==='platform_management') && task.createdAt?.slice(0,19).replace(' ','T')))
  if (!handoff && !manualPublished) return unavailable('handoff_unverified')
  return { context: { id, ...(task.details?.requiresVideoProof && { requiresVideoProof:true }), platform: task.platform, title, expectedAccount: [...names][0],
    handedOffAt: handoff?.time || '', mode: task.mode, manualPublished, ...(binding && { binding }) } }
}

function checkIdentity(context, identity) {
  if (context.binding) {
    const failure = checkReceiptIdentity(context.binding, identity)
    if (failure) return failure
    if (!accountName(identity.name)) return unavailable('account_unverified')
    if (context.platform === 'xhs' && !/^[a-f\d]{24}$/i.test(identity.nativeId)) return unavailable('account_unverified')
    return null
  }
  if (!identity || !accountName(identity.name) || !accountName(identity.pageName)) return unavailable('account_unverified')
  if (identity.name !== identity.pageName || identity.name !== context.expectedAccount) return { outcome: 'account_mismatch' }
  if (context.platform === 'xhs' && !/^[a-f\d]{24}$/i.test(identity.id || '')) return unavailable('account_unverified')
  // WeChat exposes the displayed account name here, not a verified native account ID.
  return null
}

function wechatTime(links) {
  if (!Array.isArray(links) || !links.length) return { outcome: 'no_time' }
  const values = []
  for (const link of new Set(links)) {
    let url
    try { url = new URL(link) } catch { return unavailable('time_link_unverified') }
    if (url.origin !== 'https://mp.weixin.qq.com' || url.pathname !== '/cgi-bin/mpunderline' || url.username || url.password || url.hash) return unavailable('time_link_unverified')
    if (['send_time', 'appmsg_id', 'item_idx'].some(key => url.searchParams.getAll(key).length !== 1)) return { outcome: 'no_time' }
    const seconds = url.searchParams.get('send_time'), appmsg = url.searchParams.get('appmsg_id'), index = url.searchParams.get('item_idx')
    if (!/^[1-9]\d{0,19}$/.test(appmsg) || !/^[1-9]\d{0,2}$/.test(index)) return unavailable('native_id_unverified')
    if (!/^[1-9]\d{0,9}$/.test(seconds)) return { outcome: 'no_time' }
    const at = Number(seconds) * 1000
    const time = new Date(at + 28_800_000).toISOString().slice(0, 19)
    const parsed = parseBeijingTime(time)
    if (!parsed || parsed.at !== at) return { outcome: 'no_time' }
    values.push({ ...parsed, nativeId: `${appmsg}:${index}` })
  }
  if (values.length !== 1) return unavailable('time_link_ambiguous')
  return values[0]
}

function publicWechatLink(value) {
  if (typeof value !== 'string') return ''
  let url
  try { url = new URL(value) } catch { return '' }
  return url.href === value && url.origin === 'https://mp.weixin.qq.com' && !url.username && !url.password &&
    /^\/s\/[\w-]{1,128}$/.test(url.pathname) && !url.search && !url.hash ? value : ''
}

// Input is allowlisted browser evidence, never expectedAccount masquerading as an observation.
// A loaded-list match is scoped by handoff time; it does not attest the whole account inventory.
export function decidePublishedReceipt(context, view, now = Date.now()) {
  if (!context || !Object.hasOwn(entries, context.platform) || !context.title || (!context.expectedAccount && !context.binding)) return unavailable('task_unverified')
  if (view?.outcome === 'login') return { outcome: 'login' }
  const identityFailure = checkIdentity(context, view?.identity)
  if (identityFailure) return identityFailure
  if (view?.ready !== true || !Array.isArray(view.rows) || view.unreadable) return unavailable('list_unverified')
  if (context.platform === 'xhs' && view.activeTab !== '已发布') return unavailable('published_tab_unverified')
  const matches = view.rows.filter(row => normalizeTitle(row?.title) === context.title)
  if (matches.length > 1) return { outcome: 'ambiguous' }
  if (!matches.length) return context.platform === 'xhs' && view.verifiedEmpty === true ? { outcome: 'not_found' } : unavailable('recent_list_only')
  const [row] = matches
  if (context.requiresVideoProof && row.video !== true) return unavailable('video_type_unverified')
  const status = typeof row.status === 'string' ? row.status.trim() : ''
  if (/草稿|draft/i.test(status)) return { outcome: 'draft' }
  if (/定时|待发表|待发布|scheduled/i.test(status)) return { outcome: 'scheduled' }
  if (context.platform === 'wechat' ? status !== '已发表' : /审核|未发布|已删除|仅自己可见|私密/.test(status)) return unavailable('publication_unverified')
  let time, nativeId
  if (context.platform === 'xhs') {
    if (typeof row.nativeId !== 'string' || !/^[a-f\d]{24}$/i.test(row.nativeId)) return unavailable('native_id_unverified')
    nativeId = row.nativeId
    time = parseBeijingTime(row.time)
    if (!time) return { outcome: 'no_time' }
  } else {
    time = wechatTime(row.timeLinks)
    if (time.outcome) return time
    nativeId = time.nativeId
  }
  if (!Number.isFinite(now) || time.at > now) return { outcome: 'no_time' }
  if (context.manualPublished !== true) {
    const handoff = parseBeijingTime(context.handedOffAt)
    if (!handoff) return unavailable('handoff_unverified')
    if (context.mode === 'receipt') {
      // Match server.handoffMinute: subtract five seconds, then compare MINUTES even
      // when the platform exposes seconds. E.g. 00:00:02 permits the prior minute.
      if (Math.floor(time.at / 60_000) < Math.floor((handoff.at - 5000) / 60_000)) return unavailable('before_handoff')
    } else if (time.at + time.precision <= handoff.at) return unavailable('before_handoff')
  }
  const url = context.platform === 'wechat' ? publicWechatLink(row.url) : ''
  const source = context.platform === 'xhs' ? '小红书笔记管理「已发布」' : '微信公众号首页「已发表」'
  const account = view.identity.name
  const scope = context.manualPublished === true ? '手动已发核对' : '按交还时间核对'
  const displayTime = time.time.slice(0, time.precision === 60_000 ? 16 : 19).replace('T', ' ')
  const evidence = `${source}：账号 ${account}${context.binding ? `（${view.identity.nativeId}）` : context.platform === 'xhs' ? `（${view.identity.id}）` : ''}，当前已加载列表唯一标题完全匹配，作品 ID ${nativeId}，平台时间 ${displayTime}（北京时间）；${scope}，未遍历历史分页。`
  return { receipt: { ...(context.requiresVideoProof && {contentType:'video'}), status: 'published', account, submittedAt: time.time.slice(0, 16), nativeId, ...(url && { url }), evidence,
    ...(context.binding && { accountIdentity: receiptAccountIdentity(context.binding, view.identity) }) } }
}

// Self-contained Page.evaluate callback. List selectors come from traffic-domestic.mjs
// and traffic-other.mjs; account selectors were checked on the current two home pages.
// Only select_published can click, and
// its sole target is the exact 已发布 list tab. All other operations read DOM / GET identity.
export async function inspectPublishedList({ platform, selectPublished = false }) {
  if (!['xhs', 'wechat'].includes(platform)) return null
  const visible = node => node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
  const text = node => node?.innerText?.trim() || ''
  const origin = platform === 'xhs' ? 'https://creator.xiaohongshu.com' : 'https://mp.weixin.qq.com'
  const route = location.pathname.replace(/\/$/, '')
  if ((location.origin === origin || location.hostname === 'www.xiaohongshu.com') && /(?:^|\/)(?:login|signin|passport|loginpage)(?:[/.]|$)/i.test(route)) return { outcome: 'login' }
  if (location.origin !== origin) return null
  for (const node of shown(document, 'button,input,[role="dialog"],iframe,[class*="login" i]')) {
    if (node.closest('.note-card,.publish_hover_content')) continue
    if (/^(?:请先登录|登录后查看|扫码登录|验证码登录|手机号登录|密码登录|登录\/注册|登录创作服务平台|微信公众平台登录|微信扫一扫，选择公众平台账号登录)$/.test(text(node)) ||
        (node.matches('iframe') && /^https:\/\/open\.weixin\.qq\.com\/connect\/qrconnect\b/.test(node.src))) return { outcome: 'login' }
  }
  if (platform === 'xhs' ? route !== '/new/note-manager' : !/^\/cgi-bin\/home$/.test(route)) {
    if (platform === 'wechat' && !route && /(?:^|\n)(?:微信公众平台登录|微信扫一扫，选择公众平台账号登录)(?:\n|$)/u.test(document.body?.innerText || '')) return { outcome: 'login' }
    return null
  }
  let identity
  if (platform === 'xhs') {
    try {
      const response = await fetch('/api/galaxy/user/info', { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3000) })
      if (response.status === 401) return { outcome: 'login' }
      if (!response.ok) return null
      const body = await response.json()
      if (body.code !== 0) return /未登录|请先登录|登录过期|登录已失效/.test(String(body.message ?? body.msg ?? '')) ? { outcome: 'login' } : null
      const { userName: name, userId: id } = body.data || {}
      if (typeof name !== 'string' || typeof id !== 'string') return null
      const names = new Set(shown(document, '.d-topbar-default .user-info .name-box').map(text).filter(Boolean))
      if (names.size !== 1) return null
      identity = { name: name.trim(), id, pageName: [...names][0], nativeType: 'xhs.user', nativeId: id }
    } catch { return null }
    const tabs = shown(document, '.tab-item.tab-item--active')
    const activeTab = tabs.length === 1 ? text(tabs[0]) : ''
    if (activeTab !== '已发布') {
      if (selectPublished) {
        const targets = shown(document, '.tab-item').filter(node => text(node) === '已发布')
        if (targets.length === 1) targets[0].click()
      }
      return { identity, needsPublished: true }
    }
    const rows = [], cards = shown(document, '.note-card')
    let unreadable = false
    for (const card of cards) {
      const titles = shown(card, '.note-card__title'), times = shown(card, '.note-card__time')
      let nativeId, video
      try { const note=JSON.parse(card.getAttribute('data-impression')).noteTarget.value; nativeId=note.noteId; video=note.noteType==='video' } catch { /* Decision withholds invalid IDs. */ }
      if (titles.length !== 1 || !text(titles[0])) unreadable = true
      rows.push({ title: titles.length === 1 ? text(titles[0]) : '', time: times.length === 1 ? text(times[0]) : '',
        ...(video && {video:true}), nativeId: typeof nativeId === 'string' ? nativeId : '',
        status: shown(card, '[class*="note-card__tag"],.note-card__row--tags-placeholder,.note-card__row--time').map(text).join(' ') })
    }
    const lists = shown(document, '.notes-container .d-tabs-pane .content')
    const verifiedEmpty = !cards.length && lists.length === 1 && /^(?:暂无作品|暂无笔记|还没有发布作品|暂无内容|暂无数据)$/.test(text(lists[0]))
    return cards.length || verifiedEmpty ? { identity, activeTab, rows, ready: true, unreadable, verifiedEmpty } : null
  }
  const names = new Set(shown(document, '.weui-desktop-account__info .acount_box-nickname').map(text).filter(Boolean))
  const profiles = new Set(shown(document, '.weui-desktop-person_info .weui-desktop_name').map(text).filter(Boolean))
  if (names.size !== 1 || profiles.size > 1) return null
  const [name] = names
  identity = { name, pageName: profiles.size === 1 ? [...profiles][0] : name }
  const rows = []
  let unreadable = false
  for (const card of shown(document, '.publish_hover_content')) {
    const statuses = shown(card, '.weui-desktop-mass__status_text')
    const status = statuses.length === 1 ? text(statuses[0]) : ''
    const records = shown(card, '.weui-desktop-mass-media').filter(node => !node.parentElement.closest('.weui-desktop-mass-media'))
    if (!records.length) unreadable = true
    for (const row of records) {
      const titles = shown(row, 'a.weui-desktop-mass-appmsg__title')
      const spans = titles.length === 1 ? shown(titles[0], ':scope > span:first-child') : []
      if (titles.length !== 1 || spans.length !== 1 || !text(spans[0])) unreadable = true
      const timeLinks = shown(row, 'a[href*="send_time="]').map(node => {
        try {
          const source = new URL(node.href)
          if (source.origin !== origin || source.pathname !== '/cgi-bin/mpunderline' || source.username || source.password || source.hash) return ''
          const clean = new URL(origin + '/cgi-bin/mpunderline')
          for (const key of ['send_time', 'appmsg_id', 'item_idx']) {
            for (const value of source.searchParams.getAll(key)) clean.searchParams.append(key, value)
          }
          return clean.href
        } catch { return '' }
      })
      let url = ''
      try {
        const link = titles.length === 1 && new URL(titles[0].href)
        if (link && link.origin === origin && !link.username && !link.password && /^\/s\/[\w-]{1,128}$/.test(link.pathname) && !link.search && !link.hash) url = link.href
      } catch { /* A public URL is optional; never fabricate one. */ }
      rows.push({ ...(row.querySelector?.('video, .weui-desktop-mass-video') && {video:true}), title: spans.length === 1 ? text(spans[0]) : '', url,
        status: row.matches('.weui-desktop-mass-media_del') ? '已删除' : status, timeLinks })
    }
  }
  return rows.length || /暂无发表记录/.test(document.body?.innerText || '') ? { identity, rows, ready: true, unreadable } : null
}

class ReceiptTimeout extends Error {}
async function bounded(promise, ms) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new ReceiptTimeout()), Math.max(1, ms)) })])
  } finally { clearTimeout(timer) }
}

// Dependency injection is for offline regression tests. Production uses ego's taskSpace
// and fetch. The total limit includes reading the task, creating the space and cleanup.
export async function runPublishedReceipt(params, { fetch: fetchTask = globalThis.fetch, taskSpace: openSpace = globalThis.taskSpace,
  profiles: listProfiles = globalThis.profiles, listTaskSpaces: listSpaces = globalThis.listTaskSpaces,
  inspectAccount: inspectNativeAccount = async (page, platform) => (await import('./browser-account-session.mjs')).inspectAccount(page, platform), timeoutMs = 55_000 } = {}) {
  const id = params.get('task'), desk = params.get('desk')
  const port = desk?.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/)?.[1]
  if (!/^task-[\da-f]+$/i.test(id || '') || !port || Number(port) < 1 || Number(port) > 65535 || params.getAll('task').length !== 1 || params.getAll('desk').length !== 1) return unavailable('parameters_unverified')
  const limit = Number.isFinite(timeoutMs) ? Math.min(55_000, Math.max(10, timeoutMs)) : 55_000
  const deadline = Date.now() + limit, cleanupMs = Math.min(2500, Math.floor(limit / 10)), workDeadline = deadline - cleanupMs
  let space, opening, result
  const call = (operation, cap = 8000) => {
    const remaining = workDeadline - Date.now()
    if (remaining <= 0) throw new ReceiptTimeout()
    return bounded(Promise.resolve().then(operation), Math.min(cap, remaining))
  }
  try {
    const body = await call(async () => {
      const response = await fetchTask(new URL(`/api/agent/tasks/${id}`, desk), { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(Math.max(1, Math.min(3000, workDeadline - Date.now()))) })
      return response.ok ? response.json() : null
    }, 3000)
    const parsed = parseTaskEvidence(body?.task, id)
    if (!parsed.context) return parsed
    const context = parsed.context
    await call(() => verifyReceiptProfile(context.binding, listProfiles), 3000).catch(error => { throw context.binding ? new ReceiptProfileUnavailable() : error })
    space = await call(() => {
      opening = Promise.resolve().then(() => context.binding ? openSpace(`Published receipt ${id} ${crypto.randomUUID()}`, { profileId: context.binding.profileId }) : openSpace(`Published receipt ${id}`))
      return opening
    }, 3000).catch(error => { throw context.binding && !(error instanceof ReceiptTimeout) ? new ReceiptProfileUnavailable() : error })
    await call(() => verifyReceiptSpace(context.binding, space, listSpaces), 3000).catch(error => { throw context.binding ? new ReceiptProfileUnavailable() : error })
    result = await (async () => {
      const page = space.page('p1')
      await call(() => page.goto(entries[context.platform], { timeout: Math.max(1, Math.min(15_000, workDeadline - Date.now())) }), 15_000)
      const until = Math.min(workDeadline, Date.now() + 12_000)
      let prior, since, firstIdentity, selected = false
      while (Date.now() < until) {
        const view = await call(() => page.evaluate(inspectPublishedList, { platform: context.platform }))
        if (view?.outcome === 'login') return { outcome: 'login' }
        if (context.binding && context.platform === 'wechat' && view?.identity) {
          let native
          try { native = await call(() => inspectNativeAccount(page, 'wechat')) }
          catch (error) { if (error instanceof ReceiptTimeout) throw error; return unavailable('account_unverified') }
          if (native?.error) return unavailable('account_unverified')
          view.identity = { ...view.identity, nativeType: native?.nativeType, nativeId: native?.nativeId, name: native?.name }
        }
        if (view?.identity) {
          const failure = checkIdentity(context, view.identity)
          if (failure) return failure
          const key = context.binding ? JSON.stringify([view.identity.nativeType, view.identity.nativeId]) : JSON.stringify(view.identity)
          if (firstIdentity && key !== firstIdentity) return { outcome: 'account_mismatch' }
          firstIdentity = key
          if (view.needsPublished && !selected) {
            selected = true
            const selection = await call(() => page.evaluate(inspectPublishedList, { platform: context.platform, selectPublished: true }))
            if (selection?.outcome === 'login') return { outcome: 'login' }
            if (selection?.identity) {
              const changed = checkIdentity(context, selection.identity)
              if (changed) return changed
              const selectionKey = context.binding ? JSON.stringify([selection.identity.nativeType, selection.identity.nativeId]) : JSON.stringify(selection.identity)
              if (selectionKey !== firstIdentity) return { outcome: 'account_mismatch' }
            }
          }
        }
        const signature = view?.ready ? JSON.stringify(view) : null
        if (!signature || signature !== prior) { prior = signature; since = Date.now() }
        if (signature && Date.now() - since >= 450) {
          await call(() => verifyReceiptSpace(context.binding, space, listSpaces), 3000).catch(error => { throw context.binding ? new ReceiptProfileUnavailable() : error })
          return decidePublishedReceipt(context, view)
        }
        await call(() => new Promise(resolve => setTimeout(resolve, 175)), 250)
      }
      return Date.now() >= workDeadline ? unavailable('timeout') : unavailable('list_unverified')
    })()
  } catch (error) {
    result = unavailable(error instanceof ReceiptProfileUnavailable ? 'profile_unavailable' : error instanceof ReceiptTimeout || /tim(?:e|ed)\s*out|timeout/i.test(String(error?.message)) ? 'timeout' : 'read_failed')
  } finally {
    if (space) {
      try { await bounded(Promise.resolve().then(() => space.finish({ keep: [] })), Math.max(1, Math.min(cleanupMs, deadline - Date.now()))) }
      catch { result = unavailable('timeout') }
    } else if (opening) {
      // A late taskSpace response still owns a new page and must be closed.
      void opening.then(late => bounded(Promise.resolve().then(() => late.finish({ keep: [] })), 2500)).catch(() => {})
    }
  }
  return result ?? unavailable()
}

if (new URL(import.meta.url).searchParams.has('task')) {
  console.log('PUBLISHED_RECEIPT_JSON=' + JSON.stringify(await runPublishedReceipt(new URL(import.meta.url).searchParams)))
}
