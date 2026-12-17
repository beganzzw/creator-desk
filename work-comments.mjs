import { contentKind } from './content-key.mjs'
import { readComments } from './scripts/work-comment-reader.mjs'
import { validAccountBinding, validAccountIdentity } from './account-bindings.mjs'
import { beijingDay } from './follower-store.mjs'

// GET reads the local cache. Explicit POST and internal refreshDue share one reader.
// {items,status,message,source,updatedAt,url,hasMore}. Cursors stay in SQLite.
// idle = unread, cached = saved items, ok = refreshed items, empty = verified empty,
// unavailable = no verified target, busy = another read, error = unsuccessful operation.
const nativeId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)
const label = value => typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f]/u.test(value)
const commentId = value => label(value) && value.length <= 256
const sameIdentity = (a, b) => Boolean(a && b && a.nativeType === b.nativeType && a.nativeId === b.nativeId)
function verifiedIdentity(value) {
  return validAccountIdentity('douyin', value) && label(value.profileId)
    ? { nativeType: value.nativeType, nativeId: value.nativeId, profileId: value.profileId } : undefined
}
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

export const commentTables = new Map([['douyin', 'work_comments'], ['douyin__image_set', 'work_image_comments']])

// The server supplies raw video evidence. Include even the image observations hidden by account filters.
export function imageCommentEvidence(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='traffic_snapshots'").get()) return []
  return db.prepare("SELECT payload FROM traffic_snapshots WHERE platform='douyin__image_set'").all().map(row => JSON.parse(row.payload))
}

function targetFor({ works, snapshots = [] }, workId, platform, resolve) {
  const work = works.find(w => w.id === workId)
  if (!work) return result(404, 'unavailable', '找不到这件作品。')
  const channel = work.channels?.[platform]
  if (channel?.status !== 'published' || (channel.contentType && channel.contentType !== contentKind(platform))) return unavailable('这件作品还没有抖音发布记录。')
  const evidence = snapshots.filter(s => s.platform === platform && s.platformWorkId && (!s.contentType || s.contentType === contentKind(platform)))
  const observations = evidence.filter(s => s.workId === workId)
  const linked = permalink(channel.url)
  const image = platform === 'douyin__image_set'
  if (linked && (image || channel.contentType || work.channels.douyin__image_set) && linked.url.includes('/note/') !== image) return unavailable('抖音链接与作品类型不符。')
  const ids = new Set([channel.platformWorkId, linked?.id, ...observations.map(s => s.platformWorkId)].filter(id => id != null && id !== ''))
  const identities = [{ account: channel.account, identity: verifiedIdentity(channel.accountIdentity) },
    { account: channel.configuredAccount }, ...observations.map(s => ({ account: s.account, identity: verifiedIdentity(s.accountIdentity) }))]
    .filter(row => row.account)
  const accounts = new Set(identities.map(row => row.account))
  const [videoId] = ids, sourceAccount = channel.account || [...accounts][0]
  const accountIdentity = verifiedIdentity(channel.accountIdentity)
  if (accountIdentity && identities.some(row => row.identity && !sameIdentity(row.identity, accountIdentity))) {
    return unavailable('抖音发布账号尚未核实，或与作品记录冲突。')
  }
  let account = sourceAccount
  if (accounts.size > 1) {
    const primary = resolve(sourceAccount, accountIdentity)
    account = primary?.account ?? sourceAccount
    for (const row of identities) {
      const binding = row.account === sourceAccount && !row.identity ? primary : resolve(row.account, row.identity)
      if ((primary && binding && !sameIdentity(primary, binding)) ||
          (row.identity && primary && !sameIdentity(row.identity, primary)) || (binding?.account ?? row.account) !== account) {
        return unavailable('抖音发布账号尚未核实，或与作品记录冲突。')
      }
    }
  }
  const exact = observations.some(s => ['id', 'url'].includes(s.match) && accounts.has(s.account))
  if (ids.size !== 1 || !nativeId(videoId) || (channel.url && !linked) || !(linked || channel.platformWorkId || exact)) {
    return unavailable('抖音作品 ID 或发布链接尚未核实，或与流量快照冲突。')
  }
  if (!accounts.size || [...accounts].some(name => !label(name) || name.length > 128 || name.trim() !== name) || !(channel.account || exact)) {
    return unavailable('抖音发布账号尚未核实，或与作品记录冲突。')
  }
  if (works.some(w => w.id !== workId && (w.channels?.[platform]?.platformWorkId === videoId || permalink(w.channels?.[platform]?.url)?.id === videoId)) ||
      evidence.some(s => s.workId !== workId && s.platformWorkId === videoId)) {
    return unavailable('此抖音作品 ID 已关联多件作品，请核对发布记录。')
  }
  return { platform, videoId, account, sourceAccount, ...(accountIdentity && { accountIdentity }), url: linked?.url ?? `https://www.douyin.com/${image ? 'note' : 'video'}/${videoId}` }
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

function boundCache(row, target, resolve) {
  const { videoId, account, sourceAccount, accountIdentity, url } = target
  if (row?.video_id !== videoId) return null
  const cache = JSON.parse(row.payload)
  if (cache.platform && cache.platform !== target.platform) return null
  if (cache.accountIdentity && accountIdentity && !sameIdentity(cache.accountIdentity, accountIdentity)) return null
  let related = row.account === account || row.account === sourceAccount || cache.sourceAccount === sourceAccount || sameIdentity(cache.accountIdentity, accountIdentity)
  if (!related) {
    const current = resolve(sourceAccount, accountIdentity), previous = resolve(row.account, verifiedIdentity(cache.accountIdentity))
    related = sameIdentity(current, previous)
  }
  return related && (cache.url ?? `https://www.douyin.com/video/${videoId}`) === url ? cache : null
}

function publicView(cache, url) {
  if (!cache) return { ...empty(), url }
  const items = cache.items.map(({ replyPage, ...item }) => item)
  return { items, source: cache.source, updatedAt: cache.updatedAt, url, hasMore: cache.page.cursor !== null }
}

// Traffic snapshots use Beijing wall time, sometimes with an explicit ISO offset.
function snapshotTime(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d)(?::(\d\d)(\.\d{1,3})?)?)?(Z|[+-]\d\d:\d\d)?$/.exec(value)
  if (!match) return NaN
  const wall = `${match[1]}T${match[2] || '00:00'}:${match[3] || '00'}`
  const utc = Date.parse(wall + 'Z')
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 19) !== wall) return NaN
  return Date.parse(wall + (match[4] || '') + (match[5] || '+08:00'))
}

function mergeFirstPage(cache, page) {
  const old = cache?.items ?? []
  const incoming = mergeItems([], page.items, true)
  const previous = new Map(old.map(item => [item.id, item]))
  const items = incoming.map(item => {
    const prior = previous.get(item.id)
    if (!prior) return item
    previous.delete(item.id)
    const [merged] = mergeItems([prior], [item], true)
    merged.replyCount = Math.max(merged.replyCount, merged.replies.length, prior.replyCount)
    if (prior.hasMoreReplies) merged.hasMoreReplies = merged.canLoadReplies = true
    if (item.canLoadReplies && item.replyCount > prior.replyCount && prior.replyPage?.cursor === null) {
      merged.replyPage = null
      merged.hasMoreReplies = true
    }
    return merged
  })
  return items.concat([...previous.values()])
}

const skipped = reason => ({ status: 'skipped', reason })
const manual = reason => ({ status: 'manual', reason })

export function createWorkComments({ db, catalog, accountBinding = () => null, reader = readComments }) {
  const stores = new Map()
  for (const [platform, table] of commentTables) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      work_id TEXT PRIMARY KEY, video_id TEXT NOT NULL, account TEXT NOT NULL, payload TEXT NOT NULL)`)
    const cached = db.prepare(`SELECT video_id,account,payload FROM ${table} WHERE work_id=?`)
    const save = db.prepare(`INSERT INTO ${table}(work_id,video_id,account,payload) VALUES(?,?,?,?)
      ON CONFLICT(work_id) DO UPDATE SET video_id=excluded.video_id, account=excluded.account, payload=excluded.payload
      WHERE ${table}.payload IS ? AND ${table}.video_id IS ? AND ${table}.account IS ?`)
    stores.set(platform, { cached, save })
  }
  db.exec(`CREATE TABLE IF NOT EXISTS work_comment_refresh (
    target TEXT PRIMARY KEY, captured INTEGER NOT NULL, baseline INTEGER NOT NULL, attempted_day TEXT);
    CREATE TABLE IF NOT EXISTS work_comment_pauses (uid TEXT PRIMARY KEY)`)
  const history = db.prepare('SELECT * FROM work_comment_refresh WHERE target=?')
  const record = db.prepare(`INSERT INTO work_comment_refresh(target,captured,baseline,attempted_day) VALUES(?,?,?,?)
    ON CONFLICT(target) DO UPDATE SET captured=excluded.captured, baseline=excluded.baseline, attempted_day=excluded.attempted_day
    WHERE work_comment_refresh.captured IS ?`)
  const paused = db.prepare('SELECT 1 FROM work_comment_pauses WHERE uid=?')
  const pause = db.prepare('INSERT OR IGNORE INTO work_comment_pauses VALUES(?)')
  const resume = db.prepare('DELETE FROM work_comment_pauses WHERE uid=?')
  let running = null

  // Claim before awaiting the reader. Compare the observed timestamp so another
  // instance cannot consume the same day or roll back a newer observation.
  function claim(id, auto) {
    const last = history.get(id)
    if (last && last.captured >= auto.captured) return skipped('stale')
    let reason
    if (!auto.count) reason = 'zero'
    else if (!last && !auto.recent) reason = 'baseline'
    else if (last?.baseline === auto.count) reason = 'unchanged'
    else if (last?.attempted_day === auto.day) reason = 'daily_limit'
    // Keep a same-day change pending for the next day's first observation.
    const baseline = reason === 'daily_limit' ? last.baseline : auto.count
    const day = reason ? last?.attempted_day ?? null : auto.day
    if (!record.run(id, auto.captured, baseline, day, last?.captured ?? null).changes) return skipped('busy')
    return reason && skipped(reason)
  }

  // Keep the scheduling input out of the public request schema.
  async function refreshDue(input) {
    const { workId, platform, account, publishedAt, count, capturedAt } = input ?? {}
    if (!stores.has(platform)) return skipped('unsupported')
    const captured = snapshotTime(capturedAt), published = snapshotTime(publishedAt)
    if (!label(workId) || !label(account) || !Number.isSafeInteger(count) || count < 0 ||
        !Number.isFinite(captured - published) || captured < published) return skipped('invalid')
    if (running !== null) return skipped('busy')
    try {
      const response = await run('POST', { workId, platform, action: 'refresh' }, {
        account, count, captured, day: beijingDay(captured), recent: captured - published <= 7 * 86400000,
      })
      if (!response.body) return response
      if (response.body.status === 'ok') return { status: 'ok', updatedAt: response.body.updatedAt }
      return manual(response.body.status)
    } catch { return manual('error') }
  }

  async function run(method, input, auto) {
    const post = method === 'POST'
    const { workId, platform, action, commentId: parentId } = input ?? {}
    const fields = post ? ['workId', 'platform', 'action', ...(action === 'replies' ? ['commentId'] : [])] : ['workId', 'platform']
    if (!label(workId) || !stores.has(platform) || Object.keys(input).some(k => !fields.includes(k)) ||
        post && (!['refresh', 'more', 'replies'].includes(action) || action === 'replies' && !commentId(parentId))) {
      return result(400, 'error', '请选择有效的抖音作品和评论操作。')
    }
    // A local lookup may establish an existing alias/identity relationship for a cache;
    // it never opens a browser, rewrites that cache, or registers page-observed names.
    const resolved = new Map()
    const resolve = (name, identity) => {
      const key = JSON.stringify([name, identity])
      if (!resolved.has(key)) {
        const binding = accountBinding('douyin', name, identity)
        resolved.set(key, binding == null ? null : structuredClone(binding))
      }
      return resolved.get(key)
    }
    const { cached, save } = stores.get(platform)
    const lookup = () => {
      const data = catalog()
      const snapshots = platform === 'douyin' ? data.snapshots : [...(data.snapshots ?? []), ...imageCommentEvidence(db)]
      const target = targetFor({ works: data.works, snapshots }, workId, platform, resolve)
      if (!auto || target.body) return target
      const binding = resolve(target.sourceAccount, target.accountIdentity)
      const supplied = resolve(auto.account)
      const channel = data.works.find(w => w.id === workId).channels[platform]
      const inconsistent = identity => identity != null && (!verifiedIdentity(identity) || !sameIdentity(identity, binding))
      if (!validAccountBinding(binding, 'douyin') || inconsistent(channel.accountIdentity) ||
          (supplied ? !sameIdentity(binding, supplied) : ![binding.account, target.sourceAccount].includes(auto.account)) ||
          snapshots?.some(s => s.workId === workId && s.platform === platform && inconsistent(s.accountIdentity))) {
        return unavailable('快照与当前账号身份不一致。')
      }
      return { ...target, binding }
    }
    const key = JSON.stringify([workId, platform])
    const target = lookup()
    if (target.body) return target
    const { videoId, account, sourceAccount, accountIdentity, url } = target
    const row = cached.get(workId)
    const cache = boundCache(row, target, resolve)
    const view = publicView(cache, url)
    if (!post) {
      if (running === key) return result(200, 'busy', '正在读取这件作品的评论。', view)
      if (!cache) return result(200, 'idle', '尚未读取评论。', view)
      return cache.items.length ? result(200, 'cached', '已读取缓存。', view) : result(200, 'empty', '这件作品暂无评论。', view)
    }
    if (running !== null) return result(409, 'busy', '正在读取评论，请稍后重试。', view)
    if (auto) {
      const { binding } = target
      if (row && !sameIdentity(cache?.accountIdentity, binding)) return manual('identity')
      if (paused.get(binding.nativeId)) return manual('login_required')
      const skip = claim(JSON.stringify([workId, platform, videoId, binding.nativeId]), auto)
      if (skip) return skip
    }
    const parent = action === 'replies' && cache?.items.find(i => i.id === parentId)
    if (action === 'replies' && !parent?.hasMoreReplies) return result(409, 'error', '这条评论没有可读取的回复页。', view)
    if (action === 'more' && !view.hasMore) return result(409, 'error', '没有下一页评论。', view)
    const previous = action === 'more' ? cache.page : parent?.replyPage ?? firstPage()
    running = key
    try {
      let next, failure, binding, readAccount = account
      try {
        binding = resolve(sourceAccount, accountIdentity)
        readAccount = binding?.account ?? account
        const cursorAccount = previous.scopeAccount ?? row?.account ?? sourceAccount
        const job = { videoId, account: readAccount, url, commentId: parentId ?? null, cursor: previous.cursor,
          ...(accountIdentity && { accountIdentity }),
          ...(binding != null && { accountBinding: structuredClone(binding), sourceAccount,
            ...(previous.cursor != null && { cursorAccount }) }) }
        const page = await reader(job)
        const pagination = nextPage(page, previous)
        if (auto && (!page.items.length || (page.account && page.account !== readAccount))) return manual('unverified_page')
        if (binding && pagination.cursor != null) pagination.scopeAccount = readAccount
        let items
        if (parent) {
          const replies = mergeItems(parent.replies, page.items, false)
          items = cache.items.map(item => item.id === parent.id ? { ...item, replies, replyPage: pagination, hasMoreReplies: page.hasMore } : item)
        } else if (auto) {
          items = mergeFirstPage(cache, page)
        } else {
          items = mergeItems(action === 'more' ? cache.items : [], page.items, true)
        }
        const preserveScope = pagination => pagination?.cursor != null && !pagination.scopeAccount
          ? { ...pagination, scopeAccount: row?.account ?? sourceAccount } : pagination
        if (binding) items = items.map(i => i.replyPage ? { ...i, replyPage: preserveScope(i.replyPage) } : i)
        const keepPage = parent || (auto && cache?.page.cursor != null)
        next = { platform, items, url, page: keepPage ? (binding ? preserveScope(cache.page) : cache.page) : pagination,
          source: page.source, updatedAt: new Date().toISOString(),
          ...(binding && { sourceAccount, accountIdentity: verifiedIdentity(binding),
            ...(label(page.observedAccount) && { observedAccount: page.observedAccount }) }) }
      } catch (e) {
        failure = e?.message || '未能读取抖音评论。'
        if (auto && /登录|login|not.logged.in|account_(unverified|mismatch|changed)|profile_|browser_control_required/i.test(`${e?.code} ${e?.reason} ${failure}`)) {
          pause.run(binding.nativeId)
          return manual('login_required')
        }
      }
      if (auto) resolved.clear()
      const current = lookup()
      if (current.body) return current
      if (current.url !== url || (current.sourceAccount !== sourceAccount && !sameIdentity(current.accountIdentity, accountIdentity)) ||
          (current.accountIdentity && accountIdentity && !sameIdentity(current.accountIdentity, accountIdentity))) return unavailable('读取期间作品绑定已变更，请重新打开评论。')
      if (auto) {
        const latest = current.binding
        if (!sameIdentity(binding, latest) || binding.profileId !== latest.profileId || binding.revision !== latest.revision ||
            binding.id !== latest.id || binding.account !== latest.account) return manual('identity')
      }
      if (failure) return result(200, 'error', failure, view)
      const written = save.run(workId, videoId, readAccount, JSON.stringify(next), row?.payload ?? null, row?.video_id ?? null, row?.account ?? null)
      if (!written.changes) {
        const data = boundCache(cached.get(workId), target, resolve)
        return result(409, 'busy', '另一工作台已更新评论，请重新读取缓存。', publicView(data, url))
      }
      if (!auto && verifiedIdentity(binding)) resume.run(binding.nativeId)
      return result(200, next.items.length ? 'ok' : 'empty', next.items.length ? '评论已更新。' : '这件作品暂无评论。', publicView(next, url))
    } finally { running = null }
  }
  return { request: (method, input) => run(method, input), refreshDue, active: () => running !== null }
}
