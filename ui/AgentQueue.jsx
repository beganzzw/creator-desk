import React from 'react'
import { Logo, useDesk } from './shared'
import { Action, Kpi, PageHead, WorkCardHeading, groupByWork } from './ViewParts'

const activeStatuses = new Set(['queued', 'running', 'awaiting_login', 'awaiting_user'])
const botStatusLabels = {
  running: '运行中',
  ready: '就绪',
  unbound: '未绑定',
  unavailable: '不可用',
}
const queueMetrics = [
  ['queued', '待 Agent 接单'],
  ['running', 'Agent 填写中'],
  ['awaiting_login', '待登录或继续'],
  ['awaiting_user', '待确认发布结果'],
  ['done', '已完成回写'],
]

function receiptUrl(value) {
  try {
    const parsed = new URL(value)
    return ['https:', 'http:'].includes(parsed.protocol) ? parsed.href : ''
  } catch {
    return ''
  }
}

function modelLabel({ provider, id, name }) {
  return name && name !== id ? `${name}（${provider} / ${id}）` : `${provider} / ${id}`
}

function TaskRow({ task, disabled }) {
  const { catalog, platform, shortDate } = useDesk()
  const { taskSpaceId, pageLabel, message, model, receiptNextCheckAt, receiptImmediate, botBinding } = task.result ?? {}
  const botName = task.botId && (catalog.agentBots?.find(bot => bot.id === task.botId)?.name ??
    (task.botId === 'pi-local' ? 'Pi 发布 Bot' : task.botId))
  const login = task.status === 'awaiting_login'
  const recover = login && task.result?.resumeFromCheckpoint
  const manualStart = task.status === 'queued' && task.autoStart !== true
  const active = activeStatuses.has(task.status)
  const autoReceipt = task.status === 'awaiting_user' && task.autoStart === true
  const checking = task.receiptChecking === true
  const statusLabel = autoReceipt ? (checking ? '正在核对' : '待确认发布结果') : login ? (recover ? '待继续' : '待登录') : task.status === 'queued' && task.autoStart === true ? '等待自动启动' : task.statusLabel
  const retryTime = receiptNextCheckAt ? (receiptNextCheckAt <= Date.now() ? '即将核对' : new Date(receiptNextCheckAt).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  })) : ''
  const receipt = task.status === 'done' ? task.result?.receipt ?? task.details?.channel : null
  const receiptTime = receipt?.submittedAt || receipt?.publishedAt
  const publicUrl = receiptUrl(receipt?.url)
  return <div className="agent-task-row">
    <div className="plat-cell"><Logo id={task.platform} small /><span>{platform(task.platform)?.name ?? task.platform}</span></div>
    <div><span className={`agent-status ${task.status}`}>{statusLabel}</span></div>
    <div>
      {active && (taskSpaceId != null || pageLabel) && <div className="work-sub">
        {[taskSpaceId != null && `浏览器空间 #${taskSpaceId}`, pageLabel].filter(Boolean).join(' · ')}
      </div>}
      {message && !checking && <div className="agent-msg">{message}</div>}
      {login && task.materialChanged && <div className="work-sub">本地素材已更新，继续时将按最新文案覆盖原草稿</div>}
      {autoReceipt && !checking && !receiptImmediate && retryTime && <div className="work-sub">下次核对 {retryTime}</div>}
      {receiptTime && <div className="work-sub">平台回执 · {[catalog.states[receipt.status], receipt.account, receiptTime.replace('T', ' ')].filter(Boolean).join(' · ')} {publicUrl && <a href={publicUrl} className="asset-link" target="_blank" rel="noopener noreferrer">公开页 ↗</a>}</div>}
      {task.note && <div className="work-sub">要求：{task.note}</div>}
      {botName && <div className="work-sub">执行器 · {[botName, botBinding?.account].filter(Boolean).join(' · ')}</div>}
      <div className="work-sub">模型选择：{model ? modelLabel(model) : '跟随 Pi 默认'}</div>
      <div className="work-sub">更新于 {shortDate(task.updatedAt)} · ID {task.id}</div>
    </div>
    <div className="row-actions">
      {login && (task.materialChanged
        ? <Action className="btn btn-primary btn-sm" data-agent-resume={task.id} data-refresh-materials="1" disabled={disabled}>用最新素材继续</Action>
        : <Action className="btn btn-primary btn-sm" data-agent-resume={task.id} disabled={disabled}>{recover ? '继续原草稿' : '已登录，继续填写'}</Action>)}
      {manualStart && <Action data-agent-start={task.id} disabled={disabled}>启动 Agent</Action>}
      {(login || manualStart) && <Action data-agent-model={task.id} aria-haspopup="dialog" disabled={disabled}>改模型</Action>}
      {task.status === 'awaiting_user' && <Action className="btn btn-soft btn-sm" data-agent-check={task.id} disabled={disabled || checking || receiptImmediate}>立即核对</Action>}
      {task.status === 'awaiting_user' && <Action className="text-button launch-btn" data-edit={task.workId} data-channel={task.platform}>手动登记回执</Action>}
      {active ? <Action data-agent-cancel={task.id} disabled={disabled}>取消</Action> : <Action data-agent-remove={task.id}>移出</Action>}
    </div>
  </div>
}

export function AgentQueue({ pendingAgentActions }) {
  const { catalog } = useDesk()
  const bot = catalog.agentBots?.find(bot => bot.id === 'pi-local')
  const bindingAccount = bot?.binding?.account ?? (bot?.status === 'unbound' ? '' : botStatusLabels.unbound)
  const bindingPending = pendingAgentActions?.has(bot?.id)
  const tasks = catalog.agentTasks ?? []
  const manualTasks = tasks.filter(task => task.status === 'queued' && task.autoStart !== true)
  const groups = groupByWork(tasks)
  return <>
    <PageHead title="Agent 任务队列" actions={<Action className="btn btn-pill" data-manage-handoff-bots="" aria-haspopup="dialog">管理 Bot</Action>} />
    {bot && <section className="strip" aria-label="发布 Bot">
      <div className="strip-metrics">
        <strong>{bot.name}</strong>
        <span className="plat-cell"><Logo id="youtube" small />YouTube</span>
        <span role="status">{[bindingAccount, botStatusLabels[bot.status]].filter(Boolean).join(' · ')}</span>
      </div>
      <Action className="btn btn-pill" data-agent-bind-bot={bot.id} disabled={bindingPending || bot.status === 'unavailable'}>
        {bindingPending ? '绑定中…' : bot.binding ? '重新绑定频道' : '绑定当前频道'}
      </Action>
    </section>}
    <section className="g4 agent-kpis" aria-label="Agent 队列统计">
      {queueMetrics.map(([status, label]) => <Kpi key={status} label={label}
        value={tasks.filter(task => task.status === status).length} />)}
    </section>
    {groups.size ? <section className="agent-work-list">
      {[...groups].map(([workId, items]) => <article key={workId} className="agent-work-card">
        <WorkCardHeading workId={workId}>{items.length} 条任务</WorkCardHeading>
        <div>{items.map(task => <TaskRow key={task.id} task={task} disabled={pendingAgentActions?.has(task.id)} />)}</div>
      </article>)}
    </section> : <p className="empty-state">Agent 队列为空。</p>}
    {manualTasks.length > 0 && <section className="agent-prompt-card" aria-label="手动处理备用指令">
      <div hidden>
        <code id="agent-prompt-code">请用 creator-desk-agent 技能处理以下任务 ID：{manualTasks.map(task => task.id).join('、')}。逐项确认任务仍在等待手动启动，用 ego-browser 填好表单并核对，停在最终「发布」按钮前，由我手动发布。</code>
      </div>
      <Action className="btn btn-pill" data-copy-agent-prompt="">复制备用指令</Action>
    </section>}
  </>
}
