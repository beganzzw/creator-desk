// Chrome serializes this function without its module scope. Keep every dependency local.
export function readPlatformResult({ origin, platform, contentType, title, account = '', accounts = [], scheduledAt = '', startedAt, explain = false, lookupToday = false } = {}) {
  const sites = {
    wechat: ['mp.weixin.qq.com', /^\/cgi-bin\/(?:home|appmsgpublish|masssendpage|masssend|publish)$/, '.publish_hover_content'],
    xhs: ['creator.xiaohongshu.com', /^\/new\/note-manager$/, '.note-card'],
    channels: ['channels.weixin.qq.com', /^\/(?:platform|micro\/content)\/post\/list$/, '.post-feed-item'],
    douyin: ['creator.douyin.com', /^\/creator-micro\/content\/manage$/, '.video-card,[class*="video-card-"]'],
    bilibili: ['member.bilibili.com', /^\/platform\/upload-manager(?:\/(?:article|video|text|dynamic))?$/, '.article-card,.archive-card'],
  }
  const now = Date.now()
  if (typeof platform !== 'string' || !Object.hasOwn(sites, platform) || location.origin !== origin ||
      !['video', 'image_set', 'article'].includes(contentType) || typeof title !== 'string' || !title.trim() ||
      typeof account !== 'string' || (account !== '' && !account.trim()) || typeof scheduledAt !== 'string' ||
      !Number.isSafeInteger(startedAt) || startedAt < 946684800000 || startedAt > now) return null
  const [host, management, cards] = sites[platform]
  const path = location.pathname.replace(/\/$/, '')
  const resultPage = /^\/(?:[\w-]+\/)*(?:publish|upload|post|submit|masssend|article)[/-](?:success|result)$/.test(path)
  if (origin !== `https://${host}` || !(management.test(path) || resultPage)) return null
  try {
    if (/draft|editor|(?:^|[/?#=&])(?:edit|compose|create)(?:$|[/?#=&])/i.test(decodeURIComponent(location.href.slice(origin.length)))) return null
  } catch { return null }
  const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  const shown = (root, selector) => Array.from(root.querySelectorAll(selector)).filter(visible)
  const roots = [document]
  if (platform === 'channels') {
    for (const app of shown(document, 'wujie-app')) if (app.shadowRoot) roots.push(app.shadowRoot)
    for (const frame of shown(document, 'iframe')) {
      const doc = frame.contentDocument
      if (doc?.location.origin === origin && doc.location.pathname === '/micro/content/post/list') roots.push(doc)
    }
  }
  const all = selector => roots.flatMap(root => shown(root, selector))
  if (all('[contenteditable]:not([contenteditable="false"]),textarea,input[name="title"],input[placeholder*="标题"],input[type="file"],.ProseMirror,.ql-editor,.publish-editor,[role="textbox"]:not(input),.login-qrcode-wrap').length ||
      all('.weui-desktop-tab__nav_current,.tab-item--active,[role="tab"][aria-selected="true"]').some(el => /草稿/.test(el.innerText))) return null

  const result = '[data-publish-result],[data-result-card],.publish-result,.publish-success,.submit-result'
  const containers = `${result},${cards},[data-work-id],[data-platform-work-id],[data-work-item],.work-item,.work-card,.content-item,.work-row,tr,[role="row"]`
  const text = el => el.innerText.trim()
  const attrs = (el, names) => names.split(' ').filter(k => el.hasAttribute(k)).map(k => el.getAttribute(k).trim())
  const field = (el, names, selectors) => [...attrs(el, names), ...shown(el, selectors).map(text)]
  const unique = values => values.length && new Set(values).size === 1 ? values[0] : null
  const titles = '.title,.work-title,.note-card__title,.weui-desktop-mass-appmsg__title,.post-short-title,.short-title,.shortTitle,.article-title,[class*="creator-work-card__title-"],[data-field="title"]'
  const wx = platform === 'wechat' && path === '/cgi-bin/home' && ['video','image_set'].includes(contentType) && all('.publish_hover_content .weui-desktop-mass-media').length > 0
  const clean = value => value.replace(/\u00a0/g, ' ').trim()
  const wxTitle = 'a.weui-desktop-mass-appmsg__title > span:first-child'
  const wxKind = contentType === 'image_set' ? '贴图' : '视频'
  const wxClass = contentType === 'image_set' ? '.weui-desktop-mass-img:not(.weui-desktop-mass-video)' : '.weui-desktop-mass-video:not(.weui-desktop-mass-img)'
  const candidates = wx ? all('.publish_hover_content .weui-desktop-mass-media').filter(item =>
    item.matches(wxClass) && shown(item, wxTitle).some(el => clean(text(el)) === clean(title))) :
    all(containers).filter(row => field(row, 'data-title data-work-title', titles).includes(title.trim()))
  const reject = reason => explain && (platform === 'xhs' || wx) ? { reason } : null
  if (!candidates.length) return reject(wx ? `公众号首页未找到${wxKind}「${title.trim()}」。` : `笔记管理中未找到「${title.trim()}」，请核对平台实际标题。`)
  if (candidates.length !== 1) return reject(wx ? '公众号首页有多条同类型同名内容，无法唯一确认。' : '找到多条同名笔记，无法唯一确认。')
  const [row] = candidates
  if (!wx && ((resultPage && !row.matches(result)) || row.closest('form,.draft-item,.draft-list-body,[data-draft="true"]') ||
      shown(row, containers).length || row.parentElement?.closest(containers) ||
      unique(field(row, 'data-title data-work-title', titles)) !== title.trim() ||
      shown(row, `${titles},[data-title],[data-work-title]`).length > 1 ||
      /草稿|已删除|已撤回|已取消|仅自己可见|已下架/.test(text(row).replace(title.trim(), '')))) return null

  const accountFields = '.account-name,.user-name,.nickname,.finder-nickname,.acount_box-nickname,.weui-desktop-person_info .weui-desktop_name,.d-topbar-default .user-info .name-box,[data-field="account"]'
  const names = all(`${accountFields},[data-account],[data-account-name]`).flatMap(el => {
    const owner = el.closest(containers)
    if (owner && owner !== row && !row.contains(owner)) return []
    return [...attrs(el, 'data-account data-account-name'), ...(el.matches(accountFields) ? [text(el)] : [])]
  })
  const actualAccount = unique(names)
  const expected = account ? [account] : accounts
  if (!actualAccount || !Array.isArray(expected) || !expected.every(name => typeof name === 'string') ||
      !expected.some(name => name.trim() === actualAccount)) return reject(wx ? '公众号名称与工作台账号不一致或无法确认。' : '小红书当前账号与工作台账号不一致或无法确认。')

  // The title link includes badges. The sibling analytics link carries the send time and item identity.
  if (wx) {
    const card = row.closest('.publish_hover_content')
    const links = shown(row, 'a.weui-desktop-mass-appmsg__title')
    const native = shown(row, 'a[href*="send_time="]')
    const status = shown(card, '.weui-desktop-mass__status_text')
    const clock = shown(card, '.weui-desktop-mass__time')
    if (row.matches('.weui-desktop-mass-media_del') ||
        row.closest('form,.draft-item,[data-draft="true"]') || shown(row,'.weui-desktop-mass-media').length ||
        links.length !== 1 || shown(row,wxTitle).length !== 1 || clock.length !== 1 ||
        /已删除|已撤回|已取消|已下架|审核中/.test(text(card).replace(text(links[0]),''))) return reject(`未确认这条公众号${wxKind}的状态和时间。`)
    const url = new URL(links[0].href, location.href)
    const beijing = t => new Date(t+28800000).toISOString().slice(0,16)
    const label = clean(text(clock[0]))
    if (card.closest('.weui-desktop-timer__list')) {
      // A scheduled item has a private preview URL, never a public ID or receipt.
      const cancel = shown(card, 'a.global_link_opr').filter(a => text(a) === '取消发表')
      const match = /^(今天|明天|后天)\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(label)
      const notices = shown(card, '.weui-desktop-mass__status')
      const notice = contentType === 'image_set' ? /^贴图无需开启群发通知$/ : /^已(?:开启|关闭)群发通知$/
      // The HTTPS dashboard also renders HTTP preview links. Never follow or return them.
      if ((!lookupToday && !scheduledAt) || !match || cancel.length !== 1 || native.length ||
          notices.length !== 1 || !notice.test(text(notices[0])) || status.some(el => !notices[0].contains(el)) ||
          shown(card,'.weui-desktop-mass-media').length !== 1 || !['https:','http:'].includes(url.protocol) ||
          url.host !== host || url.pathname !== '/s' || !url.searchParams.get('tempkey') ||
          url.username || url.password) return reject('未确认公众号定时发表记录。')
      const day = beijing(now + ['今天','明天','后天'].indexOf(match[1])*86400000).slice(0,10)
      const at = `${day}T${match[2]}:${match[3]}`
      if (at <= beijing(now) || (scheduledAt && scheduledAt !== at)) return reject('公众号定时发表时间已过或与计划不符。')
      return {status:'booked', account:actualAccount, submittedAt:'', scheduledAt:at, url:'', platformWorkId:''}
    }
    if (scheduledAt || native.length !== 1 || status.length !== 1 || text(status[0]) !== '已发表' ||
        text(card).replace(text(links[0]),'').includes('取消发表')) return reject(`未确认这条公众号${wxKind}的发表状态和时间。`)
    const data = new URL(native[0].href, location.href)
    if ([url,data].some(u => u.origin !== origin || u.username || u.password || u.hash) || url.search ||
        !/^\/s\/[\w-]{1,128}$/.test(url.pathname) || data.pathname !== '/cgi-bin/mpunderline') return null
    const param = name => data.searchParams.getAll(name).length === 1 ? data.searchParams.get(name) : ''
    const id = param('appmsg_id'), index = param('item_idx'), seconds = param('send_time')
    if (!/^[1-9]\d{0,19}$/.test(id) || !/^[1-9]\d{0,2}$/.test(index) || !/^[1-9]\d{9}$/.test(seconds)) return null
    const ms = Number(seconds)*1000
    const at = beijing(ms), today = beijing(now).slice(0,10)
    if (ms > now || (ms+1000 <= startedAt && !(lookupToday && at.slice(0,10) === today))) return reject('发表时间早于本次操作，只能补读北京时间当天的记录。')
    const day = at.slice(0,10)
    if (label !== at.replace('T',' ') && !(day === today && label === `今天 ${at.slice(11)}`) &&
        !(day === beijing(now-86400000).slice(0,10) && label === `昨天 ${at.slice(11)}`)) return reject('页面显示时间与公众号发表时间不一致。')
    return {status:'published', account:actualAccount, submittedAt:at, scheduledAt:'', url:url.href, platformWorkId:`${id}:${index}`}
  }

  const types = field(row, 'data-content-type data-type', '.content-type,.work-type,.note-type,.post-type,[data-field="type"],[data-field="contentType"]')
  const ids = field(row, 'data-work-id data-platform-work-id data-note-id data-aweme-id data-feed-id data-bvid data-object-id data-article-id', '.work-id,[data-field="platformWorkId"]')
  if (platform === 'xhs' && row.hasAttribute('data-impression')) {
    try {
      const note = JSON.parse(row.getAttribute('data-impression')).noteTarget.value
      ids.push(note.noteId)
      const type = note.noteType ?? note.type
      const play = shown(row, '.note-card__cover .play_time_wrap .play_time')
      if (play.length===1 && /^(?:\d+:)?\d{1,2}:[0-5]\d$/.test(text(play[0])) && shown(row,'.note-card__cover .play').length===1) types.push('video')
      if (type != null) types.push(type === 'normal' ? 'image_set' : type)
    } catch { return null }
  }
  if (shown(row, 'video,.weui-desktop-mass-video').length) types.push('video')
  const kinds = new Map([['视频','video'],['视频笔记','video'],['图文','image_set'],['图片','image_set'],['图文笔记','image_set'],['文章','article'],['长文','article'],['专栏','article']])
  if (unique(types.map(v => kinds.get(v) ?? v)) !== contentType) return null

  if (['channels','douyin'].includes(platform) && contentType === 'article') return null
  const statuses = new Map([
    ...['已发布','已发表','发布成功','发表成功','已群发','published'].map(s => [s,'published']),
    ...['审核中','待审核','正在审核','queued'].map(s => [s,'queued']),
    ...['已预约','已定时','定时发布成功','预约成功','已设置定时发布','booked'].map(s => [s,'booked']),
    ...['发布失败','发表失败','审核未通过','审核不通过','failed'].map(s => [s,'failed']),
  ])
  const statusFields = '.status,.publish-status,.work-status,.post-status,.status-label,.feed-status,.weui-desktop-mass__status_text,.note-card__status,[class*="note-card__tag"],[class*="statusText"],[data-field="status"]'
  // A standalone 定时发布 can be an action. Require the complete dated label on this note.
  const nativeCard = platform === 'xhs' && row.matches('.note-card') && management.test(path)
  const states = field(row, 'data-status data-publish-status', statusFields)
  const times = field(row, 'data-time', '.publish-time,.post-time,.note-card__time,.weui-desktop-mass__time,[class*="creator-work-card__publish-"],time:not([datetime])')
  const schedules = field(row, 'data-scheduled-at', '.scheduled-at,.schedule-time,[data-field="scheduledAt"]')
  const submitted = field(row, 'data-submitted-at data-published-at', '.submitted-at,.published-at,.submit-time,[data-field="submittedAt"]')
  for (const el of shown(row, 'time[datetime]')) {
    times.push(el.dateTime)
    if (text(el)) times.push(text(el))
  }
  const nativeTimes = new Map()
  if (nativeCard) {
    for (const el of shown(row, `${statusFields},.note-card__time,.note-card__row--time,.schedule-time,.scheduled-at,.publish-time,time`)) {
      const value = text(el)
      const match = /^(?:(?:定时发布(?:时间|于)?)\s*[:：]?\s*(20.+)|将于\s*(20.+?)\s*(?:定时)?发布|(20.+?)\s*定时发布)$/.exec(value)
      if (!match) continue
      const time = stamp(match[1] || match[2] || match[3])
      if (!time) return null
      nativeTimes.set(value,time)
    }
  }
  if (nativeTimes.size) states.push('booked')
  const status = unique(states.map(v => nativeTimes.size && (nativeTimes.has(v) || v === '定时发布') ? 'booked' : statuses.get(v)))
  if (status === 'booked' && scheduledAt && [...nativeTimes.values()].some(t => t.minute !== scheduledAt)) return reject('小红书预约时间与本次计划不同，未填入结果。')
  if (!status || (scheduledAt && status !== 'booked') || (status === 'booked' && !scheduledAt && !nativeTimes.size)) return null
  const otherText = text(row).replace(title.trim(), '')
  if (/未发布|未发表|待发布|预约中|发布中|提交中|定时待确认/.test(otherText)) return null
  const labels = [...statuses.keys()].filter(s => /[\u4e00-\u9fff]/.test(s)).sort((a,b) => b.length - a.length)
  const mentions = otherText.match(new RegExp(labels.join('|'), 'g')) || []
  if (mentions.some(label => statuses.get(label) !== status)) return null

  // Compare before truncating seconds. A minute-only stamp can overlap the start minute.
  function stamp(value) {
    const raw = value.replace(/^(?:发布于|发表于|提交于|发布时间|发表时间|提交时间|预约时间|定时发布时间|定时发布)\s*[:：]?\s*/, '')
    const local = raw.replace(/^(\d{4})年(\d{2})月(\d{2})日\s*/, '$1-$2-$3T').replace(' ', 'T')
    if (!/^20\d\d-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(local)) return null
    const ms = Date.parse(local + '+08:00')
    if (!Number.isFinite(ms) || new Date(ms + 28800000).toISOString().slice(0, local.length) !== local) return null
    return { ms, minute: local.slice(0,16), precision: local.length === 16 ? 60000 : 1000 }
  }
  const booked = status === 'booked'
  const parsed = [...nativeTimes.values(), ...[...times, ...(booked ? schedules : submitted)].filter(v => !nativeTimes.has(v)).map(stamp)]
  const submittedAt = unique(parsed.map(t => t?.minute))
  if (!submittedAt || new Set(parsed.filter(t => t.precision === 1000).map(t => t.ms)).size > 1) return null
  if (booked) {
    if (submitted.length || (scheduledAt && scheduledAt !== submittedAt) || parsed.some(t => t.ms <= now || t.ms % 60000)) return null
    scheduledAt = submittedAt
  } else if (schedules.length || parsed.some(t => t.ms > now || t.ms + t.precision <= startedAt)) return null

  // Only accept direct, platform-specific public paths. Never forward query credentials.
  const links = [...attrs(row, 'data-url data-public-url'), ...shown(row, 'a[href]').map(el => el.href)]
  const urls = []
  for (const link of links) {
    let u
    try { u = new URL(link) } catch { return null }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash || u.search) return null
    const patterns = {
      wechat: /^mp\.weixin\.qq\.com\/s\/([\w-]{1,128})$/,
      xhs: /^www\.xiaohongshu\.com\/(?:explore|discovery\/item)\/([a-fA-F0-9]{24})$/,
      channels: /^(?:channels\.weixin\.qq\.com\/(?:web\/)?feed|weixin\.qq\.com\/sph)\/([\w-]{1,128})$/,
      douyin: contentType === 'video' ? /^www\.douyin\.com\/video\/([1-9]\d{0,19})$/ : /^www\.douyin\.com\/note\/([1-9]\d{0,19})$/,
      bilibili: contentType === 'video' ? /^www\.bilibili\.com\/video\/(BV[\da-zA-Z]{10})$/ : contentType === 'article' ? /^www\.bilibili\.com\/read\/(cv[1-9]\d{0,19})$/ : /^t\.bilibili\.com\/([1-9]\d{0,19})$/,
    }
    const match = patterns[platform].exec(u.hostname + u.pathname.replace(/\/$/, ''))
    if (!match) return null
    ids.push(match[1])
    urls.push(u.href)
  }
  const platformWorkId = unique(ids)
  const formats = { xhs: /^[a-f\d]{24}$/i, douyin: /^[1-9]\d{0,19}$/, bilibili: contentType === 'video' ? /^BV[\da-zA-Z]{10}$/ : contentType === 'article' ? /^cv[1-9]\d{0,19}$/ : /^[1-9]\d{0,19}$/ }
  if (typeof platformWorkId !== 'string' || !(formats[platform] ?? /^[\w-]{1,128}$/).test(platformWorkId) ||
      new Set(urls).size > 1 || (status === 'published' && !urls.length)) return null
  return { status, account: actualAccount, submittedAt: scheduledAt ? '' : submittedAt, scheduledAt, url: urls[0] || '', platformWorkId }
}
