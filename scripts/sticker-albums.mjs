const origin = 'https://sticker.weixin.qq.com'
const managePrefix = origin + '/cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid='

export function verifiedManageUrl(value) {
  if (typeof value !== 'string' || !value.startsWith(managePrefix)) return null
  const id = value.slice(managePrefix.length)
  return /^stiker_[A-Za-z0-9]+$/.test(id) ? value : null
}

const profilePath = '/cgi-bin/mmemoticonwebnode-bin/pages/profile/account'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

export class ReaderError extends Error {}
export function fail(reason) { throw new ReaderError(reason) }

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
export function readAlbumView({ origin, openDetail }) {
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
    if (openDetail) return false
    const names = [...(table?.querySelectorAll('tbody .emotion_box_body_info') || [])].filter(shown).map(text)
    return { selectAlbum: path(labels[0]), previous: JSON.stringify(names) }
  }
  const body = box.querySelector('.opus_list_box_body')
  if (!body || body.querySelector('[aria-busy="true"]') || [...body.querySelectorAll('.loading,.weui-desktop-loading')].some(shown)) return null
  const empty = /^(?:暂无(?:专辑|作品|数据|记录)|还没有(?:专辑|作品))[。！!]?$/u
  if (!table && !empty.test(text(body))) return null
  const albums = []
  const detailLinks = []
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
    const actionsAt = index(['操作'])
    const downloadsAt = index(['下载次数', '累计下载'])
    const sendsAt = index(['发送次数', '累计发送'])
    const count = cell => {
      const raw = text(cell)
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw)) return null
      const n = Number(raw.replaceAll(',', ''))
      return Number.isSafeInteger(n) ? n : null
    }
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
      if (statusText === '审核通过') status = 'approved'
      const actions = cells[actionsAt]
      const links = [...(actions?.querySelectorAll('a') || [])].filter(el => shown(el) && text(el) === '详情' && !el.closest('form,button'))
      const link = links.length === 1 ? links[0] : null
      const href = link?.getAttribute('href')
      const canOpen = !!link && (!href || href === 'javascript:;') && status === 'approved'
      if (canOpen && name === openDetail) detailLinks.push(link)
      const absolute = href?.startsWith('/') ? origin + href : href
      const manageUrl = absolute?.startsWith(origin + '/') && absolute === link.href ? absolute : null
      const lastUpdated = /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/.test(updated) ? updated : null
      albums.push({ name, status, lastUpdated, manageUrl, canOpen, metrics: { 累计下载: count(cells[downloadsAt]), 累计发送: count(cells[sendsAt]) } })
    }
  }
  if (openDetail) {
    if (detailLinks.length !== 1 || albums.filter(row => row.name === openDetail).length !== 1) return false
    detailLinks[0].click()
    return true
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

async function firstAlbumPage(page) {
  await page.goto(origin + '/')
  let state = await observe(page, readAlbumView, { origin }, 'album_table_unverified')
  if (state.selectAlbum) {
    const previous = state.previous
    await page.click(state.selectAlbum, { label: '查看我的专辑列表' })
    state = await observe(page, readAlbumView, { origin }, 'album_filter_unverified', item => item?.albums?.length && JSON.stringify(item.albums.map(album => album.name)) !== previous)
  }
  return state
}

async function nextAlbumPage(page, state) {
  const signature = JSON.stringify(state.albums)
  await page.click(state.next, { label: '读取下一页专辑' })
  return observe(page, readAlbumView, { origin }, 'pagination_stalled', item => item?.albums?.length && JSON.stringify(item.albums) !== signature && (state.pageNumber === null || item.pageNumber !== state.pageNumber))
}

export function approvedDetailUrl({ name, managePrefix }) {
  if (!location.href.startsWith(managePrefix)) return null
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const named = (root, selector, label) => [...root.querySelectorAll(selector)].filter(el => visible(el) && el.innerText.trim() === label)
  const sections = named(document, 'h1,[role="heading"][aria-level="1"]', '表情专辑')
  if (sections.length !== 1) return null
  const titles = named(sections[0].parentElement, 'h2,[role="heading"][aria-level="2"]', name)
  if (titles.length !== 1) return null
  const group = titles[0].parentElement
  if (!named(group, 'span,div,p', '审核通过').some(el => !el.contains(titles[0]) && !titles[0].contains(el))) return null
  const card = group.parentElement?.parentElement
  return card && named(card, '.sticker_detail_overview_foot button', '上架').length === 1 ? location.href : null
}

async function resolveDetails(page, albums, candidates, lastPage, deadline) {
  let currentPage = lastPage
  for (const { album, pageIndex } of candidates) {
    if (Date.now() >= deadline) break
    if (albums.filter(row => row.name === album.name).length !== 1) continue
    try {
      if (currentPage !== pageIndex) {
        let state = await firstAlbumPage(page)
        for (let i = 0; i < pageIndex && state.more === 'next' && Date.now() < deadline; i++) state = await nextAlbumPage(page, state)
      }
      currentPage = null
      if (Date.now() >= deadline || await page.evaluate(readAlbumView, { origin, openDetail: album.name }) !== true) continue
      const until = Math.min(deadline, Date.now() + 12000)
      do {
        album.manageUrl = verifiedManageUrl(await page.evaluate(approvedDetailUrl, { name: album.name, managePrefix }))
        if (album.manageUrl) break
        await pause(150)
      } while (Date.now() < until)
    } catch { /* The verified list row is sufficient for status sync. */ }
  }
}

async function readAlbums(page, manageLinks, deadline) {
  let state = await firstAlbumPage(page)
  const albums = [], candidates = []
  const seen = new Set()
  let reason = null
  for (let i = 0; i < 100; i++) {
    const signature = JSON.stringify(state.albums)
    if (seen.has(signature)) { reason = 'pagination_repeated'; break }
    seen.add(signature)
    for (const { canOpen, manageUrl, ...row } of state.albums) {
      const album = { ...row, manageUrl: verifiedManageUrl(manageUrl) }
      albums.push(album)
      if (manageLinks && canOpen) candidates.push({ album, pageIndex: i })
    }
    if (state.pageNumber !== null && state.pageNumber !== i + 1) { reason = 'pagination_unverified'; break }
    if (state.skipped) reason = 'unreadable_rows'
    if (state.more === 'end') break
    if (state.more !== 'next') { reason = 'pagination_unverified'; break }
    if (i === 99) { reason = 'page_limit'; break }
    try {
      state = await nextAlbumPage(page, state)
    } catch (e) {
      if (!(e instanceof ReaderError) || e.message !== 'pagination_stalled') throw e
      reason = e.message
      break
    }
  }
  if (!reason && candidates.length) await resolveDetails(page, albums, candidates, seen.size - 1, deadline)
  return { complete: reason === null, albums, reason }
}

export async function readVerifiedAlbums(page, expected, { manageLinks = false } = {}) {
  const detailDeadline = Date.now() + 60000
  const account = await readAccount(page)
  if (expected && account !== expected) fail('account_mismatch')
  const result = await readAlbums(page, manageLinks, detailDeadline)
  if (await readAccount(page) !== account) fail('account_changed')
  return { account, ...result }
}

export async function readStickerTraffic(page, { account: expected }) {
  const { account, complete, reason, albums } = await readVerifiedAlbums(page, expected)
  const rows = albums.filter(album => album.status === 'listed').map(({ name, metrics }) => ({ title: name, metrics }))
  return { account, complete, reason, rows }
}
