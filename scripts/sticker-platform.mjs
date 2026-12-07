/*
 * WeChat sticker album status reader. Run via ego-browser nodejs -e "await import('<file URL>?mode=sync')".
 * Build the module URL with pathToFileURL and URL.searchParams. Supported query parameters:
 *   mode=sync|probe (default probe). Only sync may hand the space to the user for login.
 *   taskSpaceId=<positive integer>&pageLabel=p1 together, only in sync, after the user confirms login.
 *   account=<optional expected artist display name>. Pass the same account on resume.
 * Parse the single output line beginning STICKER_PLATFORM_JSON= as JSON after that prefix (stdout or stderr).
 *   {status:'ok',account:string,complete:boolean,albums:[{name:string,status:'listed'|'queued'|'review'|'unknown',lastUpdated:string|null}],reason:string|null}
 *   {status:'awaiting_login',taskSpaceId:number,pageLabel:'p1'} | {status:'login_required'}
 *   {status:'error',reason:string}
 * account is the platform's 艺术家主页信息 → 名称. Compare it before applying a result when no expected account was passed.
 * Dates preserve displayed precision. Unknown statuses must not overwrite a known local status.
 * A partial result contains observed rows only. Never infer removals from it. Errors have no albums.
 */
const origin = 'https://sticker.weixin.qq.com'
const profilePath = '/cgi-bin/mmemoticonwebnode-bin/pages/profile/account'
const spacePrefix = '微信表情专辑同步 '
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

class ReaderError extends Error {}
function fail(reason) { throw new ReaderError(reason) }

function options() {
  const query = new URL(import.meta.url).searchParams
  for (const key of query.keys()) {
    if (!['mode', 'taskSpaceId', 'pageLabel', 'account'].includes(key) || query.getAll(key).length !== 1) fail('invalid_params')
  }
  const mode = query.get('mode') ?? 'probe'
  const id = query.get('taskSpaceId')
  if (!['sync', 'probe'].includes(mode) || (id !== null) !== query.has('pageLabel')) fail('invalid_params')
  if (id !== null && (mode !== 'sync' || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || query.get('pageLabel') !== 'p1')) fail('invalid_params')
  const account = query.get('account')?.trim()
  if (query.has('account') && (!account || account.length > 128)) fail('invalid_params')
  return { mode, id: Number(id), account }
}

async function openSpace(id) {
  if (!id) return taskSpace(spacePrefix + crypto.randomUUID())
  const entry = (await listTaskSpaces()).find(item => item.id === id)
  if (!entry || !entry.name.startsWith(spacePrefix) || entry.ownership !== 'agentDelegatedToUser') fail('invalid_resume')
  return takeOverTaskSpace(id)
}

// A signed-in profile can briefly render a login card while hydrating. Check for
// a challenge only after the requested view has had time to load.
async function loginVisible(page) {
  return page.evaluate(() => {
    if (!['https://sticker.weixin.qq.com', 'https://open.weixin.qq.com', 'https://mp.weixin.qq.com'].includes(location.origin)) return false
    const text = document.body?.innerText || ''
    return /扫码登录|扫码登陆|扫描二维码.{0,12}登录|使用微信.{0,8}扫一扫|微信扫码|账号密码登录|帐号密码登录|登录微信表情开放平台|安全验证|请.{0,4}登录/.test(text) ||
      [...document.querySelectorAll('button,a,input[type="submit"]')].some(el => el.getClientRects().length && /^(登录|登陆)$/.test((el.innerText || el.value || '').trim())) ||
      [...document.querySelectorAll('iframe')].some(el => el.getClientRects().length && /^https:\/\/open\.weixin\.qq\.com\/connect\/qrconnect\b/.test(el.src))
  })
}

async function observe(page, read, arg, reason, ready = Boolean) {
  const deadline = Date.now() + 12000
  do {
    const value = await page.evaluate(read, arg)
    if (ready(value)) return value
    await pause(300)
  } while (Date.now() < deadline)
  if (await loginVisible(page)) fail('login_required')
  fail(reason)
}

async function readAccount(page) {
  await page.goto(origin + profilePath)
  return observe(page, ({ origin, profilePath }) => {
    if (location.origin !== origin || location.pathname !== profilePath) return null
    const panes = [...document.querySelectorAll('.pane')].filter(pane =>
      pane.querySelector(':scope > .label')?.innerText.trim() === '名称' &&
      [...pane.parentElement.querySelectorAll(':scope > :first-child *')].some(el => el.innerText.trim() === '艺术家主页信息'))
    if (panes.length !== 1) return null
    const content = panes[0].querySelector(':scope > .content')
    const name = content?.getClientRects().length && content.innerText.trim()
    return name && name.length <= 128 && !/https?:\/\/|[\r\n]|^[-—]+$/.test(name) ? name : null
  }, { origin, profilePath }, 'account_unverified')
}

// This function runs in the page. Keep every lookup for album fields and pager
// controls inside the box headed 我的作品. The adjacent 表情形象 uses similar markup.
function readAlbumView(origin) {
  if (location.origin !== origin) return null
  const shown = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const text = el => el?.innerText?.trim() || ''
  const boxes = [...document.querySelectorAll('.opus_list_box')].filter(box => {
    const title = box.querySelector('.opus_list_box_head_title')
    return title && [...title.childNodes].some(n => n.nodeType === 3 && n.textContent.trim() === '我的作品')
  })
  if (boxes.length !== 1 || !shown(boxes[0])) return null
  const box = boxes[0]
  const labels = [...box.querySelectorAll('.opus_list_box_head label')].filter(label => shown(label) && text(label) === '专辑')
  if (labels.length !== 1) return null
  const radio = labels[0].querySelector('input[type="radio"]')
  if (!radio) return null
  const tables = [...box.querySelectorAll('.opus_list_box_body table')].filter(shown)
  const table = tables.length === 1 ? tables[0] : null
  // A selector for an observed node, including ancestors, so a second pager
  // or another section's identically named control cannot receive the click.
  const path = el => {
    const parts = []
    while (el?.parentElement) {
      const i = Array.prototype.indexOf.call(el.parentElement.children, el) + 1
      parts.unshift(`${el.localName}:nth-child(${i})`)
      el = el.parentElement
    }
    return 'html > ' + parts.join(' > ')
  }
  if (!radio.checked) {
    const names = [...(table?.querySelectorAll('tbody .emotion_box_body_info') || [])].filter(shown).map(text)
    return { selectAlbum: path(labels[0]), previous: JSON.stringify(names) }
  }
  const body = box.querySelector('.opus_list_box_body')
  if (!body || body.querySelector('[aria-busy="true"]') || [...body.querySelectorAll('.loading,.weui-desktop-loading')].some(shown)) return null
  const empty = /^(?:暂无(?:专辑|作品|数据|记录)|还没有(?:专辑|作品))[。！!]?$/u
  if (!table && !empty.test(text(body))) return null
  const albums = []
  let skipped = false
  if (table) {
    // The live site renders <th> directly inside <thead>, without a <tr>.
    const headers = [...table.querySelectorAll('thead th,thead td')].map(text)
    const index = values => {
      const matches = headers.flatMap((h, i) => values.includes(h) ? [i] : [])
      return matches.length === 1 ? matches[0] : -1
    }
    const nameAt = index(['作品', '作品名称', '专辑名称'])
    const statusAt = index(['状态', '作品状态'])
    const dateAt = index(['最后更新', '最后更新时间', '更新时间'])
    if ([nameAt, statusAt, dateAt].includes(-1)) return null
    const rows = [...table.querySelectorAll('tbody > tr')].filter(shown)
    if (!rows.length && !empty.test(text(table.tBodies[0]))) return null
    for (const row of rows) {
      if (rows.length === 1 && empty.test(text(row))) continue
      const cells = row.cells
      const name = text(cells[nameAt]?.querySelector('.emotion_box_body_info') || cells[nameAt])
      const statusText = text(cells[statusAt]), updated = text(cells[dateAt])
      if (cells.length !== headers.length || !name || name.length > 256 || /https?:\/\/|[\r\n]/.test(name)) {
        skipped = true
        continue
      }
      let status = 'unknown'
      if (statusText === '已上架') status = 'listed'
      if (/^(待审核|等待审核|已提交待审核|排队审核中)$/.test(statusText)) status = 'queued'
      if (/^(审核中|正在审核|审核进行中)$/.test(statusText)) status = 'review'
      const lastUpdated = /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(updated) ? updated : null
      albums.push({ name, status, lastUpdated })
    }
  }
  const foot = box.querySelector('.opus_list_box_foot')
  // The home template initially shows 暂无作品. Vue mounts the footer only
  // after the album request resolves, even when it does not need a pager.
  if (!foot && !albums.length) return null
  const pagerSelector = '.pagination,.pager,.weui-desktop-pagination,[role="navigation"][aria-label*="分页"],[class*="pagination"]'
  const pagers = [...box.querySelectorAll(pagerSelector)].filter(shown)
  const controls = [...new Set([foot, ...pagers].filter(Boolean).flatMap(el => [...el.querySelectorAll('button,a,[role="button"],input[type="button"]')]))].filter(shown)
  const nextButtons = controls.filter(el => {
    if (el.matches('[rel="last"],button[type="submit"],button:not([type])[form]') || el.closest('form')) return false
    const labels = [text(el), el.value, el.title, el.getAttribute('aria-label')]
    if (labels.some(s => /末页|尾页|最后一页|last page/i.test(s || ''))) return false
    return labels.some(s => /^(下一页|下页|Next(?: page)?|›|>)$/i.test(s || '')) ||
      el.matches('[rel="next"],.page_next,.btn_next,.pagination-next,.weui-desktop-pagination__nav-btn__next')
  })
  const next = nextButtons.length === 1 ? nextButtons[0] : null
  const disabled = next?.closest('[disabled],[aria-disabled="true"],.disabled,.is-disabled,[class$="_disabled"],[class$="-disabled"]')
  const footerText = text(foot)
  const fraction = footerText.match(/(?:^|\s)(\d+)\s*\/\s*(\d+)(?:\s|$)/)
  const outsidePager = [...document.querySelectorAll(pagerSelector)].some(el => shown(el) && !el.closest('.opus_list_box'))
  let more = 'unknown'
  if (next && !disabled) more = 'next'
  else if (next && disabled && (!fraction || +fraction[1] === +fraction[2])) more = 'end'
  else if (!nextButtons.length && foot && !pagers.length && !controls.length && !footerText && !outsidePager) more = 'end'
  else if (!nextButtons.length && fraction && +fraction[1] === +fraction[2]) more = 'end'
  const pageNumber = fraction ? Number(fraction[1]) : null
  return { albums, skipped, more, pageNumber, next: more === 'next' ? path(next) : null }
}

async function readAlbums(page) {
  await page.goto(origin + '/')
  let state = await observe(page, readAlbumView, origin, 'album_table_unverified')
  if (state.selectAlbum) {
    const previous = state.previous
    await page.click(state.selectAlbum, { label: '查看我的专辑列表' })
    state = await observe(page, readAlbumView, origin, 'album_filter_unverified', item => item?.albums?.length && JSON.stringify(item.albums.map(album => album.name)) !== previous)
  }
  const albums = []
  const seen = new Set()
  let reason = null
  for (let i = 0; i < 100; i++) {
    const signature = JSON.stringify(state.albums)
    if (seen.has(signature)) { reason = 'pagination_repeated'; break }
    seen.add(signature)
    albums.push(...state.albums)
    if (state.pageNumber !== null && state.pageNumber !== i + 1) { reason = 'pagination_unverified'; break }
    if (state.skipped) reason = 'unreadable_rows'
    if (state.more === 'end') break
    if (state.more !== 'next') { reason = 'pagination_unverified'; break }
    if (i === 99) { reason = 'page_limit'; break }
    await page.click(state.next, { label: '读取下一页专辑' })
    try {
      const previousPage = state.pageNumber
      state = await observe(page, readAlbumView, origin, 'pagination_stalled', item => item?.albums?.length && JSON.stringify(item.albums) !== signature && (previousPage === null || item.pageNumber !== previousPage))
    } catch (e) {
      if (!(e instanceof ReaderError) || e.message !== 'pagination_stalled') throw e
      reason = e.message
      break
    }
  }
  return { complete: reason === null, albums, reason }
}

async function run() {
  const { mode, id, account: expected } = options()
  const space = await openSpace(id)
  let handedOff = false
  try {
    const page = space.page('p1')
    if (id && !(await space.pages()).some(p => p.label === 'p1')) fail('resume_page_missing')
    const account = await readAccount(page)
    if (expected && account !== expected) fail('account_mismatch')
    const result = await readAlbums(page)
    if (await readAccount(page) !== account) fail('account_changed')
    return { status: 'ok', account, ...result }
  } catch (e) {
    if (!(e instanceof ReaderError) || e.message !== 'login_required') throw e
    if (mode === 'probe') return { status: 'login_required' }
    await space.handOff()
    handedOff = true
    return { status: 'awaiting_login', taskSpaceId: space.spaceId, pageLabel: 'p1' }
  } finally {
    if (!handedOff) await space.finish({ keep: [] })
  }
}

let result
try { result = await run() }
catch (e) { result = { status: 'error', reason: e instanceof ReaderError ? e.message : 'browser_error' } }
console.log('STICKER_PLATFORM_JSON=' + JSON.stringify(result))
