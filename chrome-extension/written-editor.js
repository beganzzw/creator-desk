// Classic script. Re-injection in the same isolated world must retain the in-flight lock.
;(() => {
  if (globalThis.deskWrittenEditor) return
  const hosts = {
    douyin: 'creator.douyin.com', xhs: 'creator.xiaohongshu.com', channels: 'channels.weixin.qq.com',
    wechat: 'mp.weixin.qq.com', bilibili: 'member.bilibili.com', kuaishou: 'cp.kuaishou.com',
    youtube: 'studio.youtube.com', zhihu: 'www.zhihu.com',
  }
  const imageHosts = { bilibili: 't.bilibili.com', youtube: 'www.youtube.com' }
  const kinds = {
    image_set: { wechat: 'photo', douyin: 'photo', xhs: 'note', channels: 'photo', bilibili: 'dynamic', kuaishou: 'photo', youtube: 'post', zhihu: 'pin' },
    article: { wechat: 'article', xhs: 'longform', bilibili: 'article', zhihu: 'article' },
  }
  const modes = {
    image_set: /^(发布图文|上传图文|发表图文|图文发布|图文笔记|图文|贴图|图片动态|图片帖子|图片|添加图片|图片想法|Image)$/i,
    article: /^(写长文|长文笔记|长文|文章|写文章|专栏文章|专栏投稿|文章编辑器|发布文章)$/,
    video: /^(视频|上传视频|发布视频|发表视频|视频投稿|视频发布|视频详情|Upload videos|Video details)$/i,
  }
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  // Only one mutating operation can own this isolated world at a time.
  let activeSignal
  // This isolated world lives for one document. sessionStorage also survives reloads
  // and is copied to new child tabs, so it cannot identify a WeChat photo editor.
  let photoStarted = false
  let photoAttempt
  // The gallery can flatten line breaks. Keep all other characters significant.
  function photoTextMatches(actual, expected) {
    if (actual === expected) return true
    const lines = expected.replaceAll('\u00a0', ' ').split(/[ \t]*(?:\n[ \t]*)+/)
    let rest = actual
    for (const [i,line] of lines.entries()) {
      if (i) rest = rest.replace(/^[ \t\n]+/, '')
      if (!rest.startsWith(line)) return false
      rest = rest.slice(line.length)
    }
    return !rest
  }
  function checkAbort() {
    if (activeSignal?.aborted) throw new DOMException('已取消填写', 'AbortError')
  }
  function sleep(ms) {
    checkAbort()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        activeSignal?.removeEventListener('abort', cancel)
        resolve()
      }, ms)
      function cancel() {
        clearTimeout(timer)
        reject(new DOMException('已取消填写', 'AbortError'))
      }
      activeSignal?.addEventListener('abort', cancel, { once: true })
    })
  }
  const all = (root, selector) => [...root.querySelectorAll(selector)]
  const visible = el => el.getClientRects().length && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !el.closest('[hidden],[inert],[aria-hidden=true]')
  function one(nodes, label, optional = false) {
    check(nodes.length === 1 || (optional && !nodes.length), `${label}缺失或不唯一`)
    return nodes[0]
  }
  function writable(el) {
    check(el?.isConnected && !el.matches(':disabled,[readonly]') && !el.closest('[aria-disabled=true],[inert],button,a,[role=button]'), '控件不可编辑')
    return el
  }
  const editable = '[contenteditable=true],textarea,input:not([type]),input[type=text]'
  const label = el => ['name', 'placeholder', 'aria-label', 'data-placeholder', 'id'].map(k => el.getAttribute(k) || '').join(' ')
  function xhsList(root) {
    const lists = all(root, '.img-list').filter(el => visible(el) &&
      all(el, '.img-preview-area').some(visible) &&
      /^\d+\/\d+$/.test((el.querySelector('.top .status')?.innerText || '').trim()))
    return lists.length === 1 ? lists[0] : null
  }
  function xhsStage1({ id, type, root }) {
    return id === 'xhs' && type === 'image_set' && !xhsList(root) &&
      !all(root, '.image-list,.upload-list,.photo-list,[data-image-list],.ant-upload-list').some(visible) &&
      !all(root, editable).some(visible) &&
      all(root, '.upload-content,.upload-container,.drag-over').some(el => visible(el) && /上传图片/.test(el.innerText))
  }
  function identify({ platform, channelId, contentType: type }) {
    const id = platform?.id
    const video = type === 'video'
    check(Object.hasOwn(hosts, id) && (video ? id !== 'wechat' : Object.hasOwn(kinds[type] || {}, id)) &&
      channelId === (video ? id : `${id}__${type}`), '不支持的平台或逻辑渠道不匹配')
    const host = type === 'image_set' ? imageHosts[id] || hosts[id] : type === 'article' && id === 'zhihu' ? 'zhuanlan.zhihu.com' : hosts[id]
    check(location.origin === `https://${host}` && self === top, '编辑器域名或框架不匹配')
    check(!all(document, 'dialog[open],[role=dialog][aria-modal=true],.weui-desktop-dialog').some(visible), '有未处理的弹窗')
    const nativeType = `${id}.${video ? 'video' : kinds[type][id]}`
    const markers = all(document, '[role=tab][aria-selected=true],.tab.active,.active-tab,.creator-tab.active,h1,h2,[data-editor-type]').filter(visible)
    const found = new Set()
    for (const el of markers) {
      const marker = el.dataset.editorType
      if (marker) {
        check(marker === nativeType || marker === type, '编辑器类型冲突')
        found.add(type)
      }
      const text = el.innerText.trim()
      for (const [kind, pattern] of Object.entries(modes)) {
        if (!pattern.test(text)) continue
        if (/^(图片|添加图片|Image)$/i.test(text) && (!el.matches('[role=tab],.tab,.active-tab,.creator-tab') || !['bilibili','youtube','zhihu'].includes(id))) continue
        found.add(kind)
      }
    }
    if (id === 'wechat') {
      if (location.pathname === '/cgi-bin/home') throw new Error(type === 'image_set' ? '当前是公众号首页，请点击「新的创作」里的「贴图」，进入新建页后再填写。' : '当前是公众号首页，请先进入新建文章页。')
      // The photo editor also mounts a hidden DIV#ueditor_0.mock-iframe.
      const conflict = type === 'article' ? document.querySelector('.image-selector,.share-text__input') :
        all(document, '#ueditor_0,#js_content_editor').some(el => !el.matches('div#ueditor_0.mock-iframe') || visible(el))
      const q = new URLSearchParams(location.search)
      const query = { action: 'edit', t: 'media/appmsg_edit_v2', type: type === 'article' ? '10' : '77' }
      check(location.pathname === '/cgi-bin/appmsg' && Object.entries(query).every(([k, v]) => q.getAll(k).length === 1 && q.get(k) === v) &&
        q.getAll('isNew').length === 1 && q.get('isNew') === '1' && !q.has('appmsgid') && !q.has('appmsg_id') &&
        !conflict, '无法确认公众号新建编辑器类型')
      found.add(type)
    }
    if (id === 'xhs' && type === 'image_set' && !found.size && xhsList(document)) {
      found.add('image_set')
    }
    check(found.size === 1 && found.has(type), '无法唯一确认当前编辑器类型')
    const root = one(all(document, '[data-editor-type],[role=tabpanel]').filter(visible), '编辑区域', true) || document
    check(!all(root, 'input[type=file]').some(el => /video\//i.test(el.accept) && !el.closest('[hidden],[inert],[aria-hidden=true]') && type === 'image_set'), '图文编辑器中存在视频上传入口')
    return { id, type, nativeType, root }
  }

  function fields({ id, type, root }) {
    const sticker = id === 'wechat' && type === 'image_set'
    const candidates = all(root, editable).filter(visible)
    const title = one(candidates.filter(el => sticker ? el.matches('.title-editor__input .ProseMirror') :
      /标题|\btitle\b|js_title/i.test(label(el)) || el.matches('.title-editor__input .ProseMirror,.WriteIndex-titleInput textarea')), '标题',
      type === 'image_set' && ['bilibili','youtube','zhihu','kuaishou'].includes(id))
    const topics = one(candidates.filter(el => el !== title && /话题|\btopics?\b|hashtags?/i.test(label(el)) && !/正文|描述|简介/.test(label(el))), '话题', true)
    const bodies = candidates.filter(el => el !== title && el !== topics && (sticker ? el.matches('.share-text__input .ProseMirror') :
      /正文|描述|简介|内容|想法|动态|\b(body|content|description|caption)\b/i.test(label(el)) || el.matches('.ProseMirror,.tiptap,.ql-editor,.input-editor,#work-description-edit,#post-textarea,#js_content_editor,.public-DraftEditor-content')))
    if (id === 'wechat' && !sticker) {
      for (const frame of all(root, 'iframe#ueditor_0').filter(visible)) {
        const body = frame.contentDocument?.body
        check(body?.isContentEditable, '文章编辑框无法访问')
        bodies.push(body)
      }
    }
    const body = one(bodies, '正文')
    const inputs = [title, body, topics].filter(Boolean)
    for (const el of inputs) writable(el)
    const forms = inputs.map(el => (el.ownerDocument.defaultView.frameElement || el).closest('form'))
    check(new Set(forms).size === 1, '标题、正文或话题分属不同表单')
    return { title, body, topics }
  }
  function uploader({ id, type, root }) {
    const sticker = id === 'wechat' && type === 'image_set'
    const xhsStage2 = id === 'xhs' && type === 'image_set' ? xhsList(root) : null
    if (xhsStage2) {
      const input = one(all(xhsStage2, 'input[type=file]').filter(el => el.multiple && !el.disabled &&
        /image\/|\.(png|jpe?g|webp)/i.test(el.accept) && !/video|audio/i.test(el.accept)), '原图追加入口')
      return writable(input)
    }
    const xhsFirst = xhsStage1({ id, type, root })
    if (xhsFirst) {
      const input = one(all(root, 'input[type=file]').filter(el => !el.parentElement.closest('[hidden],[inert],[aria-hidden=true],.cover-upload,.avatar-upload') &&
        !/封面|头像|cover|avatar/i.test(label(el)) && /image\/|\.(png|jpe?g|webp)/i.test(el.accept) && !/video|audio/i.test(el.accept) &&
        el.closest('.upload-content,.upload-container,.drag-over')), '原图上传入口')
      return writable(input)
    }
    let selector = 'input[type=file]'
    if (sticker) {
      const gallery = one(all(root, '.image-selector'), '公众号贴图区域')
      // WeChat retains the first drop zone after mounting a separate + control.
      if (gallery.querySelector('.image-selector__add,.image-selector__bottom-add')) {
        const append = gallery.querySelector('.image-selector__bottom-list-item')
        root = one(all(gallery, append ? '.image-selector__bottom-add' : '.image-selector__add').filter(visible),
          append ? '贴图追加入口（＋）' : '首图上传区')
      } else root = gallery
      selector = '.js_upload_btn_container input[type=file]'
    }
    const input = one(all(root, selector).filter(el => !el.parentElement.closest('[hidden],[inert],[aria-hidden=true],.cover-upload,.avatar-upload') &&
      !/封面|头像|cover|avatar/i.test(label(el)) && (sticker || /image\/|\.(png|jpe?g|webp)/i.test(el.accept)) && !/video|audio/i.test(el.accept)), '原图上传入口')
    if (!sticker) {
      const area = input.closest('form,[role=tabpanel],[data-editor-type]') || root
      const purpose = label(input) + ' ' + [...input.labels].map(el => el.innerText).join(' ')
      check(!/封面|头像|cover|avatar/i.test(purpose), '上传入口用途不符')
      if (type === 'article') {
        check(/插图|正文图片|插入图片|insert.image|article.image/i.test(purpose) || input.closest('.editor-toolbar,.article-image-upload,.ql-toolbar'), '无法确认文章插图入口')
      } else {
        one(all(area, '.image-list,.upload-list,.photo-list,[data-image-list],.ant-upload-list'), '原图预览列表')
      }
    }
    return writable(input)
  }
  function previews(ctx, body) {
    if (ctx.type === 'article') return all(body, 'img')
    if (ctx.id === 'wechat') return all(ctx.root, '.image-selector .image-selector__bottom-list-item')
    if (ctx.id === 'xhs' && ctx.type === 'image_set') {
      const list = xhsList(ctx.root)
      if (list) {
        return all(list, '.img-preview-area .img-container')
          .map(box => box.querySelector('img.preview') || box.querySelector('.format-img img') || box.querySelector('img'))
          .filter(Boolean)
      }
    }
    return all(ctx.root, '.image-list img,.image-preview img,img.image-preview,.upload-list img,.photo-list img,.image-item img,[data-image-list] img,[data-image-preview],.ant-upload-list-item-thumbnail img')
  }
  function sources(ctx, body) {
    return previews(ctx, body).map(el => {
      if (!visible(el) || el.closest('[aria-busy=true],.uploading,.loading,[data-status=uploading]')) return ''
      // WeChat renders url(undefined) as an absolute HTTPS URL while the tile is loading.
      if (ctx.id === 'wechat' && ctx.type === 'image_set') {
        if (el.querySelector('.weui-desktop-loading,.deleted_mask')) return ''
        const raw = el.style.backgroundImage.match(/^url\("(.+)"\)$/)?.[1]
        if (!raw || /^(undefined|null|about:blank)$/i.test(raw)) return ''
        const url = new URL(raw, location.href)
        if (/\/(undefined|null)$/.test(url.pathname)) return ''
      }
      if (el.tagName === 'IMG' && (!el.complete || !el.naturalWidth)) return ''
      const src = el.tagName === 'IMG' ? el.src : getComputedStyle(el).backgroundImage.match(/^url\("(.+)"\)$/)?.[1]
      if (ctx.id === 'xhs' && ctx.type === 'image_set' && el.closest('.img-list .img-preview-area .img-container')) {
        const box = el.closest('.img-container')
        if (box.getAttribute('aria-busy') === 'true' || box.querySelector('.uploading,.loading,[role=progressbar]')) return ''
        // XHS keeps blob:<origin>/... previews and mounts .edit-btn once uploaded.
        if (src.startsWith(`blob:${location.origin}/`)) {
          return box.querySelector('.edit-btn,.image-editor-control') ? src : ''
        }
      }
      return /^https:\/\//.test(src) ? src : ''
    })
  }
  // Preserve paragraph boundaries and the exact positions of inline images.
  const slot = '\uFFFC'
  function read(el) {
    if (!el) return ''
    if (!el.isContentEditable) return el.value
    // WeChat's empty photo description contains a placeholder widget and a separator image.
    const photoField = el.matches('.share-text__input .ProseMirror,.title-editor__input .ProseMirror')
    function text(parent) {
      let out = '', block = false, previous = false
      for (const child of parent.childNodes) {
        if (photoField && child.matches?.('span.editor_placeholder.ProseMirror-widget[contenteditable=false],img.ProseMirror-separator,br.ProseMirror-trailingBreak')) continue
        const next = /^(DIV|P|LI|H[1-6])$/.test(child.nodeName)
        if ((next || block) && previous) out += '\n'
        previous = true
        if (child.nodeName === 'IMG') out += slot
        else if (child.nodeName === 'BR') out += child.nextSibling ? '\n' : ''
        else if (child.nodeType === 3) out += child.data
        else out += text(child)
        block = next
      }
      return out
    }
    return text(el).replaceAll('\u00a0', ' ')
  }
  function caret(el) {
    const doc = el.ownerDocument
    el.focus()
    check(doc.activeElement === el, '无法定位文章光标')
    const range = doc.createRange(), selection = doc.getSelection()
    // A trailing empty paragraph owns its placeholder BR. Keep the insertion
    // inside that paragraph so the next image doesn't add a spurious line.
    let end = el
    while (end.lastChild?.matches?.('div,p,li,h1,h2,h3,h4,h5,h6')) end = end.lastChild
    range.selectNodeContents(end)
    range.collapse(false)
    if (end.lastChild?.nodeName === 'BR') range.setStartBefore(end.lastChild)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
  }
  function fill(el, value, replace = false) {
    checkAbort()
    writable(el)
    if (el.isContentEditable) {
      caret(el)
      checkAbort()
      if (replace) {
        const range = el.ownerDocument.createRange()
        range.selectNodeContents(el)
        const selection = el.ownerDocument.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
      } else if (el.matches('.tiptap.ProseMirror')) {
        const before = read(el)
        const dt = new DataTransfer()
        dt.setData('text/plain', value)
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
        if (read(el) === before + value || (el.closest('.share-text__input') && read(el) !== before)) return
      }
      check(el.ownerDocument.execCommand('insertText', false, value), '编辑器不支持插入文字')
    } else {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      checkAbort()
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }
  function copy(draft, f) {
    const { title, body, topics = '' } = draft.materials
    check(typeof title === 'string' && title.trim() && typeof body === 'string' && body.trim() && !body.includes(slot), '标题或正文无效')
    const tags = Array.isArray(topics) ? topics.join(' ') : topics
    check(typeof tags === 'string', '话题无效')
    const content = (f.title ? '' : title + '\n\n') + body.replace(/\r\n?/g, '\n') + (!f.topics && tags && !body.endsWith(tags) ? '\n\n' + tags : '')
    const refs = [], parts = []
    let last = 0
    for (const match of content.matchAll(/!\[[^\]\n]*\]\(([^)\n]+)\)/g)) {
      const path = match[1]
      check(draft.contentType === 'article' && /^(?:\.\/)?(?:(?:图片|插图|原图)\/)?[^./\\:][^/\\:]*\.(png|jpe?g|webp)$/i.test(path) &&
        draft.images[refs.length]?.name === path.split('/').pop(), '文章插图路径或顺序不符')
      parts.push(content.slice(last, match.index))
      refs.push(match[0])
      last = match.index + match[0].length
    }
    parts.push(content.slice(last))
    check(!parts.some(p => /!\[|<img\b/i.test(p)) && (draft.contentType !== 'article' || refs.length === draft.images.length && (!refs.length || f.body.isContentEditable)), '文章插图数量或编辑框不支持')
    for (const [el, value] of [[f.title,title],[f.body,content],[f.topics,tags]]) {
      if (el) check(!(el.maxLength >= 0 && value.length > el.maxLength) && (!(el instanceof HTMLInputElement) || !value.includes('\n')), '字段长度或换行不支持')
    }
    return { title, tags, parts, refs }
  }
  function inspectForm(draft) {
    const ctx = identify(draft)
    const result = { ok: true, channelId: draft.channelId, contentType: ctx.type, nativeType: ctx.nativeType }
    if (ctx.type === 'video') return result
    check(Array.isArray(draft.images) && (ctx.type === 'article' || draft.images.length), '原图清单无效')
    if (xhsStage1(ctx)) {
      check(draft.images.length <= 18, '小红书图文最多支持 18 张原图')
      const { title, body, topics = '' } = draft.materials ?? {}
      check(typeof title === 'string' && title.trim() && !title.includes('\n') && typeof body === 'string' && body.trim() && !body.includes(slot), '标题或正文无效')
      check(typeof (Array.isArray(topics) ? topics.join(' ') : topics) === 'string', '话题无效')
      const input = uploader(ctx)
      const empty = !input.files?.length && !all(ctx.root, '.uploading,.upload-error,[data-status=uploading],[data-status=error]').some(visible)
      return { ...result, empty, staged: true, imageCount: 0, title: '', body: '', topics: '' }
    }
    const f = fields(ctx)
    copy(draft, f)
    if (ctx.id === 'wechat' && ctx.type === 'image_set') {
      check(draft.images.length <= 20 && draft.materials.title.length <= 20 && draft.materials.body.length <= 1000, '公众号贴图数量或文字超限')
    }
    if (ctx.id === 'xhs' && ctx.type === 'image_set') {
      check(draft.images.length <= 18, '小红书图文最多支持 18 张原图')
    }
    const imageCount = previews(ctx, f.body).length
    const input = draft.images.length && uploader(ctx)
    if (input) {
      const container = f.body.ownerDocument.defaultView.frameElement || f.body
      check(input.form === container.closest('form'), '原图入口与正文分属不同表单')
    }
    const photo = ctx.id === 'wechat' && ctx.type === 'image_set'
    const unsettled = all(ctx.root, '.uploading,.upload-error,[data-status=uploading],[data-status=error]').some(visible) ||
      photo && all(ctx.root, '.image-selector [aria-busy=true],.image-selector[aria-busy=true],.image-selector .weui-desktop-loading,.image-selector [role=progressbar],.image-selector progress').some(visible)
    const photoBusy = photo && all(ctx.root, '.image-selector input[type=file]').some(el => el.files?.length)
    const empty = !unsettled && !photoBusy && !imageCount && !input?.files?.length && !Object.values(f).some(el => read(el))
    if (photo && empty && !draft.scheduleOnly) check(!photoStarted, '本页已尝试上传原图，未重复上传。请核对草稿后新建空白贴图。')
    const info = { ...result, empty, imageCount, title: read(f.title), body: read(f.body), topics: read(f.topics) }
    if (photo && !draft.scheduleOnly && !empty && info.title === draft.materials.title &&
        imageCount < draft.images.length && !photoAttempt?.complete && draft.materialKey) {
      const { parts, tags } = copy(draft, f)
      const rows = sources(ctx, f.body)
      const prefix = photoAttempt?.seen || []
      const compatible = !photoAttempt || (photoAttempt.key === draft.materialKey &&
        prefix.length <= rows.length && rows.length <= photoAttempt.sent && prefix.every((src,i) => rows[i] === src))
      if (compatible && input && !input.files.length && !unsettled && !info.body.includes(slot) &&
          info.topics === (f.topics ? tags : '') && rows.every(Boolean) && new Set(rows).size === rows.length) {
        info.resume = { rows, body:info.body, overwrite:!photoTextMatches(info.body, parts[0]), url:location.href }
      }
    }
    return info
  }
  function accepts(input, file) {
    return !input.accept || input.accept.toLowerCase().split(',').some(t =>
      ['image/*', file.type, '.' + file.name.split('.').pop().toLowerCase()].includes(t.trim()))
  }
  async function originals(draft, files, input) {
    check(Array.isArray(files) && files.length === draft.images.length, '原图数量不符')
    const hashes = []
    for (const [i, file] of files.entries()) {
      checkAbort()
      const img = draft.images[i]
      check(file instanceof File && file.size && /^image\/(png|jpeg|webp)$/i.test(file.type) && file.name === img?.name &&
        (img.order == null || img.order === i + 1) && accepts(input, file), `第 ${i+1} 张原图格式或顺序不符`)
      const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
      const hash = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')
      check((img.sha256 == null || img.sha256 === hash) && !hashes.includes(hash), '原图重复或指纹不符')
      hashes.push(hash)
    }
    return hashes
  }
  let busy = false
  async function exclusive(signal, run) {
    check(!busy, '编辑器正在填写')
    busy = true
    activeSignal = signal
    try {
      checkAbort()
      return await run()
    } finally {
      activeSignal = undefined
      busy = false
    }
  }
  // XHS mounts the title/body form and append uploader only after the first image is selected.
  async function prepareXhsStaged(draft, files, progress, info) {
    const ctx1 = identify(draft), url = location.href, firstInput = uploader(ctx1)
    const hashes = await originals(draft, files, firstInput)
    checkAbort()
    const keys = hashes.map(hash => `deskWrittenEditor:${draft.channelId}:${hash}`)
    check(keys.every(key => sessionStorage.getItem(key) === null), '本标签已尝试上传原图，禁止重试')
    check(!firstInput.files.length, '上传入口已有其他文件')
    const transfer0 = new DataTransfer()
    transfer0.items.add(files[0])
    sessionStorage.setItem(keys[0], '1')
    firstInput.files = transfer0.files
    firstInput.dispatchEvent(new Event('change', { bubbles: true }))
    let ctx, f, appendInput
    const seen = []
    const deadline0 = Date.now() + 30000
    for (;;) {
      await sleep(150)
      checkAbort()
      check(location.href === url, '编辑页面已改变')
      check(!all(document, '.upload-error,[data-status=error]').some(visible), '原图上传失败')
      if (xhsList(document)) {
        ctx = identify(draft)
        const rows = sources(ctx, null)
        const readyFields = all(ctx.root, editable).filter(visible)
        const hasTitle = readyFields.some(el => /标题|\btitle\b/i.test(label(el)))
        const hasBody = readyFields.some(el => el.matches('.ProseMirror,.tiptap,#post-textarea') || /正文|描述|简介/.test(label(el)))
        if (rows.length === 1 && rows[0] && hasTitle && hasBody) {
          f = fields(ctx)
          check(!read(f.title) && !read(f.body), '当前编辑器已有文字内容，未继续填写')
          appendInput = files.length > 1 ? uploader(ctx) : null
          seen.push(rows[0])
          await sleep(150)
          progress?.(1)
          break
        }
      }
      check(Date.now() < deadline0, '首图上传或编辑页加载超时，禁止重复上传')
    }
    const { title, tags, parts } = copy(draft, f)
    let expected = '', heading = '', topics = ''
    function verify(pending = false) {
      checkAbort()
      check(location.href === url && identify(draft).root === ctx.root, '编辑页面已改变')
      const current = fields(ctx)
      check(Object.keys(f).every(k => f[k] === current[k]) && read(f.title) === heading && read(f.topics) === topics, '标题、话题或控件回读不符')
      const rows = sources(ctx, f.body)
      check(rows.length >= seen.length && rows.length <= seen.length + Number(pending) && seen.every((src, i) => src === rows[i]), '图片数量或顺序已变化')
      check(read(f.body) === expected, '正文或文章插图位置回读不符')
      return rows
    }
    verify()
    for (let i = 1; i < files.length; i++) {
      const file = files[i]
      verify()
      const input = uploader(ctx)
      check(input === appendInput && accepts(input, file), '原图追加入口已变化')
      check(!input.files.length || (i > 1 && input.files.length === 1 && input.files[0] === files[i - 1]), '上传入口已有其他文件')
      const transfer = new DataTransfer()
      transfer.items.add(file)
      check(sessionStorage.getItem(keys[i]) === null, '原图已尝试上传')
      sessionStorage.setItem(keys[i], '1')
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      const deadline = Date.now() + 30000
      for (;;) {
        await sleep(100)
        const rows = verify(true)
        check(!all(ctx.root, '.upload-error,[data-status=error]').some(visible), '原图上传失败')
        if (rows[i]) {
          check(!seen.includes(rows[i]), '图片预览重复')
          seen.push(rows[i])
          await sleep(150)
          verify()
          progress?.(seen.length)
          break
        }
        check(Date.now() < deadline, '原图上传回读超时，禁止重复上传')
      }
    }
    if (f.title) { fill(f.title, title); heading = title; verify() }
    if (f.topics && tags) { fill(f.topics, tags); topics = tags; verify() }
    if (parts[0]) { fill(f.body, parts[0]); expected += parts[0]; verify() }
    await sleep(200)
    verify()
    const bodyText = read(f.body)
    return { ...info, empty: false, title, body: bodyText.slice(f.title ? 0 : title.length + 2),
      topics: tags, imageCount: seen.length, orderedHashes: hashes, bodyParts: [bodyText] }
  }
  async function prepare(draft, files, progress) {
    const info = inspectForm(draft)
    const resume = draft.resume
    check(resume ? info.resume && JSON.stringify(info.resume) === JSON.stringify(resume) : info.empty,
      resume ? '贴图内容已变化，未覆盖。' : '仅允许填写空白图文或文章，禁止重复上传')
    if (info.staged) return prepareXhsStaged(draft, files, progress, info)
    const ctx = identify(draft), f = fields(ctx), url = location.href
    const { title, tags, parts, refs } = copy(draft, f)
    const previewInput = files?.length && uploader(ctx)
    const gallery = ctx.id === 'wechat' && ctx.type === 'image_set' && previewInput?.closest('.image-selector')
    const hashes = await originals(draft, files, previewInput)
    checkAbort()
    const keys = gallery ? [] : hashes.map(hash => `deskWrittenEditor:${draft.channelId}:${hash}`)
    check(keys.every(key => sessionStorage.getItem(key) === null), '本标签已尝试上传原图，禁止重试')
    const seen = resume ? [...resume.rows] : []
    if (resume) {
      check(gallery, '贴图编辑页已变化，未覆盖。')
      const prefix = seen.length ? `请确认已有 ${seen.length} 张是本次原图的前 ${seen.length} 张，顺序正确。` : ''
      check(window.confirm(`《${title}》\n${prefix}确认上次上传已停止，${resume.overwrite ? '覆盖当前正文并' : ''}从第 ${seen.length+1} 张继续上传，共 ${files.length} 张？`), '已取消，未覆盖或上传。')
      checkAbort()
    }
    if (gallery) {
      const fresh = inspectForm(draft)
      check((resume ? JSON.stringify(fresh.resume) === JSON.stringify(resume) : fresh.empty) && uploader(ctx) === previewInput,
        '贴图编辑页已变化，未重复上传。')
    }
    let expected = resume ? resume.body : '', heading = resume ? title : '', topics = resume ? info.topics : ''
    function verify(pending = false) {
      checkAbort()
      check(location.href === url && identify(draft).root === ctx.root, '编辑页面已改变')
      const current = fields(ctx)
      check(Object.keys(f).every(k => f[k] === current[k]) && read(f.title) === heading && read(f.topics) === topics, '标题、话题或控件回读不符')
      const rows = sources(ctx, f.body)
      check(rows.length >= seen.length && rows.length <= seen.length + Number(pending) && seen.every((src,i) => src === rows[i]), '图片数量或顺序已变化')
      const value = read(f.body)
      if (gallery) check(photoTextMatches(value, expected), '公众号贴图正文发生变化，请核对后重新填写。')
      else check(value === expected || (pending && refs.length && value === expected + slot), '正文或文章插图位置回读不符')
      return rows
    }
    verify()
    if (!resume && f.title) { fill(f.title, title); heading = title; verify() }
    if (!resume && f.topics && tags) { fill(f.topics, tags); topics = tags; verify() }
    function append(part) {
      if (!part) return
      fill(f.body, part)
      expected += part
      verify()
    }
    if (resume) {
      if (resume.overwrite) fill(f.body, parts[0], true)
      expected = parts[0]
      verify()
      if (seen.length) progress?.(seen.length)
    } else append(parts[0])
    const start = seen.length
    if (gallery) photoAttempt = { key:draft.materialKey, seen, sent:start, complete:false }
    for (let i = start; i < files.length; i++) {
      const file = files[i]
      if (refs.length) caret(f.body)
      verify()
      const input = uploader(ctx)
      if (gallery && i && input.closest('.image-selector__bottom-add')) {
        check(input.closest('.image-selector') === gallery && input.form === f.body.closest('form') &&
          accepts(input, file), '贴图追加入口、表单或格式已变化')
      } else check(input === previewInput, '上传入口已更换')
      check(!input.files.length || (i && input.files.length === 1 && input.files[0] === files[i-1]), '上传入口已有其他文件')
      const transfer = new DataTransfer()
      transfer.items.add(file)
      // Fence before dispatch, including timeouts and failed uploads. Never replay a selection.
      if (gallery) { photoStarted = true; photoAttempt.sent = i+1 }
      else {
        check(sessionStorage.getItem(keys[i]) === null, '原图已尝试上传')
        sessionStorage.setItem(keys[i], '1')
      }
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
      const deadline = Date.now() + 30000
      for (;;) {
        await sleep(100)
        const rows = verify(true)
        check(!all(ctx.root, '.upload-error,[data-status=error]').some(visible),
          gallery ? `第 ${i+1} 张上传失败，已保留前 ${seen.length} 张。请清除失败项后重试。` : '原图上传失败')
        if (rows[i]) {
          check(!seen.includes(rows[i]), '图片预览重复')
          seen.push(rows[i])
          if (refs.length) expected += slot
          await sleep(150)
          verify()
          progress?.(seen.length)
          break
        }
        check(Date.now() < deadline, gallery ? `第 ${i+1} 张上传结果未确认，请核对图片后重试。` : '原图上传回读超时，禁止重复上传')
      }
      append(parts[i+1])
    }
    await sleep(200)
    verify()
    if (gallery) photoAttempt.complete = true
    const bodyParts = read(f.body).split(slot)
    return { ...info, empty: false, title, body: bodyParts.map((p,i) => p + (refs[i] || '')).join('').slice(f.title ? 0 : title.length + 2),
      topics: tags, imageCount: seen.length, orderedHashes: hashes, bodyParts }
  }

  function scheduleFields(root) {
    const groups = all(root, '.schedule,.schedule-time,.publish-time,[data-schedule],fieldset').filter(el => visible(el) &&
      /定时|预约时间|发布时间|schedule/i.test(el.innerText + ' ' + label(el)))
    const scope = one(groups, '定时区域', true) || root
    const inputs = all(scope, 'input').filter(el => visible(el) && /^(datetime-local|date|time|text)$/.test(el.type) &&
      ((groups.length && el.type !== 'text') || /定时|预约时间|发布时间|schedule|publishTime|YYYY-MM-DD HH:mm/i.test(label(el) + (el.labels?.[0]?.innerText || ''))))
    const combined = inputs.filter(el => ['datetime-local','text'].includes(el.type))
    check(inputs.length === (combined.length ? 1 : 2), '无法唯一确认定时输入框')
    const controls = combined.length ? combined : ['date','time'].map(type => one(inputs.filter(el => el.type === type), '日期或时间'))
    const context = groups[0] || controls[0].parentElement
    const zone = [context.innerText, context.dataset.timezone, ...controls.map(label)].join(' ')
    check(!/太平洋|美国|东京|UTC(?!\+0?8(?:\:00)?(?![\d:]))|GMT(?!\+0?8(?:\:00)?(?![\d:]))|Asia\/(?!Shanghai)|America\/|Europe\/|Australia\/|Pacific\//i.test(zone) &&
      (/北京时间|Asia\/Shanghai|(?:UTC|GMT)\+0?8\b/i.test(zone) || Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Shanghai'), '无法确认定时控件使用北京时间')
    const options = all(context, 'input[type=radio],input[type=checkbox]').filter(el => /定时|预约|schedule/i.test(label(el) + (el.labels?.[0]?.innerText || '')))
    check(options.every(el => el.checked), '请先在平台启用定时模式')
    return controls.map(writable)
  }
  async function schedule(draft) {
    const { scheduledAt: at } = draft
    if (at === '') return { ok: true, scheduledAt: '', skipped: true }
    check(typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(at) && Date.parse(at + '+08:00') > Date.now() &&
      new Date(at + 'Z').toISOString().slice(0,16) === at, '北京时间无效或已过期')
    const url = location.href, controls = scheduleFields(identify(draft).root)
    const values = controls.length === 2 ? at.split('T') : [controls[0].type === 'text' ? at.replace('T',' ') : at]
    function verify(count) {
      checkAbort()
      const fresh = scheduleFields(identify(draft).root)
      check(location.href === url && fresh.length === controls.length && controls.every((el,i) => el === fresh[i] &&
        (i >= count || el.value === values[i] && el.validity.valid)), '定时字段回读不符')
    }
    for (const [i, el] of controls.entries()) {
      verify(i)
      if (el.value !== values[i]) fill(el, values[i])
    }
    await sleep(200)
    verify(controls.length)
    return { ok: true, scheduledAt: at, timeZone: 'Asia/Shanghai' }
  }
  globalThis.deskWrittenEditor = Object.freeze({
    get photoStarted() { return photoStarted },
    async inspect(draft) { return inspectForm(draft) },
    async prepare(draft, files, signal, progress) { return exclusive(signal, () => prepare(draft, files, progress)) },
    async schedule(draft, signal) { return exclusive(signal, () => schedule(draft)) },
  })
})()
