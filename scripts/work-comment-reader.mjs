// Douyin Open CLI 1.0.12 removed the comment command. Read the signed-in work page
// directly. Do not probe the retired API on each request or use a cached receipt as content.
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { validAccountBinding } from '../account-bindings.mjs'
import { accountEntries, inspectAccount, readProfiles, safeSessionReason } from './browser-account-session.mjs'

const execute = promisify(execFile)
const source = '抖音已登录公开作品页 · 全部评论'
const marker = 'WORK_COMMENT_RESULT='
const pageSize = 20
const nativeId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)

export function validateCommentJob({ videoId, account, url, commentId, cursor, accountBinding, sourceAccount, cursorAccount, accountIdentity } = {}) {
  if (!nativeId(videoId)) throw Error('需要字符串形式的抖音作品 ID。')
  if (typeof account !== 'string' || !account.trim() || account.length > 128) throw Error('需要作品所属抖音账号的完整昵称。')
  account = account.trim()
  if (accountBinding != null && (!validAccountBinding(accountBinding, 'douyin') || accountBinding.account !== account)) throw Error('invalid_job')
  if ([sourceAccount, cursorAccount].some(name => name != null && (typeof name !== 'string' || !name.trim() || name.length > 128 || /[\u0000-\u001f\u007f]/u.test(name)))) throw Error('invalid_job')
  if (commentId != null && commentId !== '' && !nativeId(commentId)) throw Error('父评论 ID 无效。')
  let target
  try { target = new URL(url || `https://www.douyin.com/video/${videoId}`) } catch { throw Error('抖音作品链接无效。') }
  if (!['https://www.douyin.com','https://douyin.com'].includes(target.origin) || target.username || target.password ||
      ![`/video/${videoId}`, `/note/${videoId}`].includes(target.pathname.replace(/\/$/, ''))) throw Error('公开链接与抖音作品 ID 不匹配。')
  const scopeFor = name => createHash('sha256').update(JSON.stringify([videoId, name, commentId || ''])).digest('hex').slice(0,24)
  const scope = scopeFor(account)
  // Old cache cursors keep their original namespace. These labels come from the
  // service's verified cache/target relationship, not from a public author name.
  const scopes = new Set([account, ...(accountBinding ? [sourceAccount, cursorAccount].filter(Boolean) : [])].map(scopeFor))
  let after = ''
  if (cursor != null && cursor !== '' && cursor !== '0') {
    const parts = typeof cursor === 'string' ? cursor.split('.') : []
    if (parts.length !== 2 || !scopes.has(parts[0]) || !nativeId(parts[1])) throw Error('评论游标与当前作品、账号或楼层不匹配。')
    after = parts[1]
  }
  return { videoId, account, url: `https://www.douyin.com${target.pathname.replace(/\/$/, '')}`, commentId: commentId || '', scope, after,
    ...(accountIdentity && { accountIdentity: structuredClone(accountIdentity) }),
    ...(accountBinding != null && { accountBinding: structuredClone(accountBinding),
      ...(sourceAccount && { sourceAccount }), ...(cursorAccount && { cursorAccount }) }) }
}

// Executed by Page.evaluate. Only rendered DOM is used, including the public profile
// links on the signed-in comment composer and the work author card.
export function inspectPage({ url, account, commentId, expand = false }) {
  const visible = e => !!e?.getClientRects().length && getComputedStyle(e).visibility === 'visible'
  const links = (e, selector) => [...e.querySelectorAll(selector)].filter(visible)
  const profile = a => a?.origin === 'https://www.douyin.com' && /^\/user\/(?!self$)[\w-]+$/.test(a.pathname) ? a.pathname : ''
  if (location.origin + location.pathname.replace(/\/$/, '') !== url) throw Error('公开页跳转，无法确认目标作品。')
  const lists = links(document, '[data-e2e="video-detail"] [data-e2e="comment-list"]')
  if (lists.length !== 1) throw Error('未找到唯一可见的作品评论区，请核对登录状态或页面布局。')
  const list = lists[0], detail = list.closest('[data-e2e="video-detail"]')
  const owners = links(detail, '[data-e2e="user-info"] a[href]').filter(a => profile(a) && a.innerText.trim())
  const composers = links(list.parentElement, '#comment-input-container a[href]').filter(a => profile(a))
  if (owners.length !== 1 || owners[0].innerText.trim() !== account) throw Error('当前作品作者与请求的账号不匹配，或页面未展示唯一作者。')
  if (composers.length !== 1 || profile(composers[0]) !== profile(owners[0])) throw Error('请在 ego-browser 登录作品作者账号，当前评论区身份无法匹配。')
  const items = [], seen = new Map(), rowSelector = '[data-e2e="comment-item"]'
  for (const row of links(list, rowSelector)) {
    const info = row.querySelector('.comment-item-info-wrap')
    const author = info?.querySelector('a[href] [data-click-from="title"]')
    const id = info?.querySelector('[data-e2e="video-comment-more"] [id^="tooltip_"]')?.id.match(/^tooltip_([1-9]\d{0,19})$/)?.[1]
    const body = info?.nextElementSibling, content = body?.querySelector(':scope > span')
    if (!id || info?.closest(rowSelector) !== row || !profile(author?.closest('a')) || !author.innerText.trim() || !visible(content)) throw Error('评论行缺少可核实的 ID、作者或正文，页面结构可能已变更。')
    function renderedText(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent
      if (node.nodeType !== Node.ELEMENT_NODE || !visible(node)) return ''
      if (node.tagName === 'BR') return '\n'
      if (node.tagName === 'IMG') return node.alt || ''
      return [...node.childNodes].map(renderedText).join('')
    }
    const text = renderedText(content).trim()
    if (!text) throw Error('当前评论仅含媒体或正文不可读。')
    const date = body.nextElementSibling?.querySelector(':scope > span')?.innerText.trim().split('·')[0] || null
    const item = { id, text, author: author.innerText.trim(), isAuthor: profile(author.closest('a')) === profile(owners[0]), createdAt: date, replyCount: 0, replies: [], canLoadReplies: false }
    const parent = row.parentElement.closest(rowSelector)
    if (parent && (!seen.has(parent) || !row.parentElement.closest('.replyContainer'))) throw Error('无法确认页面中楼中楼的父评论。')
    if (parent) { const thread = seen.get(parent); thread.replies.push(item); thread.replyCount++ }
    else items.push(item)
    seen.set(row, item)
  }
  const ids = [...seen.values()].map(item => item.id)
  if (new Set(ids).size !== ids.length) throw Error('页面出现重复评论 ID，无法可靠分页。')
  let selected, loadingReplies = false
  for (const [row, item] of seen) {
    if (row.parentElement.closest(rowSelector)) continue
    const wrapper = row.parentElement
    const region = wrapper.parentElement === list && wrapper.querySelector(rowSelector) === row &&
      ![...wrapper.querySelectorAll(rowSelector)].some(other => other !== row && !row.contains(other)) ? wrapper : row
    const info = row.querySelector('.comment-item-info-wrap')
    const eligible = el => {
      const enclosing = el.closest(rowSelector)
      return (!enclosing || enclosing === row) && !el.contains(info) && !info.parentElement.contains(el) &&
        !el.closest('a,form,[contenteditable="true"],.comment-item-avatar,[aria-hidden="true"],[aria-disabled="true"],:disabled')
    }
    if (item.id === commentId) loadingReplies = links(region,'[aria-busy="true"],[role="progressbar"],span,div').some(el =>
      eligible(el) && (el.matches('[aria-busy="true"],[role="progressbar"]') || /^加载中[.…。]*$/.test(el.innerText.trim())))
    const controls = links(region, 'button,[role="button"],div,span,p').filter(el => eligible(el) &&
      /^展开(?:更多|剩余)?(?:\d{1,9}条)?回复$/.test(el.innerText.replace(/\s+/gu,'')))
    const leaves = controls.filter(el => !controls.some(other => other !== el && el.contains(other)))
    if (leaves.length > 1) throw Error('同一父评论出现多个展开入口，无法确认回复范围。')
    item.replyCountExact = false
    if (!leaves.length) continue
    const control = leaves[0], label = control.innerText.replace(/\s+/gu,'')
    const number = label.match(/(\d+)条/)
    if (number) {
      const count = Number(number[1])
      item.replyCountExact = !item.replies.length || label.includes('剩余')
      item.replyCount = label.includes('剩余') ? item.replies.length + count : Math.max(count, item.replies.length)
    }
    item.canLoadReplies = true
    if (item.id === commentId) selected = control
  }
  if (expand) {
    if (!selected) throw Error('指定父评论当前没有可核实的展开回复入口。')
    selected.click()
  }
  // Footer must be outside all user comments. Comment bodies can contain identical words.
  const ended = [...list.children].some(e => visible(e) && !e.matches(rowSelector) && !e.querySelector(rowSelector) && /^(?:暂时没有更多评论|暂无评论|还没有评论|没有更多评论了)$/.test(e.innerText.trim()))
  return { items, ended, loadingReplies }
}

// Resume by native ID. A reply continuation also requires an observed extra row or
// a visible expand control on that specific parent.
export function selectCommentPage(state, job, stopped = false) {
  const parent = job.commentId ? state.items.find(item => item.id === job.commentId) : null
  const rows = job.commentId ? parent?.replies || [] : state.items
  const index = job.after ? rows.findIndex(item => item.id === job.after) : -1
  const found = (!job.commentId || parent) && (!job.after || index >= 0)
  if (parent?.canLoadReplies && (!found || rows.length - index - 1 < pageSize)) {
    if (stopped) throw Error('指定楼层仍有展开入口，本次未能定位足够的回复。')
    return null
  }
  if (!found && !state.ended && !stopped) return null
  if (!found) throw Error(job.after ? '页面未找到上一页末条评论，请从第一页重新读取。' : '当前作品已读取的一级评论中找不到指定父评论。')
  const slice = rows.slice(index + 1, index + 1 + pageSize)
  const hasMore = rows.length > index + 1 + slice.length || !!parent?.canLoadReplies
  if (!job.commentId && !hasMore && !state.ended && !stopped) return null
  if (!job.commentId && !slice.length && !state.ended) throw Error('评论区未显示评论或列表结束标记，无法确认是否为空。')
  const items = slice.map(item => !job.commentId && (item.replies.length > pageSize || item.canLoadReplies && item.replies.length === pageSize)
    ? { ...item, replies: [], canLoadReplies: true } : item)
  return { items, hasMore, nextCursor: hasMore ? `${job.scope}.${slice.at(-1).id}` : null,
    source: source + (job.commentId && !hasMore ? ' · 当前楼层未见更多回复入口' : !state.ended && !hasMore && !job.commentId ? ' · 当前已加载部分' : '') }
}

async function browse(job) {
  const binding = job.accountBinding
  if (binding != null && (!validAccountBinding(binding, 'douyin') || binding.account !== job.account)) throw Error('invalid_job')
  if (binding) {
    const available = await readProfiles()
    if (available.error || !available.profiles.some(row => row.id === binding.profileId)) throw Error('profile_unavailable')
  }
  const name = `抖音作品评论 ${job.videoId} ${randomUUID().slice(0,8)}`
  const task = binding ? await taskSpace(name, { profileId: binding.profileId }) : await taskSpace(name)
  let cleanupAllowed = !binding, failed = false
  const checkProfile = async () => {
    cleanupAllowed = false
    let entries
    try { entries = await listTaskSpaces() } catch { throw Error('profile_unverified') }
    const matches = Array.isArray(entries) ? entries.filter(entry => entry?.id === task.spaceId) : []
    if (!Number.isSafeInteger(task.spaceId) || task.spaceId < 1 || matches.length !== 1) throw Error('space_unavailable')
    const entry = matches[0]
    if (typeof entry.profileId !== 'string' || !entry.profileId.trim()) throw Error('profile_unverified')
    if (entry.profileId !== binding.profileId) throw Error('profile_mismatch')
    // taskSpace can return a space with an existing name; only touch our own active one.
    if (entry.name !== name || entry.ownership !== 'agent') throw Error('browser_control_required')
    cleanupAllowed = true
  }
  const checkIdentity = async page => {
    await page.goto(accountEntries.douyin, { timeout: 15000 })
    const identity = await inspectAccount(page, 'douyin')
    if (identity.error) throw Error(identity.error)
    // Creator UID and public author sec_uid belong to different namespaces.
    if (identity.nativeType !== binding.nativeType || identity.nativeId !== binding.nativeId) throw Error('account_mismatch')
    return identity
  }
  try {
    if (binding) await checkProfile()
    const page = task.page('p1')
    const observed = binding ? await checkIdentity(page) : null
    await page.goto(job.url)
    const list = '[data-e2e="video-detail"] [data-e2e="comment-list"]'
    try {
      await page.waitForSelector(list, { state: 'visible', timeout: 20000 })
      await page.waitForFunction(() => {
        const list = document.querySelector('[data-e2e="comment-list"]')
        return list?.querySelector('[data-e2e="comment-item"]') || /暂无评论|还没有评论|没有更多评论/.test(list?.innerText || '')
      }, undefined, { timeout: 10000 })
    } catch (e) {
      if (binding && safeSessionReason(e) === 'browser_control_required') throw e
      throw Error('已登录公开作品页的评论区未就绪，请核对登录、作品权限和页面提示。')
    }
    // Native UID authorizes the binding; the public author must still match that
    // account's real current name, and its sec_uid must equal the signed-in composer.
    const result = await readLoadedPage(page, observed ? { ...job, account: observed.name } : job)
    if (binding) {
      await checkProfile()
      const identityPage = await task.newPage()
      let identityError
      try { await checkIdentity(identityPage) }
      catch (e) { identityError = e; throw e }
      finally {
        if (safeSessionReason(identityError) !== 'browser_control_required') {
          try { await identityPage.close() } catch (e) { if (!identityError) throw e }
        }
      }
    }
    return { ...result, ...(observed && { account: job.account, sourceAccount: job.sourceAccount ?? job.account, observedAccount: observed.name }) }
  } catch (e) {
    failed = true
    if (binding && safeSessionReason(e) === 'browser_control_required') cleanupAllowed = false
    throw e
  } finally {
    if (cleanupAllowed) {
      try { await task.finish({ keep: [] }) } catch (e) { if (!binding || !failed) throw e }
    }
  }
}

export async function readLoadedPage(page, job) {
    // A new request starts on a fresh work page. Replay only the requested parent's
    // controls until its saved anchor is visible. Never click a comment's Reply action.
    let expectedReplies = 0
    for (let step = 0; ; step++) {
      const state = await page.evaluate(inspectPage, job)
      const parent = state.items.find(item => item.id === job.commentId)
      if (state.loadingReplies) {
        if (step >= 32) throw Error('指定楼层仍在加载，无法确认回复终点。')
        await page.waitForTimeout(250)
        continue
      }
      if (parent?.replyCountExact) expectedReplies = Math.max(expectedReplies, parent.replyCount)
      if (parent && !parent.canLoadReplies && parent.replies.length < expectedReplies) throw Error('展开入口已消失，实际回复数仍少于页面此前标示的条数。')
      const result = selectCommentPage(state, job, step >= 32)
      if (result) return result
      if (parent?.canLoadReplies) {
        const before = new Set(parent.replies.map(item => item.id))
        await page.evaluate(inspectPage, { ...job, expand: true })
        let advanced = false, lastSignature = ''
        for (let poll = 0; poll < 16; poll++) {
          await page.waitForTimeout(250)
          const updated = await page.evaluate(inspectPage, job)
          const thread = updated.items.find(item => item.id === job.commentId)
          const ids = thread?.replies.map(item => item.id) || []
          const signature = JSON.stringify([ids, thread?.replyCount, thread?.canLoadReplies])
          if (!updated.loadingReplies && ids.some(id => !before.has(id)) && signature === lastSignature) { advanced = true; break }
          lastSignature = updated.loadingReplies ? '' : signature
        }
        if (!advanced) throw Error('指定父评论的展开入口未返回新的可见回复，无法确认回复终点。')
        continue
      }
      const before = await page.evaluate(() => {
        const list = document.querySelector('[data-e2e="comment-list"]')
        list.lastElementChild?.scrollIntoView({ block: 'end' })
        return list.querySelectorAll('[data-e2e="comment-item"]').length
      })
      try {
        await page.waitForFunction(n => {
          const list = document.querySelector('[data-e2e="comment-list"]')
          return list && (list.querySelectorAll('[data-e2e="comment-item"]').length !== n || [...list.children].some(e => !e.querySelector('[data-e2e="comment-item"]') && e.innerText.trim() === '暂时没有更多评论'))
        }, before, { timeout: 2500 })
      } catch { return selectCommentPage(await page.evaluate(inspectPage, job), job, true) }
    }
}

function browserBinary() {
  if (process.env.CREATOR_DESK_EGO_BROWSER) return process.env.CREATOR_DESK_EGO_BROWSER
  if (process.platform !== 'win32') return 'ego-browser'
  const active = join(homedir(), '.local/share/ego/active_version_dir/ego-browser.exe')
  return existsSync(active) ? active : 'ego-browser.exe'
}

export async function readComments(input) {
  const job = validateCommentJob(input)
  const dir = await mkdtemp(join(tmpdir(), 'creator-work-comments-'))
  try {
    const path = join(dir, 'input.json'), worker = new URL(import.meta.url)
    await writeFile(path, JSON.stringify(job), { flag: 'wx', mode: 0o600 })
    worker.searchParams.set('input', path)
    let output
    try {
      output = await execute(browserBinary(), ['nodejs','-e',`await import('${worker.href.replaceAll("'", '%27')}')`],
        { windowsHide: true, timeout: 180000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' })
    } catch (e) { throw Error(e.code === 'ENOENT' ? '找不到 ego-browser，请检查安装路径。' : `ego-browser 读取失败（${e.killed ? '超时' : e.code || '进程异常'}）。`) }
    const lines = [output.stdout, output.stderr].flatMap(s => s.split(/\r?\n/)).filter(s => s.startsWith(marker))
    if (lines.length !== 1) throw Error('ego-browser 未返回唯一的评论读取结果。')
    const response = JSON.parse(lines[0].slice(marker.length))
    if (response.error) throw Error(response.error)
    return response.result
  } finally { await rm(dir, { recursive: true, force: true }) }
}

const inputPath = new URL(import.meta.url).searchParams.get('input')
if (inputPath) {
  try { console.log(marker + JSON.stringify({ result: await browse(JSON.parse(await readFile(inputPath, 'utf8'))) })) }
  catch (e) { console.log(marker + JSON.stringify({ error: e.message })) }
}
