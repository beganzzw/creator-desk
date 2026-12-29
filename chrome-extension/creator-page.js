export const adaptable = {
  wechat: {
    id: 'wechat', name: '微信公众号', origin: 'https://mp.weixin.qq.com',
    paths: ['/cgi-bin/appmsg', '/cgi-bin/video_edit', '/cgi-bin/operate_video'],
    manualOnly: true,
    title: 'input[placeholder*="标题"], input[name="title"], input#js_title',
    body: 'textarea[placeholder*="简介"], textarea[placeholder*="描述"], textarea[name="desc"], textarea#js_desc',
    topicsInBody: false, coverPreference: '16:9',
  },
  douyin: {
    id: 'douyin',
    name: '抖音',
    origin: 'https://creator.douyin.com',
    paths: ['/creator-micro/content/upload', '/creator-micro/content/publish', '/creator-micro/content/post/video'],
    title: 'input[placeholder="填写作品标题，为作品获得更多流量"], input[placeholder*="作品标题"], input[placeholder*="标题"]',
    body: '.zone-container[contenteditable="true"], [contenteditable="true"][data-placeholder*="作品简介"], [contenteditable="true"][data-placeholder*="描述"], [contenteditable="true"]',
    topicsInBody: true,
    coverPreference: '3:4',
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
  },
  channels: {
    id: 'channels',
    name: '微信视频号',
    origin: 'https://channels.weixin.qq.com',
    paths: ['/platform/post/create'],
    title: 'input[placeholder*="短标题"]',
    body: '.input-editor[contenteditable=""], .input-editor[contenteditable="true"], [contenteditable="true"][data-placeholder*="描述"], textarea[placeholder*="描述"]',
    topicsInBody: true,
    coverPreference: '3:4',
  },
  bilibili: {
    id: 'bilibili',
    name: 'B站',
    origin: 'https://member.bilibili.com',
    paths: ['/platform/upload/video/frame'],
    title: 'input[placeholder*="标题"]',
    body: '.ql-editor[contenteditable="true"], .ProseMirror[contenteditable="true"], textarea[placeholder*="简介"], [contenteditable="true"]',
    tagInput: 'input[placeholder*="回车键Enter创建标签"], input[placeholder*="按回车键Enter创建标签"], input[placeholder*="标签"]',
    topicsInBody: false,
    coverPreference: '16:9',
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
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    origin: 'https://studio.youtube.com',
    paths: ['/'],
    title: '#title-textarea #textbox[contenteditable="true"], #textbox[aria-label*="标题"], #textbox[aria-label*="title" i]',
    body: '#description-textarea #textbox[contenteditable="true"], #textbox[aria-label*="向观看者介绍"], #textbox[aria-label*="Tell viewers" i], #textbox[aria-label*="说明"], #textbox[aria-label*="description" i]',
    topicsInBody: true,
    coverPreference: '16:9',
  },
}

// Only the isolated editor needs the stable work ID. A title or scheduling edit must not unlock a second upload.
export function videoSiteForDraft(draft, site = adaptable[draft?.platform?.id]) {
  return site?.id === 'channels' ? { ...site, workId: draft.work?.id } : site
}

// Serialized by chrome.scripting. Resolve the same form again at file handoff.
export function inspectCreatorPage(site, command = null) {
  const paths = Array.isArray(site.paths) ? site.paths : [site.path]
  const wechat = site.id === 'wechat' || location.hostname === 'mp.weixin.qq.com'
  const onOrigin = location.origin === site.origin && (!wechat || (site.id === 'wechat' && location.origin === 'https://mp.weixin.qq.com'))
  const params = new URLSearchParams(location.search)
  const action = params.get('action')
  const videoRoute = !['type', 'action', 't', 'oper', 'isNew'].some(key => params.getAll(key).length > 1) &&
    !['appmsgid', 'video_id', 'vid'].some(key => params.has(key)) &&
    (!params.has('isNew') || params.get('isNew') === '1') &&
    (location.pathname === '/cgi-bin/appmsg'
      ? !params.has('oper') && action === 'edit' && params.get('type') === '15' && (!params.has('t') || /^media\/(?:appmsg_edit_v2|video_edit)$/.test(params.get('t')))
      : (!params.has('type') || params.get('type') === '15') && !params.has('t') &&
        ((location.pathname === '/cgi-bin/video_edit' && !params.has('oper') && (!action || action === 'edit')) ||
         (location.pathname === '/cgi-bin/operate_video' && (action === 'edit' && !params.has('oper') || !action && params.get('oper') === 'add'))))
  const bili = site.id === 'bilibili'
  const biliRoute = /^\/platform\/upload\/video\/frame\/?$/.test(location.pathname) && !location.search && !location.hash
  const xhs = site.id === 'xhs'
  const xhsRoute = location.pathname === '/publish/publish' && params.getAll('target').length <= 1 &&
    (!params.has('target') || params.get('target') === 'video') && ![...params.keys()].some(k => /^(note_?id|draft_?id|edit|id)$/i.test(k))
  const douyin = site.id === 'douyin'
  const douyinIdParam = [...params.keys()].some(k => /^(item_?id|draft_?id|edit|id)$/i.test(k))
  const douyinUploadRoute = /^\/creator-micro\/content\/upload\/?$/.test(location.pathname) && !douyinIdParam
  const douyinFormRoute = /^\/creator-micro\/content\/(upload|publish|post\/video)\/?$/.test(location.pathname) && !douyinIdParam
  const channels = site.id === 'channels'
  const createPost = /^\/platform\/post\/create\/?$/.test(location.pathname) && !location.search && !location.hash
  const youtube = site.id === 'youtube'
  const studioRoute = /^\/(?:channel\/UC[\w-]{22}(?:\/(?:content|videos\/(?:upload|short)))?\/?)?$/.test(location.pathname)
  const zhihu = site.id === 'zhihu'
  const zhihuNew = location.origin === 'https://www.zhihu.com' && /^\/upload-video\/?$/.test(location.pathname) && !location.search && !location.hash
  const onUploadPath = onOrigin && (zhihu ? zhihuNew : youtube ? studioRoute : bili ? biliRoute : channels ? createPost : xhs ? xhsRoute : douyin ? douyinFormRoute : wechat ? videoRoute : paths.some(prefix => location.pathname.startsWith(prefix)))
  const text = (document.body?.innerText ?? '').slice(0, 1200)
  const loginRequired = /login|passport|signin|oauth/i.test(location.pathname + location.search)
    || ((!onOrigin || zhihu || wechat || xhs || douyin || bili) && /扫码登录|验证码登录|手机号登录|请先登录/.test(text))
    || (!onOrigin && /登录/.test(text))

  const visible = node => node.getClientRects().length && !node.closest('[hidden],[inert],[aria-hidden="true"]') && node.checkVisibility?.({visibilityProperty:true}) !== false
  const all = (root, selector) => Array.from(root.querySelectorAll(selector))
  // A Wujie app has its own DOM tree. Keep all three controls in the same editor.
  const roots = [document]
  if (channels && onUploadPath) {
    for (const host of all(document,'wujie-app')) if (host.shadowRoot && visible(host)) roots.push(host.shadowRoot)
  }
  const channelControls = selector => roots.flatMap(root => all(root, selector)).filter(n => visible(n) && !n.disabled && !n.readOnly)
  const visibleUnique = selector => {
    if (channels) {
      const matches = channelControls(selector)
      return matches.length === 1 ? matches[0] : null
    }
    if (!selector) return null
    for (const part of selector.split(',').map(s => s.trim()).filter(Boolean)) {
      const nodes = Array.from(document.querySelectorAll(part)).filter(node => node.getClientRects().length && !node.disabled && !node.readOnly)
      if (nodes.length === 1) return nodes[0]
    }
    return null
  }

  const store = globalThis.__deskVideoState ??= { sent: new Set(), used: new WeakSet(), pending: new Map() }
  const forms = 'form,[role="form"],.video-editor,.video_editor,#js_video_editor,.publish-form,.upload-form,ytcp-uploads-dialog'
  const inputs = roots.flatMap(root => all(root, 'input[type="file"]')).filter(input => !input.matches(':disabled'))
  const videos = inputs.filter(input => /video\/|\.(mp4|mov|m4v|avi|wmv|flv|mkv|webm)\b/i.test(input.accept))
  const fallback = !wechat && !videos.length && inputs.length === 1 && !inputs[0].accept && /上传视频|选择视频|发布视频|拖拽视频|Upload video/i.test(text)
  // B站同时创建投稿区控件和一个脱离投稿区的 BUploader 辅助控件。
  const biliZones = bili && onUploadPath ? all(document, '.video-entrance .upload-wrp .bcc-upload-wrapper').filter(visible) : []
  const biliZone = biliZones.length === 1 ? biliZones[0] : null
  const biliRoot = biliZone?.closest('.video-entrance')
  const biliTabs = biliRoot ? all(biliRoot, '.upload-nav .upload-nav-item.active').filter(visible) : []
  const biliTab = biliTabs.length === 1 && biliTabs[0].innerText.trim() === '视频投稿' ? biliTabs[0] : null
  const biliInputs = biliZone ? videos.filter(n => n.parentElement === biliZone) : []
  const biliHelpers = bili ? videos.filter(n => n.matches('[id^="b-uploader-input-container_BUploader_"] > input[name="buploader"]') &&
    !n.closest('.video-entrance') && n.closest('micro-app-body') === biliZone?.closest('micro-app-body')) : []
  // Studio keeps a hidden progress bar mounted even before a file is selected.
  const dialogs = youtube && onUploadPath ? all(document,'ytcp-uploads-dialog').filter(visible) : []
  const studio = dialogs.length === 1 ? dialogs[0] : null
  const pickers = studio ? all(studio,'ytcp-uploads-file-picker').filter(visible) : []
  const picker = pickers.length === 1 ? pickers[0] : null
  const studioInputs = picker ? inputs.filter(n => picker.contains(n)) : []
  // Zhihu's multi-video drop surface can exist without a persistent file input.
  const zhButtons = zhihu && onUploadPath ? all(document, 'button,[role="button"],label,a,.Button').filter(n =>
    visible(n) && n.innerText.trim() === '上传视频' && !n.closest('[disabled],[aria-disabled="true"],[inert]')) : []
  const zhButton = zhButtons.length === 1 ? zhButtons[0] : null
  let zhZone = null, zhForm = null
  for (let node = zhButton?.parentElement; node && node !== document.body; node = node.parentElement) {
    const label = node.innerText.replace(/\s+/g,'')
    if (!visible(node)) continue
    if (/拖(?:放|拽|动|入)[^。]{0,16}视频|视频文件拖(?:放|拽|动|入)/.test(label)) { zhZone = node; break }
    if (!zhForm && node.matches(forms) && node.querySelector('input[type="file"][accept*="video" i],input[type="file"][accept*=".mp4" i]')) zhForm = node
  }
  zhZone ??= zhForm
  const zhFiles = zhZone ? all(zhZone, 'input[type="file"]').filter(n => !/image\//i.test(n.accept)) : []
  const zhDrop = zhZone && !zhFiles.length && !zhZone.querySelector('input[type="file"]') && videos.length <= 1 ? zhZone : null
  const video = zhihu ? (zhFiles.length === 1 ? zhFiles[0] : null) : youtube ? (studioInputs.length === 1 ? studioInputs[0] : null) : bili ? (biliInputs.length === 1 ? biliInputs[0] : null) : videos.length === 1 ? videos[0] : fallback ? inputs[0] : null
  const title = visibleUnique(site.title), body = visibleUnique(site.body)
  const form = youtube ? studio : (video || title || body)?.closest(forms)
  const belongs = node => form && node?.closest(forms) === form && (!node.form || form.contains(node.form))
  const ready = onUploadPath && !loginRequired
  const videoArea = video?.closest('#js_video_upload,#js_video_uploader,.video-upload,.video_uploader,.video-upload-container,[data-type="video"]')
  const accepts = (input, mime, extension) => input.accept.split(',').some(value => {
    const type = value.trim().toLowerCase()
    return type === mime || type === extension || type === `${mime.split('/')[0]}/*`
  })
  const acceptsVideo = video && accepts(video, 'video/mp4', '.mp4') && video.accept.split(',').every(type => /^(video\/[\w.*+-]+|\.(mp4|mov|m4v|avi|wmv|flv|mkv|webm))$/i.test(type.trim()))
  const videoEditor = video && belongs(video) && !video.multiple && acceptsVideo &&
    (title || body || videoArea || /上传视频|选择视频|视频上传/.test(form.innerText))
  const previous = store.editor
  const sameEditor = previous && previous.form === form && previous.href === location.href && (!videos.length || previous.video === video)
  const editor = ready && form && visible(form) && (!title || belongs(title)) && (!body || belongs(body)) &&
    (!wechat || (previous ? sameEditor : videoEditor))
  // XHS mounts the drop zone before the title/body form, with a hidden file input.
  let xhsZone = null
  if (xhs && video) {
    for (let node = video.parentElement; node && node !== document.body; node = node.parentElement) {
      if (node.matches('[role="tabpanel"][aria-hidden="true"],.upload-content[hidden]')) break
      if (!node.matches('[class*="upload" i],[data-type="video"],form,[role="form"]') || !visible(node)) continue
      if (/上传视频|选择视频|视频上传|拖[拽动放].{0,12}视频|点击上传.{0,6}视频/.test(node.innerText)) {
        xhsZone = node
        break
      }
    }
  }
  const wrongTab = xhs && all(document, '.creator-tab.active,.tab.active,.active-tab,[role="tab"][aria-selected="true"]').some(n => visible(n) && /图文|图片|长文|文章/.test(n.innerText))
  const xhsInput = xhsZone && !wrongTab && !video.closest('[inert],[aria-disabled="true"]') &&
    (accepts(video, 'video/mp4', '.mp4') || fallback) && !/image\/|\.(png|jpe?g|webp)\b/i.test(video.accept)
  // Douyin mounts a drag-drop container inside semi-tabs before transitioning to the video post form.
  let douyinZone = null
  if (douyin && douyinUploadRoute && video) {
    for (let node = video.parentElement; node && node !== document.body; node = node.parentElement) {
      if (node.matches('[role="tabpanel"][aria-hidden="true"],[role="tab-panel"]:not(.semi-tabs-pane-active)')) break
      if (!node.matches('[class*="drag" i],[class*="upload" i],[role="presentation"],form,[role="form"]') || !visible(node)) continue
      if (/上传视频|选择视频|视频上传|拖[拽动放入].{0,14}视频|点击上传.{0,14}视频/.test(node.innerText)) {
        douyinZone = node
        break
      }
    }
  }
  const douyinWrongTab = douyin && all(document, '[class*="tab-item" i][class*="active" i],[class*="tab_item" i][class*="active" i],[role="tab"][aria-selected="true"],.semi-tabs-tab-active')
    .some(n => visible(n) && /图文|图片|全景|文章|长文/.test(n.innerText))
  const douyinInput = video && douyinUploadRoute && !douyinWrongTab && !video.closest('[inert],[aria-disabled="true"],[role="tab-panel"]:not(.semi-tabs-pane-active)') &&
    !video.multiple && accepts(video, 'video/mp4', '.mp4') && !/image\/|\.(png|jpe?g|webp)\b/i.test(video.accept) &&
    (douyinZone || (visible(video.parentElement) && (belongs(video) || (videoArea && visible(videoArea)))))
  const channelRoot = channels && title?.getRootNode()
  const channelZone = channels && video?.closest('[class*="upload" i],[data-type="video"]')
  const channelInput = channelRoot && body?.getRootNode() === channelRoot && video?.getRootNode() === channelRoot &&
    channelZone && visible(channelZone) && accepts(video,'video/mp4','.mp4') && !/image\//i.test(video.accept) &&
    !video.closest('[aria-disabled="true"],[inert]')
  const biliInput = bili && video && biliTab && !video.closest('[inert],[aria-disabled="true"]') &&
    accepts(video, 'video/mp4', '.mp4') && !/image\//i.test(video.accept) &&
    all(biliZone, '.upload-area .upload-btn').filter(n => visible(n) && n.innerText.trim() === '上传视频').length === 1
  const studioInput = youtube && video && (!video.accept || acceptsVideo) && !video.closest('[aria-disabled="true"],[inert]') &&
    all(picker,'#select-files-button').filter(n=>visible(n) && !n.matches('[disabled],[aria-disabled="true"]') && !n.querySelector('button:disabled')).length === 1
  const zhInput = zhZone && video && !video.closest(':disabled,[inert],[aria-disabled="true"]') &&
    (!video.accept || accepts(video,'video/mp4','.mp4')) && !/image\//i.test(video.accept)
  const usableVideo = ready && (zhihu ? zhDrop || zhInput : video && (youtube ? studioInput : bili ? biliInput : channels ? channelInput : xhs ? xhsInput : douyin ? douyinInput : visible(video.parentElement) && (wechat ? editor && videoEditor :
    (belongs(video) || (videoArea && visible(videoArea))))))
  const busy = youtube ? studio && (all(studio,'video[src],video source[src],[data-video-id]:not([data-video-id=""]),[role="progressbar"],progress,ytcp-video-metadata-editor,#textbox[contenteditable="true"]').some(n=>visible(n.closest('video') || n)) ||
    /正在上传|上传中|处理中|正在处理|上传完成|检查中|Uploading|Processing|Upload complete/i.test(studio.innerText)) : form && (form.querySelector('video[src],video source[src],[data-video-id]:not([data-video-id=""]),[role="progressbar"],progress') || /上传中|转码中|正在上传|上传成功|重新上传视频|更换视频/.test(form.innerText))
  const occupied = wechat && form && all(form, `${site.title},${site.body}`).some(n => n.value?.trim())
  const xhsOccupied = xhs && (all(document, 'video[src],video source[src],[data-video-id]:not([data-video-id=""]),[role="progressbar"],progress,.upload-progress').some(n => visible(n.closest('video') || n)) ||
    /正在上传|上传中|转码中|重新上传视频|更换视频|取消上传/.test(text) ||
    all(document, `${site.title},${site.body}`).some(n => visible(n) && (n.value ?? n.innerText)?.trim()))
  const douyinOccupied = douyin && (all(document, 'video[src],video source[src],[data-video-id]:not([data-video-id=""]),[role="progressbar"],progress,[class*="upload-progress"]').some(n => visible(n.closest('video') || n)) ||
    /正在上传|上传中|转码中|重新上传|更换视频|取消上传/.test(text) ||
    all(document, `${site.title},${site.body}`).some(n => visible(n) && (n.value ?? n.innerText)?.trim()))
  const channelOccupied = channels && (title?.value.trim() || (body?.value ?? body?.innerText)?.trim() ||
    roots.some(root => {
      const status = root.body || root.querySelector('body')
      return all(root, 'video[src],video source[src],progress,[role="progressbar"],.upload-progress,[data-video-id]:not([data-video-id=""])').some(n => visible(n.closest('video') || n)) ||
        all(root, 'input[type="file"]').some(n => n.files.length && /video\/|\.mp4\b/i.test(n.accept)) ||
        (status ? [status] : [...root.children].filter(visible)).some(n => /正在上传|上传中|转码中|重新上传视频|更换视频|取消上传/.test(n.innerText || ''))
    }))
  // Channels reuses both the document and the Wujie root across posts. An empty
  // file picker alone is not a new editor: the uploader can reset it on change.
  const channelHandedOff = channels && store.channelWorks?.has(site.workId)
  const nextChannelEditor = channels && site.workId && previous?.workId && !channelHandedOff &&
    !previous.videoRef.deref()?.isConnected && !previous.title.isConnected && !previous.body.isConnected &&
    ![video, title, body].some(node => store.used.has(node))
  const biliOccupied = bili && (videos.some(n => n.files.length) || title || body ||
    /正在上传|上传中|转码中|重新上传|更换视频|取消上传|继续投稿|恢复草稿/.test(text) ||
    all(document, 'video[src],progress,[role="progressbar"],.upload-progress,.file-item').some(visible))
  const zhOccupied = zhihu && (title || body || videos.some(n => n.files.length) ||
    /正在上传|上传中|转码中|取消上传|继续上传|重新上传|已上传\s*\d+/.test(text) ||
    all(document,'video[src],progress,[role="progressbar"]').some(visible))
  const selected = Boolean(zhOccupied || biliOccupied || channelOccupied || xhsOccupied || douyinOccupied || video?.files.length || (store.sent.has('video') && !nextChannelEditor) || busy || occupied)
  const crop = roots.flatMap(root => all(root, '[role="dialog"],dialog,.cropper-container,[class*="crop-dialog"],[class*="crop_modal"]')).some(node => visible(node) && node !== form && !node.contains(form))
  const uploadProblem = zhihu ? (crop || all(document,'.Modal-wrapper,dialog[open],[role="dialog"]').some(visible) ? '请先处理知乎页面上的弹窗。' :
    zhButtons.length > 1 || zhFiles.length > 1 || videos.length > 1 ? '知乎存在多个视频上传入口，未选择成片。' : '') : youtube ? (dialogs.length>1 || pickers.length>1 || studioInputs.length>1 ? 'YouTube 有多个上传窗口或文件框，未选择文件。' :
    studio && all(document,'[role="dialog"],dialog[open]').some(n=>visible(n) && !n.contains(picker || studio) && !(studio.contains(n) && !picker)) ? '请先处理 YouTube 上传窗口上的其他弹窗。' : '') : bili ? (crop || all(document,'.bcc-dialog,.bili-modal,.bcc-modal').some(visible) ? '请先处理 B站投稿页上的弹窗。' :
    biliZones.length > 1 || biliHelpers.length > 1 || biliInputs.length > 1 || (biliZone && videos.length !== biliInputs.length + biliHelpers.length) ? '检测到多个视频上传框，未选择文件。' :
    biliTabs.length && !biliTab ? '请切换到 B站「视频投稿」标签。' : '') : channels ? (crop || channelControls('dialog[open],[role="dialog"],.weui-desktop-dialog').length ? '请先处理视频号页面上的弹窗。' :
    videos.length > 1 ? '视频号页面有多个视频上传框，未选择文件。' : '') : xhs ? (wrongTab ? '请切换到小红书「上传视频」标签。' :
    crop ? '请先处理小红书页面上的弹窗。' : videos.length > 1 ? '检测到多个视频上传框，未选择文件。' : '') : douyin && (douyinWrongTab ? '请切换到抖音「发布视频」标签。' :
    crop ? '请先处理抖音页面上的弹窗。' : videos.length > 1 ? '检测到多个视频上传框，未选择文件。' : '')
  const covers = []
  let coverNeedsReview = crop
  if (editor && !crop && (!channels || !uploadProblem) && (video || sameEditor || (title && body))) for (const input of inputs) {
    if (!belongs(input) || input.multiple || !input.accept.split(',').every(t => /^(image\/[\w.*+-]+|\.(png|jpe?g|webp))$/i.test(t.trim()))) continue
    const host = input.parentElement
    if (!visible(host)) continue
    const local = host !== form && host.querySelectorAll('input[type="file"]').length === 1
    const hint = [input.name, input.id, input.className, input.title, input.getAttribute('aria-label'), input.dataset.ratio, input.dataset.orientation,
      ...Array.from(input.labels || [], label => label.innerText), local && host.innerText, local && host.className,
      local && host.dataset.ratio, local && host.dataset.orientation, local && host.getAttribute('aria-label')].join(' ')
    if (!/封面|cover|thumbnail|缩略图/i.test(hint) || /头像|水印|avatar/i.test(hint)) continue
    const ratios = [...new Set(Array.from(hint.matchAll(/(\d+(?:\.\d+)?)\s*[:：x×]\s*(\d+(?:\.\d+)?)/gi), m => `${m[1]}:${m[2]}`))]
    const wide = /横|landscape|horizontal|16:9|4:3/i.test(hint + ' ' + ratios.join(' '))
    const tall = /竖|portrait|vertical|3:4|9:16/i.test(hint + ' ' + ratios.join(' '))
    if (/裁剪|裁切|crop/i.test(hint) || (wide && tall) || ratios.length > 1 ||
      (ratios.length && !['16:9', '4:3', '3:4', '9:16'].includes(ratios[0]))) {
      coverNeedsReview = true
      continue
    }
    const slot = wide ? 'landscape' : tall ? 'portrait' : 'cover'
    const chosen = !!(input.files.length || store.used.has(input) || store.sent.has(slot) || (local && (host.querySelector('img[src]:not([src=""]),[style*="background-image"]') || /更换|重新上传|已选择/.test(hint))))
    covers.push({ input, slot, ratio: ratios[0] || '', selected: chosen })
  }
  const unique = covers.filter(c => covers.length === 1 || (c.slot !== 'cover' && covers.every(other => other === c || other.slot !== c.slot)))
  if (command) {
    const { id, slot, phase } = command
    const cover = unique.find(c => c.slot === slot)
    const input = slot === 'video' ? !uploadProblem && usableVideo && (zhDrop || video) : cover?.input
    if (zhihu && slot === 'video' && (!command.userInitiated || !command.accountVerified)) return { error: '请在知乎上传页手动点击填写。' }
    if (youtube && (!command.userInitiated || !command.accountVerified)) return { error: '请核对 YouTube 频道后点击填写。' }
    if (bili && (!command.userInitiated || !command.accountVerified)) return { error: '请核实 B站账号后点击填写。' }
    if (channels && slot !== 'video' && previous?.workId && (previous.workId !== site.workId || previous.title !== title || previous.body !== body)) return { error: '视频号作品或编辑页已变化，未上传封面。' }
    if (wechat && !(command.userInitiated === true && command.accountVerified === true)) return { error: '请点击并核实公众号账号。' }
    if (!input || (cover && command.ratio !== cover.ratio)) return { error: '无法确认唯一上传控件，请手动选择文件并核对裁切。' }
    if (slot === 'video' ? selected : cover.selected) return { alreadySelected: true, fileName: input.files?.[0]?.name || '' }
    if (input.accept && !accepts(input, command.mime, command.extension)) return { error: '文件格式不符合上传要求，请手动选择。' }
    // Only use explicit file-size limits scoped to the current video picker.
    let maxBytes = 0
    if (slot === 'video') {
      const zone = zhZone || picker || biliZone || xhsZone || douyinZone || channelZone || input.parentElement
      const limits = [Number(input.dataset.maxFileSizeBytes)]
      const pattern = /(?:视频(?:文件)?(?:大小)?|单个文件|文件大小|(?:video )?file size)\s*(?:不超过|不能超过|不得超过|上限为?|最大(?:为)?|≤|up to|limit:?|maximum:?)\s*(\d+(?:\.\d+)?)\s*([MG])i?B\b/gi
      for (const [,size,unit] of (zone?.innerText || '').matchAll(pattern)) {
        limits.push(Math.floor(Number(size) * (unit.toUpperCase()==='G' ? 1024 ** 3 : 1024 ** 2)))
      }
      maxBytes = Math.min(...limits.filter(n=>Number.isSafeInteger(n) && n>0))
      if (!Number.isFinite(maxBytes)) maxBytes = 0
      if (maxBytes && command.size>maxBytes) return {error:`${site.name}当前上传页限制为 ${maxBytes/1048576} MB，未传入成片。`}
    }
    if (phase === 'begin') {
      if ([...store.pending.values()].some(t => t.slot === slot || t.input === input)) return { error: '该文件正在传输，未重复上传。' }
      store.pending.set(id, { slot, input, zhZone, zhButton, zhDrop, form, picker, biliZone, biliTab, xhsZone, douyinZone, channelZone, title, body, href: location.href, parts: [] })
      store.pending.get(id).expiry = setTimeout(()=>store.pending.delete(id), 120000)
      return { ready: true, maxBytes }
    }
    const transfer = store.pending.get(id)
    if (!transfer || transfer.zhZone !== zhZone || transfer.zhButton !== zhButton || transfer.zhDrop !== zhDrop || transfer.picker !== picker || (channels && (transfer.channelZone !== channelZone || transfer.title !== title || transfer.body !== body)) || transfer.input !== input || transfer.biliZone !== biliZone || transfer.biliTab !== biliTab || transfer.xhsZone !== xhsZone || transfer.douyinZone !== douyinZone || transfer.form !== form || transfer.href !== location.href || transfer.slot !== slot) return { error: '上传表单已变化，未传入文件。' }
    const file = new File(transfer.parts, command.name, { type: command.mime })
    if (!file.size || file.size !== command.size) return { error: '文件传输不完整。' }
    const data = new DataTransfer()
    data.items.add(file)
    if (zhDrop && slot === 'video') {
      // Never send both drop and change: each can start a separate upload.
      store.sent.add(slot)
      for (const type of ['dragenter','dragover','drop']) {
        if (!zhZone.isConnected || !zhButton.isConnected || location.href !== transfer.href) return {error:'知乎上传区域已变化，请核对原页。'}
        zhZone.dispatchEvent(new DragEvent(type,{dataTransfer:data,bubbles:true,cancelable:true,composed:true}))
      }
      return { ok:true }
    }
    input.files = data.files
    if (channels && slot === 'video') {
      // Commit the new form only at handoff. Probing, cancellation and failed reads leave the old locks intact.
      if (nextChannelEditor) store.sent = new Set()
      store.channelWorks ??= new Set()
      store.channelWorks.add(site.workId)
      store.used.add(title).add(body)
      store.editor = { root: channelRoot, videoRef: new WeakRef(video), title, body, href: location.href, workId: site.workId }
    }
    store.sent.add(slot)
    store.used.add(input)
    if ((youtube || bili) && slot === 'video') store.editor = { form, href: location.href, filename: file.name.replace(/\.mp4$/i, '') }
    if (wechat && slot === 'video') store.editor = { form, href: location.href, video }
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true }
  }
  return {
    url: wechat ? location.origin + location.pathname : location.href, onOrigin, onUploadPath, loginRequired,
    ...(zhihu && { zhAccepted: Boolean(!/上传失败|文件格式不支持|视频不符合/.test(text) && (title || /正在上传|上传中|转码中|取消上传|上传成功/.test(text) || all(document,'progress,[role="progressbar"]').some(visible))) }),
    ...(channelHandedOff && { channelHandedOff: true }),
    uploadProblem, hasVideoInput: Boolean(!uploadProblem && usableVideo), hasVideoSelected: selected,
    hasTitle: Boolean(title), hasBody: Boolean(body), hasCoverInput: !!unique.length,
    coverNeedsReview: coverNeedsReview || covers.length !== unique.length,
    coverSlots: unique.map(({ slot, ratio, selected }) => ({ slot, ratio, selected })),
  }
}

export function fillCreatorPage(site, copy, options = {}) {
  const paths = Array.isArray(site.paths) ? site.paths : [site.path]
  if (location.origin !== site.origin || !paths.some(prefix => location.pathname.startsWith(prefix))) {
    return { error: '请先登录并打开对应的视频发布表单。' }
  }

  const wechat = site.id === 'wechat' || location.hostname === 'mp.weixin.qq.com'
  let editor = globalThis.__deskVideoState?.editor
  const bili = site.id === 'bilibili'
  if (site.id === 'zhihu' && (!/^\/upload-video\/?$/.test(location.pathname) || location.search || location.hash)) return { error:'知乎发布页已变化，未填入文案。' }
  if (bili && (!/^\/platform\/upload\/video\/frame\/?$/.test(location.pathname) || location.search || location.hash ||
    (!options.copyOnly && editor?.href !== location.href))) return { error: 'B站投稿页已变化，请核对原页。' }
  if (wechat && (site.id !== 'wechat' || location.origin !== 'https://mp.weixin.qq.com' ||
    options.fromAutoStart || options.userInitiated !== true || options.accountVerified !== true || editor?.href !== location.href || !editor.form.isConnected)) {
    return { error: '请核实公众号账号，并在本次视频编辑页点击填写。' }
  }
  const channels = site.id === 'channels'
  if (channels && editor?.workId && editor.workId !== site.workId) {
    return { error: '本页的成片属于其他作品，未填写文案。' }
  }
  if (channels && !editor && options.copyOnly && /^\/platform\/post\/create\/?$/.test(location.pathname) && !location.search && !location.hash) {
    const roots = [document, ...Array.from(document.querySelectorAll('wujie-app'), n => n.shadowRoot).filter(Boolean)]
    const controls = selector => roots.flatMap(root => [...root.querySelectorAll(selector)]).filter(n => n.getClientRects().length && n.checkVisibility())
    const titles = controls(site.title), bodies = controls(site.body)
    if (titles.length === 1 && bodies.length === 1 && titles[0].getRootNode() === bodies[0].getRootNode()) {
      editor = {root:titles[0].getRootNode(), title:titles[0], body:bodies[0], href:location.href}
    }
  }
  if (channels && (editor?.href !== location.href || !editor.title?.isConnected || !editor.body?.isConnected ||
      editor.title.getRootNode() !== editor.root || editor.body.getRootNode() !== editor.root)) {
    return { error: '未确认本次视频号上传表单，请核对原页，未填写文案。' }
  }
  const youtube = site.id === 'youtube'
  const studio = youtube && [...document.querySelectorAll('ytcp-uploads-dialog')].filter(n=>n.getClientRects().length && n.checkVisibility())
  if (youtube && (studio.length !== 1 || (!options.copyOnly && (editor?.form !== studio[0] || editor.href !== location.href)))) {
    return {error:'YouTube 上传窗口已变化，请核对原页。'}
  }
  const findControl = selector => {
    if (youtube) {
      const nodes=[...studio[0].querySelectorAll(selector)].filter(n=>n.isContentEditable && n.getClientRects().length && n.checkVisibility())
      return nodes.length === 1 ? nodes[0] : null
    }
    if (channels) {
      const node = selector === site.title ? editor.title : editor.body
      const nodes = [...editor.root.querySelectorAll(selector)].filter(n => n.getClientRects().length && !n.disabled && !n.readOnly)
      return nodes.length === 1 && nodes[0] === node ? node : null
    }
    if (!selector) return null
    if (wechat) {
      const nodes = [...editor.form.querySelectorAll(selector)].filter(n => n.getClientRects().length && !n.disabled && !n.readOnly)
      return nodes.length === 1 ? nodes[0] : null
    }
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
  const bodyNode = expectedBody ? (findControl(site.body) ?? (wechat || channels || bili || youtube ? null : findControl('[contenteditable="true"]'))) : null

  if ((expectedTitle && !titleNode) || (expectedBody && !bodyNode)) {
    return { code: 'form_not_ready', error: '发布页尚未出现唯一的标题或正文控件。传完成片后会自动重试，也可以复制文案手动填写。' }
  }

  const conflict = (current, expected) => current.trim() && normalized(current) !== normalized(expected)
  const filenameTitle = (bili || youtube) && !options.copyOnly && titleNode && editor?.filename && readValue(titleNode) === editor.filename
  if ((titleNode && !filenameTitle && conflict(readValue(titleNode), expectedTitle)) || (bodyNode && conflict(readValue(bodyNode), expectedBody))) {
    return { error: '发布页已有不同内容，为避免覆盖你的修改，请先核对当前草稿。' }
  }

  if (titleNode && typeof titleNode.maxLength === 'number' && titleNode.maxLength > 0 && expectedTitle.length > titleNode.maxLength) {
    return { error: `标题（${expectedTitle.length} 字）超过发布页的 ${titleNode.maxLength} 字限制，请手动精简。` }
  }

  let titleWritten = false
  let bodyWritten = false
  if (titleNode && (filenameTitle || !readValue(titleNode).trim())) {
    writeValue(titleNode, expectedTitle)
    titleWritten = true
  }
  if (bodyNode && !readValue(bodyNode).trim()) {
    writeValue(bodyNode, expectedBody)
    bodyWritten = true
  }

  let tagsFilled = 0
  if (!wechat && includeTopics && !site.topicsInBody && site.tagInput && copy.topics) {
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

function requireVerifiedClick(site, options) {
  if (site.id === 'zhihu' && (options.userInitiated !== true || options.accountVerified !== true || options.fromAutoStart)) throw Error('请核对知乎账号后手动点击填写。')
  if (site.id === 'youtube' && (options.userInitiated !== true || options.accountVerified !== true || options.fromAutoStart)) throw Error('请核对 YouTube 频道后手动点击填写。')
  if (site.id === 'bilibili' && (options.userInitiated !== true || options.accountVerified !== true || options.fromAutoStart)) {
    throw Error('请核实 B站账号后手动点击填写。')
  }
  if ((site.id === 'wechat' || site.origin === adaptable.wechat.origin) &&
      (options.userInitiated !== true || options.accountVerified !== true || options.fromAutoStart)) {
    throw Error('请核实公众号账号后手动点击填写。')
  }
}

function transferChunk(id, bytes) {
  const pending = globalThis.__deskVideoState?.pending
  const transfer = pending?.get(id)
  if (!transfer) return false
  clearTimeout(transfer.expiry)
  if (bytes === null) return pending.delete(id)
  if (!transfer.input.isConnected || transfer.input.files?.length || location.href !== transfer.href) return false
  transfer.expiry = setTimeout(()=>pending.delete(id), 120000)
  const chunk = Uint8Array.fromBase64 ? Uint8Array.fromBase64(bytes) : Uint8Array.from(atob(bytes), c => c.charCodeAt(0))
  transfer.parts.push(new Blob([chunk]))
  return true
}

async function inspectTab(tabId, site, documentId) {
  const target = documentId ? { tabId, documentIds: [documentId] } : { tabId }
  const [frame] = await chrome.scripting.executeScript({ target, func: inspectCreatorPage, args: [site] })
  return { ...frame?.result, documentId: frame?.documentId }
}

function coverInfo(asset) {
  const text = `${asset.title || ''} ${asset.path.split(/[\\/]/).pop()}`
  const ratios = [...new Set(Array.from(text.matchAll(/(16|9|3|4)\s*[:：x×]\s*(16|9|3|4)/gi), m => `${m[1]}:${m[2]}`))]
  const wide = /横|landscape|horizontal|16:9|4:3/i.test(text + ratios.join(' '))
  const tall = /竖|portrait|vertical|3:4|9:16/i.test(text + ratios.join(' '))
  return { slot: wide === tall ? '' : wide ? 'landscape' : 'portrait', ratio: ratios.length === 1 ? ratios[0] : '' }
}

function matchesCover(asset, target) {
  const info = coverInfo(asset)
  return (target.slot === 'cover' || info.slot === target.slot) && (!target.ratio || target.ratio === info.ratio)
}

const MiB = 1024 ** 2
const videoLimit = 2 * 1024 * MiB

export function videoProgress(percent, sent, total) {
  const amount = (sent/MiB).toFixed(1)
  return total ? `已传至发布页 ${amount} / ${(total/MiB).toFixed(1)} MB · ${percent}%` : `已传至发布页 ${amount} MB`
}

// One outstanding IPC call at a time. Never buffer the full video in the side panel.
async function streamVideo(response, maxBytes, platform, signal, progress, push) {
  if (!response.body) throw Error('成片为空。')
  const reader = response.body.getReader()
  const total = Number(response.headers.get('content-length'))
  const check = size => {
    if (maxBytes && size>maxBytes) throw Error(`${platform}当前上传页限制为 ${maxBytes/MiB} MB，未传入成片。`)
    if (size>videoLimit) throw Error('成片超过助手的 2 GB 传输上限，请在平台手动选择文件。')
    if (total && size>total) throw Error('成片大小已变化，未传入文件。')
  }
  let sent=0, used=0
  const buffer = new Uint8Array(MiB)
  const flush = async () => {
    signal?.throwIfAborted()
    if (!await push(buffer.subarray(0,used))) throw Error('文件传输已中断，请核对原上传页。')
    signal?.throwIfAborted()
    sent+=used
    used=0
    progress?.(total ? Math.floor(sent*100/total) : null, sent, total)
  }
  try {
    if (response.status!==200 || !Number.isSafeInteger(total) || total<0) throw Error('无法读取完整成片。')
    check(total)
    progress?.(0,0,total)
    for (;;) {
      signal?.throwIfAborted()
      const {done,value}=await reader.read()
      if (done) break
      check(sent+used+value.length)
      for (let offset=0; offset<value.length;) {
        const length=Math.min(value.length-offset,buffer.length-used)
        buffer.set(value.subarray(offset,offset+length),used)
        offset+=length
        used+=length
        if (used===buffer.length) await flush()
      }
    }
    if (used) await flush()
    if (!sent || total && sent!==total) throw Error('成片为空或传输不完整，未传入文件。')
    if (!total) progress?.(100,sent,sent)
    return sent
  } finally {
    await reader.cancel().catch(()=>{})
    reader.releaseLock()
  }
}

export async function uploadCreatorFile(tabId, site, asset, url, options = {}) {
  requireVerifiedClick(site, options)
  const { kind = 'video', onProgress, signal, userInitiated = false, accountVerified = false } = options
  signal?.throwIfAborted()
  const state = await inspectTab(tabId, site, options.documentId)
  if (!state.documentId || !state.onUploadPath || state.loginRequired) throw Error('无法确认当前视频编辑页。')
  const target = { tabId, documentIds: [state.documentId] }
  const cover = kind === 'cover' && state.coverSlots.find(c => (!options.slot || options.slot === c.slot) && matchesCover(asset, c))
  if (kind === 'cover' && !cover) return { skipped: true, reason: '请在发布表单手动选择封面并确认裁切。' }
  const id = crypto.randomUUID()
  const name = asset.path.split(/[\\/]/).pop()
  const mime = mimeFromPath(asset.path)
  const extension = name.slice(name.lastIndexOf('.')).toLowerCase()
  if (cover ? !mime.startsWith('image/') : extension !== '.mp4') throw Error('文件类型与控件不匹配。')
  const command = { id, slot: cover?.slot || 'video', ratio: cover?.ratio || '', userInitiated, accountVerified, mime, extension }
  const invoke = async (func, ...args) => (await chrome.scripting.executeScript({ target, func, args }))[0]?.result
  const send = async data => {
    signal?.throwIfAborted()
    const result = await invoke(inspectCreatorPage, site, { ...command, ...data })
    if (!result || result.error) throw Error(result?.error || '无法确认文件传输状态。')
    return result
  }
  try {
    const begin = await send({ phase: 'begin' })
    if (!begin.ready) return begin

    const response = await fetch(url, { signal })
    if (!response.ok) throw new Error(kind === 'cover' ? '无法读取本地封面。' : '无法读取本地成片。')
    if (!cover) {
      const size = await streamVideo(response, begin.maxBytes, site.name, signal, onProgress,
        bytes => invoke(transferChunk, id, base64(bytes)))
      const result = await send({ phase: 'finish', size, name })
      if (site.id === 'zhihu' && result.ok) {
        for (let i = 0; i < 24; i++) {
          signal?.throwIfAborted()
          const observed = await inspectTab(tabId, site, state.documentId)
          if (!observed.onUploadPath || observed.loginRequired || observed.uploadProblem) break
          if (observed.zhAccepted) return result
          await sleep(300, signal)
        }
        throw Error('知乎未确认接收成片，请检查原页上传进度。若仍为空，请手动选片，勿重复上传。')
      }
      return result
    }
    const limit = 20 * 1024 * 1024
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel().catch(()=>{})
      throw Error('封面文件过大，请手动上传。')
    }
    const blob = await response.blob()
    if (!blob.size || blob.size > limit) throw Error('封面为空或过大，请手动上传。')
    if (cover && (cover.ratio || cover.slot !== 'cover')) {
      const bitmap = await createImageBitmap(blob)
      const [w, h] = cover.ratio.split(':').map(Number)
      const fits = cover.ratio ? bitmap.width * h === bitmap.height * w :
        cover.slot === 'portrait' ? bitmap.width < bitmap.height : bitmap.width > bitmap.height
      bitmap.close()
      if (!fits) return { skipped: true, reason: '封面尺寸不符，请手动裁切。' }
    }
    const stride = 1024 * 1024
    for (let offset = 0; offset < blob.size; offset += stride) {
      if (signal?.aborted) throw new Error('已取消自动填写。')
      const slice = await blob.slice(offset, offset + stride).arrayBuffer()
      if (!await invoke(transferChunk, id, base64(new Uint8Array(slice)))) throw Error('文件传输已中断。')
      onProgress?.(Math.min(100, Math.floor((offset + slice.byteLength) / blob.size * 100)))
    }
    return await send({ phase: 'finish', size: blob.size, name })
  } finally { await invoke(transferChunk, id, null).catch(() => {}) }
}

export async function uploadCreatorVideo(tabId, site, asset, url, onProgress, signal, options = {}) {
  return uploadCreatorFile(tabId, site, asset, url, { ...options, kind: 'video', onProgress, signal })
}

export function pickCoverAsset(assets, site) {
  const images = assets.filter(asset => /\.(png|jpe?g|webp)$/i.test(asset.path))
  if (!images.length) return null
  const pref = site.coverPreference || '3:4'
  return images.find(asset => coverInfo(asset).ratio === pref)
    ?? images.find(asset => coverInfo(asset).slot === (['3:4', '9:16'].includes(pref) ? 'portrait' : 'landscape'))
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

export async function checkBlankVideoPage(tabId, site, signal) {
  let documentId
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    const state = await inspectTab(tabId, site, documentId)
    if (!state.documentId) throw Error('无法读取当前发布页，请重新打开发布页。')
    documentId = state.documentId
    if (state.loginRequired) throw Error(`请先登录${site.name}，再打开视频上传页。`)
    if (!state.onUploadPath) throw Error(`请进入${site.name}的新建视频上传页。`)
    if (state.uploadProblem) throw Error(state.uploadProblem)
    if (state.channelHandedOff) throw Error('这件作品的成片已传给当前页面，未重复上传。')
    if (state.hasVideoSelected) throw Error('页面已有素材、文案或正在上传，请核对原页，未重复上传。')
    if (state.hasVideoInput) return documentId
    if (site.id === 'channels' && attempt >= 16 && (!state.hasTitle || !state.hasBody)) throw Error('未识别到视频号短标题或视频描述，请确认已进入「发表动态」。')
    if (site.id === 'youtube') {
      if (attempt >= 60) throw Error('未找到 YouTube 的「选择文件」窗口。请在 Studio 打开「创建 → 上传视频」。')
    } else if (!['channels','xhs','douyin','bilibili','zhihu'].includes(site.id) || attempt >= 16) throw Error(`未找到${site.name}的视频上传框，请确认上传区域已加载。`)
    await sleep(300, signal)
  }
}

export async function autoPreparePublish(options) {
  const { tabId, draft, origin, includeTopics = true, tryCover = true, signal, onStep, userInitiated = false, accountVerified = false } = options
  const site = videoSiteForDraft(draft, options.site)
  requireVerifiedClick(site, options)
  const report = (step, state, text) => onStep?.({ step, state, text })
  const warnings = []

  report('video', 'active', '正在检查发布页状态…')
  await waitForTabLoaded(tabId, signal)

  let bound = options.documentId
  if (site.id === 'channels' || site.id === 'bilibili' || site.id === 'youtube' || site.id === 'zhihu') {
    try { bound ??= await checkBlankVideoPage(tabId, site, signal) }
    catch (error) { report('video','error',error.message); throw error }
  }
  let state = await inspectTab(tabId, site, bound)
  if (['douyin', 'xhs'].includes(site.id) && !bound) {
    for (let i = 0; i < 16 && state.onUploadPath && !state.loginRequired && !state.uploadProblem && !state.hasVideoInput && !state.hasVideoSelected && !(state.hasTitle && state.hasBody); i++) {
      await sleep(300, signal)
      state = await inspectTab(tabId, site, state.documentId)
    }
  }
  const { documentId } = state
  const verified = { userInitiated, accountVerified, documentId }
  if (state.onOrigin && state.onUploadPath === false) throw Error(`请先打开 ${site.name} 的视频编辑页。`)
  if (state.loginRequired || !state.onOrigin) {
    report('video', 'error', `请先在左侧登录 ${site.name}，完成后再点「一键自动填好」。`)
    throw new Error(`当前停在登录页或非 ${site.name} 域名，请先扫码登录后重试。`)
  }

  if (site.id === 'xhs' && (state.uploadProblem || state.hasVideoSelected || !state.hasVideoInput)) {
    throw Error(state.uploadProblem || (state.hasVideoSelected ? '小红书已有素材或文案，未重复上传。' : '未找到小红书的视频上传框。'))
  }
  if (site.id === 'douyin' && state.uploadProblem) {
    report('video', 'error', state.uploadProblem)
    throw Error(state.uploadProblem)
  }
  // Step 1: Upload video if present and not yet uploaded
  const video = draft.assets.find(asset => /\.mp4$/i.test(asset.path))
  if (site.id === 'zhihu' && (!documentId || !state.hasVideoInput || state.hasVideoSelected || !video || (draft.contentType && draft.contentType !== 'video'))) throw Error(state.uploadProblem || '知乎上传区或成片已变化，未上传。')
  if (site.id === 'youtube' && (!documentId || !state.hasVideoInput || state.hasVideoSelected || !video || (draft.contentType && draft.contentType !== 'video'))) throw Error(state.uploadProblem || 'YouTube 上传区或素材已变化，未上传。')
  if (site.id === 'bilibili' && (!documentId || !state.hasVideoInput || state.hasVideoSelected || !video || (draft.contentType && draft.contentType !== 'video'))) throw Error(state.uploadProblem || 'B站上传区或素材已变化，未上传。')
  if (site.id === 'channels' && (!documentId || !state.hasVideoInput || state.hasVideoSelected || !video || (draft.contentType && draft.contentType !== 'video'))) throw Error('视频号上传区或素材已变化，未上传。')
  if (site.id === 'wechat' && (!documentId || !state.onUploadPath || !state.hasVideoInput || state.hasVideoSelected || !video ||
    (draft.contentType && draft.contentType !== 'video'))) throw Error('请核实公众号账号，打开空白视频编辑页，已有视频请手动核对。')
  if (video) {
    if (state.hasVideoSelected || (state.hasTitle && state.hasBody && !state.hasVideoInput)) {
      report('video', 'done', '发布页已就绪（跳过重复上传成片）')
    } else if (state.hasVideoInput) {
      report('video', 'active', '正在读取本地成片…')
      const up = await uploadCreatorFile(tabId, site, video, `${origin}${video.href}`, {
        ...verified, kind: 'video',
        signal,
        onProgress: (...args) => report('video', 'active', videoProgress(...args)),
      })
      if (['wechat','xhs','channels','douyin','bilibili','youtube','zhihu'].includes(site.id) && !up.ok) throw Error('视频选择状态已变化，请手动核对。')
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
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
      func: fillCreatorPage,
      args: [site, draft.materials, { includeTopics, userInitiated, accountVerified }],
    })
    fillResult = exec[0]?.result
    if (fillResult?.ok) break
    if (fillResult?.code !== 'form_not_ready') break
    report('copy', 'active', `等待视频解析并展开表单（${attempt + 1}s）…`)
    await sleep(1000, signal)
  }

  if (!fillResult?.ok) {
    if (site.id === 'bilibili' && fillResult?.code === 'form_not_ready') fillResult.error = '已传入视频，未识别到 B站标题或简介。请核对原页上传进度，表单展开后使用「仅填文案」。'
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
    const { coverSlots = [], coverNeedsReview } = await inspectTab(tabId, site, documentId)
    let manual = coverNeedsReview || !coverSlots.length
    for (const target of coverSlots) {
      if (target.selected) continue
      const images = draft.assets.filter(asset => /\.(png|jpe?g|webp)$/i.test(asset.path) && matchesCover(asset, target))
      const image = pickCoverAsset(images, site)
      if (!image) { manual = true; continue }
      const result = await uploadCreatorFile(tabId, site, image, `${origin}${image.href}`, {
        ...verified, kind: 'cover', slot: target.slot, signal,
      }).catch(() => null)
      signal?.throwIfAborted()
      if (!result?.ok && !result?.alreadySelected) { manual = true; continue }
      if ((await inspectTab(tabId, site, documentId)).coverNeedsReview) { manual = true; break }
    }
    if (manual) {
      warnings.push('封面与 AI 声明请在平台页面确认')
      report('cover', 'warn', '请手动核对封面、裁切与 AI 声明')
    } else report('cover', 'done', '封面已选，请核对构图与 AI 声明')
  } else {
    report('cover', 'warn', '请在平台核对封面、话题联想、合集与 AI 声明')
  }

  // Step 4: Deliberately stop right before final human publish click
  report('confirm', 'ready', `已准备就绪：请在左侧核对无误后，手动点击「发布」`)
  return { ok: true, fillResult, warnings }
}
