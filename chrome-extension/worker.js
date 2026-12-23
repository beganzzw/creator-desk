import { deskOrigin, fetchDraft, registerPublishWatch, slot } from './desk-api.js'

const desks = new Set([deskOrigin, 'http://localhost:8789'])
const activeWindows = new Set()

function setAction() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error)
}
chrome.runtime.onInstalled.addListener(setAction)
chrome.runtime.onStartup.addListener(setAction)
chrome.windows.onRemoved.addListener(windowId => chrome.storage.session.remove(slot(windowId)))

// Read only the manifest in Chrome's own extension directory. Never fetch executable code.
let checking = false
async function checkLocalVersion() {
  if (checking || activeWindows.size) return
  checking = true
  try {
    const current = chrome.runtime.getManifest()
    const response = await fetch(chrome.runtime.getURL('manifest.json'), {cache:'no-store'})
    if (!response.ok) return
    const next = await response.json()
    if (next.key !== current.key || next.name !== current.name || !/^\d+(?:\.\d+){0,3}$/.test(next.version)) return
    const parts = current.version.split('.').map(Number)
    const delta = next.version.split('.').map((part,i) => Number(part) - (parts[i] || 0))
    if (!(delta.find(n => n !== 0) > 0)) return
    const records = await chrome.storage.session.get(null)
    const tabs = await chrome.tabs.query({})
    const open = new Set(tabs.map(tab => tab.id))
    if (Object.entries(records).some(([key,value]) => key.startsWith('publish:') && open.has(value.tabId) ||
        /^(manager:)?receipt-tab:/.test(key) && open.has(value))) return
    const panels = await chrome.runtime.getContexts({documentUrls:[chrome.runtime.getURL('panel.html')]})
    if (!panels.length && !activeWindows.size) chrome.runtime.reload()
  } catch (error) { console.warn('暂未完成本地版本检查', error.message) }
  finally { checking = false }
}

// Reload invalidates content scripts in existing tabs. Restore the bridge without refreshing the page.
chrome.runtime.onInstalled.addListener(async ({reason}) => {
  if (reason !== 'update') return
  const tabs = await chrome.tabs.query({url:[...desks].map(origin => origin + '/*')})
  for (const tab of tabs) {
    if (!tab.url || !desks.has(new URL(tab.url).origin) || new URL(tab.url).pathname !== '/') continue
    await chrome.scripting.executeScript({target:{tabId:tab.id},files:['workbench.js']}).catch(() => {})
  }
})

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!sender.tab || !sender.url) return
  const senderUrl = new URL(sender.url)
  if (!desks.has(senderUrl.origin) || senderUrl.pathname !== '/' || sender.frameId !== 0) return
  if (message?.type === 'checkLocalVersion') {
    checkLocalVersion().then(() => reply(true))
    return true
  }
  if (message?.type !== 'startPublish') return
  const { windowId } = sender.tab
  if (activeWindows.has(windowId)) {
    reply({ ok: false, error: '正在打开上一个发布任务。' })
    return
  }
  activeWindows.add(windowId)
  // Chrome associates this call with the workbench button's user gesture.
  const panelOpened = chrome.sidePanel.open({ windowId }).then(() => true, () => false)
  startPublish(message, senderUrl.origin, windowId, sender.tab.id, panelOpened)
    .then(reply, error => reply({ ok: false, error: error.message }))
    .finally(() => activeWindows.delete(windowId))
  return true
})

async function startPublish({ workId, platform, method, scheduledAt, materialKey }, origin, windowId, workbenchTabId, panelOpened) {
  const manualReceipt = method === 'manual'
  if ((scheduledAt || platform.includes('__')) && !manualReceipt) throw new Error('请刷新工作台并重新选择发布方式。')
  const options = manualReceipt ? { method, scheduledAt: scheduledAt || '', materialKey } : {}
  const draft = await fetchDraft(origin, workId, platform, options)
  if (manualReceipt && (draft.channelId !== platform || !draft.materialKey ||
      (platform.includes('__') && (!materialKey || draft.sourceMaterialKey !== materialKey)) ||
      (draft.scheduledAt || '') !== options.scheduledAt)) throw new Error('平台、时间或素材已变化，请刷新后重试。')
  if (draft.blocked) throw new Error(draft.blocked)
  const key = slot(windowId)
  const stored = (await chrome.storage.session.get(key))[key]
  let tab
  if (stored?.workId === workId && stored.platform === platform && stored.origin === origin && stored.materialKey === draft.materialKey) {
    const previous = await chrome.tabs.get(stored.tabId).catch(() => null)
    if (previous?.url && new URL(previous.url).origin === new URL(draft.platform.upload).origin) {
      tab = await chrome.tabs.update(previous.id, { active: true }).catch(() => null)
    }
  }
  const freshTab = !tab
  const startedAt = (!freshTab && stored.startedAt) || Date.now()
  tab ??= await chrome.tabs.create({ url: draft.platform.upload, windowId, active: true })
  const watch = manualReceipt ? null : await registerPublishWatch(origin, { workId, platform }, draft.watchEnabled)
  const opened = await panelOpened
  await chrome.storage.session.set({ [key]: { ...options, startedAt, windowId, workId, platform, origin, materialKey: draft.materialKey, tabId: tab.id, workbenchTabId, freshTab: freshTab && opened && !manualReceipt, watch } })
  const message = opened ? `已打开${draft.platform.name}发布页和侧栏。` : `已打开${draft.platform.name}发布页。请点击工具栏的洞察发布助手。`
  return { ok: true, watch, manualReceipt, message: message + (watch?.message || '') }
}
