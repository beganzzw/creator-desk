import { editorSite } from './manual.js'
import { allowCreatorPage, hasCreatorPermission } from './creator-page.js'
import { readPlatformResult } from './read-result.js'
import { fillExtraFields } from './extra-fields.js'

const byId = id => document.getElementById(id)
const receipt = byId('receipt-form')
const settings = byId('extra-form')
const persistent = ['collection', 'category', 'visibility']
const account = () => receipt.elements.account.value

export function publishingTools({ context, feedback, setStep, updateReceipt }) {
  let version = 0, preferenceKey = '', preferenceLoad, dirty = false, reading = false, detected = null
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
  // Explicit XHS reads may open a task-owned list. Never navigate the editor or scan other tabs.
  async function resultTab(task, site, manager, valid) {
    const key = resultKey(task)
    const listKey = `manager:${key}`
    const session = await chrome.storage.session.get([key, listKey])
    const [tab] = await chrome.tabs.query({windowId:task.windowId, active:true})
    const url = tab?.url && new URL(tab.url)
    const owned = url?.origin === site.origin && (tab.id === task.tabId || tab.id === session[key])
    const list = url?.origin === site.origin && /^\/new\/note-manager\/?$/.test(url.pathname)
    if (!manager) {
      if (owned || (site.id === 'xhs' && list && tab.id === session[listKey])) return tab.id
      throw Error('请切回本次发布页或已填写的编辑页。')
    }
    if (list && (owned || tab.id === session[listKey])) return tab.id
    if (owned && /^\/publish[/-](success|result)\/?$/.test(url.pathname)) return tab.id
    if (!valid()) return
    const opened = await chrome.tabs.create({windowId:task.windowId, active:true, url:site.origin + '/new/note-manager'})
    await chrome.storage.session.set({[listKey]:opened.id})
    for (let i=0; i<40 && valid(); i++) {
      await new Promise(resolve => setTimeout(resolve,300))
      const current = await chrome.tabs.get(opened.id)
      if (!current.active || current.windowId !== task.windowId) throw Error('已切换页面，停止读取。')
      if (!current.url || current.status !== 'complete') continue
      const page = new URL(current.url)
      if (page.origin !== site.origin) throw Error('小红书页面已变化，停止读取。')
      if (page.pathname === '/login') throw Error('请登录小红书创作服务平台后重新读取。')
      if (/^\/new\/note-manager\/?$/.test(page.pathname)) return opened.id
    }
    throw Error('笔记管理页未加载完成，请稍后重新读取。')
  }
  async function supplement(task, draft, tabId, signal, explicit = false) {
    await preferenceLoad
    if (signal.aborted || task !== context().task) return
    const fields = Object.fromEntries([...new FormData(settings)].map(([key,value]) => [key, value.trim()]))
    const configured = Object.values(fields).some(Boolean)
    if (byId('opt-topics').checked) fields.topics = draft.materials.topics || ''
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
  const edited = () => { dirty = true; version++ }
  receipt.addEventListener('input', edited)
  receipt.addEventListener('change', edited)
  function reset() {
    version++
    dirty = false
    detected = null
    preferenceKey = ''
    settings.reset()
    byId('remember').disabled = true
    byId('scope').textContent = ''
    byId('preferences').open = false
    document.querySelector('[data-step=extra]').hidden = true
    feedback('extra-feedback','')
    feedback('read-feedback','')
    byId('receipt').querySelector('details').open = false
    byId('read-result').hidden = !context().task?.startedAt || !['wechat','xhs','channels','douyin','bilibili'].includes(context().draft?.platform.id)
  }
  async function read(explicit) {
    const {task, draft, ready, choices, busy} = context()
    if (!task || !draft || reading || byId('receipt').hidden || byId('read-result').hidden) return
    if (!explicit && (dirty || detected || document.hidden || Date.now() - task.startedAt > 3600000)) return
    if (busy || !ready || !choices.length) {
      if (explicit) feedback('read-feedback',busy ? '请等待当前操作完成。' : '请先加载该平台账号。','error')
      return
    }
    const revision = version
    const valid = () => revision === version && task === context().task && !context().busy && context().ready
    const button = byId('read-result')
    reading = button.disabled = true
    try {
      const site = editorSite(draft)
      if (explicit) await allowCreatorPage(site)
      else if (!await hasCreatorPermission(site)) return
      const wxHome = explicit && site.id === 'wechat' && ['video','image_set'].includes(draft.contentType || 'video')
      const lookupToday = wxHome && !draft.scheduledAt
      const manager = explicit && site.id === 'xhs' && (draft.contentType || 'video') === 'video'
      if ((site.id === 'xhs' || wxHome) && task.materialKey && draft.materialKey !== task.materialKey) throw Error('工作台备稿已变化，请从工作台重新打开这期作品，只读取结果。')
      if (manager) feedback('read-feedback','')
      const tabId = await resultTab(task, site, manager, valid)
      if (!valid()) return
      const args = {origin:site.origin,platform:site.id,contentType:draft.contentType || 'video',title:draft.materials.title,
        account:account(),accounts:choices,scheduledAt:draft.scheduledAt || '',startedAt:task.startedAt}
      let result
      for (let i=0; ; i++) {
        const [frame] = await chrome.scripting.executeScript({target:{tabId},func:readPlatformResult,args:[{...args, explain:manager || wxHome, lookupToday}]})
        if (!valid()) return
        result = frame?.result
        if (!manager) break
        const [active] = await chrome.tabs.query({windowId:task.windowId, active:true})
        if (!valid()) return
        if (active?.id !== tabId) throw Error('已切换页面，停止读取。')
        if (result?.status || i >= 8) break
        await new Promise(resolve => setTimeout(resolve,400))
        if (!valid()) return
      }
      if (wxHome && !result) throw Error('请在本次公众号页面打开首页，核对定时发表或近期发表记录。')
      if ((manager || wxHome) && result?.reason) throw Error(result.reason)
      if (manager && !result) throw Error('未确认笔记的状态、类型、时间或作品 ID，请核对笔记管理。')
      if (!result || !choices.includes(result.account) || (account() && account() !== result.account)) throw Error('未找到账号、标题和时间一致的唯一结果，可手动登记。')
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
            (args.scheduledAt ? at !== args.scheduledAt : site.id !== 'xhs' && !wxHome) ||
            (site.id === 'xhs' && !/^[a-f\d]{24}$/i.test(result.platformWorkId))) throw Error('预约时间或作品身份与本次设置不符。')
      }
      if (!booked) {
        const time = Date.parse(result.submittedAt+':00+08:00')
        const sameDay = lookupToday && result.status === 'published' && /^\d+:\d+$/.test(result.platformWorkId) &&
          result.submittedAt.slice(0,10) === new Date(Date.now()+28800000).toISOString().slice(0,10)
        if (!Number.isFinite(time) || (!sameDay && time < Math.floor(task.startedAt/60000)*60000) || time > Date.now() || (args.scheduledAt && result.submittedAt < args.scheduledAt)) throw Error('平台时间不在本次发布范围内。')
      }
      const values = {status:result.status, submittedAt:booked ? '' : result.submittedAt, url:booked ? '' : result.url || '', reportedWorkId:result.platformWorkId || ''}
      if (detected && (detected.platformWorkId !== result.platformWorkId || detected.account !== result.account || detected.scheduledAt !== result.scheduledAt)) throw Error('平台作品、账号或预约时间已变化，请核对原发布记录。')
      if ((dirty || booked) && Object.entries(values).some(([k,v]) => receipt.elements[k].value && receipt.elements[k].value !== v)) throw Error('读取结果与手填内容不同，已保留手填内容。')
      receipt.elements.account.value = result.account
      for (const [k,v] of Object.entries(values)) receipt.elements[k].value = v
      detected = result
      dirty = false
      updateReceipt()
      preferences()
      byId('receipt').querySelector('details').open = true
      feedback('read-feedback','')
    } catch (error) {
      if (explicit && valid()) feedback('read-feedback', error.message, 'error')
    } finally { reading = button.disabled = false }
  }
  byId('read-result').onclick = () => read(true)
  setInterval(() => read(false), 5000)
  function accountChanged() {
    version++
    if (detected && account() !== detected.account) {
      for (const key of ['status','submittedAt','url','reportedWorkId']) receipt.elements[key].value = ''
      detected = null
      dirty = false
      updateReceipt()
    }
    preferences()
  }
  return { supplement, preferences, reset, accountChanged, rememberEditor, get detected() { return detected } }
}
