// Read only authenticated creator surfaces. All browser observations are scoped to the
// expected origin and route. Never navigate to a URL supplied by a work or its caption.
// Selectors were checked against the local 麦田 847a8fc8 src_metrics.mjs,
// the desk's channels_receipt.mjs, and the logged-in management pages.
const sites = {
  channels: ['https://channels.weixin.qq.com', '/platform'],
  wechat: ['https://mp.weixin.qq.com', '/'],
  youtube: ['https://studio.youtube.com', '/'],
  kuaishou: ['https://cp.kuaishou.com', '/'],
  zhihu: ['https://www.zhihu.com', '/creator'],
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const fail = message => { throw new Error(message) }

async function loginVisible(page, platform) {
  return page.evaluate(({ origin, platform }) => {
    if (platform === 'youtube' && location.origin === 'https://accounts.google.com') return true
    if (platform === 'kuaishou' && ['https://passport.kuaishou.com','https://id.kuaishou.com'].includes(location.origin)) return true
    if (location.origin !== origin) return false
    return /\/(?:signin|login|passport)(?:\/|$)/i.test(location.pathname) ||
      /(?:^|\n)(?:立即登录|登录视频号助手|验证码登录密码登录|账号登录|帐号登录|扫码登录|微信公众平台登录|微信扫一扫，选择公众平台账号登录|使用微信扫码登录)(?:\s|$)/u.test(document.body?.innerText || '') ||
      [...document.querySelectorAll('iframe')].some(el => el.getClientRects().length && /^https:\/\/open\.weixin\.qq\.com\/connect\/qrconnect\b/.test(el.src))
  }, { origin: sites[platform][0], platform })
}

async function observe(page, platform, fn, arg, reason) {
  const until = Date.now() + 9000
  do {
    const result = await page.evaluate(fn, arg)
    if (result) return result
    await pause(275)
  } while (Date.now() < until)
  fail(await loginVisible(page, platform) ? 'login_required' : reason)
}

function readIdentity({ platform, origin }) {
  if (location.origin !== origin) return null
  const visible = e => e?.getClientRects().length && getComputedStyle(e).visibility !== 'hidden'
  const unique = selector => {
    const hits = [...document.querySelectorAll(selector)].filter(visible)
    return hits.length === 1 ? hits[0] : null
  }
  const path = location.pathname.replace(/\/$/, '')
  let node, key
  if (platform === 'channels' && path === '/platform') {
    node = unique('.finder-info-container h2.finder-nickname')
    key = node?.closest('.finder-info-container').querySelector('.finder-uniq-id-wrap')?.innerText.match(/^\s*视频号\s*ID\s*[:：]\s*(\S+)\s*$/u)?.[1]
  } else if (platform === 'wechat' && /^\/cgi-bin\/(?:home|appmsgpublish)$/.test(path)) {
    node = unique('.mp_account_box .acount_box-nickname'); key = node?.innerText
  } else if (platform === 'youtube') {
    key = path.match(/^\/channel\/(UC[\w-]{22})(?:\/|$)/)?.[1]
    node = unique('ytcp-navigation-drawer #entity-name')
  } else if (platform === 'kuaishou' && (path === '' || /^\/(profile|article|analysis)(\/|$)/.test(path))) {
    node = unique('header .user-name,header .user-nickname,.user-info .user-name,.user-info .nickname,.account-info .account-name'); key = node?.innerText
    if (!node && path === '/profile') {
      const profiles = new Map()
      for (const el of document.querySelectorAll('*')) {
        const data = el.__vue__?.$data?.personalInfo
        const name = data?.userName || data?.nickname, id = data?.userId
        if (typeof name !== 'string' || !name.trim() || !el.innerText?.split('\n').some(line=>line.trim()===name.trim())) continue
        if (typeof id === 'string' || Number.isSafeInteger(id)) profiles.set(String(id),name.trim())
      }
      if (profiles.size===1) { const [[id,name]]=profiles; return {name,key:id} }
    }
  } else if (platform === 'zhihu' && /^\/creator(?:\/|$)/.test(path)) {
    const profile = unique('header a[href*="/people/"]:has(img),.CreatorHomePersonalProfile a[href*="/people/"]:has(img)')
    if (profile) {
      const url = new URL(profile.href)
      if (url.origin === origin && /^\/people\/[\w%-]+\/?$/.test(url.pathname)) {
        const name = profile.querySelector('img')?.alt?.trim() || profile.innerText.trim()
        if (name && !/^(?:头像|Avatar)$/i.test(name)) return { name, key: url.pathname }
      }
    }
    node = unique('.CreatorHomePersonalProfile-name,.CreatorHomePersonalProfile-userName'); key = node?.innerText
  }
  const name = node?.innerText?.trim()
  return name && key && !/[\r\n]/.test(name) && name.length <= 128 ? { name, key: key.trim() } : null
}

// Only return exact counts. Abbreviated values and placeholders remain unavailable.
function count(value) {
  const s = String(value ?? '').trim()
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s)) return null
  const n = Number(s.replaceAll(',', ''))
  return Number.isSafeInteger(n) ? n : null
}

// A percentage is already in percentage points on the creator surface.
function percent(value) {
  const match = /^(\d+(?:\.\d+)?)\s*[%％]$/u.exec(String(value ?? '').trim())
  const n = match && Number(match[1])
  return n !== null && n <= 100 ? n : null
}

function readList({ platform, origin, path, after, expectedNumber }) {
  if (location.origin !== origin || location.pathname !== path) return null
  const visible = e => e?.getClientRects().length && e.ownerDocument.defaultView.getComputedStyle(e).visibility !== 'hidden'
  const nodes = (parent, selector) => [...parent.querySelectorAll(selector)].filter(visible)
  const text = e => e?.innerText?.trim() || ''
  const exactDate = s => s.match(/^(\d{4})[-年](\d{1,2})[-月](\d{1,2})日?(?:\s+(\d{2}:\d{2}))?$/)?.slice(1)
  const metricNames = /^(?:阅读人数|点赞人数|分享人数|推荐人数|留言条数|划线人数|转发人数|播放量|播放次数|观看次数|点赞数|评论数|分享数|收藏数|阅读量|赞同数|喜欢数)$/
  const rows = []
  let scope = document, total = null, end = false, next = null, number = null, unreadable = false
  if (platform === 'channels') {
    // Wujie renders the active list in a shadow host. Its same-origin backing
    // iframe has no layout rectangle even when its document is visible there.
    const roots = nodes(document,'wujie-app').map(el=>el.shadowRoot).filter(root=>root?.querySelector('.post-list-body'))
    const frames = [...document.querySelectorAll('iframe')].map(f => f.contentDocument).filter(d => d?.location.origin === origin && d.location.pathname === '/micro/content/post/list')
    if (roots.length > 1 || frames.length > 1) return null
    scope = roots[0] || frames[0] || document
    const tab = nodes(scope, '.weui-desktop-tab__nav_current').find(e => /^视频\s*\(\d+\)$/.test(text(e)))
    if (!tab) return null
    total = Number(text(tab).match(/\d+/)[0])
    for (const row of nodes(scope, '.post-list-body .post-feed-item')) {
      const body = text(row.querySelector('.center-info .post-title'))
      const metrics = {}
      for (const item of nodes(row, '.post-data .data-item')) {
        let label = null
        if (item.querySelector('.weui-icon-outlined-eyes-on')) label = '播放次数'
        if (item.querySelector('.weui-icon-outlined-like')) label = '点赞数'
        if (item.querySelector('use')?.getAttribute('xlink:href') === '#icon-thumb') label = '推荐数'
        if (item.querySelector('.weui-icon-outlined-comment')) label = '评论数'
        if (item.querySelector('use')?.getAttribute('xlink:href') === '#icon-share') label = '分享数'
        if (label) metrics[label] = text(item.querySelector('.count'))
      }
      const date = exactDate(text(row.querySelector('.time-label')))
      const publishedAt = date && `${date[0]}-${date[1].padStart(2,'0')}-${date[2].padStart(2,'0')}${date[3] ? ' '+date[3] : ''}`
      rows.push({ title:body, body, metrics, publishedAt })
    }
    if (!rows.length && (total || !/暂无视频|暂无内容|暂无数据/.test((scope.body || scope.host)?.innerText || ''))) return null
  } else if (platform === 'wechat') {
    for (const card of nodes(scope, '.publish_hover_content')) {
      const records = nodes(card, '.weui-desktop-mass-media').filter(e => !e.parentElement.closest('.weui-desktop-mass-media'))
      if (!records.length) unreadable = true
      for (const row of records) {
        if (row.matches('.weui-desktop-mass-media_del')) continue
        if (text(card.querySelector('.weui-desktop-mass__status_text')) !== '已发表') { unreadable=true; continue }
        const titles = nodes(row, 'a.weui-desktop-mass-appmsg__title')
        if (titles.length !== 1) { unreadable = true; continue }
        const titleNode = titles[0], metrics = {}
        for (const item of nodes(row, '.weui-desktop-mass-media__data-list .weui-desktop-tooltip__wrp')) {
          const label = item.querySelector('.weui-desktop-tooltip')?.textContent?.trim()
          if (metricNames.test(label)) {
            metrics[label] = Object.hasOwn(metrics, label) ? null : text(item.querySelector('.weui-desktop-mass-media__data__inner'))
          }
        }
        const ids = new Set()
        for (const anchor of nodes(row, 'a[href*="appmsg_id="]')) {
          const link = new URL(anchor.href)
          if (link.origin !== origin || link.pathname !== '/cgi-bin/mpunderline' || link.username || link.password) continue
          const msg = link.searchParams.getAll('appmsg_id'), index = link.searchParams.getAll('item_idx')
          if (msg.length === 1 && index.length === 1 && /^[1-9]\d{0,19}$/.test(msg[0]) && /^[1-9]\d{0,2}$/.test(index[0])) ids.add(`${msg[0]}:${index[0]}`)
          else ids.add('')
        }
        if (ids.size > 1 || ids.has('')) { unreadable = true; continue }
        const type = row.dataset?.contentType
        rows.push({ ...(ids.size && { id: [...ids][0] }), ...(['video','image_set','article'].includes(type) && { contentType: type }),
          title: text(titleNode.querySelector(':scope > span:first-child') || titleNode), url:titleNode.href, metrics })
      }
    }
    if (!rows.length && !/暂无发表记录/.test(document.body.innerText)) return null
  } else if (platform === 'youtube') {
    const section = nodes(scope, 'ytcp-video-section-content')[0]
    if (!section) return null
    for (const row of nodes(section, 'ytcp-video-row')) {
      const title = row.querySelector('#video-title')
      const editLinks = [...row.querySelectorAll('a[href]')].map(a=>new URL(a.href)).filter(u=>u.origin===origin)
      const ids = new Set(editLinks.map(u=>u.pathname.match(/^\/video\/([\w-]{11})\/edit$/)?.[1]).filter(Boolean))
      if (ids.size !== 1 || !text(title)) { unreadable = true; continue }
      if (/草稿|定时发布|Draft|Scheduled/i.test(text(row.querySelector('.tablecell-visibility')))) continue
      const [id] = ids
      const likeCell = nodes(row, '.tablecell-likes')
      const lines = likeCell.length === 1 ? text(likeCell[0]).split(/\r?\n/).map(s => s.trim()) : []
      const likes = lines.map(s => s.match(/^([\d,]+)\s*(?:次赞|个赞|likes?)$/i)?.[1]).filter(Boolean)
      const ratios = lines.filter(s => /^\d+(?:\.\d+)?\s*[%％]$/u.test(s))
      const metrics = { 观看次数: text(row.querySelector('.tablecell-views')), 评论数: text(row.querySelector('.tablecell-comments')),
        点赞数: likes.length === 1 ? likes[0] : null }
      if (likeCell.length === 1) metrics.点赞比 = ratios.length === 1 ? ratios[0] : null
      rows.push({ id, title:text(title), url:`https://www.youtube.com/watch?v=${id}`, metrics })
    }
    const empty = !rows.length && /^(没有可显示的内容|你的直播会显示在此处|No content available|No videos found|Your live streams will appear here)\.?$/i.test(text(section.querySelector('.no-content-header')))
    if (!rows.length && !empty) return null
    end = empty
    const pager = nodes(document, 'ytcp-table-footer #navigate-after,ytcp-table-footer #next-page')[0]
    if (pager?.hasAttribute('disabled') || pager?.getAttribute('aria-disabled') === 'true') end = true
    else if (pager) next = `ytcp-table-footer #${pager.id}`
  } else {
    // Creator managers can render a semantic table. Associate each metric with its
    // header, and accept only published-content titles from a work cell or permalink.
    const tables = nodes(scope, 'table').filter(t => nodes(t, 'thead th').some(h => metricNames.test(text(h))))
    if (tables.length !== 1) return null
    const table = tables[0], labels = nodes(table, 'thead th').map(text)
    const titleAt = labels.findIndex(s => /^(作品|作品名称|作品信息|视频|视频名称|内容|标题|内容标题)$/.test(s))
    if (titleAt < 0) return null
    for (const tr of nodes(table, 'tbody tr')) {
      if (tr.cells.length !== labels.length) { if (!/^(暂无数据|暂无作品)$/.test(text(tr))) unreadable = true; continue }
      const cell = tr.cells[titleAt], anchor = cell.querySelector('a[href]')
      const title = text(anchor || cell.querySelector('[class*="title" i]') || cell)
      const metrics = Object.fromEntries(labels.flatMap((label,i) => metricNames.test(label) ? [[label,text(tr.cells[i])]] : []))
      rows.push({title, url:anchor?.href, metrics})
    }
    if (!rows.length && !/暂无数据|暂无作品/.test(text(table))) return null
  }
  const pagers = nodes(scope, '.weui-desktop-pagination,.ant-pagination,.el-pagination')
  if (pagers.length === 1) {
    const pager = pagers[0], active = nodes(pager, '.weui-desktop-pagination__num_current,.ant-pagination-item-active,.number.is-active')[0]
    number = /^\d+$/.test(text(active)) ? Number(text(active)) : null
    const buttons = nodes(pager, 'a,button,li.ant-pagination-next').filter(e => text(e)==='下一页' || e.matches('.btn-next,li.ant-pagination-next'))
    if (buttons.length===1 && !buttons[0].closest('[disabled],[aria-disabled="true"],.ant-pagination-disabled,.disabled')) {
      const b = buttons[0]
      if (platform === 'wechat' || platform === 'channels') next = '.weui-desktop-pagination__nav > a:text-is("下一页")'
      else if (b.matches('.btn-next,li.ant-pagination-next')) next = b.matches('.btn-next') ? '.el-pagination .btn-next' : '.ant-pagination li.ant-pagination-next'
    } else if (number !== null && (buttons.length===1 || (active && !active.nextElementSibling && !buttons.length))) end = true
  }
  const fingerprint = JSON.stringify(rows.map(r=>[r.id,r.title,r.url]))
  if (fingerprint === after || (number !== null && number !== expectedNumber)) return null
  return {rows,next,number,total,end,unreadable,fingerprint}
}

async function readPages(page, platform, path) {
  const origin = sites[platform][0], rows = [], seen = new Set()
  let after = null, previous = null, unreadable = false
  for (let n=1; n<=50; n++) {
    let view
    try { view = await observe(page, platform, readList, {origin, platform, path, after, expectedNumber:n}, 'list_unverified') }
    catch (e) { if (e.message === 'list_unverified' && (n>1 || ['kuaishou','zhihu'].includes(platform))) return { rows,complete:false,reason:n>1?'pagination_stalled':'unsupported_list_layout' }; throw e }
    if (seen.has(view.fingerprint) || (view.number !== null && view.number !== n)) break
    seen.add(view.fingerprint)
    if (previous !== null && view.total !== previous) break
    previous = view.total
    rows.push(...view.rows)
    unreadable ||= view.unreadable
    if (view.total !== null ? rows.length === view.total : view.end) return {rows,complete:!unreadable,reason:unreadable?'unreadable_rows':null}
    if (!view.next || n===50) break
    after = view.fingerprint
    await page.click(view.next,{label:'读取下一页作品'})
  }
  return {rows,complete:false,reason:'pagination_unverified'}
}

export async function readOther(page, {platform,account,works}) {
  const [origin,home] = sites[platform]
  const identity = async () => {
    if (platform === 'zhihu') {
      const user = await page.evaluate(async () => {
        if (location.origin !== 'https://www.zhihu.com' || !/^\/creator(?:\/|$)/.test(location.pathname)) return null
        try {
          const res = await fetch('/api/v4/me',{credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(3000)})
          if (!res.ok) return null
          const me = await res.json()
          return typeof me.name==='string' && typeof me.id==='string' && /^[a-f0-9]{32}$/i.test(me.id) ? {name:me.name,key:me.id} : null
        } catch { return null }
      })
      if (user) return user
    }
    return observe(page,platform,readIdentity,{origin,platform},'account_unverified')
  }
  await page.goto(origin + home)
  const first = await identity()
  if (first.name !== account) fail('account_mismatch')
  const verifyFinal = async result => {
    await page.goto(origin + home)
    const last = await identity()
    if (last.name !== first.name || last.key !== first.key) fail('account_changed')
    const nativeIdentity = ['channels', 'youtube'].includes(platform) || first.key !== first.name
    return { ...result, account: first.name, ...(nativeIdentity && { accountId: first.key }) }
  }
  if (platform === 'kuaishou' || platform === 'zhihu') {
    const {readVideoDetails} = await import('./traffic-video-details.mjs')
    const detail = await readVideoDetails(page,{platform,works})
    if (detail && (detail.complete || detail.rows?.length)) return verifyFinal(detail)
  }
  let paths
  if (platform === 'youtube') paths = ['upload','short','live'].map(type=>`/channel/${first.key}/videos/${type}`)
  else if (platform === 'channels') paths = ['/platform/post/list']
  else if (platform === 'wechat') {
    const link = await observe(page, platform, () => {
      const links = [...document.links].filter(a => new URL(a.href).origin === location.origin && new URL(a.href).pathname === '/cgi-bin/appmsgpublish' && /^(全部)?发表记录$/.test(a.innerText.trim()))
      return links.find(a => new URL(a.href).searchParams.get('sub') === 'list')?.href || links[0]?.href
    },null,'publication_list_missing')
    await page.goto(link); paths = ['/cgi-bin/appmsgpublish']
  } else {
    paths = platform === 'kuaishou' ? ['/article/manage/video'] : ['/creator/manage/creation/zvideo']
  }
  const rows = []; let complete = true, reason = null
  for (const path of paths) {
    if (platform !== 'wechat') await page.goto(origin+path)
    if (platform === 'wechat' || platform === 'youtube') {
      const current = await identity()
      if (current.name !== first.name || current.key !== first.key) fail('account_changed')
    }
    const result = await readPages(page,platform,path)
    for (const row of result.rows) {
      const metrics = Object.fromEntries(Object.entries(row.metrics).map(([label, raw]) =>
        [label, platform === 'youtube' && label === '点赞比' ? percent(raw) : count(raw)]))
      rows.push({ ...row, metrics })
    }
    complete &&= result.complete
    reason ||= result.reason
  }
  return verifyFinal({rows,complete,reason})
}
