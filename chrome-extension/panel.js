import {
  adaptable,
  allowCreatorPage,
  autoPreparePublish,
  fillCreatorPage,
  hasCreatorPermission,
  pickCoverAsset,
  uploadCreatorFile,
  uploadCreatorVideo,
} from './creator-page.js'
import { deskRequest, fetchDraft, registerPublishWatch, slot } from './desk-api.js'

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

function syncButtons() {
  const site = adaptable[draft.platform.id]
  const canPrepare = Boolean(site && !draft.blocked)
  const video = draft.assets.find(asset => /\.mp4$/i.test(asset.path))
  const cover = site ? pickCoverAsset(draft.assets, site) : null

  find('auto-box').hidden = !canPrepare
  find('fallback-actions').hidden = canPrepare || Boolean(draft.blocked)
  find('auto-fill-all').disabled = pendingAction
  find('auto-fill-all').textContent = pendingAction ? '正在自动填好…' : '一键自动填好'
  find('cancel-auto').hidden = !pendingAction

  find('autofill').hidden = !canPrepare || !(draft.materials.title || draft.materials.body)
  find('upload').hidden = !canPrepare || !video
  find('upload-cover').hidden = !canPrepare || !cover

  const fileHandedOff = uploaded.has(uploadKey(current))
  find('upload').textContent = fileHandedOff ? '成片已传' : '仅传成片'
  find('upload').disabled = pendingAction || fileHandedOff
  find('autofill').disabled = pendingAction
  find('upload-cover').disabled = pendingAction
}

function render() {
  find('empty').hidden = true
  find('draft').hidden = false
  const { work, platform, channel } = draft
  find('title').textContent = work.title
  find('platform').textContent = platform.name
  find('status').textContent = channel.statusLabel
  find('account').textContent = [channel.account, channel.note].filter(Boolean).join(' · ')
  find('copy-fields').replaceChildren(...materialRows())
  find('assets').replaceChildren(...assetRows())
  resetSteps()
  syncButtons()
  const isLive = live.has(channel.status)
  find('receipt').hidden = isLive || channel.status === 'skipped'
  if (draft.blocked) feedback('feedback', draft.blocked, 'error')
  const option = find('live-option')
  option.value = platform.id === 'stickers' ? 'listed' : 'published'
  option.textContent = platform.id === 'stickers' ? '已上架' : '已发布'
  receipt.reset()
  receipt.elements.account.value = channel.account ?? ''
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

async function runAction(action, starting) {
  if (pendingAction || draft.blocked) return
  pendingAction = true
  let finish
  actionFinished = new Promise(resolve => { finish = resolve })
  abortController = new AbortController()
  syncButtons()
  const task = current
  feedback('feedback', starting)
  try {
    const latest = await fetchDraft(task.origin, task.workId, task.platform)
    if (latest.blocked) throw new Error(latest.blocked)
    if (latest.materialKey !== task.materialKey) throw new Error('发布素材已变更，请从工作台重新打开发布页。')
    if (current !== task || abortController.signal.aborted) return
    await action(task, latest, abortController.signal)
  } catch (error) {
    if (current === task) feedback('feedback', error.message, 'error')
  } finally {
    abortController = null
    pendingAction = false
    finish()
    if (draft) syncButtons()
  }
}

async function runAutoFill({ fromAutoStart = false } = {}) {
  const site = adaptable[draft?.platform?.id]
  if (!site || draft.blocked) return
  const selection = current
  if (fromAutoStart && !await hasCreatorPermission(site)) {
    feedback('feedback', `首次在${site.name}自动填写需授予页面权限，请点击「一键自动填好」。`)
    return
  }
  if (current !== selection) return
  await runAction(async (task, details, signal) => {
    resetSteps()
    if (!fromAutoStart) {
      await allowCreatorPage(site)
      if (current !== task) return
      await switchToTargetTab()
    }
    if (signal.aborted) return
    const prepared = current
    const result = await autoPreparePublish({
      tabId: prepared.tabId,
      site,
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
    if (current === task) {
      const msg = result.warnings.length
        ? `文案与成片已准备好（${result.warnings.join('；')}）。请核对后在左侧点击「发布」。`
        : '全部准备完成并回读一致！请核对封面与声明后，在左侧点击「发布」。'
      feedback('feedback', msg, 'good')
    }
  }, `正在自动准备 ${site.name} 发布页…`)
}

function showWatch(watch) {
  feedback('watch-feedback', watch ? `上次登记：${watch.message}` : '', watch?.watching ? '' : 'error')
}

async function resumeWatch(selection, details, seq) {
  if (selection.watch || details.blocked) {
    showWatch(details.blocked ? null : selection.watch)
    return
  }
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
    find('draft').hidden = true
    find('empty').textContent = '暂无发布任务。'
    find('empty').hidden = false
    return
  }
  if (current?.tabId === selection.tabId && current.workId === selection.workId && current.platform === selection.platform && current.origin === selection.origin && draft) {
    current = selection
    if (selection.watch) showWatch(selection.watch)
    syncButtons()
    return
  }
  abortController?.abort()
  find('draft').hidden = true
  find('empty').hidden = false
  find('empty').textContent = '正在读取发布素材…'
  try {
    const details = await fetchDraft(selection.origin, selection.workId, selection.platform)
    if (seq !== loading) return
    current = selection
    draft = details
    feedback('feedback', '')
    feedback('receipt-feedback', '')
    feedback('watch-feedback', '')
    render()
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
find('auto-fill-all').addEventListener('click', () => runAutoFill({ fromAutoStart: false }))
find('cancel-auto').addEventListener('click', () => abortController?.abort())

find('auto-start').addEventListener('change', () => {
  chrome.storage.local.set({ [AUTO_PREF_KEY]: find('auto-start').checked }).catch(() => {})
})

find('autofill').addEventListener('click', () => runAction(async (task, details) => {
  const site = adaptable[details.platform.id]
  await allowCreatorPage(site)
  const results = await chrome.scripting.executeScript({
    target: { tabId: task.tabId },
    func: fillCreatorPage,
    args: [site, details.materials, { includeTopics: find('opt-topics').checked }],
  })
  if (!results[0]?.result?.ok) throw new Error(results[0]?.result?.error ?? '发布表单暂时不可用。')
  setStep('copy', 'done', '标题与正文已填入并回读一致')
  if (current === task) feedback('feedback', '文案已填入并回读一致，请在平台核对。', 'good')
}, '正在填写发布文案…'))

find('upload').addEventListener('click', () => runAction(async (task, details, signal) => {
  const site = adaptable[details.platform.id]
  const video = details.assets.find(asset => /\.mp4$/i.test(asset.path))
  await allowCreatorPage(site)
  await uploadCreatorVideo(task.tabId, site, video, `${task.origin}${video.href}`, progress => {
    if (current === task) {
      setStep('video', 'active', `正在传递成片 ${progress}%…`)
      feedback('feedback', `正在向发布页传递成片 ${progress}%`)
    }
  }, signal)
  uploaded.add(uploadKey(task))
  if (current !== task) return
  setStep('video', 'done', '成片已交给发布页上传')
  feedback('feedback', '成片已交给平台，请查看上传进度。', 'good')
}, '正在准备成片…'))

find('upload-cover').addEventListener('click', () => runAction(async (task, details, signal) => {
  const site = adaptable[details.platform.id]
  const cover = pickCoverAsset(details.assets, site)
  await allowCreatorPage(site)
  const res = await uploadCreatorFile(task.tabId, site, cover, `${task.origin}${cover.href}`, { kind: 'cover', signal })
  if (res.skipped) {
    setStep('cover', 'warn', res.reason)
    feedback('feedback', res.reason)
  } else {
    setStep('cover', 'done', `已传入「${cover.title}」，请在页面核对裁切`)
    feedback('feedback', `已传入封面「${cover.title}」，请在平台页面确认构图。`, 'good')
  }
}, '正在传递封面…'))

receipt.addEventListener('submit', async event => {
  event.preventDefault()
  const task = current
  const button = receipt.querySelector('[type="submit"]')
  button.disabled = true
  feedback('receipt-feedback', '')
  try {
    const fields = Object.fromEntries(new FormData(receipt))
    const result = await deskRequest(task.origin, '/api/publish-receipt', { ...fields, workId: task.workId, platform: task.platform })
    if (task.workbenchTabId != null) chrome.tabs.sendMessage(task.workbenchTabId, { type: 'receiptSaved' }).catch(() => {})
    if (task !== current) return
    draft = result
    render()
    feedback('feedback', `${result.channel.statusLabel}已写回工作台。`, 'good')
  } catch (error) {
    if (task === current) feedback('receipt-feedback', error.message, 'error')
  } finally { button.disabled = false }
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
