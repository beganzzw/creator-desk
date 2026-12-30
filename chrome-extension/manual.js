// File bytes cross the extension boundary in chunks. Keep local paths, origin and receipts out of the editor.
export function editorSite(draft) {
  const { platform, contentType } = draft
  const origin = new URL(platform.upload).origin
  if (!origin.startsWith('https://')) throw Error('发布页地址无效。')
  return { id: platform.id, name: platform.name, origin, contentType }
}

// A new WeChat photo editor may have no opener, or may be opened from a
// different home tab. Pin the user's explicit choice before fetching assets.
// The injected editor still checks the exact new-photo route, form and contents.
export async function capturePhotoEditor(windowId, site, permission) {
  const [tab] = await chrome.tabs.query({ windowId, active:true })
  const denied = await permission
  if (denied) throw denied
  if (!tab?.id || tab.windowId !== windowId || tab.pendingUrl) throw Error('贴图页正在切换，请等待加载完成后重试。')
  const current = await chrome.tabs.get(tab.id)
  if (!current.active || current.windowId !== windowId || current.pendingUrl ||
      !current.url || new URL(current.url).origin !== site.origin || (tab.url && tab.url !== current.url)) {
    throw Error('请在当前窗口切到公众号新建贴图页后重试。')
  }
  const [frame] = await chrome.scripting.executeScript({ target:{tabId:tab.id}, files:['written-editor.js'] })
  if (!frame?.documentId) throw Error('无法确认公众号贴图页。')
  return { tabId:tab.id, documentId:frame.documentId }
}

export async function activeEditor(task, site) {
  const [tab] = await chrome.tabs.query({ windowId: task.windowId, active: true })
  if (!tab?.url || new URL(tab.url).origin !== site.origin || (tab.id !== task.tabId && tab.openerTabId !== task.tabId)) {
    throw Error(`请在本次打开的${site.name}页面或其新建编辑页操作。`)
  }
  return tab.id
}

// Runs in the extension's isolated world, scoped to a single Chromium document ID.
async function editorCommand(id, action, data) {
  try {
    const editor = globalThis.deskWrittenEditor
    if (!editor) throw Error('编辑页已变化。')
    const store = globalThis.deskTransfer ??= new Map()
    if (action === 'inspect') {
      const info = await editor.inspect(data)
      if (data.scheduleOnly && data.contentType !== 'video') {
        if (!info?.ok || globalThis.deskPreparedKey !== data.materialKey ||
            (data.channelId === 'wechat__image_set' && info.imageCount !== data.images.length)) {
          throw Error('当前页面未确认本次填写，未设置定时，未重复上传。')
        }
      } else if (!info?.ok || (info.empty === false && !info.resume)) throw Error('当前编辑器已有内容或上传尚未结束，未重复上传。')
      // Keep the actual preview URLs inside this document's isolated world.
      store.set(id, { controller: new AbortController(), files: [], parts: [], draft: { ...data, resume:info.resume } })
      return { ok: true, resume:!!info.resume }
    }
    const transfer = store.get(id)
    if (!transfer) throw Error('本次填写已结束。')
    const { controller, draft, files, parts } = transfer
    if (action === 'close') {
      controller.abort(); store.delete(id)
    } else if (action === 'chunk') {
      parts.push(Uint8Array.from(atob(data.bytes), c => c.charCodeAt(0)))
      if (data.last) files.push(new File(parts.splice(0), draft.images[files.length].name, { type: data.type }))
    } else if (action === 'prepare') {
      const result = await editor.prepare(draft, files, controller.signal, count => {
        chrome.runtime.sendMessage({ type:'editorProgress', id, count }).catch(() => {})
      })
      if (!result?.ok || result.imageCount !== draft.images.length || draft.images.some((img,i) => result.orderedHashes?.[i] !== img.sha256)) throw Error('图片数量或顺序未确认。')
      globalThis.deskPreparedKey = draft.materialKey
    } else if (action === 'schedule') {
      const result = await editor.schedule(draft, controller.signal)
      if (!result?.ok || result.scheduledAt !== draft.scheduledAt) throw Error('平台定时时间未确认。')
    }
    return { ok: true }
  } catch (error) {
    return { error: error.message, beforePhotoUpload: action === 'prepare' && globalThis.deskWrittenEditor?.photoStarted === false }
  }
}

function encode(bytes) {
  if (bytes.toBase64) return bytes.toBase64()
  let raw = ''
  for (let i=0; i<bytes.length; i+=32768) raw += String.fromCharCode(...bytes.subarray(i, i+32768))
  return btoa(raw)
}

const attemptKey = task => `publish-attempt:${JSON.stringify([task.workId,task.platform])}`

// All side panels in this Chrome session share the same attempt, even after changing the time.
export async function reserveEditor(task, tabId) {
  const key = attemptKey(task)
  await navigator.locks.request(key, async () => {
    const previous = (await chrome.storage.session.get(key))[key]
    if (previous != null) throw Error('本次浏览器会话已开始填写，请核对原页和草稿，未重复上传。')
    await chrome.storage.session.set({ [key]: tabId })
  })
}

// Only inspect the recorded tab. A full navigation back to the WeChat home page
// ends its editor. A URL change within the same document does not.
export async function photoEditorGone(task, site, tabId = task.tabId, previous) {
  let tab
  try {
    tab = await chrome.tabs.get(tabId)
  } catch (error) {
    if (/^No tab with id:/i.test(error.message)) return true
    throw error
  }
  if (!tab.url || tab.pendingUrl || tab.discarded || tab.status !== 'complete' || tab.windowId !== task.windowId) return false
  const url = new URL(tab.url)
  if (url.origin !== site.origin || url.pathname !== '/cgi-bin/home') return false
  const key = attemptKey(task)
  const owner = previous ?? (await chrome.storage.session.get(key))[key]
  if (owner?.tabId !== tabId || !owner.documentId) return false
  const [page] = await chrome.scripting.executeScript({
    target: { tabId },
    func: origin => location.origin === origin && location.pathname === '/cgi-bin/home' &&
      !document.querySelector('.image-selector,.share-text__input'),
    args: [site.origin],
  })
  return Boolean(page?.result && page.documentId && page.documentId !== owner.documentId)
}

// A new WeChat photo document may replace a closed editor or a blank reload.
// Keep the owner across panel closures, time changes and ambiguous failures.
async function prepareWechatPhoto(task, site, tabId, documentId, signal, resume, prepare) {
  const key = attemptKey(task)
  await navigator.locks.request(key, { ifAvailable: true }, async lock => {
    if (!lock) throw Error('这件公众号图文正在填写，未重复上传。')
    const previous = (await chrome.storage.session.get(key))[key]
    if (previous != null) {
      const previousTab = previous.tabId ?? previous // Older extensions stored only the tab ID.
      if (previousTab !== tabId && !await photoEditorGone(task, site, previousTab, previous)) {
        throw Error('这件图文的原编辑页仍打开，未重复上传。请先核对并关闭原页。')
      }
      if (previous.documentId === documentId && (!resume || previous.complete || previous.materialKey && previous.materialKey !== task.materialKey)) throw Error('本页已尝试上传原图，未重复上传。请核对草稿后新建空白贴图。')
    }
    signal.throwIfAborted()
    const owner = { tabId, documentId, materialKey:task.materialKey }
    await chrome.storage.session.set({ [key]:owner })
    let requested = false
    try {
      if (await activeEditor(task, site) !== tabId) throw Error('编辑页已切换。')
      signal.throwIfAborted()
      requested = true
      await prepare()
      await chrome.storage.session.set({ [key]:{ ...owner, complete:true } })
    } catch (error) {
      // After dispatch only this exact document can confirm that no file was handed off.
      if (!requested || error.beforePhotoUpload) {
        if (previous != null) await chrome.storage.session.set({ [key]:previous })
        else await chrome.storage.session.remove(key)
      }
      throw error
    }
  })
}

export async function runEditor(task, details, tabId, signal, progress, scheduleOnly = false, onImage, pinnedPhoto) {
  const frame = pinnedPhoto ?? (await chrome.scripting.executeScript({ target:{ tabId }, files:['written-editor.js'] }))[0]
  if (pinnedPhoto && (pinnedPhoto.tabId !== tabId || await activeEditor(task, editorSite(details)) !== tabId)) {
    throw Error('编辑页已切换，未上传。')
  }
  if (!frame?.documentId) throw Error('无法确认编辑页。')
  const target = { tabId, documentIds: [frame.documentId] }
  const id = crypto.randomUUID()
  const invoke = async (action, data = null) => {
    if (action !== 'close') signal.throwIfAborted()
    const [response] = await chrome.scripting.executeScript({ target, func:editorCommand, args:[id, action, data] })
    if (!response?.result?.ok) throw Object.assign(Error(response?.result?.error || '编辑器未返回有效结果。'), {
      beforePhotoUpload: response?.result?.beforePhotoUpload === true,
    })
    return response.result
  }
  const close = () => invoke('close').catch(() => {})
  const { contentType, channelId, scheduledAt, materials, images } = details
  const draft = { materialKey:details.materialKey, platform:{ id:details.platform.id }, channelId, contentType, scheduledAt,
    materials:{ title:materials.title, body:materials.body, topics:materials.topics },
    images:images.map(({ name, order, sha256 }) => ({ name, order, sha256 })) }
  signal.addEventListener('abort', close, { once:true })
  try {
    const inspection = await invoke('inspect', { ...draft, scheduleOnly })
    if (!scheduleOnly) {
      for (const [i, image] of images.entries()) {
        if (!image.href?.startsWith('/asset/') || image.order !== i+1 || !/^[a-f0-9]{64}$/.test(image.sha256)) throw Error('原图信息不完整。')
        progress(`读取原图 ${i+1}/${images.length}`)
        const response = await fetch(task.origin + image.href, { signal, redirect:'error', cache:'no-store' })
        if (!response.ok) throw Error(`第 ${i+1} 张原图读取失败。`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        const type = /\.png$/i.test(image.name) ? 'image/png' : /\.webp$/i.test(image.name) ? 'image/webp' : 'image/jpeg'
        const size = 512 * 1024
        for (let j=0; j<bytes.length; j+=size) await invoke('chunk', { bytes:encode(bytes.subarray(j,j+size)), last:j+size>=bytes.length, type })
      }
      progress('填写并核对编辑内容')
      if (await activeEditor(task, editorSite(details)) !== tabId) throw Error('编辑页已切换。')
      signal.throwIfAborted()
      const report = (message, sender) => {
        if (message?.type === 'editorProgress' && message.id === id && sender.tab?.id === tabId &&
            sender.documentId === frame.documentId && !signal.aborted && Number.isInteger(message.count) &&
            message.count > 0 && message.count <= images.length) onImage?.(message.count)
      }
      chrome.runtime.onMessage.addListener(report)
      try {
        if (task.platform === 'wechat__image_set' && channelId === task.platform && contentType === 'image_set' && details.platform.id === 'wechat') {
          await prepareWechatPhoto(task, editorSite(details), tabId, frame.documentId, signal, inspection.resume, () => invoke('prepare'))
        } else {
          await reserveEditor(task, tabId)
          await invoke('prepare')
        }
      } finally { chrome.runtime.onMessage.removeListener(report) }
    }
    if (scheduledAt) {
      progress('核对平台定时')
      if (await activeEditor(task, editorSite(details)) !== tabId) throw Error('定时编辑页已切换。')
      await invoke('schedule')
    }
  } finally {
    signal.removeEventListener('abort', close)
    await close()
  }
}
