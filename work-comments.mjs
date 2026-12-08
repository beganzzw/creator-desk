import { readComments } from './scripts/work-comment-reader.mjs'

// GET reads the local cache. Only an explicit POST calls the reader. Both return
// {items,status,message,source,updatedAt,url,hasMore}. Cursors stay in SQLite.
// idle = unread, cached = saved items, ok = refreshed items, empty = verified empty,
// unavailable = no verified target, busy = another read, error = unsuccessful operation.
const nativeId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
const label = value => typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)
const commentId = value => label(value) && value.length <= 256
const empty = () => ({ items: [], source: '', updatedAt: null, url: '', hasMore: false })
const result = (code, status, message, view = empty()) => ({ code, body: { ...view, status, message } })
const unavailable = message => result(200, 'unavailable', message)

// Only the work permalink identifies a video. Strip sharing parameters before passing it to the reader.
function permalink(value) {
  if (!value) return null
  try {
    const url = new URL(value)
    if (!['https://www.douyin.com', 'https://douyin.com'].includes(url.origin) || url.username || url.password) return null
    const path = /^\/(video|note)\/([1-9]\d{0,19})\/?$/.exec(url.pathname)
    return path && { id: path[2], url: `https://www.douyin.com/${path[1]}/${path[2]}` }
  } catch { return null }
}

function targetFor({ works, snapshots }, workId) {
  const work = works.find(w => w.id === workId)
  if (!work) return result(404, 'unavailable', '找不到这件作品。')
  const channel = work.channels?.douyin
  if (channel?.status !== 'published') return unavailable('这件作品还没有抖音发布记录。')
  const evidence = snapshots.filter(s => s.platform === 'douyin' && s.platformWorkId)
  const observations = evidence.filter(s => s.workId === workId)
  const linked = permalink(channel.url)
  const ids = new Set([channel.platformWorkId, linked?.id, ...observations.map(s => s.platformWorkId)].filter(id => id != null && id !== ''))
  const accounts = new Set([channel.account, channel.configuredAccount, ...observations.map(s => s.account)].filter(Boolean))
  const [videoId] = ids, [account] = accounts
  const exact = observations.some(s => ['id', 'url'].includes(s.match) && s.account === account)
  if (ids.size !== 1 || !nativeId(videoId) || (channel.url && !linked) || !(linked || channel.platformWorkId || exact)) {
    return unavailable('抖音作品 ID 或发布链接尚未核实，或与流量快照冲突。')
  }
  if (accounts.size !== 1 || !label(account) || account.length > 128 || account.trim() !== account || !(channel.account || exact)) {
    return unavailable('抖音发布账号尚未核实，或与作品记录冲突。')
  }
  if (works.some(w => w.id !== workId && (w.channels?.douyin?.platformWorkId === videoId || permalink(w.channels?.douyin?.url)?.id === videoId)) ||
      evidence.some(s => s.workId !== workId && s.platformWorkId === videoId)) {
    return unavailable('此抖音作品 ID 已关联多件作品，请核对发布记录。')
  }
  return { videoId, account, url: linked?.url ?? `https://www.douyin.com/video/${videoId}` }
}

const firstPage = () => ({ cursor: null, seen: [] })
function nextPage(page, previous) {
  if (typeof page?.hasMore !== 'boolean' || !Array.isArray(page.items) || !label(page.source)) throw Error('平台评论分页结果不完整。')
  if (!page.hasMore) return firstPage()
  const cursor = page.nextCursor
  if (!(Number.isSafeInteger(cursor) && cursor >= 0 || label(cursor) && cursor.length <= 2048) || previous.seen.includes(String(cursor))) {
    throw Error('平台返回了无效或重复的评论游标，请重新读取。')
  }
  return { cursor, seen: [...previous.seen, String(cursor)] }
}

// Map preserves platform order, loaded replies and per-parent cursors across overlapping pages.
function mergeItems(existing, incoming, root) {
  const items = new Map(existing.map(i => [i.id, i]))
  for (const raw of incoming) {
    if (!commentId(raw?.id) || typeof raw.text !== 'string' || typeof raw.author !== 'string' ||
        typeof raw.isAuthor !== 'boolean' || !(raw.createdAt == null || typeof raw.createdAt === 'string' || Number.isSafeInteger(raw.createdAt)) ||
        !(Number.isSafeInteger(raw.replyCount) && raw.replyCount >= 0) || !Array.isArray(raw.replies) || typeof raw.canLoadReplies !== 'boolean') {
      throw Error('平台返回的评论字段不完整。')
    }
    const prior = items.get(raw.id)
    const replies = root ? mergeItems(prior?.replies ?? [], raw.replies, false) : []
    const canLoadReplies = root && raw.canLoadReplies
    const replyPage = prior?.replyPage ?? null
    // A visible expand control may omit a count. Only a completed reply page closes it.
    const hasMoreReplies = canLoadReplies && (!replyPage || replyPage.cursor !== null)
    items.set(raw.id, { id: raw.id, text: raw.text, author: raw.author, isAuthor: raw.isAuthor, createdAt: raw.createdAt ?? null,
      replyCount: raw.replyCount, replies, hasMoreReplies, canLoadReplies, ...(root && { replyPage }) })
  }
  return [...items.values()]
}

function boundCache(row, { videoId, account, url }) {
  if (row?.video_id !== videoId || row.account !== account) return null
  const cache = JSON.parse(row.payload)
  return (cache.url ?? `https://www.douyin.com/video/${videoId}`) === url ? cache : null
}

function publicView(cache, url) {
  if (!cache) return { ...empty(), url }
  const items = cache.items.map(({ replyPage, ...item }) => item)
  return { items, source: cache.source, updatedAt: cache.updatedAt, url, hasMore: cache.page.cursor !== null }
}

export function createWorkComments({ db, catalog, reader = readComments }) {
  db.exec(`CREATE TABLE IF NOT EXISTS work_comments (
    work_id TEXT PRIMARY KEY, video_id TEXT NOT NULL, account TEXT NOT NULL, payload TEXT NOT NULL)`)
  const cached = db.prepare('SELECT video_id,account,payload FROM work_comments WHERE work_id=?')
  const save = db.prepare(`INSERT INTO work_comments(work_id,video_id,account,payload) VALUES(?,?,?,?)
    ON CONFLICT(work_id) DO UPDATE SET video_id=excluded.video_id, account=excluded.account, payload=excluded.payload
    WHERE work_comments.payload IS ? AND work_comments.video_id IS ? AND work_comments.account IS ?`)
  let running = null

  async function request(method, input) {
    const post = method === 'POST'
    const { workId, platform, action, commentId: parentId } = input ?? {}
    const fields = post ? ['workId', 'platform', 'action', ...(action === 'replies' ? ['commentId'] : [])] : ['workId', 'platform']
    if (!label(workId) || platform !== 'douyin' || Object.keys(input).some(k => !fields.includes(k)) ||
        post && (!['refresh', 'more', 'replies'].includes(action) || action === 'replies' && !commentId(parentId))) {
      return result(400, 'error', '请选择有效的抖音作品和评论操作。')
    }
    const target = targetFor(catalog(), workId)
    if (target.body) return target
    const { videoId, account, url } = target
    const row = cached.get(workId)
    const cache = boundCache(row, target)
    const view = publicView(cache, url)
    if (!post) {
      if (running === workId) return result(200, 'busy', '正在读取这件作品的评论。', view)
      if (!cache) return result(200, 'idle', '尚未读取评论。', view)
      return cache.items.length ? result(200, 'cached', '已读取缓存。', view) : result(200, 'empty', '这件作品暂无评论。', view)
    }
    if (running !== null) return result(409, 'busy', '正在读取评论，请稍后重试。', view)
    const parent = action === 'replies' && cache?.items.find(i => i.id === parentId)
    if (action === 'replies' && !parent?.hasMoreReplies) return result(409, 'error', '这条评论没有可读取的回复页。', view)
    if (action === 'more' && !view.hasMore) return result(409, 'error', '没有下一页评论。', view)
    const previous = action === 'more' ? cache.page : parent?.replyPage ?? firstPage()
    running = workId
    try {
      let next, failure
      try {
        const page = await reader({ videoId, account, url, commentId: parentId ?? null, cursor: previous.cursor })
        const pagination = nextPage(page, previous)
        let items
        if (parent) {
          const replies = mergeItems(parent.replies, page.items, false)
          items = cache.items.map(item => item.id === parent.id ? { ...item, replies, replyPage: pagination, hasMoreReplies: page.hasMore } : item)
        } else {
          items = mergeItems(action === 'more' ? cache.items : [], page.items, true)
        }
        next = { items, url, page: parent ? cache.page : pagination, source: page.source, updatedAt: new Date().toISOString() }
      } catch (e) {
        failure = e?.message || '未能读取抖音评论。'
      }
      const current = targetFor(catalog(), workId)
      if (current.body) return current
      if (current.url !== url || current.account !== account) return unavailable('读取期间作品绑定已变更，请重新打开评论。')
      if (failure) return result(200, 'error', failure, view)
      const written = save.run(workId, videoId, account, JSON.stringify(next), row?.payload ?? null, row?.video_id ?? null, row?.account ?? null)
      if (!written.changes) {
        const data = boundCache(cached.get(workId), target)
        return result(409, 'busy', '另一工作台已更新评论，请重新读取缓存。', publicView(data, url))
      }
      return result(200, next.items.length ? 'ok' : 'empty', next.items.length ? '评论已更新。' : '这件作品暂无评论。', publicView(next, url))
    } finally { running = null }
  }
  return { request, active: () => running !== null }
}
