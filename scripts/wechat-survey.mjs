// node scripts/wechat-survey.mjs < job.json
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { egoExecutable } from '../browser-profile.mjs'
import { inspectAccount } from './browser-account-session.mjs'
import { decidePublishedReceipt, inspectPublishedList, normalizeTitle, parseBeijingTime } from './published-receipt.mjs'

const messages = {
  unavailable: '无法安全完成公众号只读核对。', login: '公众号后台要求登录。',
  mismatch: '后台身份与绑定账号不一致。', unknown: '没有唯一且可核实的匹配记录，不能排除已有上传或发表。',
  published: '已发表记录的标题、原生编号和发表时间通过核对。',
  scheduled: '后台匹配记录明确标为预约或定时发表。', pending: '后台匹配记录明确标为待审核或审核中。',
  draft: '草稿箱中有匹配的视频草稿。', uploaded: '视频素材库中有匹配记录，无法据此确认发表。'
}
const empty = () => ({ published: false, scheduled: false, pending: false, drafts: false, materials: false })
function result(outcome = 'unavailable', identity, candidate, coverage = empty()) {
  return { outcome, coverage, detail: messages[outcome], ...(identity && { identity }), ...(candidate && { candidate }) }
}
function timestamp(value) {
  if (Number.isSafeInteger(value) && value > 0) return value < 1e11 ? value * 1000 : value
  if (typeof value !== 'string') return NaN
  if (/^[1-9]\d{9}(?:\d{3})?$/.test(value)) return timestamp(Number(value))
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    return parseBeijingTime(value.slice(0, 19)) ? Date.parse(value) : NaN
  }
  return parseBeijingTime(value)?.at ?? NaN
}
function valid(i) {
  const text = s => typeof s === 'string' && !!s.trim()
  return i?.platform === 'wechat' && [i.profileId,i.nativeId,i.account,i.title,i.workId,i.taskId].every(text) &&
    /^(?:Profile \d+|[\w-]{1,128})$/.test(i.profileId) && /^gh_[\w-]{1,100}$/.test(i.nativeId) &&
    (i.body == null || typeof i.body === 'string') && typeof i.filename === 'string' && !/[\\/\x00]/.test(i.filename) &&
    typeof i.since === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(i.since) && parseBeijingTime(i.since)?.at <= Date.now() &&
    (i.at == null || i.at === '' || !!parseBeijingTime(i.at))
}

// Self-contained page callback. No page-supplied action, URL, editor or pagination link is followed.
// These private list responses vary across accounts. Refuse unrecognised envelopes and status codes.
export async function readLists({ title, filename, body }) {
  if (location.origin !== 'https://mp.weixin.qq.com' || location.pathname !== '/cgi-bin/home') return null
  const pageUrl = new URL(location.href)
  const tokens = pageUrl.searchParams.getAll('token')
  if (tokens.length !== 1 || !/^\d+$/.test(tokens[0])) return null
  const [token] = tokens
  const norm = s => typeof s === 'string' ? s.trim().replace(/\s+/gu, ' ') : ''
  const decode = x => typeof x === 'string' ? JSON.parse(x) : x
  const sources = [
    ['published', 'appmsgpublish', { sub: 'list', query: '', fakeid: '', type: '101_1', free_publish_type: '1' }],
    ['drafts', 'appmsg', { type: '77' }],
    ['materials', 'filepage', { type: '15' }]
  ]
  const lists = {}
  for (const [section, path, extra] of sources) {
    const hits = [], seen = new Set()
    let total, complete = false, readable = true
    try {
      for (let begin = 0, page = 0; page < 5; page++) {
        const url = new URL('/cgi-bin/' + path, location.origin)
        url.search = new URLSearchParams({ action: 'list_ex', begin, count: 10, ...extra, token, lang: 'zh_CN', f: 'json', ajax: 1 })
        const res = await fetch(url.href, { method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500) })
        if (res.status === 401) return { login: true }
        if (!res.ok || res.redirected) break
        const json = await res.json()
        if (json?.base_resp?.ret !== 0) break
        const published = section === 'published', draft = section === 'drafts'
        const data = published ? decode(json.publish_page) : json
        const rows = published ? data.publish_list : draft ? data.app_msg_list : data.file_list
        const count = published ? data.total_count : (draft ? data.app_msg_cnt : data.file_cnt) ?? data.total_count
        if (!Array.isArray(rows) || rows.length > 10) break
        if (page === 0) total = count
        if (count !== total) readable = false
        for (const row of rows) {
          const info = published ? decode(row.publish_info) : row
          const items = published ? info.appmsgex : draft && Array.isArray(row.multi_item) && row.multi_item.length ? row.multi_item : [row]
          if (!Array.isArray(items) || !items.length) { readable = false; continue }
          for (const item of items) {
            const id = published ? item.aid : draft ? row.appmsgid ?? row.app_id : item.file_id ?? item.video_id ?? item.vid
            const name = item.title || item.name || item.file_name
            const labels = published ? [...new Set([item.status_text, info.status_text, row.status_text].filter(Boolean))] : []
            const status = labels.length === 1 ? labels[0] : ''
            const key = String(id) + ':' + (item.itemidx ?? '')
            const duplicate = seen.has(key)
            if (!norm(name) || !id || duplicate || (published && !status)) readable = false
            seen.add(key)
            if (!norm(name) || (norm(name) !== norm(title) && !(section === 'materials' && filename && (name === filename || item.file_name === filename)))) continue
            const description = item.digest ?? item.description
            hits.push({ title: name, id: typeof id === 'string' || Number.isSafeInteger(id) ? String(id) : '', status,
              exactDescription: !!norm(body) && norm(item.description) === norm(body),
              filenameMatch: !!filename && item.file_name === filename,
              conflict: duplicate || labels.length > 1 || !!((body && description && norm(body) !== norm(description)) || (filename && item.file_name && item.file_name !== filename)),
              video: !!(item.vid || item.video_id || item.video_info?.vid || (section === 'materials' && Number(item.type) === 15)),
              time: published ? info.sent_info?.time ?? info.publish_time : draft ? row.update_time ?? row.create_time : item.create_time,
              scheduledTime: published ? info.schedule_time ?? info.sent_info?.time : undefined,
              created: published ? info.create_time : undefined,
              url: published && typeof item.link === 'string' && /^https:\/\/mp\.weixin\.qq\.com\/s\/[\w-]{1,128}$/.test(item.link) ? item.link : '' })
          }
        }
        begin += rows.length
        if (Number.isSafeInteger(total) && total === begin) { complete = readable; break }
        if (!rows.length || !Number.isSafeInteger(total) || total < begin) break
      }
    } catch { /* An incomplete list cannot establish absence. */ }
    lists[section] = { hits, complete }
  }
  return lists
}

function state(status) {
  if (status === '已发表') return 'published'
  if (['预约发表','已预约','定时发表','已定时','定时发布','预约发布'].includes(status)) return 'scheduled'
  if (['审核中','待审核','正在审核'].includes(status)) return 'pending'
}
function publicLink(value) {
  return typeof value === 'string' && /^https:\/\/mp\.weixin\.qq\.com\/s\/[\w-]{1,128}$/.test(value) ? value : ''
}
export function decideSurvey(input, identity, view, lists, now = Date.now()) {
  const coverage = empty(), matches = new Map()
  const title = normalizeTitle(input.title), since = parseBeijingTime(input.since)?.at
  const target = parseBeijingTime(input.at)?.at
  if (!Number.isFinite(since) || since > now || (input.at != null && input.at !== '' && !target)) return result()
  if (identity?.type !== 'wechat.original' || identity.profileId !== input.profileId || identity.name !== input.account || identity.nativeId !== input.nativeId) return result('mismatch')
  const onTarget = time => !target || Math.floor(time / 60000) === Math.floor(target / 60000)
  let ambiguous = false
  const add = (kind, candidate) => {
    const key = kind + ':' + candidate.id
    const other = matches.get(key)?.candidate
    if (other && ((other.url && candidate.url && other.url !== candidate.url) || (other.time && candidate.time && other.time !== candidate.time))) ambiguous = true
    if (!other || (!other.url && candidate.url)) matches.set(key, { kind, candidate })
  }
  if (view?.outcome === 'login' || lists?.login) return result('login')
  if (view?.identity && (view.identity.name !== identity.name || view.identity.pageName !== identity.name)) return result('mismatch')
  if (view?.ready && view.identity && Array.isArray(view.rows)) {
    const rows = view.rows.filter(r => normalizeTitle(r.title) === title)
    if (rows.length > 1 || (rows.length && view.unreadable)) ambiguous = true
    else if (rows.length) {
      const [row] = rows, kind = state(row.status)
      if (kind === 'published') {
        const { receipt } = decidePublishedReceipt({ platform: 'wechat', title, expectedAccount: identity.name,
          handedOffAt: input.since }, view, now)
        if (receipt && onTarget(timestamp(receipt.submittedAt))) add(kind, { id: receipt.nativeId, title: row.title, time: receipt.submittedAt, url: receipt.url || '' })
        else ambiguous = true
      } else if (kind) {
        // A status label alone carries neither a schedule time nor an item ID.
        // Prefer the corresponding structured record when one is available.
        if (!lists?.published?.hits?.some(hit => state(hit.status) === kind)) {
          if (kind === 'scheduled' && target) ambiguous = true
          else add(kind, { id: '', title: row.title, time: '', url: publicLink(row.url) })
        }
      } else ambiguous = true
    }
  }
  for (const section of ['published','drafts','materials']) {
    const list = lists?.[section]
    if (!Array.isArray(list?.hits)) continue
    coverage[section] = list.complete === true
    for (const hit of list.hits) {
      const kind = section === 'published' ? state(hit.status) : section === 'drafts' ? 'draft' : 'uploaded'
      const nativeId = section === 'published' ? hit.id?.replace(/^([1-9]\d{0,19})_([1-9]\d{0,2})$/, '$1:$2') : hit.id
      if (section === 'published' && !hit.status && !hit.conflict && matches.has('published:' + nativeId)) continue
      if (!kind || hit.conflict || !hit.video || !/^[\w-]{1,128}(?::\d+)?$/.test(hit.id || '')) { ambiguous = true; continue }
      if (normalizeTitle(hit.title) !== title && !(kind === 'uploaded' && input.filename && (hit.filenameMatch || hit.title === input.filename))) continue
      // since bounds observed creation/publication. A future target must never exclude an earlier upload.
      const at = timestamp(kind === 'scheduled' ? hit.scheduledTime : kind === 'pending' ? hit.created : hit.time)
      if ((kind === 'scheduled' || kind === 'published') && !onTarget(at)) { ambiguous = true; continue }
      if (kind === 'scheduled' || kind === 'pending') {
        const created = timestamp(hit.created)
        if (Number.isFinite(created) && (created < since || created > now)) continue
        if (Number.isFinite(at) && at < since) continue
      } else {
        if (!Number.isFinite(at) || at > now) { ambiguous = true; continue }
        if (at < since) continue
      }
      if (kind === 'published' && !/^[1-9]\d{0,19}:[1-9]\d{0,2}$/.test(nativeId)) { ambiguous = true; continue }
      const time = Number.isFinite(at) && at <= 8640000000000000 - 28800000 ? new Date(at + 28800000).toISOString().slice(0,16) : ''
      add(kind, { id: kind === 'published' ? nativeId : hit.id, title: hit.title, time, ...(kind==='uploaded' && hit.duration && {duration:hit.duration}), ...(kind==='scheduled' && hit.exactDescription===true && {exactContent:true}), url: kind === 'published' ? publicLink(hit.url) : '' })
    }
  }
  // A positive observation covers this candidate only. No absence is inferred for other states.
  const primary = [...matches.values()].filter(m => m.kind !== 'uploaded')
  const choices = primary.length ? primary : [...matches.values()]
  if (ambiguous || choices.length !== 1) return result('unknown', identity, undefined, coverage)
  const [{ kind, candidate }] = choices
  coverage[({ draft: 'drafts', uploaded: 'materials' })[kind] || kind] = true
  const answer=result(kind, identity, candidate, coverage)
  if(kind==='uploaded' && candidate.duration) answer.detail=`视频素材库匹配，时长 ${candidate.duration}，记录时间 ${candidate.time.replace('T',' ')}。`
  return answer
}

// Read the actual server-rendered management pages when list_ex does not supply the list.
// Return only scoped matches, counts and row identifiers for pagination checks.
export function managementPage({section,begin,title,filename,account}) {
  const d=window.wx?.cgiData, u=new URL(location.href)
  const feed=section==='published', video=section==='materials'
  if(u.origin!=='https://mp.weixin.qq.com' || u.pathname!==(feed?'/cgi-bin/appmsgpublish':'/cgi-bin/appmsg') ||
    !d || Number(d.begin)!==begin || (feed?u.searchParams.get('sub')!=='list':Number(d.type)!==(video?15:77)) ||
    !document.body.innerText.split('\n').some(x=>x.trim()===account)) return null
  const rows=feed?d.publish_list:d.item, counts=d.file_cnt
  const total=feed?d.total_count:video?counts?.video_msg_cnt:counts?.draft_type_cnt?.find(x=>x.item_show_type===0)?.count
  if(!Array.isArray(rows) || !Number.isSafeInteger(total) || total<0 || rows.length>10) return null
  const ids=[],hits=[]
  const norm=s=>typeof s==='string'?s.trim().replace(/\s+/gu,' '):''
  const stem=norm(filename).replace(/\.(mp4|mov|m4v|webm)$/i,'')
  for(const row of rows) {
    const id=feed?row.msgid:row.app_id
    if(!id || (typeof id==='number'&&!Number.isSafeInteger(id))) return null
    ids.push(String(id))
    const items=feed?(row.appmsgex?.length?row.appmsgex:row.appmsg_info):row.multi_item
    if(!Array.isArray(items)||!items.length) return null
    for(const item of items) {
      const name=norm(item.title||row.title)
      if(!name) return null
      const filenameMatch=!!stem && (name===stem||name===norm(filename))
      if(name!==norm(title)&&!filenameMatch) continue
      const vid=item.vid||item.videoid||item.mp_video_info?.vid
      if(video) {
        const validId=typeof vid==='string' && /^wxv_\d{8,25}$/.test(vid)
        const duration=/^\d{1,3}:\d{2}(?::\d{2})?$/.test(item.duration)?item.duration:''
        hits.push({title:name,id:validId?vid:'',video:validId,filenameMatch,time:item.create_time||row.create_time,duration,
          conflict:!filenameMatch||item.status!==3||!duration||Number(row.is_illegal)>0})
      } else if(feed) {
        // A filename in the publication feed can indicate prior submission. Never infer its state from a numeric code.
        hits.push({title:name,id:String(id),conflict:true})
      } else hits.push({title:name,id:String(id),video:!!vid,conflict:!vid||name!==norm(title),time:row.update_time||row.create_time})
    }
  }
  return {total,ids,hits}
}

async function managementLists(page,input,lists,owned) {
  const base=await page.evaluate(()=>{
    const u=new URL(location.href), t=u.searchParams.getAll('token')
    return u.origin==='https://mp.weixin.qq.com' && u.pathname==='/cgi-bin/home' && t.length===1 && /^\d+$/.test(t[0]) ? t[0] : null
  })
  if(!base) return
  for(const [section,path,extra] of [['materials','appmsg',{action:'list_video',type:'15'}],['drafts','appmsg',{action:'list_card',type:'77'}],['published','appmsgpublish',{sub:'list'}]]) {
    if(lists[section]?.complete || lists[section]?.hits?.length) continue
    const seen=new Set(),hits=[]
    let total
    for(let n=0;n<5;n++) {
      if(!await owned()) return
      const url=new URL('/cgi-bin/'+path,'https://mp.weixin.qq.com')
      url.search=new URLSearchParams({...extra,begin:seen.size,count:10,lang:'zh_CN',token:base})
      try {
        await page.goto(url.href)
        const data=await page.evaluate(managementPage,{section,begin:seen.size,title:input.title,filename:input.filename,account:input.account})
        if(!data || data.ids.some(id=>seen.has(id)) || new Set(data.ids).size!==data.ids.length || (n && data.total!==total)) break
        total=data.total
        for(const id of data.ids) seen.add(id)
        hits.push(...data.hits)
        if(seen.size===total){lists[section]={complete:true,hits,count:total};break}
        if(!data.ids.length || seen.size>total) break
      } catch { break }
    }
    if(!lists[section]?.complete && hits.length) lists[section]={complete:false,hits:hits.map(h=>({...h,conflict:true}))}
  }
}

async function probe(page, input, owned) {
  const identify = async () => {
    await page.goto('https://mp.weixin.qq.com/')
    return inspectAccount(page, 'wechat')
  }
  const failure = a => a?.error === 'login_required' ? 'login' : a?.nativeType !== 'wechat.original' || !a.nativeId || !a.name ? 'unavailable' :
    a.nativeId !== input.nativeId || a.name !== input.account ? 'mismatch' : null
  const account = await identify()
  if (failure(account)) return result(failure(account))
  const view = await page.evaluate(inspectPublishedList, { platform: 'wechat' })
  if (view?.outcome === 'login') return result('login')
  if (view?.identity && (view.identity.name !== account.name || view.identity.pageName !== account.name)) return result('mismatch')
  if (!await owned()) return result()
  const { title, filename, body } = input
  const lists = await page.evaluate(readLists, { title, filename, body }) || {}
  if (!lists.login) await managementLists(page,input,lists,owned)
  if (!await owned()) return result()
  if (lists?.login) return result('login')
  const last = await identify()
  if (failure(last)) return result(failure(last))
  return decideSurvey(input, { type: account.nativeType, nativeId: account.nativeId, name: account.name, profileId: input.profileId }, view, lists)
}

export async function runSurvey(input, runtime = globalThis) {
  if (!valid(input)) return result()
  const { profileId } = input, name = `Wechat survey ${crypto.randomUUID()}`
  let space, answer
  const owned = async () => {
    const rows = (await runtime.listTaskSpaces()).filter(r => r.id === space.spaceId)
    return rows.length === 1 && rows[0].profileId === profileId && rows[0].ownership === 'agent' && rows[0].name === name
  }
  try {
    if ((await runtime.profiles()).filter(p => p.id === profileId).length !== 1) return result()
    const before = await runtime.listTaskSpaces()
    if (!Array.isArray(before)) return result()
    const created = await runtime.taskSpace(name, { profileId })
    if (!Number.isSafeInteger(created.spaceId) || created.spaceId <= 0 || String(input.spaceId) === String(created.spaceId) || before.some(s => s.id === created.spaceId)) return result()
    space = created
    if (!(await owned())) return result()
    answer = await probe(space.page('p1'), input, owned)
  } catch { answer = result() }
  finally {
    if (space) {
      try {
        if (await owned()) await space.finish({ keep: [] })
        else answer = result()
      } catch { answer = result() }
    }
  }
  return answer
}

async function cli() {
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    raw += chunk
    if (raw.length > 28000) return result()
  }
  const job = JSON.parse(raw)
  if (!valid(job)) return result()
  const encoded = Buffer.from(JSON.stringify(job)).toString('base64url')
  if (encoded.length > 28000) return result()
  const code = `const {runSurvey}=await import(${JSON.stringify(import.meta.url)});console.log('WECHAT_SURVEY='+JSON.stringify(await runSurvey(JSON.parse(Buffer.from('${encoded}','base64url')))))`
  const { stdout, stderr } = await promisify(execFile)(egoExecutable(), ['nodejs','-e',code],
    { shell: false, windowsHide: true, timeout: 100000, maxBuffer: 131072 })
  const lines = `${stdout}\n${stderr}`.split(/\r?\n/).filter(s => s.startsWith('WECHAT_SURVEY='))
  return lines.length === 1 ? JSON.parse(lines[0].slice('WECHAT_SURVEY='.length)) : result()
}
if (import.meta.main) console.log(JSON.stringify(await cli().catch(() => result())))


