import React from 'react'
import { Logo, useDesk } from './shared'
import { Action, Kpi, PageHead, WorkCardHeading, groupByWork } from './ViewParts'

const activeStatuses = new Set(['queued', 'running', 'awaiting_login', 'awaiting_user'])
const queueMetrics = [
  ['queued', '待 Agent 接单', '等待 Agent 读取执行'],
  ['running', 'Agent 填写中', '正在传片、填表与校验'],
  ['awaiting_login', '待登录', '在原标签页登录后继续填写'],
  ['awaiting_user', '待确认发布结果', '自动任务会核对平台回执'],
  ['done', '已完成回写', '已核对并同步工作台'],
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
  const { taskSpaceId, pageLabel, message, model, receiptNextCheckAt } = task.result ?? {}
  const login = task.status === 'awaiting_login'
  const manualStart = task.status === 'queued' && task.autoStart !== true
  const active = activeStatuses.has(task.status)
  const space = taskSpaceId != null ? `#${taskSpaceId}` : '（编号未记录）'
  const spaceHint = login
    ? `请回到 Agent 的原浏览器空间 ${space}，在原标签页${pageLabel ? `「${pageLabel}」` : '（页名未记录）'}完成登录。`
    : active && taskSpaceId != null ? `（浏览器空间 ${space}${pageLabel ? ` · ${pageLabel}` : ''}）` : ''
  const autoReceipt = task.status === 'awaiting_user' && task.autoStart === true
  const statusLabel = autoReceipt ? '待确认发布结果' : login ? '待登录' : task.status === 'queued' && task.autoStart === true ? '等待自动启动' : task.statusLabel
  const retryTime = receiptNextCheckAt ? new Date(receiptNextCheckAt).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }) : ''
  const receipt = task.status === 'done' ? task.result?.receipt ?? task.details?.channel : null
  const receiptTime = receipt?.submittedAt || receipt?.publishedAt
  const publicUrl = receiptUrl(receipt?.url)
  return <div className="agent-task-row">
    <div className="plat-cell"><Logo id={task.platform} small /><span>{platform(task.platform)?.name ?? task.platform}</span></div>
    <div><span className={`agent-status ${task.status}`}>{statusLabel}</span></div>
    <div>
      {login && <p className="agent-login-hint">{spaceHint}</p>}
      <div className="agent-msg">{message || (login ? '' : task.statusLabel)}{login ? '' : spaceHint}</div>
      {autoReceipt ? <div className="work-sub">在平台点发布后，工作台会自动核对并登记回执。{retryTime && `预计下次核对：${retryTime}`}</div> : null}
      {receiptTime && <div className="work-sub">平台回执 · {[catalog.states[receipt.status], receipt.account, receiptTime.replace('T', ' ')].filter(Boolean).join(' · ')} {publicUrl && <a href={publicUrl} className="asset-link" target="_blank" rel="noopener noreferrer">公开页 ↗</a>}</div>}
      {task.note && <div className="work-sub">要求：{task.note}</div>}
      <div className="work-sub">模型选择：{model ? modelLabel(model) : '跟随 Pi 默认'}</div>
      <div className="work-sub">更新于 {shortDate(task.updatedAt)} · ID {task.id}</div>
    </div>
    <div className="row-actions">
      {login && <Action className="btn btn-primary btn-sm" data-agent-resume={task.id} disabled={disabled}>已登录，继续填写</Action>}
      {manualStart && <Action data-agent-start={task.id} disabled={disabled}>启动 Agent</Action>}
      {(login || manualStart) && <Action data-agent-model={task.id} aria-haspopup="dialog" disabled={disabled}>改模型</Action>}
      {task.status === 'awaiting_user' && !autoReceipt && <Action className="text-button launch-btn" data-edit={task.workId} data-channel={task.platform}>手动登记回执</Action>}
      {active ? <Action data-agent-cancel={task.id} disabled={disabled}>取消</Action> : <Action data-agent-remove={task.id}>移出</Action>}
    </div>
  </div>
}

export function AgentQueue({ pendingAgentActions }) {
  const { catalog, descriptions } = useDesk()
  const tasks = catalog.agentTasks ?? []
  const manualTasks = tasks.filter(task => task.status === 'queued' && task.autoStart !== true)
  const groups = groupByWork(tasks)
  return <>
    <PageHead title="Agent 任务队列">{descriptions.agent}</PageHead>
    <section className="g4 agent-kpis" aria-label="Agent 队列统计">
      {queueMetrics.map(([status, label, sub]) => <Kpi key={status} label={label}
        value={tasks.filter(task => task.status === status).length}>{sub}</Kpi>)}
    </section>
    {groups.size ? <section className="agent-work-list">
      {[...groups].map(([workId, items]) => <article key={workId} className="agent-work-card">
        <WorkCardHeading workId={workId}>{items.length} 条任务</WorkCardHeading>
        <div>{items.map(task => <TaskRow key={task.id} task={task} disabled={pendingAgentActions?.has(task.id)} />)}</div>
      </article>)}
    </section> : <p className="empty-state">Agent 待发队列目前为空。去「发布计划」或「总览」的任意作品行点击「交给 Agent」，勾选平台即可入队。</p>}
    {manualTasks.length > 0 && <section className="agent-prompt-card" aria-label="手动处理备用指令">
      <div className="agent-prompt-text">
        <b>手动处理（备用）</b>
        <span className="work-sub">也可将这条指令发给支持工作区技能的 Agent，处理等待手动启动的任务。</span>
        <code id="agent-prompt-code">请用 creator-desk-agent 技能处理以下任务 ID：{manualTasks.map(task => task.id).join('、')}。逐项确认任务仍在等待手动启动，用 ego-browser 填好表单并核对，停在最终「发布」按钮前，由我手动发布。</code>
      </div>
      <Action className="btn btn-pill" data-copy-agent-prompt="">复制备用指令</Action>
    </section>}
  </>
}
