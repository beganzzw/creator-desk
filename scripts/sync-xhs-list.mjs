// Server: await readXhsList({ accountBinding }) or readXhsList({ account, nativeId }).
// Read both list filters. Missing rows never attest removal or failure.
import { statusEvidence } from './sync-status-list.mjs'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { validAccountBinding, validAccountIdentity } from '../account-bindings.mjs'
import { egoExecutable } from '../browser-profile.mjs'
import { accountEntries, inspectAccount, readProfiles, safeSessionReason } from './browser-account-session.mjs'

const marker = 'XHS_LIST_JSON='
function fail(reason) { throw new Error(reason) }
function validate(job) {
  const b = job?.accountBinding
  if (b != null && (!validAccountBinding(b, 'xhs') ||
    (job.account != null && job.account !== b.account) || (job.nativeId != null && job.nativeId !== b.nativeId))) fail('invalid_input')
  const { account, nativeId } = b ?? job ?? {}
  if (typeof account !== 'string' || !account.trim() || account !== account.trim() || account.length > 128 ||
    !validAccountIdentity('xhs', { nativeType: 'xhs.user', nativeId }) ||
    (job.platform != null && job.platform !== 'xhs') || (job.profileId != null && job.profileId !== b?.profileId)) fail('invalid_input')
  return { ...(b && {accountBinding:b}), account, nativeId, interactive:job.interactive===true, monitor:job.monitor===true }
}

// Read only card metadata. Never classify from the title, action buttons, metrics or the clock.
export function parseXhsCard({ id, title, type, duration, time, tags = [] }) {
  const statusText = [...new Set([...tags, time].filter(Boolean))].join(' ')
  const labels = [...tags, time].filter(Boolean)
  const evidence = statusEvidence(labels.map(label => {
    if (/^(?:定时发布(?:时间|于)?\s*[:：]?\s*20\d\d|将于\s*20\d\d.+发布$|20\d\d.+定时发布$)/.test(label)) return 'scheduled'
    if (/^(?:已发布|发布于)(?:$|[\s：:]|\d)/.test(label)) return 'published'
    return label.replace(/^(审核未通过|审核不通过|未通过审核|笔记未通过审核|发布失败|定时发布失败|审核失败|审核中|正在审核|笔记审核中)[\s：:].*$/, '$1')
  }))
  const contentType = type === 'video' ? 'video' : ['normal','image'].includes(type) ? 'image_set' : type === 'article' ? 'article' : null
  const validDuration = contentType === 'video' && typeof duration === 'string' && /^(?:\d+:[0-5]\d|\d{1,2}):[0-5]\d$/.test(duration)
  // A separately labelled submission time cannot replace or contradict the scheduled time.
  const clockText = evidence?.status === 'scheduled'
    ? labels.filter(label => !/^(提交时间|送审时间|提交审核时间|提交于|审核中[：:\s])/.test(label)).join(' ')
    : statusText
  const times = [...new Set(clockText.match(/20\d{2}(?:-\d\d-\d\d |年\d\d月\d\d日\s*)(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?/g))]
    .map(t => t.replace(/年|月/g, '-').replace(/日\s*/, ' '))
  const timeValue = times.length === 1 ? times[0] : null
  const date = timeValue && new Date(timeValue.replace(' ', 'T') + 'Z')
  const validTime = date && Number.isFinite(+date) && date.toISOString().replace('T', ' ').startsWith(timeValue)
  const invalid = !evidence || /未发布|草稿|已删除|已撤回|已过期|仅自己可见|私密/.test(statusText) ||
    evidence.status === 'scheduled' && (!validTime || /取消|撤回|撤销|未通过|失败|已公开/.test(statusText)) ||
    evidence?.status !== 'failed' && /未通过|不通过|失败|审核被拒/.test(statusText) ||
    evidence?.status !== 'cancelled' && /已取消/.test(statusText)
  return { id: typeof id === 'string' && /^[a-f\d]{24}$/i.test(id) ? id : null, title: title || null,
    contentType, duration: validDuration ? duration : null,
    durationSeconds: validDuration ? duration.split(':').reduce((n, v) => n * 60 + Number(v), 0) : null,
    time: validTime ? timeValue : null, timeText: time || null, statusText: statusText || null,
    ...(!invalid && evidence), status: invalid ? 'unknown' : evidence.status || 'unknown' }
}

const monitorRules = [
  ['violation', /^(?:笔记|内容)?(?:存在违规|已违规|违规|违反社区规范)(?:[：:]\s*\S.*)?$/],
  ['limited', /^(?:笔记|内容)?(?:不予推荐|不被推荐|暂不推荐|限制推荐|推荐受限|减少推荐|流量受限|已限流|限流|限制曝光|曝光受限)$/],
  ['removed', /^(?:笔记|内容)?(?:已被|已|被)?(?:下架|移除|屏蔽|下线)$/],
  ['private', /^(?:笔记)?(?:仅自己可见|仅本人可见|私密|私密笔记|已设为私密)$/],
  ['deleted', /^(?:笔记|内容)?(?:已被|已|被)删除$/]
]
// A single restored permission says nothing about the other restrictions.
const overallNormal = /^(?:笔记|内容)?(?:整体)?(?:状态)?(?:正常|已恢复正常)$/

function monitorEvidence(rows) {
  const labels = [...new Set(rows.flatMap(row => [...row.monitorLabels, ...row.permissions]))]
  if (labels.some(s => /^(?:定时|预约|草稿|未发布|发布失败|审核中|待审核|正在审核|笔记审核中)/.test(s))) return null
  const flags = monitorRules.filter(([, rule]) => labels.some(s => rule.test(s))).map(([flag]) => flag)
  const evidence = labels.join(' ')
  if (flags.length) return { flags, evidence, clear: false }
  const states = labels.filter(s => !/^(?:已发布|发布于|置顶|已置顶|原创|视频|图文|公开可见|审核通过)$/.test(s))
  if (states.length) {
    const clear = states.every(s => overallNormal.test(s)) && rows.some(r => r.monitorLabels.some(s => overallNormal.test(s)))
    return clear ? { flags, evidence, clear } : null
  }
  return rows.some(r => r.inPublishedTab) || labels.includes('已发布') || labels.includes('发布于')
    ? { flags, evidence: '已发布', clear: false } : null
}

// Keep explicit restrictions even if a note disappears from the published filter.
function monitorRows(all, published) {
  const groups = new Map()
  for (const row of [...all, ...published]) {
    if (!row.id) continue
    if (!groups.has(row.id)) groups.set(row.id, [])
    groups.get(row.id).push(row)
  }
  return Array.from(groups, ([id, rows]) => ({ id, monitor: monitorEvidence(rows) }))
}

function readView({ url, name, published, action, monitor }) {
  if (location.origin + location.pathname.replace(/\/$/, '') !== url) return { error: 'creator_page_unverified' }
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
  const text = el => el.innerText.trim()
  const one = (root, selector) => {
    const nodes = shown(root, selector)
    return nodes.length === 1 ? text(nodes[0]) : null
  }
  if (one(document, '.user-info .name-box') !== name) return { error: 'account_unverified' }
  const tab = one(document, '.notes-container .tab-list .tab-item--active')
  const lists = shown(document, '.notes-container .d-tabs-pane > .content')
  const publishedTab = /^已发布(?:\s*[（(]?(\d+)[)）]?)?$/
  const match = (published ? publishedTab : /^全部(?:笔记)?(?:\s*[（(]?(\d+)[)）]?)?$/).exec(tab || '')
  if (!match || lists.length !== 1) return { error: 'unverified_result' }
  if (action === 'published') {
    // The only allowed click is the exact read-only filter in the manager tab strip.
    const tabs = shown(document, '.notes-container .tab-list .tab-item').filter(el => publishedTab.test(text(el)))
    if (published || tabs.length !== 1 || tabs[0].closest('.note-card, form')) return { selected: false }
    const previousPane = [...document.querySelectorAll('.notes-container .d-tabs-pane > .content')].indexOf(lists[0])
    tabs[0].click()
    return { selected: true, previousPane }
  }
  const cards = shown(lists[0], '.note-card')
  if (!cards.length && !/^(?:暂无笔记|暂无作品|还没有发布作品|暂无内容|暂无数据)$/.test(text(lists[0]))) return { error: 'unverified_result' }
  const ended = shown(lists[0], '[class*="load-more"],[class*="loading-text"],[class*="no-more"],.end-text')
    .some(el => !el.closest('.note-card') && /^(?:没有更多(?:笔记|了)?|暂无更多|已全部加载|已经到底了?)$/.test(text(el)))
  if (action === 'scroll') lists[0].scrollTop = lists[0].scrollHeight
  return { ended, total: match[1] == null ? null : Number(match[1]), cards: cards.map(card => {
    let note
    try { note = JSON.parse(card.getAttribute('data-impression')).noteTarget.value } catch { /* Missing metadata stays null. */ }
    const play=one(card,'.note-card__cover .play_time_wrap .play_time')
    const video=play && /^(?:\d+:)?\d{1,2}:[0-5]\d$/.test(play) && shown(card,'.note-card__cover .play').length===1
    const type=note?.noteType ?? note?.type
    return { id: note?.noteId, type: video ? (type==null || type==='video' ? 'video' : null) : type, title: one(card, '.note-card__title'),
      time: one(card, '.note-card__time'), duration: play || one(card, '[class*="duration"]'),
      ...(monitor && { permissions: shown(card, '.permission_msg').map(text) }),
      tags: shown(card, '.status,.note-card__schedule,.note-card__status,[class*="note-card__tag"],.note-card__row--tags-placeholder,.note-card__row--time').flatMap(el => text(el).split(/\n+/).map(s => s.trim())) }
  }) }
}

// Completeness requires a continuous list from the first card, with distinct native IDs.
async function readTab(page, ctx, deadline) {
  const sample = async action => {
    const view = await page.evaluate(readView, { ...ctx, action })
    if (view.error) fail(view.error)
    return view
  }
  const parse = card => {
    const row = parseXhsCard(card)
    if (ctx.monitor) {
      row.inPublishedTab = !!ctx.published
      row.permissions = card.permissions.filter(Boolean)
      row.monitorLabels = [...card.tags, card.time].filter(Boolean)
        .map(s => s.replace(/^(已发布|发布于)?\s*(?:20\d\d[-/.年])?\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d\d(?::\d\d)?)?$/, '$1')).filter(Boolean)
    }
    return row
  }
  let view = await sample(), rows = view.cards.map(parse)
  const total = view.total
  for (let step = 0; ; step++) {
    const ids = new Set(rows.map(r => r.id))
    const unique = !ids.has(null) && ids.size === rows.length
    const complete = unique && (total == null ? view.ended && rows.length > 0 : rows.length === total)
    if (complete || !unique || !rows.length || view.ended || (total != null && rows.length >= total) || step >= (ctx.monitor ? 200 : 40) || Date.now() >= deadline) {
      return { rows, complete: !!complete }
    }
    await sample('scroll')
    // The published tab can display a provisional footer count while more cards load.
    await page.waitForFunction(count => [...document.querySelectorAll('.notes-container .d-tabs-pane > .content')]
      .some(el => el.getClientRects().length && el.querySelectorAll('.note-card').length !== count), rows.length,
    { timeout: Math.min(4000, Math.max(1, deadline - Date.now())) }).catch(error => {
      if (!/timeout|timed out/i.test(error.message)) throw error
    })
    const next = await sample()
    if (next.total !== total || rows.some((r,i) => r.id !== next.cards[i]?.id) ||
      (next.cards.length === rows.length && !next.ended)) return { rows, complete: false }
    view = next
    rows = view.cards.map(parse)
  }
}

const READ_PREFIX = '小红书笔记只读核对 '

// Pages handed to the user for QR login stay in Ego until the next check resumes them.
async function handedOffSpaces(runtime, profileId, prefix) {
  const entries = await runtime.listTaskSpaces()
  return (Array.isArray(entries) ? entries : []).filter(s => s && s.profileId === profileId && s.createdBy === 'agent' &&
    typeof s.name === 'string' && s.name.startsWith(prefix) && ['agentDelegatedToUser', 'user'].includes(s.ownership))
    .sort((a, b) => b.id - a.id)
}

async function resumeSpace(runtime, row) {
  return row.ownership === 'agentDelegatedToUser' ? runtime.takeOverTaskSpace(row.id) : runtime.claimTaskSpace(row.id)
}

export async function collectXhsList(input, runtime = globalThis) {
  const job = validate(input)
  const { profiles } = await readProfiles(runtime)
  const selected = profiles?.filter(p => job.accountBinding ? p.id === job.accountBinding.profileId : p.isDefault)
  if (selected?.length !== 1) fail('profile_unavailable')
  const profileId = selected[0].id
  // After the user scans the QR code on a handed-off page, a manual check resumes that same space.
  const pending = job.interactive ? await handedOffSpaces(runtime, profileId, READ_PREFIX) : []
  const resume = pending[0] && typeof runtime.takeOverTaskSpace === 'function' ? pending[0] : null
  const name = resume ? resume.name : `${READ_PREFIX}${randomUUID()}`
  const task = resume ? await resumeSpace(runtime, resume) : await runtime.taskSpace(name, { profileId })
  const checkSpace = async () => {
    const found = (await runtime.listTaskSpaces()).filter(s => s.id === task.spaceId)
    if (found.length !== 1 || found[0].name !== name || found[0].ownership !== 'agent') fail('browser_control_required')
    if (found[0].profileId !== profileId) fail('task_space_profile_mismatch')
  }
  let controlled = true, completed = false
  try {
    await checkSpace()
    const page = task.page('p1'), url = accountEntries.xhs
    await page.goto(url, { timeout: 20000 })
    const verify = async () => {
      const identity = await inspectAccount(page, 'xhs')
      if (identity.error==='login_required' && job.interactive) {
        await checkSpace()
        await task.handOff()
        controlled=false
      }
      if (identity.error) fail(identity.error)
      if (identity.nativeType !== 'xhs.user' || identity.nativeId !== job.nativeId) fail('account_mismatch')
      return identity
    }
    const first = await verify()
    const waitForList = (previousPane = null) => page.waitForFunction(previous => {
      const tab = document.querySelector('.notes-container .tab-list .tab-item--active')
      const lists = [...document.querySelectorAll('.notes-container .d-tabs-pane > .content')]
      return tab && (previous === null || tab.innerText.trim().startsWith('已发布')) && document.querySelector('.user-info .name-box') &&
        lists.some((el, index) => (previous === null || lists.length === 1 || index !== previous) && el.getClientRects().length &&
          (el.querySelector('.note-card') || /^(暂无笔记|暂无作品|还没有发布作品|暂无内容|暂无数据)$/.test(el.innerText.trim())))
    }, previousPane, { timeout: 10000 })
    await waitForList()
    const ctx = { url, name: first.name, monitor: job.monitor }, deadline = Date.now() + (job.monitor ? 45000 : 22000)
    const all = await readTab(page, ctx, deadline)
    let publishedRows = []
    const selection = await page.evaluate(readView, { ...ctx, action: 'published' })
    if (selection.error) fail(selection.error)
    if (selection.selected) {
      await waitForList(selection.previousPane)
      const published = await readTab(page, { ...ctx, published: true }, deadline)
      publishedRows = published.rows
      const confirmed = new Map()
      for (const r of published.rows) {
        if (r.id) confirmed.set(r.id, confirmed.has(r.id) ? null : r)
      }
      for (const row of all.rows) {
        const other = confirmed.get(row.id)
        if (!other) continue
        if (!row.title || row.title !== other.title || (row.time && other.time && row.time !== other.time) ||
          [row, other].some(r => !['unknown','published'].includes(r.status) || /未发布|草稿|已删除|未通过|不通过|失败|审核中|待审核|定时|预约|取消|撤回|私密|仅自己可见/.test(r.statusText || ''))) {
          row.status = 'unknown'
          continue
        }
        row.status = 'published'
        row.verifiedBy = '已发布'
      }
    }
    for (const row of all.rows) {
      if (row.status === 'published' && !row.verifiedBy) row.status = 'unknown'
    }
    const last = await verify()
    if (last.name !== first.name) fail('account_mismatch')
    await checkSpace()
    completed = true
    return { identity: { nativeType: last.nativeType, nativeId: last.nativeId, profileId }, account: job.account,
      observedAccount: last.name, ...all, ...(job.monitor && { rows: monitorRows(all.rows, publishedRows) }) }
  } catch (error) {
    if (safeSessionReason(error) === 'browser_control_required') controlled = false
    throw error
  } finally {
    if (controlled) {
      const owned = (await runtime.listTaskSpaces()).find(s => s.id === task.spaceId && s.name === name && s.ownership === 'agent')
      if (!owned) fail('browser_control_required')
      await task.finish({ keep: [] })
      if (completed) {
        // Close older login pages handed off for this profile once the account is readable again.
        for (const extra of pending) {
          if (extra.id === task.spaceId || typeof runtime.takeOverTaskSpace !== 'function') continue
          try {
            const current = (await runtime.listTaskSpaces()).find(s => s.id === extra.id && s.name === extra.name &&
              s.profileId === profileId && s.createdBy === 'agent' && s.ownership === 'agentDelegatedToUser')
            if (current) await (await resumeSpace(runtime, current)).finish({ keep: [] })
          } catch { /* best effort */ }
        }
      }
    }
  }
}

export async function readXhsList(input) {
  const job = validate(input), dir = await mkdtemp(join(tmpdir(), 'desk-xhs-list-'))
  try {
    const path = join(dir, 'input.json'), worker = new URL(import.meta.url)
    await writeFile(path, JSON.stringify(job), { flag: 'wx', mode: 0o600 })
    worker.searchParams.set('input', path)
    const { stdout, stderr } = await promisify(execFile)(egoExecutable(), ['nodejs', '-e', `await import('${worker.href.replaceAll("'", '%27')}')`],
      { windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }).catch(e => fail(safeSessionReason(e)))
    const lines = [stdout, stderr].flatMap(s => s.split(/\r?\n/)).filter(s => s.startsWith(marker))
    if (lines.length !== 1) fail('unverified_result')
    const result = JSON.parse(lines[0].slice(marker.length))
    if (result.error) fail(result.error)
    const identity = result.identity
    if (!Array.isArray(result.rows) || identity?.nativeType !== 'xhs.user' || identity.nativeId !== job.nativeId ||
      !identity.profileId || (job.accountBinding && identity.profileId !== job.accountBinding.profileId)) fail('unverified_result')
    return result
  } finally { await rm(dir, { recursive: true, force: true }) }
}

const path = new URL(import.meta.url).searchParams.get('input')
if (path) {
  try { console.log(marker + JSON.stringify(await collectXhsList(JSON.parse(await readFile(path, 'utf8'))))) }
  catch (error) { console.log(marker + JSON.stringify({ error: safeSessionReason(error) })) }
}
