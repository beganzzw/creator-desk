/* Identity-only Ego runner. No uploads, form actions, traffic readers or browser-data imports.
 * URL ?input=<private absolute JSON path> or ?input64=<base64url JSON> invokes main.
 * Existing execution spaces are observations only; identity checks use another space in
 * the explicitly selected profile. inspect hands off its temporary space on login;
 * a resumed prepare hands off the original execution space and closes its check.
 * prepare {videoId, expected: youtube.channel} may replace only a missing space/page.
 * Continuing on an existing recovery page additionally requires recoverKnownVideo:true
 * and resume:true; a recovery-like name never authorizes navigating an existing page.
 * recoveredVideoId attests the loaded editor's native video/channel fields;
 * requestedVideoId is an incomplete recovery and is safe to persist with its new coordinates.
 */
import { randomUUID } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

export const accountEntries = Object.freeze({
  douyin: 'https://creator.douyin.com/creator-micro/home',
  xhs: 'https://creator.xiaohongshu.com/new/note-manager',
  bilibili: 'https://member.bilibili.com/platform/upload-manager/article',
  youtube: 'https://studio.youtube.com/',
  channels: 'https://channels.weixin.qq.com/platform',
  kuaishou: 'https://cp.kuaishou.com/profile',
  zhihu: 'https://www.zhihu.com/creator',
  wechat: 'https://mp.weixin.qq.com/',
  stickers: 'https://sticker.weixin.qq.com/',
})
export const nativeTypes = Object.freeze({
  douyin: 'douyin.uid', xhs: 'xhs.user', bilibili: 'bilibili.mid',
  youtube: 'youtube.channel', channels: 'channels.finder',
  kuaishou: 'kuaishou.user', zhihu: 'zhihu.user', wechat: 'wechat.original',
})
export const sessionReasons = Object.freeze([
  'invalid_input', 'profile_unavailable', 'profiles_unavailable', 'unsupported_platform',
  'account_unverified', 'account_mismatch', 'login_required', 'permission_denied',
  'creator_page_unverified', 'task_space_unavailable', 'task_space_profile_mismatch',
  'task_space_profile_unverified', 'task_space_required', 'resume_page_missing',
  'browser_error', 'browser_timeout', 'browser_disconnected', 'browser_context_lost',
  'browser_control_required', 'login_handoff_failed', 'cleanup_failed',
  'unverified_result', 'reader_unavailable', 'video_unverified', 'video_mismatch',
])
const reasons = new Set(sessionReasons)
const text = (value, max = 256) => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value)
const spaceId = value => Number.isSafeInteger(value) && value > 0
const pageLabel = value => typeof value === 'string' && /^p[1-9]\d{0,3}$/.test(value)
const videoIdPattern = /^[\w-]{11}$/
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const numeric = /^[1-9]\d{0,19}$/
const patterns = {
  douyin: numeric, bilibili: numeric, kuaishou: numeric, xhs: /^[a-f\d]{24}$/i,
  youtube: /^UC[\w-]{22}$/, channels: /^[A-Za-z0-9_-]{1,128}$/,
  zhihu: /^[a-f\d]{32}$/i, wechat: /^gh_[A-Za-z0-9_-]{1,128}$/,
}
export function normalizeIdentity(platform, value) {
  // Refuse unsafe Numbers before conversion, even if a rounded value looks like an ID.
  const id = typeof value?.nativeId === 'string' ? value.nativeId : Number.isSafeInteger(value?.nativeId) ? String(value.nativeId) : ''
  if (!Object.hasOwn(nativeTypes, platform) || value?.nativeType !== nativeTypes[platform] ||
      !patterns[platform].test(id) || !text(value?.name, 128)) return null
  return { nativeType: nativeTypes[platform], nativeId: id, name: value.name }
}
export function safeSessionReason(error) {
  if (typeof error === 'string' && reasons.has(error)) return error
  if (reasons.has(error?.message)) return error.message
  const code = error?.code
  if (['EGO_USER_CONTROL', 'EGO_TASK_SPACE_NOT_ACTIVE', 'EGO_TASK_SPACE_UNASSIGNED', 'EGO_TASK_SPACE_OWNERSHIP_CONFLICT'].includes(code)) return 'browser_control_required'
  if (error?.name === 'TimeoutError' || ['ETIMEDOUT', 'EGO_PAGE_UNRESPONSIVE', 'EGO_PAGE_EVALUATION_TIMED_OUT'].includes(code)) return 'browser_timeout'
  if (code === 'EGO_TASK_SPACE_NAME_IN_USE') return 'task_space_required'
  if (['ECONNRESET', 'ECONNREFUSED', 'EPIPE'].includes(code)) return 'browser_disconnected'
  return 'browser_error'
}

// A self-contained Page callback. Only allowlisted identity fields cross the Page boundary.
// Domestic GETs and response checks mirror traffic-domestic.mjs readApi, which is private;
// do not call readDomestic/readOther here: those also collect works and traffic.
async function identityView({ platform, entry, nativeType }) {
  const expected = new URL(entry)
  const path = location.pathname.replace(/\/$/, '')
  const visible = el => el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const shown = selector => [...document.querySelectorAll(selector)].filter(visible)
  const cleanName = name => typeof name === 'string' && name.trim() && name.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(name) ? name.trim() : null
  const stableId = (id, pattern) => {
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) return null
    return pattern.test(String(id)) ? String(id) : null
  }
  const result = (id, name, pattern) => {
    const nativeId = stableId(id, pattern), validName = cleanName(name)
    return nativeId && validName ? { nativeType, nativeId, name: validName } : { error: 'account_unverified' }
  }
  const loginOrigins = {
    youtube: ['https://accounts.google.com'], bilibili: ['https://passport.bilibili.com'],
    douyin: ['https://sso.douyin.com'], kuaishou: ['https://passport.kuaishou.com', 'https://id.kuaishou.com'],
  }
  if (loginOrigins[platform]?.includes(location.origin)) return { error: 'login_required' }
  if (location.origin !== expected.origin) return { error: 'creator_page_unverified' }
  if (/(?:^|\/)(?:login|signin|passport)(?:[/.]|$)/i.test(path)) return { error: 'login_required' }
  for (const el of shown('button,a,input,[role="dialog"],iframe,[class*="login" i]')) {
    if (el.closest('.note-card,[class*="video-card-"],.article-card')) continue
    if (el.matches('iframe') && /^https:\/\/(?:open\.weixin\.qq\.com\/connect\/qrconnect|passport\.bilibili\.com\/)/.test(el.src)) return { error: 'login_required' }
    const value = (el.innerText || el.placeholder || el.title || '').trim()
    if (/^(?:立即登录|请先登录|登录后查看|扫码登录|验证码登录|手机号登录|密码登录|账号登录|帐号登录|登录\/注册|登录创作服务平台|登录视频号助手|微信公众平台登录|使用微信扫码登录|微信扫一扫，选择公众平台账号登录)$/.test(value) ||
        (el.matches('[role="dialog"],[class*="login" i]') && /扫码登录|验证码登录|手机号登录|请先登录/.test(value))) return { error: 'login_required' }
  }
  if (['douyin', 'xhs', 'bilibili', 'zhihu'].includes(platform)) {
    if (path !== expected.pathname.replace(/\/$/, '')) return { error: 'creator_page_unverified' }
    const urls = { douyin: '/web/api/media/user/info/', xhs: '/api/galaxy/user/info', bilibili: 'https://api.bilibili.com/x/web-interface/nav', zhihu: '/api/v4/me' }
    try {
      const response = await fetch(urls[platform], { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) })
      if (response.status === 401) return { error: 'login_required' }
      if (response.status === 403) return { error: 'permission_denied' }
      if (!response.ok) return { error: 'account_unverified' }
      const x = await response.json()
      if (platform === 'zhihu') return result(x.id, x.name, /^[a-f\d]{32}$/i)
      const code = platform === 'douyin' ? x.status_code : x.code
      if ((platform === 'bilibili' && (code === -101 || x.data?.isLogin === false)) ||
          (code !== 0 && /未登录|没有登录|请先登录|登录过期|登录已失效|not logged in/i.test(String(x.message ?? x.msg ?? x.status_msg)))) return { error: 'login_required' }
      if (code !== 0 || (platform === 'bilibili' && x.data?.isLogin !== true)) return { error: 'account_unverified' }
      const user = platform === 'douyin' ? x.user : x.data
      return platform === 'douyin' ? result(user?.uid, user?.nickname, /^[1-9]\d{0,19}$/) :
        platform === 'xhs' ? result(user?.userId, user?.userName, /^[a-f\d]{24}$/i) : result(user?.mid, user?.uname, /^[1-9]\d{0,19}$/)
    } catch (e) { return { error: e.name === 'TimeoutError' ? 'browser_timeout' : 'account_unverified' } }
  }
  if (platform === 'youtube') {
    const id = path.match(/^\/channel\/(UC[\w-]{22})(?:\/|$)/)?.[1]
    const nodes = shown('ytcp-navigation-drawer #entity-name')
    if (!id || nodes.length !== 1) return { error: 'account_unverified' }
    const name = nodes[0].innerText?.trim()
    if (/^(?:Your channel|Channel content|我的频道|频道内容)$/i.test(name || '')) return { error: 'account_unverified' }
    return result(id, name, /^UC[\w-]{22}$/)
  }
  if (platform === 'channels') {
    if (path !== '/platform') return { error: 'creator_page_unverified' }
    const nodes = shown('.finder-info-container h2.finder-nickname')
    if (nodes.length !== 1) return { error: 'account_unverified' }
    const ids = [...nodes[0].closest('.finder-info-container').querySelectorAll('.finder-uniq-id-wrap')].filter(visible)
    const id = ids.length === 1 && ids[0].innerText?.match(/^\s*视频号\s*ID\s*[:：]\s*([A-Za-z0-9_-]+)\s*$/u)?.[1]
    return result(id, nodes[0].innerText, /^[A-Za-z0-9_-]{1,128}$/)
  }
  if (platform === 'wechat') {
    if (path !== '/cgi-bin/home') return { error: 'account_unverified' }
    const data = window.wx?.data, nodes = shown('.mp_account_box .acount_box-nickname')
    const name = cleanName(data?.nick_name ?? data?.nickname)
    if (nodes.length !== 1 || !name || cleanName(nodes[0].innerText) !== name ||
        (data?.nick_name && data?.nickname && cleanName(data.nick_name) !== cleanName(data.nickname))) return { error: 'account_unverified' }
    const pattern = /^gh_[A-Za-z0-9_-]{1,100}$/
    if (stableId(data.user_name, pattern)) return result(data.user_name, name, pattern)
    // The configurable public handle isn't a stable identity. Read the original
    // identifier only from the same signed-in account's own settings response.
    const uin = stableId(data.uin, /^[1-9]\d{0,19}$/)
    if (!uin || String(window.wx.uin) !== uin) return { error: 'account_unverified' }
    const links = [...document.querySelectorAll('a[href*="/cgi-bin/settingpage"]')].map(a => new URL(a.href))
      .filter(u => u.origin === expected.origin && !u.username && !u.password && u.pathname === '/cgi-bin/settingpage' &&
        u.searchParams.get('action') === 'index' && u.searchParams.get('t') === 'setting/index')
    if (!links.length) return { error: 'account_unverified' }
    const response = await fetch(links[0].href, { method: 'GET', credentials: 'same-origin', redirect: 'error', cache:'no-store', signal:AbortSignal.timeout(6000) })
    if (!response.ok || response.redirected) return { error: 'account_unverified' }
    const source = await response.text()
    const ids = new Set([...source.matchAll(/\boriginal_username\s*:\s*['"](gh_[\w-]+)['"]/g)].map(m => m[1]))
    const numbers = new Set([...source.matchAll(/\buin\s*:\s*['"](\d+)['"]/g)].map(m => m[1]))
    if (ids.size !== 1 || numbers.size !== 1 || !numbers.has(uin) || String(window.wx.uin) !== uin ||
        cleanName(nodes[0].innerText) !== name) return { error: 'account_unverified' }
    return result([...ids][0], name, pattern)
  }
  if (platform === 'kuaishou') {
    if (path !== '/profile') return { error: 'creator_page_unverified' }
    const identities = new Map()
    for (const el of document.querySelectorAll('*')) {
      const data = el.__vue__?.$data?.personalInfo
      const name = cleanName(data?.userName || data?.nickname)
      if (!visible(el) || !name || !el.innerText?.split('\n').some(line => line.trim() === name)) continue
      const id = stableId(data.userId, /^[1-9]\d{0,19}$/)
      if (!id || (identities.has(id) && identities.get(id) !== name)) return { error: 'account_unverified' }
      identities.set(id, name)
    }
    if (identities.size !== 1) return { error: 'account_unverified' }
    const [[id, name]] = identities
    return result(id, name, /^[1-9]\d{0,19}$/)
  }
  return { error: 'unsupported_platform' }
}

export async function inspectAccount(page, platform) {
  if (!Object.hasOwn(nativeTypes, platform)) return { error: 'unsupported_platform' }
  const ctx = { platform, entry: accountEntries[platform], nativeType: nativeTypes[platform] }
  try {
    // DOM-based identities can arrive after goto() commits. Wait for a concrete identity
    // or login surface; only this read-only predicate is polled, never identity fetches.
    if (['youtube', 'channels', 'wechat', 'kuaishou'].includes(platform) && page.waitForFunction) {
      await page.waitForFunction(({ platform }) => {
        if (/\/(?:login|signin|passport)(?:\/|$)/i.test(location.pathname) ||
            /(?:^|\n)(?:立即登录|扫码登录|登录视频号助手|使用微信扫码登录)(?:\s|$)/u.test(document.body?.innerText || '')) return true
        if (platform === 'youtube') return location.origin === 'https://accounts.google.com' || !!document.querySelector('ytcp-navigation-drawer #entity-name')
        if (platform === 'channels') return !!document.querySelector('.finder-info-container h2.finder-nickname')
        if (platform === 'wechat') return !!document.querySelector('.mp_account_box .acount_box-nickname')
        return [...document.querySelectorAll('*')].some(el => el.__vue__?.$data?.personalInfo)
      }, { platform }, { timeout: 6000 }).catch(error => {
        if (safeSessionReason(error) === 'browser_control_required') throw error
      })
    }
    const view = await page.evaluate(identityView, ctx)
    if (view?.error) return { error: reasons.has(view.error) ? view.error : 'account_unverified' }
    return normalizeIdentity(platform, view) ?? { error: 'account_unverified' }
  } catch (error) { return { error: safeSessionReason(error) } }
}

// Recovery uses the same native video/channel fields as youtube-receipt.mjs.
// A URL alone does not attest that Studio loaded the requested video in this channel.
function youtubeRecoveryStage() {
  const path = location.pathname.replace(/\/$/, '')
  if (location.origin === 'https://accounts.google.com') return 'login'
  if (location.origin !== 'https://studio.youtube.com') return 'unverified'
  if (/^\/(?:signin|login)(?:\/|$)/i.test(path)) return 'login'
  if (/^\/video\/[\w-]{11}\/edit$/.test(path)) return 'editor'
  if (!path || /^\/channel\/UC[\w-]{22}(?:\/dashboard)?$/.test(path)) return 'home'
  return 'unverified'
}
function youtubeVideoView({ videoId, channelId }) {
  const path = location.pathname.replace(/\/$/, '')
  if (location.origin === 'https://accounts.google.com' ||
      (location.origin === 'https://studio.youtube.com' && /^\/(?:signin|login)(?:\/|$)/i.test(path))) return { error: 'login_required' }
  if (location.origin !== 'https://studio.youtube.com') return { error: 'creator_page_unverified' }
  const routeId = path.match(/^\/video\/([\w-]{11})\/edit$/)?.[1]
  if (!routeId) return { error: 'video_unverified' }
  if (routeId !== videoId) return { error: 'video_mismatch' }
  const videos = [...document.querySelectorAll('ytcp-video-metadata-editor, ytcp-video-info')]
    .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
    .map(node => node.video).filter(Boolean)
  if (!videos.length) return { error: 'video_unverified' }
  if (videos.some(video => typeof video.videoId !== 'string' || video.videoId !== videoId)) return { error: 'video_mismatch' }
  if (videos.some(video => video.channelId && video.channelId !== channelId)) return { error: 'account_mismatch' }
  if (!videos.some(video => video.channelId === channelId)) return { error: 'video_unverified' }
  return { videoId, channelId }
}
async function inspectYoutubeVideo(page, videoId, channelId) {
  if (page.waitForFunction) {
    await page.waitForFunction(() => location.origin === 'https://accounts.google.com' ||
      /\/(?:signin|login)(?:\/|$)/i.test(location.pathname) ||
      [...document.querySelectorAll('ytcp-video-metadata-editor, ytcp-video-info')].some(node => node.video?.videoId),
    undefined, { timeout: 6000 }).catch(error => {
      if (safeSessionReason(error) === 'browser_control_required') throw error
    })
  }
  const view = await page.evaluate(youtubeVideoView, { videoId, channelId })
  if (view?.error) fail(reasons.has(view.error) ? view.error : 'video_unverified')
  if (view?.videoId !== videoId || view?.channelId !== channelId) fail('video_unverified')
}

export async function readProfiles(runtime = globalThis) {
  try {
    const rows = await runtime.profiles()
    if (!Array.isArray(rows) || rows.length > 256 || rows.some(row => !text(row?.id) || !text(row?.name, 128) || typeof row.isDefault !== 'boolean') ||
        new Set(rows.map(row => row.id)).size !== rows.length) return { profiles: [], error: 'profiles_unavailable' }
    return { profiles: rows.map(({ id, name, isDefault }) => ({ id, name, isDefault })) }
  } catch { return { profiles: [], error: 'profiles_unavailable' } }
}
const fail = reason => { throw new Error(reason) }
function matchingSpace(rows, id, profileId) {
  if (!Array.isArray(rows)) fail('task_space_unavailable')
  const found = rows.filter(row => row.id === id)
  if (found.length !== 1) fail('task_space_unavailable')
  const row = found[0]
  if (!text(row.profileId)) fail('task_space_profile_unverified')
  if (row.profileId !== profileId) fail('task_space_profile_mismatch')
  return row
}

export const isAccountAction = action => action === 'login' || action === 'check'
export const validAccountRequest = input => typeof input.platform === 'string' &&
  Object.keys(input).every(key => ['action', 'platform', 'profileId'].includes(key))

export async function main(input, runtime = globalThis) {
  if (input?.action === 'profiles') return readProfiles(runtime)
  const profileId = text(input?.profileId) ? input.profileId : ''
  const hasVideo = input?.videoId !== undefined
  let originalCoordinates, executionCoordinates, pendingVideoId
  let space, keep = false, verifiedProfile = false, stopped = false, result
  const errorResult = reason => ({ status: 'error', profileId,
    ...((keep && executionCoordinates) || originalCoordinates || {}),
    ...(pendingVideoId && (executionCoordinates || originalCoordinates) && { requestedVideoId: pendingVideoId }), reason })
  const awaitingLogin = async (target, coordinates) => {
    try { await target.handOff() } catch { fail('login_handoff_failed') }
    return { status: 'awaiting_login', profileId, ...coordinates,
      ...(pendingVideoId && { requestedVideoId: pendingVideoId }), reason: 'login_required' }
  }
  try {
    const accountAction = isAccountAction(input?.action)
    if (!input || (accountAction ? !validAccountRequest(input) : !['inspect', 'prepare', 'space'].includes(input.action)) ||
        (input.resume !== undefined && typeof input.resume !== 'boolean') ||
        (input.recoverKnownVideo !== undefined && typeof input.recoverKnownVideo !== 'boolean') ||
        (input.recoverKnownVideo === true && (!hasVideo || input.resume !== true)) ||
        (input.attemptId !== undefined && (typeof input.attemptId !== 'string' || input.attemptId.length !== 36 || !uuidPattern.test(input.attemptId))) ||
        (input.taskId !== undefined && !text(input.taskId, 200)) ||
        (input.action === 'prepare' && !text(input.taskId, 200)) ||
        (input.taskSpaceId !== undefined && !spaceId(input.taskSpaceId)) ||
        (input.pageLabel !== undefined && !pageLabel(input.pageLabel)) ||
        (input.resume === true && !spaceId(input.taskSpaceId) && !hasVideo) ||
        (input.action === 'space' && (!spaceId(input.taskSpaceId) || !pageLabel(input.pageLabel))) ||
        (input.pageLabel !== undefined && !spaceId(input.taskSpaceId))) fail('invalid_input')
    if (hasVideo && (input.action !== 'prepare' || input.platform !== 'youtube' ||
        typeof input.videoId !== 'string' || input.videoId.length !== 11 || !videoIdPattern.test(input.videoId) ||
        input.expected?.nativeType !== nativeTypes.youtube || typeof input.expected.nativeId !== 'string' ||
        !patterns.youtube.test(input.expected.nativeId))) fail('invalid_input')
    if (!profileId) fail('profile_unavailable')
    const available = await readProfiles(runtime)
    if (available.error || !available.profiles.some(row => row.id === profileId)) fail('profile_unavailable')
    if (input.action !== 'space' && !Object.hasOwn(nativeTypes, input.platform)) fail('unsupported_platform')
    if (input.action !== 'space' && input.expected !== undefined && (!text(input.expected?.nativeType, 80) || !text(input.expected?.nativeId))) fail('invalid_input')
    const entries = await runtime.listTaskSpaces()
    if (!Array.isArray(entries)) fail('task_space_unavailable')
    const taskPrefix = `风筝发布 ${input.taskId}`
    const legacyTaskPrefix = `洞察发布 ${input.taskId}`
    const executionName = taskPrefix + (input.attemptId ? ` ${input.attemptId}` : '')
    const legacyExecutionName = legacyTaskPrefix + (input.attemptId ? ` ${input.attemptId}` : '')
    const recoveryPrefix = `${executionName} 恢复 `
    const legacyRecoveryPrefix = `${legacyExecutionName} 恢复 `
    let original, originalSpace, restoreMissing = hasVideo && input.taskSpaceId === undefined, continueRecovery = false
    if (input.taskSpaceId !== undefined) {
      if (hasVideo && !entries.some(row => row.id === input.taskSpaceId)) restoreMissing = true
      else original = matchingSpace(entries, input.taskSpaceId, profileId)
    }
    if (original) {
      originalCoordinates = { taskSpaceId: original.id, pageLabel: input.pageLabel ?? 'p1' }
      // Live Ego 2.2.1 pauses taskSpace(id) for delegated ownership. Only an explicit
      // prepare resume may acquire control; missing-page recovery cannot bypass it.
      if (!(input.action === 'prepare' && input.resume === true) && original.ownership !== 'agent') fail('browser_control_required')
      if (input.action === 'prepare' && input.resume === true) {
        if (original.ownership === 'agentDelegatedToUser') originalSpace = await runtime.takeOverTaskSpace(original.id)
        else if (original.ownership === 'user') originalSpace = await runtime.claimTaskSpace(original.id)
        else if (original.ownership === 'agent') originalSpace = await runtime.taskSpace(original.id)
        else fail('browser_control_required')
      } else originalSpace = await runtime.taskSpace(original.id)
      matchingSpace(await runtime.listTaskSpaces(), original.id, profileId)
      const originalPages = await originalSpace.pages()
      if (!Array.isArray(originalPages)) fail('resume_page_missing')
      if (!originalPages.some(page => page.label === originalCoordinates.pageLabel)) {
        if (!hasVideo || original.ownership !== 'agent') fail('resume_page_missing')
        restoreMissing = true
      } else if (input.recoverKnownVideo === true) {
        // The parent persists this intent only for a pending known-video recovery.
        // Names can validate a recorded video but never grant navigation on their own.
        if (original.createdBy !== 'agent') fail('video_unverified')
        const matchedPrefix = [taskPrefix, legacyTaskPrefix].find(p => original.name?.startsWith(p + ' '))
        const marker = matchedPrefix ? original.name.lastIndexOf(' 恢复 ') : -1
        if (matchedPrefix && marker >= matchedPrefix.length) {
          const tail = original.name.slice(marker + ' 恢复 '.length)
          if (!/^[\w-]{11} [\da-f-]{36}$/i.test(tail)) fail('video_unverified')
          if (tail.slice(0, 11) !== input.videoId) fail('video_mismatch')
        }
        continueRecovery = true
        pendingVideoId = input.videoId
      }
    }
    if (input.action === 'space') return { status: 'ok', profileId, ...originalCoordinates }
    const isNewExecution = input.action === 'prepare' && (!original || restoreMissing)
    if (isNewExecution && entries.some(row => row.id !== original?.id &&
        (row.name === executionName || row.name === legacyExecutionName ||
         (restoreMissing && (row.name?.startsWith(recoveryPrefix) || row.name?.startsWith(legacyRecoveryPrefix)))))) fail('task_space_required')
    const inspectionName = input.taskId && input.attemptId ? `风筝账号核验 ${input.taskId} ${input.attemptId}` :
      `风筝账号核验 ${input.platform} ${randomUUID()}`
    const name = restoreMissing ? `${recoveryPrefix}${input.videoId} ${randomUUID()}` :
      isNewExecution ? executionName : inspectionName
    space = await runtime.taskSpace(name, { profileId })
    if (!spaceId(space?.spaceId)) fail('task_space_unavailable')
    // Never use name reuse to replace, close or navigate an existing task's Page.
    if ((accountAction || restoreMissing) && entries.some(row => row.id === space.spaceId)) fail('task_space_required')
    const createdMetadata = matchingSpace(await runtime.listTaskSpaces(), space.spaceId, profileId)
    verifiedProfile = true
    if (createdMetadata.ownership !== 'agent') fail('browser_control_required')
    const pages = await space.pages()
    if (!Array.isArray(pages) || !pages.some(page => page.label === 'p1')) fail('resume_page_missing')
    const page = space.page('p1')
    const where = { taskSpaceId: space.spaceId, pageLabel: 'p1' }
    if (isNewExecution) executionCoordinates = where
    if (restoreMissing) pendingVideoId = input.videoId
    await page.goto(accountEntries[input.platform], { timeout: 15000 })
    if (input.action === 'login') {
      result = await awaitingLogin(space, where)
      keep = true
      return result
    }
    const identity = await inspectAccount(page, input.platform)
    if (identity.error === 'login_required' && input.action !== 'check') {
      const handoffOriginal = input.action === 'prepare' && original && !restoreMissing
      result = await awaitingLogin(handoffOriginal ? originalSpace : space, handoffOriginal ? originalCoordinates : where)
      keep = !handoffOriginal
    } else if (identity.error) fail(identity.error)
    else if (input.expected && (input.expected.nativeType !== identity.nativeType || input.expected.nativeId !== identity.nativeId)) fail('account_mismatch')
    else if (restoreMissing || continueRecovery) {
      const executionSpace = restoreMissing ? space : originalSpace
      const executionPage = restoreMissing ? page : originalSpace.page(originalCoordinates.pageLabel)
      const coordinates = restoreMissing ? where : originalCoordinates
      try {
        const stage = restoreMissing ? 'home' : await executionPage.evaluate(youtubeRecoveryStage)
        if (!['home', 'login', 'editor'].includes(stage)) fail('video_unverified')
        if (stage !== 'editor') await executionPage.goto(`https://studio.youtube.com/video/${input.videoId}/edit`, { timeout: 15000 })
        await inspectYoutubeVideo(executionPage, input.videoId, identity.nativeId)
        keep = restoreMissing
        result = { status: 'ok', profileId, ...coordinates, identity, recoveredVideoId: input.videoId }
      } catch (error) {
        if (safeSessionReason(error) !== 'login_required') throw error
        result = await awaitingLogin(executionSpace, coordinates)
        keep = restoreMissing
      }
    } else {
      keep = isNewExecution
      result = { status: 'ok', profileId,
        ...(original ? originalCoordinates : keep ? where : {}), identity }
    }
  } catch (error) {
    const reason = safeSessionReason(error)
    stopped = reason === 'browser_control_required'
    // A verified execution page remains recoverable even when identity/video checks
    // fail. Error results never claim a recovered video or expose an unverified identity.
    if (executionCoordinates) keep = true
    result = errorResult(reason)
  } finally {
    if (space && verifiedProfile && !keep && !stopped) {
      try { await space.finish({ keep: [] }) } catch { result = errorResult('cleanup_failed') }
    }
  }
  return result
}

async function queryInput(query) {
  if ([...query].length !== 1) fail('invalid_input')
  if (query.has('input64')) {
    const encoded = query.get('input64')
    if (!encoded || encoded.length > 16384 || !/^[\w-]+$/.test(encoded)) fail('invalid_input')
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  }
  const path = query.get('input')
  if (!path || !isAbsolute(path) || /^(?:\\\\|\/\/)/.test(path)) fail('invalid_input')
  const info = await lstat(path)
  if (!info.isFile() || info.isSymbolicLink() || info.size > 12288 || (process.platform !== 'win32' && (info.mode & 0o077))) fail('invalid_input')
  return JSON.parse(await readFile(path, 'utf8'))
}
const query = new URL(import.meta.url).searchParams
if (query.size) {
  let result
  try { result = await main(await queryInput(query)) }
  catch { result = { status: 'error', profileId: '', reason: 'invalid_input' } }
  console.log('BROWSER_ACCOUNT_JSON=' + JSON.stringify(result))
}
