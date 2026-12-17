import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { mentionBots, parseMentions, taskReplyMode } from '../bot-mentions.mjs'
import BotAvatar from './BotAvatar'
import { Action, FormError, SelectControl } from './FormControls'

const types = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['webp', 'image/webp'],
  ['txt', 'text/plain'], ['md', 'text/markdown'],
])
const modes = [['auto', '自动执行'], ['readonly', '只读对话']]
const levels = [['', '思考强度'], ['low', '低'], ['medium', '中'], ['high', '高']]
const modelKey = model => model ? JSON.stringify({ provider: model.provider, id: model.id }) : ''
const fileType = file => types.get(/\.([^.]+)$/.exec(file.name)?.[1].toLowerCase())

function mentionAtCaret(input) {
  const { value, selectionStart: end, selectionEnd, maxLength } = input
  if (end !== selectionEnd) return null
  const match = /(?<![\w.+%@＠-])[@＠]([^\s@＠]*)$/u.exec(value.slice(0, end))
  if (!match) return null
  const query = match[1].toLowerCase()
  const bots = mentionBots.filter(bot => value.length - match[0].length + bot.name.length + 2 <= maxLength &&
    [bot.name, ...bot.aliases].some(name => name.toLowerCase().includes(query)))
  return bots.length ? { start: match.index, end, bots, index: 0 } : null
}

function BotMentionPicker({ input, listId, menu, choose }) {
  const panel = useRef(null)
  useLayoutEffect(() => {
    const node = panel.current
    const viewport = window.visualViewport
    function position() {
      const rect = input.current.getBoundingClientRect()
      const left = (viewport?.offsetLeft || 0) + 8
      const top = (viewport?.offsetTop || 0) + 8
      const width = (viewport?.width || document.documentElement.clientWidth) - 16
      const bottom = top + (viewport?.height || window.innerHeight) - 16
      const above = rect.top - top - 6
      const below = bottom - rect.bottom - 6
      const up = above >= 190 || above >= below
      node.style.maxWidth = `${width}px`
      node.style.maxHeight = `${Math.max(0, up ? above : below)}px`
      node.style.left = `${Math.max(left, Math.min(rect.left, left + width - node.offsetWidth))}px`
      node.style.top = `${up ? rect.top - 6 - node.offsetHeight : rect.bottom + 6}px`
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(input.current)
    observer.observe(node)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
    }
  }, [input])
  useLayoutEffect(() => {
    panel.current.children[menu.index].scrollIntoView({ block: 'nearest' })
  }, [menu])
  return createPortal(<div ref={panel} className="bot-mention-picker" role="listbox" aria-label="提及 Bot" id={listId}
    onMouseDown={event => event.preventDefault()}>
    {menu.bots.map((bot, index) => <Action key={bot.id} id={`${listId}-${index}`} className="bot-mention-option"
      role="option" tabIndex={-1} aria-selected={menu.index === index} onClick={() => choose(bot)}>
      <BotAvatar id={bot.id} size={24} />{bot.name}
    </Action>)}
  </div>, document.body)
}

function MentionInput({ value, onChange, canSubmit, ...props }) {
  const input = useRef(null)
  const composing = useRef(false)
  const lastSelection = useRef(null)
  const caret = useRef(null)
  const listId = useId()
  const [menu, setMenu] = useState(null)
  useLayoutEffect(() => {
    if (caret.current === null) return
    input.current.setSelectionRange(caret.current, caret.current)
    caret.current = null
  }, [value, menu])

  function search(node) {
    if (composing.current || node.readOnly) return
    const { value, selectionStart, selectionEnd } = node
    const last = lastSelection.current
    // React can report the same selection again on keyup after ArrowDown or Escape.
    if (last?.value === value && last.start === selectionStart && last.end === selectionEnd) return
    lastSelection.current = { value, start: selectionStart, end: selectionEnd }
    setMenu(mentionAtCaret(node))
  }
  function choose(bot) {
    const prefix = `${value.slice(0, menu.start)}@${bot.name} `
    caret.current = prefix.length
    setMenu(null)
    onChange(prefix + value.slice(menu.end))
    input.current.focus()
  }
  function keyDown(event) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    const { key } = event
    if (menu && !event.shiftKey && ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(key)) {
      event.preventDefault()
      event.stopPropagation()
      if (key === 'Escape') setMenu(null)
      else if (key === 'ArrowUp' || key === 'ArrowDown') {
        const count = menu.bots.length
        setMenu({ ...menu, index: (menu.index + (key === 'ArrowUp' ? -1 : 1) + count) % count })
      } else if (!event.repeat) choose(menu.bots[menu.index])
      return
    }
    if (key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      if (!event.repeat && canSubmit) event.currentTarget.form.requestSubmit()
    }
  }
  return <>
    <textarea {...props} ref={input} value={value} aria-autocomplete="list" aria-controls={menu ? listId : undefined}
      aria-activedescendant={menu ? `${listId}-${menu.index}` : undefined}
      onChange={event => { onChange(event.currentTarget.value); search(event.currentTarget) }}
      onSelect={event => search(event.currentTarget)} onBlur={() => { lastSelection.current = null; setMenu(null) }} onKeyDown={keyDown}
      onCompositionStart={() => { composing.current = true; lastSelection.current = null; setMenu(null) }}
      onCompositionEnd={event => { composing.current = false; search(event.currentTarget) }} />
    {menu && !props.disabled && !props.readOnly && <BotMentionPicker input={input} listId={listId} menu={menu} choose={choose} />}
  </>
}

function encodeFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reader.onabort = () => reject(new Error(`无法读取附件「${file.name}」`))
    reader.onload = () => resolve({ name: file.name, type: fileType(file), data: reader.result.split(',')[1] })
    reader.readAsDataURL(file)
  })
}

const restartActions = {
  first: ['确认首次上传', '仅在已核实从未上传、无草稿、未提交时才允许首次上传。最终发布仍由你操作。'],
  resume: ['确认继续原页', '复用原页，不重新上传。'],
  refresh: ['确认用最新素材继续', '保留原页，不自动重新上传。', '更新发布素材', '取消更新'],
  check: ['确认核对', '选定账号后只读核对一次，无证据保留原状态。', '核对发布结果', '取消核对'],
  survey: ['确认检查环境', '', '核查视频号', '取消核查'],
  rebuild: ['确认重建工作空间', '原空间不可用。仅在已核验环境建立新空间检查已有草稿，不自动上传。', '重建工作空间', '取消重建'],
  fresh: ['确认首次上传', '', '新空间首次上传', '取消上传'],
  quality: ['确认素材质检', '', '素材质检', '取消质检'],
  repair: ['确认修复并复检', '', '修复并复检', '取消修复'],
  review: ['确认复盘', '', '复盘', '取消复盘'],
  reviewlater: ['确认发布后复盘', '', '发布后复盘', '取消复盘'],
  retry: ['确认重新准备', '无原页，重新准备发布。'],
}

function RestartPrompt({ prompt, disabled, onReply, request }) {
  const [selected, setSelected] = useState('')
  const [selectedProfile, setSelectedProfile] = useState('')
  const [profiles, setProfiles] = useState(null)
  const [label, description, title = '重启发布准备', cancel = '取消重启'] = restartActions[prompt.kind]
  const accounts = (prompt.accounts || []).filter(account => account.trim())
  const fixed = prompt.account?.trim() ? prompt.account : ''
  const account = fixed || (accounts.includes(selected) ? selected : '')
  const survey = prompt.kind === 'survey'
  const needsAccount = survey || accounts.length > 0 || prompt.kind === 'first' || prompt.kind === 'check'
  const fixedProfile = prompt.profileId?.trim()
  const fetchProfiles = survey && !fixedProfile && !prompt.environments?.length
  useEffect(() => {
    if (!fetchProfiles) return
    const controller = new AbortController()
    setProfiles(null)
    request('/api/browser/profiles', undefined, controller.signal).then(data => {
      if (data.error || !Array.isArray(data.profiles)) throw new Error('无法读取浏览器环境')
      if (!controller.signal.aborted) setProfiles({ items: data.profiles })
    }).catch(() => {
      if (!controller.signal.aborted) setProfiles({ error: '无法读取浏览器环境' })
    })
    return () => controller.abort()
  }, [fetchProfiles, request])
  const environments = ((fetchProfiles ? profiles?.items : prompt.environments) || []).filter(env => env.id?.trim())
  const environment = environments.find(env => env.id === (fixedProfile || selectedProfile))
  const profileId = fixedProfile || environment?.id
  return <div className="task-restart" role="group" aria-label={title}>
    <div className="task-restart-description"><strong>{title}</strong> {description}</div>
    {fixed ? <span>{fixed}</span> : accounts.length ? <SelectControl label="发布账号" required disabled={disabled}
      choices={accounts.map(name => [name, name])} value={account} emptyLabel="未选择账号" onValueChange={setSelected} />
      : needsAccount && <span>暂无可选账号</span>}
    {survey && (fixedProfile ? <span>{environment?.name || fixedProfile}</span> : environments.length
      ? <SelectControl label="浏览器环境" required disabled={disabled} choices={environments.map(env => [env.id, env.name || env.id])}
          value={profileId || ''} emptyLabel="未选择浏览器环境" onValueChange={setSelectedProfile} />
      : fetchProfiles && profiles?.error ? <FormError message={profiles.error} />
      : <span>{fetchProfiles && !profiles ? '正在读取浏览器环境' : '暂无可选浏览器环境'}</span>)}
    <Action className="btn btn-primary btn-sm" disabled={disabled || (needsAccount && !account) || (survey && !profileId)}
      onClick={() => onReply(label, account, survey ? profileId : undefined)}>{label}</Action>
    <Action className="btn btn-soft btn-sm" disabled={disabled} onClick={() => onReply('取消重启', account)}>{cancel}</Action>
  </div>
}

export default function TaskComposer({ task, request, refresh, disabled, answering, receiptStatus, onSelect, works, children, conversation, draftsRef, workspaceActive }) {
  const { id, status, updatedAt } = task
  const [, setDrafts] = useState(null)
  const drafts = draftsRef.current

  const locks = useRef(new Set())
  // Leaving the task invalidates pending navigation, even if the user later returns.
  const session = useRef(0)
  useLayoutEffect(() => () => { session.current++ }, [id, workspaceActive])
  const [models, setModels] = useState([])
  const [defaultModel, setDefaultModel] = useState(null)
  const [loadError, setLoadError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [expanded, setExpanded] = useState(null)
  const filesInput = useRef(null)
  const imagesInput = useRef(null)
  useEffect(() => {
    let current = true
    request('/api/agent/models').then(result => {
      if (current) { setModels(Array.isArray(result.models) ? result.models : []); setDefaultModel(result.defaultModel) }
    }).catch(() => { if (current) setLoadError(true) })
    return () => { current = false }
  }, [request, attempt])

  const { reply = '', files = [], referenceWorkId = '', mode = 'auto', thinking = '', error, busy, pendingModel } = drafts.get(id) || {}
  function update(patch) {
    const prev = draftsRef.current
    draftsRef.current = new Map(prev).set(id, { ...prev.get(id), ...patch })
    setDrafts(draftsRef.current)
  }
  const running = Boolean(answering || !conversation && (task.receiptChecking || status === 'running'))
  const locked = Boolean(disabled || busy)
  const { ids, question } = parseMentions(reply)
  const hasQuestion = ids.length ? /[\p{L}\p{N}\p{S}]/u.test(question) : Boolean(question.trim())
  const mentions = ids.length ? { mentions: ids } : {}
  const hasItems = Boolean(files.length || referenceWorkId)
  const [selectedTool, setSelectedTool] = useState('')
  const { choices: actions, fields } = taskReplyMode(task, ids, conversation ? 'readonly' : mode, hasItems, selectedTool)
  // Never restore a previous delegation when returning to a draft or regaining eligibility.
  useLayoutEffect(() => { setSelectedTool('') }, [id, workspaceActive])
  useLayoutEffect(() => {
    if (!fields.delegation) setSelectedTool('')
  }, [fields.delegation])
  const forced = hasItems || ids.length > 0
  const pauseCommand = !conversation && running && !forced && mode === 'auto'
    && /^(?:请|帮我)?(?:先别发了|先别发布了|别发了|先停一下|停下|暂停|停止|取消本轮)(?:当前任务|本轮|任务|发布|一下)?[。！!]*$/u.test(reply.trim())
  const canSubmit = !locked && !conversation?.unavailable && hasQuestion && (!running || pauseCommand)
  const saved = conversation ? (conversation.runtime?.followsDefault ? null : conversation.runtime?.model) : task.result?.model
  const previous = modelKey(saved)
  const selected = pendingModel ?? previous
  const options = new Map(models.map(model => [modelKey(model), model]))
  const reasoning = options.get(selected || modelKey(conversation?.runtime?.model ?? defaultModel))?.reasoning === true
  if (saved && !options.has(previous)) options.set(previous, saved)
  const choices = [['', '跟随 Pi 默认'], ...Array.from(options, ([key, model]) => [key, `${model.name || model.id} · ${model.provider}`])]

  async function run(action) {
    if (locked || locks.current.has(id)) return
    locks.current.add(id)
    update({ busy: true, error: '' })
    try {
      await action()
      if (refresh) await refresh()
    } catch (e) {
      update({ error: e.message || '操作失败' })
    } finally {
      locks.current.delete(id)
      update({ busy: false, pendingModel: undefined })
    }
  }

  function changeModel(value) {
    if (running || receiptStatus || value === previous) return
    return run(async () => {
      update({ pendingModel: value })
      if (conversation) await conversation.action('thread', { threadId: 'current', expectedThread: conversation.runtime.threadId, model: JSON.parse(value || 'null') })
      else await request('/api/agent/task-model', {
        id, status, updatedAt, previous: JSON.parse(previous || 'null'), model: JSON.parse(value || 'null'),
      })
      if (!options.get(value)?.reasoning) update({ thinking: '' })
    })
  }

  function addFiles(event) {
    const input = event.currentTarget
    const next = [...files, ...input.files]
    input.value = ''
    if (locked || locks.current.has(id)) return
    if (next.length > 3) return update({ error: '最多添加 3 个附件' })
    if (next.reduce((sum, file) => sum + file.size, 0) > 3 * 1024 * 1024) return update({ error: '附件合计不能超过 3 MB' })
    if (next.some(file => !fileType(file))) return update({ error: '仅支持 PNG、JPEG、WebP、TXT 和 MD 文件' })
    update({ files: next, error: '' })
    setExpanded(null)
  }

  function reference(value) {
    update({ referenceWorkId: String(value), error: '' })
    setExpanded(null)
  }

  const prompt = !conversation && task.restartPrompt
  const schedule = !conversation && status === 'awaiting_login' && task.result?.waitReason === 'schedule' && task.result.schedule
  const scheduleDraft = drafts.get(id)?.scheduleDraft ?? schedule?.at
  const restartDisabled = locked || running || Boolean(receiptStatus) || mode !== 'auto' || hasItems || Boolean(reply)

  async function postReply(body, attachments = []) {
    const origin = session.current
    onSelect(id)
    setExpanded(null)
    const result = await request('/api/agent/reply', {
      id, status, updatedAt, ...body,
      ...(attachments.length ? { attachments: await Promise.all(attachments.map(encodeFile)) } : {}),
    })
    const next = result.task?.id
    if (origin === session.current && next && next !== id && (body.restartId || result.action === 'retry')) onSelect(next)
  }

  function restart(label, account, restartProfileId) {
    if (restartDisabled) return
    document.getElementById('agent-reply-input')?.focus({ preventScroll: true })
    return run(() => postReply({ reply: label, restartId: prompt.id, restartAccount: account, restartProfileId }))
  }

  function send(event) {
    event.preventDefault()
    if (!canSubmit) return
    return run(async () => {
      if (conversation) {
        await conversation.action('messages', { text: reply.trim(), threadId: conversation.runtime.threadId, ...mentions,
          ...(conversation.workId && { workId: conversation.workId }), ...(conversation.handoffId && { handoffId: conversation.handoffId }),
          ...(reasoning && thinking && { thinking }) })
        update({ reply: '' })
        return
      }
      await postReply({
        reply: reply.trim(), ...mentions, ...fields,
        ...(reasoning && thinking ? { thinking } : {}),
        ...(referenceWorkId ? { referenceWorkId } : {}),
      }, files)
      update({ reply: '', files: [], referenceWorkId: '' })
    })
  }

  return <form className="agent-reply task-composer" onSubmit={send}>
    {loadError && <p className="form-error" role="alert">无法读取模型列表 <Action onClick={() => {
      setLoadError(false)
      setAttempt(n => n + 1)
    }}>重试</Action></p>}
    <FormError message={error} />
    {schedule && !prompt && <div className="task-restart">
      <label>调整定时（北京时间）<input type="datetime-local" value={scheduleDraft} disabled={restartDisabled}
        onChange={event => update({ scheduleDraft: event.target.value })} /></label>
      <Action className="btn btn-primary btn-sm" disabled={restartDisabled || !scheduleDraft} onClick={() => run(async () => {
        await request('/api/agent/reschedule', { id, status, updatedAt, previous: schedule.at, at: scheduleDraft })
        update({ scheduleDraft: undefined })
      })}>确认时间并继续原页</Action>
    </div>}
    {prompt?.id && Object.hasOwn(restartActions, prompt.kind) && <RestartPrompt key={JSON.stringify([id, prompt.id, prompt.kind])}
      prompt={prompt} request={request} disabled={restartDisabled} onReply={restart} />}
    <div className="agent-reply-box" key={id}>
      <MentionInput id={conversation?.inputId || 'agent-reply-input'} aria-label={conversation?.label || '回复 Bot'} rows={2}
        maxLength={conversation ? 4000 : 500} disabled={conversation?.unavailable} value={reply} readOnly={busy}
        canSubmit={canSubmit} onChange={reply => update({ reply })} />
      {hasItems && <div className="task-composer-items">
        {files.map((file, i) => <Action key={i} className="btn btn-soft btn-sm" disabled={locked} aria-label={`移除附件 ${file.name}`}
          onClick={() => update({ files: files.filter((_, n) => n !== i), error: '' })}>
          <span>{file.name}</span> ×</Action>)}
        {referenceWorkId && <Action className="btn btn-soft btn-sm" disabled={locked} aria-label="移除作品引用" onClick={() => reference('')}>
          <span>引用 · {works.get(referenceWorkId)?.title || referenceWorkId}</span> ×</Action>}
      </div>}
      {expanded === id && <div className="task-composer-items" id="task-composer-add">
        <input hidden type="file" multiple ref={filesInput} accept=".png,.jpg,.jpeg,.webp,.txt,.md" onChange={addFiles} />
        <input hidden type="file" multiple ref={imagesInput} accept="image/png,image/jpeg,image/webp" onChange={addFiles} />
        <Action disabled={locked} onClick={() => filesInput.current.click()}>文件</Action>
        <Action disabled={locked} onClick={() => imagesInput.current.click()}>图片</Action>
        <SelectControl label="关联已有作品" value="" disabled={locked || !works.size} emptyLabel="关联已有作品"
          choices={Array.from(works, ([key, work]) => [String(key), work.title || String(key)])} onValueChange={reference} />
        {task.workId && <Action disabled={locked} onClick={() => reference(task.workId)}>任务引用</Action>}
      </div>}
      {actions.length > 0 && <div className="task-composer-items task-composer-delegation">
        <SelectControl label="委派动作" choices={[['', '不委派'], ...actions]} value={fields.delegation || ''}
          disabled={locked || running} onValueChange={setSelectedTool} />
      </div>}
      <div className="task-composer-bar">
        {!conversation && <Action className="btn btn-pill task-composer-plus" aria-label="添加附件或引用" aria-expanded={expanded === id}
          disabled={locked} onClick={() => setExpanded(expanded === id ? null : id)}>+</Action>}
        <SelectControl label={conversation ? '会话模型' : '任务模型'} className="task-composer-model" data-agent-model={conversation ? undefined : id} choices={choices} value={selected}
          disabled={locked || running || Boolean(receiptStatus)} onValueChange={changeModel} />
        {reasoning && <SelectControl label="思考强度" choices={levels} value={thinking} disabled={locked}
          onValueChange={value => update({ thinking: value })} />}
        {!conversation && <SelectControl label="对话模式" choices={modes} value={fields.mode || mode} disabled={locked || forced}
          onValueChange={value => update({ mode: value })} />}
        {running ? <Action className="btn btn-primary agent-send" aria-label="停止" disabled={locked}
          onClick={() => run(() => conversation ? conversation.action('interrupt', { threadId: conversation.runtime.threadId, handoffId: conversation.handoffId }) : request('/api/agent/stop-turn', { id, status, updatedAt }))}>
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="2" fill="currentColor" /></svg>
        </Action> : <button type="submit" className="btn btn-primary agent-send" aria-label="发送" disabled={!canSubmit}>
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V4m-6 6 6-6 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
        </button>}
      </div>
    </div>
    {children && <div className="agent-reply-settings" key={`actions-${id}`}>{children}</div>}
  </form>
}
