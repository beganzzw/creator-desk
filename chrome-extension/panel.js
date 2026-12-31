import { publishingTools, supportsWechatHome } from './publishing-tools.js'
import { originalTitle, savePublishCopy, savePublishTitle, titleStats } from './title-editor.js'
import { activeEditor, capturePhotoEditor, editorSite, photoEditorGone, reserveEditor, runEditor } from './manual.js'
import {
  adaptable,
  allowCreatorPage,
  autoPreparePublish,
  checkBlankVideoPage,
  fillCreatorPage,
  hasCreatorPermission,
  inspectCreatorPage,
  pickCoverAsset,
  uploadCreatorFile,
  uploadCreatorVideo,
  videoProgress,
  videoSiteForDraft,
} from './creator-page.js'
import {
  deskOrigin,
  deskRequest,
  detectPlatformFromUrl,
  fetchDraft,
  fetchPublishWorks,
  localUpdateVersion,
  orderPublishWorks,
  registerPublishWatch,
  slot,
  watchSkipped,
} from './desk-api.js'
import { reportedPhases } from './publication-state.mjs'
import { mountReceiptAccount, receiptAccountChoices } from './receipt-account.js'

const written = draft => ['image_set','article'].includes(draft.contentType)
const find = id => document.getElementById(id)
const receipt = find('receipt-form')
const live = new Set(['published', 'listed'])
const AUTO_PREF_KEY = 'creatorDesk:autoStart'
let windowId
let current
let draft
let loading = 0
let pendingAction = false
let actionFinished = Promise.resolve()
let abortController = null
let accountRequest = 0
let accountsReady = false
let receiptSaving = false
let titleSaving = false
let copySaving = false
let titleRefresh
let tabBindSelection = null
let pickerOpen = false
let draftScrollTop = 0
let pickerData = null
let pickerLoading = false
let refreshing = false
let pickerRequest = 0
let picking = false
let pickerPlatform = 'all'
let pickerSeries = ''
let pickerScope = 'all'
let pickerKind = ''
let kindOverridden = false
const closedGroups = new Set()
let pickerQuery = ''
let platformOverridden = false
const expandedWorks = new Set()
const shortBaseNames = {
  douyin: '抖音', xhs: '小红书', channels: '视频号', wechat: '公众号',
  bilibili: 'B站', kuaishou: '快手', youtube: 'YouTube', zhihu: '知乎',
}
const kindNames = { video: '视频', image_set: '图文', article: '文章' }
const titleInput = find('publish-title')
const copySourceSelect = find('copy-source')
const copyBodyInput = find('publish-body')
const copyTopicsInput = find('publish-topics')
let receiptAccountState = { choices: [], disabled: true, loading: true, error: '' }
const receiptAccountUI = mountReceiptAccount(find('receipt-account-root'), {
  onValueChange(value) { receipt.elements.account.value = value; tools.accountChanged(); syncReceiptSave() },
  onRefresh() { void loadReceiptAccounts() },
  onAdd: openAccountManager,
})
const tools = publishingTools({
  context: () => ({ task: current, draft, ready: accountsReady, choices: receiptAccountState.choices, busy: pendingAction || receiptSaving || titleSaving || copySaving || picking }),
  feedback, setStep, updateReceipt() { receiptMode(); syncReceiptSave() },
  adoptTab(task, tabId) { return bindTaskTab(task, tabId) },
})
const uploaded = new Set()
const uploadKey = task => `${task.tabId}/${task.workId}/${task.platform}`

function feedback(id, text, tone = '') {
  const node = find(id)
  node.textContent = text
  node.classList.toggle('error', tone === 'error' || tone === true)
  node.classList.toggle('good', tone === 'good')
  node.hidden = !text
}

function setStep(step, state, text) {
  const row = document.querySelector(`#steps li[data-step="${step}"]`)
  if (!row) return
  if (state) row.dataset.state = state
  else delete row.dataset.state
  row.querySelector('span').textContent = text
}

function resetSteps() {
  setStep('video', '', '待开始')
  setStep('copy', '', '待开始')
  setStep('cover', '', '待核对')
  setStep('confirm', '', '')
  setStep('schedule', '', draft.scheduledAt?.replace('T', ' ') || '')
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function link(label, href) {
  const node = element('a', label)
  node.href = href
  node.target = '_blank'
  node.rel = 'noopener noreferrer'
  return node
}

let copiedButton
let copiedTimer
let copyRequest = 0

function clearClipboardFeedback() {
  copyRequest++
  clearTimeout(copiedTimer)
  copiedButton?.classList.remove('copied')
  copiedButton = null
  find('clipboard-status').textContent = ''
  feedback('clipboard-error', '')
}

function bindCopy(button, readValue) {
  button.append(find('copy-icon').content.cloneNode(true))
  button.addEventListener('click', async () => {
    const value = readValue()
    if (!value) return
    clearClipboardFeedback()
    const request = copyRequest
    try {
      await navigator.clipboard.writeText(value)
      if (request !== copyRequest || !button.isConnected) return
      copiedButton = button
      button.classList.add('copied')
      find('clipboard-status').textContent = button.getAttribute('aria-label') + '，已复制'
      copiedTimer = setTimeout(clearClipboardFeedback, 1600)
    } catch {
      if (request === copyRequest) feedback('clipboard-error', '无法写入剪贴板。', 'error')
    }
  })
}

function copyButton(label, value) {
  const button = element('button', '', 'desk-icon')
  button.type = 'button'
  button.setAttribute('aria-label', label)
  bindCopy(button, () => value)
  return button
}

function setInspectorTab(name) {
  const isAssets = name === 'assets'
  const copyTab = find('inspector-tab-copy')
  const assetsTab = find('inspector-tab-assets')
  copyTab.setAttribute('aria-selected', String(!isAssets))
  copyTab.tabIndex = isAssets ? -1 : 0
  assetsTab.setAttribute('aria-selected', String(isAssets))
  assetsTab.tabIndex = isAssets ? 0 : -1
  find('inspector-panel-copy').hidden = isAssets
  find('inspector-panel-assets').hidden = !isAssets
}

function renderCopyPreview() {
  const { title, body, topics, sourceText } = draft.materials
  const titleEditedAbove = !find('title-editor').hidden
  const editable = !find('copy-source-bar').hidden
  find('edit-copy').hidden = !editable
  if (!editable) find('copy-editor').hidden = true

  // Collapsing the editor keeps the pending text local. Copy exactly what the preview shows.
  const pending = editable && copyChanged()
  const details = [
    ...(!titleEditedAbove ? [['标题', title]] : []),
    ['正文', pending ? copyBodyInput.value : body],
    ['话题', pending && !written(draft) ? copyTopicsInput.value : topics],
  ].filter(([, value]) => value)
  const items = details.map(([name, value]) => {
    const row = element('div', '', 'copy-row')
    const text = element('div')
    text.append(element('b', name), element('p', value))
    row.append(text, copyButton(`复制${name}`, value))
    return row
  })
  if (sourceText || draft.draft) {
    const row = element('div', '', 'copy-row')
    const text = draft.draft ? link('打开完整备稿', `${current.origin}${draft.draft.href}`) : element('span', '备稿原文')
    row.append(text)
    if (sourceText) row.append(copyButton('复制原文', sourceText))
    items.push(row)
  }
  find('copy-preview-block').hidden = !editable && !items.length && Boolean(titleEditedAbove && title)
  if (!items.length && !editable) items.push(element('p', '这个平台还没有可复制的文案。', 'help'))
  find('copy-fields').replaceChildren(...items)
}

// The viewer only receives already bound local image URLs. It never selects a
// channel, requests a draft or starts a publishing action.
const viewer = find('image-viewer')
const stage = find('image-stage')
let gallery = []
let slide = 0
let picture
let scale = 1
let panX = 0
let panY = 0
let drag

function movePicture(x, y) {
  if (!picture) return
  const maxX = Math.max(0, (picture.offsetWidth * scale - stage.clientWidth) / 2)
  const maxY = Math.max(0, (picture.offsetHeight * scale - stage.clientHeight) / 2)
  panX = Math.min(maxX, Math.max(-maxX, x))
  panY = Math.min(maxY, Math.max(-maxY, y))
  picture.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`
  picture.classList.toggle('can-pan', maxX > 0 || maxY > 0)
}

function zoomPicture(next, anchorX = 0, anchorY = 0) {
  const previous = scale
  scale = Math.max(1, Math.min(8, next))
  const ratio = scale / previous
  movePicture(anchorX - (anchorX - panX) * ratio, anchorY - (anchorY - panY) * ratio)
  find('image-reset').textContent = Math.round(scale * 100) + '%'
  find('image-smaller').disabled = find('image-reset').disabled = scale === 1
  find('image-larger').disabled = scale === 8 || !picture || picture.hidden
}

function showImage(index) {
  if (index < 0 || index >= gallery.length) return
  slide = index
  drag = null
  picture?.remove()
  const item = gallery[index]
  const img = new Image()
  picture = img
  img.alt = item.title
  img.draggable = false
  img.hidden = true
  find('image-title').textContent = item.title
  find('image-position').textContent = gallery.length > 1 ? `${index + 1} / ${gallery.length}` : ''
  find('image-previous').hidden = find('image-next').hidden = gallery.length < 2
  find('image-previous').disabled = index === 0
  find('image-next').disabled = index === gallery.length - 1
  const status = find('image-loading')
  status.textContent = '正在读取图片…'
  stage.append(img)
  zoomPicture(1)
  img.onload = () => {
    if (picture !== img) return
    status.textContent = ''
    img.hidden = false
    zoomPicture(1)
  }
  img.onerror = () => {
    if (picture === img) status.textContent = '图片无法加载'
  }
  img.src = item.url
}

function closeViewer() {
  if (!viewer.open) return
  viewer.close()
  picture?.remove()
  picture = drag = null
  gallery = []
}

function previewButton(items, index, label, className) {
  const button = element('button', '', 'preview-image ' + className)
  button.type = 'button'
  button.setAttribute('aria-label', label)
  button.setAttribute('aria-haspopup', 'dialog')
  const thumb = new Image()
  thumb.alt = ''
  thumb.loading = 'lazy'
  thumb.decoding = 'async'
  thumb.src = items[index].url
  button.append(thumb)
  button.onclick = () => {
    if (viewer.open) return
    gallery = items
    viewer.showModal()
    showImage(index)
  }
  return button
}

find('image-close').onclick = closeViewer
find('image-previous').onclick = () => showImage(slide - 1)
find('image-next').onclick = () => showImage(slide + 1)
find('image-reset').onclick = () => zoomPicture(1)
find('image-smaller').onclick = () => zoomPicture(scale / 1.5)
find('image-larger').onclick = () => zoomPicture(scale * 1.5)
viewer.addEventListener('cancel', event => {
  event.preventDefault()
  closeViewer()
})
document.addEventListener('keydown', event => {
  if (!viewer.open || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'ArrowLeft') showImage(slide - 1)
  else if (event.key === 'ArrowRight') showImage(slide + 1)
  else if (picture && !picture.hidden && ['+', '=', '-', '0'].includes(event.key)) {
    zoomPicture(event.key === '0' ? 1 : event.key === '-' ? scale / 1.5 : scale * 1.5)
  } else return
  event.preventDefault()
})
viewer.addEventListener('click', event => {
  if (event.target === viewer || event.target === stage || event.target.matches('#image-viewer header, .image-controls')) closeViewer()
})
stage.addEventListener('wheel', event => {
  event.preventDefault()
  if (!picture || picture.hidden) return
  const bounds = stage.getBoundingClientRect()
  const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1)
  zoomPicture(scale * Math.exp(-delta * .002),
    event.clientX - bounds.left - bounds.width / 2, event.clientY - bounds.top - bounds.height / 2)
}, { passive:false })
stage.addEventListener('pointerdown', event => {
  if (event.target !== picture || event.button !== 0 || !event.isPrimary || scale === 1) return
  picture.setPointerCapture(event.pointerId)
  drag = { id:event.pointerId, left:event.clientX - panX, top:event.clientY - panY }
})
stage.addEventListener('pointermove', event => {
  if (drag?.id === event.pointerId) movePicture(event.clientX - drag.left, event.clientY - drag.top)
})
stage.addEventListener('lostpointercapture', () => { drag = null })
new ResizeObserver(() => movePicture(panX, panY)).observe(stage)

function assetRows() {
  const images = []
  const rows = draft.assets.map(asset => {
    const row = element('div', '', 'asset')
    const label = element('span')
    const href = `${current.origin}${asset.href}`
    if (/\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(asset.path || asset.name || asset.title) || asset.role === 'image') {
      const index = images.push({ url:href, title:asset.title || asset.name || '图片' }) - 1
      label.append(previewButton(images, index, '预览图片 · ' + images[index].title, 'asset-thumb'))
    }
    label.append(link(asset.title, href))
    row.append(label, copyButton(`复制路径 · ${asset.title}`, asset.path))
    return row
  })
  const cover = find('work-cover')
  cover.replaceChildren()
  cover.hidden = !images.length
  if (images.length) {
    const selected = draft.channel.cover?.href
    const coverIndex = selected ? images.findIndex(item => item.url === current.origin + selected) : 0
    cover.append(previewButton(images, Math.max(0, coverIndex), '预览图片 · ' + draft.work.title, 'work-thumb'))
  }
  return rows.length ? rows : [element('p', '工作台暂未归档这件作品的成片或封面。', 'help')]
}

function sameSelection(a, b) {
  return a && b && ['tabId','startedAt','workId','platform','origin','materialKey','method','scheduledAt']
    .every(name => a[name] === b[name])
}

function titleChanged() {
  return !find('title-editor').hidden && titleInput.value !== (draft.materials.title || '')
}

function copyChanged() {
  if (find('copy-source-bar').hidden) return false
  // The textarea normalizes line endings and a single-line input strips them.
  return copyBodyInput.value !== (draft.materials.body || '').replace(/\r\n?/g, '\n') ||
    (!written(draft) && copyTopicsInput.value !== (draft.materials.topics || '').replace(/[\r\n]/g, ''))
}

function titleBlocksFill() {
  return titleSaving || copySaving || titleChanged() || copyChanged() || titleStats(current.platform, draft.materials.title || '').over
}

function syncCopy() {
  const bar = find('copy-source-bar')
  if (bar.hidden) return
  const busy = pendingAction || receiptSaving || titleSaving || copySaving
  const dirty = copyChanged()
  const isWrittenDraft = written(draft)
  copySourceSelect.disabled = busy || copySourceSelect.options.length <= 1
  const edit = find('edit-copy')
  const expanded = !find('copy-editor').hidden
  edit.disabled = busy
  edit.setAttribute('aria-expanded', String(expanded))
  edit.setAttribute('aria-label', expanded ? '收起编辑' : dirty ? '继续编辑' : '编辑正文')
  edit.querySelector('span').hidden = expanded || !dirty
  find('reset-copy').disabled = busy
  copyBodyInput.disabled = busy
  copyTopicsInput.disabled = busy
  find('save-copy').disabled = busy || !dirty || (isWrittenDraft && !copyBodyInput.value.trim())
  find('save-copy').textContent = copySaving ? '保存中…' : '保存文案'
  find('cancel-copy').disabled = busy
}

function syncTitle() {
  const busy = pendingAction || receiptSaving || titleSaving || copySaving
  const dirty = titleChanged()
  const value = titleInput.value.trim()
  const { length, limit, over } = titleStats(current.platform, titleInput.value)
  const count = find('title-count')
  count.textContent = limit ? `${length} / ${limit} 字${over ? ' · 超限' : ''}` : `${length} 字${over ? ' · 超过 256 字' : ''}`
  count.classList.toggle('error', over)
  titleInput.setAttribute('aria-invalid', String(over))
  titleInput.disabled = busy
  find('save-title').hidden = !dirty && !titleSaving
  find('save-title').disabled = busy || !dirty || over || (!value && draft.materials.title === originalTitle(draft))
  find('save-title').textContent = titleSaving ? '保存中…' : '保存标题'
  find('copy-title').disabled = !value
  find('reset-title').hidden = draft.materials.title === originalTitle(draft)
  find('reset-title').disabled = busy
  find('cancel-title').hidden = !dirty
  find('cancel-title').disabled = busy
}

async function saveTitle(title) {
  if (!current || !draft || draft.blocked || pendingAction || receiptSaving || titleSaving || copySaving ||
      find('title-editor').hidden || (title && titleStats(current.platform, title).over)) return
  const task = current
  const original = draft
  titleSaving = true
  syncButtons()
  feedback('title-feedback', '')
  try {
    const next = await savePublishTitle(task, original, title)
    const stored = (await chrome.storage.session.get(key))[key]
    if (draft !== original || !sameSelection(current, task) || !sameSelection(stored, task)) return
    const selection = { ...stored, materialKey: next.materialKey, freshTab: false }
    if (next.sourceMaterialKey) selection.sourceMaterialKey = next.sourceMaterialKey
    else delete selection.sourceMaterialKey
    // onChanged may run before set resolves. Consume the refreshed draft exactly once.
    titleRefresh = { selection, next }
    await chrome.storage.session.set({ [key]: selection })
    if (titleRefresh && draft === original && sameSelection(current, task)) await load(selection)
  } catch (error) {
    if (draft === original) feedback('title-feedback', error.message, 'error')
  } finally {
    titleRefresh = null
    titleSaving = false
    if (draft) syncButtons()
  }
}

titleInput.addEventListener('input', () => {
  clearClipboardFeedback()
  feedback('title-feedback', '')
  syncButtons()
})
find('save-title').addEventListener('click', () => saveTitle(titleInput.value.trim()))
bindCopy(find('copy-title'), () => titleInput.value.trim())
find('reset-title').addEventListener('click', () => saveTitle(''))
find('cancel-title').addEventListener('click', () => {
  clearClipboardFeedback()
  titleInput.value = draft.materials.title || ''
  feedback('title-feedback', '')
  syncButtons()
})

async function saveCopy(patch, closeEditor = false) {
  if (!current || !draft || draft.blocked || pendingAction || receiptSaving || titleSaving || copySaving ||
      find('copy-source-bar').hidden) return
  const task = current
  const original = draft
  copySaving = true
  syncButtons()
  feedback('copy-feedback', '')
  try {
    const next = await savePublishCopy(task, original, patch)
    const stored = (await chrome.storage.session.get(key))[key]
    if (draft !== original || !sameSelection(current, task) || !sameSelection(stored, task)) return
    const selection = { ...stored, materialKey: next.materialKey, freshTab: false }
    if (next.sourceMaterialKey) selection.sourceMaterialKey = next.sourceMaterialKey
    else delete selection.sourceMaterialKey
    if (closeEditor) find('copy-editor').hidden = true
    titleRefresh = { selection, next }
    await chrome.storage.session.set({ [key]: selection })
    if (titleRefresh && draft === original && sameSelection(current, task)) await load(selection)
  } catch (error) {
    if (draft === original) feedback('copy-feedback', error.message, 'error')
  } finally {
    titleRefresh = null
    copySaving = false
    if (draft) syncButtons()
  }
}

copySourceSelect.addEventListener('change', () => {
  const value = copySourceSelect.value
  if (!draft?.copySource) return
  const currentVal = draft.copySource.mode === 'fallback' ? '__none__' : (draft.copySource.platform || current.platform)
  if (value === currentVal) return
  void saveCopy({ sourcePlatform: value }, true)
})
find('edit-copy').addEventListener('click', () => {
  if (!draft) return
  find('copy-editor').hidden = !find('copy-editor').hidden
  if (find('copy-editor').hidden) renderCopyPreview()
  feedback('copy-feedback', '')
  syncButtons()
})
find('reset-copy').addEventListener('click', () => void saveCopy({ reset: true }, true))
copyBodyInput.addEventListener('input', () => { feedback('copy-feedback', ''); syncButtons() })
copyTopicsInput.addEventListener('input', () => { feedback('copy-feedback', ''); syncButtons() })
find('save-copy').addEventListener('click', () => {
  const patch = { body: copyBodyInput.value, ...(!written(draft) ? { topics: copyTopicsInput.value } : {}) }
  void saveCopy(patch, true)
})
find('cancel-copy').addEventListener('click', () => {
  copyBodyInput.value = draft.materials.body || ''
  copyTopicsInput.value = draft.materials.topics || ''
  find('copy-editor').hidden = true
  renderCopyPreview()
  feedback('copy-feedback', '')
  syncButtons()
})

function syncButtons() {
  syncTitle()
  syncCopy()
  const site = adaptable[draft.platform.id]
  const manual = current.method === 'manual'
  const canPrepare = Boolean((site || written(draft)) && !draft.blocked)
  if (!canPrepare && manual) feedback('feedback', '当前平台视频需在平台手动上传并设置时间。', 'error')
  const needsCheck = manual || ['wechat','bilibili','youtube','zhihu'].includes(draft.platform.id)
  const locked = pendingAction || receiptSaving || titleSaving || copySaving || (needsCheck && !find('manual-account').checked)
  const fillLocked = locked || titleBlocksFill()
  find('extra-only').disabled = locked
  syncReceiptSave()
  find('manual-account-label').hidden = !needsCheck
  find('auto-start-label').hidden = needsCheck
  find('schedule-only').hidden = !draft.scheduledAt
  find('schedule-only').disabled = locked
  find('step-tools').hidden = manual || draft.platform.id === 'wechat'
  const video = draft.assets.find(asset => /\.mp4$/i.test(asset.path))
  const cover = site ? pickCoverAsset(draft.assets, site) : null

  find('auto-box').hidden = !canPrepare
  find('auto-details').hidden = !canPrepare
  find('auto-fill-all').disabled = fillLocked
  find('auto-fill-all').textContent = pendingAction ? '正在自动填好…' : '一键自动填好'
  find('cancel-auto').hidden = !pendingAction

  find('autofill').hidden = !canPrepare || !(draft.materials.title || draft.materials.body)
  find('upload').hidden = !canPrepare || !video
  find('upload-cover').hidden = !canPrepare || !cover

  const fileHandedOff = uploaded.has(uploadKey(current))
  find('upload').textContent = fileHandedOff ? '成片已传' : '仅传成片'
  find('upload').disabled = fillLocked || fileHandedOff
  find('autofill').disabled = fillLocked
  find('upload-cover').disabled = locked
  find('open-page').textContent = current.tabId == null ? '打开发布页' : '切回发布页'
  syncPickerToggle()
}

function syncReceiptSave() {
  receiptAccountUI.update({ ...receiptAccountState, value: receipt.elements.account.value,
    saving: receiptSaving || pendingAction, canAdd: Boolean(current && draft) })
  receipt.querySelector('[type="submit"]').disabled = pendingAction || receiptSaving || titleSaving || copySaving || tools.matchPending || !accountsReady || !receipt.elements.account.value || !current
}

async function openAccountManager(event) {
  if (!event.isTrusted || pendingAction || receiptSaving || !current || !draft || ![deskOrigin,deskOrigin.replace('127.0.0.1','localhost')].includes(current.origin)) return
  try {
    await chrome.tabs.create({ windowId, active:true, url:`${current.origin}/#overview?accounts=${encodeURIComponent(draft.platform.id)}` })
  } catch { feedback('receipt-feedback', '无法打开工作台账号管理。', 'error') }
}

async function loadReceiptAccounts() {
  if (!current || !draft) return
  const target = { ...current }
  const seq = ++accountRequest
  const chosen = receipt.elements.account.value
  const same = () => seq === accountRequest && current && current.workId === target.workId &&
    current.platform === target.platform && current.origin === target.origin && current.startedAt === target.startedAt
  accountsReady = false
  receiptAccountState = { ...receiptAccountState, disabled: true, loading: true, error: '' }
  syncReceiptSave()
  try {
    const data = await deskRequest(target.origin, '/api/accounts', undefined, AbortSignal.timeout(15000))
    if (!same()) return
    if (!Array.isArray(data.accounts)) throw new Error('工作台未返回有效账号列表。')
    const { choices, selected } = receiptAccountChoices(data, draft.platform.id, draft.channel)
    receipt.elements.account.value = choices.includes(chosen) ? chosen : selected || (choices.length === 1 ? choices[0] : '')
    receiptAccountState = { choices, disabled: !choices.length, loading: false, error: choices.length ? '' : '当前平台没有可选账号。' }
    accountsReady = true
    tools.accountChanged()
  } catch (error) {
    if (!same()) return
    receipt.elements.account.value = ''
    receiptAccountState = { choices: [], disabled: true, loading: false, error: error.message }
  } finally { if (same()) syncReceiptSave() }
}

function render() {
  closeViewer()
  clearClipboardFeedback()
  find('empty').hidden = true
  find('draft').hidden = false
  const { work, platform, channel } = draft
  find('title').textContent = work.title
  find('title-editor').hidden = Boolean(draft.blocked || platform.id === 'stickers' || live.has(channel.status) ||
    channel.status === 'skipped' || channel.imageTaskId || channel.platformWorkId || channel.reportedWorkId ||
    channel.publishedAt || channel.submittedAt)
  titleInput.value = draft.materials.title || ''
  feedback('title-feedback', '')
  const editableCopy = !find('title-editor').hidden && Boolean(draft.copySource)
  find('copy-source-bar').hidden = !editableCopy
  find('copy-editor').hidden = true
  feedback('copy-feedback', '')
  if (editableCopy) {
    const cs = draft.copySource
    const badge = find('copy-source-badge')
    const baseLabel = cs.mode === 'dedicated' ? '本平台专属文案' : cs.mode === 'reused' ? `复用自 · ${cs.label}` : '仅作品标题'
    badge.textContent = draft.adapted ? `${baseLabel} · 已微调` : baseLabel
    badge.className = cs.mode === 'dedicated' ? 'is-dedicated' : cs.mode === 'fallback' ? 'is-fallback' : ''
    const sources = Array.isArray(draft.copySources) ? draft.copySources : []
    const options = [
      ...sources.filter(item => item.dedicated).map(item => [item.id, '本平台专属文案']),
      ...sources.filter(item => !item.dedicated).map(item => [item.id, item.label]),
      ...(!written(draft) ? [['__none__', '仅作品标题']] : []),
    ]
    copySourceSelect.replaceChildren(...options.map(([val, label]) => {
      const opt = document.createElement('option')
      opt.value = val
      opt.textContent = label
      return opt
    }))
    copySourceSelect.hidden = options.length <= 1
    const selectedVal = cs.mode === 'fallback' ? '__none__' : (cs.platform || current.platform)
    if (options.some(([val]) => val === selectedVal)) copySourceSelect.value = selectedVal
    const hasOwn = sources.some(item => item.dedicated)
    find('reset-copy').hidden = !(draft.adapted || (hasOwn && cs.mode !== 'dedicated') || (cs.mode === 'fallback' && sources.length > 0))
    copyBodyInput.value = draft.materials.body || ''
    copyTopicsInput.value = draft.materials.topics || ''
    find('topics-field').hidden = written(draft)
  }
  const manual = current.method === 'manual'
  const timed = Boolean(draft.scheduledAt)
  find('manual-account').checked = false
  find('platform').textContent = platform.name.replace(/\s*·.*$/, '')
  find('platform').dataset.platform = platform.id
  find('work-kind').textContent = platform.id === 'stickers' ? '' : kindNames[draft.contentType || 'video']
  const entry = pickerData?.works?.find(item => item.id === work.id)
  find('work-series').textContent = [work.series || entry?.series, episodeLabel(work.episode || entry?.episode)].filter(Boolean).join(' · ')
  find('work-time').textContent = channelTime(channel)
  find('timing').hidden = !timed
  find('timing').textContent = timed ? `北京时间 ${draft.scheduledAt.replace('T',' ')}` : ''
  document.querySelector('[data-step=video] b').textContent = written(draft) ? `原图 · ${draft.images.length} 张` : '上传成片'
  document.querySelector('[data-step=cover] b').textContent = written(draft) ? '平台声明' : '封面与平台声明'
  document.querySelector('[data-step=confirm] b').textContent = timed ? '人工确认预约' : '人工确认发布'
  document.querySelector('[data-step=schedule]').hidden = !timed
  find('receipt-heading').textContent = manual || current.pickedInPanel || draft.watchEnabled === false || watchSkipped(current.watch) ? '平台结果' : '后台回执核对'
  find('booked-option').hidden = find('booked-option').disabled = !timed
  const indexed = entry?.channels.find(item => item.id === current.platform)
  const state = pickerState(entry || work, {
    configured:indexed?.configured, ready:!draft.blocked, status:channel.status, materialError:draft.materialError,
  })
  const usePickerLabel = platform.id !== 'stickers' && ['ready', 'inactive', 'checking', 'error'].includes(state)
  find('status').textContent = usePickerLabel ? pickerStates[state][0] : channel.statusLabel
  find('status').dataset.tone = channelTone(state)
  find('account').textContent = [channel.account || channel.configuredAccount, channel.note].filter(Boolean).join(' · ')
  renderCopyPreview()
  find('assets').replaceChildren(...assetRows())
  find('assets-count').textContent = draft.assets.length ? String(draft.assets.length) : ''
  setInspectorTab('copy')
  resetSteps()
  syncButtons()
  receipt.querySelector('[type=submit]').textContent = manual ? '保存手动登记' : '保存回执'
  const isLive = live.has(channel.status)
  find('receipt').hidden = isLive || channel.status === 'skipped'
  if (draft.blocked) feedback('feedback', draft.blocked, 'error')
  const option = find('live-option')
  option.value = platform.id === 'stickers' ? 'listed' : 'published'
  option.textContent = platform.id === 'stickers' ? '已上架' : '已发布'
  receipt.reset()
  receipt.elements.account.value = ''
  tools.reset()
  receiptMode()
  accountsReady = false
  receiptAccountState = { choices: [], disabled: true, loading: true, error: '' }
  syncReceiptSave()
  receipt.elements.url.value = channel.url ?? ''
}

const panelOrigin = () => current?.origin || deskOrigin
const syncDeskLink = () => { find('desk-link').href = `${panelOrigin()}/#distribution` }
function safeOrigin(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return ''
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'https:' ? url.origin : ''
  } catch { return '' }
}

function setDisconnected(disconnected) {
  find('offline').hidden = !disconnected
  find('panel-nav').hidden = disconnected
  if (disconnected) {
    find('empty').hidden = find('picker').hidden = true
    find('connection-status').textContent = 'Creator Desk · ' + new URL(panelOrigin()).host
  }
}

find('reconnect').addEventListener('click', async () => {
  const button = find('reconnect')
  if (button.disabled) return
  button.disabled = find('try-demo').disabled = true
  button.textContent = '正在连接…'
  try {
    if (pickerOpen) await openPicker()
    else {
      await refreshPanel()
      // A deleted or otherwise stale saved work must not trap the panel offline.
      if (!find('offline').hidden && !draft && !pickerOpen) await openPicker()
    }
    if (!find('offline').hidden) find('connection-status').textContent = '连接失败，请确认工作台已启动。'
  } finally {
    button.disabled = find('try-demo').disabled = false
    button.textContent = '重新连接'
  }
})

// The simulation has its own data and DOM. Never pass a sample to a real publishing handler.
const demo = find('demo')
const examples = [
  { series:'城市漫步', art:'sunset', title:'落日把桥染成了橘色', body:'傍晚沿着河岸走，最后一班渡船从桥下穿过。等它靠岸，桥上的灯就亮了。' },
  { series:'周末出发', art:'hills', title:'清晨，穿过一片云海', body:'沿山脊走到第二个观景台，雾从山谷里慢慢升了起来。远处的树尖还露在云外。' },
]
const samplePlatforms = ['小红书','微信公众号','抖音']
function resetExample() {
  find('demo-back').textContent = '切换作品'
  find('demo-form').hidden = find('demo-receipt').hidden = true
  find('demo-input').value = find('demo-text').value = ''
  find('demo-post').textContent = find('demo-detail').textContent = ''
  find('demo-fill').hidden = false
}
function chooseExample(sample, index = 0) {
  resetExample()
  find('demo-choices').hidden = find('demo-heading').hidden = true
  find('demo-work').hidden = find('demo-back').hidden = false
  find('demo-art').className = 'landscape ' + sample.art
  find('demo-title').textContent = sample.title
  find('demo-body').textContent = sample.body + [' #旅行随拍','',' #在路上'][index]
  find('demo-material').textContent = ['图文 · 1 张图片','贴图 · 1 张图片','视频 · 15 秒'][index]
  for (const [i, button] of [...find('demo-platforms').children].entries()) {
    button.setAttribute('aria-pressed', String(i === index))
    button.onclick = () => chooseExample(sample, i)
  }
  demo.scrollTop = 0
}
for (const sample of examples) {
  const card = element('button', '', 'example-card')
  card.type = 'button'
  const art = element('span', '', 'landscape ' + sample.art)
  const meta = element('span')
  meta.append(element('small', sample.series), element('strong', sample.title))
  card.append(art, meta)
  card.onclick = () => chooseExample(sample)
  find('demo-list').append(card)
}
for (const name of samplePlatforms) {
  const button = element('button', name)
  button.type = 'button'
  find('demo-platforms').append(button)
}
function showSamples() {
  resetExample()
  find('demo-choices').hidden = find('demo-heading').hidden = false
  find('demo-work').hidden = find('demo-back').hidden = true
  demo.scrollTop = 0
}
function startDemo() {
  if (draft || picking || refreshing || pickerLoading || pendingAction || receiptSaving || demo.open) return
  showSamples()
  demo.showModal()
}
find('try-demo').onclick = startDemo
find('demo-exit').onclick = () => demo.close()
find('demo-back').onclick = showSamples
find('demo-fill').onclick = () => {
  find('demo-input').value = find('demo-title').textContent
  find('demo-text').value = find('demo-body').textContent
  find('demo-fill').hidden = true
  find('demo-form').hidden = false
  find('demo-result').disabled = false
  find('demo-form').scrollIntoView({block:'nearest'})
}
find('demo-form').oninput = () => {
  find('demo-result').disabled = !find('demo-input').value.trim() || !find('demo-text').value.trim()
}
find('demo-result').onclick = () => {
  const site = find('demo-platforms').querySelector('[aria-pressed=true]').textContent
  find('demo-post').textContent = find('demo-input').value.trim()
  find('demo-detail').textContent = site + ' · 示例账号 · 模拟已发布'
  find('demo-form').hidden = true
  find('demo-receipt').hidden = false
  find('demo-back').textContent = '重新体验'
  find('demo-receipt').scrollIntoView({block:'nearest'})
}
demo.addEventListener('close', showSamples)

function syncRefresh() {
  const button = find('panel-refresh')
  button.disabled = refreshing || pickerLoading || picking || pendingAction || receiptSaving || titleSaving || copySaving
  button.setAttribute('aria-busy', String(refreshing || pickerLoading))
}

function syncPickerToggle() {
  syncRefresh()
  const toggle = find('toggle-picker')
  const busy = pendingAction || receiptSaving || titleSaving || copySaving || picking
  toggle.disabled = busy
  toggle.hidden = pickerOpen && !draft
  find('picker-title').hidden = !toggle.hidden
  find('open-page').hidden = pickerOpen || !draft || Boolean(draft.blocked) || find('draft').hidden
  toggle.setAttribute('aria-expanded', String(pickerOpen))
  toggle.textContent = pickerOpen ? '返回当前' : (draft ? '切换作品' : '选择作品')
}

function setPickerOpen(next, { loadingDraft = false } = {}) {
  const changed = pickerOpen !== next
  if (changed && next) draftScrollTop = draft ? window.scrollY : 0
  pickerOpen = next
  find('picker').hidden = !pickerOpen
  find('draft').hidden = pickerOpen || !draft || loadingDraft
  if (pickerOpen) find('empty').hidden = true
  syncDeskLink()
  syncPickerToggle()
  if (changed) window.scrollTo(0, !pickerOpen && !loadingDraft ? draftScrollTop : 0)
}

async function bindTaskTab(task, tabId) {
  if (!task || task !== current || tabId == null || task.tabId === tabId) return task
  task.tabId = tabId
  task.freshTab = false
  const stored = { ...task }
  tabBindSelection = stored
  await chrome.storage.session.set({ [key]: stored })
  if (current === task && draft) syncButtons()
  return task
}

async function adoptActiveTab(task, site) {
  if (!task || task !== current || task.tabId != null || !site?.origin) return null
  const [tab] = await chrome.tabs.query({ windowId: task.windowId, active: true }).catch(() => [])
  if (!tab?.url || task !== current) return null
  if (safeOrigin(tab.url) !== site.origin) return null
  await bindTaskTab(task, tab.id)
  return tab.id
}

async function switchToTargetTab() {
  if (pickerOpen || !current || !draft || draft.blocked || find('draft').hidden) return
  const task = current
  const tab = task.tabId != null ? await chrome.tabs.update(task.tabId, { active: true }).catch(() => null) : null
  if (!tab) {
    const replacement = await chrome.tabs.create({ url: draft.platform.upload, windowId, active: true })
    await bindTaskTab(task, replacement.id)
  }
}

async function runAction(action, starting, usesTitle = false) {
  if (pendingAction || receiptSaving || titleSaving || copySaving || draft.blocked || (usesTitle && titleBlocksFill())) return
  pendingAction = true
  let finish
  actionFinished = new Promise(resolve => { finish = resolve })
  abortController = new AbortController()
  syncButtons()
  const task = current
  feedback('feedback', starting)
  try {
    const latest = await fetchDraft(task.origin, task.workId, task.platform, task)
    if (latest.blocked) throw new Error(latest.blocked)
    if (usesTitle && titleStats(task.platform, latest.materials.title || '').over) throw Error('发布标题超出字数限制。')
    if (latest.materialKey !== task.materialKey) throw new Error('发布素材已变更，请从工作台重新打开发布页。')
    if (current !== task || abortController.signal.aborted) return
    await action(task, latest, abortController.signal)
  } catch (error) {
    if (current === task) {
      const stopped = abortController.signal.aborted
      if (document.querySelector('#steps [data-step=video][data-state=active]')) {
        setStep('video', stopped ? 'warn' : 'error', stopped ? '已停止传输' : '传输中断')
      }
      feedback('feedback', stopped ? '已停止自动填写，请核对平台当前状态。' : error.message, 'error')
    }
  } finally {
    abortController = null
    pendingAction = false
    finish()
    if (draft) syncButtons()
  }
}

async function prepareManual(scheduleOnly) {
  if (!find('manual-account').checked || pendingAction || receiptSaving) return
  const selected = current
  const site = editorSite(draft)
  // Request optional origin access during the trusted side-panel click.
  const granted = allowCreatorPage(site).catch(error => error)
  const photo = selected.platform === 'wechat__image_set' && site.id === 'wechat' &&
    site.contentType === 'image_set' && !scheduleOnly && !tools.detected
    ? capturePhotoEditor(windowId, site, granted).catch(error => ({ error })) : null
  await runAction(async (task, details, signal) => {
    const denied = await granted
    if (denied) throw denied
    if (task !== selected || signal.aborted || !find('manual-account').checked) return
    if (!scheduleOnly && task.platform === 'wechat__image_set' && tools.detected) {
      throw Error('已读取这件图文的平台结果，请先核对回执，未重复上传。')
    }
    const pinned = await photo
    if (pinned?.error) throw pinned.error
    if (signal.aborted || current !== task || !find('manual-account').checked) return
    if (!pinned) await adoptActiveTab(task, site)
    const target = pinned ? { ...task, windowId, tabId:pinned.tabId } : task
    const tabId = await activeEditor(target, site)
    const report = text => { if (current === task) feedback('feedback', text) }
    if (!scheduleOnly) resetSteps()
    if (written(details)) {
      if (!scheduleOnly && task.platform === 'wechat__image_set') setStep('video', 'active', '核对原图')
      await runEditor(target, details, tabId, signal, report, scheduleOnly, count => {
        if (current === task) setStep('video', 'active', `已核对 ${count}/${details.images.length} 张`)
      }, pinned)
      if (pinned && current === task && !signal.aborted) await bindTaskTab(task, tabId)
      if (!scheduleOnly) {
        setStep('video','done',`${details.images.length} 张已核对`)
        setStep('copy','done','已回读')
      }
    } else {
      if (!scheduleOnly) {
        const videoSite = videoSiteForDraft(details)
        const documentId = await checkBlankVideoPage(tabId, videoSite, signal)
        if (await activeEditor(task, site) !== tabId) throw Error('发布页已切换，未上传。')
        signal.throwIfAborted()
        await reserveEditor(task, tabId)
        const result = await autoPreparePublish({ tabId, site:videoSite, draft:details,
          origin:task.origin, includeTopics:true, tryCover:true, signal, documentId,
          userInitiated:true, accountVerified:find('manual-account').checked,
          onStep:({step,state,text}) => { if (current === task && step !== 'confirm') setStep(step,state,text) } })
        if (!result.ok || result.warnings.some(w => w.includes('视频'))) throw Error('视频上传状态未确认。')
        uploaded.add(`${uploadKey(task)}/${tabId}/${task.materialKey}`)
      }
      if (!uploaded.has(`${uploadKey(task)}/${tabId}/${task.materialKey}`)) throw Error('本次尚未核对视频和文案。')
      await runEditor(task, details, tabId, signal, report, true)
    }
    if (current !== task || signal.aborted) return
    await tools.rememberEditor(task, tabId)
    if (!scheduleOnly) await tools.supplement(task, details, tabId, signal)
    if (details.scheduledAt) setStep('schedule','done',details.scheduledAt.replace('T',' ') + ' 已回读')
    setStep('confirm','ready','待确认')
    report('')
  }, '正在核对发布页…', !scheduleOnly)
}

async function reserveConfirmedVideo(task, site, tabId, signal) {
  try {
    const documentId = await checkBlankVideoPage(tabId, site, signal)
    if (current !== task || !find('manual-account').checked || await activeEditor(task,site) !== tabId) throw Error(`${site.name}投稿页已切换，未上传。`)
    signal.throwIfAborted()
    await reserveEditor(task, tabId)
    return documentId
  } catch (error) { setStep('video','error',error.message); throw error }
}

async function runAutoFill({ fromAutoStart = false } = {}) {
  if (!current || !draft || titleBlocksFill()) return
  if (current?.method === 'manual') return fromAutoStart ? undefined : prepareManual(false)
  const site = adaptable[draft?.platform?.id]
  if (!site || draft.blocked) return
  const selection = current
  const wechat = site.id === 'wechat'
  const confirmedVideo = ['bilibili','youtube','zhihu'].includes(site.id)
  if ((wechat || confirmedVideo) && (fromAutoStart || !find('manual-account').checked)) return
  const permission = !fromAutoStart && allowCreatorPage(site).catch(error => error)
  if (fromAutoStart && !await hasCreatorPermission(site)) {
    feedback('feedback', `首次在${site.name}自动填写需授予页面权限，请点击「一键自动填好」。`)
    return
  }
  if (current !== selection) return
  await runAction(async (task, details, signal) => {
    resetSteps()
    if (!fromAutoStart) {
      const denied = await permission
      if (denied) throw denied
      if (current !== task) return
      await adoptActiveTab(task, site)
      if (!wechat && !confirmedVideo) await switchToTargetTab()
    }
    if (signal.aborted) return
    const prepared = current
    let documentId
    const tabId = wechat || confirmedVideo ? await activeEditor(prepared,site) : prepared.tabId
    if (tabId == null) throw Error(`请先打开或切到${site.name}发布页。`)
    if (confirmedVideo) documentId = await reserveConfirmedVideo(prepared, site, tabId, signal)
    if (wechat) {
      const [frame] = await chrome.scripting.executeScript({target:{tabId},func:inspectCreatorPage,args:[site]})
      documentId = frame?.documentId
      const page = frame?.result
      if (!documentId || !page?.onUploadPath || page.loginRequired || !page.hasVideoInput || page.hasVideoSelected) throw Error('请进入本次公众号的空白视频编辑页，核对已有素材。')
      signal.throwIfAborted()
      await reserveEditor(prepared, tabId)
    }
    const result = await autoPreparePublish({
      tabId,
      site, documentId, fromAutoStart, userInitiated:!fromAutoStart, accountVerified:find('manual-account').checked,
      draft: details,
      origin: task.origin,
      includeTopics: find('opt-topics').checked,
      tryCover: find('opt-cover').checked,
      signal,
      onStep: ({ step, state, text }) => {
        if (current === task) setStep(step, state, text)
      },
    })
    uploaded.add(uploadKey(prepared))
    await tools.rememberEditor(prepared, tabId)
    await tools.supplement(prepared, details, tabId, signal)
    if (current === task) {
      const msg = result.warnings.length
        ? `${result.warnings.join('；')}`
        : '请核对封面、发布设置和声明。'
      feedback('feedback', msg, 'good')
    }
  }, `正在自动准备 ${site.name} 发布页…`, true)
}

function showWatch(watch) {
  if (watchSkipped(watch)) watch = null
  feedback('watch-feedback', watch ? `上次登记：${watch.message}` : '', watch?.watching ? '' : 'error')
}

async function resumeWatch(selection, details, seq) {
  if (selection.method === 'manual' || selection.pickedInPanel || selection.tabId == null) return
  if (selection.watch || details.blocked) {
    showWatch(details.blocked ? null : selection.watch)
    return
  }
  if (details.watchEnabled === false) return
  // A pre-1.2 selection has no watch result. Remember its one attempt across panel opens.
  const key = `publish-watch:${JSON.stringify([windowId, selection.tabId, selection.origin, selection.workId, selection.platform])}`
  try {
    const watch = await navigator.locks.request(key, async () => {
      const cached = (await chrome.storage.session.get(key))[key]
      if (cached) return cached
      const tab = await chrome.tabs.get(selection.tabId).catch(() => null)
      if (seq !== loading || !tab) return null
      // Closing the panel mid-request must not create another watch on the next open.
      await chrome.storage.session.set({ [key]: { watching: false, message: '请在 Agent 队列查看登记结果。' } })
      const result = await registerPublishWatch(selection.origin, selection)
      await chrome.storage.session.set({ [key]: result })
      return result
    })
    if (seq === loading) showWatch(watch)
  } catch (error) {
    if (seq === loading) feedback('watch-feedback', `无法读取核对登记结果。${error.message}`, 'error')
  }
}

async function claimFreshTab(selection, seq) {
  if (!selection.freshTab) return false
  const key = `publish-prepared:${selection.tabId}`
  return navigator.locks.request(key, async () => {
    if ((await chrome.storage.session.get(key))[key] || seq !== loading) return false
    await chrome.storage.session.set({ [key]: true })
    return true
  })
}

async function load(selection) {
  if (tabBindSelection && sameSelection(tabBindSelection, selection) && sameSelection(current, selection)) {
    tabBindSelection = null
    syncButtons()
    return
  }
  tabBindSelection = null
  closeViewer()
  const seq = ++loading
  ++pickerRequest
  pickerLoading = false
  setDisconnected(false)
  if (!selection) {
    abortController?.abort()
    current = draft = null
    accountRequest++
    accountsReady = false
    syncReceiptSave()
    find('draft').hidden = true
    find('empty').hidden = true
    void openPicker({ resetOverride: true })
    return
  }
  const refreshed = sameSelection(titleRefresh?.selection, selection) ? titleRefresh.next : null
  titleRefresh = null
  if (!refreshed && !pendingAction && sameSelection(current, selection) && draft) {
    current = selection
    if (selection.watch) showWatch(selection.watch)
    setPickerOpen(false)
    syncButtons()
    return
  }
  abortController?.abort()
  accountRequest++
  accountsReady = false
  syncReceiptSave()
  setPickerOpen(false, { loadingDraft: true })
  find('empty').hidden = false
  find('empty').textContent = '正在读取发布素材…'
  try {
    const details = refreshed ?? await fetchDraft(selection.origin, selection.workId, selection.platform, selection)
    if (seq !== loading) return
    current = selection
    draft = details
    syncDeskLink()
    feedback('feedback', '')
    feedback('receipt-feedback', '')
    feedback('watch-feedback', '')
    render()
    void loadReceiptAccounts()
    if (refreshed) {
      if (selection.watch) showWatch(selection.watch)
      return
    }
    void resumeWatch(selection, details, seq)

    await actionFinished
    if (seq !== loading) return
    if (await claimFreshTab(selection, seq) && seq === loading && find('auto-start').checked && adaptable[details.platform.id] && !details.blocked) {
      await runAutoFill({ fromAutoStart: true })
    }
  } catch (error) {
    if (seq !== loading) return
    current = draft = null
    find('empty').textContent = error.message
    if (error.code === 'DESK_UNREACHABLE') setDisconnected(true)
    syncPickerToggle()
  }
}

const episodeLabel = value => !value ? '' : (/期$/.test(value) ? value : `第 ${value} 期`)
const normalizeSearch = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/(?<!\d)0+(\d+)期/g, '$1期')
function matchesPickerWork(work, query) {
  if (!query) return true
  const haystack = [work.series, episodeLabel(work.episode), work.title, work.topic || '', work.episode || ''].join(' ')
  return normalizeSearch(haystack).includes(normalizeSearch(query))
}

function pickerBasePlatforms() {
  const seen = new Set()
  const list = []
  for (const item of pickerData?.platforms ?? []) {
    if (!item?.basePlatform || seen.has(item.basePlatform)) continue
    seen.add(item.basePlatform)
    const label = shortBaseNames[item.basePlatform] ? item.name.replace(/·.*$/, '').trim() : item.name
    list.push({ id: item.basePlatform, name: label })
  }
  return list
}

function syncPickerSelects() {
  const platformSelect = find('picker-platform')
  const bases = pickerBasePlatforms()
  const platformOptions = [['all', '全部平台'], ...bases.map(item => [item.id, item.name])]
  platformSelect.replaceChildren(...platformOptions.map(([value, label]) => {
    const opt = document.createElement('option')
    opt.value = value
    opt.textContent = label
    return opt
  }))
  if (!platformOptions.some(([value]) => value === pickerPlatform)) pickerPlatform = 'all'
  platformSelect.value = pickerPlatform

  const seriesSelect = find('picker-series')
  const seriesOptions = [['', '全部系列'], ...(pickerData?.series ?? []).map(name => [name, name])]
  seriesSelect.replaceChildren(...seriesOptions.map(([value, label]) => {
    const opt = document.createElement('option')
    opt.value = value
    opt.textContent = label
    return opt
  }))
  if (!seriesOptions.some(([value]) => value === pickerSeries)) pickerSeries = ''
  seriesSelect.value = pickerSeries
}

function channelTone(state) {
  if (live.has(state)) return 'is-live'
  if (state === 'booked' || state === 'planned') return 'is-booked'
  if (['queued', 'review', 'uploaded', 'approved'].includes(state)) return 'is-queued'
  if (state === 'ready' || state === 'error') return 'is-' + state
  return ''
}

const pickerStates = {
  ready: ['待发布', 'ready'],
  planned: ['已排期', 'clock'],
  booked: ['已预约', 'clock'],
  queued: ['待审核', 'clock'],
  review: ['审核中', 'clock'],
  uploaded: ['已上传 · 待核实', 'clock'],
  approved: ['审核通过 · 待上架', 'clock'],
  published: ['已发布', 'done'],
  listed: ['已上架', 'done'],
  error: ['素材异常', 'error'],
  checking: ['待审核交付', 'pending'],
  inactive: ['未配置', 'pending'],
  pending: ['待准备', 'pending'],
  skipped: ['已跳过', 'pending'],
  multiple: ['多平台', 'ready'],
}

function pickerState(work, channel) {
  // A missing local file cannot undo a platform receipt.
  if (channel.status === 'planned' && channel.materialError) return 'error'
  if (Object.hasOwn(pickerStates, channel.status) && channel.status !== 'pending') return channel.status
  if (channel.materialError) return 'error'
  if (work.deliveryStage === 'review') return 'checking'
  if (channel.configured === false) return 'inactive'
  return channel.status === 'prepared' && channel.ready ? 'ready' : 'pending'
}

function channelTime(channel) {
  const at = live.has(channel.status) ? channel.publishedAt :
    ['planned', 'booked'].includes(channel.status) ? channel.scheduledAt : ''
  return at ? at.slice(5, 16).replace('-', '/').replace('T', ' ') : ''
}

function pickerMark(name) {
  return find('picker-marks').content.querySelector(`[data-mark="${name}"]`).cloneNode(true)
}

function supportedKinds() {
  return new Set((pickerData?.platforms ?? [])
    .filter(p => pickerPlatform === 'all' || p.basePlatform === pickerPlatform)
    .map(p => p.contentType || 'video'))
}

function syncPickerContext(detected) {
  const previous = pickerPlatform
  const bases = pickerBasePlatforms()
  if (!platformOverridden && bases.some(item => item.id === detected?.basePlatform)) {
    pickerPlatform = detected.basePlatform
  }
  const supported = supportedKinds()
  const preferred = detected?.basePlatform === pickerPlatform && detected.preferredContentType
  if (!kindOverridden) {
    if (preferred && supported.has(preferred)) pickerKind = preferred
    else if (!pickerKind || !supported.has(pickerKind) || previous !== pickerPlatform) {
      pickerKind = supported.has('video') ? 'video' : [...supported][0] || 'video'
    }
  }
  find('picker-platform').value = pickerPlatform
}

function renderPickerMeta() {
  const supported = supportedKinds()
  for (const button of find('picker-kinds').children) {
    const selected = button.dataset.kind === pickerKind
    button.disabled = !supported.has(button.dataset.kind)
    button.hidden = !selected && button.disabled
    button.setAttribute('aria-pressed', String(selected))
  }
  find('picker-scope-pending').setAttribute('aria-pressed', String(pickerScope === 'pending'))
  find('picker-scope-all').setAttribute('aria-pressed', String(pickerScope === 'all'))
  syncRefresh()
}

function pickerChannels(work) {
  const matches = new Map()
  for (const channel of work.channels ?? []) {
    if (pickerPlatform !== 'all' && channel.basePlatform !== pickerPlatform) continue
    if ((channel.contentType || 'video') !== pickerKind) continue
    // Older WeChat entries may have the legacy channel and a second,
    // unconfigured image-set entry. Keep the actual configured record.
    const prev = matches.get(channel.basePlatform)
    if (!prev || (!prev.configured && channel.configured)) matches.set(channel.basePlatform, channel)
  }
  return [...matches.values()].filter(channel => {
    if (pickerScope === 'all') return true
    return channel.ready && ['ready', 'planned'].includes(pickerState(work, channel))
  })
}

function pickerChannelButton(work, channel) {
  const button = element('button', '', 'picker-channel')
  button.type = 'button'
  button.disabled = picking
  button.dataset.workId = work.id
  button.dataset.channelId = channel.id
  button.dataset.basePlatform = channel.basePlatform
  button.dataset.state = pickerState(work, channel)
  if (current?.workId === work.id && current.platform === channel.id) button.setAttribute('aria-current', 'true')
  const platform = shortBaseNames[channel.basePlatform] || channel.basePlatform
  button.setAttribute('aria-label', [work.series, episodeLabel(work.episode), work.title, platform,
    kindNames[pickerKind], pickerStates[button.dataset.state][0], channelTime(channel)].filter(Boolean).join(' '))
  button.onclick = () => void pickWorkChannel(work, channel)
  return button
}

function pickerCard(work, singlePlatform) {
  const card = element('article', '', 'picker-card')
  if (current?.workId === work.id && work.channels.some(c => c.id === current.platform)) card.classList.add('is-current')
  if (work.coverHref) {
    const cover = { url:panelOrigin() + work.coverHref, title:work.title }
    card.append(previewButton([cover], 0, '预览封面 · ' + work.title, 'picker-thumb'))
  } else {
    card.append(element('div', (work.series || work.title || '作').slice(0, 1), 'picker-thumb-fallback'))
  }
  const channels = work.channels
  const multiple = !singlePlatform && channels.length > 1
  const main = multiple ? element('button', '', 'picker-expand') : pickerChannelButton(work, channels[0])
  main.type = 'button'
  main.classList.add('picker-text')
  const meta = element('span', '', 'picker-meta')
  const byline = [!singlePlatform && !multiple && shortBaseNames[channels[0].basePlatform],
    !pickerSeries && work.series, episodeLabel(work.episode)].filter(Boolean).join(' · ')
  if (byline) meta.append(element('span', byline))
  if (!multiple) {
    const at = channelTime(channels[0])
    if (at) meta.append(element('time', at))
    if (channels[0].materialError && main.dataset.state !== 'error') meta.append(element('span', '素材异常', 'error'))
  }
  if (meta.childElementCount) main.append(meta)
  main.append(element('span', work.title, 'picker-title'))
  card.append(main)
  if (!multiple) return card

  const targets = element('div', '', 'picker-targets')
  const ordered = [...channels].sort((a, b) => Number(Boolean(b.configured)) - Number(Boolean(a.configured)))
  for (const channel of ordered) {
    const button = pickerChannelButton(work, channel)
    const [caption, mark] = pickerStates[button.dataset.state]
    button.append(pickerMark(mark), shortBaseNames[channel.basePlatform] || channel.basePlatform,
      element('span', caption))
    const at = channelTime(channel)
    if (at) button.append(element('time', at))
    targets.append(button)
  }
  const expand = () => {
    if (expandedWorks.has(work.id)) expandedWorks.delete(work.id)
    else expandedWorks.add(work.id)
    update()
  }
  const arrow = pickerMark('arrow')
  main.append(arrow)
  main.onclick = expand
  function update() {
    const expanded = expandedWorks.has(work.id)
    main.setAttribute('aria-expanded', String(expanded))
    targets.hidden = !expanded
  }
  update()
  card.append(targets)
  return card
}

function pickerGroup(state, works, singlePlatform) {
  const section = element('section', '', 'picker-group')
  section.dataset.state = state
  const [caption, mark] = pickerStates[state]
  const head = element('button', '', 'group-head')
  head.type = 'button'
  head.append(pickerMark(mark), caption, element('span', String(works.length)), pickerMark('arrow'))
  const block = element('div', '', 'surface-card picker-block')
  block.id = 'list-' + state
  head.setAttribute('aria-controls', block.id)
  function fold(closed) {
    block.hidden = closed
    head.setAttribute('aria-expanded', String(!closed))
  }
  fold(closedGroups.has(state))
  head.onclick = () => {
    if (block.hidden) closedGroups.delete(state)
    else closedGroups.add(state)
    fold(!block.hidden)
  }
  block.append(...works.map(work => pickerCard(work, singlePlatform)))
  section.append(head, block)
  return section
}

function renderPickerList() {
  renderPickerMeta()
  const container = find('picker-list')
  const countNode = find('picker-count')
  if (!pickerData) {
    countNode.textContent = ''
    container.replaceChildren()
    if (pickerLoading) container.append(element('div', '正在读取作品列表…', 'picker-empty'))
    return
  }
  const singlePlatform = pickerPlatform !== 'all'
  const query = pickerQuery.trim()
  const filtered = []
  for (const work of pickerData.works ?? []) {
    if (pickerSeries && work.series !== pickerSeries) continue
    if (!matchesPickerWork(work, query)) continue
    const channels = pickerChannels(work)
    if (channels.length) filtered.push({ ...work, channels })
  }
  countNode.textContent = `${filtered.length} 件`
  if (!filtered.length) {
    const box = element('div', '', 'picker-empty')
    const hasWorks = pickerData.works?.length
    const unsupported = hasWorks && !supportedKinds().has(pickerKind)
    const message = !hasWorks ? '暂无作品' : unsupported ? '当前平台不支持' + kindNames[pickerKind] :
      query ? '没有匹配的作品' : pickerScope === 'pending' ? '暂无待发布的' + kindNames[pickerKind] :
      '暂无' + kindNames[pickerKind] + '作品'
    box.append(element('span', message))
    if (!draft && !hasWorks) {
      const tryDemo = element('button', '体验演示')
      tryDemo.type = 'button'
      tryDemo.onclick = startDemo
      box.append(tryDemo)
    } else if (hasWorks && !unsupported && pickerScope === 'pending') {
      const showAll = element('button', '查看全部作品')
      showAll.type = 'button'
      showAll.onclick = () => find('picker-scope-all').click()
      box.append(showAll)
    }
    container.replaceChildren(box)
    return
  }
  const groups = new Map()
  for (const work of orderPublishWorks(filtered)) {
    const state = work.channels.length > 1 ? 'multiple' : pickerState(work, work.channels[0])
    if (!groups.has(state)) groups.set(state, [])
    groups.get(state).push(work)
  }
  const blocks = []
  for (const key of Object.keys(pickerStates)) {
    if (groups.has(key)) blocks.push(pickerGroup(key, groups.get(key), singlePlatform))
  }
  container.replaceChildren(...blocks)
}

async function detectActiveTabPlatform() {
  const [tab] = await chrome.tabs.query({ windowId, active: true }).catch(() => [])
  return detectPlatformFromUrl(tab?.url, pickerData?.platforms)
}

async function refreshDetectedTab() {
  if (!pickerOpen || viewer.open || picking || pickerLoading) return
  const request = pickerRequest
  const next = await detectActiveTabPlatform()
  if (!pickerOpen || viewer.open || picking || request !== pickerRequest || !next) return
  const previous = [pickerPlatform, pickerKind]
  syncPickerContext(next)
  if (pickerPlatform !== previous[0] || pickerKind !== previous[1]) filterPicker()
}

async function openPicker({ resetOverride = false, forceFetch = true } = {}) {
  if (pendingAction || receiptSaving || titleSaving || copySaving || picking) return
  if (resetOverride) {
    platformOverridden = kindOverridden = false
    if (draft) {
      pickerPlatform = draft.platform.id
      pickerKind = draft.contentType || 'video'
    }
  }
  if (find('offline').hidden) setPickerOpen(true)
  else pickerOpen = true
  feedback('picker-error', '')
  const req = ++pickerRequest
  if (forceFetch || !pickerData) {
    pickerLoading = true
    renderPickerList()
    try {
      const data = await fetchPublishWorks(panelOrigin(), AbortSignal.timeout(15000))
      if (req !== pickerRequest) return
      pickerData = data
      setDisconnected(false)
      if (pickerOpen) setPickerOpen(true)
    } catch (error) {
      if (req !== pickerRequest) return
      if (!draft && pickerOpen && error.code === 'DESK_UNREACHABLE') {
        setDisconnected(true)
        return
      }
      setDisconnected(false)
      if (pickerOpen) setPickerOpen(true)
      feedback('picker-error', error.message || '无法读取作品列表。', 'error')
      pickerLoading = false
      renderPickerList()
      return
    } finally {
      if (req === pickerRequest) {
        pickerLoading = false
        syncRefresh()
      }
    }
  }
  if (req !== pickerRequest || !pickerOpen) return
  const detected = await detectActiveTabPlatform()
  if (req !== pickerRequest || !pickerOpen) return
  syncPickerSelects()
  syncPickerContext(detected)
  renderPickerList()
}

async function pickWorkChannel(work, channel) {
  if (picking || pendingAction || receiptSaving || titleSaving || copySaving) return
  const origin = panelOrigin()
  picking = true
  feedback('picker-error', '')
  syncPickerToggle()
  renderPickerList()
  try {
    if (current && draft && current.workId === work.id && current.platform === channel.id && current.origin === origin) {
      const task = current
      const uploadOrigin = safeOrigin(draft.platform?.upload)
      if (task.tabId == null) {
        if (uploadOrigin) await adoptActiveTab(task, { origin: uploadOrigin })
      } else if (channel.id === 'wechat__image_set' && await photoEditorGone(task, editorSite(draft))) {
        // Rebind only on explicit re-selection, keeping edits and the existing receipt.
        const [tab] = await chrome.tabs.query({ windowId, active: true })
        if (current !== task) return
        if (uploadOrigin && safeOrigin(tab?.url) === uploadOrigin) {
          find('manual-account').checked = false
          resetSteps()
          feedback('feedback', '')
          await bindTaskTab(task, tab.id)
        }
      }
      if (current === task) setPickerOpen(false)
      return
    }
    if (hasPanelEdits({ switching: true }) && !window.confirm('切换作品或渠道会丢弃未保存的修改或平台结果，继续切换？')) return
    const isWrittenChannel = channel.contentType === 'image_set' || channel.contentType === 'article'
    const wantManual = isWrittenChannel && !channel.blocked && !channel.materialError && !channel.hasActiveTask
    let details
    let manualMode = false
    if (wantManual) {
      try {
        details = await fetchDraft(origin, work.id, channel.id, { method: 'manual' })
        manualMode = details.method === 'manual'
      } catch (error) {
        if (error.status !== 409) throw error
        details = await fetchDraft(origin, work.id, channel.id)
      }
    } else {
      details = await fetchDraft(origin, work.id, channel.id)
    }
    if (details.work?.id !== work.id || details.platform?.id !== channel.basePlatform ||
        (details.contentType || 'video') !== (channel.contentType || 'video') ||
        (details.channelId && details.channelId !== channel.id)) {
      throw Error('作品、平台或类型已变化，请刷新作品列表。')
    }
    const uploadOrigin = safeOrigin(details.platform?.upload)
    const managerOrigin = details.platform?.id === 'zhihu' && details.contentType === 'article' ? 'https://www.zhihu.com' : uploadOrigin
    const [activeTab] = await chrome.tabs.query({ windowId, active: true }).catch(() => [])
    const activeOrigin = safeOrigin(activeTab?.url)
    const tabId = activeOrigin && (activeOrigin === uploadOrigin || (Boolean(details.blocked) && activeOrigin === managerOrigin))
      ? activeTab.id : null
    const selection = {
      ...(manualMode ? { method: 'manual', scheduledAt: '' } : {}),
      ...(details.sourceMaterialKey ? { sourceMaterialKey: details.sourceMaterialKey } : {}),
      startedAt: Date.now(),
      windowId,
      workId: work.id,
      platform: channel.id,
      origin,
      materialKey: details.materialKey || '',
      tabId,
      freshTab: false,
      pickedInPanel: true,
      watch: null,
    }
    titleRefresh = { selection, next: details }
    await chrome.storage.session.set({ [key]: selection })
    if (titleRefresh && sameSelection(titleRefresh.selection, selection)) await load(selection)
  } catch (error) {
    feedback('picker-error', error.message || '读取作品失败。', 'error')
  } finally {
    picking = false
    if (pickerOpen) {
      syncPickerToggle()
      renderPickerList()
    } else if (draft) {
      syncButtons()
    } else {
      syncPickerToggle()
    }
  }
}

find('toggle-picker').addEventListener('click', () => {
  if (pickerOpen) {
    if (draft) setPickerOpen(false)
  } else {
    void openPicker({ resetOverride: true })
  }
})
function hasPanelEdits({ switching = false } = {}) {
  if (!draft) return false
  if (titleChanged() || copyChanged()) return true
  if (find('receipt').hidden) return false
  // Reading back an unchanged booking does not create another receipt.
  const sameBooking = switching && draft.channel.status === 'booked' && tools.detected?.status === 'booked' &&
    draft.channel.scheduledAt && draft.channel.scheduledAt === tools.detected.scheduledAt
  return sameBooking ? tools.receiptEdited : tools.hasEdits
}

async function refreshPanel() {
  if (find('panel-refresh').disabled || tools.readingResult) return
  const seq = loading
  const task = current
  const original = draft
  const stillCurrent = () => loading === seq && current === task && draft === original &&
    !pendingAction && !receiptSaving && !titleSaving && !copySaving && !picking && !tools.readingResult
  refreshing = true
  syncRefresh()
  feedback('refresh-error', '')
  try {
    const version = await localUpdateVersion().catch(() => null)
    if (!stillCurrent()) return
    if (version) {
      const panels = await chrome.runtime.getContexts({documentUrls:[chrome.runtime.getURL('panel.html')]})
      if (!stillCurrent()) return
      if (panels.length === 1 && window.confirm(`已检测到发布助手 ${version}，现在重新加载扩展？\n侧栏会关闭，未保存的内容会丢失。平台页面将保留。`)) {
        chrome.runtime.reload()
        return
      }
      if (panels.length > 1) feedback('refresh-error', '其他窗口也打开了发布助手。关闭其他侧栏后可加载新版。', 'error')
    }
    if (pickerOpen) return await openPicker()
    const stored = (await chrome.storage.session.get(key))[key]
    if (!stillCurrent() || pickerOpen) return
    if (!stored) return await openPicker()
    // Request the current materials, not the old frozen key. A refresh never auto-fills.
    const next = await fetchDraft(stored.origin, stored.workId, stored.platform, {method:stored.method, scheduledAt:stored.scheduledAt})
    const latest = (await chrome.storage.session.get(key))[key]
    if (!stillCurrent() || pickerOpen || !sameSelection(latest, stored)) return
    if (next.work?.id !== stored.workId || (next.channelId || next.platform?.id) !== stored.platform ||
        (stored.method === 'manual' && (next.method !== 'manual' || (next.scheduledAt || '') !== (stored.scheduledAt || '')))) {
      throw Error('作品、平台或定时信息不匹配，已保留当前内容。')
    }
    if (hasPanelEdits() && !window.confirm('刷新会丢弃侧栏中未保存的修改或平台结果，继续刷新？')) return
    const selection = { ...latest, materialKey:next.materialKey || '', freshTab:false }
    if (next.sourceMaterialKey) selection.sourceMaterialKey = next.sourceMaterialKey
    else delete selection.sourceMaterialKey
    titleRefresh = { selection, next }
    try {
      await chrome.storage.session.set({ [key]:selection })
      if (titleRefresh?.next === next && stillCurrent()) await load(selection)
    } finally {
      if (titleRefresh?.next === next) titleRefresh = null
    }
  } catch (error) {
    if (stillCurrent() && find('offline').hidden) feedback('refresh-error', error.message || '刷新失败，已保留当前内容。', 'error')
  } finally {
    refreshing = false
    syncRefresh()
  }
}
find('panel-refresh').addEventListener('click', refreshPanel)
function filterPicker() {
  closedGroups.clear()
  expandedWorks.clear()
  renderPickerList()
  window.scrollTo(0, 0)
}

function toggleSearch(show) {
  const search = find('picker-search')
  find('find-work').setAttribute('aria-expanded', String(show))
  find('search-bar').hidden = !show
  if (show) return search.focus()
  pickerQuery = search.value = ''
  filterPicker()
  find('find-work').focus()
}

find('find-work').onclick = () => toggleSearch(find('search-bar').hidden)
find('picker-search').addEventListener('input', event => {
  pickerQuery = event.target.value
  filterPicker()
})
find('picker-platform').addEventListener('change', event => {
  pickerPlatform = event.target.value
  platformOverridden = true
  filterPicker()
})
find('picker-series').addEventListener('change', event => {
  pickerSeries = event.target.value
  filterPicker()
})
for (const button of find('picker-kinds').children) {
  button.onclick = () => {
    kindOverridden = true
    pickerKind = button.dataset.kind
    filterPicker()
  }
}
for (const scope of ['all', 'pending']) {
  find('picker-scope-' + scope).onclick = () => {
    pickerScope = scope
    filterPicker()
  }
}
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !pickerOpen || picking || viewer.open || demo.open || event.isComposing) return
  if (document.activeElement === find('picker-search')) {
    event.preventDefault()
    toggleSearch(false)
  } else if (draft) setPickerOpen(false)
})

find('open-page').addEventListener('click', switchToTargetTab)
for (const [id, name] of [['inspector-tab-copy', 'copy'], ['inspector-tab-assets', 'assets']]) {
  find(id).addEventListener('click', () => setInspectorTab(name))
  find(id).addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'copy' : event.key === 'End' ? 'assets' : (name === 'copy' ? 'assets' : 'copy')
    setInspectorTab(next)
    find(next === 'copy' ? 'inspector-tab-copy' : 'inspector-tab-assets').focus()
  })
}
find('manual-account').addEventListener('change', () => {
  if (!find('manual-account').checked && current?.platform === 'wechat__image_set') abortController?.abort()
  syncButtons()
})
find('extra-only').addEventListener('click', () => {
  const site = editorSite(draft)
  const granted = allowCreatorPage(site).catch(error => error)
  runAction(async (task, details, signal) => {
    const denied = await granted
    if (denied) throw denied
    await adoptActiveTab(task, site)
    await tools.supplement(task, details, await activeEditor(task, site), signal, true)
    if (task === current) feedback('feedback', '')
  }, '正在核对发布设置…')
})
find('schedule-only').addEventListener('click', () => prepareManual(true))
find('auto-fill-all').addEventListener('click', () => runAutoFill({ fromAutoStart: false }))
find('cancel-auto').addEventListener('click', () => abortController?.abort())

find('auto-start').addEventListener('change', () => {
  chrome.storage.local.set({ [AUTO_PREF_KEY]: find('auto-start').checked }).catch(() => {})
})

find('autofill').addEventListener('click', () => {
  const site = videoSiteForDraft(draft)
  if (!site) return
  const granted = allowCreatorPage(site).catch(error => error)
  runAction(async (task, details) => {
    const denied = await granted
    if (denied) throw denied
    await adoptActiveTab(task, site)
    if (task.tabId == null) throw Error(`请先打开或切到${site.name}发布页。`)
    if (['bilibili','youtube','zhihu'].includes(site.id) && await activeEditor(task,site) !== task.tabId) throw Error(`请切回本次 ${site.name}投稿页。`)
    const results = await chrome.scripting.executeScript({
      target: { tabId: task.tabId },
      func: fillCreatorPage,
      args: [site, details.materials, { copyOnly:true, includeTopics: find('opt-topics').checked }],
    })
    if (!results[0]?.result?.ok) throw new Error(results[0]?.result?.error ?? '发布表单暂时不可用。')
    setStep('copy', 'done', '标题与正文已填入并回读一致')
    if (current === task) feedback('feedback', '文案已填入并回读一致，请在平台核对。', 'good')
  }, '正在填写发布文案…', true)
})

find('upload').addEventListener('click', () => {
  const site = videoSiteForDraft(draft)
  if (!site) return
  const granted = allowCreatorPage(site).catch(error => error)
  runAction(async (task, details, signal) => {
    const video = details.assets.find(asset => /\.mp4$/i.test(asset.path))
    const denied = await granted
    if (denied) throw denied
    await adoptActiveTab(task, site)
    if (task.tabId == null) throw Error(`请先打开或切到${site.name}发布页。`)
    const options = ['bilibili','youtube','zhihu'].includes(site.id) ? {userInitiated:true, accountVerified:find('manual-account').checked,
      documentId:await reserveConfirmedVideo(task, site, task.tabId, signal)} : {}
    const result = await uploadCreatorVideo(task.tabId, site, video, `${task.origin}${video.href}`, (...progress) => {
      if (current === task) {
        setStep('video', 'active', videoProgress(...progress))
        feedback('feedback', videoProgress(...progress))
      }
    }, signal, options)
    if (site.id === 'zhihu' && !result?.ok) throw Error('知乎视频状态已变化，未重复上传。')
    if (site.id === 'youtube' && !result?.ok) throw Error('YouTube 视频状态已变化，未重复上传。')
    if (site.id === 'bilibili' && !result?.ok) throw Error('B站已有素材，未重复上传。')
    if (site.id === 'channels' && !result?.ok) throw Error('视频号已有素材或正在上传，未重复上传。')
    uploaded.add(uploadKey(task))
    if (current !== task) return
    setStep('video', 'done', '成片已交给发布页上传')
    feedback('feedback', '成片已交给平台，请查看上传进度。', 'good')
  }, '正在准备成片…', true)
})

find('upload-cover').addEventListener('click', () => {
  const site = videoSiteForDraft(draft)
  if (!site) return
  const granted = allowCreatorPage(site).catch(error => error)
  runAction(async (task, details, signal) => {
    const cover = pickCoverAsset(details.assets, site)
    const denied = await granted
    if (denied) throw denied
    await adoptActiveTab(task, site)
    if (task.tabId == null) throw Error(`请先打开或切到${site.name}发布页。`)
    const res = await uploadCreatorFile(task.tabId, site, cover, `${task.origin}${cover.href}`, { kind: 'cover', signal, userInitiated:true, accountVerified:find('manual-account').checked })
    if (res.skipped) {
      setStep('cover', 'warn', res.reason)
      feedback('feedback', res.reason)
    } else {
      setStep('cover', 'done', `已传入「${cover.title}」，请在页面核对裁切`)
      feedback('feedback', `已传入封面「${cover.title}」，请在平台页面确认构图。`, 'good')
    }
  }, '正在传递封面…')
})

function receiptMode() {
  const at = draft.scheduledAt || tools.detected?.scheduledAt || ''
  find('booked-option').hidden = find('booked-option').disabled = !at
  const booked = receipt.elements.status.value === 'booked'
  receipt.elements.scheduledAt.value = booked ? at : ''
  receipt.elements.scheduledAt.closest('label').hidden = !booked
  receipt.querySelector('[type=submit]').textContent = booked || current.method === 'manual' ? '保存手动登记' : '保存回执'
  for (const name of ['submittedAt','url']) {
    const field = receipt.elements[name]
    field.disabled = booked
    field.closest('label').hidden = booked
  }
}
async function bookingDraft(task, original, fields) {
  const observed = tools.detected
  const at = observed?.scheduledAt
  const source = task.method === 'manual' ? original.sourceMaterialKey : original.materialKey
  const matches = () => task === current && draft === original && accountsReady && tools.detected === observed &&
    receipt.elements.status.value === 'booked' && receipt.elements.scheduledAt.value === at &&
    receipt.elements.account.value === observed.account && receipt.elements.reportedWorkId.value === observed.platformWorkId &&
    Date.parse(at + ':00+08:00') > Date.now()
  const wxTimer = supportsWechatHome(original.platform.id, original.contentType) && observed?.platformWorkId === ''
  const biliTimer = original.platform.id === 'bilibili' && (original.contentType || 'video') === 'video' && /^BV[\da-zA-Z]{10}$/.test(observed?.platformWorkId)
  const ytTimer = original.platform.id === 'youtube' && (original.contentType || 'video') === 'video' && /^[\w-]{11}$/.test(observed?.platformWorkId)
  const managerTimer = ['zhihu','kuaishou','douyin','channels'].includes(original.platform.id) && !!observed?.platformWorkId
  if (!source || original.blocked || (!managerTimer && !wxTimer && !ytTimer && !biliTimer && original.platform.id !== 'xhs') || original.work.id !== task.workId ||
      task.materialKey !== original.materialKey || task.scheduledAt || observed?.status !== 'booked' ||
      fields.account !== observed.account || (fields.reportedWorkId || '') !== observed.platformWorkId || !matches()) {
    throw Error('预约信息与平台结果不一致，请重新核对。')
  }
  const next = await fetchDraft(task.origin, task.workId, task.platform, {method:'manual', scheduledAt:at, materialKey:source})
  if (!matches() || next.method !== 'manual' || next.blocked || next.work?.id !== task.workId || next.channelId !== task.platform ||
      next.platform?.id !== original.platform.id || next.contentType !== (original.contentType || 'video') ||
      next.materials?.title !== original.materials.title || next.scheduledAt !== at || next.sourceMaterialKey !== source ||
      !next.materialKey || next.materialKey === source || !next.channel ||
      ['account','configuredAccount'].some(k => next.channel[k] !== original.channel[k])) {
    throw Error('作品、账号、预约时间或素材已变化，未保存。')
  }
  return next
}

receipt.elements.status.addEventListener('change', receiptMode)
receipt.addEventListener('submit', async event => {
  event.preventDefault()
  if (pendingAction || receiptSaving || titleSaving || copySaving || tools.matchPending || !accountsReady || !receipt.elements.account.value || !current) return
  const task = current
  receiptSaving = true
  syncButtons()
  feedback('receipt-feedback', '')
  try {
    const fields = Object.fromEntries(new FormData(receipt))
    if (!fields.reportedWorkId) delete fields.reportedWorkId
    const converted = fields.status === 'booked' && !draft.scheduledAt
    const manual = converted || task.method === 'manual'
    const evidence = tools.evidence
    const binding = converted ? await bookingDraft(task, draft, fields) : task
    if (tools.matchPending || (evidence?.matchedTitle && tools.evidence !== evidence)) {
      throw Error('平台实际标题匹配结果已变化，请重新读取平台结果。')
    }
    if (evidence && tools.evidence === evidence && fields.status === evidence.status && fields.account === evidence.account &&
        (fields.reportedWorkId || '') === evidence.platformWorkId && (fields.url || '') === (evidence.url || '') &&
        (fields.submittedAt || '') === evidence.submittedAt && receipt.elements.scheduledAt.value === evidence.scheduledAt) {
      const phases = reportedPhases(evidence)
      if (!phases) throw Error('审核或上传状态与登记结果冲突，请重新读取。')
      Object.assign(fields, phases)
      if (evidence.matchedTitle?.trim()) fields.platformTitle = evidence.matchedTitle
    }
    const result = await deskRequest(task.origin, manual ? '/api/publish-manual' : '/api/publish-receipt', {
      ...fields, workId:task.workId, platform:task.platform,
      ...(!manual && task.materialKey && {draftKey:task.materialKey}),
      ...(manual && { contentType:binding.contentType || draft.contentType, scheduledAt:binding.scheduledAt, materialKey:binding.materialKey }),
    })
    if (task.workbenchTabId != null) chrome.tabs.sendMessage(task.workbenchTabId, { type: 'receiptSaved' }).catch(() => {})
    if (task !== current) return
    if (manual) {
      draft = { ...draft, blocked:'该渠道已有提交记录。' }
      find('copy-source-bar').hidden = find('title-editor').hidden = find('receipt').hidden = find('auto-box').hidden = find('auto-details').hidden = true
      clearClipboardFeedback()
      feedback('copy-feedback', '')
      find('status').textContent = ({ booked:'已预约', queued:'待审核', published:'已发布' })[result.status] + '（手动登记）'
      find('status').dataset.tone = channelTone(result.status)
      find('work-time').textContent = channelTime({
        status:result.status, scheduledAt:result.scheduledAt || binding.scheduledAt,
        publishedAt:result.publishedAt || result.submittedAt || fields.submittedAt,
      })
      renderCopyPreview()
      feedback('feedback','')
      return
    }
    draft = result
    render()
    if (!find('receipt').hidden) void loadReceiptAccounts()
    feedback('feedback', `${result.channel.statusLabel}已写回工作台。`, 'good')
  } catch (error) {
    if (task === current) feedback('receipt-feedback', error.message, 'error')
  } finally {
    receiptSaving = false
    if (draft && !find('receipt').hidden) syncButtons()
    else syncPickerToggle()
  }
})

const prefs = await chrome.storage.local.get(AUTO_PREF_KEY).catch(() => ({}))
find('auto-start').checked = prefs[AUTO_PREF_KEY] !== false

windowId = (await chrome.windows.getCurrent()).id
const key = slot(windowId)
syncDeskLink()
let selectionChanged = false
let deferredSelection = false
demo.addEventListener('close', async () => {
  if (!deferredSelection) return
  deferredSelection = false
  const seq = loading
  const next = (await chrome.storage.session.get(key))[key]
  if (seq === loading && !demo.open) await load(next && { ...next, freshTab:false })
})
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && key in changes) {
    selectionChanged = true
    if (demo.open) { deferredSelection = true; return }
    load(changes[key].newValue)
  }
})
chrome.tabs.onActivated?.addListener(info => {
  if (!demo.open && pickerOpen && info.windowId === windowId) void refreshDetectedTab()
})
chrome.tabs.onUpdated?.addListener((_tabId, changeInfo, tab) => {
  if (!demo.open && pickerOpen && tab?.windowId === windowId && tab.active && changeInfo.url) void refreshDetectedTab()
})
const initialSelection = (await chrome.storage.session.get(key))[key]
if (!selectionChanged) await load(initialSelection)
syncRefresh()
