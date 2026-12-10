import React, { useEffect, useRef, useState } from 'react'
import { Logo, useDesk } from './shared'
import { Action, FilterSelect, Kpi, PageHead, WorkCardHeading, groupByWork } from './ViewParts'
import { HandoffRecord, useWrite } from './HandoffDialog'

const activeStatuses = new Set(['queued', 'running', 'awaiting_login', 'awaiting_user'])
const taskLabels = { queued: '待接单', running: '准备发布中', awaiting_login: '待登录', awaiting_user: '待确认发布结果', done: '已完成', failed: '失败', cancelled: '已取消' }
const botStatusLabels = { running: '运行中', ready: '就绪', unbound: '未绑定频道', unavailable: '不可用' }
const resultTypeLabels = { 'media-quality': '素材质检', 'media-repair': '素材修复' }
const handoffLabels = { manual: '待手动处理', queued: '待接单', running: '处理中', done: '已完成', failed: '失败', cancelled: '已取消' }
const groups = [['queued', '待接单'], ['running', '执行中'], ['attention', '需人工处理'], ['review', '待验收'], ['ended', '已结束']]
const handoffsPath = '/api/agent/handoffs'
const rosterPath = '/api/agent/handoff-bots'
const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function receiptUrl(value) {
  try { const parsed = new URL(value); return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : '' }
  catch { return '' }
}
function modelLabel({ provider, id, name }) {
  return name && name !== id ? `${name}（${provider} / ${id}）` : `${provider} / ${id}`
}
function publishBot(task) { return task.botId || (task.autoStart === true ? 'pi-local' : 'legacy-publish') }
function publishGroup(task) {
  if (task.receiptChecking) return 'running'
  if (['awaiting_login', 'awaiting_user'].includes(task.status) || task.canResume || task.canCheckPublished) return 'attention'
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
function when(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : timeFormat.format(date)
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

function TaskRow({ task, disabled }) {
  const { catalog, platform, shortDate } = useDesk()
  const { taskSpaceId, pageLabel, message, model, receiptNextCheckAt, receiptImmediate, botBinding, accountBinding } = task.result ?? {}
  const botName = catalog.agentBots?.find(bot => bot.id === publishBot(task))?.name ??
    (publishBot(task) === 'pi-local' ? 'Pi 发布 Bot' : '历史发布任务')
  const login = task.status === 'awaiting_login'
  const recover = login && (task.result?.resumeFromCheckpoint || task.result?.resumeFromPage)
  const interrupted = task.status === 'failed' && (task.canResume || task.canCheckPublished)
  const canContinue = login || task.canResume === true
  const manualStart = task.status === 'queued' && task.autoStart !== true
  const active = activeStatuses.has(task.status)
  const autoReceipt = task.status === 'awaiting_user' && task.autoStart === true
  const checking = task.receiptChecking === true
  const statusLabel = autoReceipt ? (checking ? '正在核对' : '待确认发布结果') : login ? (recover ? '待继续' : '待登录') : interrupted ? '准备中断' : task.status === 'queued' && task.autoStart === true ? '等待自动启动' : taskLabels[task.status] ?? task.statusLabel
  const retryTime = receiptNextCheckAt ? (receiptNextCheckAt <= Date.now() ? '即将核对' : new Date(receiptNextCheckAt).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  })) : ''
  const receipt = task.status === 'done' ? task.result?.receipt ?? task.details?.channel : null
  const receiptTime = receipt?.submittedAt || receipt?.publishedAt
  const publicUrl = receiptUrl(receipt?.url)
  const lines = typeof message === 'string' ? message.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []
  const lead = (lines.find(line => /^【?(?:受阻原因|失败原因|核对受阻)/.test(line)) || lines[0] || '').replace(/^【|】$/g, '')
  const headline = lead.length > 220 ? lead.slice(0, 220) + '…' : lead
  return <div className="agent-task-row" data-publish-task={task.id}>
    <div className="plat-cell"><Logo id={task.platform} small /><span>{platform(task.platform)?.name ?? task.platform}</span></div>
    <div><span className={`agent-status ${checking ? 'running' : interrupted ? 'awaiting_login' : task.status}`}>{statusLabel}</span><div className="work-sub">{task.mode === 'receipt' || task.result?.receiptRecovery ? '发布回执' : '发布准备'}</div></div>
    <div>
      {headline && !checking && !receipt && <div className="agent-msg">{headline}</div>}
      {canContinue && task.materialChanged && <div className="work-sub">本地素材已更新，继续时将按最新文案覆盖原草稿</div>}
      {autoReceipt && !checking && !receiptImmediate && retryTime && <div className="work-sub">下次核对 {retryTime}</div>}
      {receiptTime && <div className="work-sub">平台回执 · {[catalog.states[receipt.status], receipt.account, receiptTime.replace('T', ' ')].filter(Boolean).join(' · ')} {publicUrl && <a href={publicUrl} className="asset-link" target="_blank" rel="noopener noreferrer">公开页 ↗</a>}</div>}
      {task.note && <div className="work-sub">要求：{task.note}</div>}
      <div className="work-sub">执行器 · {[botName, !accountBinding && botBinding?.account].filter(Boolean).join(' · ')}</div>
      {accountBinding && <div className="work-sub">目标账号 · {accountBinding.account} · 登录环境 {accountBinding.profileName}</div>}
      <details className="bot-publish-details"><summary>执行记录</summary>
        <div className="bot-publish-log">
          {message && <p className="bot-publish-message">{message}</p>}
          <dl className="bot-publish-facts">
            {(taskSpaceId != null || pageLabel) && <div><dt>浏览器空间</dt><dd>{[taskSpaceId != null && `#${taskSpaceId}`, pageLabel].filter(Boolean).join(' · ')}</dd></div>}
            {accountBinding && <div><dt>账号身份</dt><dd>{accountBinding.nativeType} · {accountBinding.nativeId} · 环境 {accountBinding.profileId}</dd></div>}
            <div><dt>模型</dt><dd>{model ? modelLabel(model) : '跟随 Pi 默认'}</dd></div>
            <div><dt>更新于</dt><dd>{shortDate(task.updatedAt)}</dd></div>
            <div><dt>任务 ID</dt><dd>{task.id}</dd></div>
          </dl>
        </div>
      </details>
    </div>
    <div className="row-actions">
      {task.canCheckPublished && <Action className="btn btn-soft btn-sm" data-agent-check={task.id} data-manual-published="1" disabled={disabled}>核对已发</Action>}
      {canContinue && (task.materialChanged
        ? <Action className="btn btn-primary btn-sm" data-agent-resume={task.id} data-refresh-materials="1" disabled={disabled}>{interrupted || task.result?.resumeFromPage ? '用最新素材继续原页' : '用最新素材继续'}</Action>
        : <Action className="btn btn-primary btn-sm" data-agent-resume={task.id} disabled={disabled}>{task.result?.resumeFromCheckpoint ? '继续原草稿' : interrupted || task.result?.resumeFromPage ? '继续原页' : '已登录，继续填写'}</Action>)}
      {manualStart && <Action data-agent-start={task.id} disabled={disabled}>启动 Bot</Action>}
      {(canContinue || manualStart) && <Action data-agent-model={task.id} aria-haspopup="dialog" disabled={disabled}>改模型</Action>}
      {task.status === 'awaiting_user' && <Action className="btn btn-soft btn-sm" data-agent-check={task.id} disabled={disabled || checking || receiptImmediate}>立即核对</Action>}
      {task.status === 'awaiting_user' && <Action className="text-button launch-btn" data-edit={task.workId} data-channel={task.platform}>手动登记回执</Action>}
      {active ? <Action data-agent-cancel={task.id} disabled={disabled}>取消</Action> : <Action data-agent-remove={task.id}>移出</Action>}
    </div>
  </div>
}

function BotRoster({ bots, items, selected, select, pendingAgentActions, loaded }) {
  const pi = bots.find(bot => bot.id === 'pi-local')
  return <section className="bot-roster" aria-label="Bot 列表">
    {bots.map(bot => {
      const count = items.filter(item => item.botId === bot.id && item.group !== 'ended').length
      const running = items.some(item => item.botId === bot.id && item.group === 'running')
      const label = bot.id === 'pi-local' ? running ? '任务执行中' : botStatusLabels[bot.status] ?? bot.status
        : !bot.enabled ? '已停用' : running ? '任务执行中' : (bot.id === 'local-quality' || bot.id === 'local-repair') ? '本机执行' : '已注册'
      return <article className="bot-roster-row" key={bot.id} data-bot-id={bot.id} data-selected={selected === bot.id || undefined}>
        <div className="bot-roster-name"><strong>{bot.name}</strong><span className="work-sub">{label}</span></div>
        <div className="bot-roster-purpose">{bot.profile?.purpose && <span>{bot.profile.purpose}</span>}
          {bot.binding?.account && <span className="work-sub">YouTube · {bot.binding.account}</span>}</div>
        <div className="bot-roster-actions"><span className="work-sub">{loaded ? `${count} 项未结束` : '任务读取中…'}</span>
          <Action className="btn btn-pill btn-sm" aria-pressed={selected === bot.id} onClick={() => select(selected === bot.id ? '' : bot.id)}>查看任务</Action>
          {bot.id === 'pi-local' && <Action className="text-button" data-agent-bind-bot={pi.id} disabled={pendingAgentActions?.has(pi.id) || pi.status === 'unavailable'}>
            {pendingAgentActions?.has(pi.id) ? '绑定中…' : pi.binding ? '重新绑定频道' : '绑定当前频道'}</Action>}</div>
      </article>
    })}
  </section>
}

export function AgentQueue({ pendingAgentActions, request, refresh }) {
  const { catalog, platform } = useDesk()
  const feed = useBotFeed(request, catalog.agentVersion)
  const write = useWrite()
  const rechecks = useRef(new Map())
  const repairs = useRef(new Map())
  const recheckRepairs = useRef(new Map())
  const [botId, setBotId] = useState('')
  const [state, setState] = useState('')
  const [expanded, setExpanded] = useState(new Set())
  const tasks = catalog.agentTasks ?? []
  const manualTasks = tasks.filter(task => task.status === 'queued' && task.autoStart !== true)
  const registry = new Map((catalog.agentBots ?? []).map(bot => [bot.id, bot]))
  for (const bot of feed.bots) if (bot.id !== 'pi-local') registry.set(bot.id, bot)
  const bots = [...registry.values()].sort((a, b) => {
    const rank = id => id === 'pi-local' ? 0 : id === 'local-quality' ? 1 : 2
    return rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, 'zh-CN')
  })
  const entries = [
    ...tasks.map(task => ({ id: task.id, workId: task.workId, botId: publishBot(task), group: publishGroup(task), kind: 'publish', task })),
    ...feed.handoffs.map(task => ({ id: task.id, workId: task.workId, botId: task.botId || 'manual', kind: 'handoff', task,
      ...handoffState(task, write.target === `quality:${task.id}`) })),
  ]
  const selected = entries.filter(entry => !botId || entry.botId === botId)
  const visible = selected.filter(entry => !state || entry.group === state)
  const byWork = groupByWork(visible)
  const choices = [['', '全部 Bot'], ...bots.map(bot => [bot.id, bot.name])]
  for (const [id, label] of [['manual', '临时 Bot'], ['legacy-publish', '历史发布任务']]) {
    if (entries.some(item => item.botId === id)) choices.push([id, label])
  }
  for (const item of entries) if (!choices.some(([id]) => id === item.botId)) choices.push([item.botId, item.task.botName || item.botId])

  function act(id, operation) {
    void write.run(id, async () => {
      const { handoff } = await operation()
      feed.update(handoff)
      await refresh()
    })
  }
  function update(id, status, result) { act(id, () => request(`${handoffsPath}/update`, { id, status, result })) }
  function review(id, decision, note) { act(id, () => request(`${handoffsPath}/update`, { id, action: 'review', decision, note })) }
  function quality(id) { act(`quality:${id}`, () => request(`${handoffsPath}/quality`, { id })) }
  function recheck(id) {
    if (!rechecks.current.has(id)) rechecks.current.set(id, crypto.randomUUID())
    act(id, async () => {
      const result = await request(`${handoffsPath}/recheck`, { id, requestId: rechecks.current.get(id) })
      rechecks.current.delete(id)
      setExpanded(current => new Set([...current, result.handoff.id]))
      return result
    })
  }
  function repair(id) {
    if (!repairs.current.has(id)) repairs.current.set(id, crypto.randomUUID())
    act(`repair:${id}`, async () => {
      try {
        const result = await request(`${handoffsPath}/repair`, { id, requestId: repairs.current.get(id) })
        setExpanded(current => new Set([...current, result.handoff.id]))
        return result
      } finally { repairs.current.delete(id) }
    })
  }
  function recheckRepair(id) {
    if (!recheckRepairs.current.has(id)) recheckRepairs.current.set(id, crypto.randomUUID())
    act(`recheck-repair:${id}`, async () => {
      try {
        const result = await request(`${handoffsPath}/quality-from-repair`, { id, requestId: recheckRepairs.current.get(id) })
        setExpanded(current => new Set([...current, result.handoff.id]))
        return result
      } finally { recheckRepairs.current.delete(id) }
    })
  }
  function toggle(id, open) {
    setExpanded(current => {
      if (current.has(id) === open) return current
      const next = new Set(current)
      if (open) next.add(id); else next.delete(id)
      return next
    })
  }
  return <div className="bot-workbench">
    <PageHead title="Bot 工作台" actions={<Action className="btn btn-pill" data-manage-handoff-bots="" aria-haspopup="dialog">管理 Bot</Action>} />
    <BotRoster bots={bots} items={entries} selected={botId} select={setBotId} pendingAgentActions={pendingAgentActions} loaded={feed.ready} />
    <div className="bot-task-heading"><h2>任务</h2><Action disabled={feed.loading || write.busy} onClick={feed.reload}>刷新任务</Action></div>
    {feed.error && <p className="form-error" role="alert">{feed.error}</p>}
    <section className="g4 agent-kpis" aria-label="Bot 任务统计">
      {groups.map(([group, label]) => <Kpi key={group} label={label} value={feed.ready ? selected.filter(item => item.group === group).length : '—'} />)}
    </section>
    <div className="bot-task-filters">
      <FilterSelect name="botId" label="按 Bot 筛选任务" choices={choices} filter={{ botId }} setFilter={value => setBotId(value.botId)} />
      <FilterSelect name="state" label="按任务状态筛选" choices={[[ '', '全部任务' ], ...groups]} filter={{ state }} setFilter={value => setState(value.state)} />
      <span className="work-sub">{visible.length} 项任务</span>
    </div>
    {feed.loading && !feed.ready && <p className="work-sub" role="status">正在读取 Bot 和交接任务…</p>}
    {byWork.size ? <section className="agent-work-list" aria-label="Bot 任务列表">
      {[...byWork].map(([workId, items]) => <article key={workId} className="agent-work-card">
        <WorkCardHeading workId={workId}>{items.length} 条任务</WorkCardHeading>
        <div>{items.map(entry => entry.kind === 'publish'
          ? <TaskRow key={entry.id} task={entry.task} disabled={pendingAgentActions?.has(entry.id)} />
          : <details key={entry.id} className="bot-handoff-task" data-bot-task={entry.id} open={expanded.has(entry.id)}
              onToggle={event => toggle(entry.id, event.currentTarget.open)}>
            <summary><div className="bot-handoff-name"><strong>{entry.task.botName || '临时 Bot'}</strong>
              <span className="work-sub">{resultTypeLabels[entry.task.packet?.botProfile?.resultType] ?? '作品交接'}{entry.task.platform && ` · ${platform(entry.task.platform)?.name ?? entry.task.platform}`}</span></div>
              <span className={`agent-status ${entry.status}`}>{entry.label}</span>
              <span className="bot-handoff-instructions">{entry.task.instructions}</span>
              <time className="work-sub" dateTime={entry.task.updatedAt}>{when(entry.task.updatedAt)}</time>
              <span className="bot-task-chevron" aria-hidden="true">⌄</span></summary>
            <HandoffRecord handoff={entry.task} platformName={platform(entry.task.platform)?.name ?? entry.task.platform} showHeading={false}
              disabled={write.busy} executing={write.target === `quality:${entry.id}`}
              repairing={write.target === `repair:${entry.id}`} rechecking={write.target === `recheck-repair:${entry.id}`}
              error={write.errorFor(entry.id) || write.errorFor(`quality:${entry.id}`) || write.errorFor(`repair:${entry.id}`) || write.errorFor(`recheck-repair:${entry.id}`)}
              onUpdate={update} onReview={review} onQuality={quality} onRecheck={recheck} onRepair={repair} onRecheckRepair={recheckRepair} />
          </details>)}</div>
      </article>)}
    </section> : feed.ready && <p className="empty-state">当前筛选下暂无任务。</p>}
    {manualTasks.length > 0 && <section className="agent-prompt-card" aria-label="手动处理备用指令"><div hidden>
      <code id="agent-prompt-code">请用 creator-desk-agent 技能处理以下任务 ID：{manualTasks.map(task => task.id).join('、')}。逐项确认任务仍在等待手动启动，用 ego-browser 填好表单并核对，停在最终「发布」按钮前，由我手动发布。</code>
    </div><Action className="btn btn-pill" data-copy-agent-prompt="">复制备用指令</Action></section>}
  </div>
}
