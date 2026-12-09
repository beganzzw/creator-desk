import { deskOrigin, fetchDraft, registerPublishWatch, slot } from './desk-api.js'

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
  if (stored?.workId === workId && stored.platform === platform && stored.origin === origin && stored.materialKey === draft.materialKey) {
    const previous = await chrome.tabs.get(stored.tabId).catch(() => null)
    if (previous?.url && new URL(previous.url).origin === new URL(draft.platform.upload).origin) {
      tab = await chrome.tabs.update(previous.id, { active: true }).catch(() => null)
    }
  }
  const freshTab = !tab
  tab ??= await chrome.tabs.create({ url: draft.platform.upload, windowId, active: true })
  const watch = await registerPublishWatch(origin, { workId, platform })
  const opened = await panelOpened
  await chrome.storage.session.set({ [key]: { workId, platform, origin, materialKey: draft.materialKey, tabId: tab.id, workbenchTabId, freshTab: freshTab && opened, watch } })
  const message = opened ? `已打开${draft.platform.name}发布页和侧栏。` : `已打开${draft.platform.name}发布页。请点击工具栏的洞察发布助手。`
  return { ok: true, watch, message: message + watch.message }
}
