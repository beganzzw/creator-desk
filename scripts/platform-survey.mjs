import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { text } from 'node:stream/consumers'
import { egoExecutable } from '../browser-profile.mjs'
import { accountEntries, inspectAccount, nativeTypes, normalizeIdentity } from './browser-account-session.mjs'
import { normalizeTitle as norm, parseBeijingTime } from './published-receipt.mjs'
import { readDomestic } from './traffic-domestic.mjs'

const paths = {
  channels: '/platform/post/list', xhs: '/new/note-manager', douyin: '/creator-micro/content/manage',
  bilibili: '/platform/upload-manager/article', youtube: '/channel/', kuaishou: '/article/manage/video', zhihu: '/creator/manage/creation/zvideo',
}
const labels = { published: '已发布', scheduled: '定时发布', pending: '审核中', draft: '草稿', uploaded: '已上传素材',
  login: '平台要求登录', mismatch: '实际账号或环境不符', unavailable: '只读检查不可用', unknown: '没有唯一且可核实的匹配，不能排除已有上传' }
const empty = () => ({ published: false, scheduled: false, pending: false, drafts: false, materials: false })
const fail = (outcome = 'unavailable') => ({ outcome, coverage: empty(), detail: labels[outcome] })
function valid(i) {
  return typeof i?.platform === 'string' && Object.hasOwn(paths, i.platform) && typeof i.profileId === 'string' &&
    /^(?:Profile \d+|[\w-]{1,128})$/.test(i.profileId) && !!norm(i.account) && !!norm(i.title) &&
    (i.nativeId == null || i.nativeId === '' || typeof i.nativeId === 'string' && !!normalizeIdentity(i.platform,
      { nativeType: nativeTypes[i.platform], nativeId: i.nativeId, name: i.account })) &&
    (i.topics == null || typeof i.topics === 'string' || Array.isArray(i.topics) && i.topics.every(t => typeof t === 'string'))
}
function timestamp(value) {
  if (Number.isSafeInteger(value)) return value > 1e12 ? value : value * 1000
  if (typeof value !== 'string') return NaN
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && parseBeijingTime(value.slice(0,19))) return Date.parse(value)
  return parseBeijingTime(value)?.at ?? NaN
}

// workId is a local catalog key. A filename or a title fragment cannot identify a post.
export function decideSurvey(input, rows, coverage = empty(), now = Date.now()) {
  const matches = rows.filter(r => norm(r.title) && norm(r.title) === norm(input.title))
  const unknown = { ...fail('unknown'), coverage }
  if (matches.length !== 1 || norm(input.title) === '无作品描述') return unknown
  const [r] = matches, { outcome, id = '', url = '' } = r
  if (!['published','scheduled','pending','draft','uploaded'].includes(outcome)) return unknown
  const body = norm(input.body), tags = norm(Array.isArray(input.topics) ? input.topics.join(' ') : input.topics)
  const full = !!body && (norm(r.body) === body && norm(r.topics) === tags || !norm(r.topics) && norm(r.body) === norm(`${body} ${tags}`))
  if ((input.platform === 'channels' || body && r.body != null) && !full) return unknown
  if (outcome === 'uploaded' && (!input.filename || r.filename !== input.filename)) return unknown
  const at = timestamp(input.at), time = timestamp(r.time)
  if (input.at != null && input.at !== '' && !Number.isFinite(at)) return unknown
  if (Number.isFinite(time) && (!Number.isFinite(new Date(time).getTime()) || time <= 0 || outcome === 'published' && time > now)) return unknown
  // at is the scheduled Beijing minute, not a lower bound for draft creation or upload.
  const timed = outcome === 'scheduled' || outcome === 'published'
  const sameMinute = Number.isFinite(at) && Math.floor(time / 60000) === Math.floor(at / 60000)
  if (timed && Number.isFinite(at) && !sameMinute) return unknown
  const material = outcome === 'uploaded' && id && Number.isFinite(time)
  if (!full && !material && !(id && timed && sameMinute)) return unknown
  // A directly observed hit covers that state for this candidate only, never the rest of the account.
  const key = ({ draft: 'drafts', uploaded: 'materials' })[outcome] || outcome
  return { outcome, coverage: { ...coverage, [key]: true }, detail: `当前列表唯一匹配，状态为${labels[outcome]}。未核实其他分类。`,
    candidate: { id, title: norm(r.title), ...(outcome==='scheduled' && full && {exactContent:true}), time: Number.isFinite(time) ? new Date(time).toISOString() : '', url } }
}

// Only visible records on the fixed management route. Never infer status from a caption or a tab link.
function visibleRows({ platform, route }) {
  if (location.origin + location.pathname.replace(/\/$/, '') !== route) return null
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden')
  const field = (el, selector) => { const a = shown(el, selector); return a.length === 1 ? a[0].innerText.trim() : '' }
  const rows = []
  let root = document
  if (platform === 'channels') {
    const roots = shown(document, 'wujie-app').map(e => e.shadowRoot).filter(r => r?.querySelector('.weui-desktop-tab__nav_current'))
    const frames = [...document.querySelectorAll('iframe')].map(e => e.contentDocument).filter(d => d?.location.origin === location.origin && d.location.pathname === '/micro/content/post/list')
    if (roots.length > 1 || frames.length > 1) return null
    root = roots[0] || frames[0] || document
    const tab = field(root, '.weui-desktop-tab__nav_current').replace(/\s*[（(]\d+[)）]$/, '')
    for (const el of shown(root, '.post-list-body .post-feed-item, .draft-list-body .draft-item')) {
      const selector = '.post-status, .status-label, .feed-status, .draft-status'
      if (shown(el,'.post-topics, .draft-topics').length > 1) return null
      rows.push({ id: el.getAttribute('data-feed-id') || el.getAttribute('data-draft-id'), title: field(el,'.post-short-title, .short-title, .shortTitle'), body: field(el,'.center-info .post-title, .post-description, .draft-description'),
        topics: field(el,'.post-topics, .draft-topics'), time: field(el,'.time-label'), status: shown(el,selector).length ? field(el,selector) : tab })
    }
  } else if (platform === 'youtube') {
    for (const el of shown(root,'ytcp-video-section-content ytcp-video-row')) {
      const video = el.data?.video || el.data
      const ids = new Set([el.videoId, video?.videoId, ...[...el.querySelectorAll('a[href]')].map(a => a.origin === location.origin && a.pathname.match(/^\/video\/([\w-]{11})\/edit\/?$/)?.[1])].filter(Boolean))
      const [id] = ids
      rows.push({ title: field(el,'#video-title'), id: ids.size === 1 && /^[\w-]{11}$/.test(id) ? id : '', status: field(el,'.tablecell-visibility'),
        owner: video?.channelId, body: video?.description, time: Number(video?.timePublishedSeconds) || null })
    }
  } else if (platform === 'xhs' || platform === 'douyin') {
    const xhs = platform === 'xhs'
    for (const el of shown(root, xhs ? '.notes-container .note-card' : '[class*="manage-v2-card-"] [class*="video-card-"]')) {
      if (xhs) {
        const id = JSON.parse(el.getAttribute('data-impression')).noteTarget.value.noteId
        rows.push({ id, title: field(el,'.note-card__title'), status: field(el,'[class*="note-card__tag"]'), time: field(el,'.note-card__time') })
      } else {
        let fiber = el[Object.keys(el).find(k => k.startsWith('__reactFiber'))]
        for (let n = 0; fiber && n < 25; n++, fiber = fiber.return) {
          const w = Object.values(fiber.memoizedProps || {}).find(v => v?.aweme_id && typeof v.desc === 'string')
          if (!w) continue
          const s = w.status || {}
          const statuses = [s.is_draft && '草稿', s.is_scheduled && '定时发布', s.in_reviewing && '审核中'].filter(Boolean)
          const blocked = s.is_delete || s.is_private || s.private_status || s.is_prohibited
          rows.push({ id: w.aweme_id, owner: w.author?.uid, title: w.item_title || w.desc, body: w.desc, time: w.publish_time,
            status: blocked ? '不可见' : statuses.join(' ') || field(el,'[class*="status-"],[class*="statusText"],[class*="status-text"]') })
          break
        }
      }
    }
  } else {
    for (const el of shown(root,'.video-item')) {
      const v = el.__vue__?.videoInfo || el.__vue__?.$props?.videoInfo
      if (v) rows.push({ id: v.workId, title: v.title, time: v.publishTime, status: field(el,'.video-item__status') })
    }
    for (const table of shown(root,'table')) {
      const labels = shown(table,'thead th').map(e => e.innerText.trim())
      const col = pattern => labels.findIndex(s => pattern.test(s))
      const title = col(/^(作品名称|作品信息|视频名称|标题|内容标题)$/), status = col(/^(作品状态|发布状态|状态)$/), time = col(/^(发布时间|提交时间)$/)
      if (title < 0 || status < 0) continue
      for (const tr of shown(table,'tbody tr')) {
        if (tr.cells.length !== labels.length) continue
        const a = tr.cells[title].querySelector('a[href]')
        const id = a && (platform === 'zhihu' ? a.href.match(/^https:\/\/www\.zhihu\.com\/(?:zvideo|pin)\/(\d+)\/?$/) : a.href.match(/^https:\/\/www\.kuaishou\.com\/short-video\/([\w-]+)\/?$/))?.[1]
        rows.push({ id, title: (a || tr.cells[title]).innerText.trim(), status: tr.cells[status].innerText.trim(), time: tr.cells[time]?.innerText.trim() })
      }
    }
  }
  for (const el of shown(root,'.material-list .material-item')) rows.push({ title: field(el,'.material-title'), filename: field(el,'.file-name'),
    status: field(el,'.upload-status'), time: field(el,'.upload-time'), id: el.getAttribute('data-material-id'), material: true })
  return rows.length ? rows : null
}

function classify(row) {
  if (row.material) return /^(已上传|上传成功|上传完成|Upload complete)$/i.test(row.status) ? 'uploaded' : ''
  if (/^(已发布|公开|Public|Published)$/i.test(row.status)) return 'published'
  if (/^(定时发布|已定时|待发布（定时）|已排程|已安排发布|Scheduled)$/i.test(row.status)) return 'scheduled'
  if (/^(审核中|待审核|Under review)$/i.test(row.status)) return 'pending'
  if (/^(草稿|草稿箱|本地草稿|Draft)$/i.test(row.status)) return 'draft'
  return ''
}

async function collect(page, identity, platform) {
  const coverage = empty(), rows = []
  const domestic = ['xhs','douyin','bilibili'].includes(platform)
  let inventory
  if (domestic) {
    // The domestic collector normally advances the pager or scrolls. Deny that callback before evaluation.
    let partial = false, firstPage
    const reader = { goto: url => page.goto(url), async evaluate(fn, arg) {
      if (arg?.advance) { partial = true; return { error: 'list_incomplete' } }
      const view = await page.evaluate(fn, arg)
      if (platform !== 'bilibili' && Array.isArray(view?.items)) firstPage = view.items
      if (!arg?.pageNumber && view?.id && view.id !== identity.nativeId) throw Error('account_mismatch')
      return view
    } }
    try { inventory = await readDomestic(reader, { platform, mode: 'account', account: identity.name }) }
    catch (e) {
      if (!partial || e.message !== 'list_incomplete') throw e
      inventory = { complete: false, accountId: identity.nativeId, rows: firstPage.filter(r => !r.excluded) }
    }
    if (inventory && inventory.accountId !== identity.nativeId) throw Error('account_mismatch')
    coverage.published = inventory?.complete === true
    if (platform === 'bilibili') return { coverage, rows: inventory.rows.map(r => ({ ...r, time: r.publishedAt, outcome: 'published' })) }
  }
  const routes = platform === 'youtube' ? ['upload','short','live'].map(type => `/channel/${identity.nativeId}/videos/${type}`) : [paths[platform]]
  for (const path of routes) {
    const route = new URL(path, accountEntries[platform]).href
    if (!domestic) await page.goto(route)
    let records
    for (let n = 0; n < 8 && !records; n++) {
      if (n) await new Promise(resolve => setTimeout(resolve,250))
      records = await page.evaluate(visibleRows, { platform, route })
    }
    for (const row of records || []) {
      if (row.owner != null && String(row.owner) !== identity.nativeId) throw Error('account_mismatch')
      const published = inventory?.rows.find(r => r.id === row.id && norm(r.title) === norm(row.title))
      const outcome = row.material || row.status ? classify(row) : published ? 'published' : ''
      const id = typeof row.id === 'string' && /^[\w-]{1,128}$/.test(row.id) ? row.id : ''
      const url = outcome === 'published' ? published?.url || (platform === 'youtube' && id ? `https://www.youtube.com/watch?v=${id}` : '') : ''
      rows.push({ ...row, outcome, id, url, time: platform === 'douyin' ? row.time : published?.publishedAt || published?.time || row.time })
    }
  }
  return { rows, coverage }
}

export async function runSurvey(input, runtime = globalThis) {
  if (!valid(input)) return fail()
  const { platform, profileId, nativeId, account } = input
  let space, result, owned
  try {
    if ((await runtime.profiles()).filter(p => p.id === profileId).length !== 1) return fail()
    const previous = await runtime.listTaskSpaces()
    const name = `Platform survey ${crypto.randomUUID()}`
    const created = await runtime.taskSpace(name, { profileId })
    const id = created.spaceId
    if (!Number.isSafeInteger(id) || id < 1 || id === Number(input.spaceId) || previous.some(s => s.id === id)) return fail()
    owned = async () => {
      const found = (await runtime.listTaskSpaces()).filter(s => s.id === id)
      return found.length === 1 && found[0].ownership === 'agent' && found[0].name === name && found[0].profileId === profileId
    }
    if (!await owned()) return fail()
    space = created
    const page = space.page('p1')
    const identify = async () => {
      await page.goto(accountEntries[platform])
      const user = await inspectAccount(page, platform)
      if (user.error) throw Error(user.error)
      if (nativeId ? user.nativeId !== nativeId : user.name !== account) throw Error('account_mismatch')
      return { type: user.nativeType, nativeId: user.nativeId, name: user.name, profileId }
    }
    const identity = await identify()
    const { rows, coverage } = await collect(page, identity, platform)
    const last = await identify()
    if (identity.nativeId !== last.nativeId || identity.name !== last.name) throw Error('account_changed')
    result = { ...decideSurvey(input, rows, coverage), identity }
  } catch (e) {
    result = fail(e.message === 'login_required' ? 'login' : ['account_changed','account_mismatch','work_owner_mismatch'].includes(e.message) ? 'mismatch' : 'unavailable')
  } finally {
    if (space) try {
      if (await owned()) await space.finish({ keep: [] })
      else result = fail()
    } catch { result = fail() }
  }
  return result
}

async function cli() {
  try {
    const input = JSON.parse(await text(process.stdin))
    if (!valid(input)) return fail()
    const job = Buffer.from(JSON.stringify(input)).toString('base64url')
    if (job.length > 28000) return fail()
    const code = `const {runSurvey}=await import(${JSON.stringify(import.meta.url)});console.log('SURVEY='+JSON.stringify(await runSurvey(JSON.parse(Buffer.from('${job}','base64url')))))`
    const { stdout } = await promisify(execFile)(egoExecutable(), ['nodejs','-e',code], { windowsHide:true, timeout:90000, maxBuffer:65536 })
    const lines = stdout.split(/\r?\n/).filter(s => s.startsWith('SURVEY='))
    return lines.length === 1 ? JSON.parse(lines[0].slice(7)) : fail()
  } catch { return fail() }
}
if (import.meta.main) console.log(JSON.stringify(await cli()))
