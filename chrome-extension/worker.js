import { deskOrigin, fetchDraft, slot } from './desk-api.js'

const desks = new Set([deskOrigin, 'http://localhost:8789'])
const activeWindows = new Set()

function setAction() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error)
}
chrome.runtime.onInstalled.addListener(setAction)
chrome.runtime.onStartup.addListener(setAction)
chrome.windows.onRemoved.addListener(windowId => chrome.storage.session.remove(slot(windowId)))

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== 'startPublish' || !sender.tab || !sender.url) return
  const senderUrl = new URL(sender.url)
  if (!desks.has(senderUrl.origin) || senderUrl.pathname !== '/' || sender.frameId !== 0) return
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

async function startPublish({ workId, platform }, origin, windowId, workbenchTabId, panelOpened) {
  const draft = await fetchDraft(origin, workId, platform)
  if (draft.blocked) throw new Error(draft.blocked)
  const key = slot(windowId)
  const stored = (await chrome.storage.session.get(key))[key]
  let tab
  if (stored?.workId === workId && stored.platform === platform && stored.origin === origin) {
    const previous = await chrome.tabs.get(stored.tabId).catch(() => null)
    if (previous?.url && new URL(previous.url).origin === new URL(draft.platform.upload).origin) {
      tab = await chrome.tabs.update(previous.id, { active: true }).catch(() => null)
    }
  }
  tab ??= await chrome.tabs.create({ url: draft.platform.upload, windowId, active: true })
  await chrome.storage.session.set({ [key]: { workId, platform, origin, tabId: tab.id, workbenchTabId } })
  const opened = await panelOpened
  return { ok: true, message: opened ? `已打开${draft.platform.name}发布页和侧栏。` : `已打开${draft.platform.name}发布页。请点击工具栏的自媒体工作台发布助手。` }
}
