// Run with ego-browser nodejs -e "await import(moduleUrl)". The URL takes task and desk.
import { receiptBinding, checkReceiptIdentity, receiptAccountIdentity, verifyReceiptProfile, verifyReceiptSpace, ReceiptProfileUnavailable } from './published-receipt.mjs'
const studio = 'https://studio.youtube.com'
const unavailable = { outcome: 'unavailable' }
const scanBudgetMs = 55_000
const maxListPages = 3

// A standalone user link selects a candidate only. Studio must still prove ownership,
// title, visibility and publication time. Never navigate to an arbitrary input URL.
export function youtubeReplyId(text) {
  if (typeof text !== 'string' || !/^https:\/\/[^\s]+$/.test(text)) return ''
  const url = URL.parse(text)
  if (!url || url.username || url.password || url.port || url.hash || /[？。！]/.test(text) || text.endsWith('?')) return ''
  let id
  if (url.hostname === 'youtu.be') id = url.pathname.slice(1)
  else if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) {
    if (url.pathname === '/watch' && url.searchParams.getAll('v').length === 1) id = url.searchParams.get('v')
    else id = url.pathname.match(/^\/shorts\/([\w-]{11})\/?$/)?.[1]
  }
  return /^[\w-]{11}$/.test(id || '') ? id : ''
}

export function youtubeCandidate(result) {
  if (result?.receiptVideoId) return result.receiptVideoId
  const ids = new Set((Array.isArray(result?.log) ? result.log : []).map(line =>
    !line?.readonly && line?.text?.startsWith?.('人工回复：') && youtubeReplyId(line.text.slice(5).trim())).filter(Boolean))
  return ids.size > 1 ? 'conflict' : [...ids][0]
}

export function parseYoutubeTask(task, id = task?.id) {
  if (!/^task-[\da-f]+$/i.test(id || '') || task?.id !== id || task.platform !== 'youtube' || task.status !== 'awaiting_user') return unavailable
  const materials = task.result?.preparedMaterials ?? task.result?.receiptMaterials ?? task.details?.materials
  if (typeof materials?.title !== 'string' || !materials.title.trim() || typeof materials.body !== 'string') return unavailable
  let accountBinding
  try { accountBinding = receiptBinding(task) } catch { return { outcome: 'unavailable', reason: 'binding_unverified' } }
  const channel = task.details?.channel
  const expectedAccounts = accountBinding ? [] : [task.result?.expectedAccount, channel?.account,
    task.mode === 'receipt' ? channel?.configuredAccount?.trim() : ''].filter(Boolean)
  const candidate = youtubeCandidate(task.result)
  if (candidate && !/^[\w-]{11}$/.test(candidate)) return { outcome: 'ambiguous' }
  if (candidate && task.result?.checkpoint?.videoId && candidate !== task.result.checkpoint.videoId) return { outcome: 'video_mismatch' }
  if (candidate && !accountBinding && !task.result?.botBinding && !expectedAccounts.length) return { outcome: 'account_mismatch' }
  const binding = task.result?.botBinding
  const videoId = task.result?.checkpoint?.videoId
  if (binding && (!/^UC[\w-]{22}$/.test(binding.channelId) || !/^[\w-]{11}$/.test(videoId))) return unavailable
  if (accountBinding && binding && binding.channelId !== accountBinding.nativeId) return { outcome: 'account_mismatch' }
  if (binding && task.result?.checkpoint?.channelId && task.result.checkpoint.channelId !== binding.channelId) return { outcome: 'account_mismatch' }
  return { context: { id, title: materials.title, expectedAccounts, channelId: accountBinding?.nativeId || binding?.channelId,
    videoId: binding ? videoId : undefined, ...(candidate && { candidate }), accountBinding } }
}

async function readTask(params, fetchTask) {
  const id = params.get('task'), address = params.get('desk')
  const port = address?.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/)?.[1]
  if (!/^task-[\da-f]+$/i.test(id || '') || !port || Number(port) < 1 || Number(port) > 65535 || params.getAll('task').length !== 1 || params.getAll('desk').length !== 1) return unavailable
  const response = await fetchTask(new URL(`/api/agent/tasks/${id}`, address), {
    method: 'GET', redirect: 'error', signal: AbortSignal.timeout(3000),
  })
  return response.ok ? parseYoutubeTask((await response.json())?.task, id) : unavailable
}

// Serialized into Page.evaluate. Every listing action is bound to its current channel and rows.
export function inspectStudio({ studio, path, title, expectedAccounts, channelId, videoId, advance, after, syncList }) {
  const normalize = value => typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : ''
  const route = location.pathname.replace(/\/$/, '')
  if (/^\/sorry(?:\/|$)/.test(route)) return { outcome: 'unavailable' }
  if (location.origin === 'https://accounts.google.com') return { outcome: 'login' }
  if (location.origin !== studio) return null
  if (/^\/(?:signin|login)(?:\/|$)/.test(route)) return { outcome: 'login' }
  const visible = element => element?.getClientRects().length && getComputedStyle(element).visibility === 'visible'
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
  const text = element => element?.innerText?.trim() || ''
  const accountName = () => {
    const names = new Set(shown(document, 'ytcp-navigation-drawer :is(#channel-title, #channel-name, #entity-name)')
      .map(text).filter(name => name && !/^(?:Your channel|Channel content|我的频道|频道内容)$/i.test(name)))
    const [account] = names
    return names.size === 1 && account.length <= 100 && !/[\r\n]/.test(account) ? account : ''
  }
  if (!path) {
    const rootChannelId = route.match(/^\/channel\/(UC[\w-]{22})(?:\/dashboard)?$/)?.[1]
    return rootChannelId ? { channelId: rootChannelId, ...((channelId || expectedAccounts) && { account: accountName() }) } : null
  }
  if (syncList && route.startsWith('/channel/') && route.split('/')[2] !== channelId) return { outcome: 'account_mismatch' }
  if (route !== path) return null

  if (videoId) {
    const hosts = shown(document, 'ytcp-video-metadata-editor, ytcp-video-info')
    const videos = hosts.map(node => node.video).filter(video => video?.videoId)
    if (syncList && videos.some(v => v.videoId === videoId && v.channelId && v.channelId !== channelId)) return { outcome: 'account_mismatch' }
    if (title && videos.some(video => video.videoId === videoId && video.channelId === channelId &&
        video.title && normalize(video.title) !== normalize(title))) return { outcome: 'video_mismatch' }
    if (!videos.length || videos.some(video => video.videoId !== videoId ||
        (video.channelId && video.channelId !== channelId) ||
        (title && video.title != null && normalize(video.title) !== normalize(title)))) return null
    const matching = videos.filter(video => video.channelId === channelId && (!title || normalize(video.title) === normalize(title)))
    if (!matching.length) return null
    const values = field => new Set(matching.map(video => video[field]).filter(value => value != null && value !== ''))
    const privacy = values('privacy'), draft = values('isDraft'), seconds = values('timePublishedSeconds')
    if (privacy.size > 1 || draft.size > 1 || seconds.size > 1) return null
    const [status] = privacy, [isDraft] = draft, [publishedSeconds] = seconds
    if (!status && isDraft !== true) return null
    const links = shown(document, 'a[href*="youtu"], #video-url')
      .map(el => el.localName === 'a' ? el.href : text(el))
    const detail = { privacy: status, seconds: publishedSeconds, isDraft: isDraft === true, links }
    if (syncList) {
      for (const video of matching) {
        const entries = video.scheduledPublishingDetails?.scheduledPublishings
        if (entries == null || Array.isArray(entries) && !entries.length) continue
        const entry = Array.isArray(entries) && entries.length === 1 && entries[0]
        const seconds = entry?.scheduledTimeSeconds
        if (entry?.action !== 'SCHEDULED_PUBLISHING_ACTION_SET_PUBLIC' ||
            entry.status !== 'SCHEDULED_PUBLISHING_STATUS_SCHEDULED' ||
            !(typeof seconds === 'string' || Number.isSafeInteger(seconds)) || !/^[1-9]\d{9}$/.test(seconds) ||
            detail.scheduledPublicSeconds && detail.scheduledPublicSeconds !== String(seconds)) {
          detail.invalidSchedule = true
        } else detail.scheduledPublicSeconds = String(seconds)
      }
      for (const field of ['timeScheduledPublishSeconds', 'scheduledPublishTimeSeconds', 'timeScheduledSeconds', 'timeSubmittedForReviewSeconds', 'timeSubmittedSeconds', 'reviewStatus', 'uploadStatus']) {
        const evidence = values(field)
        if (evidence.size > 1) return { outcome: 'unavailable' }
        if (evidence.size) detail[field] = [...evidence][0]
      }
    }
    return detail
  }

  const account = accountName()
  if (!account) return null
  if (expectedAccounts.some(name => name !== account)) return { outcome: 'account_mismatch' }
  const sections = shown(document, 'ytcp-video-section-content')
  if (sections.length !== 1) return null
  const [section] = sections
  const rows = shown(section, 'ytcp-video-row')
  if (!rows.length) {
    const empty = shown(section, '.no-content-header').some(el =>
      /^(?:No content available|No (?:videos|shorts) found|没有可显示的内容|暂无内容)\.?$/i.test(text(el)))
    return empty ? { account, matches: [], end: true, signature: 'empty' } : null
  }
  const matches = [], entries = []
  for (const row of rows) {
    const titles = shown(row, '#video-title')
    const rowTitle = titles.length === 1 && text(titles[0])
    if (!rowTitle) return null
    const ids = new Set([row.videoId, row.data?.videoId, row.data?.video?.videoId]
      .filter(id => typeof id === 'string' && /^[\w-]{11}$/.test(id)))
    for (const anchor of row.querySelectorAll('a[href]')) {
      if (anchor.origin !== studio) continue
      const id = anchor.pathname.match(/^\/video\/([\w-]{11})\/edit\/?$/)?.[1]
      if (id) ids.add(id)
    }
    entries.push([rowTitle, ...ids])
    if (!syncList && normalize(rowTitle) !== normalize(title)) continue
    const label = text(row.querySelector('.tablecell-visibility'))
    // Shorts drafts can lack a link and an assigned video ID. Keep them in
    // the page count without opening them or considering them for publication.
    if (syncList && ids.size===0 && /^(?:Draft|草稿)$/i.test(label)) {
      matches.push({title:rowTitle,hint:'draft',label})
      continue
    }
    if (ids.size !== 1) return null
    const hint = /^(?:Draft|草稿)$/i.test(label) ? 'draft'
      : /^(?:Scheduled|定时发布|已排程|已安排发布)$/i.test(label) ? 'scheduled' : ''
    const model = syncList && (row.video || row.data?.video)
    const schedule = model?.scheduledPublishingDetails?.scheduledPublishings
    const item = { id: [...ids][0], hint, ...(syncList && { title: rowTitle, label }) }
    if (model && (model.videoId !== item.id || model.channelId !== channelId || normalize(model.title || '') !== normalize(rowTitle))) {
      item.invalidModel = true
    } else if (model) {
      if (model.isDraft || model.draftStatus && model.draftStatus !== 'DRAFT_STATUS_NONE' || /FAILED|REJECTED|DELETED|ERROR/.test(model.status)) item.invalidModel = true
      if (schedule != null && (!Array.isArray(schedule) || schedule.length)) {
        const action = Array.isArray(schedule) && schedule.length === 1 && schedule[0]
        if (action?.action !== 'SCHEDULED_PUBLISHING_ACTION_SET_PUBLIC' || action.status !== 'SCHEDULED_PUBLISHING_STATUS_SCHEDULED' ||
            !/^[1-9]\d{9}$/.test(String(action.scheduledTimeSeconds)) || model.draftStatus !== 'DRAFT_STATUS_NONE' ||
            !['VIDEO_PRIVACY_PRIVATE','VIDEO_PRIVACY_SCHEDULED'].includes(model.privacy)) item.invalidModel = true
        else item.scheduledPublicSeconds = String(action.scheduledTimeSeconds)
      }
      if (model.reviewStatus) item.reviewStatus = model.reviewStatus
      if (model.status === 'VIDEO_STATUS_UPLOADED') item.uploadStatus = 'uploaded'
    }
    matches.push(item)
  }

  const pagers = shown(document, 'ytcp-table-footer :is(#navigate-after, #next-page)')
  if (pagers.length !== 1) {
    if (!advance) rows.at(-1).scrollIntoView({ block: 'end' })
    return null
  }
  const [next] = pagers
  const end = next.disabled === true || next.hasAttribute('disabled') || next.getAttribute('aria-disabled') === 'true'
  const footer = next.closest('ytcp-table-footer')
  const range = text(footer).match(/(\d[\d,]*)\s*[-–—]\s*(\d[\d,]*)\s*(?:of|\/|(?:条[，,]\s*)?共)\s*(\d[\d,]*)/i)
  const signature = JSON.stringify([entries, matches, range?.[0], end])
  if (advance) {
    if (!end && advance === signature) next.click()
    return null
  }
  if (signature === after) return null
  rows.at(-1).scrollIntoView({ block: 'end' })
  if (range) {
    const [first, last, total] = range.slice(1).map(value => Number(value.replaceAll(',', '')))
    if (last - first + 1 !== rows.length || end !== (last === total)) return null
  }
  return { account, matches, end, signature, ...(syncList && range && { range: range.slice(1).map(v => Number(v.replaceAll(',', ''))) }) }
}

export async function bounded(promise, ms) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(reject, ms, new Error('YouTube receipt read timed out'))
    })])
  } finally { clearTimeout(timer) }
}

async function browse(page, task, deadline) {
  const remaining = () => Math.max(1, deadline - Date.now())
  async function goto(path) {
    const timeout = Math.min(15_000, remaining())
    await bounded(page.goto(studio + path, { timeout }), timeout + 1000)
  }
  const evaluate = args => bounded(page.evaluate(inspectStudio, { studio, ...args }), Math.min(8000, remaining()))
  async function observe(args, ready = sample => Boolean(sample), wait = 7500) {
    const until = Math.min(deadline, Date.now() + wait)
    let sample
    while (Date.now() < until) {
      sample = await evaluate(args)
      if (sample?.outcome || ready(sample)) return sample
      const pause = Math.min(225, until - Date.now())
      if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause))
    }
    return null
  }

  await goto('/')
  const root = await observe({ channelId: task.channelId, expectedAccounts: task.candidate ? task.expectedAccounts : undefined }, sample => sample &&
    ((!task.channelId && !task.candidate) || (task.channelId && sample.channelId !== task.channelId) || sample.account))
  if (!root || root.outcome) return root ?? unavailable
  if (task.channelId && root.channelId !== task.channelId) return { outcome: 'account_mismatch' }
  if (task.videoId) return readDetail(task.videoId, root.account)
  if (task.candidate) {
    if (task.expectedAccounts.some(name => name !== root.account)) return { outcome: 'account_mismatch' }
    return readDetail(task.candidate, root.account, task.title)
  }
  let account
  const matches = new Map()
  for (const tab of ['upload', 'short']) {
    const path = `/channel/${root.channelId}/videos/${tab}`
    await goto(path)
    const expectedAccounts = task.accountBinding ? [] : account ? [...task.expectedAccounts, account] : task.expectedAccounts
    let after, complete = false
    const seen = new Set()
    for (let i = 0; i < maxListPages; i++) {
      let previous, since
      const view = await observe({ path, title: task.title, expectedAccounts, after }, sample => {
        const signature = sample?.signature
        if (signature !== previous) { previous = signature; since = Date.now() }
        return signature && Date.now() - since >= 450
      })
      if (!view || view.outcome) return view ?? unavailable
      if (seen.has(view.signature)) return unavailable
      seen.add(view.signature)
      account = view.account
      for (const { id, hint } of view.matches) {
        const old = matches.get(id)
        if (old && hint && old !== hint) return unavailable
        matches.set(id, old || hint)
      }
      if (matches.size > 1) return { outcome: 'ambiguous' }
      if (view.end) { complete = true; break }
      if (i === maxListPages - 1) break
      after = view.signature
      await evaluate({ path, title: task.title, expectedAccounts: task.accountBinding ? [] : [...expectedAccounts, account], advance: after })
    }
    if (!complete) return unavailable
  }
  if (!matches.size) return { outcome: 'not_found' }

  const [[videoId, hint]] = matches
  return readDetail(videoId, account, task.title, hint)

  async function readDetail(videoId, account, title, hint = '') {
    const path = `/video/${videoId}/edit`
    await goto(path)
    let publicWithoutTime = false
    const detail = await observe({ path, title, videoId, channelId: root.channelId }, sample => {
      publicWithoutTime = sample?.privacy === 'VIDEO_PRIVACY_PUBLIC' && !sample.isDraft && !hint && !beijingTime(sample.seconds)
      return sample && !publicWithoutTime
    })
    if (!detail) return publicWithoutTime ? { outcome: 'no_time' } : unavailable
    if (detail.outcome) return detail
    if (detail.privacy === 'VIDEO_PRIVACY_PUBLIC') {
      if (detail.isDraft || hint) return unavailable
      const publishedAt = beijingTime(detail.seconds)
      if (!publishedAt) return { outcome: 'no_time' }
      const links = detail.links.map(link => publicLink(link, videoId)).filter(Boolean)
      const url = links.find(link => link.includes('/shorts/')) || links[0]
      const match = title ? '标题与任务一致（合并连续空白）' : '与上传时登记的草稿 ID 一致'
      const evidence = `YouTube Studio 作品详情：频道 ${account}（${root.channelId}），作品 ID ${videoId} ${match}，公开，平台发布时间 ${publishedAt.replace('T', ' ')}（北京时间）。`
      const identity = { nativeType: 'youtube.channel', nativeId: root.channelId }
      const failure = checkReceiptIdentity(task.accountBinding, identity)
      if (failure) return failure
      return { receipt: { status: 'published', submittedAt: publishedAt.slice(0, 16), account, channelId: root.channelId, videoId, ...(url && { url }), evidence,
        ...(task.accountBinding && { accountIdentity: receiptAccountIdentity(task.accountBinding, identity) }) } }
    }
    if (detail.privacy === 'VIDEO_PRIVACY_SCHEDULED') return hint === 'draft' || detail.isDraft ? unavailable : { outcome: 'scheduled' }
    if (detail.isDraft) return hint === 'scheduled' ? unavailable : { outcome: 'draft' }
    if (detail.privacy === 'VIDEO_PRIVACY_PRIVATE') return { outcome: hint || 'private' }
    return unavailable
  }
}

export function beijingTime(seconds) {
  if (!/^\d+$/.test(String(seconds ?? ''))) return ''
  const value = Number(seconds)
  const date = new Date(value * 1000)
  if (!Number.isSafeInteger(value) || value <= 0 || !Number.isFinite(date.getTime())) return ''
  const time = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(date).replace(' ', 'T')
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(time) ? time : ''
}

function publicLink(value, id) {
  if (typeof value !== 'string' || !value) return ''
  const url = URL.parse(value)
  if (!url || url.href !== value || url.protocol !== 'https:' || url.username || url.password || url.hash || url.port) return ''
  if (url.hostname === 'youtu.be' && url.pathname === `/${id}` && !url.search) return value
  if (!['youtube.com', 'www.youtube.com'].includes(url.hostname)) return ''
  if (url.pathname === `/shorts/${id}` && !url.search) return value
  return url.pathname === '/watch' && url.search === `?v=${id}` ? value : ''
}

export async function runYoutubeReceipt(params, { fetch: fetchTask = globalThis.fetch, taskSpace: openSpace = globalThis.taskSpace,
  profiles: listProfiles = globalThis.profiles, listTaskSpaces: listSpaces = globalThis.listTaskSpaces, timeoutMs = scanBudgetMs } = {}) {
  const budget = Number.isFinite(timeoutMs) ? Math.min(scanBudgetMs, Math.max(10, timeoutMs)) : scanBudgetMs
  const deadline = Date.now() + budget, cleanupMs = Math.min(2500, Math.floor(budget / 10)), workDeadline = deadline - cleanupMs
  const call = (operation, cap = 3000) => bounded(Promise.resolve().then(operation), Math.max(1, Math.min(cap, workDeadline - Date.now())))
  let opening, space, result
  try {
    const parsed = await call(() => readTask(params, fetchTask))
    if (!parsed.context) return parsed
    const task = parsed.context
    await call(() => verifyReceiptProfile(task.accountBinding, listProfiles)).catch(error => { throw task.accountBinding ? new ReceiptProfileUnavailable() : error })
    space = await call(() => {
      opening = Promise.resolve().then(() => task.accountBinding ? openSpace(`YouTube receipt ${task.id} ${crypto.randomUUID()}`, { profileId: task.accountBinding.profileId }) : openSpace(`YouTube receipt ${task.id} ${Date.now()}`))
      return opening
    }).catch(error => { throw task.accountBinding ? new ReceiptProfileUnavailable() : error })
    await call(() => verifyReceiptSpace(task.accountBinding, space, listSpaces)).catch(error => { throw task.accountBinding ? new ReceiptProfileUnavailable() : error })
    result = await bounded(browse(space.page('p1'), task, workDeadline), Math.max(1, workDeadline - Date.now()))
    await call(() => verifyReceiptSpace(task.accountBinding, space, listSpaces)).catch(error => { throw task.accountBinding ? new ReceiptProfileUnavailable() : error })
  } catch (error) {
    result = error instanceof ReceiptProfileUnavailable ? { outcome: 'unavailable', reason: 'profile_unavailable' } : unavailable
  } finally {
    if (space) {
      try { await bounded(Promise.resolve().then(() => space.finish({ keep: [] })), Math.max(1, Math.min(cleanupMs, deadline - Date.now()))) }
      catch { result = unavailable }
    } else if (opening) void opening.then(lateSpace => lateSpace.finish({ keep: [] })).catch(() => {})
  }
  return result ?? unavailable
}

if (new URL(import.meta.url).searchParams.has('task')) {
  console.log('YOUTUBE_RECEIPT_JSON=' + JSON.stringify(await runYoutubeReceipt(new URL(import.meta.url).searchParams)))
}
