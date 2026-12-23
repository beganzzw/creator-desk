import { statusEvidence } from './sync-status-list.mjs'
import { inspectStudio, beijingTime, bounded, youtubeReplyId } from './youtube-receipt.mjs'

const studio = 'https://studio.youtube.com'
const normalize = title => title.normalize('NFC').trim().replace(/\s+/gu, ' ')
const fail = (reason = 'unverified_result') => { throw new Error(reason) }

function classify(item, detail) {
  const { id, title, label, hint, short } = item
  const { privacy, isDraft } = detail
  if (item.invalidModel || item.reviewStatus && detail.reviewStatus && item.reviewStatus !== detail.reviewStatus) return
  const reviewStatus = detail.reviewStatus || item.reviewStatus
  if (isDraft || hint === 'draft' || /^(?:Draft|草稿)/i.test(label)) return
  if (detail.invalidSchedule || /^(?:Unlisted|不公开|不公开列出|已取消|Cancelled|Canceled)$/i.test(label) ||
      privacy !== 'VIDEO_PRIVACY_PUBLIC' && /^(Public|公开|已公开)$/i.test(label)) return
  const labels = [label]
  if (hint === 'scheduled' || /^(?:已安排|排定发布时间)$/.test(label)) labels.push('scheduled')
  if (privacy === 'VIDEO_PRIVACY_PUBLIC') labels.push('published')
  if (privacy === 'VIDEO_PRIVACY_REVIEWING') labels.push('reviewing')
  if (typeof reviewStatus === 'string') {
    const value = reviewStatus.toUpperCase().replace(/^VIDEO_REVIEW_STATUS_/, '')
    if (/^(IN_REVIEW|UNDER_REVIEW|REVIEWING)$/.test(value)) labels.push('reviewing')
    if (value === 'APPROVED') labels.push('审核通过')
    if (/^(FAILED|REJECTED)$/.test(value)) labels.push('审核未通过')
  }
  if (item.uploadStatus === 'uploaded') labels.push('uploaded')
  if (typeof detail.uploadStatus === 'string' && /^(?:VIDEO_UPLOAD_STATUS_)?UPLOADED$/i.test(detail.uploadStatus)) labels.push('uploaded')
  const scheduleTimes = [item.scheduledPublicSeconds, detail.scheduledPublicSeconds, detail.timeScheduledPublishSeconds, detail.scheduledPublishTimeSeconds, detail.timeScheduledSeconds]
  if (privacy === 'VIDEO_PRIVACY_SCHEDULED' || scheduleTimes.some(Boolean)) labels.push('scheduled')
  const fields = statusEvidence(labels)
  if (!fields?.status) return
  const { status } = fields
  let times
  if (privacy === 'VIDEO_PRIVACY_PUBLIC') {
    if (status !== 'published' || label && !/^(?:Public|公开|已公开)$/i.test(label)) return
    times = [detail.seconds]
  } else if (!['VIDEO_PRIVACY_PRIVATE','VIDEO_PRIVACY_SCHEDULED','VIDEO_PRIVACY_REVIEWING'].includes(privacy)) return
  else if (status === 'scheduled') times = scheduleTimes.some(Boolean) ? scheduleTimes : [detail.seconds]
  else if (status === 'reviewing') times = [detail.timeSubmittedForReviewSeconds, detail.timeSubmittedSeconds]
  else if (['failed','cancelled'].includes(status)) return { id, title, contentType: 'video', ...fields }
  else return

  if (times.some(t => t != null && t !== '' && (typeof t !== 'string' && !Number.isSafeInteger(t) || !/^[1-9]\d{9}$/.test(t)))) return
  const evidence = new Set(times.filter(t => t != null && t !== '').map(String))
  if (evidence.size !== 1) return
  const [seconds] = evidence
  if (status === 'scheduled' && Number(seconds) % 60) return
  const time = beijingTime(seconds).slice(0, 16).replace('T', ' ')
  if (!time || (Number(seconds) * 1000 > Date.now()) !== (status === 'scheduled')) return
  const row = { id, title, contentType: 'video', time, ...fields }
  if (status === 'published') {
    const shorts = short || detail.links.some(link => youtubeReplyId(link) === id && new URL(link).pathname.startsWith('/shorts/'))
    row.url = `https://www.youtube.com/${shorts ? 'shorts/' : 'watch?v='}${id}`
  }
  return row
}

async function collect(page, { platform, nativeId, name, targets }) {
  if (platform !== 'youtube' || !/^UC[\w-]{22}$/.test(nativeId) || !Array.isArray(targets)) fail()
  const videos = targets.filter(t => t.contentType === 'video')
  const ids = new Set(videos.map(t => t.id).filter(Boolean))
  const titles = new Set(videos.map(t => normalize(t.title || '')).filter(Boolean))
  const deadline = Date.now() + 55_000
  const remaining = () => Math.max(1, deadline - Date.now())
  const goto = path => bounded(page.goto(studio + path, { timeout: Math.min(15000, remaining()) }), remaining())
  async function inspect(args) {
    const view = await bounded(page.evaluate(inspectStudio, { studio, channelId: nativeId, syncList: true,
      expectedAccounts: name ? [name] : [], ...args }), Math.min(8000, remaining()))
    if (view?.outcome === 'login') fail('login_required')
    if (view?.outcome === 'account_mismatch') fail('account_mismatch')
    if (view?.outcome) fail()
    return view
  }
  async function observe(args) {
    const until = Math.min(deadline, Date.now() + 7500)
    let previous
    do {
      const view = await inspect(args)
      if (view && (args.videoId || (view.signature && view.signature === previous))) return view
      previous = view?.signature
      await new Promise(resolve => setTimeout(resolve, 250))
    } while (Date.now() < until)
    fail()
  }

  const items = new Map(), counts = new Map()
  let scanned = true
  for (const tab of ['upload', 'short']) {
    const path = `/channel/${nativeId}/videos/${tab}`
    await goto(path)
    let after, total, count = 0
    for (let index = 0; ; index++) {
      const view = await observe({ path, after })
      if (view.range) {
        const [first, last, size] = view.range
        if (first !== count + 1 || (total != null && size !== total)) scanned = false
        total = size
        count = last
      } else if (index || !view.end) scanned = false
      for (const item of view.matches) {
        if (items.has(item.id)) fail()
        const key = normalize(item.title)
        counts.set(key, (counts.get(key) || 0) + 1)
        if (item.hint==='draft') continue
        items.set(item.id, { ...item, short: tab === 'short' })
      }
      if (view.end) break
      if (index >= 9 || remaining() < 15000) { scanned = false; break }
      after = view.signature
      await inspect({ path, advance: after })
    }
  }

  const rows = []
  let complete = scanned && ![...titles].some(t => counts.get(t)>1)
  for (const item of items.values()) {
    if (!ids.has(item.id) && !titles.has(normalize(item.title))) continue
    if (remaining() < 1000) { complete = false; break }
    const path = `/video/${item.id}/edit`
    await goto(path)
    const detail = await observe({ path, videoId: item.id, title: item.title })
    const row = classify(item, detail)
    if (row) rows.push(row)
    else complete = false
  }
  // A hidden draft or private namesake still counts against title uniqueness.
  if (scanned && !complete) {
    for (const row of rows) if (counts.get(normalize(row.title)) === 1) row.complete = true
  }
  return { rows, complete }
}

export async function readYoutubeList(page, options) {
  try { return await collect(page, options) }
  catch (error) {
    if (['login_required', 'account_mismatch'].includes(error?.message)) throw error
    fail()
  }
}
