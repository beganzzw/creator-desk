// Deterministic receipt read: one creator route, one loaded published-list window.
// No editor, upload, publish action, data details, scrolling or historical pagination.
import { normalizeTitle, parseBeijingTime, receiptBinding, checkReceiptIdentity, receiptAccountIdentity,
  verifyReceiptProfile, verifyReceiptSpace, ReceiptProfileUnavailable } from './published-receipt.mjs'

const entry = 'https://creator.douyin.com/creator-micro/content/manage'
const unavailable = reason => ({ outcome: 'unavailable', ...(reason && { reason }) })
const nativeId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : ''
const name = value => typeof value === 'string' && value.trim() && value.length <= 128 && !/[\r\n]/u.test(value) ? value.trim() : ''
export const firstParagraph = value => typeof value === 'string' ? normalizeTitle(value.trim().split(/\r?\n/u)[0]) : ''

// Only the card's dedicated publication field may corroborate create_time. Generic
// card text can contain upload dates, duration labels or dates quoted in the caption.
export function parseDouyinPublishedTime(value) {
  if (typeof value !== 'string') return null
  const match = /^(20\d{2})年(\d{2})月(\d{2})日 (\d{2}:\d{2}(?::\d{2})?)$/.exec(value.trim())
  return match ? parseBeijingTime(`${match[1]}-${match[2]}-${match[3]} ${match[4]}`) : null
}

export function parseDouyinTask(task, id = task?.id) {
  if (!/^task-[\da-f]+$/i.test(id || '') || task?.id !== id || task.platform !== 'douyin' || task.status !== 'awaiting_user') return unavailable('task_unverified')
  let binding
  try { binding = receiptBinding(task) } catch { return unavailable('binding_unverified') }
  const materials = task.result?.preparedMaterials ?? task.result?.receiptMaterials ?? (task.mode === 'receipt' ? task.details?.materials : null)
  const title = normalizeTitle(materials?.title), paragraph = firstParagraph(materials?.body)
  if (!title && !paragraph) return unavailable('title_missing')
  const accounts = new Set([task.result?.expectedAccount, task.details?.channel?.account, task.details?.channel?.configuredAccount].map(name).filter(Boolean))
  if (!binding && accounts.size > 1) return unavailable('target_account_conflict')
  const expectedAccount = accounts.values().next().value || ''
  if (!binding && !expectedAccount) return unavailable('target_account_missing')
  const manualPublished = task.result?.manualPublished === true, handoff = parseBeijingTime(task.result?.handedOffAt)
  if (!manualPublished && !handoff) return unavailable('handoff_unverified')
  return { context: { id, ...(task.details?.requiresVideoProof && {requiresVideoProof:true}), title, paragraph, binding, expectedAccount, manualPublished, handedOffAt: handoff?.time || '' } }
}

function checkIdentity(context, identity) {
  const failure = checkReceiptIdentity(context.binding, identity)
  if (failure) return failure
  if (!identity || identity.nativeType !== 'douyin.uid' || !nativeId(identity.nativeId) || !name(identity.name)) return unavailable('account_unverified')
  return !context.binding && identity.name !== context.expectedAccount ? { outcome: 'account_mismatch' } : null
}

export function decideDouyinReceipt(context, view, now = Date.now()) {
  if (!context || (!context.title && !context.paragraph) || (!context.binding && !context.expectedAccount)) return unavailable('task_unverified')
  if (view?.outcome === 'login') return { outcome: 'login' }
  const failure = checkIdentity(context, view?.identity)
  if (failure) return failure
  if (view.ready !== true || !Array.isArray(view.rows) || view.unreadable) return unavailable('list_unverified')
  if (view.activeTab !== '已发布') return unavailable('published_tab_unverified')
  const matches = view.rows.filter(row => context.title && normalizeTitle(row?.title) === context.title ||
    context.paragraph && firstParagraph(row?.desc) === context.paragraph)
  if (matches.length > 1) return { outcome: 'ambiguous' }
  if (!matches.length) return unavailable('recent_list_only')
  const [row] = matches, owner = nativeId(row.owner), id = nativeId(row.id)
  if (!owner) return unavailable('work_owner_unverified')
  if (context.requiresVideoProof && (row.photo !== false || !row.video)) return unavailable('video_type_unverified')
  if (owner !== view.identity.nativeId) return { outcome: 'account_mismatch' }
  if (!id) return unavailable('native_id_unverified')
  const status = row.status
  if (!status || typeof status !== 'object' || Array.isArray(status)) return unavailable('publication_unverified')
  if (status.is_draft === true || status.is_draft === 1) return { outcome: 'draft' }
  if (status.is_scheduled === true || status.is_scheduled === 1) return { outcome: 'scheduled' }
  if (/审核|未发布|草稿|定时|私密|仅自己|已删除|下架|待发布|已隐藏/u.test(row.statusText || '')) return unavailable('publication_unverified')
  // Require actual negative review/deletion flags, not the absence of status evidence.
  const off = value => value === false || value === 0
  if (!off(status.in_reviewing) || !off(status.is_delete) ||
      ['is_private', 'is_prohibited', 'is_draft', 'is_scheduled'].some(key => status[key] != null && !off(status[key])) ||
      status.private_status != null && status.private_status !== 0 ||
      status.state != null && status.state !== 'published') return unavailable('publication_unverified')
  if (row.statusValue != null && row.statusValue !== 102) return unavailable('publication_unverified')
  const corroboratedCreateTime = row.publishTime == null
  const displayedTime = parseDouyinPublishedTime(row.publishedText)
  if (corroboratedCreateTime && (view.publishedFilterVerified !== true || row.statusValue !== 102 || !displayedTime)) return { outcome: 'no_time' }
  const seconds = corroboratedCreateTime ? row.createTime : row.publishTime
  if (!(typeof seconds === 'string' && /^[1-9]\d{0,9}$/.test(seconds) || Number.isSafeInteger(seconds) && seconds > 0)) return { outcome: 'no_time' }
  const at = Number(seconds) * 1000
  if (!Number.isSafeInteger(at) || !Number.isFinite(now) || at > now) return { outcome: 'no_time' }
  const date = new Date(at + 28_800_000)
  if (!Number.isFinite(date.getTime())) return { outcome: 'no_time' }
  const time = parseBeijingTime(date.toISOString().slice(0, 19))
  if (!time || time.at !== at) return { outcome: 'no_time' }
  if (displayedTime && Math.floor(displayedTime.at / displayedTime.precision) !== Math.floor(at / displayedTime.precision)) return { outcome: 'no_time' }
  if (!context.manualPublished) {
    const handoff = parseBeijingTime(context.handedOffAt)
    if (!handoff) return unavailable('handoff_unverified')
    if (at < handoff.at) return unavailable('before_handoff')
  }
  const account = view.identity.name, url = `https://www.douyin.com/${row.photo === true ? 'note' : 'video'}/${id}`
  const timeEvidence = corroboratedCreateTime
    ? `已发布卡片发表时间 ${displayedTime.time.slice(0, displayedTime.precision === 60_000 ? 16 : 19).replace('T', ' ')}，原生 create_time ${seconds} 与卡片发表时间核对到${displayedTime.precision === 60_000 ? '分钟' : '秒'}（对应 ${time.time.replace('T', ' ')}，北京时间）`
    : `平台 publish_time ${seconds}，实际发布时间 ${time.time.replace('T', ' ')}（北京时间）`
  const evidence = `抖音创作者中心「已发布」：账号 ${account}（UID ${view.identity.nativeId}），当前已加载列表唯一标题或原文首段完全匹配，作品 ID ${id}，${timeEvidence}；${context.manualPublished ? '手动已发核对' : '按交还时间核对'}，未遍历历史分页。`
  return { outcome: 'published', receipt: { ...(context.requiresVideoProof && {contentType:'video'}), status: 'published', account, submittedAt: time.time.slice(0, 16), url, nativeId: id, evidence,
    ...(context.binding && { accountIdentity: receiptAccountIdentity(context.binding, view.identity) }) } }
}

// Self-contained Page.evaluate callback. Read only the loaded DOM and allowlisted fiber
// fields. The only clicks select the exact published status filter; no work actions.
// Do not call readDomestic: that reader paginates and visits metric details.
export async function inspectDouyinList({ selectPublished = '' } = {}) {
  const route = location.pathname.replace(/\/$/, '')
  if (['creator.douyin.com', 'sso.douyin.com'].includes(location.hostname) && /(?:^|\/)(?:login|signin|passport)(?:[/.]|$)/i.test(route)) return { outcome: 'login' }
  if (location.origin + route !== 'https://creator.douyin.com/creator-micro/content/manage') return null
  const visible = node => node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
  const text = node => node?.innerText?.trim() || ''
  for (const node of shown(document, 'button,input,[role="dialog"],iframe,[class*="login" i]')) {
    if (node.closest('[class*="video-card-"]')) continue
    if (/^(?:请先登录|登录后查看|扫码登录|验证码登录|手机号登录|密码登录|登录\/注册|登录创作服务平台)$/.test(text(node))) return { outcome: 'login' }
  }
  const id = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : ''
  let identity
  try {
    const response = await fetch('/web/api/media/user/info/', { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3000) })
    if (response.status === 401) return { outcome: 'login' }
    if (!response.ok) return null
    const body = await response.json()
    if (body.status_code !== 0) return /未登录|请先登录|登录过期|登录已失效/.test(String(body.status_msg ?? body.message ?? '')) ? { outcome: 'login' } : null
    const uid = id(body.user?.uid), nickname = body.user?.nickname
    if (!uid || typeof nickname !== 'string' || !nickname.trim() || nickname.length > 128 || /[\r\n]/u.test(nickname)) return null
    identity = { nativeType: 'douyin.uid', nativeId: uid, name: nickname.trim() }
  } catch { return null }
  const panels = shown(document, '[class*="manage-v2-card-"]')
  if (panels.length !== 1) return { identity }
  const [panel] = panels
  const tabs = shown(panel, 'button[class*="is-active-"],[role="tab"][aria-selected="true"],.semi-select-selection-text,.ant-select-selection-item')
    .filter(node => /^已发布(?:\s*[（(]\d+[)）])?$/.test(text(node)))
  const activeTab = tabs.length === 1 ? '已发布' : ''
  const filters = shown(panel, '[class*="manage-v2-status-select-"][role="combobox"]')
  const works = shown(panel, 'button[class*="is-active-"]').filter(node => /^作品(?:\s*[（(]\d+[)）])?$/.test(text(node)))
  const nativeFilter = filters.length === 1 && works.length === 1
  const publishedFilterVerified = nativeFilter && text(filters[0]) === '已发布'
  if (!activeTab && !publishedFilterVerified) {
    if (!nativeFilter || !/^(?:审核状态|全部|审核中|未通过)$/.test(text(filters[0]))) return { identity, activeTab }
    const options = shown(document, '[role="listbox"] [role="option"]').filter(node => text(node) === '已发布')
    if (selectPublished === 'open' && !options.length) filters[0].click()
    else if (selectPublished === 'select' && options.length === 1) options[0].click()
    return { identity, needsPublished: true, publishedOptionReady: options.length === 1 }
  }
  if (shown(panel, 'input[type="search"],input[placeholder*="搜索"]').some(node => node.value?.trim())) return { identity, activeTab: '已发布', unreadable: true }
  const lists = shown(panel, '[class*="list-scroll-"]')
  if (lists.length !== 1) return { identity, activeTab }
  const [list] = lists, rows = []
  let unreadable = false
  for (const card of shown(list, '[class*="video-card-"]')) {
    const key = Object.keys(card).find(value => value.startsWith('__reactFiber'))
    let fiber = card[key], work
    for (let depth = 0; fiber && depth < 25; depth++, fiber = fiber.return) {
      work = Object.values(fiber.memoizedProps || {}).find(value => value && typeof value === 'object' && 'aweme_id' in value && 'desc' in value)
      if (work) break
    }
    if (!work) { unreadable = true; continue }
    const status = work.status && typeof work.status === 'object' ? Object.fromEntries(
      ['in_reviewing', 'is_delete', 'is_private', 'private_status', 'is_prohibited', 'is_scheduled', 'is_draft', 'state']
        .filter(field => Object.hasOwn(work.status, field)).map(field => [field, work.status[field]])) : null
    const publishFields = shown(card, '[class*="creator-work-card__publish-"]')
    rows.push({ id: id(work.aweme_id), owner: id(work.author?.uid), title: typeof work.item_title === 'string' ? work.item_title : '',
      desc: typeof work.desc === 'string' ? work.desc : '', status,
      statusValue: typeof work.status_value === 'number' ? work.status_value : null,
      statusText: shown(card, '[class*="status-"],[class*="statusText"],[class*="status-text"]').map(text).join(' '),
      publishedText: publishFields.length === 1 ? text(publishFields[0]).split(/\r?\n/u)[0] : '',
      publishTime: work.publish_time == null ? null : typeof work.publish_time === 'string' || typeof work.publish_time === 'number' ? work.publish_time : 'unverified',
      createTime: typeof work.create_time === 'string' || typeof work.create_time === 'number' ? work.create_time : null,
      ...(work.video?.play_addr && {video:true}), photo: Array.isArray(work.images) && work.images.length > 0 || work.aweme_type === 68 })
  }
  const verifiedEmpty = !rows.length && /^(?:暂无作品|还没有发布作品|暂无内容|暂无数据)$/.test(text(list))
  return rows.length || verifiedEmpty || unreadable ? { identity, activeTab: '已发布', publishedFilterVerified, rows, ready: true, unreadable } : { identity, activeTab: '已发布' }
}

class ReceiptTimeout extends Error {}
async function bounded(promise, ms) {
  let timer
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new ReceiptTimeout()), Math.max(1, ms)) })]) }
  finally { clearTimeout(timer) }
}

export async function runDouyinReceipt(params, { fetch: fetchTask = globalThis.fetch, taskSpace: openSpace = globalThis.taskSpace,
  profiles: listProfiles = globalThis.profiles, listTaskSpaces: listSpaces = globalThis.listTaskSpaces, timeoutMs = 55_000 } = {}) {
  const id = params.get('task'), desk = params.get('desk'), port = desk?.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/)?.[1]
  if (!/^task-[\da-f]+$/i.test(id || '') || !port || Number(port) < 1 || Number(port) > 65535 || params.getAll('task').length !== 1 || params.getAll('desk').length !== 1) return unavailable('parameters_unverified')
  const budget = Number.isFinite(timeoutMs) ? Math.min(55_000, Math.max(10, timeoutMs)) : 55_000
  const deadline = Date.now() + budget, cleanupMs = Math.min(2500, Math.floor(budget / 10)), workDeadline = deadline - cleanupMs
  const call = (operation, cap = 8000) => {
    const remaining = workDeadline - Date.now()
    if (remaining <= 0) throw new ReceiptTimeout()
    return bounded(Promise.resolve().then(operation), Math.min(cap, remaining))
  }
  let space, opening, result
  try {
    const body = await call(async () => {
      const response = await fetchTask(new URL(`/api/agent/tasks/${id}`, desk), { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(Math.max(1, Math.min(3000, workDeadline - Date.now()))) })
      return response.ok ? response.json() : null
    }, 3000)
    const parsed = parseDouyinTask(body?.task, id)
    if (!parsed.context) return parsed
    const context = parsed.context
    await call(() => verifyReceiptProfile(context.binding, listProfiles), 3000).catch(error => { throw context.binding ? new ReceiptProfileUnavailable() : error })
    space = await call(() => {
      opening = Promise.resolve().then(() => context.binding ? openSpace(`Douyin receipt ${id} ${crypto.randomUUID()}`, { profileId: context.binding.profileId }) : openSpace(`Douyin receipt ${id}`))
      return opening
    }, 3000).catch(error => { throw context.binding && !(error instanceof ReceiptTimeout) ? new ReceiptProfileUnavailable() : error })
    await call(() => verifyReceiptSpace(context.binding, space, listSpaces), 3000).catch(error => { throw context.binding ? new ReceiptProfileUnavailable() : error })
    const page = space.page('p1')
    await call(() => page.goto(entry, { timeout: Math.max(1, Math.min(15_000, workDeadline - Date.now())) }), 15_000)
    const until = Math.min(workDeadline, Date.now() + 12_000)
    let prior, since, firstIdentity, openedPublished = false, selectedPublished = false
    while (Date.now() < until) {
      const view = await call(() => page.evaluate(inspectDouyinList))
      if (view?.outcome === 'login') { result = view; break }
      if (view?.identity) {
        const failure = checkIdentity(context, view.identity)
        if (failure) { result = failure; break }
        const key = JSON.stringify([view.identity.nativeType, view.identity.nativeId])
        if (firstIdentity && key !== firstIdentity) { result = { outcome: 'account_mismatch' }; break }
        firstIdentity = key
        if (view.needsPublished) {
          const action = view.publishedOptionReady && !selectedPublished ? 'select' : !openedPublished ? 'open' : ''
          if (action) {
            if (action === 'open') openedPublished = true
            else selectedPublished = true
            const selection = await call(() => page.evaluate(inspectDouyinList, { selectPublished: action }))
            if (selection?.outcome === 'login') { result = selection; break }
            const changed = checkIdentity(context, selection?.identity)
            if (changed) { result = changed; break }
            if (JSON.stringify([selection.identity.nativeType, selection.identity.nativeId]) !== firstIdentity) { result = { outcome: 'account_mismatch' }; break }
          }
        }
      }
      const signature = view?.ready ? JSON.stringify(view) : null
      if (!signature || signature !== prior) { prior = signature; since = Date.now() }
      if (signature && Date.now() - since >= 450) {
        await call(() => verifyReceiptSpace(context.binding, space, listSpaces), 3000).catch(error => { throw context.binding ? new ReceiptProfileUnavailable() : error })
        result = decideDouyinReceipt(context, view)
        break
      }
      await call(() => new Promise(resolve => setTimeout(resolve, 175)), 250)
    }
    result ??= unavailable(Date.now() >= workDeadline ? 'timeout' : 'list_unverified')
  } catch (error) {
    result = unavailable(error instanceof ReceiptProfileUnavailable ? 'profile_unavailable' : error instanceof ReceiptTimeout ? 'timeout' : 'read_failed')
  } finally {
    if (space) {
      try { await bounded(Promise.resolve().then(() => space.finish({ keep: [] })), Math.max(1, Math.min(cleanupMs, deadline - Date.now()))) }
      catch { result = unavailable('timeout') }
    } else if (opening) void opening.then(late => bounded(Promise.resolve().then(() => late.finish({ keep: [] })), 2500)).catch(() => {})
  }
  return result ?? unavailable()
}

if (new URL(import.meta.url).searchParams.has('task')) {
  console.log('DOUYIN_RECEIPT_JSON=' + JSON.stringify(await runDouyinReceipt(new URL(import.meta.url).searchParams)))
}
