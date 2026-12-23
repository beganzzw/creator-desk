import { statusEvidence } from './sync-status-list.mjs'

// The caller brackets these manager reads with inspectAccount in one isolated session.
const fail = (reason = 'unverified_result') => { throw Error(reason) }

// Serialized by Ego. Read only the fixed manager route, never follow work links.
function snapshot({ origin, path, platform, nativeId, name }) {
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(el =>
    el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
  const text = el => el?.innerText?.trim() || ''
  if (platform === 'kuaishou' && ['https://passport.kuaishou.com','https://id.kuaishou.com'].includes(location.origin)) return { error:'login_required' }
  if (location.origin !== origin) return { error:'unverified_result' }
  if (/^\/(signin|login|passport)(\/|$)/.test(location.pathname) || shown(document,'.SignFlow,.SignFlowHomepage,input[autocomplete="current-password"]').length ||
      /^(扫码登录|快手扫码登录|请先登录|登录后查看|登录或注册|验证码登录|密码登录)\s*$/mu.test(text(document.body))) return { error:'login_required' }
  if (location.pathname.replace(/\/$/,'') !== path || location.search || location.hash) return { error:'unverified_result' }
  const names = platform === 'kuaishou' ? 'header .user-name,header .user-nickname,.user-info .user-name,.user-info .nickname,.account-info .account-name' : '.CreatorHomePersonalProfile-name,.CreatorHomePersonalProfile-userName'
  if (shown(document,names).some(el => text(el) && text(el) !== name)) return { error:'account_mismatch' }
  const cards = platform === 'kuaishou' ? shown(document,'.video-item') : []
  const titleLabel = /^(作品|作品名称|作品信息|视频|视频名称|视频标题|文章|文章标题|标题|内容|内容标题)$/
  const tables = shown(document,'table').map(table => ({table, labels:shown(table,'thead th').map(text)}))
    .filter(({labels}) => labels.some(label => titleLabel.test(label)))
  if (tables.length > 1 || (tables.length && cards.length)) return { error:'unverified_result' }
  const rows = []
  for (const card of cards) {
    const v = card.__vue__?.videoInfo ?? card.__vue__?.$props?.videoInfo ?? {}
    const cover = card.querySelector('img.video-item__cover__img')
    let coverId
    try { coverId = new URL(cover.getAttribute('src'),location.href).searchParams.get('clientCacheKey')?.match(/^(3x[a-z0-9]+)(?:_cccev2\.jpg)?$/i)?.[1] } catch { /* optional */ }
    const tags = shown(card,'.video-item__status').map(text)
    const blocked = shown(card,'.video-item__visibility,.video-item__privacy').some(el => !/^(公开|所有人可见)$/.test(text(el))) ||
      [v.isPrivate,v.private,v.isDraft,v.draft,v.isDeleted,v.isHidden,v.onlySelf,v.privateStatus,v.isOnlySelf].some(x => x && x !== '0') ||
      (v.isPublic != null && ![true,1,'1'].includes(v.isPublic)) ||
      [v.visibility,v.privacy].some(x => x != null && !['public','公开','所有人可见'].includes(x))
    rows.push({ ids:[v.workId,coverId,card.dataset.workId], owners:[v.userId,v.authorId,v.author?.id,v.author?.userId,v.ownerId,card.dataset.userId],
      title:v.title, tags:[...tags,v.statusText,v.publishStatusText,v.reviewStatusText,v.uploadStatusText,typeof v.status === 'string' && !/^\d+$/.test(v.status) ? v.status : null], blocked,
      published:[v.publishTime], scheduled:[v.scheduleTime,v.scheduledPublishTime,v.timerPublishTime], reviewing:[v.submitTime,v.reviewSubmitTime] })
  }
  if (tables.length) {
    const [{table,labels}] = tables
    for (const tr of shown(table,'tbody tr')) {
      if (tr.cells.length !== labels.length) {
        if (!/^(暂无数据|暂无作品|暂无内容)$/.test(text(tr))) rows.push(null)
        continue
      }
      const fields = re => labels.flatMap((label,i) => re.test(label) ? [text(tr.cells[i])] : [])
      const cell = tr.cells[labels.findIndex(label => titleLabel.test(label))]
      const links = shown(cell,'a[href]')
      const title = text(cell.querySelector('[class*="title" i]') || links.find(el => text(el)) || cell)
      rows.push({ title, links:links.map(a => a.href), ids:[tr.dataset.workId,cell.dataset.workId,...fields(/^(作品|文章|视频)ID$/i)],
        owners:[tr.dataset.authorId,tr.dataset.userId,tr.dataset.ownerId,cell.dataset.authorId,...fields(/^(作者|用户)ID$/i)],
        tags:[...fields(/^(作品状态|发布状态|审核状态|上传状态|文章状态|视频状态|状态)$/),
          ...fields(/^(可见范围|可见性|权限|隐私设置|作品权限|观看权限)$/).map(s => /^(公开|所有人可见|public)$/i.test(s) ? '' : '不可确认'),
          ...shown(cell,'[class*="status" i],[class*="privacy" i],[class*="visibility" i]').map(text)],
        published:fields(/^(实际发布时间|发布时间|发表时间)$/), scheduled:fields(/^(预约|定时|计划)(发布)?时间$/), reviewing:fields(/^(提交|送审|提交审核)时间$/) })
    }
  }
  if (rows.some(r => r?.owners.some(id => typeof id === 'number' && !Number.isSafeInteger(id)))) return { error:'unverified_result' }
  if (rows.some(r => r?.owners.some(id => id != null && String(id) !== nativeId))) return { error:'account_mismatch' }
  const all = shown(document,'.ant-tabs-tab-active,.el-tabs__item.is-active,[role="tab"][aria-selected="true"]')
    .map(el => text(el).match(/^全部(?:作品|内容|视频|文章)?\s*[（(](\d+)[)）]$/)?.[1]).filter(Boolean)
  const total = all.length === 1 ? Number(all[0]) : null
  if (platform==='zhihu' && !rows.length && !tables.length && !total) {
    const empty = path.endsWith('/zvideo') ? '看来你还没拍过视频，现在拍一个吧' : '看来你还没写过文章，现在写一个吧'
    if (text(document.body).split('\n').some(t=>t.trim()===empty)) return {rows:[],total:0,number:1,next:null}
  }
  if (!rows.length && !/^(暂无数据|暂无作品|暂无内容|暂无视频|暂无文章)$/m.test(text(document.body))) return null
  const pagers = shown(document,'.ant-pagination,.el-pagination')
  const active = shown(document,'.ant-pagination-item-active,.el-pagination .number.is-active,.el-pagination .number.active')
  const number = !pagers.length ? 1 : active.length === 1 ? Number(text(active[0])) : null
  const next = ['.ant-pagination li.ant-pagination-next','.el-pagination .btn-next'].find(selector => {
    const buttons = shown(document,selector)
    return buttons.length === 1 && !buttons[0].closest('[disabled],[aria-disabled="true"],.ant-pagination-disabled,.disabled')
  })
  return { rows,total,number,next:pagers.length === 1 ? next : null }
}

function beijing(value) {
  let ms
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null
  if (/^\d{10}(?:\d{3})?$/.test(String(value))) ms = Number(value) * (String(value).length === 10 ? 1000 : 1)
  else {
    const match = typeof value === 'string' && value.match(/^(20\d\d)(?:-(\d\d)-(\d\d)|年(\d{1,2})月(\d{1,2})日)[ T](\d\d:[0-5]\d)(:[0-5]\d)?(Z|[+-]\d\d:\d\d)?$/)
    if (!match) return null
    const [,year,m,d,month,day,clock,seconds = ':00',zone = '+08:00'] = match
    const wall = `${year}-${(m || month).padStart(2,'0')}-${(d || day).padStart(2,'0')}T${clock}${seconds}`
    const date = new Date(wall+'Z')
    if (!Number.isFinite(+date) || !date.toISOString().startsWith(wall)) return null
    ms = Date.parse(wall+zone)
  }
  if (!Number.isFinite(ms)) return null
  const time = new Date(ms+28800000).toISOString().slice(0,16).replace('T',' ')
  return time.startsWith('20') ? time : null
}

function parse(raw, { platform,contentType }) {
  if (!raw || raw.blocked || typeof raw.title !== 'string' || !raw.title.trim()) return null
  const ks = platform === 'kuaishou'
  const pattern = ks ? /^[A-Za-z0-9][\w-]{0,127}$/ : /^[1-9]\d{0,31}$/
  const ids = new Set()
  for (const id of raw.ids) {
    if (id == null || id === '') continue
    if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || !pattern.test(id)) return null
    ids.add(String(id))
  }
  const prefix = ks ? 'https://www.kuaishou.com/short-video/' : contentType === 'article' ? 'https://zhuanlan.zhihu.com/p/' : 'https://www.zhihu.com/zvideo/'
  const urls = new Set()
  for (const href of raw.links || []) {
    const clean = href.split(/[?#]/)[0].replace(/\/$/,'')
    const base = !ks && contentType === 'video' && clean.startsWith('https://www.zhihu.com/pin/') ? 'https://www.zhihu.com/pin/' : prefix
    const id = clean.slice(base.length)
    if (!clean.startsWith(base) || !pattern.test(id)) return null
    ids.add(id)
    urls.add(clean)
  }
  if (ids.size !== 1 || urls.size > 1) return null
  const [id] = ids
  const evidence = statusEvidence(raw.tags.filter(Boolean).flatMap(t => typeof t === 'string' ? t.split(/\n+/).map(s => s.trim()) : [t]), { strict:true })
  if (!evidence?.status) return null
  const { status } = evidence
  const row = { id,title:raw.title.trim(),contentType,...evidence }
  if (status === 'failed' || status === 'cancelled') return row
  const filled = values => values.filter(v => v != null && v !== '' && v !== '-' && v !== '--' && v !== 0)
  const values = filled(raw[status])
  if (status === 'scheduled' && !values.length) values.push(...filled(raw.published))
  const times = new Set(values.map(beijing))
  const [time] = times
  if (times.size !== 1 || !time || (Date.parse(time.replace(' ','T')+'+08:00') > Date.now()) !== (status === 'scheduled')) return null
  if (status === 'published' && !ks && !urls.size) return null
  return { ...row,time,...(status === 'published' && {url:[...urls][0] || prefix+id}) }
}

async function readScope(page, ctx) {
  await page.goto(ctx.origin+ctx.path)
  const rows = [], seen = new Map()
  let total, previous, valid = true
  for (let n=1; n<=50; n++) {
    let view
    for (let attempt=0; attempt<20; attempt++) {
      const sample = await page.evaluate(snapshot,ctx)
      if (sample?.error) fail(sample.error)
      if (sample && (n === 1 || sample.number === n && JSON.stringify(sample.rows) !== previous)) { view = sample; break }
      if (page.waitForTimeout) await page.waitForTimeout(250)
      else await new Promise(resolve => setTimeout(resolve,250))
    }
    if (!view) break
    previous = JSON.stringify(view.rows)
    if (n === 1) total = view.total
    valid &&= view.number === n && total === view.total
    for (const raw of view.rows) {
      const row = parse(raw,ctx)
      if (!row) { valid = false; continue }
      if (seen.has(row.id)) { valid = false; seen.set(row.id,false); continue }
      seen.set(row.id,true)
      rows.push(row)
    }
    if (!view.next) return {rows:rows.filter(r => seen.get(r.id)),complete:valid && total === rows.length}
    if (view.number !== n || n === 50 || !view.rows.length) break
    await page.click(view.next,{label:'读取下一页作品'})
  }
  if (!previous) fail()
  return {rows:rows.filter(r => seen.get(r.id)),complete:false}
}

export async function readCreatorList(page,{platform,nativeId,name,targets = []}) {
  const ks = platform === 'kuaishou'
  if ((!ks && platform !== 'zhihu') || typeof nativeId !== 'string' || !(ks ? /^[1-9]\d{0,19}$/ : /^[a-f\d]{32}$/i).test(nativeId) ||
      typeof name !== 'string' || !name.trim() || !Array.isArray(targets)) fail()
  const types = ks ? ['video'] : ['video','article']
  // Targets select manager scopes only. Keep all rows for duplicate-title detection.
  const scopes = targets.length ? types.filter(type => targets.some(t => t?.contentType === type)) : types
  if (!scopes.length || targets.some(t => !types.includes(t?.contentType))) fail()
  const results = []
  try {
    for (const contentType of scopes) results.push(await readScope(page,{platform,nativeId,name,contentType,
      origin:ks ? 'https://cp.kuaishou.com' : 'https://www.zhihu.com',
      path:ks ? '/article/manage/video' : `/creator/manage/creation/${contentType==='video'?'zvideo':'article'}` }))
  } catch (e) { fail(['login_required','account_mismatch'].includes(e?.message) ? e.message : undefined) }
  const complete = results.every(r => r.complete)
  return {rows:results.flatMap(r => !complete && r.complete ? r.rows.map(row => ({...row,complete:true})) : r.rows),complete}
}
