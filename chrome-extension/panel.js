import { publishingTools, supportsWechatHome } from './publishing-tools.js'
import { originalTitle, savePublishCopy, savePublishTitle, titleStats } from './title-editor.js'
import { activeEditor, editorSite, reserveEditor, runEditor } from './manual.js'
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
} from './creator-page.js'
import { deskOrigin, deskRequest, fetchDraft, registerPublishWatch, watchSkipped, slot } from './desk-api.js'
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
const titleInput = find('publish-title')
const copySourceSelect = find('copy-source')
const copyBodyInput = find('publish-body')
const copyTopicsInput = find('publish-topics')
let receiptAccountState = { choices: [], disabled: true, loading: true, error: '' }
const receiptAccountUI = mountReceiptAccount(find('receipt-account-root'), {
  onValueChange(value) { receipt.elements.account.value = value; tools.accountChanged(); syncReceiptSave() },
  onRefresh() { void loadReceiptAccounts() },
})
const tools = publishingTools({
  context: () => ({ task: current, draft, ready: accountsReady, choices: receiptAccountState.choices, busy: pendingAction || receiptSaving || titleSaving || copySaving }),
  feedback, setStep, updateReceipt() { receiptMode(); syncReceiptSave() },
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

function copyButton(label, value) {
  const button = element('button', label)
  button.type = 'button'
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(value)
      button.textContent = '已复制'
      setTimeout(() => { button.textContent = label }, 1600)
    } catch { feedback('feedback', '剪贴板不可用，可以选中文案手动复制。', 'error') }
  })
  return button
}

function materialRows() {
  const { title, body, topics, sourceText } = draft.materials
  const details = [['标题', title], ['正文', body], ['话题', topics]].filter(([, value]) => value)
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
  return items.length ? items : [element('p', '这个平台还没有可复制的文案。', 'help')]
}

function assetRows() {
  return draft.assets.length ? draft.assets.map(asset => {
    const row = element('div', '', 'asset')
    const label = element('span')
    const href = `${current.origin}${asset.href}`
    if (/\.(png|jpe?g|gif|webp)$/i.test(asset.path)) {
      const image = new Image()
      image.alt = ''
      image.src = href
      label.append(image)
    }
    label.append(link(asset.title, href))
    row.append(label, copyButton('复制路径', asset.path))
    return row
  }) : [element('p', '工作台暂未归档这件作品的成片或封面。', 'help')]
}

function sameSelection(a, b) {
  return a && b && ['tabId','startedAt','workId','platform','origin','materialKey','method','scheduledAt']
    .every(name => a[name] === b[name])
}

function titleChanged() {
  return !find('title-editor').hidden && titleInput.value !== (draft.materials.title || '')
}

function copyChanged() {
  if (find('copy-source-bar').hidden || find('copy-editor').hidden) return false
  return copyBodyInput.value !== (draft.materials.body || '') ||
    (!written(draft) && copyTopicsInput.value !== (draft.materials.topics || ''))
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
  find('edit-copy').disabled = busy
  find('edit-copy').textContent = find('copy-editor').hidden ? '编辑正文' : '收起编辑'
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
  find('save-title').disabled = busy || !dirty || over || (!value && draft.materials.title === originalTitle(draft))
  find('save-title').textContent = titleSaving ? '保存中…' : '保存标题'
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
  feedback('title-feedback', '')
  syncButtons()
})
find('save-title').addEventListener('click', () => saveTitle(titleInput.value.trim()))
find('reset-title').addEventListener('click', () => saveTitle(''))
find('cancel-title').addEventListener('click', () => {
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
  const opening = find('copy-editor').hidden
  if (opening) {
    copyBodyInput.value = draft.materials.body || ''
    copyTopicsInput.value = draft.materials.topics || ''
  }
  find('copy-editor').hidden = !opening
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
  find('auto-box').querySelector('details:not(#preferences)').hidden = manual || draft.platform.id === 'wechat'
  const video = draft.assets.find(asset => /\.mp4$/i.test(asset.path))
  const cover = site ? pickCoverAsset(draft.assets, site) : null

  find('auto-box').hidden = !canPrepare
  find('fallback-actions').hidden = canPrepare || Boolean(draft.blocked)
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
}

function syncReceiptSave() {
  find('add-receipt-account').disabled = receiptSaving || pendingAction || !current || !draft
  receiptAccountUI.update({ ...receiptAccountState, value: receipt.elements.account.value, saving: receiptSaving || pendingAction })
  receipt.querySelector('[type="submit"]').disabled = pendingAction || receiptSaving || titleSaving || copySaving || tools.matchPending || !accountsReady || !receipt.elements.account.value || !current
}

find('add-receipt-account').addEventListener('click', async event => {
  if (!event.isTrusted || pendingAction || receiptSaving || !current || !draft || ![deskOrigin,deskOrigin.replace('127.0.0.1','localhost')].includes(current.origin)) return
  try {
    await chrome.tabs.create({ windowId, active:true, url:`${current.origin}/#overview?accounts=${encodeURIComponent(draft.platform.id)}` })
  } catch { feedback('receipt-feedback', '无法打开工作台账号管理。', 'error') }
})

async function loadReceiptAccounts() {
  if (!current || !draft) return
  const target = { ...current }
  const seq = ++accountRequest
  const chosen = receipt.elements.account.value
  const same = () => seq === accountRequest && current && current.workId === target.workId &&
    current.platform === target.platform && current.origin === target.origin && current.tabId === target.tabId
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
  find('platform').textContent = platform.name
  find('timing').hidden = !timed
  find('timing').textContent = timed ? `北京时间 ${draft.scheduledAt.replace('T',' ')}` : ''
  document.querySelector('[data-step=video] b').textContent = written(draft) ? `原图 · ${draft.images.length} 张` : '上传成片'
  document.querySelector('[data-step=cover] b').textContent = written(draft) ? '平台声明' : '封面与平台声明'
  document.querySelector('[data-step=confirm] b').textContent = timed ? '人工确认预约' : '人工确认发布'
  document.querySelector('[data-step=schedule]').hidden = !timed
  find('receipt-heading').textContent = manual || draft.watchEnabled === false || watchSkipped(current.watch) ? '平台结果' : '后台回执核对'
  find('booked-option').hidden = find('booked-option').disabled = !timed
  find('status').textContent = channel.statusLabel
  find('account').textContent = [channel.account || channel.configuredAccount, channel.note].filter(Boolean).join(' · ')
  find('copy-fields').replaceChildren(...materialRows())
  find('assets').replaceChildren(...assetRows())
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

async function switchToTargetTab() {
  const tab = await chrome.tabs.update(current.tabId, { active: true }).catch(() => null)
  if (!tab) {
    const replacement = await chrome.tabs.create({ url: draft.platform.upload, windowId, active: true })
    current = { ...current, tabId: replacement.id, freshTab: false }
    await chrome.storage.session.set({ [slot(windowId)]: current })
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
  await runAction(async (task, details, signal) => {
    const denied = await granted
    if (denied) throw denied
    if (task !== selected || signal.aborted) return
    const tabId = await activeEditor(task, site)
    const report = text => { if (current === task) feedback('feedback', text) }
    if (!scheduleOnly) resetSteps()
    if (written(details)) {
      await runEditor(task, details, tabId, signal, report, scheduleOnly, count => {
        if (current === task) setStep('video', 'running', `已核对 ${count}/${details.images.length} 张`)
      })
      if (!scheduleOnly) {
        setStep('video','done',`${details.images.length} 张已核对`)
        setStep('copy','done','已回读')
      }
    } else {
      if (!scheduleOnly) {
        const videoSite = adaptable[details.platform.id]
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
      if (!wechat && !confirmedVideo) await switchToTargetTab()
    }
    if (signal.aborted) return
    const prepared = current
    let documentId
    const tabId = wechat || confirmedVideo ? await activeEditor(prepared,site) : prepared.tabId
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
  if (selection.method === 'manual') return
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
  const seq = ++loading
  if (!selection) {
    abortController?.abort()
    current = draft = null
    accountRequest++
    accountsReady = false
    syncReceiptSave()
    find('draft').hidden = true
    find('empty').textContent = '暂无发布任务。'
    find('empty').hidden = false
    return
  }
  const refreshed = sameSelection(titleRefresh?.selection, selection) ? titleRefresh.next : null
  titleRefresh = null
  if (!refreshed && !pendingAction && sameSelection(current, selection) && draft) {
    current = selection
    if (selection.watch) showWatch(selection.watch)
    syncButtons()
    return
  }
  abortController?.abort()
  accountRequest++
  accountsReady = false
  syncReceiptSave()
  find('draft').hidden = true
  find('empty').hidden = false
  find('empty').textContent = '正在读取发布素材…'
  try {
    const details = refreshed ?? await fetchDraft(selection.origin, selection.workId, selection.platform, selection)
    if (seq !== loading) return
    current = selection
    draft = details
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
  }
}

find('open-page').addEventListener('click', switchToTargetTab)
find('open-page-fallback').addEventListener('click', switchToTargetTab)
find('manual-account').addEventListener('change', syncButtons)
find('extra-only').addEventListener('click', () => {
  const site = editorSite(draft)
  const granted = allowCreatorPage(site).catch(error => error)
  runAction(async (task, details, signal) => {
    const denied = await granted
    if (denied) throw denied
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

find('autofill').addEventListener('click', () => runAction(async (task, details) => {
  const site = adaptable[details.platform.id]
  await allowCreatorPage(site)
  if (['bilibili','youtube','zhihu'].includes(site.id) && await activeEditor(task,site) !== task.tabId) throw Error(`请切回本次 ${site.name}投稿页。`)
  const results = await chrome.scripting.executeScript({
    target: { tabId: task.tabId },
    func: fillCreatorPage,
    args: [site, details.materials, { copyOnly:true, includeTopics: find('opt-topics').checked }],
  })
  if (!results[0]?.result?.ok) throw new Error(results[0]?.result?.error ?? '发布表单暂时不可用。')
  setStep('copy', 'done', '标题与正文已填入并回读一致')
  if (current === task) feedback('feedback', '文案已填入并回读一致，请在平台核对。', 'good')
}, '正在填写发布文案…', true))

find('upload').addEventListener('click', () => runAction(async (task, details, signal) => {
  const site = adaptable[details.platform.id]
  const video = details.assets.find(asset => /\.mp4$/i.test(asset.path))
  await allowCreatorPage(site)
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
}, '正在准备成片…', true))

find('upload-cover').addEventListener('click', () => runAction(async (task, details, signal) => {
  const site = adaptable[details.platform.id]
  const cover = pickCoverAsset(details.assets, site)
  await allowCreatorPage(site)
  const res = await uploadCreatorFile(task.tabId, site, cover, `${task.origin}${cover.href}`, { kind: 'cover', signal, userInitiated:true, accountVerified:find('manual-account').checked })
  if (res.skipped) {
    setStep('cover', 'warn', res.reason)
    feedback('feedback', res.reason)
  } else {
    setStep('cover', 'done', `已传入「${cover.title}」，请在页面核对裁切`)
    feedback('feedback', `已传入封面「${cover.title}」，请在平台页面确认构图。`, 'good')
  }
}, '正在传递封面…'))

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
      find('copy-source-bar').hidden = find('title-editor').hidden = find('receipt').hidden = find('auto-box').hidden = true
      find('status').textContent = ({ booked:'已预约', queued:'待审核', published:'已发布' })[result.status] + '（手动登记）'
      feedback('feedback','')
      return
    }
    draft = result
    render()
    if (!find('receipt').hidden) void loadReceiptAccounts()
    feedback('feedback', `${result.channel.statusLabel}已写回工作台。`, 'good')
  } catch (error) {
    if (task === current) feedback('receipt-feedback', error.message, 'error')
  } finally { receiptSaving = false; if (draft && !find('receipt').hidden) syncButtons() }
})

const prefs = await chrome.storage.local.get(AUTO_PREF_KEY).catch(() => ({}))
find('auto-start').checked = prefs[AUTO_PREF_KEY] !== false

windowId = (await chrome.windows.getCurrent()).id
const key = slot(windowId)
let selectionChanged = false
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && key in changes) {
    selectionChanged = true
    load(changes[key].newValue)
  }
})
const initialSelection = (await chrome.storage.session.get(key))[key]
if (!selectionChanged) load(initialSelection)
