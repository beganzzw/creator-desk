// File bytes cross the extension boundary in chunks. Keep local paths, origin and receipts out of the editor.
export function editorSite(draft) {
  const { platform, contentType } = draft
  const origin = new URL(platform.upload).origin
  if (!origin.startsWith('https://')) throw Error('发布页地址无效。')
  return { id: platform.id, name: platform.name, origin, contentType }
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
      if (!info?.ok || (data.scheduleOnly && data.contentType !== 'video' ? globalThis.deskPreparedKey !== data.materialKey : info.empty === false)) throw Error('当前编辑器已有内容，未重复上传。')
      store.set(id, { controller: new AbortController(), files: [], parts: [], draft: data })
      return { ok: true }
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
  } catch (error) { return { error: error.message } }
}

function encode(bytes) {
  if (bytes.toBase64) return bytes.toBase64()
  let raw = ''
  for (let i=0; i<bytes.length; i+=32768) raw += String.fromCharCode(...bytes.subarray(i, i+32768))
  return btoa(raw)
}

// All side panels in this Chrome session share the same attempt, even after changing the time.
export async function reserveEditor(task, tabId) {
  const key = `publish-attempt:${JSON.stringify([task.workId,task.platform])}`
  await navigator.locks.request(key, async () => {
    const previous = (await chrome.storage.session.get(key))[key]
    if (previous != null) throw Error('本次浏览器会话已开始填写，请核对原页和草稿，未重复上传。')
    await chrome.storage.session.set({ [key]: tabId })
  })
}

export async function runEditor(task, details, tabId, signal, progress, scheduleOnly = false, onImage) {
  const [frame] = await chrome.scripting.executeScript({ target:{ tabId }, files:['written-editor.js'] })
  if (!frame?.documentId) throw Error('无法确认编辑页。')
  const target = { tabId, documentIds: [frame.documentId] }
  const id = crypto.randomUUID()
  const invoke = async (action, data = null) => {
    if (action !== 'close') signal.throwIfAborted()
    const [response] = await chrome.scripting.executeScript({ target, func:editorCommand, args:[id, action, data] })
    if (!response?.result?.ok) throw Error(response?.result?.error || '编辑器未返回有效结果。')
  }
  const close = () => invoke('close').catch(() => {})
  const { contentType, channelId, scheduledAt, materials, images } = details
  const draft = { materialKey:details.materialKey, platform:{ id:details.platform.id }, channelId, contentType, scheduledAt,
    materials:{ title:materials.title, body:materials.body, topics:materials.topics },
    images:images.map(({ name, order, sha256 }) => ({ name, order, sha256 })) }
  signal.addEventListener('abort', close, { once:true })
  try {
    await invoke('inspect', { ...draft, scheduleOnly })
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
      await reserveEditor(task, tabId)
      const report = (message, sender) => {
        if (message?.type === 'editorProgress' && message.id === id && sender.tab?.id === tabId &&
            sender.documentId === frame.documentId && !signal.aborted && Number.isInteger(message.count) &&
            message.count > 0 && message.count <= images.length) onImage?.(message.count)
      }
      chrome.runtime.onMessage.addListener(report)
      try { await invoke('prepare') } finally { chrome.runtime.onMessage.removeListener(report) }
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
