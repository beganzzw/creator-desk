export const deskOrigin = 'http://127.0.0.1:8789'
export const slot = windowId => `publish:${windowId}`

// Only inspect the manifest packaged with this extension.
export async function localUpdateVersion() {
  const current = chrome.runtime.getManifest()
  if (!current.key || current.update_url) return
  const response = await fetch(chrome.runtime.getURL('manifest.json'), {cache:'no-store'})
  if (!response.ok) return
  const next = await response.json()
  if (next.key !== current.key || next.name !== current.name || !/^\d+(?:\.\d+){0,3}$/.test(next.version)) return
  const parts = current.version.split('.').map(Number)
  const delta = next.version.split('.').map((part,i) => Number(part) - (parts[i] || 0))
  if (!(delta.find(n => n !== 0) > 0)) return
  return next.version
}

export async function deskRequest(origin, path, body, signal) {
  let response
  try {
    response = await fetch(`${origin}${path}`, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    } : { signal })
  } catch {
    throw Object.assign(new Error('无法连接本地工作台，请确认它已启动。'), {code:'DESK_UNREACHABLE'})
  }
  let result
  try { result = await response.json() } catch { throw new Error(`工作台未返回 JSON（HTTP ${response.status}）。`) }
  if (!response.ok) throw Object.assign(new Error(result?.error || result?.message || '工作台暂时无法处理这条发布任务。'), { status: response.status, code: result?.code })
  return result
}

// Older extensions kept this specific refusal in session storage. Never retry a cached attempt.
export function watchSkipped(watch) {
  return watch?.watching === false && (watch.status === 'bot_stopped' ||
    watch.message === '无法确认后台核对已登记。发布 Bot已停止，请先启动。')
}

const skipped = { watching: false, status: 'bot_stopped', message: '' }

// Opening the platform and registering its read-only watch have independent outcomes.
export async function registerPublishWatch(origin, { workId, platform }, watchEnabled = true) {
  if (watchEnabled === false) return skipped
  try {
    const result = await deskRequest(origin, '/api/publish-watch', { workId, platform })
    if (typeof result?.watching !== 'boolean' || (result.watching && (!result.taskId || !result.status))) {
      throw new Error('工作台返回的核对任务信息不完整。')
    }
    return { taskId: result.taskId, status: result.status, watching: result.watching,
      message: result.message || (result.watching ? '已安排后台只读核对。' : '未启动后台核对。') }
  } catch (error) {
    if (error.status === 409 && error.code === 'BOT_STOPPED') return skipped
    return { watching: false, message: `无法确认后台核对已登记。${error.message}` }
  }
}

export function fetchDraft(origin, workId, platform, options = {}) {
  const query = new URLSearchParams({ workId, platform })
  if (options.method === 'manual') {
    query.set('method', 'manual')
    if (options.scheduledAt) query.set('scheduledAt', options.scheduledAt)
    if (options.materialKey) query.set('materialKey', options.materialKey)
  }
  return deskRequest(origin, `/api/publish?${query}`)
}

export function fetchPublishWorks(origin, signal) {
  return deskRequest(origin, '/api/publish-works', undefined, signal)
}

function workEpisodeNumber(work) {
  if (Number.isFinite(work.episodeNumber)) return work.episodeNumber
  const match = /^(?:第\s*)?(\d+)\s*[期集]?$/.exec(String(work.episode ?? '').normalize('NFKC').trim())
  return match ? Number(match[1]) : -1
}

// The caller has already limited channels to the selected platform. Old servers
// include scheduled posts in activityAt, so only fall back to the video file date.
export function orderPublishWorks(works, preferred = '') {
  const tiers = [[], []]
  for (const work of works) {
    const matches = !preferred || work.channels?.some(ch => ch.ready && ch.contentType === preferred)
    tiers[matches ? 0 : 1].push(work)
  }
  const updated = work => Number(work.materialUpdatedAt ?? work.videoUpdatedAt) || 0
  return tiers.flatMap(tier => {
    tier.sort((a, b) => updated(b) - updated(a) || a.id.localeCompare(b.id))
    // Keep each series' positions in the timeline. Comparing pairs by episode
    // within a series and by date across series would give a non-transitive sort.
    const positions = new Map()
    tier.forEach((work, index) => {
      if (!work.series) return
      if (!positions.has(work.series)) positions.set(work.series, [])
      positions.get(work.series).push(index)
    })
    for (const indices of positions.values()) {
      const ordered = indices.map(i => tier[i]).sort((a, b) => workEpisodeNumber(b) - workEpisodeNumber(a))
      indices.forEach((index, i) => { tier[index] = ordered[i] })
    }
    return tier
  })
}

export const creatorHosts = {
  'creator.douyin.com': { basePlatform: 'douyin', contentType: '' },
  'creator.xiaohongshu.com': { basePlatform: 'xhs', contentType: '' },
  'channels.weixin.qq.com': { basePlatform: 'channels', contentType: '' },
  'mp.weixin.qq.com': { basePlatform: 'wechat', contentType: '' },
  'member.bilibili.com': { basePlatform: 'bilibili', contentType: '' },
  't.bilibili.com': { basePlatform: 'bilibili', contentType: 'image_set' },
  'cp.kuaishou.com': { basePlatform: 'kuaishou', contentType: '' },
  'studio.youtube.com': { basePlatform: 'youtube', contentType: 'video' },
  'www.youtube.com': { basePlatform: 'youtube', contentType: 'image_set' },
  'www.zhihu.com': { basePlatform: 'zhihu', contentType: '' },
  'zhuanlan.zhihu.com': { basePlatform: 'zhihu', contentType: 'article' },
}

function inferContentType(basePlatform, url) {
  const path = url.pathname.toLowerCase().replace(/\/$/, '')
  const params = url.searchParams
  if (basePlatform === 'xhs') {
    if (params.get('target') === 'image') return 'image_set'
    if (params.get('target') === 'video') return 'video'
  }
  if (basePlatform === 'channels') {
    if (path === '/platform/post/create' || path === '/platform/post/list') return 'video'
    if (path === '/platform/post/findernewlifecreate' || path === '/platform/post/findernewlifepostlist') return 'image_set'
  }
  if (basePlatform === 'wechat') {
    const type = params.get('type')
    if (type === '77') return 'image_set'
    if (type === '10') return 'article'
    if (type === '15' || /\/cgi-bin\/(video_edit|operate_video)/.test(path)) return 'video'
  }
  if (basePlatform === 'bilibili') {
    if (path.startsWith('/platform/upload/text/')) return 'article'
    if (path.startsWith('/platform/upload/video/')) return 'video'
  }
  if (basePlatform === 'zhihu') {
    if (path === '/pin/create') return 'image_set'
    if (path === '/write' || path.startsWith('/creator/manage/creation/article')) return 'article'
    if (path.startsWith('/upload-video') || path.startsWith('/zvideo') || path.startsWith('/creator/manage/creation/zvideo')) return 'video'
  }
  if (basePlatform === 'douyin') {
    if (path.includes('/post/image') || params.get('default-tab') === '3') return 'image_set'
    if (/^\/creator-micro\/content\/(upload|publish|post\/video)$/.test(path)) return 'video'
  }
  if (basePlatform === 'kuaishou') {
    if (path.includes('/article/publish/image')) return 'image_set'
    if (path === '/article/publish/video' || path === '/article/manage/video') return 'video'
  }
  return ''
}

export function detectPlatformFromUrl(rawUrl, platforms = []) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null
  let url
  try { url = new URL(rawUrl) } catch { return null }
  if (url.protocol !== 'https:') return null
  const matches = []
  for (const item of Array.isArray(platforms) ? platforms : []) {
    if (!item?.upload || !item.basePlatform) continue
    try {
      if (new URL(item.upload).origin === url.origin) matches.push(item)
    } catch {}
  }
  if (matches.length) {
    const basePlatform = matches[0].basePlatform
    const kinds = new Set(matches.map(item => item.contentType).filter(Boolean))
    const preferredContentType = inferContentType(basePlatform, url) || (kinds.size === 1 ? [...kinds][0] : '')
    return { basePlatform, preferredContentType, origin: url.origin }
  }
  const hostMatch = creatorHosts[url.hostname.toLowerCase()]
  if (!hostMatch) return null
  return {
    basePlatform: hostMatch.basePlatform,
    preferredContentType: hostMatch.contentType || inferContentType(hostMatch.basePlatform, url),
    origin: url.origin,
  }
}
