// The caller owns the Page, session checks and login handoff. Read the entire list
// so local IDs and titles never serve as platform evidence or hide homonyms.
import { statusEvidence } from './sync-status-list.mjs'
import { creators, routeState, readApi, checked, inventory } from './traffic-domestic.mjs'
import { parseDouyinPublishedTime } from './douyin-receipt.mjs'

function fail(reason = 'unverified_result') { throw new Error(reason) }
function numericId(value) {
  return (typeof value === 'string' || Number.isSafeInteger(value)) && /^[1-9]\d{0,19}$/.test(String(value)) ? String(value) : ''
}
function timestamp(value) {
  if (!/^[1-9]\d{8,9}$/.test(numericId(value))) return null
  const at = Number(value) * 1000
  return at >= Date.UTC(2000, 0, 1) && at < Date.UTC(2100, 0, 1) ? at : null
}

function biliEvidence(item) {
  const text = item.stateText ?? ''
  if (typeof text !== 'string' || /私密|仅自己|删除|下架|锁定|草稿|撤回/.test(text)) return null
  const labels = text.split(/[\s·，,]+/)
  if (item.state === 0) labels.push('已发布')
  if (item.state === -40) labels.push('定时发布')
  if (item.state === -1) labels.push('审核中')
  const evidence = statusEvidence(labels)
  if (!evidence?.status) return null
  if (['failed','cancelled'].includes(evidence.status)) return item.state < 0 ? evidence : null
  if (/退回|未通过|失败|取消|不通过|未发布/.test(text) ||
      /审核中|待审核/.test(text) && evidence.reviewStatus !== 'reviewing') return null
  if (item.state === 0 && evidence.status === 'published' && !/定时|预约/.test(text)) {
    if (item.noPublic != null && item.noPublic !== 0 || item.pubdate && item.ptime && Number(item.pubdate)!==Number(item.ptime)) return null
    return { ...evidence, at: timestamp(item.pubdate ?? item.ptime) }
  }
  if ([-40,-1].includes(item.state) && evidence.status === 'scheduled') {
    return { ...evidence, at: timestamp(item.scheduled) }
  }
  if (item.state === -1 && !/定时|预约/.test(text)) {
    return { ...evidence, at: timestamp(item.submitted) }
  }
}

const off = value => value === false || value === 0
const on = value => value === true || value === 1
function douyinEvidence(item) {
  const s = item.status, text = item.statusText || ''
  if (!s || !off(s.is_delete) || ['is_private','is_prohibited','is_draft'].some(k => s[k] != null && !off(s[k])) ||
      s.private_status != null && s.private_status !== 0 || /私密|仅自己|删除|下架|隐藏|违规|草稿|撤回/.test(text)) return null
  const labels = text.split(/[\s·，,]+/)
  if (on(s.in_reviewing) || s.state === 'reviewing') labels.push('审核中')
  if (on(s.is_scheduled) || s.state === 'scheduled') labels.push('定时发布')
  if (item.statusValue === 102 || s.state === 'published') labels.push('已发布')
  const evidence = statusEvidence(labels)
  if (!evidence?.status) return null
  if (['failed','cancelled'].includes(evidence.status)) return evidence
  if (/未通过|不通过|失败|取消|未发布/.test(text) || s.in_reviewing != null && !on(s.in_reviewing) && !off(s.in_reviewing) ||
      /审核中|待审核/.test(text) && evidence.reviewStatus !== 'reviewing' ||
      off(s.in_reviewing) && evidence.reviewStatus === 'reviewing') return null
  if (evidence.status === 'scheduled' && (s.is_scheduled == null || on(s.is_scheduled)) &&
      (!s.state || s.state === 'scheduled' || s.state === 'reviewing')) {
    if (item.statusValue === 140) {
      const at = parseDouyinPublishedTime(item.publishedText)?.at
      if (!item.scheduleLabel || !at || timestamp(item.created)!==at ||
          [item.scheduled,item.publishTime].some(v=>v!=null && timestamp(v)!==at)) return null
      return { ...evidence, at }
    }
    return { ...evidence, at: timestamp(item.scheduled ?? item.publishTime) }
  }
  if (s.is_scheduled != null && !off(s.is_scheduled) || /定时|预约/.test(text)) return null
  if (evidence.status === 'reviewing' && (!s.state || s.state === 'reviewing')) {
    return { ...evidence, at: timestamp(item.submitted) }
  }
  if (evidence.status !== 'published' || !off(s.in_reviewing) || s.state != null && s.state !== 'published' ||
      item.statusValue != null && item.statusValue !== 102 || /待发布|审核中|待审核/.test(text)) return null
  // The management list includes unpublished works, so require affirmative publication evidence.
  if (item.statusValue !== 102 && s.state !== 'published' && text.trim() !== '已发布') return null
  const displayed = parseDouyinPublishedTime(item.publishedText)
  if (item.publishedText && !displayed) return null
  // Only a dedicated publication label on a native published card can stand alone.
  const at = item.publishTime == null && item.statusValue === 102 ? displayed?.at : timestamp(item.publishTime)
  if (displayed && Math.floor(at / displayed.precision) !== Math.floor(displayed.at / displayed.precision)) return null
  return { ...evidence, at }
}

function normalize(item, platform, identity) {
  const owner = numericId(item.owner)
  if (!owner) fail()
  if (owner !== identity.id) fail('account_mismatch')
  const bili = platform === 'bilibili'
  const id = bili ? item.id : numericId(item.id)
  if (!id || bili && (typeof id !== 'string' || !/^BV[0-9A-Za-z]{10}$/.test(id))) fail()
  const title = typeof item.title === 'string' && item.title.trim()
  const contentType = bili ? 'video' : item.photo ? 'image_set' : item.video ? 'video' : null
  const evidence = bili ? biliEvidence(item) : douyinEvidence(item)
  if (!title || !contentType || !evidence) return null
  const { at, ...fields } = evidence
  const { status } = fields
  if (['failed','cancelled'].includes(status)) return { id, title, contentType, ...fields }
  if (!at || (status === 'scheduled') !== (at > Date.now())) return null
  const time = new Date(at + 28_800_000).toISOString().slice(0, 16).replace('T', ' ')
  const row = { id, title, contentType, time, ...fields }
  if (status === 'published') row.url = bili ? `https://www.bilibili.com/video/${id}` :
    `https://www.douyin.com/${item.photo ? 'note' : 'video'}/${id}`
  return row
}

export async function readDomesticList(page, { platform, nativeId, name, targets = [] } = {}) {
  if (!['douyin', 'bilibili'].includes(platform) || !numericId(nativeId) || typeof name !== 'string' || !name.trim() || !Array.isArray(targets)) fail()
  const ctx = { platform, entry: creators[platform], syncList: true }
  try {
    await page.goto(ctx.entry, { timeout: 15000 })
    const route = await page.evaluate(routeState, ctx)
    if (route !== 'ready') fail(route)
    const identity = await checked(page, ctx, readApi, ctx)
    if (!numericId(identity?.id) || !identity.name) fail()
    if (identity.id !== String(nativeId) || identity.name !== name.trim()) fail('account_mismatch')
    let complete = true
    const titles = new Map()
    const { byId, full } = await inventory(page, ctx, identity, null, item => {
      titles.set(item.id, item.title?.normalize('NFC').trim().replace(/\s+/gu, ' '))
      const row = normalize(item, platform, identity)
      if (!row) complete = false
      return row
    })
    // A private or undated row must still participate in ambiguity checks.
    const rows = [...byId.values()]
    if (full && !complete && [...titles.values()].every(Boolean)) {
      const counts = new Map()
      for (const title of titles.values()) counts.set(title, (counts.get(title) || 0) + 1)
      for (const row of rows) if (counts.get(titles.get(row.id)) === 1) row.complete = true
    }
    return { rows, complete: full && complete }
  } catch (error) {
    if (['login_required', 'account_mismatch'].includes(error?.message)) fail(error.message)
    fail()
  }
}
