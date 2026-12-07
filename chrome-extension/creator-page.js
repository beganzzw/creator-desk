export const adaptable = {
  douyin: {
    id: 'douyin',
    name: '抖音',
    origin: 'https://creator.douyin.com',
    paths: ['/creator-micro/content/'],
    title: 'input[placeholder="填写作品标题，为作品获得更多流量"], input[placeholder*="作品标题"], input[placeholder*="标题"]',
    body: '[contenteditable="true"]',
    topicsInBody: true,
    coverPreference: '3:4',
    publicHosts: ['douyin.com', 'iesdouyin.com'],
  },
  xhs: {
    id: 'xhs',
    name: '小红书',
    origin: 'https://creator.xiaohongshu.com',
    paths: ['/publish/'],
    title: 'input[placeholder="填写标题会有更多赞哦"], input[placeholder*="标题"]',
    body: '#post-textarea[contenteditable="true"], [contenteditable="true"].tiptap, [contenteditable="true"].ProseMirror, [contenteditable="true"]',
    topicsInBody: true,
    coverPreference: '3:4',
    publicHosts: ['xiaohongshu.com', 'xhslink.com'],
  },
  channels: {
    id: 'channels',
    name: '微信视频号',
    origin: 'https://channels.weixin.qq.com',
    paths: ['/platform/post/'],
    title: 'input[placeholder*="短标题"], input[placeholder*="标题"]',
    body: '.input-editor[contenteditable="true"], [contenteditable="true"]',
    topicsInBody: true,
    coverPreference: '3:4',
    publicHosts: ['weixin.qq.com'],
  },
  bilibili: {
    id: 'bilibili',
    name: 'B站',
    origin: 'https://member.bilibili.com',
    paths: ['/platform/upload/'],
    title: 'input[placeholder*="标题"]',
    body: '[contenteditable="true"], textarea[placeholder*="简介"], textarea',
    tagInput: 'input[placeholder*="回车键Enter创建标签"], input[placeholder*="按回车键Enter创建标签"], input[placeholder*="标签"]',
    topicsInBody: false,
    coverPreference: '16:9',
    publicHosts: ['bilibili.com', 'b23.tv'],
  },
  kuaishou: {
    id: 'kuaishou',
    name: '快手',
    origin: 'https://cp.kuaishou.com',
    paths: ['/article/publish/'],
    title: '',
    body: '#work-description-edit[contenteditable="true"], [contenteditable="true"], textarea',
    topicsInBody: true,
    mergeTitleIntoBody: true,
    coverPreference: '3:4',
    publicHosts: ['kuaishou.com', 'gifshow.com'],
  },
  zhihu: {
    id: 'zhihu',
    name: '知乎',
    origin: 'https://www.zhihu.com',
    paths: ['/upload-video', '/zvideo'],
    title: 'input[placeholder*="标题"], textarea[placeholder*="标题"]',
    body: 'textarea[placeholder*="简介"], textarea[placeholder*="描述"], [contenteditable="true"]',
    topicsInBody: false,
    coverPreference: '16:9',
    publicHosts: ['zhihu.com'],
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    origin: 'https://studio.youtube.com',
    paths: ['/'],
    title: '#textbox[aria-label*="标题"], #textbox[aria-label*="title" i]',
    body: '#textbox[aria-label*="向观看者介绍"], #textbox[aria-label*="Tell viewers" i], #textbox[aria-label*="说明"], #textbox[aria-label*="description" i]',
    topicsInBody: true,
    coverPreference: '16:9',
    publicHosts: ['youtube.com', 'youtu.be'],
  },
}

export function inspectCreatorPage(site) {
  const paths = Array.isArray(site.paths) ? site.paths : [site.path]
  const onOrigin = location.origin === site.origin
  const onUploadPath = onOrigin && paths.some(prefix => location.pathname.startsWith(prefix))
  const text = (document.body?.innerText ?? '').slice(0, 1200)
  const loginRequired = /login|passport|signin|oauth/i.test(location.pathname + location.search)
    || (!onOrigin && /扫码登录|验证码登录|手机号登录|登录/i.test(text))

  const visibleUnique = selector => {
    if (!selector) return null
    for (const part of selector.split(',').map(s => s.trim()).filter(Boolean)) {
      const nodes = Array.from(document.querySelectorAll(part)).filter(node => node.getClientRects().length && !node.disabled && !node.readOnly)
      if (nodes.length === 1) return nodes[0]
    }
    return null
  }

  const inputs = Array.from(document.querySelectorAll('input[type="file"]')).filter(input => !input.disabled)
  const videoInputs = inputs.filter(input => /video\/|\.mp4\b/i.test(input.accept))
  const videoInput = videoInputs.length === 1 ? videoInputs[0] : (inputs.length === 1 && !inputs[0].accept ? inputs[0] : null)
  const coverInputs = inputs.filter(input => /image\/|\.(png|jpe?g|webp)\b/i.test(input.accept))

  return {
    url: location.href,
    onOrigin,
    onUploadPath,
    loginRequired,
    hasVideoInput: Boolean(videoInput),
    hasVideoSelected: Boolean(videoInput?.files?.length),
    hasTitle: Boolean(visibleUnique(site.title)),
    hasBody: Boolean(visibleUnique(site.body)),
    hasCoverInput: coverInputs.length === 1,
  }
}

export function fillCreatorPage(site, copy, options = {}) {
  const paths = Array.isArray(site.paths) ? site.paths : [site.path]
  if (location.origin !== site.origin || !paths.some(prefix => location.pathname.startsWith(prefix))) {
    return { error: '请先登录并打开对应的视频发布表单。' }
  }

  const findControl = selector => {
    if (!selector) return null
    for (const part of selector.split(',').map(s => s.trim()).filter(Boolean)) {
      const elements = Array.from(document.querySelectorAll(part)).filter(node => node.getClientRects().length && !node.disabled && !node.readOnly)
      if (elements.length === 1) return elements[0]
    }
    return null
  }

  const normalized = text => String(text ?? '').replace(/\s+/g, ' ').trim()
  const readValue = node => {
    if (!node) return ''
    return node.isContentEditable ? node.innerText : node.value
  }
  const writeValue = (node, value) => {
    if (node.isContentEditable) {
      node.focus({ preventScroll: true })
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(node)
      sel.removeAllRanges()
      sel.addRange(range)
      document.execCommand('insertText', false, value)
      node.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' }))
      return
    }
    const proto = node.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
    node.dispatchEvent(new Event('change', { bubbles: true }))
  }

  const includeTopics = options.includeTopics !== false
  const expectedTitle = site.mergeTitleIntoBody ? '' : (copy.title ?? '').trim()
  const bodyParts = []
  if (site.mergeTitleIntoBody && copy.title) bodyParts.push(copy.title.trim())
  if (copy.body) bodyParts.push(copy.body.trim())
  if (includeTopics && site.topicsInBody && copy.topics) {
    const cleanTopics = copy.topics.trim()
    if (cleanTopics && !bodyParts.join('\n').includes(cleanTopics)) bodyParts.push(cleanTopics)
  }
  const expectedBody = bodyParts.join('\n\n').trim()

  const titleNode = expectedTitle ? findControl(site.title) : null
  const bodyNode = expectedBody ? (findControl(site.body) ?? findControl('[contenteditable="true"]')) : null

  if ((expectedTitle && !titleNode) || (expectedBody && !bodyNode)) {
    return { code: 'form_not_ready', error: '发布页尚未出现唯一的标题或正文控件。传完成片后会自动重试，也可以复制文案手动填写。' }
  }

  const conflict = (current, expected) => current.trim() && normalized(current) !== normalized(expected)
  if ((titleNode && conflict(readValue(titleNode), expectedTitle)) || (bodyNode && conflict(readValue(bodyNode), expectedBody))) {
    return { error: '发布页已有不同内容，为避免覆盖你的修改，请先核对当前草稿。' }
  }

  if (titleNode && typeof titleNode.maxLength === 'number' && titleNode.maxLength > 0 && expectedTitle.length > titleNode.maxLength) {
    return { error: `标题（${expectedTitle.length} 字）超过发布页的 ${titleNode.maxLength} 字限制，请手动精简。` }
  }

  let titleWritten = false
  let bodyWritten = false
  if (titleNode && !readValue(titleNode).trim()) {
    writeValue(titleNode, expectedTitle)
    titleWritten = true
  }
  if (bodyNode && !readValue(bodyNode).trim()) {
    writeValue(bodyNode, expectedBody)
    bodyWritten = true
  }

  let tagsFilled = 0
  if (includeTopics && !site.topicsInBody && site.tagInput && copy.topics) {
    const tagBox = findControl(site.tagInput)
    if (tagBox) {
      const tags = copy.topics.split(/[\s,，、#＃]+/).map(t => t.trim()).filter(Boolean).slice(0, 10)
      for (const tag of tags) {
        writeValue(tagBox, tag)
        tagBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }))
        tagBox.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }))
        tagsFilled += 1
      }
    }
  }

  if ((titleNode && normalized(readValue(titleNode)) !== normalized(expectedTitle))
    || (bodyNode && normalized(readValue(bodyNode)) !== normalized(expectedBody))) {
    return { error: '发布页回读和原文不一致，请核对当前表单或复制后手动填写。' }
  }

  return {
    ok: true,
    alreadyFilled: !titleWritten && !bodyWritten,
    titleFilled: Boolean(titleNode),
    bodyFilled: Boolean(bodyNode),
    topicsIncluded: Boolean(includeTopics && copy.topics && (site.topicsInBody || tagsFilled > 0)),
    tagsFilled,
  }
}

export async function hasCreatorPermission(site) {
  return chrome.permissions.contains({ origins: [`${site.origin}/*`] })
}

export async function allowCreatorPage(site) {
  if (!await chrome.permissions.request({ origins: [`${site.origin}/*`] })) {
    throw new Error(`请授权访问 ${site.name} 创作者页面，或从下方复制素材手动填写。`)
  }
}

function base64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64()
  let text = ''
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 32768))
  }
  return btoa(text)
}

function mimeFromPath(path) {
  if (/\.png$/i.test(path)) return 'image/png'
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg'
  if (/\.webp$/i.test(path)) return 'image/webp'
  return 'video/mp4'
}

export async function uploadCreatorFile(tabId, site, asset, url, { kind = 'video', onProgress, signal } = {}) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['upload-bridge.js'] })
  const port = chrome.tabs.connect(tabId, { name: 'creator-desk-upload', frameId: 0 })
  let queued
  port.onMessage.addListener(message => queued?.(message))
  port.onDisconnect.addListener(() => queued?.({ error: '发布页已关闭或切换，请重新打开。' }))

  function send(data) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('已取消自动填写。'))
      const timeout = setTimeout(() => finish({ error: '发布页没有响应，请用页面的文件选择按钮上传。' }), 12000)
      function finish(message) {
        clearTimeout(timeout)
        queued = null
        if (message.error) reject(new Error(message.error))
        else resolve(message)
      }
      queued = finish
      try { port.postMessage(data) } catch { finish({ error: '发布页已关闭或切换，请重新打开。' }) }
    })
  }

  try {
    const file = asset.path.split(/[\\/]/).pop()
    const mime = mimeFromPath(asset.path)
    const begin = await send({ type: 'begin', site, kind, name: file, mime })
    if (begin.alreadySelected) return { alreadySelected: true, fileName: begin.fileName }
    if (begin.skipped) return { skipped: true, reason: begin.reason }

    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error(kind === 'cover' ? '无法读取本地封面。' : '无法读取本地成片。')
    const limit = kind === 'cover' ? 20 * 1024 * 1024 : 200 * 1024 * 1024
    if (Number(response.headers.get('content-length')) > limit) {
      throw new Error(kind === 'cover' ? '封面文件过大，请手动上传。' : '成片超过 200 MB，请复制路径到平台的文件选择窗口上传。')
    }
    const blob = await response.blob()
    if (!blob.size || blob.size > limit) {
      throw new Error('文件为空或超出大小限制，请使用发布页的文件选择按钮。')
    }
    const stride = 1024 * 1024
    for (let offset = 0; offset < blob.size; offset += stride) {
      if (signal?.aborted) throw new Error('已取消自动填写。')
      const slice = await blob.slice(offset, offset + stride).arrayBuffer()
      await send({ type: 'chunk', data: base64(new Uint8Array(slice)) })
      onProgress?.(Math.min(100, Math.floor((offset + slice.byteLength) / blob.size * 100)))
    }
    await send({ type: 'finish', size: blob.size })
    return { ok: true }
  } finally { port.disconnect() }
}

export async function uploadCreatorVideo(tabId, site, asset, url, onProgress, signal) {
  return uploadCreatorFile(tabId, site, asset, url, { kind: 'video', onProgress, signal })
}

export function pickCoverAsset(assets, site) {
  const images = assets.filter(asset => /\.(png|jpe?g|webp)$/i.test(asset.path))
  if (!images.length) return null
  const pref = site.coverPreference || '3:4'
  return images.find(asset => asset.title.includes(pref))
    ?? images.find(asset => (pref === '3:4' ? /3x4|竖/i : /16x9|4x3|横/i).test(asset.path))
    ?? images[0]
}

async function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('已取消自动填写。'))
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    function onAbort() { clearTimeout(timer); reject(new Error('已取消自动填写。')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function waitForTabLoaded(tabId, signal) {
  for (let i = 0; i < 40; i++) {
    if (signal?.aborted) throw new Error('已取消自动填写。')
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (!tab) throw new Error('发布页已关闭，请点击「切回发布页」重新打开。')
    if (tab.status === 'complete') return tab
    await sleep(350, signal)
  }
}

export async function autoPreparePublish({ tabId, site, draft, origin, includeTopics = true, tryCover = true, signal, onStep }) {
  const report = (step, state, text) => onStep?.({ step, state, text })
  const warnings = []

  report('video', 'active', '正在检查发布页状态…')
  await waitForTabLoaded(tabId, signal)

  const inspect = async () => {
    const res = await chrome.scripting.executeScript({ target: { tabId }, func: inspectCreatorPage, args: [site] })
    return res[0]?.result
  }

  let state = await inspect()
  if (!state || state.loginRequired || !state.onOrigin) {
    report('video', 'error', `请先在左侧登录 ${site.name}，完成后再点「一键自动填好」。`)
    throw new Error(`当前停在登录页或非 ${site.name} 域名，请先扫码登录后重试。`)
  }

  // Step 1: Upload video if present and not yet uploaded
  const video = draft.assets.find(asset => /\.mp4$/i.test(asset.path))
  if (video) {
    if (state.hasVideoSelected || (state.hasTitle && state.hasBody && !state.hasVideoInput)) {
      report('video', 'done', '发布页已就绪（跳过重复上传成片）')
    } else if (state.hasVideoInput) {
      report('video', 'active', '正在上传成片 0%…')
      const up = await uploadCreatorFile(tabId, site, video, `${origin}${video.href}`, {
        kind: 'video',
        signal,
        onProgress: pct => report('video', 'active', `正在传递成片 ${pct}%…`),
      })
      report('video', 'done', up.alreadySelected ? '成片已在上传队列中' : '成片已交给发布页上传')
    } else {
      report('video', 'warn', '未检测到视频上传框，请确认当前在上传页或手动选片')
      warnings.push('视频未自动上传，请检查页面文件选择框')
    }
  } else {
    report('video', 'warn', '工作台未归档该作品的 MP4 成片，请在页面手动选片')
    warnings.push('本地未归档成片，请在平台页面手动选择视频')
  }

  // Step 2: Wait for form controls (title/body) to appear, then fill & verify
  report('copy', 'active', '正在等待发布表单展开…')
  let fillResult = null
  for (let attempt = 0; attempt < 35; attempt++) {
    if (signal?.aborted) throw new Error('已取消自动填写。')
    const exec = await chrome.scripting.executeScript({
      target: { tabId },
      func: fillCreatorPage,
      args: [site, draft.materials, { includeTopics }],
    })
    fillResult = exec[0]?.result
    if (fillResult?.ok) break
    if (fillResult?.code !== 'form_not_ready') break
    report('copy', 'active', `等待视频解析并展开表单（${attempt + 1}s）…`)
    await sleep(1000, signal)
  }

  if (!fillResult?.ok) {
    report('copy', 'error', fillResult?.error ?? '未能定位标题或正文输入框')
    throw new Error(fillResult?.error ?? '发布表单尚未就绪，等待视频解析完成后可点「一键自动填好」重试。')
  }

  const copySummary = [
    fillResult.titleFilled ? '标题' : '',
    fillResult.bodyFilled ? '正文' : '',
    fillResult.topicsIncluded ? '话题' : '',
  ].filter(Boolean).join('、')
  report('copy', 'done', `${copySummary || '文案'}已填入并回读一致`)

  // Step 3: Optional cover upload + platform settings reminder
  const cover = pickCoverAsset(draft.assets, site)
  if (tryCover && cover) {
    report('cover', 'active', '正在检查独立封面上传控件…')
    const covRes = await uploadCreatorFile(tabId, site, cover, `${origin}${cover.href}`, { kind: 'cover', signal }).catch(err => ({ skipped: true, reason: err.message }))
    if (covRes.ok) {
      report('cover', 'done', `已传入「${cover.title}」，请在页面核对裁切与 AI 声明`)
    } else if (covRes.alreadySelected) {
      report('cover', 'done', '页面已有封面，请核对构图与 AI 声明')
    } else {
      report('cover', 'warn', `封面需在页面手动点选（可复制下方「${cover.title}」路径），并核对 AI 声明`)
      warnings.push('封面与 AI 声明请在平台页面确认')
    }
  } else {
    report('cover', 'warn', '请在平台核对封面、话题联想、合集与 AI 声明')
  }

  // Step 4: Deliberately stop right before final human publish click
  report('confirm', 'ready', `已准备就绪：请在左侧核对无误后，手动点击「发布」`)
  return { ok: true, fillResult, warnings }
}

export async function readActiveReceipt(tabId, site) {
  const now = new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now)
  const get = type => parts.find(p => p.type === type)?.value ?? ''
  const beijingNow = `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`

  let detectedUrl = ''
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId }, func: () => location.href })
    const href = res[0]?.result ?? ''
    if (href && site?.publicHosts) {
      const parsed = new URL(href)
      const isUploadPage = /upload|publish|create|edit/i.test(parsed.pathname)
      const matchesHost = site.publicHosts.some(h => parsed.hostname === h || parsed.hostname.endsWith(`.${h}`))
      if (matchesHost && !isUploadPage) detectedUrl = href
    }
  } catch { /* ignore if permission not granted */ }

  return { submittedAt: beijingNow, url: detectedUrl }
}
