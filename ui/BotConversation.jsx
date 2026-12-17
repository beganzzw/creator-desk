import { mentionName } from '../bot-mentions.mjs'
import React, { useEffect, useRef, useState } from 'react'
import { Action, FilterSelect } from './ViewParts'
import { FormError } from './FormControls'
import TaskComposer from './TaskComposer'
import BotAvatar from './BotAvatar'
import ResultContent from './ResultContent'

export const runtimeLabels = { stopped: '会话未启动', starting: '正在启动', ready: '会话待命', running: '正在回答', stopping: '正在停止', error: '会话异常' }
export const localBotIds = new Set(['pi-local', 'local-quality', 'local-repair', 'local-review'])
export const handoffChatBots = new Set(['local-quality', 'local-repair'])
const base = '/api/agent/bots'
const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const messageTime = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : clock.format(date) }

export function useBotRuntimeStream(id, merge) {
  useEffect(() => {
    if (!id) return
    const stream = new EventSource(`${base}/${encodeURIComponent(id)}/events`)
    stream.onmessage = event => {
      const { runtime } = JSON.parse(event.data)
      if (runtime?.id === id) merge(runtime)
    }
    return () => stream.close()
  }, [id, merge])
}

export function useBotRuntimes(request, version) {
  const [runtimes, setRuntimes] = useState({})
  const [error, setError] = useState('')
  const [pending, setPending] = useState({})
  const locks = useRef(new Set())
  const mounted = useRef(true)
  const expectedEpoch = useRef(null)
  expectedEpoch.current = typeof version === 'string' && /^[a-f0-9-]{36}-/.test(version) ? version.slice(0, 36) : null
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const merge = React.useCallback(runtime => {
    if (!runtime?.id || (expectedEpoch.current && runtime.runtimeEpoch && expectedEpoch.current !== runtime.runtimeEpoch)) return
    setRuntimes(current => {
      const previous = current[runtime.id]
      if (previous?.runtimeEpoch === runtime.runtimeEpoch && (previous?.runtimeRevision ?? -1) > (runtime.runtimeRevision ?? Number.MAX_SAFE_INTEGER)) return current
      return { ...current, [runtime.id]: runtime }
    })
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    request(`${base}/runtime`, undefined, controller.signal).then(result => {
      if (!Array.isArray(result.runtimes)) throw new Error('未取得有效的 Bot 会话状态。')
      if (!controller.signal.aborted) { result.runtimes.forEach(merge); setError('') }
    }).catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [request, version])
  async function action(id, action, body = {}) {
    if (locks.current.has(id)) throw new Error('Bot 正在处理其他请求。')
    locks.current.add(id)
    setPending(current => ({ ...current, [id]: action }))
    try {
      const result = await request(`${base}/${encodeURIComponent(id)}/${action}`, body)
      if (result.runtime?.id !== id) throw new Error('未取得有效的 Bot 会话状态。')
      if (mounted.current) { merge(result.runtime); setError('') }
      return result.runtime
    } finally {
      locks.current.delete(id)
      if (mounted.current) setPending(current => { const next = { ...current }; delete next[id]; return next })
    }
  }
  return { runtimes, error, pending, action, merge }
}

export function BotRuntimeControls({ bot, runtime, pending, action }) {
  const [error, setError] = useState('')
  useEffect(() => setError(''), [bot?.id])
  if (!bot || !localBotIds.has(bot.id)) return null
  const stopped = (!runtime || ['stopped', 'error'].includes(runtime.status)) && !runtime?.pid
  const canStop = Boolean(runtime?.pid || runtime?.workerActiveCount || (runtime && !stopped))
  const busy = Boolean(pending || ['starting', 'stopping'].includes(runtime?.status))
  async function run(name) {
    setError('')
    try { await action(bot.id, name) }
    catch (error) { setError(error.message) }
  }
  return <div className="bot-runtime-controls" aria-label={`${bot.name}运行控制`}>
    <span className="work-sub" role="status">{runtimeLabels[runtime?.status] || '正在读取会话状态'}
      {runtime?.workerActiveCount > 0 ? ` · ${runtime.workerActiveCount} 项任务执行中` : ''}</span>
    {stopped ? <Action className="btn btn-primary btn-sm" disabled={busy || !runtime} onClick={() => run('start')}>启动 {bot.name}</Action> : null}
    {canStop && <Action className="btn btn-pill btn-sm" disabled={busy} onClick={() => run('stop')}>停止 {bot.name}</Action>}
    <FormError message={error} />
  </div>
}

export default function BotConversation({ bot, runtime, works, workId = '', onWorkChange, action, request, draftsRef }) {
  const scroll = useRef(null)
  const id = bot.id
  const series = id === 'local-review' ? [...new Set(works.map(work => work.series).filter(Boolean))] : []
  const follow = useRef(true)
  useEffect(() => { follow.current = true }, [id, runtime?.threadId])
  const messages = (runtime?.messages || []).filter(message => !message.handoffId)
  const answering = runtime?.status === 'running' && !runtime.handoffId
  useEffect(() => {
    if (follow.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [id, runtime?.threadId, messages.length, runtime?.draft])
  const ready = runtime?.status === 'ready'
  return <div className="bot-conversation" aria-label={`${bot.name}独立会话`}>
    <header className="bot-conversation-head"><BotAvatar id={id} size={30} /><div><h2>{bot.name}</h2>
      <span className="work-sub">{runtimeLabels[runtime?.status] || '正在读取会话状态'}</span></div>
      <FilterSelect name="work" label="会话关联作品" choices={ [['', '不限定作品'], ...series.map(name => [`/series/${name}`, `系列 · ${name}`]), ...works.map(work => [work.id, work.title])] }
        filter={{ work: workId }} setFilter={next => onWorkChange?.(next.work)} />
      {runtime?.usage?.totalTokens > 0 && !runtime.messages?.at(-1)?.handoffId && <span className="agent-usage">{runtime.usage.totalTokens} tokens</span>}
      {runtime?.pid && <details className="bot-runtime-details"><summary>会话信息</summary><dl>
        <div><dt>进程</dt><dd>{runtime.pid}</dd></div>
        {runtime.sessionId && <div><dt>会话</dt><dd>{runtime.sessionId}</dd></div>}
      </dl></details>}
    </header>
    <div className="bot-conversation-messages" ref={scroll} onScroll={({currentTarget: el}) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48 }} aria-label={`${bot.name}消息记录`}>
      {messages.map((message, index) => <article key={message.id || `${message.at}-${index}`} className={`agent-msg-row ${message.role === 'user' ? 'user' : message.role === 'error' ? 'error' : 'bot'}`}>
        <div className="agent-msg-meta">{message.mentionId && <BotAvatar id={message.mentionId} size={18} />}
          <strong>{message.role === 'user' ? '你' : mentionName(message.mentionId) || (message.role === 'error' ? '未能回答' : bot.name)}</strong>
          {message.mentionId && message.role === 'error' && <span>未能回答</span>}
          {message.reviewSeries && <span>{message.reviewSeries}</span>}{message.model && <span>{message.model}</span>}{message.at && <time>{messageTime(message.at)}</time>}</div>
        <div className="agent-msg-body">{message.role === 'assistant' ? <ResultContent text={message.text} /> : message.text}</div>
      </article>)}
      {answering && <article className="agent-msg-row bot" role="status"><div className="agent-msg-meta"><strong>{mentionName(runtime.mentionId) || bot.name}</strong><span>正在回答</span></div>
        <div className="agent-msg-body bot-runtime-draft">{runtime.draft || '正在等待模型返回…'}</div></article>}
      {runtime?.error && !runtime.messages?.at(-1)?.handoffId && !(messages.at(-1)?.role === 'error' && messages.at(-1)?.text === runtime.error) && <FormError message={runtime.error} />}
      {!messages.length && !answering && <p className="empty-state">暂无会话记录。</p>}
    </div>
    <TaskComposer task={{ id: `${id}:${runtime?.threadId || ''}` }} request={request} answering={answering} draftsRef={draftsRef}
      disabled={!runtime || runtime.enabled === false || (!ready && !answering && runtime.status !== 'stopped')}
      conversation={{ runtime, action: (name, body) => {
        if (id === 'local-review' && name === 'messages' && body.workId?.startsWith('/series/')) {
          const { workId: scope, ...message } = body
          return action(id, name, { ...message, reviewSeries: scope.slice(8) })
        }
        return action(id, name, body)
      }, workId, inputId: `bot-message-${id}`, label: `发送给 ${bot.name}`, unavailable: !ready }} />
  </div>
}
