/* Server protocol • ego-browser nodejs -e "await import(<module file URL>)".
 * URL.searchParams.set('job', absolutePrivateTempJsonPath). Runner owns/deletes file.
 * JSON {platform,account,accountBinding?:{version:1,id,platform,account,profileId,profileName,nativeType,nativeId,displayName,verifiedAt,revision},mode:'works'|'account'|'followers',collectFollowers?:boolean,interactive:boolean,works:[{workId,id?:platformNativeId,title,platformTitle?,body?,url?}],taskSpaceId?:number,pageLabel?:'p1'}.
 * Bound tasks verify the selected Profile and native identity before reading and on a disposable identity Page afterwards.
 * Their result keeps canonical account for storage, sourceAccount for the original catalog label,
 * observedAccount for the live name, and the original accountBinding.
 * interactive:false is unattended. Resume interactively with the same job and both space fields.
 * keepOnRetry:true delegates a resumed page again if the first attempt fails transiently.
 * Read TRAFFIC_PLATFORM_JSON=<one JSON object> on stdout or stderr.
 * ok {status:'ok',platform,platformName,account,complete,rows:[{id:string|null,title,url?,metrics:{中文指标:number|null},units:{中文指标:string},source:string}],skipped:[{workId,reason}]}.
 * id is native only (null when unavailable). Server owns final catalog matching. complete indicates verified source coverage.
 * Account-wide discovery: bilibili, douyin, xhs. Works mode reports observed matches and explicit skips separately.
 * Optional follower {account,accountId?,total,source,capturedAt,history?:[{date,total,source?,approximate?}]} is independent of work rows.
 * Other results {status:'awaiting_login',taskSpaceId,pageLabel}, {status:'login_required'}, {status:'error',reason}.
 * Never infer zeros, dates or removals from missing rows/metrics. Unsupported platform: error unsupported_platform.
 * WeChat /s/<slug> and /s?__biz=...&mid=...&idx=... are public article URLs in distinct namespaces.
 * WeChat native IDs use appmsg_id:item_idx. A public slug is never treated as a message ID.
 * Verification: live creator work lists on Channels and MP, empty uploads/Shorts/live on YouTube,
 * unattended logged-out Kuaishou/Zhihu. Isolated populated-row fixtures cover the latter three.
 * Protocol fixtures exercise delegated-space resume/replay, ambiguous titles, explicit reader skips,
 * null vs measured zero, official-article query allowlisting, and dedicated reader source labels.
 */
import { readerReason as safeReason, temporaryReaderReasons } from './traffic-reader-errors.mjs'
import { accountEntries, inspectAccount } from './browser-account-session.mjs'
import { readStickerTraffic, verifiedManageUrl } from './sticker-albums.mjs'
import { open, lstat } from 'node:fs/promises'
import { metricUnits as units } from '../traffic-metrics.mjs'
import { isAbsolute } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

const platforms = {
  channels:['微信视频号','视频号助手 · 视频管理'], wechat:['微信公众号','微信公众平台 · 发表记录'],
  youtube:['YouTube','YouTube Studio · 频道内容'], kuaishou:['快手','快手创作者服务平台 · 作品管理'],
  zhihu:['知乎','知乎创作中心 · 内容管理'], stickers:['微信表情开放平台','微信表情开放平台 · 我的作品 · 专辑'],
  bilibili:['B站','哔哩哔哩创作中心 · 稿件管理'], douyin:['抖音','抖音创作者中心 · 作品管理'],
  xhs:['小红书','小红书创作服务平台 · 笔记管理'],
}
const domestic = new Set(['bilibili','douyin','xhs'])
const fail = reason => { throw new Error(reason) }
const safeText = (s,max) => typeof s === 'string' && s.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s)
const normalized = s => s?.replace(/\s+/gu,' ').trim() || ''

async function jobInput() {
  const q = new URL(import.meta.url).searchParams, path = q.get('job')
  if ([...q].length !== 1 || !path || !isAbsolute(path) || /^(?:\\\\|\/\/)/.test(path)) fail('invalid_job_path')
  let job
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 16*1024*1024 || (process.platform !== 'win32' && (info.mode & 0o077))) fail('invalid_job_file')
    const file = await open(path,'r')
    try { job = JSON.parse((await file.readFile('utf8')).replace(/^\uFEFF/,'')) } finally { await file.close() }
  } catch { fail('invalid_job_file') }
  if (!job || !Object.hasOwn(platforms, job.platform)) fail('unsupported_platform')
  if (!['works','account','followers'].includes(job.mode) || typeof job.interactive !== 'boolean' || !safeText(job.account,128) || !job.account.trim() ||
      /[\r\n]/.test(job.account) || !Array.isArray(job.works) || job.works.length > 20000 || (job.mode === 'works' && !job.works.length)) fail('invalid_job')
  if (job.contentType != null && !['video','image_set','article'].includes(job.contentType)) fail('invalid_job')
  if (job.mode === 'account' && !domestic.has(job.platform)) fail('unsupported_account_mode')
  const ids = new Set()
  for (const w of job.works) {
    if (!w || !safeText(w.workId,256) || !w.workId.trim() || /[\r\n]/.test(w.workId) || ids.has(w.workId) || !safeText(w.title,2000) ||
        [['id',256],['url',8192],['body',100000],['platformTitle',2000]].some(([k,max])=>w[k]!=null && !safeText(w[k],max))) fail('invalid_job')
    ids.add(w.workId)
  }
  if (job.sourceAccount != null && (!safeText(job.sourceAccount,128) || !job.sourceAccount.trim() || /[\r\n]/.test(job.sourceAccount))) fail('invalid_job')
  if (job.accountBinding != null) {
    const b = job.accountBinding
    const bindingText = value => safeText(value,256) && value.trim().length > 0 && !/[\r\n]/.test(value)
    if (b.version !== 1 || b.platform !== job.platform || b.account !== job.account ||
        !['id','profileId','profileName','nativeType','nativeId','displayName','verifiedAt'].every(key => bindingText(b[key])) ||
        !Number.isSafeInteger(b.revision) || b.revision < 1) fail('invalid_job')
  }
  if ('taskSpaceId' in job || 'pageLabel' in job) {
    if (!job.interactive || !Number.isSafeInteger(job.taskSpaceId) || job.taskSpaceId < 1 || job.pageLabel !== 'p1') fail('invalid_resume')
  }
  return job
}

function publicLink(platform, raw) {
  let u
  try { u = new URL(raw) } catch { return null }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null
  if (platform === 'wechat' && u.hostname === 'mp.weixin.qq.com') {
    if (/^\/s\/[\w-]{1,200}$/.test(u.pathname)) return u.origin + u.pathname
    if (u.pathname !== '/s') return null
    const article = new URL('/s',u.origin)
    for (const [key,pattern] of [['__biz',/^[\w+/=-]{1,128}$/],['mid',/^\d{1,24}$/],['idx',/^\d{1,8}$/]]) {
      const vs = u.searchParams.getAll(key)
      if (vs.length !== 1 || !pattern.test(vs[0])) return null
      article.searchParams.set(key,vs[0])
    }
    return article.href
  }
  if (platform === 'zhihu' && u.origin === 'https://www.zhihu.com' && /^\/creator\/analytics\/work\/pin\/\d+\/?$/.test(u.pathname)) {
    return 'https://www.zhihu.com/pin/' + u.pathname.match(/\d+\/?$/)[0].replace(/\/$/,'')
  }
  if (platform === 'youtube') {
    const id = u.hostname === 'youtu.be' ? u.pathname.slice(1) : ['www.youtube.com','youtube.com'].includes(u.hostname) ?
      (u.pathname === '/watch' && u.searchParams.getAll('v').length === 1 ? u.searchParams.get('v') : u.pathname.match(/^\/shorts\/([\w-]+)$/)?.[1]) : null
    return /^[\w-]{11}$/.test(id||'') ? `https://www.youtube.com/watch?v=${id}` : null
  }
  const rules = { bilibili:['bilibili.com',/^\/video\/(?:BV[\w]{10}|av\d+)$/], douyin:['douyin.com',/^\/(?:video|note)\/\d+$/],
    xhs:['xiaohongshu.com',/^\/(?:explore|discovery\/item)\/[0-9a-f]{24}$/i], kuaishou:['kuaishou.com',/^\/short-video\/[\w-]+$/],
    stickers:['sticker.weixin.qq.com',/^\/album\/[\w-]+$/],
    zhihu:['zhihu.com',/^\/(?:pin|zvideo|video)\/\d+$/], channels:['channels.weixin.qq.com',/^\/platform\/post\/detail\/[\w-]+$/] }
  const rule = rules[platform], path = u.pathname.replace(/\/$/,'')
  if (rule && u.hostname.replace(/^www\./,'')===rule[0] && rule[1].test(path)) return u.origin+path
  return null
}

function sanitizeRow(r,platform) {
  if (!r || !safeText(r.title,20000) || !normalized(r.title)) fail('unreadable_row')
  const url = publicLink(platform,r.url), id = r.id ?? null
  if (id !== null && (typeof id !== 'string' || (!/^[\w-]{1,256}$/.test(id) && !(platform === 'wechat' && /^[1-9]\d{0,19}:[1-9]\d{0,2}$/.test(id))))) fail('unreadable_id')
  const metrics = {}, rowUnits = {}
  for (const [k,v] of Object.entries(r.metrics || {})) {
    if (!Object.hasOwn(units,k)) continue
    if (v !== null && (!Number.isFinite(v) || v < 0)) fail('unreadable_metrics')
    metrics[k]=v; rowUnits[k]=units[k]
  }
  const detailSources = { xhs: '小红书创作服务平台 · 笔记管理 + 笔记数据详情', zhihu: '知乎创作中心 · 想法作品分析 · 数据总览' }
  const source = r.source && r.source === detailSources[platform] ? r.source : platforms[platform][1]
  const row = {id,...(r.contentType && {contentType:r.contentType}),title:normalized(r.title),...(url && {url}),metrics,units:rowUnits,source}
  if (Array.isArray(r.metricGroups)) {
    row.metricGroups = r.metricGroups.flatMap(group => {
      if (!safeText(group?.source, 160) || !safeText(group.window, 160)) return []
      const fields = Object.entries(group.metrics ?? {}).filter(([name, value]) => Object.hasOwn(units, name) &&
        group.units?.[name] === units[name] && (value === null || (Number.isFinite(value) && value >= 0 && (units[name] !== '%' || value <= 100))))
      if (!fields.length) return []
      const metrics = Object.fromEntries(fields)
      return [{ source: group.source, window: group.window, metrics,
        units: Object.fromEntries(fields.map(([name]) => [name, units[name]])),
        approximateMetrics: fields.map(([name]) => name).filter(name => group.approximateMetrics?.includes(name)),
        ...(safeText(group.reason, 80) && { reason: group.reason }) }]
    })
  }
  if (platform === 'channels' && safeText(r.body,20000)) row.body = normalized(r.body)
  if (typeof r.publishedAt === 'string' && /^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d{3})?)?(?:Z|[+-]\d\d:\d\d)?)?$/.test(r.publishedAt) && Number.isFinite(Date.parse(r.publishedAt))) row.publishedAt=r.publishedAt
  if (Array.isArray(r.approximateMetrics)) row.approximateMetrics=r.approximateMetrics.filter(k=>Object.hasOwn(metrics,k))
  return row
}

function candidates(work, rows, platform, complete, contentType) {
  const url = publicLink(platform,work.url)
  if (work.url && !url) {
    if (platform !== 'stickers') return []
    // The sticker centre and settings page can be saved for listing. Neither identifies a traffic row.
    const center = new URL(accountEntries.stickers)
    if (work.url !== center.href && work.url !== center.origin && !verifiedManageUrl(work.url)) return []
  }
  if (work.id && url && platform !== 'wechat') {
    const link = new URL(url)
    const linkedId = platform === 'youtube' ? link.searchParams.get('v') : link.pathname.split('/').at(-1)
    if (linkedId !== work.id) return []
  }
  if (work.id) {
    const byId = rows.filter(r=>r.id===work.id)
    if (byId.length) return byId
  }
  if (url) {
    const byUrl = rows.filter(r=>r.url===url)
    if (byUrl.length) return byUrl
  }
  if (!complete) return []
  const title = normalized(work.platformTitle || work.title), signature = work.body?.replace(/\s/gu,'').slice(0,36)
  return rows.filter(r => {
    if (contentType && !r.contentType && ['xhs','wechat','douyin'].includes(platform)) return false
    if (work.id && r.id && work.id !== r.id) return false
    if (url && r.url && url !== r.url) {
      // MP can expose a short and a parameterized link for the same article.
      if (platform !== 'wechat' || new URL(url).pathname.startsWith('/s/') === new URL(r.url).pathname.startsWith('/s/')) return false
    }
    return platform === 'channels' ? signature?.length >= 12 && r.body?.replace(/\s/gu,'').startsWith(signature) : r.title === title
  })
}

async function requireProfile(profileId) {
  let available
  try { available = await profiles() } catch { fail('profile_unavailable') }
  if (!Array.isArray(available) || available.filter(row => row?.id === profileId).length !== 1) fail('profile_unavailable')
}
async function spaceEntry(id, profileId) {
  let entries
  try { entries = await listTaskSpaces() } catch { fail('profile_unverified') }
  if (!Array.isArray(entries)) fail('profile_unverified')
  const matches = entries.filter(row => row?.id === id)
  if (matches.length !== 1) fail('space_unavailable')
  const entry = matches[0]
  if (typeof entry.profileId !== 'string' || !entry.profileId.trim()) fail('profile_unverified')
  if (entry.profileId !== profileId) fail('profile_mismatch')
  return entry
}
async function boundIdentity(page, platform, binding) {
  await page.goto(accountEntries[platform], { timeout: 15000 })
  const identity = await inspectAccount(page, platform)
  if (identity?.error) fail(identity.error)
  if (!safeText(identity?.name,128) || !identity.name.trim()) fail('account_unverified')
  if (identity.nativeType !== binding.nativeType || identity.nativeId !== binding.nativeId) fail('account_mismatch')
  return identity
}

async function run() {
  const job = await jobInput(), {platform,mode,works,account,interactive,taskSpaceId,accountBinding} = job
  const scope = [platform,...(job.contentType ? [job.contentType] : []),mode,account,works.map(w=>[w.workId,w.id,w.title,w.platformTitle,w.body,w.url])]
  if (accountBinding) scope.push(accountBinding)
  const binding = createHash('sha256').update(JSON.stringify(scope)).digest('hex').slice(0,24)
  const prefix = `工作台流量 ${platform} ${binding} `
  if (accountBinding) await requireProfile(accountBinding.profileId)
  let space
  if (taskSpaceId) {
    const entry = accountBinding ? await spaceEntry(taskSpaceId, accountBinding.profileId) : (await listTaskSpaces()).find(s=>s.id===taskSpaceId)
    if (!entry?.name.startsWith(prefix) || entry.ownership !== 'agentDelegatedToUser') fail('invalid_resume')
    space = await takeOverTaskSpace(taskSpaceId)
  } else space = accountBinding ? await taskSpace(prefix + randomUUID(), { profileId: accountBinding.profileId }) : await taskSpace(prefix + randomUUID())
  let followerChanges=[]
  let handedOff=false, readFailed=false, follower, followerError, observed, rechecking=false, cleanupAllowed=!accountBinding
  const identityFields = () => accountBinding ? { accountBinding, accountId: accountBinding.nativeId,
    ...(job.sourceAccount && { sourceAccount: job.sourceAccount }), observedAccount: observed.name } : {}
  const checkProfile = async () => {
    cleanupAllowed = false
    if (!Number.isSafeInteger(space?.spaceId) || space.spaceId < 1 || (taskSpaceId && space.spaceId !== taskSpaceId)) fail('space_unavailable')
    const entry = await spaceEntry(space.spaceId, accountBinding.profileId)
    if (entry.ownership !== 'agent' || !entry.name?.startsWith(prefix)) fail('invalid_resume')
    cleanupAllowed = true
  }
  const verifyAfter = async () => {
    if (!accountBinding) return
    rechecking = true
    await checkProfile()
    // Do not navigate or inspect the collector's Page while it may hold detail/list state.
    const identityPage = await space.newPage()
    let verificationFailed = false
    try { await boundIdentity(identityPage, platform, accountBinding) }
    catch (e) {
      verificationFailed = true
      if (safeReason(e) === 'login_required') fail('account_unverified')
      throw e
    } finally {
      try { await identityPage.close() } catch (e) { if (!verificationFailed) throw e }
    }
  }
  try {
    if (accountBinding) await checkProfile()
    if ((taskSpaceId || accountBinding) && !(await space.pages()).some(p=>p.label==='p1')) fail('resume_page_missing')
    const page = space.page('p1')
    if (accountBinding) observed = await boundIdentity(page, platform, accountBinding)
    const readerAccount = observed?.name ?? account
    let reply
    if (mode === 'followers' || job.collectFollowers === true) {
      try {
        const read = ['douyin','xhs'].includes(platform) ? (await import('./traffic-domestic.mjs')).readDomesticFollowers :
          (await import('./traffic-followers-other.mjs')).readOtherFollowers
        follower = await read(page, { platform, account: readerAccount })
        if (!follower) fail('followers_unavailable')
        if (follower.account !== readerAccount || (accountBinding && follower.accountId != null && follower.accountId !== accountBinding.nativeId)) fail('account_mismatch')
        // Optional daily detail must not erase an independently verified total.
        const {readFanChanges}=await import('./traffic-fan-changes.mjs')
        const changes=follower.changes ?? await readFanChanges(page,platform,follower).catch(()=>[])
        delete follower.changes
        followerChanges=changes.map(row=>({...row,account}))
        if (accountBinding) follower = { ...follower, account, accountId: accountBinding.nativeId, observedAccount: readerAccount }
      } catch (e) {
        if (mode === 'followers' || (accountBinding && /account|owner|identity/.test(safeReason(e)))) throw e
        follower = null
        followerError = safeReason(e)
      }
    }
    if (mode === 'followers') reply = { account: readerAccount, accountId: follower.accountId, rows: [], complete: true }
    else if (job.contentType && job.contentType !== 'video' && !['douyin','xhs','wechat'].includes(platform)) fail('unsupported_platform')
    else if (domestic.has(platform)) reply = await (await import('./traffic-domestic.mjs')).readDomestic(page,{platform,mode,works,account:readerAccount,contentType:job.contentType})
    else if (platform==='stickers') reply = await readStickerTraffic(page,{account:readerAccount})
    else reply = await (await import('./traffic-other.mjs')).readOther(page,{platform,account:readerAccount,works})
    if (reply.account !== readerAccount || (accountBinding && reply.accountId != null && reply.accountId !== accountBinding.nativeId)) fail('account_mismatch')
    if (!Array.isArray(reply.rows) || typeof reply.complete !== 'boolean') fail('unverified_result')
    // These adapters verify a video-specific tab or route. Mixed feeds must supply row evidence.
    const videoList = ['youtube','channels','kuaishou','zhihu'].includes(platform)
    const all = reply.rows.filter(r => !job.contentType || r.contentType == null || r.contentType === job.contentType)
      .map(r => sanitizeRow(videoList && job.contentType ? { ...r, contentType: 'video' } : r, platform))
    const skipped=[], selected=new Set()
    const nativeSkips = new Map((reply.skipped || []).map(s=>[s.workId,safeReason(s.reason)]))
    if (mode==='works') {
      const proposals = works.map(w=>nativeSkips.has(w.workId) ? [] : candidates(w,all,platform,reply.complete,job.contentType)), uses = new Map()
      for (const matches of proposals) for (const r of matches) uses.set(r,(uses.get(r)||0)+1)
      for (const [i,matches] of proposals.entries()) {
        const r = matches[0]
        let reason
        if (!matches.length) reason=nativeSkips.get(works[i].workId) || reply.reason || (reply.complete?'work_missing':'list_incomplete')
        else if (matches.length!==1 || uses.get(r)!==1) reason='ambiguous_work'
        else if (![r, ...(r.metricGroups ?? [])].some(group => Object.values(group.metrics).some(Number.isFinite))) reason='metrics_unavailable'
        else selected.add(r)
        if (reason) skipped.push({workId:works[i].workId,reason:safeReason(reason)})
      }
    }
    if (reply.accountId != null && (!safeText(reply.accountId, 256) || !reply.accountId.trim() || /[\r\n]/.test(reply.accountId))) fail('account_unverified')
    if (follower && follower.accountId && reply.accountId && follower.accountId !== reply.accountId) {
      follower = null
      followerError = 'account_changed'
    }
    await verifyAfter()
    return {status:'ok',platform,...(job.contentType && { contentType: job.contentType }),platformName:platforms[platform][0],account,...(reply.accountId && {accountId:reply.accountId}),...identityFields(),complete:reply.complete,
      ...(follower && { follower, followerChanges }), ...(followerError && { followerError }),
      rows:mode==='account'?all:[...selected],skipped,...(reply.reason && {reason:safeReason(reply.reason)})}
  } catch(e) {
    readFailed = true
    const reason = safeReason(e)
    if (reason !== 'login_required') {
      if (taskSpaceId && cleanupAllowed && job.keepOnRetry === true && temporaryReaderReasons.has(reason)) {
        // A resumed page must remain delegated for the same task's one automatic retry.
        try { await space.handOff() } catch { fail('login_handoff_failed') }
        handedOff = true
        throw e
      }
      // A work-list or detail failure can follow a separately verified account read.
      if (follower && !rechecking && !/account|owner|identity|profile|space/.test(reason)) {
        await verifyAfter()
        return {status:'error',reason,platform,account,...identityFields(),follower,followerChanges}
      }
      throw e
    }
    if (!interactive) return {status:'login_required'}
    try { await space.handOff() } catch { fail('login_handoff_failed') }
    handedOff=true
    return {status:'awaiting_login',taskSpaceId:space.spaceId,pageLabel:'p1'}
  } finally {
    if (!handedOff && cleanupAllowed) {
      try { await space.finish({keep:[]}) } catch (cleanupError) { if (!readFailed) throw cleanupError }
    }
  }
}
let result
try { result=await run() } catch(e) { result={status:'error',reason:safeReason(e)} }
console.log('TRAFFIC_PLATFORM_JSON='+JSON.stringify(result))
