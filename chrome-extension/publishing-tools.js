import { titleLimit, titleLength } from './title-limits.js'
import { editorSite } from './manual.js'
import { adaptable, allowCreatorPage, hasCreatorPermission } from './creator-page.js'
import { readPlatformResult, managerRows, studioRows, studioResult } from './read-result.js'
import { fillExtraFields } from './extra-fields.js'

export const supportsWechatHome = (platform, type = 'video') =>
  platform === 'wechat' && ['video', 'image_set', 'article'].includes(type)

const byId = id => document.getElementById(id)
const receipt = byId('receipt-form')
const settings = byId('extra-form')
const persistent = ['collection', 'category', 'visibility']
const account = () => receipt.elements.account.value

export function publishingTools({ context, feedback, setStep, updateReceipt, adoptTab }) {
  let version = 0, preferenceKey = '', preferenceLoad, dirty = false, reading = false, readingExplicit = false, pendingExplicit = null, detected = null
  const cancelQueuedRead = () => {
    if (!pendingExplicit) return
    pendingExplicit = null
    if (!readingExplicit) byId('read-result').disabled = false
  }
  const readSite = draft => {
    const site = editorSite(draft)
    const kind = draft.contentType || 'video'
    if (site.id === 'zhihu' && kind === 'article') site.origin = 'https://www.zhihu.com'
    return { site, kind }
  }
  const matchTitle = byId('match-title')
  const matchLabel = byId('match-title-label')
  const matchValue = () => matchLabel.hidden ? '' : matchTitle.value.trim()
  const touched = new Set()
  let evidence = null
  const scope = () => {
    const { task, draft } = context()
    return task && draft?.work.series && account() ? `publishing:${JSON.stringify([task.origin, draft.work.series, task.platform, account()])}` : ''
  }
  function preferences() {
    const key = scope()
    if (key === preferenceKey) return
    version++
    preferenceKey = key
    const { draft } = context()
    byId('scope').textContent = [draft?.work.series, draft?.platform.name, account()].filter(Boolean).join(' · ')
    for (const name of persistent) settings.elements[name].value = ''
    feedback('extra-feedback', '')
    byId('remember').disabled = !key
    preferenceLoad = key && chrome.storage.local.get(key).then(data => {
      if (key !== scope()) return
      for (const name of persistent) {
        const field = settings.elements[name]
        if (!field.value && typeof data[key]?.[name] === 'string') field.value = data[key][name]
      }
    }).catch(() => { if (key === scope()) feedback('extra-feedback', '读取发布设置失败。', 'error') })
  }
  settings.addEventListener('submit', event => event.preventDefault())
  byId('remember').onclick = async () => {
    const key = scope()
    if (!key || key !== preferenceKey) return
    try {
      const values = Object.fromEntries(persistent.map(name => [name, settings.elements[name].value.trim()]))
      await chrome.storage.local.set({ [key]:values })
      if (key === scope()) feedback('extra-feedback', '')
    } catch (error) { feedback('extra-feedback', error.message, 'error') }
  }
  const resultKey = task => `receipt-tab:${JSON.stringify([task.windowId,task.tabId,task.startedAt,task.workId,task.platform,task.materialKey])}`
  async function rememberEditor(task, tabId) {
    if (task.startedAt && task === context().task && tabId !== task.tabId) {
      await chrome.storage.session.set({[resultKey(task)]:tabId})
    }
  }
  // Explicit video reads may open a task-owned list. Never navigate the editor or scan other tabs.
  async function resultTab(task, site, manager, valid, wxHome) {
    const key = resultKey(task)
    const listKey = `manager:${key}`
    const session = await chrome.storage.session.get([key, listKey])
    const [tab] = await chrome.tabs.query({windowId:task.windowId, active:true})
    const url = tab?.url && new URL(tab.url)
    // An explicit receipt lookup can read an independently opened WeChat home.
    // Never grant editor ownership or use this exception for background polling.
    if (wxHome && site.id === 'wechat' && url?.origin === site.origin && !tab.pendingUrl &&
        /^\/cgi-bin\/home\/?$/.test(url.pathname)) return tab.id
    const owned = url?.origin === site.origin && (tab.id === task.tabId || tab.id === session[key])
    const bili = site.id === 'bilibili'
    const yt = site.id === 'youtube'
    const channel = yt && url?.origin===site.origin && /^\/channel\/(UC[\w-]{22})(?:\/|$)/.exec(url.pathname)?.[1]
    if (yt && (!channel || !(owned || tab.id===session[listKey]))) throw Error('请切回本次打开的 YouTube Studio 频道。')
    const paths = {xhs:'/new/note-manager',bilibili:'/platform/upload-manager/article',douyin:'/creator-micro/content/manage',
      channels:'/platform/post/list',kuaishou:'/article/manage/video',zhihu:`/creator/manage/creation/${site.contentType === 'article' ? 'article' : 'zvideo'}`}
    const listPath = yt ? `/channel/${channel}/videos/${url.pathname.endsWith('/short')?'short':'upload'}` : paths[site.id]
    const list = url?.origin === site.origin && url.pathname.replace(/\/$/,'') === listPath
    if (!manager) {
      if (owned || (list && tab.id === session[listKey])) return tab.id
      throw Error('请切回本次发布页或已填写的编辑页。')
    }
    if (list && (owned || tab.id === session[listKey])) {
      if (!yt) return tab.id
      const [frame] = await chrome.scripting.executeScript({target:{tabId:tab.id},
        func:()=>[...document.querySelectorAll('ytcp-uploads-dialog')].some(n=>n.getClientRects().length && n.checkVisibility())})
      if (!frame?.result && !url.searchParams.has('d')) return tab.id
    }
    if (!bili && owned && (/\/(?:publish|upload|post|submit|article)[/-](success|result)\/?$/.test(url.pathname) || site.id==='channels' && url.pathname==='/micro/content/post/list')) return tab.id
    if (!valid()) return
    const opened = await chrome.tabs.create({windowId:task.windowId, active:true, url:site.origin + listPath})
    await chrome.storage.session.set({[listKey]:opened.id})
    for (let i=0; i<40 && valid(); i++) {
      await new Promise(resolve => setTimeout(resolve,300))
      const current = await chrome.tabs.get(opened.id).catch(() => null)
      if (!current) throw Error('作品管理页已关闭，停止读取。')
      if (!current.active || current.windowId !== task.windowId) throw Error('已切换页面，停止读取。')
      if (!current.url || current.status !== 'complete') continue
      const page = new URL(current.url)
      if (page.origin !== site.origin) throw Error(`${site.name}页面已变化，停止读取。`)
      if (/^\/(login|signin|passport)(\/|$)/.test(page.pathname)) throw Error(`请登录${site.name}后重新读取。`)
      if (page.pathname.replace(/\/$/,'') === listPath) return opened.id
    }
    throw Error('作品管理页未加载完成，请稍后重新读取。')
  }
  async function supplement(task, draft, tabId, signal, explicit = false) {
    await preferenceLoad
    if (signal.aborted || task !== context().task) return
    const fields = Object.fromEntries([...new FormData(settings)].map(([key,value]) => [key, value.trim()]))
    const configured = Object.values(fields).some(Boolean)
    const isVideo = !draft.contentType || draft.contentType === 'video'
    if (byId('opt-topics').checked && !(isVideo && adaptable[draft.platform.id]?.topicsInBody)) fields.topics = draft.materials.topics || ''
    if (!configured && !explicit && (!fields.topics || !account())) return
    const step = document.querySelector('[data-step=extra]')
    step.hidden = false
    if (!Object.values(fields).some(Boolean)) return setStep('extra','warn','未填写发布设置')
    if (!account() || !context().ready) return setStep('extra','warn','请在回执中选择发布账号')
    const owner = account()
    const args = {origin:editorSite(draft).origin, platform:draft.platform.id, account:owner, title:draft.materials.title, fields}
    setStep('extra','active','正在核对设置')
    try {
      const [frame] = await chrome.scripting.executeScript({target:{tabId}, func:fillExtraFields, args:[args]})
      if (signal.aborted || task !== context().task) return
      const rows = frame?.result
      if (!Array.isArray(rows) || !rows.length || owner !== account()) throw Error('未确认发布设置，请在平台核对。')
      setStep('extra', rows.some(row => row.state !== 'done') ? 'warn' : 'done', rows.map(row => `${({collection:'合集',category:'分类',visibility:'可见范围',declaration:'AI 声明',shortTitle:'短标题',topics:'话题'})[row.key]} ${row.text}`).join(' · '))
    } catch (error) { if (task === context().task) setStep('extra','warn',error.message) }
  }

  // Never send a receipt automatically. A manual edit takes precedence over late DOM reads.
  const edited = event => {
    if (!event.target.name) return
    touched.add(event.target.name)
    evidence = null
    feedback('read-feedback','')
    dirty = true
    version++
    cancelQueuedRead()
  }
  // Editing a lookup must invalidate in-flight reads and any previously populated receipt.
  matchTitle.addEventListener('input', () => {
    version++
    cancelQueuedRead()
    dirty = true
    if (detected) {
      for (const k of ['status','submittedAt','url','reportedWorkId','scheduledAt']) {
        if (!touched.has(k)) receipt.elements[k].value = ''
      }
      evidence = detected = null
    }
    byId('read-result').textContent = matchValue() ? '重新匹配' : '重新读取平台结果'
    feedback('read-feedback','')
    updateReceipt()
  })
  receipt.addEventListener('input', edited)
  receipt.addEventListener('change', edited)
  function reset() {
    version++
    cancelQueuedRead()
    dirty = false
    touched.clear()
    evidence = detected = null
    preferenceKey = ''
    settings.reset()
    byId('remember').disabled = true
    byId('scope').textContent = ''
    byId('preferences').open = false
    document.querySelector('[data-step=extra]').hidden = true
    feedback('extra-feedback','')
    feedback('read-feedback','')
    byId('receipt').querySelector('details').open = false
    matchTitle.value = ''
    matchLabel.hidden = true
    byId('read-result').textContent = '重新读取平台结果'
    byId('read-result').hidden = !context().task?.startedAt || !['wechat','xhs','channels','douyin','bilibili','youtube','zhihu','kuaishou'].includes(context().draft?.platform.id)
  }
  async function read(explicit, grantedPromise = null) {
    const {task, draft, ready, choices, busy} = context()
    const button = byId('read-result')
    if (!task || !draft || byId('receipt').hidden || button.hidden) return
    if (!explicit && (reading || task.tabId == null || dirty || detected || document.hidden || Date.now() - task.startedAt > 3600000)) return
    if (reading) {
      if (!explicit || readingExplicit || pendingExplicit) return
      if (busy || !ready || !choices.length) {
        feedback('read-feedback',busy ? '请等待当前操作完成。' : '请先加载该平台账号。','error')
        return
      }
      let granted = null
      try {
        const { site, kind } = readSite(draft)
        if (!(site.id === 'zhihu' && !['article','video'].includes(kind) || site.id === 'kuaishou' && kind !== 'video')) {
          // Capture optional host permission inside the trusted click gesture while a background poll finishes.
          granted = allowCreatorPage(site).catch(error => error)
        }
      } catch {}
      pendingExplicit = { version, task, granted }
      button.disabled = true
      return
    }
    if (busy || !ready || !choices.length) {
      if (explicit) feedback('read-feedback',busy ? '请等待当前操作完成。' : '请先加载该平台账号。','error')
      return
    }
    const revision = version
    const valid = () => revision === version && task === context().task && !context().busy && context().ready && (explicit || !pendingExplicit)
    reading = true
    readingExplicit = explicit
    if (explicit) button.disabled = true
    try {
      const actual = explicit ? matchValue() : ''
      const limit = titleLimit(task.platform)
      if (explicit) { evidence = null; updateReceipt() }
      if (actual && ((limit && titleLength(actual)>limit) || titleLength(actual)>256)) throw Error(`平台实际标题超过 ${limit || 256} 字`)
      const lookupTitle = actual || draft.channel?.platformTitle || draft.materials.title
      const { site, kind } = readSite(draft)
      if (site.id === 'zhihu' && !['article','video'].includes(kind) || site.id === 'kuaishou' && kind !== 'video') throw Error(`${site.name}暂不支持读取此作品类型。`)
      if (explicit) {
        if (grantedPromise) {
          const denied = await grantedPromise
          if (denied) throw denied
        } else {
          await allowCreatorPage(site)
        }
      } else if (!await hasCreatorPermission(site)) return
      if (!valid()) return
      if (explicit && task.tabId == null && adoptTab && !supportsWechatHome(site.id, kind)) {
        const [active] = await chrome.tabs.query({ windowId: task.windowId, active: true }).catch(() => [])
        if (valid() && active?.url) {
          try {
            if (new URL(active.url).origin === site.origin) await adoptTab(task, active.id)
          } catch {}
        }
      }
      const wxHome = explicit && supportsWechatHome(site.id, kind)
      const bili = explicit && site.id === 'bilibili' && (draft.contentType || 'video') === 'video'
      const yt = site.id === 'youtube' && (draft.contentType || 'video') === 'video'
      const domestic = ['zhihu','kuaishou','douyin','channels'].includes(site.id)
      const lookupToday = explicit && (wxHome || bili || yt || domestic || site.id === 'xhs') && !draft.scheduledAt
      const lookupHistory = lookupToday && (site.id === 'douyin' || wxHome) && !task.scheduledAt
      const manager = explicit && (domestic || bili || yt || site.id === 'xhs' && ['video','image_set'].includes(kind))
      if (task.materialKey && draft.materialKey !== task.materialKey) throw Error('工作台备稿已变化，请从工作台重新打开这期作品，只读取结果。')
      if (manager) feedback('read-feedback','')
      const tabId = await resultTab(task, site, manager, valid, wxHome)
      if (!valid()) return
      const args = {origin:site.origin,platform:site.id,contentType:draft.contentType || 'video',title:lookupTitle, body:draft.materials.body || '', topics:draft.materials.topics || '',
        account:account(),accounts:choices,scheduledAt:draft.scheduledAt || '',startedAt:task.startedAt}
      let result, documentId
      for (let i=0; ; i++) {
        const target=documentId ? {tabId,documentIds:[documentId]} : {tabId}
        let projections = null
        let frame
        try {
          if ((domestic && site.id !== 'zhihu') || (site.id === 'xhs' && kind === 'image_set')) {
            const [projection] = await chrome.scripting.executeScript({target,world:'MAIN',func:managerRows})
            if (!valid() || !projection?.documentId) return
            target.documentIds = [projection.documentId]
            projections = projection.result
          }
          const frames = await chrome.scripting.executeScript(yt ? {target,world:'MAIN',func:studioRows} :
            {target,func:readPlatformResult,args:[{...args, explain:explicit, lookupToday, lookupHistory, projections}]})
          frame = frames[0]
        } catch (error) {
          // Only retry an uncommitted initial manager frame, never a pinned document.
          if (!manager || target.documentIds || i >= 3 || !/Frame with ID 0 is showing error page/.test(error.message)) throw error
          await new Promise(resolve => setTimeout(resolve,400))
          const tab = await chrome.tabs.get(tabId).catch(() => null)
          if (!tab) throw Error('平台页面已关闭，停止读取。')
          if (!valid() || !tab.active || tab.windowId !== task.windowId || new URL(tab.url).origin !== site.origin) throw error
          continue
        }
        if (!valid()) return
        result = frame?.result
        documentId = frame?.documentId
        const [active] = await chrome.tabs.query({windowId:task.windowId, active:true})
        if (!valid()) return
        if (active?.id !== tabId) throw Error('已切换页面，停止读取。')
        if (yt) {
          const url = new URL(active.url)
          if (url.origin!==site.origin || !frame?.documentId) throw Error('Studio 页面已变化。')
          documentId=frame.documentId
          result=studioResult(result,{...args,lookupToday},url.pathname)
          if (!explicit || result || i>=35) break
        }
        if (!yt && (!manager || result?.status || (bili || site.id === 'zhihu' && kind === 'video' && !result?.reason?.includes('管理页未找到')) && result?.reason || i >= 8)) break
        await new Promise(resolve => setTimeout(resolve,400))
        if (!valid()) return
      }
      if (wxHome && !result) throw Error('请打开公众号首页，核对定时发表或近期发表记录。')
      if (result?.reason) throw Error(result.reason)
      if (domestic && !result) throw Error(`${site.name}无法核对作品，请检查登录状态、草稿或编辑窗口。`)
      if (yt && !result) throw Error('未读到 YouTube 频道内容，请等待列表加载后重试。')
      if (bili && !result) throw Error('B站视频管理页未找到可核对的稿件。')
      if (manager && !result) throw Error('未确认笔记的状态、类型、时间或作品 ID，请核对笔记管理。')
      if (!result || !choices.includes(result.account) || (account() && account() !== result.account)) throw Error('未找到账号、标题和时间一致的唯一结果，可手动登记。')
      if ((actual || site.id === 'xhs') && [draft.channel?.platformWorkId,draft.channel?.reportedWorkId,draft.channel?.publicationSync?.id].some(id=>id && id!==result.platformWorkId)) throw Error('作品 ID 与原登记不一致。')
      if (['failed','draft'].includes(result.status)) {
        feedback('read-feedback', result.status === 'failed' ? '平台显示发布失败' : '平台仅保存了草稿', 'error')
        return
      }
      if (!['published','queued','booked'].includes(result.status)) throw Error('未确认发布状态。')
      const booked = result.status === 'booked'
      if (booked) {
        const at = result.scheduledAt
        const time = Date.parse(at + ':00+08:00')
        if (!/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(at) || !(time > Date.now()) || new Date(time + 28800000).toISOString().slice(0,16) !== at ||
            (args.scheduledAt ? at !== args.scheduledAt : !domestic && site.id !== 'xhs' && !wxHome && !bili && !yt) ||
            (bili && !/^BV[\da-zA-Z]{10}$/.test(result.platformWorkId)) ||
            (site.id === 'xhs' && !/^[a-f\d]{24}$/i.test(result.platformWorkId))) throw Error('预约时间或作品身份与本次设置不符。')
      }
      if (!booked) {
        const time = Date.parse(result.submittedAt+':00+08:00')
        const sameDay = lookupToday && (domestic ? !!result.platformWorkId : (site.id === 'xhs' ? /^[a-f\d]{24}$/i : yt ? /^[\w-]{11}$/ : bili ? /^BV[\da-zA-Z]{10}$/ : /^\d+:\d+$/).test(result.platformWorkId)) &&
          result.submittedAt.slice(0,10) === new Date(Date.now()+28800000).toISOString().slice(0,10)
        const historical = lookupHistory && result.historical === true && result.status === 'published' &&
          (wxHome ? /^[1-9]\d{0,19}:[1-9]\d{0,2}$/.test(result.platformWorkId) &&
            result.url?.startsWith(`${site.origin}/s/`) && /^[\w-]{1,128}$/.test(result.url.slice(site.origin.length+3)) :
            /^[1-9]\d{15,19}$/.test(result.platformWorkId) && result.url === `https://www.douyin.com/${kind === 'video' ? 'video' : 'note'}/${result.platformWorkId}`)
        if (wxHome && (draft.channel?.url && draft.channel.url !== result.url ||
            [draft.channel?.platformWorkId,draft.channel?.reportedWorkId,draft.channel?.publicationSync?.id].some(id=>id && id!==result.platformWorkId))) throw Error('公众号作品与原登记链接或作品 ID 不一致。')
        if (historical && [draft.channel?.platformWorkId,draft.channel?.reportedWorkId].some(id => id && id !== result.platformWorkId)) throw Error('历史作品 ID 与原登记不一致。')
        if (!Number.isFinite(time) || (!sameDay && !historical && time < Math.floor(task.startedAt/60000)*60000) || time > Date.now() || (args.scheduledAt && result.submittedAt < args.scheduledAt)) throw Error('平台时间不在本次发布范围内。')
      }
      if (site.id === 'zhihu' && kind === 'video' && [draft.channel?.platformWorkId,draft.channel?.reportedWorkId].some(id=>id && id!==result.platformWorkId)) throw Error('知乎视频 ID 与原登记不一致。')
      const values = {status:result.status, submittedAt:booked ? '' : result.submittedAt, url:booked ? '' : result.url || '', reportedWorkId:result.platformWorkId || ''}
      if (detected && (detected.platformWorkId !== result.platformWorkId || detected.account !== result.account || detected.scheduledAt !== result.scheduledAt)) throw Error('平台作品、账号或预约时间已变化，请核对原发布记录。')
      if (Object.entries(values).some(([k,v]) => (touched.has(k) || !detected && receipt.elements[k].value) && receipt.elements[k].value !== v)) throw Error('读取结果与手填内容不同，已保留手填内容。')
      receipt.elements.account.value = result.account
      for (const [k,v] of Object.entries(values)) receipt.elements[k].value = v
      if (result.reviewing) result.reviewStatus = 'reviewing'
      if (actual) result.matchedTitle = actual
      else if (draft.originalTitle != null && draft.originalTitle !== lookupTitle) result.matchedTitle = lookupTitle
      evidence = detected = result
      if (wxHome) {
        if (byId('feedback').textContent === '无法确认公众号新建编辑器类型') feedback('feedback', '')
        feedback('receipt-feedback', '')
      }
      dirty = touched.size > 0
      updateReceipt()
      preferences()
      byId('receipt').querySelector('details').open = true
      const review = {reviewing:'审核中',approved:'审核通过'}[result.reviewStatus]
      const state = booked ? '定时发布' : result.status === 'published' ? '已发布' : '已提交'
      feedback('read-feedback',[site.name,result.historical && '历史作品',result.platformTitle || result.matchedTitle,result.uploadStatus === 'uploaded' && '已上传',review,`${state} ${(result.scheduledAt || result.submittedAt).replace('T',' ')}`].filter(Boolean).join(' · '))
    } catch (error) {
      if (explicit && valid()) {
        matchLabel.hidden = false
        const msg = /^No tab with id:/i.test(error.message) ? '平台页面已关闭，请重新打开后再读取。' : error.message
        feedback('read-feedback', msg, 'error')
      }
    } finally {
      reading = false
      readingExplicit = false
      button.disabled = false
      const queued = pendingExplicit
      pendingExplicit = null
      if (queued && queued.version === version && queued.task === context().task && !byId('receipt').hidden && !button.hidden) {
        void read(true, queued.granted)
      }
    }
  }
  byId('read-result').onclick = () => read(true)
  setInterval(() => read(false), 5000)
  function accountChanged() {
    version++
    cancelQueuedRead()
    if (detected && account() !== detected.account) {
      for (const key of ['status','submittedAt','url','reportedWorkId']) if (!touched.has(key)) receipt.elements[key].value = ''
      evidence = detected = null
      feedback('read-feedback','')
      dirty = touched.size > 0
      updateReceipt()
    }
    preferences()
  }
  return {
    supplement, preferences, reset, accountChanged, rememberEditor,
    get matchPending() { return !!matchValue() && evidence?.matchedTitle !== matchValue() },
    get evidence() { return evidence },
    get detected() { return detected },
    get receiptEdited() { return dirty },
    get hasEdits() { return dirty || !!detected },
    get readingResult() { return readingExplicit },
  }
}
