// Project only platform fields. Never pass task or account data to the page world.
export function managerRows() {
  if (location.origin === 'https://creator.douyin.com' && /^\/creator-micro\/content\/manage\/?$/.test(location.pathname)) {
    return [...document.querySelectorAll('.video-card,[class*="video-card-"]')].map(card => {
      let fiber = card[Object.keys(card).find(k => k.startsWith('__reactFiber'))]
      for (let i=0; fiber && i<25; i++,fiber=fiber.return) {
        const work = Object.values(fiber.memoizedProps || {}).find(v => v?.aweme_id && typeof v.desc === 'string')
        if (!work) continue
        const s = work.status || {}
        const on = v => v === 1 || v === true
        const off = v => v === 0 || v === false
        const states = []
        if (on(s.in_reviewing) || s.state === 'reviewing') states.push('审核中')
        if (on(s.is_scheduled) || s.state === 'scheduled') states.push('已定时')
        if (s.state === 'published' || work.status_value === 102) states.push('已发布')
        return {id:work.aweme_id,owner:work.author?.uid,description:work.desc,created:work.create_time,statusValue:work.status_value,
          unsafe:!off(s.is_delete) || s.aweme_id!=null && s.aweme_id!==work.aweme_id || on(s.self_see),title:work.item_title?.trim() || work.desc.trim(),states,
          type:work.images?.length || work.aweme_type === 68 ? 'image_set' : work.video?.play_addr ? 'video' : '',
          blocked:[s.is_private,s.private_status,s.is_delete,s.is_prohibited,s.is_draft].some(v => v != null && !off(v)),
          noSchedule:off(s.is_scheduled),noReview:off(s.in_reviewing),scheduled:[work.schedule_time,work.scheduled_time],
          submitted:[work.submit_time],published:work.publish_time}
      }
      return null
    })
  }
  if (location.origin === 'https://channels.weixin.qq.com' && /^\/(?:platform|micro\/content)\/post\/list\/?$/.test(location.pathname)) {
    const visible = el => !el.closest('[hidden],[inert],[aria-hidden="true"]') &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    const roots = [document,...[...document.querySelectorAll('wujie-app')].filter(visible).map(n => n.shadowRoot).filter(Boolean)]
    return roots.flatMap(root => [...root.querySelectorAll('.post-feed-item')].map(card => {
      const post = card.__vue__?.$props?.post
      if (!post?.objectId) return null
      const shortTitles = Array.isArray(post.desc?.shortTitle)
        ? post.desc.shortTitle.map(item => typeof item?.shortTitle === 'string' ? item.shortTitle.trim() : '').filter(Boolean)
        : []
      const description = typeof post.desc?.description === 'string' ? post.desc.description.trim() : ''
      const blocked = (post.visibleType != null && post.visibleType !== 1) || (post.status != null && post.status !== 1)
      const effectiveTime = Number.isSafeInteger(post.effectiveTime) && post.effectiveTime > 0 ? post.effectiveTime : null
      const createTime = Number.isSafeInteger(post.createTime) && post.createTime > 0 ? post.createTime : null
      return {
        id: post.objectId,
        type: post.mediaType === 4 ? 'video' : '',
        title: shortTitles.length === 1 ? shortTitles[0] : '',
        shortTitleConflict: shortTitles.length > 1,
        description,
        blocked,
        effectiveTime,
        createTime,
        status: post.status,
        visibleType: post.visibleType,
      }
    }))
  }
  if (location.origin === 'https://creator.xiaohongshu.com' && /^\/new\/note-manager\/?$/.test(location.pathname)) {
    const app = document.querySelector('#app')?.__vue_app__
    const rootVnode = app?._container?._vnode || app?._instance?.subTree
    if (!rootVnode) return null
    const cards = [...document.querySelectorAll('.note-card')]
    if (!cards.length) return null
    // data-impression can contain only noteId. Bind each Vue note to its own card element.
    const notes = new Map(cards.map(card => [card, null]))
    const seen = new WeakSet()
    const walk = (vnode, depth = 0) => {
      if (!vnode || typeof vnode !== 'object' || depth > 80 || seen.has(vnode)) return
      seen.add(vnode)
      const note = notes.has(vnode.el) && vnode.component?.props?.note
      if (note && typeof note === 'object') {
        const previous = notes.get(vnode.el)
        notes.set(vnode.el, previous === null || previous === note ? note : false)
      }
      if (vnode.component?.subTree) walk(vnode.component.subTree, depth + 1)
      if (Array.isArray(vnode.children)) for (const child of vnode.children) walk(child, depth + 1)
      if (Array.isArray(vnode.dynamicChildren)) for (const child of vnode.dynamicChildren) walk(child, depth + 1)
    }
    walk(rootVnode)
    return cards.map(card => {
      const n = notes.get(card)
      if (n === null) return null
      if (!n || typeof n.id !== 'string' || !/^[a-f\d]{24}$/i.test(n.id)) return {blocked:true}
      const imageSet = n.type === 'normal' && n.video_info == null && Array.isArray(n.images_list) && n.images_list.length > 0
      const permMsg = typeof n.permission_msg === 'string' ? n.permission_msg.trim() : ''
      const blocked = (n.permission_code != null && n.permission_code !== 0) || /仅自己|私密|不可见|删除|撤回|下架|违规/.test(permMsg)
      const scheduledMs = Number.isSafeInteger(n.schedule_post_time) && n.schedule_post_time > 0 ? n.schedule_post_time : null
      return {
        id: n.id,
        type: imageSet ? 'image_set' : n.type === 'video' ? 'video' : '',
        title: typeof n.display_title === 'string' ? n.display_title.trim() : '',
        blocked,
        noSchedule: n.post_timing === false,
        scheduledMs,
      }
    })
  }
  if (location.origin !== 'https://cp.kuaishou.com' || !/^\/article\/manage\/video\/?$/.test(location.pathname)) return null
  return [...document.querySelectorAll('.video-item')].map(card => {
    const v = card.__vue__?.videoInfo ?? card.__vue__?.$props?.videoInfo
    if (!v) return null
    const blocked = [v.isPrivate,v.private,v.isDraft,v.draft,v.isDeleted,v.isHidden,v.onlySelf,v.privateStatus,v.isOnlySelf].some(x => x && x !== '0') ||
      (v.isPublic != null && ![true,1,'1'].includes(v.isPublic)) || [v.visibility,v.privacy].some(x => x != null && !['public','公开','所有人可见'].includes(x))
    return {title:v.title,id:v.workId,blocked,states:[v.statusText,v.publishStatusText,typeof v.status==='string' && !/^\d+$/.test(v.status) ? v.status : null],
      scheduled:[v.scheduleTime,v.scheduledPublishTime,v.timerPublishTime],submitted:[v.submitTime,v.reviewSubmitTime],published:v.publishTime}
  })
}

// Chrome serializes this function without its module scope. Keep every dependency local.
export function readPlatformResult({ origin, platform, contentType, title, body = '', topics = '', account = '', accounts = [], scheduledAt = '', startedAt, explain = false, lookupToday = false, lookupHistory = false, projections = null } = {}) {
  const sites = {
    zhihu: ['www.zhihu.com', /^\/creator\/manage\/creation\/(?:zvideo|article)$/, '.creation-item,.ContentItem'],
    kuaishou: ['cp.kuaishou.com', /^\/article\/manage\/video$/, '.video-item'],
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
  const labelName = {zhihu:'知乎',kuaishou:'快手',douyin:'抖音',channels:'视频号',wechat:'公众号',xhs:'小红书',bilibili:'B站'}[platform]
  const reject = reason => explain ? { reason } : null
  const creator = ['zhihu','kuaishou'].includes(platform)
  const invalidType = platform === 'kuaishou' && contentType !== 'video' || platform === 'zhihu' &&
    (!['article','video'].includes(contentType) || management.test(path) && !path.endsWith(contentType === 'video' ? '/zvideo' : '/article'))
  if (invalidType) return reject(`${labelName}管理页与作品类型不符。`)
  if (origin !== `https://${host}` || !(management.test(path) || resultPage)) return reject(`${labelName}当前页面不是作品管理页或发布结果页。`)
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
  if (all('.SignFlow,.login-qrcode-wrap,input[autocomplete="current-password"]').length) return reject(`请登录${labelName}后重新读取。`)
  const dyManager = platform === 'douyin' && management.test(path)
  const dySearch = el => dyManager && el.matches('input[type="text"],input[type="search"],input:not([type])') && !el.name &&
    el.placeholder === '搜索作品标题、正文' && el.closest('[class*="manage-v2-search-input-"]') && !el.closest('form,[role="dialog"]')
  if (all('[contenteditable]:not([contenteditable="false"]),textarea,input[name="title"],input[placeholder*="标题"],input[type="file"],.ProseMirror,.ql-editor,.publish-editor,[role="textbox"]:not(input)').some(el => !dySearch(el)) ||
      all('.weui-desktop-tab__nav_current,.tab-item--active,[role="tab"][aria-selected="true"]').some(el => /草稿/.test(el.innerText))) return reject(`${labelName}仍在编辑或草稿页，无法确认提交结果。`)

  const result = '[data-publish-result],[data-result-card],.publish-result,.publish-success,.submit-result'
  const containers = `${result},${cards},[data-work-id],[data-platform-work-id],[data-work-item],.work-item,.work-card,.content-item,.work-row,tr,[role="row"]`
  const text = el => el.innerText.trim()
  const attrs = (el, names) => names.split(' ').filter(k => el.hasAttribute(k)).map(k => el.getAttribute(k).trim())
  const field = (el, names, selectors) => [...attrs(el, names), ...shown(el, selectors).map(text)]
  const unique = values => values.length && new Set(values).size === 1 ? values[0] : null
  const titles = '.video-item__title,.video-item__name,.ContentItem-title,.creation-title,.video-title,.title,.work-title,.note-card__title,.weui-desktop-mass-appmsg__title,.post-short-title,.short-title,.shortTitle,.article-title,[class*="creator-work-card__title-"],[data-field="title"]'
  // Compare before truncating seconds. A minute-only stamp can overlap the start minute.
  function stamp(value) {
    if ((creator || platform === 'douyin') && /^\d{10}(?:\d{3})?$/.test(value)) {
      const ms = Number(value)*(value.length === 10 ? 1000 : 1)
      return {ms,minute:new Date(ms+28800000).toISOString().slice(0,16),precision:value.length === 10 ? 1000 : 1}
    }
    const raw = value.replace(/^(?:预约发布|发布于|发表于|提交于|发布时间|发表时间|提交时间|预约时间|定时发布时间|定时发布)\s*[:：]?\s*/, '')
    const local = raw.replace(/^(\d{4})年(\d{1,2})月(\d{1,2})日\s*/, (_, y, m, d) => `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}T`).replace(' ', 'T')
    if (!/^20\d\d-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(local)) return null
    const ms = Date.parse(local + '+08:00')
    if (!Number.isFinite(ms) || new Date(ms + 28800000).toISOString().slice(0, local.length) !== local) return null
    return { ms, minute: local.slice(0,16), precision: local.length === 16 ? 60000 : 1000 }
  }
  // B站管理页的投稿时间和定时发布时间并列。只读核对同一 BV 的卡片、账号和稿件列表。
  if (platform === 'bilibili' && contentType === 'video' && path === '/platform/upload-manager/article' && all('.article-card .meta-wrp a.name').length) {
    if (!explain) return null
    return readBiliVideo()
  }
  async function readBiliVideo() {
    const reject = reason => ({ reason })
    const clean = value => value?.normalize('NFC').trim().replace(/\s+/gu,' ')
    const full = clean(title)
    const core = full.replace(/\s*[｜|][^｜|]{1,60}第\s*\d{1,4}\s*[期集]$/u,'').trim()
    const matches = value => typeof value === 'string' && (clean(value) === full || (core.length >= 8 && clean(value) === core))
    const cards = () => all('.article-card').filter(card => shown(card,'.meta-wrp a.name').some(a => matches(a.title || text(a))))
    const [card,...other] = cards()
    if (!card || other.length) return reject('B站没有唯一匹配的稿件，请核对视频管理中的实际标题。')
    const href = location.href
    const bv = () => unique(shown(card,'a.name,a.cover-wrp').map(a => /^https:\/\/www\.bilibili\.com\/video\/(BV[\da-zA-Z]{10})\/?$/.exec(a.href)?.[1]))
    const id = bv()
    if (!id) return reject('B站稿件链接缺失或 BV 号冲突。')
    const get = async url => {
      const response = await fetch(url,{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
      if (!response.ok) throw Error()
      const payload = await response.json()
      if (payload.code !== 0) throw Error()
      return payload.data
    }
    try {
      const nav = () => get('https://api.bilibili.com/x/web-interface/nav')
      const owner = await nav()
      if (!owner.isLogin || !Number.isSafeInteger(owner.mid) || owner.mid <= 0 || !owner.uname || !(account ? [account] : accounts).includes(owner.uname)) return reject('B站当前账号与登记账号不一致，请核对登录账号。')
      const data = await get('/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=50&coop=1')
      const rows = data.arc_audits.map(item=>item.Archive)
      const hits = rows.filter(a=>matches(a.title))
      if (hits.length !== 1 || hits[0].bvid !== id || rows.filter(a=>a.bvid===id).length !== 1) return reject('B站最新稿件中没有唯一匹配的 BV 号和标题。')
      const a = hits[0], last = await nav()
      const links = shown(card,'.meta-wrp a.name')
      if (!last.isLogin || last.mid !== owner.mid || last.uname !== owner.uname || a.mid !== owner.mid ||
          location.href !== href || cards().length !== 1 || cards()[0] !== card || bv() !== id || links.length !== 1 ||
          clean(links[0].title || text(links[0])) !== clean(a.title) || a.no_public !== 0) return reject('B站账号或管理页稿件已变化，请重新核对。')
      const wall = seconds => Number.isSafeInteger(seconds) && seconds > 946684800 && seconds < 4102444800 ? new Date(seconds*1000+28800000).toISOString().slice(0,16) : ''
      const base = {account:owner.uname,platformWorkId:id,platformTitle:a.title}
      const today = wall(Math.floor(now/1000)).slice(0,10)
      const recent = seconds => wall(seconds) && seconds*1000 <= now && (seconds*1000+999 >= startedAt || lookupToday && wall(seconds).slice(0,10)===today)
      const tags = shown(card,'.meta-status .status-info .tag-text-wrapper')
      const pending = a.state === -1 && /^(审核中|待审核|正在审核)$/.test(a.state_desc)
      const approved = a.state === -40 && a.state_desc === '通过审核，等待发布'
      if (pending || approved) {
        const timers = tags.filter(el => /^定时发布/.test(text(el)))
        if (tags.some(el => !timers.includes(el) && text(el) !== a.state_desc) || /已取消|已撤回|审核失败|审核未通过|已发布/.test(text(card).replace(a.title,''))) return reject('B站稿件审核与页面状态冲突。')
        if (pending && !a.dtime && !timers.length && !scheduledAt && recent(a.ctime)) return {...base,status:'queued',reviewStatus:'reviewing',submittedAt:wall(a.ctime),scheduledAt:'',url:''}
        const at = timers.length===1 && stamp(text(timers[0]).replace(/^定时发布\s*/,''))
        if (!at || at.ms !== a.dtime*1000 || at.ms <= Date.now() || at.ms%60000 ||
            (scheduledAt ? scheduledAt !== at.minute : !recent(a.ctime))) return reject('B站定时发布与本次投稿时间或预约计划不符。')
        return {...base,status:'booked',reviewStatus:pending?'reviewing':'approved',scheduledAt:at.minute,submittedAt:'',url:''}
      }
      if (tags.length || a.state !== 0 || a.state_desc !== '开放浏览' || !recent(a.ptime) || a.pubdate && a.pubdate!==a.ptime ||
          scheduledAt && scheduledAt > wall(a.ptime)) return reject('B站未确认定时或公开发布时间，请核对稿件状态。')
      return {...base,status:'published',scheduledAt:'',submittedAt:wall(a.ptime),url:`https://www.bilibili.com/video/${id}`}
    } catch { return reject('无法核实 B站登录账号或稿件列表，请在视频管理页重试。') }
  }
  const wx = platform === 'wechat' && path === '/cgi-bin/home' && ['video','image_set','article'].includes(contentType) && all('.publish_hover_content .weui-desktop-mass-media').length > 0
  const clean = value => value.replace(/\u00a0/g, ' ').trim()
  const wxTitle = 'a.weui-desktop-mass-appmsg__title > span:first-child'
  const wxKind = {article:'文章',image_set:'贴图',video:'视频'}[contentType]
  const wxClass = contentType === 'article' ? '.weui-desktop-mass-appmsg:not(.weui-desktop-mass-img,.weui-desktop-mass-video)' :
    contentType === 'image_set' ? '.weui-desktop-mass-img:not(.weui-desktop-mass-video)' : '.weui-desktop-mass-video:not(.weui-desktop-mass-img)'
  const models = new Map()
  if (['kuaishou','douyin','channels','xhs'].includes(platform) && Array.isArray(projections)) {
    const items = roots.flatMap(root => [...root.querySelectorAll(cards)])
    if (items.length !== projections.length && projections.some(Boolean)) return reject(`${labelName}作品列表已变化。`)
    items.forEach((item,i) => models.set(item,projections[i]))
  }
  function columns(row, pattern) {
    if (!creator || !row.matches('tbody tr')) return []
    const headers = shown(row.closest('table'),'thead th')
    if (headers.length !== row.cells.length) return []
    return headers.flatMap((th,i) => pattern.test(text(th)) && visible(row.cells[i]) ? [row.cells[i]] : [])
  }
  const titleColumn = /^(作品|作品名称|作品信息|视频|视频名称|视频标题|文章|文章标题|标题|内容|内容标题)$/
  const normSpace = value => String(value || '').normalize('NFC').replace(/\u00a0/g, ' ').replace(/\s+/gu, ' ').trim()
  const rowTitles = row => {
    const values = field(row, 'data-title data-work-title', titles)
    const model = models.get(row)
    // 抖音管理卡片展示完整描述；短标题取自同卡原生字段，不做前缀匹配。
    if (dyManager && model?.description && model.title && values.length === 1 && normSpace(values[0]) === normSpace(model.description)) return [model.title]
    if (model?.title && platform !== 'xhs') values.push(model.title)
    for (const cell of columns(row,titleColumn)) {
      values.push(text(shown(cell,titles)[0] || shown(cell,'a[href]')[0] || cell))
    }
    return values
  }
  const rowDescriptions = row => {
    if (platform !== 'channels') return []
    const values = shown(row,'.center-info .post-title,.post-title,.post-description').map(text)
    if (models.get(row)?.description) values.push(models.get(row).description)
    return values.filter(Boolean)
  }
  const channelBodies = platform === 'channels' && normSpace(body).length >= 12
    ? new Set([body, `${body} ${topics}`, `${title} ${body}`, `${title} ${body} ${topics}`].map(normSpace).filter(Boolean))
    : new Set()
  const channelShortMatch = row => {
    const vals = rowTitles(row).map(normSpace).filter(Boolean)
    return vals.length > 0 && new Set(vals).size === 1 && vals[0] === normSpace(title)
  }
  const channelDescMatch = row => {
    if (platform !== 'channels') return false
    const descs = rowDescriptions(row).map(normSpace).filter(Boolean)
    if (!descs.length) return false
    if (channelBodies.size && descs.some(d => channelBodies.has(d))) return true
    return !rowTitles(row).length && descs.includes(normSpace(title))
  }
  let candidates
  if (wx) {
    candidates = all('.publish_hover_content .weui-desktop-mass-media').filter(item =>
      item.matches(wxClass) && shown(item, wxTitle).some(el => clean(text(el)) === clean(title)))
  } else if (platform === 'channels') {
    const shortMatches = all(containers).filter(channelShortMatch)
    candidates = shortMatches.length ? shortMatches : all(containers).filter(channelDescMatch)
  } else {
    candidates = all(containers).filter(row => rowTitles(row).includes(title.trim()))
  }
  // Zhihu renders thumbnail-only cards. The manager stores the title on the text
  // block of a pin, while the public detail stores it in the text itself.
  if (platform === 'zhihu' && contentType === 'video' && management.test(path) && explain && all('.CreationManage-CreationCard').length) {
    return readZhihuPin()
  }
  async function readZhihuPin() {
    if (scheduledAt || location.search || location.hash) return reject('请在知乎视频管理页核对预约或筛选条件。')
    const href = location.href, list = () => all('.CreationManage-CreationCard'), initial = list()
    const links = card => shown(card,'a[href*="/pin/"]').filter(n => n.origin===origin && /^\/pin\/[1-9]\d{0,31}\/?$/.test(n.pathname))
    const ids = card => [...new Set(links(card).map(a=>a.pathname.split('/')[2]))]
    const get = async path => {
      const res = await fetch(origin + path,{credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000)})
      if (!res.ok) throw Error()
      return res.json()
    }
    const expected = account ? [account] : accounts
    const changed = '知乎视频列表已变化，请刷新后重新读取。'
    try {
      const [me, page] = await Promise.all([get('/api/v4/me'),get('/api/v4/creators/creations/v2/zvideo?limit=10&offset=0&sort_type=created')])
      if (!me.name || typeof me.id!=='string' || !/^[a-f0-9]{32}$/i.test(me.id) || !Array.isArray(expected) || !expected.includes(me.name) ||
          all('.CreatorHomePersonalProfile-name,.CreatorHomePersonalProfile-userName').some(n=>text(n)!==me.name)) return reject('知乎登录账号与工作台账号不一致。')
      const rows = page.data
      if (!Array.isArray(rows) || page.paging?.is_end!==true || page.paging.totals!==rows.length || rows.length!==initial.length || rows.length>10) return reject('知乎视频列表不完整，无法核对唯一标题。')
      const blocks = (item,type) => item.content?.filter(b=>b.type===type) || []
      const single = (item,type) => { const items=blocks(item,type); return items.length===1 ? items[0] : null }
      if (rows.some(r=>r.type!=='pin' || !normSpace(single(r.data,'text')?.title) || !single(r.data,'video'))) return reject('知乎视频列表未提供可核对的标题和视频信息，请勿重复上传。')
      const matches = rows.filter(r=>normSpace(single(r.data,'text').title)===normSpace(title))
      if (matches.length!==1) return reject(matches.length?'知乎有多条同名视频，无法唯一确认。':'知乎视频标题与备稿不一致。')
      const row = matches[0], {id,created_time:created} = row.data, video = single(row.data,'video')
      if (typeof id!=='string' || !/^[1-9]\d{0,31}$/.test(id) || row.data.url_token!==id || rows.some(r=>r!==row && r.data.id===id) ||
          typeof video.video_id!=='string' || !/^[1-9]\d{0,31}$/.test(video.video_id)) return reject('知乎作品 ID 或视频 ID 无法核实。')
      const cards = initial.filter(n=>ids(n).includes(id))
      if (cards.length!==1 || ids(cards[0]).length!==1) return reject('知乎卡片缺少唯一作品链接，请等待审核状态更新后重新读取。')
      const card=cards[0], snapshot=text(card), reviewing=/^(审核中|待审核|正在审核)$/m.test(snapshot)
      if (!/^发布于/m.test(snapshot) || /失败|未通过|定时|预约|草稿|删除|撤回|仅自己|私密|不可见|违规|下架/.test(snapshot) ||
          !Array.isArray(row.status) || row.status.some(s=>!reviewing || !['审核中','待审核','正在审核'].includes(s))) return reject('知乎视频状态无法确认，请核对审核和可见范围。')
      const at=stamp(String(created))
      if (!Number.isSafeInteger(created) || !at || at.ms>now || (at.ms+at.precision<=startedAt && !(lookupToday && at.minute.slice(0,10)===new Date(now+28800000).toISOString().slice(0,10)))) return reject('知乎缺少本次准确提交时间或时间超出范围。')
      const pin = await get(`/api/v4/pins/${id}`)
      const detail=single(pin,'video'), caption=single(pin,'text')
      if (pin.author?.id!==me.id) return reject('知乎视频作者与登录账号不一致。')
      if (pin.type!=='pin' || pin.id!==id || pin.created!==created || detail?.video_id!==video.video_id ||
          ![caption?.title,caption?.own_text,caption?.content].some(t=>normSpace(t)===normSpace(title))) return reject('知乎作品详情与管理列表不一致。')
      if (pin.is_deleted!==false || pin.view_permission!=='all' || pin.state!=='normal' || pin.regulate_info?.is_regulating!==false ||
          detail.status!=='success' || video.status!=='success') return reject('知乎尚未确认视频公开状态，请稍后重新读取。')
      const current=list()
      if (href!==location.href || current.length!==initial.length || current.some((n,i)=>n!==initial[i]) || !card.isConnected || text(card)!==snapshot || unique(ids(card))!==id) return reject(changed)
      return {status:reviewing?'queued':'published',...(reviewing && {reviewStatus:'reviewing'}),account:me.name,submittedAt:at.minute,scheduledAt:'',url:reviewing?'':`${origin}/pin/${id}`,platformWorkId:id}
    } catch { return reject('无法读取知乎视频列表或作品详情，请确认登录并稍后重试。') }
  }
  if (!candidates.length) return reject(wx ? `公众号首页未找到${wxKind}「${title.trim()}」。` : `${labelName}管理页未找到「${title.trim()}」，请核对实际标题。`)
  if (candidates.length !== 1) return reject(`${labelName}有多条同名作品，无法唯一确认。`)
  const [row] = candidates
  const stripCaption = value => {
    let stripped = value
    if (platform === 'channels') {
      for (const el of shown(row, '.center-info .post-title,.post-title,.post-description')) stripped = stripped.replace(text(el), '')
    }
    if (dyCaption) stripped = stripped.replace(text(dyCaption), '')
    return stripped.replace(title.trim(), '')
  }
  const dyModel = dyManager && models.get(row)
  const dyCaption = dyModel && shown(row,'[class*="creator-work-card__title-"]')[0]
  if (dyCaption && (dyModel.unsafe || normSpace(text(dyCaption))!==normSpace(dyModel.description))) return reject('抖音卡片与作品数据不一致，请刷新内容管理。')
  const validTitle = platform === 'channels' ? (channelShortMatch(row) || channelDescMatch(row)) : unique(rowTitles(row)) === title.trim()
  if (!wx && ((resultPage && !row.matches(result)) || row.closest('form,.draft-item,.draft-list-body,[data-draft="true"]') ||
      shown(row, containers).length || row.parentElement?.closest(containers) ||
      !validTitle || models.get(row)?.blocked || models.get(row)?.shortTitleConflict ||
      shown(row, `${titles},[data-title],[data-work-title]`).length > 1 ||
      /草稿|已删除|已撤回|已取消|仅自己可见|已下架|私密|已过期|已撤销|违规/.test(stripCaption(text(row))))) return reject(`${labelName}作品标题、可见性或有效状态无法确认。`)

  const accountFields = '.CreatorHomePersonalProfile-name,.CreatorHomePersonalProfile-userName,header .user-nickname,.account-name,.user-name,.nickname,.finder-nickname,.finder-ui-desktop-menu__footer .account-info .name,.acount_box-nickname,.weui-desktop-person_info .weui-desktop_name,.d-topbar-default .user-info .name-box,[data-field="account"]'
  const names = all(`${accountFields},[data-account],[data-account-name]`).flatMap(el => {
    const owner = el.closest(containers)
    if (owner && owner !== row && !row.contains(owner)) return []
    return [...attrs(el, 'data-account data-account-name'), ...(el.matches(accountFields) ? [text(el)] : [])]
  })
  const expected = account ? [account] : accounts
  if (!Array.isArray(expected) || !expected.length) return reject('请先在发布账号中选择工作台账号。')

  const finalize = actualAccount => {
  if (!actualAccount) return reject(`${labelName}页面未读到当前账号，请确认已登录账号。`)
  if (!expected.every(name => typeof name === 'string') || !expected.some(name => name.trim() === actualAccount)) return reject(`${labelName}当前账号与工作台账号不一致，请核对登录账号。`)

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
        /已删除|已撤回|已取消|已下架|审核失败|审核未通过|审核不通过/.test(text(card).replace(text(links[0]),''))) return reject(`未确认这条公众号${wxKind}的状态和时间。`)
    const url = new URL(links[0].href, location.href)
    const beijing = t => new Date(t+28800000).toISOString().slice(0,16)
    const label = clean(text(clock[0]))
    if (card.closest('.weui-desktop-timer__list')) {
      // A scheduled item has a private preview URL, never a public ID or receipt.
      const cancel = shown(card, 'a.global_link_opr').filter(a => text(a) === '取消发表')
      const match = /^(今天|明天|后天)\s+([01]\d|2[0-3]):([0-5]\d)$/.exec(label)
      const badges = shown(card,'.weui-desktop-mass__status,.weui-desktop-mass__status_text,.review-status')
      const reviews = badges.map(text).filter(v => /^(审核中|正在审核|待审核|审核通过|已通过审核)$/.test(v))
      const review = unique(reviews.map(v => v.includes('通过') ? 'approved' : 'reviewing'))
      const notices = shown(card, '.weui-desktop-mass__status').map(el => text(el).split(/\n+/).map(v => v.trim()).filter(v => !reviews.includes(v)).join('')).filter(Boolean)
      if (reviews.length && !review || /已发表|已发布/.test(text(card).replace(text(links[0]),''))) return reject('公众号审核与定时发表状态冲突。')
      const notice = contentType === 'image_set' ? /^贴图无需开启群发通知$/ : /^已(?:开启|关闭)群发通知$/
      // The HTTPS dashboard also renders HTTP preview links. Never follow or return them.
      if ((!lookupToday && !scheduledAt) || !match || cancel.length !== 1 || native.length ||
          notices.length !== 1 || !notice.test(notices[0]) || status.some(el => !notice.test(text(el)) && !reviews.includes(text(el))) ||
          shown(card,'.weui-desktop-mass-media').length !== 1 || !['https:','http:'].includes(url.protocol) ||
          url.host !== host || url.pathname !== '/s' || !url.searchParams.get('tempkey') ||
          url.username || url.password) return reject('未确认公众号定时发表记录。')
      const day = beijing(now + ['今天','明天','后天'].indexOf(match[1])*86400000).slice(0,10)
      const at = `${day}T${match[2]}:${match[3]}`
      if (at <= beijing(now) || (scheduledAt && scheduledAt !== at)) return reject('公众号定时发表时间已过或与计划不符。')
      return {status:'booked', ...(review && {reviewStatus:review}), account:actualAccount, submittedAt:'', scheduledAt:at, url:'', platformWorkId:''}
    }
    if (/审核中|待审核|正在审核/.test(text(card).replace(text(links[0]),'')) || scheduledAt || native.length !== 1 || status.length !== 1 || text(status[0]) !== '已发表' ||
        text(card).replace(text(links[0]),'').includes('取消发表')) return reject(`未确认这条公众号${wxKind}的发表状态和时间。`)
    const data = new URL(native[0].href, location.href)
    if ([url,data].some(u => u.origin !== origin || u.username || u.password || u.hash) || url.search ||
        !/^\/s\/[\w-]{1,128}$/.test(url.pathname) || data.pathname !== '/cgi-bin/mpunderline') return null
    const param = name => data.searchParams.getAll(name).length === 1 ? data.searchParams.get(name) : ''
    const id = param('appmsg_id'), index = param('item_idx'), seconds = param('send_time')
    if (!/^[1-9]\d{0,19}$/.test(id) || !/^[1-9]\d{0,2}$/.test(index) || !/^[1-9]\d{9}$/.test(seconds)) return null
    const ms = Number(seconds)*1000
    if (ms > now) return reject('公众号发表时间不能晚于当前时间。')
    const today = beijing(now).slice(0,10)
    const matches = t => {
      const at = beijing(t), day = at.slice(0,10)
      if (label === at.replace('T',' ') || (day === today && label === `今天 ${at.slice(11)}`) ||
          (day === beijing(now-86400000).slice(0,10) && label === `昨天 ${at.slice(11)}`)) return true
      if (!explain || !lookupToday || !lookupHistory || day >= today) return false
      const weekday = '日一二三四五六'[new Date(t+28800000).getUTCDay()]
      const [,month,date] = day.split('-')
      return (day >= beijing(now-6*86400000).slice(0,10) && label === `星期${weekday} ${at.slice(11)}`) ||
        (day.slice(0,4)===today.slice(0,4) && label === `${Number(month)}月${Number(date)}日`)
    }
    // As in the dashboard reader, a photo's analytics clock may lag its display by one minute.
    let displayed = ms
    if (!matches(ms)) {
      if (contentType !== 'image_set' || !/:\d{2}$/.test(label) || !matches(ms-60000)) return reject('页面显示时间与公众号发表时间不一致。')
      displayed -= 60000
    }
    const at = beijing(displayed), day = at.slice(0,10)
    const historical = explain && lookupToday && lookupHistory && day < today
    if (displayed+1000 <= startedAt && !historical && !(lookupToday && day === today)) return reject('发表时间早于本次操作，未填入回执。')
    return {status:'published', ...(historical && {historical:true}), account:actualAccount, submittedAt:at, scheduledAt:'', url:url.href, platformWorkId:`${id}:${index}`}
  }

  const types = field(row, 'data-content-type data-type', '.content-type,.work-type,.note-type,.post-type,[data-field="type"],[data-field="contentType"]')
  const ids = field(row, 'data-work-id data-platform-work-id data-note-id data-aweme-id data-feed-id data-bvid data-object-id data-article-id', '.work-id,[data-field="platformWorkId"]')
  const model = models.get(row)
  const cells = pattern => columns(row,pattern).map(text).filter(v => v && !/^--?$/.test(v))
  if (creator && management.test(path)) {
    types.push(path.endsWith('/article') ? 'article' : 'video')
    ids.push(...cells(/^(作品|文章|视频)ID$/i))
    for (const cell of columns(row,titleColumn)) ids.push(...attrs(cell,'data-work-id'))
    if ([...cells(/^(可见范围|可见性|权限|隐私设置|作品权限|观看权限)$/), ...shown(row,'.video-item__privacy,.video-item__visibility').map(text)].some(v => !/^(公开|所有人可见|public)$/i.test(v))) return reject(`${labelName}作品可见范围无法确认。`)
    const cover = row.querySelector('img.video-item__cover__img')
    if (cover?.src) {
      const key = new URL(cover.src).searchParams.get('clientCacheKey')?.match(/^(3x[a-z0-9]+)(?:_cccev2\.jpg)?$/i)
      if (key) ids.push(key[1])
    }
  }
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
  // The list can re-render between MAIN and the isolated reader, even without a length change.
  if (platform === 'xhs' && model && (model.title !== title.trim() || !ids.includes(model.id))) return reject('小红书笔记与卡片不一致，请刷新笔记管理。')
  if (model?.id != null) ids.push(typeof model.id === 'string' || Number.isSafeInteger(model.id) ? String(model.id) : '')
  if (model?.type || (platform === 'xhs' && model)) types.push(model.type)
  if (shown(row, 'video,.weui-desktop-mass-video').length) types.push('video')
  const kinds = new Map([['视频','video'],['视频笔记','video'],['图文','image_set'],['图片','image_set'],['图文笔记','image_set'],['文章','article'],['长文','article'],['专栏','article']])
  if (unique(types.map(v => kinds.get(v) ?? v)) !== contentType) return reject(`${labelName}作品类型缺失或与备稿不符。`)

  if (['channels','douyin'].includes(platform) && contentType === 'article') return null
  const statuses = new Map([
    ...['已发布','已发表','发布成功','发表成功','已群发','published'].map(s => [s,'published']),
    ...['审核中','待审核','正在审核','queued'].map(s => [s,'queued']),
    ...['已预约','已定时','定时发布成功','预约成功','已设置定时发布','booked'].map(s => [s,'booked']),
    ...['发布失败','发表失败','审核未通过','审核不通过','failed'].map(s => [s,'failed']),
  ])
  const statusFields = '.video-item__status,.review-status,.upload-status,.status,.publish-status,.work-status,.post-status,.status-label,.feed-status,.weui-desktop-mass__status_text,.note-card__status,[class*="note-card__tag"],[class*="statusText"],[data-field="status"]'
  // A standalone 定时发布 can be an action. Require the complete dated label on this note.
  const nativeCard = platform === 'xhs' && row.matches('.note-card') && management.test(path)
  const states = field(row, 'data-status data-publish-status data-review-status data-upload-status', statusFields)
  const times = field(row, 'data-time', '.publish-time,.post-time,.time-label,.note-card__time,.weui-desktop-mass__time,[class*="creator-work-card__publish-"],time:not([datetime])')
  const schedules = field(row, 'data-scheduled-at', '.scheduled-at,.schedule-time,[data-field="scheduledAt"]')
  const submitted = field(row, 'data-submitted-at', '.submitted-at,.submit-time,[data-field="submittedAt"]')
  const published = field(row, 'data-published-at', '.published-at')
  if (creator) {
    states.push(...cells(/^(作品状态|发布状态|审核状态|文章状态|视频状态|状态)$/))
    schedules.push(...cells(/^(预约|定时|计划)(发布)?时间$/))
    submitted.push(...cells(/^(提交|送审|提交审核)时间$/))
    times.push(...cells(/^(发布时间|发表时间)$/))
    published.push(...cells(/^实际发布时间$/))
  }
  if (model?.states) {
    const filled = values => values.filter(v => v != null && v !== '' && v !== 0)
    states.push(...filled(model.states))
    schedules.push(...filled(model.scheduled).map(String))
    submitted.push(...filled(model.submitted).map(String))
    times.push(...filled([model.published]).map(String))
  }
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
  const beijingMin = ms => new Date(ms + 28800000).toISOString().slice(0, 16)
  if (dyCaption) {
    const blocks = shown(row,'[class*="creator-work-card__publish-"]')
    const lines = blocks.length===1 ? text(blocks[0]).split(/\n/).map(v=>v.trim()) : []
    const wall = lines.length && stamp(lines[0])
    if (!wall) return reject('抖音卡片的时间无法核实。')
    if (lines.length===2 && lines[1]==='定时发布') {
      // 140 的定时卡片常没有 schedule_time。只有同卡明确标注且时间戳吻合才接受。
      if (model.statusValue!==140 || !Number.isSafeInteger(model.created) || model.created*1000!==wall.ms || model.noSchedule) return reject('抖音定时标记与作品时间不一致。')
      nativeTimes.set(text(blocks[0]),wall)
      schedules.push(String(model.created))
    } else if (lines.length===1 && model.statusValue===102) {
      if (!Number.isSafeInteger(model.created) || beijingMin(model.created*1000)!==wall.minute) return reject('抖音实际发布时间与卡片不一致。')
    } else return reject('抖音作品状态与时间无法交叉核实。')
  }
  let channelsNativePublished = false
  if (platform === 'channels') {
    const effEls = shown(row, '.effective-time')
    if (effEls.length > 1) return reject('视频号审核、预约或发布状态冲突。')
    if (effEls.length === 1) {
      const m = /^将于\s*(20\d\d)年(\d{1,2})月(\d{1,2})日\s+([01]\d|2[0-3]):([0-5]\d)\s*发表$/.exec(text(effEls[0]))
      if (!m) return reject('视频号定时发表时间格式无法确认。')
      const wall = `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}T${m[4]}:${m[5]}`
      const ms = Date.parse(wall + ':00+08:00')
      if (!Number.isFinite(ms) || beijingMin(ms) !== wall) return reject('视频号定时发表时间无效。')
      if (shown(row, '.posted-info .time-label, .time-label, .post-data .data-item .count').length) return reject('视频号审核、预约或发布状态冲突。')
      if (model) {
        if (model.blocked || model.type !== 'video' || !Number.isSafeInteger(model.effectiveTime) ||
            model.effectiveTime % 60 !== 0 || model.effectiveTime * 1000 !== ms) {
          return reject('视频号定时发表时间或作品状态不一致，请核对视频管理。')
        }
      }
      states.push('booked')
      schedules.push(wall)
    } else if (model?.effectiveTime) {
      return reject('视频号作品存在未确认的定时信息，请核对视频管理。')
    } else if (!states.length && model?.id && /^export\/[\w-]{20,120}$/.test(model.id) &&
        model.status === 1 && (model.visibleType == null || model.visibleType === 1) && model.type === 'video' &&
        Number.isSafeInteger(model.createTime) && model.createTime * 1000 <= now) {
      const posted = shown(row, '.posted-info .time-label, .time-label')
      const actions = [...row.querySelectorAll('.opr, .opr *, .action-content')]
        .filter(el => !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
        .flatMap(el => (el.textContent || '').trim().split(/\s+/))
      const hasPlay = shown(row, '.post-data .data-item').some(metric =>
        (metric.querySelector('.weui-icon-outlined-eyes-on') || /播放(?:次数|量)/.test(text(metric))) &&
        /^(?:\d+|\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?[万亿])$/.test(text(shown(metric, '.count')[0] || { innerText: '' })))
      const parsedPosted = posted.length === 1 && stamp(text(posted[0]))
      if (parsedPosted && actions.includes('评论管理') && actions.includes('分享') && hasPlay &&
          beijingMin(model.createTime * 1000) === parsedPosted.minute) {
        states.push('published')
        channelsNativePublished = true
      }
    }
  }
  // A review badge describes moderation. Only a dated native schedule on the same note proves booking.
  const otherText = stripCaption(text(row))
  const reviewBadge = nativeCard && /审核中|正在审核/.test(otherText)
  const timeRows = nativeCard ? shown(row,'.note-card__row--time') : []
  const reviewing = reviewBadge && nativeTimes.size===1 && timeRows.length===1 && nativeTimes.has(text(timeRows[0])) &&
    shown(timeRows[0],'.note-card__schedule').filter(el=>text(el)==='定时发布').length===1 &&
    shown(timeRows[0],'.note-card__time').length===1 && row.hasAttribute('data-impression')
  if (reviewBadge && nativeTimes.size && !reviewing) return reject('笔记审核中，未能核实同一条笔记的定时发布时间。')
  if (nativeCard && nativeTimes.size && /审核失败|未通过|不通过|失败|取消|撤销|撤回|已发布|已公开|已过期/.test(otherText)) return reject('笔记的定时与其他状态冲突，请核对笔记管理。')
  // An unlabelled date in 全部 is ambiguous. Only the explicit 已发布 pane
  // can corroborate a native note without an individual publication badge.
  const publishedPane = nativeCard && explain && lookupToday && !scheduledAt && row.hasAttribute('data-impression') &&
    row.closest('.notes-container .d-tabs-pane > .content') && timeRows.length===1 &&
    shown(timeRows[0],'.note-card__time').length===1 && !shown(row,'.note-card__schedule').length &&
    !nativeTimes.size && !/审核中|待审核|失败|未通过|定时|撤回|已删除|仅自己可见|私密/.test(otherText) &&
    /^已发布(?:\s*[（(]?\d+[)）]?)?$/.test(unique(shown(row.closest('.notes-container'),'.tab-list .tab-item--active').map(text)) || '')
  if (publishedPane && !states.length) states.push('published')
  // Treat moderation, upload completion and release as independent evidence on one row.
  const phases = {}
  const phaseError = `${labelName}审核、预约或发布状态冲突。`
  const independent = platform !== 'xhs'
  if (independent) {
    if (/审核失败|审核未通过|未通过审核|审核不通过|发布失败|取消定时|已取消|已撤销|上传失败/.test(otherText)) return reject(phaseError)
    const labels = states.splice(0).flatMap(v => typeof v === 'string' ? v.split(/[\n·｜|]+/).map(s => s.trim()) : [''])
    const reviews = new Set()
    for (const value of labels) {
      if (/^(审核中|正在审核|待审核|reviewing|under review)$/i.test(value)) reviews.add('reviewing')
      else if (/^(审核通过|已通过审核|通过审核|approved)$/.test(value)) reviews.add('approved')
      else if (/^(上传成功|已上传|上传完成|uploaded)$/.test(value)) phases.uploadStatus = 'uploaded'
      else if (/^(已安排发布|待定时发布|定时中|待发布（定时）|已排程|scheduled)$/.test(value)) states.push('booked')
      else if (/^(定时发布|预约发布)$/.test(value) && (schedules.length || times.length)) states.push('booked')
      else if (/^(定时发布|预约发布|预约时间|定时发布时间)\s*[:：]?\s*20/.test(value)) schedules.push(value)
      else states.push(value)
    }
    if (reviews.size > 1) return reject(phaseError)
    if (reviews.size) phases.reviewStatus = [...reviews][0]
    if (schedules.length || times.some(v => /^(?:定时发布|预约发布|预约时间)/.test(v))) states.push('booked')
    if (!states.length && phases.reviewStatus === 'reviewing') states.push('queued')
    if (reviews.has('reviewing') && states.some(s => statuses.get(s)==='booked')) {
      for (let i=states.length-1;i>=0;i--) if (states[i]==='queued') states.splice(i,1)
    }
  }
  const status = unique(states.map(v => {
    if (nativeTimes.size && (nativeTimes.has(v) || v === '定时发布')) return 'booked'
    if (reviewing && ['审核中','正在审核'].includes(v)) return 'booked'
    return statuses.get(v)
  }))
  if (nativeCard && status === 'booked' && scheduledAt && [...nativeTimes.values()].some(t => t.minute !== scheduledAt)) return reject('小红书预约时间与本次计划不同，未填入结果。')
  if (!independent && status === 'queued' && states.some(v => /^(审核中|正在审核|待审核)$/.test(v))) phases.reviewStatus = 'reviewing'
  if (!status || status === 'published' && phases.reviewStatus === 'reviewing' || status === 'queued' && phases.reviewStatus === 'approved') return reject(phaseError)
  if (model?.noSchedule && status === 'booked' || model?.noReview && phases.reviewStatus === 'reviewing') return reject(phaseError)
  if (nativeCard && model?.scheduledMs > now && status !== 'booked') return reject(phaseError)
  if (scheduledAt && status !== 'booked') return reject(`${labelName}未确认计划中的预约。`)
  if (status === 'booked' && !scheduledAt && !nativeTimes.size && !independent) return reject(`${labelName}未确认预约时间。`)
  if (/未发布|未发表|待发布(?!（定时）)|预约中|发布中|提交中|定时待确认/.test(otherText)) return reject(phaseError)
  const labels = [...statuses.keys()].filter(s => /[\u4e00-\u9fff]/.test(s)).sort((a,b) => b.length - a.length)
  const mentions = otherText.match(new RegExp(labels.join('|'), 'g')) || []
  if (mentions.some(label => statuses.get(label) !== status && !((reviewing || phases.reviewStatus === 'reviewing') && statuses.get(label)==='queued'))) return reject(phaseError)

  const booked = status === 'booked'
  let historical = false
  if (published.length && status !== 'published') return reject(phaseError)
  const parsed = [...nativeTimes.values(), ...[...times, ...(booked ? schedules : [...submitted,...published])].filter(v => !nativeTimes.has(v)).map(stamp)]
  const submittedAt = unique(parsed.map(t => t?.minute))
  if (!submittedAt || new Set(parsed.filter(t => t.precision <= 1000).map(t => t.ms)).size > 1) return reject(`${labelName}${booked?'预约':'提交或发布'}时间缺失、格式错误或不一致。`)
  if (booked) {
    if (submitted.length && (!independent || submitted.some(v => !(stamp(v)?.ms <= now)))) return reject(`${labelName}提交时间无法核实。`)
    if ((scheduledAt && scheduledAt !== submittedAt) || parsed.some(t => t.ms <= now || t.ms % 60000)) return reject(`${labelName}预约时间已过、不精确到分钟或与计划不符。`)
    if (platform === 'xhs' && Number.isSafeInteger(model?.scheduledMs) && parsed.some(t => t.ms !== model.scheduledMs)) return reject('小红书预约时间与卡片数据不一致。')
    scheduledAt = submittedAt
  } else {
    const rangeError = `${labelName}提交或发布时间不在本次操作范围内。`
    if (schedules.length || parsed.some(t => t.ms > now)) return reject(rangeError)
    const outside = parsed.some(t => t.ms + t.precision <= startedAt &&
      !(lookupToday && (independent || publishedPane) && t.minute.slice(0,10) === beijingMin(now).slice(0,10)))
    if (outside) {
      if (!lookupHistory || !lookupToday || !dyCaption || scheduledAt || status !== 'published' || model.statusValue !== 102 ||
          model.type !== contentType || model.title !== title.trim() || model.created * 1000 > now ||
          typeof model.id !== 'string' || !/^[1-9]\d{15,19}$/.test(model.id)) return reject(rangeError)
      // The platform may expand a topic into a campaign tag. Never strip prose or accept a title prefix.
      const prose = normSpace(body)
      const caption = normSpace(model.description)
      const matches = [prose, normSpace(`${title} ${body}`)].some(value => caption === value ||
        caption.startsWith(value + ' ') && caption.slice(value.length + 1).split(' ').every(tag => /^#[^#\s]+$/u.test(tag)))
      if (prose.length < 12 || !matches) return reject('抖音历史作品正文不足或与备稿不一致，未填入回执。')
      historical = true
    }
  }

  // Only accept direct, platform-specific public paths. Never forward query credentials.
  const links = [...attrs(row, 'data-url data-public-url'), ...shown(row, 'a[href]').map(el => el.href)]
  const urls = []
  for (const link of links) {
    let u
    const invalidLink = `${labelName}作品链接不是有效的公开地址。`
    try { u = new URL(link) } catch { return reject(invalidLink) }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash || u.search) return reject(invalidLink)
    const patterns = {
      zhihu: contentType === 'article' ? /^zhuanlan\.zhihu\.com\/p\/([1-9]\d{0,31})$/ : /^www\.zhihu\.com\/(?:zvideo|pin)\/([1-9]\d{0,31})$/,
      kuaishou: /^www\.kuaishou\.com\/short-video\/([A-Za-z0-9][\w-]{0,127})$/,
      wechat: /^mp\.weixin\.qq\.com\/s\/([\w-]{1,128})$/,
      xhs: /^www\.xiaohongshu\.com\/(?:explore|discovery\/item)\/([a-fA-F0-9]{24})$/,
      channels: /^(?:channels\.weixin\.qq\.com\/(?:web\/)?feed|weixin\.qq\.com\/sph)\/([\w-]{1,128})$/,
      douyin: contentType === 'video' ? /^www\.douyin\.com\/video\/([1-9]\d{0,19})$/ : /^www\.douyin\.com\/note\/([1-9]\d{0,19})$/,
      bilibili: contentType === 'video' ? /^www\.bilibili\.com\/video\/(BV[\da-zA-Z]{10})$/ : contentType === 'article' ? /^www\.bilibili\.com\/read\/(cv[1-9]\d{0,19})$/ : /^t\.bilibili\.com\/([1-9]\d{0,19})$/,
    }
    const match = patterns[platform].exec(u.hostname + u.pathname.replace(/\/$/, ''))
    if (!match) return reject(invalidLink)
    ids.push(match[1])
    urls.push(u.href)
  }
  const platformWorkId = unique(ids)
  const formats = { zhihu:/^[1-9]\d{0,31}$/,kuaishou:/^[A-Za-z0-9][\w-]{0,127}$/,channels:/^(?:export\/)?[\w-]{1,128}$/, xhs: /^[a-f\d]{24}$/i, douyin: /^[1-9]\d{0,19}$/, bilibili: contentType === 'video' ? /^BV[\da-zA-Z]{10}$/ : contentType === 'article' ? /^cv[1-9]\d{0,19}$/ : /^[1-9]\d{0,19}$/ }
  if (typeof platformWorkId !== 'string' || !(formats[platform] ?? /^[\w-]{1,128}$/).test(platformWorkId) ||
      /^(?:0+|null|undefined)$/i.test(platformWorkId) || new Set(urls).size > 1) return reject(`${labelName}作品 ID 缺失、格式错误或与链接冲突。`)
  if (status === 'published' && !urls.length && publishedPane) urls.push(`https://www.xiaohongshu.com/explore/${platformWorkId}`)
  if (status === 'published' && !urls.length && dyCaption && model.statusValue===102) urls.push(`https://www.douyin.com/${contentType==='video'?'video':'note'}/${platformWorkId}`)
  if (status === 'published' && !urls.length && platform === 'kuaishou' && model?.id && /^3x[a-z0-9]+$/i.test(platformWorkId)) urls.push(`https://www.kuaishou.com/short-video/${platformWorkId}`)
  if (status === 'published' && !urls.length && !channelsNativePublished) return reject(`${labelName}缺少可核实的公开链接。`)
  const platformTitle = platform === 'channels' && model?.title ? model.title : ''
  return { status, ...phases, ...(historical && {historical:true}), ...(reviewing && {reviewing:true}), ...(platformTitle && {platformTitle}), account: actualAccount, submittedAt: scheduledAt ? '' : submittedAt, scheduledAt, url: booked ? '' : urls[0] || '', platformWorkId }
  }
  if (dyCaption) {
    const href=location.href, snapshot=text(row)
    return fetch(`${origin}/web/api/media/user/info/`, {credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
      .then(async response=>{
        const data=response.ok && await response.json()
        const user=data.status_code===0 && data.user
        if (!user || typeof user.uid!=='string' || !/^[1-9]\d{0,19}$/.test(user.uid) || user.uid!==dyModel.owner || typeof user.nickname!=='string' || names.some(n=>n!==user.nickname.trim())) return reject('抖音登录账号与作品作者不一致或无法核实。')
        if (location.href!==href || !row.isConnected || !visible(row) || snapshot!==text(row) || all(containers).length!==projections.length) return reject('抖音作品列表已变化，请重新读取。')
        return finalize(user.nickname.trim())
      }).catch(()=>reject('无法核实抖音登录账号，请刷新内容管理后重试。'))
  }
  if (platform === 'channels' && typeof self !== 'undefined' && self.location?.origin === origin) {
    const href = location.href
    return fetch(`${origin}/cgi-bin/mmfinderassistant-bin/auth/auth_data`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: '{}', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
    }).then(async response => {
      if (!response.ok) return reject('无法核实视频号登录账号，请确认已登录并刷新管理页后重试。')
      const payload = await response.json()
      const user = payload?.errCode === 0 ? payload.data?.finderUser : null
      const nickname = typeof user?.nickname === 'string' ? user.nickname.trim() : ''
      const uniqId = typeof user?.uniqId === 'string' ? user.uniqId.trim() : ''
      if (!nickname || !/^[A-Za-z0-9_-]{1,128}$/.test(uniqId) || location.href !== href) {
        return reject('无法核实视频号登录账号，请确认已登录并刷新管理页后重试。')
      }
      if (names.length && names.some(name => name !== nickname)) {
        return reject('视频号页面显示账号与当前登录账号不一致，请刷新页面后重试。')
      }
      return finalize(nickname)
    }).catch(() => reject('无法核实视频号登录账号，请确认已登录并刷新管理页后重试。'))
  }
  return finalize(unique(names))
}

// Studio exposes schedule timestamps on the row's Polymer model in the page world.
// No desk data or privileges enter that world. Validate the projection again in the panel.
export function studioRows() {
  if (location.origin !== 'https://studio.youtube.com') return null
  const route = /^\/channel\/(UC[\w-]{22})\/videos\/(upload|short)\/?$/.exec(location.pathname)
  if (!route) return null
  const shown = (root,selector) => [...root.querySelectorAll(selector)].filter(n => n.getClientRects().length && n.checkVisibility({visibilityProperty:true}))
  if (shown(document,'ytcp-uploads-dialog').length) return {editing:true}
  const names = new Set(shown(document,'ytcp-navigation-drawer :is(#channel-title,#channel-name,#entity-name)').map(n=>n.innerText.trim()).filter(n=>n && !/^(我的频道|频道内容|Your channel|Channel content)$/i.test(n)))
  const sections = shown(document,'ytcp-video-section-content')
  if (names.size !== 1 || sections.length !== 1) return null
  const rows = shown(sections[0],'ytcp-video-row').map(row=>{
    const links = shown(row,'#video-title')
    const link = links.length === 1 && links[0]
    const v = row.video || row.data?.video
    const schedules = v?.scheduledPublishingDetails?.scheduledPublishings
    return {title:link?.innerText?.trim(),id:link?.origin===location.origin && /^\/video\/([\w-]{11})\/edit\/?$/.exec(link.pathname)?.[1],
      channel:v?.channelId,videoId:v?.videoId,videoTitle:v?.title,privacy:v?.privacy,draft:v?.draftStatus,isDraft:v?.isDraft,
      label:row.querySelector('.tablecell-visibility')?.innerText?.trim(),published:v?.timePublishedSeconds,created:v?.timeCreatedSeconds,
      scheduled:schedules?.length===1 ? schedules[0].scheduledTimeSeconds : null,action:schedules?.[0]?.action,
      state:schedules?.[0]?.status,hasSchedule:!!v?.scheduledPublishingDetails,videoStatus:v?.status,review:v?.reviewStatus,
      otherTimes:[v?.timeScheduledPublishSeconds,v?.scheduledPublishTimeSeconds,v?.timeScheduledSeconds].filter(Boolean)}
  })
  return rows.length ? {account:[...names][0],channel:route[1],short:route[2]==='short',rows} : null
}

export function studioResult(view, args, path, now=Date.now()) {
  const reject = reason => ({reason})
  if (!view) return null
  if (view.editing) return reject('上传窗口仍在打开，请在频道内容中核对保存后的结果。')
  const route = /^\/channel\/(UC[\w-]{22})\/videos\/(upload|short)\/?$/.exec(path)
  if (!route || view.channel!==route[1] || !Array.isArray(view.rows) || !args.accounts.includes(view.account) ||
      (args.account && args.account!==view.account)) return reject('YouTube 频道与登记账号不一致。')
  const clean = s => typeof s==='string' ? s.normalize('NFC').replace(/\s+/gu,' ').trim() : ''
  const title = clean(args.title)
  const matches = view.rows.filter(r=>title && (clean(r?.title)===title || clean(r?.videoTitle)===title))
  if (matches.length!==1) return reject(matches.length ? 'YouTube 有多条同名视频，请核对视频 ID。' : '未找到同名视频，请核对频道内容中的视频或 Shorts 列表。')
  const [v]=matches
  if (v.channel!==view.channel || typeof v.id!=='string' || !/^[\w-]{11}$/.test(v.id) || v.id!==v.videoId ||
      clean(v.title)!==title || clean(v.videoTitle)!==title || view.rows.filter(r=>r?.videoId===v.id).length!==1 ||
      v.draft!=='DRAFT_STATUS_NONE' || v.isDraft || /FAILED|REJECTED|DELETED|ERROR/.test(v.videoStatus) || /草稿|Draft|失败|Failed|已删除|Removed/i.test(v.label)) return reject('YouTube 视频仍为草稿，或标题、频道、视频 ID 无法核实。')
  const millis = value => /^\d{10}$/.test(String(value)) ? Number(value)*1000 : NaN
  const local = ms => new Date(ms+28800000).toISOString().slice(0,16)
  const recent = ms => Number.isFinite(ms) && ms<=now && (ms+999>=args.startedAt || args.lookupToday && local(ms).slice(0,10)===local(now).slice(0,10))
  const base={platformWorkId:v.id,account:view.account,platformTitle:v.title}
  const review = String(v.review || '').toUpperCase().replace(/^VIDEO_REVIEW_STATUS_/, '')
  if (/FAILED|REJECTED|DENIED/.test(review) || /审核失败|未通过|已取消|Cancelled|Rejected/i.test(v.label)) return reject('YouTube 审核或预约状态冲突，请核对频道内容。')
  if (/^(IN_REVIEW|UNDER_REVIEW|REVIEWING)$/.test(review)) base.reviewStatus='reviewing'
  if (review==='APPROVED') base.reviewStatus='approved'
  if (v.videoStatus==='VIDEO_STATUS_UPLOADED') base.uploadStatus='uploaded'
  if (v.otherTimes?.some(t=>String(t)!==String(v.scheduled)) || base.reviewStatus==='reviewing' && !v.hasSchedule) return reject('YouTube 预约时间或审核状态无法确认。')
  if (v.hasSchedule) {
    const ms=millis(v.scheduled)
    if (!['VIDEO_PRIVACY_PRIVATE','VIDEO_PRIVACY_SCHEDULED'].includes(v.privacy) || v.action!=='SCHEDULED_PUBLISHING_ACTION_SET_PUBLIC' ||
        v.state!=='SCHEDULED_PUBLISHING_STATUS_SCHEDULED' || !(ms>now) || ms%60000 || /^(公开|已公开|Public)$/i.test(v.label) ||
        (args.scheduledAt ? args.scheduledAt!==local(ms) : !recent(millis(v.created)))) return reject('YouTube 预约未确认，或时间与本次操作不符。')
    return {...base,status:'booked',scheduledAt:local(ms),submittedAt:'',url:''}
  }
  const ms=millis(v.published)
  if (v.privacy!=='VIDEO_PRIVACY_PUBLIC' || !/^(公开|已公开|Public)$/i.test(v.label) || !recent(ms) ||
      args.scheduledAt && local(ms)<args.scheduledAt) return reject('YouTube 尚未确认公开时间或有效预约。')
  return {...base,status:'published',scheduledAt:'',submittedAt:local(ms),url:`https://www.youtube.com/${route[2]==='short'?'shorts/':'watch?v='}${v.id}`}
}
