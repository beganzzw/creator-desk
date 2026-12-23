import { scheduleCaption } from './publish-schedule.mjs'
import React, { useEffect, useRef, useState } from 'react'
import { useDesk } from './shared'
import { Action } from './ViewParts'
import { useWrite } from './HandoffDialog'
import AgentSession from './AgentSession'
import BotConversation, { BotRuntimeControls, handoffChatBots, localBotIds, useBotRuntimes, useBotRuntimeStream } from './BotConversation'

const handoffLabels = { manual: '待手动处理', queued: '待接单', running: '处理中', done: '已完成', failed: '失败', cancelled: '已取消' }
const groups = [['queued', '待接单'], ['running', '执行中'], ['attention', '需人工处理'], ['review', '待验收'], ['ended', '已结束']]
const handoffsPath = '/api/agent/handoffs'
const rosterPath = '/api/agent/handoff-bots'
function publishBot(task) { return task.botId || (task.autoStart === true ? 'pi-local' : 'legacy-publish') }
function publishGroup(task) {
  if (task.receiptChecking) return 'running'
  if (['awaiting_login', 'awaiting_user'].includes(task.status) || task.awaitingUpload || task.canResume || task.canCheckPublished) return 'attention'
  return ['queued', 'running'].includes(task.status) ? task.status : 'ended'
}
function handoffState(task, executing = false) {
  const repair = task.packet?.botProfile?.resultType === 'media-repair'
  if (executing || task.status === 'running') return { group: 'running', status: 'running',
    label: executing ? (repair ? '正在修复素材…' : '执行质检中…') : '处理中' }
  if (repair) {
    if (task.status === 'done') return { group: task.report?.items?.some(item => item.status === 'failed') ? 'attention' : 'ended',
      status: task.report?.items?.some(item => item.status === 'failed') ? 'failed' : 'done', label: '已修复' }
    return { group: task.status === 'manual' || task.status === 'queued' ? (task.status === 'queued' ? 'queued' : 'attention') : 'ended',
      status: task.status === 'manual' ? 'awaiting_user' : task.status, label: handoffLabels[task.status] ?? task.status }
  }
  if (task.status === 'done' && task.report && !task.review) return { group: 'review', status: 'awaiting_user', label: '待验收' }
  if (task.review) return { group: 'ended', status: task.review.decision === 'accepted' ? 'done' : 'failed', label: task.review.decision === 'accepted' ? '已验收' : '已退回' }
  return { group: task.status === 'manual' ? 'attention' : task.status === 'queued' ? 'queued' : 'ended',
    status: task.status === 'manual' ? 'awaiting_user' : task.status, label: handoffLabels[task.status] ?? task.status }
}
function useBotFeed(request, version) {
  const [bots, setBots] = useState([])
  const [handoffs, setHandoffs] = useState([])
  const [ready, setReady] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    const list = (path, key) => request(path, undefined, controller.signal).then(data => {
      if (!Array.isArray(data[key])) throw new Error('服务未返回有效列表。')
      return data[key]
    })
    Promise.allSettled([list(rosterPath, 'bots'), list(`${handoffsPath}?scope=all`, 'handoffs')]).then(([registry, tasks]) => {
      if (controller.signal.aborted) return
      const errors = []
      if (registry.status === 'fulfilled') setBots(registry.value)
      else errors.push(`无法读取 Bot：${registry.reason.message}`)
      if (tasks.status === 'fulfilled') { setHandoffs(tasks.value); setReady(true) }
      else errors.push(`无法读取交接任务：${tasks.reason.message}`)
      setError(errors.join(' '))
      setLoading(false)
    })
    return () => controller.abort()
  }, [request, version, attempt])
  useEffect(() => {
    if (!handoffs.some(task => task.status === 'running')) return
    const timer = setInterval(() => {
      if (document.hidden || document.activeElement?.closest('input, select, textarea, [contenteditable=true], .filter-select-content') ||
          window.getSelection()?.isCollapsed === false) return
      // Worker leases can expire without a database write or a catalog version change.
      setAttempt(value => value + 1)
    }, 15000)
    return () => clearInterval(timer)
  }, [handoffs])
  function update(handoff) {
    setHandoffs(items => [handoff, ...items.filter(item => item.id !== handoff.id)])
  }
  return { bots, handoffs, ready, loading, error, update, reload: () => setAttempt(value => value + 1) }
}

export function AgentQueue({ runningSessions, onReport, pendingAgentActions, request, refresh, filter = {}, setFilter }) {
  const { catalog, platform, publishTasks: tasks, schedulesByTask, live } = useDesk()
  const feed = useBotFeed(request, catalog.agentVersion)
  const runtimeFeed = useBotRuntimes(request, catalog.agentVersion)
  const write = useWrite({ concurrent: true })
  const rechecks = useRef(new Map())
  const repairs = useRef(new Map())
  const recheckRepairs = useRef(new Map())
  const [sessionId, setSessionId] = useState(filter.messageTask?.id || '')
  useEffect(() => {
    if (filter.messageTask) setSessionId(filter.messageTask.id)
  }, [filter.messageTask])
  const reviewActive = filter.bot === 'local-review'
  const conversationActive = !reviewActive && filter.botChat === true && localBotIds.has(filter.bot)
  const manualTasks = tasks.filter(task => task.status === 'queued' && task.autoStart !== true)
  const registry = new Map((catalog.agentBots ?? []).map(bot => [bot.id, bot]))
  for (const bot of feed.bots) if (bot.id !== 'pi-local') registry.set(bot.id, bot)
  if (!registry.has('local-review')) registry.set('local-review', { id: 'local-review', name: '复盘 Bot', workspace: 'review' })
  const bots = [...registry.values()].map(bot => ({ ...bot, runtime: runtimeFeed.runtimes[bot.id], runningSessions })).sort((a, b) => {
    const rank = id => id === 'pi-local' ? 0 : id === 'local-quality' ? 1 : 2
    return rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, 'zh-CN')
  })
  const worksById = new Map((catalog.works ?? []).map(work => [work.id, work]))
  const entries = [
    ...tasks.map(task => {
      const channel = worksById.get(task.workId)?.channels[task.platform]
      const schedule = live.has(channel?.status) || channel?.publishedAt ? null : schedulesByTask.get(task)
      const label = task.issueResolution ? (task.issueResolution.decision==='handled' ? '失败 · 已处理' : '失败 · 已忽略') : schedule ? scheduleCaption(schedule) : task.result?.schedule && task.result.receipt?.status === 'published' ? '已发布' : undefined
      return { id: task.id, workId: task.workId, botId: publishBot(task), group: publishGroup(task), kind: 'publish', task, schedule, label }
    }),
    ...feed.handoffs.map(task => ({ id: task.id, workId: task.workId, botId: task.botId || 'manual', kind: 'handoff', task,
      ...handoffState(task, write.isPending(`quality:${task.id}`)) })),
  ]
  const historyStates = catalog.sessionHistory || {}
  const reports = (catalog.reviewSessions || []).filter(t => worksById.has(t.workId)).map(task => ({ id:task.id, workId:task.workId, botId:'local-review', task, kind:'review',
    group:task.status === 'running' ? 'running' : 'ended', at:task.updatedAt, label:handoffLabels[task.status] || task.status }))
  const groupedEntries = entries.filter(entry => historyStates[entry.id] !== 'deleted').map(item => ({ ...item, at: item.task?.updatedAt }))
  const currentEntries = groupedEntries.filter(entry => !historyStates[entry.id])
  const targeted = filter.messageTask?.id === sessionId
  const activeSession = groupedEntries.find(item => item.id === sessionId) || (targeted ? null :
    currentEntries.find(item => item.group === 'attention') ||
    currentEntries.find(item => item.group === 'running') || currentEntries[0])
  const visibleTask = useRef()
  visibleTask.current = reviewActive || conversationActive ? null : activeSession?.id
  function handoffBot(id) { return feed.handoffs.find(task => task.id === id)?.botId || 'manual' }
  function act(target, operation, scope) {
    void write.run(target, async () => {
      const { handoff } = await operation()
      feed.update(handoff)
      await refresh()
    }, { scope })
  }
  function update(id, status, result) { act(id, () => request(`${handoffsPath}/update`, { id, status, result }), handoffBot(id)) }
  function review(id, decision, note) { act(id, () => request(`${handoffsPath}/update`, { id, action: 'review', decision, note }), handoffBot(id)) }
  function quality(id) { act(`quality:${id}`, () => request(`${handoffsPath}/quality`, { id }), 'local-quality') }
  function recheck(id) {
    if (!rechecks.current.has(id)) rechecks.current.set(id, crypto.randomUUID())
    act(id, async () => {
      const result = await request(`${handoffsPath}/recheck`, { id, requestId: rechecks.current.get(id) })
      rechecks.current.delete(id)
      if (visibleTask.current === id) setSessionId(result.handoff.id)
      return result
    }, handoffBot(id))
  }
  function repair(id) {
    if (!repairs.current.has(id)) repairs.current.set(id, crypto.randomUUID())
    act(`repair:${id}`, async () => {
      try {
        const result = await request(`${handoffsPath}/repair`, { id, requestId: repairs.current.get(id) })
        if (visibleTask.current === id) setSessionId(result.handoff.id)
        return result
      } finally { repairs.current.delete(id) }
    }, 'local-repair')
  }
  function recheckRepair(id) {
    if (!recheckRepairs.current.has(id)) recheckRepairs.current.set(id, crypto.randomUUID())
    act(`recheck-repair:${id}`, async () => {
      try {
        const result = await request(`${handoffsPath}/quality-from-repair`, { id, requestId: recheckRepairs.current.get(id) })
        if (visibleTask.current === id) setSessionId(result.handoff.id)
        return result
      } finally { recheckRepairs.current.delete(id) }
    }, 'local-quality')
  }
  async function publishAction(id, path, body = {}) {
    const task = tasks.find(task => task.id === id)
    await write.run(`publish:${id}`, async () => {
      await request(path, { id, ...body })
      await refresh()
    }, { scope: task ? publishBot(task) : 'legacy-publish' })
  }
  const activeId = activeSession?.id
  const handoffTargets = [activeId, `quality:${activeId}`, `repair:${activeId}`, `recheck-repair:${activeId}`]
  const handoffProps = {
    disabled: write.isPending(activeId) || write.isPending(`quality:${activeId}`),
    executing: write.isPending(`quality:${activeId}`), repairing: write.isPending(`repair:${activeId}`),
    rechecking: write.isPending(`recheck-repair:${activeId}`),
    error: handoffTargets.map(target => write.errorFor(target)).filter(Boolean).join(' '),
    onUpdate: update, onReview: review, onQuality: quality, onRecheck: recheck, onRepair: repair, onRecheckRepair: recheckRepair }
  const checkingIds = new Set(tasks.filter(task => task.receiptChecking).map(task => task.id))
  async function changeHistory(entry, action) {
    const items = Array.isArray(entry) ? entry : [entry]
    const record = item => ({id:item.id,kind:item.kind,previous:historyStates[item.id] || 'active',updatedAt:item.task.updatedAt})
    const payload = action === 'retention' ? {action,days:entry.days,previous:entry.previous,confirm:true}
      : Array.isArray(entry) ? {action,items:items.map(record)} : {action,...record(entry)}
    await request('/api/agent/session-history',payload)
    if (action !== 'restore' && items.some(item=>item.id===visibleTask.current)) setSessionId('')
    await refresh({quiet:true})
  }
  function selectTask(id) {
    const report = reports.find(item => item.id === id)
    if (report) return onReport(report.workId, id)
    setSessionId(id)
    if (reviewActive || conversationActive) setFilter({ ...filter, bot: '', botChat: false })
  }
  function selectBot(id) {
    if (id === 'local-review') {
      setFilter({ ...filter, bot: id, reviewView: '' })
      return
    }
    const first = currentEntries.find(item => item.botId === id)
    if (first) selectTask(first.id)
    else if (localBotIds.has(id)) setFilter({ ...filter, bot: id, botChat: true })
  }
  const selectedBotId = reviewActive || conversationActive ? filter.bot : activeSession?.botId || bots[0]?.id
  const selectedBot = bots.find(bot => bot.id === selectedBotId)
  const currentRuntime = runtimeFeed.runtimes[selectedBotId]
  const handoffChat = activeSession?.kind === 'handoff' && handoffChatBots.has(activeSession.botId)
  useBotRuntimeStream(reviewActive || conversationActive || handoffChat ? selectedBotId : null, runtimeFeed.merge)
  async function runtimeAction(id, operation, body) {
    const result = await runtimeFeed.action(id, operation, body)
    void refresh({ quiet: true })
    return result
  }
  const [threadError, setThreadError] = useState('')
  const activeBotRef = useRef()
  activeBotRef.current = selectedBotId
  async function openThread(threadId, targetBot = selectedBotId) {
    const originBot = selectedBotId
    const targetRuntime = runtimeFeed.runtimes[targetBot]
    setThreadError('')
    const originTask = visibleTask.current
    try {
      if (threadId !== undefined && (threadId !== targetRuntime?.threadId || targetRuntime?.status === 'stopped')) {
        await runtimeAction(targetBot, 'thread', { threadId, expectedThread: targetRuntime?.threadId })
      }
      if (activeBotRef.current !== originBot || visibleTask.current !== originTask) return
      setFilter({ ...filter, bot: targetBot, botChat: true, ...(targetBot === 'local-review' ? { reviewView: 'chat' } : {}),
        ...((threadId === null || originBot !== targetBot) && { conversationWork: '', reviewWork: '' }) })
    } catch (error) { setThreadError(error.message) }
  }
  const draftsRef = useRef(new Map())
  const conversation = selectedBot && localBotIds.has(selectedBot.id) ? <BotConversation bot={selectedBot} runtime={currentRuntime}
    works={catalog.works} draftsRef={draftsRef} request={request} action={runtimeAction}
    workId={reviewActive ? filter.reviewWork || '' : filter.conversationWork || ''}
    onWorkChange={value => setFilter({ ...filter, [reviewActive ? 'reviewWork' : 'conversationWork']: value })} /> : null
  return <div className="bot-workbench">
    <h1 className="sr-only">Bot 工作台</h1>
    {targeted && !activeSession && feed.ready && !feed.loading && <p className="form-error" role="alert">找不到消息对应的任务。</p>}
    {threadError && <p className="form-error" role="alert">{threadError}</p>}
    {runtimeFeed.error && <p className="form-error" role="alert">{runtimeFeed.error}</p>}
    {feed.error && <p className="form-error" role="alert">{feed.error}</p>}
    {activeSession?.kind === 'publish' && write.errorFor(`publish:${activeId}`) && <p className="form-error" role="alert">
      {write.errorFor(`publish:${activeId}`)}
    </p>}
    <AgentSession historyStates={historyStates} onHistory={changeHistory} entries={[...groupedEntries,...reports].map(entry => ({ ...entry, phase: runningSessions == null ? (entry.group === 'running' ? 'running' : null) : runningSessions[entry.id] }))} bots={bots} groups={groups} activeId={activeSession?.id ?? ''}
      workspaceActive={reviewActive || conversationActive}
      workspaceKind="conversation"
      workspaceLabel={reviewActive ? '复盘 Bot 工作区' : `${selectedBot?.name || 'Bot'}独立会话工作区`}
      workspace={reviewActive || conversationActive ? conversation : null}
      onThread={openThread} canCreate={!!currentRuntime && currentRuntime.enabled !== false && !runtimeFeed.pending[selectedBotId] && !['running','starting','stopping'].includes(currentRuntime.status)}
      controls={<div className="sp-controls">
        {selectedBot && localBotIds.has(selectedBot.id) && !reviewActive && <Action className="sp-button" onClick={() => openThread()}>独立会话</Action>}
        <BotRuntimeControls bot={selectedBot} runtime={currentRuntime} pending={runtimeFeed.pending[selectedBotId]} action={runtimeAction} />
      </div>}
      activeBotId={selectedBotId} onBotSelect={selectBot}
      onSelect={selectTask} works={worksById} platformName={id => platform(id)?.name ?? id}
      request={request} refresh={refresh} runtimeFeed={handoffChat ? runtimeFeed : null}
      disabled={activeSession?.kind === 'publish' && (write.busyFor(activeSession.botId) || pendingAgentActions?.has(activeId))}
      loading={feed.loading} handoffProps={handoffProps}
      checkingIds={checkingIds}
      onCheck={(id, manual) => publishAction(id, '/api/agent/check-receipt', { manualPublished: manual })}
      onStart={id => publishAction(id, '/api/agent/start')}
      onCancel={id => publishAction(id, '/api/agent/tasks/update', { status: 'cancelled', message: '用户在工作台取消任务' })}
      onRemove={id => publishAction(id, '/api/agent/tasks/remove')}
    />
    {!reviewActive && !conversationActive && manualTasks.length > 0 && <section className="agent-prompt-card" aria-label="手动处理备用指令"><div hidden>
      <code id="agent-prompt-code">请用 creator-desk-agent 技能处理以下任务 ID：{manualTasks.map(task => task.id).join('、')}。逐项确认任务仍在等待手动启动，用 ego-browser 填好表单并核对，停在最终「发布」按钮前，由我手动发布。</code>
    </div><Action className="btn btn-pill" data-copy-agent-prompt="">复制备用指令</Action></section>}
  </div>
}
