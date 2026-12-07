(() => {
  if (globalThis.__creatorDeskUploadListener) return
  globalThis.__creatorDeskUploadListener = true

  function matchSite(site) {
    if (!site || location.origin !== site.origin) return false
    const paths = Array.isArray(site.paths) ? site.paths : [site.path]
    return paths.some(prefix => location.pathname.startsWith(prefix))
  }

  function findFileInput(kind) {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(input => !input.disabled)
    if (kind === 'cover') {
      const images = inputs.filter(input => /image\/|\.(png|jpe?g|webp)\b/i.test(input.accept))
      const visible = images.filter(input => {
        const host = input.parentElement
        return host && host.getClientRects().length > 0
      })
      if (visible.length === 1) return visible[0]
      if (images.length === 1) return images[0]
      return null
    }
    const videos = inputs.filter(input => /video\/|\.mp4\b/i.test(input.accept))
    const single = inputs.length === 1 && !inputs[0].accept && /上传视频|选择视频|发布视频|拖拽视频|上传文件|Upload/i.test(document.body.innerText)
    return videos.length === 1 ? videos[0] : single ? inputs[0] : null
  }

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'creator-desk-upload' || port.sender?.id !== chrome.runtime.id) return
    let transfer
    port.onMessage.addListener(message => {
      const reply = result => port.postMessage(result)
      if (message.type === 'begin') {
        if (!matchSite(message.site)) {
          return reply({ code: 'wrong_page', error: '当前页面不是对应的视频上传页，请先登录并切到上传页。' })
        }
        const kind = message.kind === 'cover' ? 'cover' : 'video'
        const input = findFileInput(kind)
        if (!input) {
          if (kind === 'cover') return reply({ skipped: true, reason: '页面暂未展开独立的封面上传控件，可在页面手动选择封面。' })
          return reply({ code: 'no_input', error: '没有找到唯一的视频上传控件。请先停在视频上传页，或使用平台的文件选择按钮。' })
        }
        if (input.files?.length) {
          return reply({ alreadySelected: true, fileName: input.files[0]?.name ?? '' })
        }
        transfer = { input, name: message.name, mime: message.mime || (kind === 'cover' ? 'image/png' : 'video/mp4'), parts: [], size: 0 }
        return reply({ ready: true })
      }
      if (!transfer) return reply({ error: '上传会话已失效，请重新开始。' })
      if (message.type === 'chunk') {
        const bytes = typeof Uint8Array.fromBase64 === 'function'
          ? Uint8Array.fromBase64(message.data)
          : Uint8Array.from(atob(message.data), value => value.charCodeAt(0))
        transfer.parts.push(bytes)
        transfer.size += bytes.byteLength
        return reply({ received: true })
      }
      if (message.type === 'finish') {
        const { input, name, mime, parts, size } = transfer
        transfer = null
        if (!input.isConnected || input.files?.length || !size || size !== message.size) {
          return reply({ error: '上传页或已选文件有变化，请核对当前表单。' })
        }
        const data = new DataTransfer()
        data.items.add(new File(parts, name, { type: mime }))
        input.files = data.files
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        return reply({ ok: true })
      }
      return reply({ error: '无法识别这个上传操作。' })
    })
  })
})()
