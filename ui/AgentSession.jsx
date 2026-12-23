import { mentionName } from '../bot-mentions.mjs'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import TaskComposer from './TaskComposer'
import { SessionSidebar, TaskDetails } from './SessionPanels'
import { Logo } from './shared'
import { Modal, DialogHeader, Cancel, FormError } from './DialogParts'
import { Action } from './ViewParts'
import ResultContent from './ResultContent'
import { HandoffRecord } from './HandoffDialog'
import BotAvatar from './BotAvatar'

const checkLabels = {
  no_result: '没有读到可确认的结果', process_error: '核对程序异常退出', execution_failed: '核对没能完成',
  write_rejected: '读到了结果，但写回回执被拒绝', timeout: '核对超时', reader_timeout: '浏览器读取超时', reader_exit: '浏览器读取中断',
  invalid_result: '读取结果无法确认', completed: '核对完成', published: '已发布', draft: '仍是草稿',
  private: '作品仍为私享', scheduled: '作品尚未到定时时间', login: '需要登录', ambiguous: '发现多条相似作品，无法确认是哪一条',
  not_found: '当前列表没找到这条作品', no_time: '平台没有显示发布时间', account_mismatch: '登录账号与任务账号不一致',
  video_mismatch: '视频不匹配', queued: '已排队',
  historical: '仅有历史记录', read: '已读取', verified: '身份一致', unverified: '未确认身份', changed: '素材有变更',
  unavailable: '暂时读不到平台状态', account_verification_failed: '登录环境与任务不一致',
}
const failedOutcomes = new Set(['no_result', 'process_error', 'execution_failed', 'write_rejected', 'timeout',
  'reader_timeout', 'reader_exit', 'invalid_result', 'unavailable', 'account_verification_failed'])

// Turn repeated machine diagnostics into one answer: what happened, why, what to do.
function summarizeChecks(checks, task) {
  const total = checks.length
  const last = checks[total - 1]
  const readers = { pi: 0, platform: 0 }
  for (const check of checks) readers[check.reader === 'pi' ? 'pi' : 'platform']++
  const readerText = [readers.platform && `平台页面 ${readers.platform} 次`, readers.pi && `Pi ${readers.pi} 次`].filter(Boolean).join('、')
  const allFailed = checks.every(check => failedOutcomes.has(check.outcome))
  if (['native-douyin', 'native-youtube'].includes(last.reader) && last.detail && task.status === 'awaiting_user') {
    return { title: `核对结果：${last.detail}`, readerText }
  }
  if (allFailed) {
    return { title: `最近 ${total} 次核对未能确认发布结果`, readerText, body: last.detail || checkLabels[last.outcome] || '' }
  }
  if (failedOutcomes.has(last.outcome)) {
    return { title: `核对结果：${last.detail || checkLabels[last.outcome]}`, readerText }
  }
  return { title: `核对结果：${checkLabels[last.outcome] || '已取得平台信息'}`, readerText,
    body: last.detail || '' }
}
const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const at = value => { const d = new Date(value); return Number.isNaN(d.getTime()) ? '' : timeFormat.format(d) }
const text = value => typeof value === 'string' ? value : ''

const backgroundOutcomes = {
  ready: ['原页上传完成', '待核实表单和封面'],
  progress: ['原页正在上传', '等待读取上传进度'],
  processing: ['原页正在处理', '等待读取处理结果'],
  published: ['发现发布候选作品', '待核实作品身份和公开页回执'],
  scheduled: ['发现预约候选记录', '待核实作品和平台预约时间'],
  pending: ['发现待审核记录', '等待平台审核结果'],
  draft: ['发现草稿', '待核实草稿和原发布页'],
  uploaded: ['发现上传素材', '待核实素材对应的作品状态'],
  login: ['后台核对需要登录', '待登录任务账号后再核对'],
  mismatch: ['后台核对发现冲突', '待人工核实账号和作品'],
  unknown: ['未能确认作品状态', '待进一步核实平台记录'],
  unavailable: ['暂时无法读取后台', '待恢复访问后再核对'],
}
const coverageLabels = { published: '发布列表', scheduled: '预约列表', pending: '待审核', drafts: '草稿箱', materials: '素材库' }

function backgroundSummary(check, task) {
  const [title, action] = Object.hasOwn(backgroundOutcomes, check.outcome) ? backgroundOutcomes[check.outcome] : backgroundOutcomes.unknown
  const areas = Object.keys(coverageLabels)
  const covered = areas.filter(key => check.coverage?.[key] === true).map(key => coverageLabels[key])
  const missing = areas.filter(key => check.coverage?.[key] !== true).map(key => coverageLabels[key])
  const retry = !task.result.backgroundStopped && check.nextAt > 0 && at(check.nextAt)
  const waiting = ['awaiting_login', 'awaiting_user','failed'].includes(task.status) && !task.result.receipt
  return { title, body: text(check.detail), warning: ['login', 'mismatch'].includes(check.outcome),
    coverage: ['progress','processing','ready'].includes(check.outcome) ? '已核对原上传页' : [covered.length && `已核对：${covered.join('、')}`, missing.length && `未核对：${missing.join('、')}`].filter(Boolean).join(' · '),
    next: waiting && (task.result.backgroundStopped ? '已停止自动核对' : [action, retry && `下次核对 ${retry}（北京时间）`].filter(Boolean).join(' · ')) }
}

const toolLabels = {
  history: '核对上传记录', facts: '当前任务', materials: '检查素材', account: '检测登录', pause: '暂停',
  check: '核对发布结果', uploaded: '检查原页上传', inspect: '读取原页进度',
  recover: '检查恢复条件', survey: '核查视频号作品及草稿', quality: '素材质检', repair: '修复并复检',
  review: '复盘', reviewlater: '发布后复盘',
  resume: '继续原任务', restart: '请求重启确认', answer: '只读回答',
}
const collaborationStatus = {
  queued: '已排队', pending: '等待中', running: '执行中', awaiting_user: '等待确认', awaiting_review: '待验收',
  done: '已完成', completed: '已完成', failed: '失败', error: '失败', cancelled: '已取消', scheduled: '已安排',
}
const toolProgress = {
  survey: `正在${toolLabels.survey}`, background: '正在只读核对后台记录',
  planning: '正在理解任务请求', inspect: '正在读取原页上传状态', account: '正在检测账号',
  facts: '正在读取当前任务', materials: '正在检查素材', pause: '正在暂停任务',
}
const toolStatus = tool => toolProgress[tool] || ''

// Build a chronological, human-readable session from the durable task record.
// Nothing here invents steps: every line comes from a saved log, status, result or report.
export function sessionMessages(entry, runtime) {
  if (!entry?.task) return []
  const task = entry.task
  const result = task.result || {}
  const messages = []
  const push = (kind, body, stamp, extra = {}) => {
    if (!body && !extra.report && !extra.summary && !extra.step) return
    messages.push({ id: `${kind}-${messages.length}-${stamp || ''}`, kind, body, at: stamp, botId: entry.botId, ...extra })
  }
  if (entry.kind === 'publish') {
    const materials = result.preparedMaterials || result.receiptMaterials || task.details?.materials
    push('system', `任务已创建${task.note ? ` · 要求：${task.note}` : ''}`, task.createdAt)
    const log = Array.isArray(result.log) ? result.log : []
    let logTime = ''
    for (const line of log) {
      const content = text(line?.text)
      // System events have second precision, user messages include milliseconds.
      if (line?.at > logTime) logTime = line.at
      if (content.startsWith('人工回复：')) push('user', content.slice(5), logTime, { input: line.input })
      else push('event', content, logTime, { state: line?.status })
    }
    if (materials?.title) push('event', `任务素材：${materials.title}${Array.isArray(materials.topics) && materials.topics.length ? `\n话题：${materials.topics.join(' ')}` : ''}`, result.preparedAt || task.createdAt)
    if (result.userReply && !messages.some(item => item.kind === 'user' && item.body === result.userReply)) push('user', result.userReply, result.userReplyAt || result.chatRequested?.at || task.updatedAt)
    if (!result.receipt && result.message && !Array.isArray(result.log)) {
      const friendly = checkLabels[result.message.replace(/[，。].*$/, '')] || result.message
      push('event', friendly, task.updatedAt)
    }
    for (const { tool, status, detail, at } of task.collaborations || []) {
      const body = [toolLabels[tool] || tool, collaborationStatus[status] || status, text(detail)].filter(Boolean).join(' · ')
      push('event', body && `协作 · ${body}`, at)
    }
    // A turn can call the same tool repeatedly, even at the same timestamp.
    const occurrences = new Map()
    for (const turn of result.toolTurns || []) {
      const label = toolLabels[turn.tool]
      if (!label) continue
      const key = JSON.stringify([turn.turnId, turn.at, turn.tool])
      const index = occurrences.get(key) || 0
      occurrences.set(key, index + 1)
      const outcome = text(turn.outcome)
      const metadata = [checkLabels[outcome] || outcome, turn.model, turn.usage?.totalTokens && `${turn.usage.totalTokens} tokens`]
      push('step', '', turn.at, { id: `tool-${key}-${index}`, step: {
        kind: 'tool', tool: '选择操作', label, detail: text(turn.detail), metadata: metadata.filter(Boolean).join(' · '),
        status: failedOutcomes.has(outcome) || ['error', 'failed'].includes(outcome) ? 'error' : 'done',
      } })
    }
    // The Bot's own words come first; machine diagnostics are a folded appendix.
    for (const reply of Array.isArray(result.agentReplies) ? result.agentReplies : []) {
      push('bot', text(reply?.text), reply?.at, { reply: true, mentionId: reply?.mentionId, model: reply?.model, historical: reply?.phase === 'receipt' })
    }
    // A failed answer is reported as a failure, never as something the Bot said.
    for (const failure of Array.isArray(result.chatErrors) ? result.chatErrors : []) {
      push('error', text(failure?.detail), failure?.at, { reason: failure?.reason, historical: true, mentionId: failure?.mentionId })
    }
    // What the Bot actually did: tool calls and retries streamed from the agent.
    const steps = Array.isArray(result.agentSteps) ? result.agentSteps : []
    for (const step of steps) {
      if (step?.kind === 'tool') push('step', '', step.at, { step })
      else if (step?.kind === 'retry') push('step', '', step.at, { step })
    }
    if (result.chatRequested && !toolStatus(result.chatRequested.tool) && result.chatDraft) {
      push('draft', result.chatDraft, '\uffff', { id: 'chat-draft', mentionId: result.mentionId || result.chatRequested?.mentions?.[0] })
    }
    if (Array.isArray(result.receiptChecks) && result.receiptChecks.length) {
      const checks = result.receiptChecks
      push('checks', '', checks.at(-1)?.at, { checks, summary: summarizeChecks(checks, task) })
    }
    if (result.backgroundCheck?.at) {
      const check = result.backgroundCheck
      push('background', '', check.at, { summary: backgroundSummary(check, task) })
    }
    if (result.receipt) {
      const receipt = result.receipt
      const recordedAt = log.findLast(line => line?.status === 'done')?.at || task.updatedAt
      push('result', `平台回执 · ${[receipt.status, receipt.account, (receipt.submittedAt || '').replace('T', ' ')].filter(Boolean).join(' · ')}${receipt.url ? `\n公开页：${receipt.url}` : ''}${receipt.evidence ? `\n证据：${receipt.evidence}` : ''}`, recordedAt)
    }
  } else {
    const handoff = task
    push('system', `交接给 ${handoff.botName || handoff.botId || '临时 Bot'}${handoff.instructions ? ` · ${handoff.instructions}` : ''}`, handoff.createdAt)
    if (text(handoff.result) && handoff.result !== handoff.report?.summary) push('bot', handoff.result, handoff.updatedAt)
    if (handoff.report) push('report', '', handoff.updatedAt, { report: handoff.report, handoff })
    if (handoff.review) push('user', `${handoff.review.decision === 'accepted' ? '验收通过' : '退回'}：${handoff.review.note || ''}`, handoff.review.at)
  }
  messages.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')) || Number(!!b.historical) - Number(!!a.historical))
  // Keep the report together above the conversation, even after a later review.
  if (entry.kind === 'handoff' && runtime?.id === entry.botId) {
    for (const message of runtime.messages || []) {
      if (message.handoffId !== entry.id) continue
      push(message.role === 'user' ? 'user' : message.role === 'error' ? 'error' : 'bot', text(message.text), message.at, { mentionId: message.mentionId, model: message.model })
    }
    if (runtime.status === 'running' && runtime.handoffId === entry.id) push('draft', runtime.draft, null, { mentionId: runtime.mentionId })
  }
  return messages
}

function Message({ item, platformName, handoffProps }) {
  if (item.kind === 'step') {
    const step = item.step || {}
    const isTool = step.kind === 'tool'
    const tone = step.status === 'error' ? 'error' : step.status === 'running' ? 'running' : 'done'
    return <details className={`agent-msg-row step ${tone}`}>
      <summary><span className="agent-msg-author">{isTool ? step.tool || '工具' : '重试'}</span>
        <span className="agent-step-label">{step.label || ({ running: '执行中', done: '已完成', error: '失败' })[tone]}</span>
        {Number.isFinite(step.durationMs) && <span className="agent-msg-model">{(step.durationMs / 1000).toFixed(1)} 秒</span>}
      </summary>
      <div className="agent-msg-body">{item.at && <time>{at(item.at)}</time>} {step.metadata}
        {step.detail && <div className="agent-tool-detail">{step.detail}</div>}
      </div>
    </details>
  }
  if (item.kind === 'event' && item.body.length > 200) {
    const first = item.body.match(/^.{1,74}?[。！？\n]/)?.[0] || `${item.body.slice(0, 64)}…`
    return <details className="agent-msg-row event agent-log">
      <summary>{first} <time>{at(item.at)}</time></summary>
      <div className="agent-msg-body">{item.body}</div>
    </details>
  }
  if (item.kind === 'report') {
    return <div className="agent-msg-row report">
      <div className="agent-msg-meta"><BotAvatar id={item.handoff?.botId} size={18} />
        <span className="agent-msg-author">{item.handoff?.botName || 'Bot 结果'}</span>{item.at && item.kind !== 'draft' && <time>{at(item.at)}</time>}</div>
      <div className="agent-msg-body" data-bot-task={item.handoff?.id}><HandoffRecord handoff={item.handoff} platformName={platformName} showHeading={false} {...handoffProps} /></div>
    </div>
  }
  if (item.kind === 'background') {
    const { title, body, coverage, next, warning } = item.summary
    return <div className="agent-msg-row checks background-check" data-warning={warning || undefined}>
      <div className="agent-msg-meta"><span className="agent-msg-author">后台只读核对</span><time>{item.at}</time></div>
      <div className="agent-msg-body agent-check-card">
        <strong className="agent-check-title">{title}</strong>
        {body && <p>后台记录：{body}</p>}
        <p className="work-sub">{coverage}</p>
        {next && <p className="agent-check-next">{next}</p>}
      </div>
    </div>
  }
  if (item.kind === 'checks') {
    const summary = item.summary || {}
    return <div className="agent-msg-row checks">
      <div className="agent-msg-meta"><span className="agent-msg-author">自动核对</span>{item.at && <time>{at(item.at)}</time>}</div>
      <div className="agent-msg-body agent-check-card">
        <strong className="agent-check-title">{summary.title}</strong>
        <details className="agent-check-detail"><summary>查看全部 {item.checks?.length || 0} 次尝试</summary>
          {summary.body && <p>{summary.body}</p>}
          {summary.next && <p className="agent-check-next">{summary.next}</p>}
          <ul>{item.checks?.map((check, index) => <li key={check.at || index}>
            {check.at && <time>{at(check.at)}</time>}
            <span>{check.reader === 'pi' ? 'Pi' : '平台页面'}</span>
            <span>{checkLabels[check.outcome] || check.outcome}</span>
            {check.detail && <span className="work-sub">{check.detail}</span>}
            {check.durationMs ? <span className="work-sub">{(check.durationMs / 1000).toFixed(1)} 秒</span> : null}
          </li>)}</ul>
        </details>
      </div>
    </div>
  }
  const guest = mentionName(item.mentionId)
  const author = guest ? guest + (item.kind === 'error' ? ' · 未能回答' : item.kind === 'draft' ? ' · 生成中' : '') : item.kind === 'draft' ? 'Bot · 生成中' : item.kind === 'user' ? '你' : ['system', 'event'].includes(item.kind) ? '系统' : item.kind === 'result' ? '平台回执' : item.kind === 'error' ? '未能回答' : 'Bot'
  const showAvatar = ['bot', 'draft'].includes(item.kind)
  return <div className={`agent-msg-row ${item.kind}`}>
    <div className="agent-msg-meta">{showAvatar && <BotAvatar id={item.mentionId || item.botId} size={18} />}
      <span className="agent-msg-author">{author}</span>
      {item.model && <span className="agent-msg-model">{item.model}</span>}
      {item.at && <time>{at(item.at)}</time>}</div>
    {item.input && <div className="agent-msg-meta">{[...(item.input.attachments || []), item.input.referenceWorkTitle].filter(Boolean).join(' · ')}</div>}
    <div className="agent-msg-body">{item.kind === 'bot' || item.kind === 'result' ? <ResultContent text={item.body} /> : item.body}</div>
  </div>
}

const activityLabels = {
  started: '发布 Bot 已启动', account: '正在核验登录账号', model: '正在分析任务', tool: '正在执行工具',
  toolEnd: '工具已返回结果', toolError: '最近一次工具执行失败', retry: '模型正在重试',
}
function elapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

// Keep progress live even when catalog polling pauses for an editor or selection.
// A clock tick changes elapsed time only, never the worker's last event time.
function usePublicationActivity(task, request, refresh) {
  const [snapshot, setSnapshot] = useState(null)
  const id = task?.id, status = task?.status, updatedAt = task?.updatedAt
  useEffect(() => {
    if (!id) return
    let stopped = false, inFlight = false, controller
    async function read() {
      if (inFlight || document.hidden) return
      inFlight = true
      controller = new AbortController()
      const limit = setTimeout(() => controller.abort(), 8000)
      try {
        const { activity } = await request(`/api/agent/status?task=${encodeURIComponent(id)}`, undefined, controller.signal)
        if (stopped || activity?.id !== id) return
        setSnapshot({ ...activity, received: performance.now() })
        if (activity.status !== status || activity.updatedAt !== updatedAt) void refresh({ quiet:true })
      } catch {
        if (!stopped) setSnapshot({ id, disconnected:true })
      } finally { clearTimeout(limit); inFlight = false }
    }
    read()
    const timer = setInterval(read, 2500)
    document.addEventListener('visibilitychange', read)
    return () => { stopped = true; controller?.abort(); clearInterval(timer); document.removeEventListener('visibilitychange', read) }
  }, [id, status, updatedAt, request, refresh])
  return id && snapshot?.id === id && (snapshot.disconnected || snapshot.status === status) ? snapshot : null
}

const queueReasons = {
  account: '同一账号正在使用中', page: '发布页正在使用中', capacity: '已达最大并行任务数',
  task: '同一任务正在执行', work: '同一作品正在处理',
}

function PublicationActivity({ data, task, platformName }) {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  const now = data.now + performance.now() - data.received
  const own = data.activeId === task.id
  const waiting = Date.parse(String(data.waitingSince).replace(' ', 'T') + '+08:00')
  const since = own ? data.started : waiting
  const idle = now - data.eventAt
  const survey = data.phase === 'survey'
  const reason = survey ? '进行后台只读核对' : data.phase === 'receipt' ? '核对回执' : data.phase === 'chat' ? '处理会话' : '准备发布'
  let title, detail
  if (data.disconnected) title = '暂时无法读取进度，正在重新连接'
  else if (data.paused) title = '发布 Bot 已暂停'
  else if (data.draining) title = '正在结束上一轮执行'
  else if (own) {
    title = survey ? '正在进行后台只读核对' : data.schedulePhase === 'uploading' ? '作品上传中' : data.schedulePhase === 'setting' ? '设置平台定时中'
      : data.event === 'account' ? activityLabels.account : data.pageRegistered ? '已登记原上传页'
      : task.result?.resumeAfterLogin || task.result?.resumeFromPage ? '正在核对原发布页' : '正在准备发布页'
    detail = [!survey && data.loginVerified && '账号已核验', survey ? (data.event==='tool' ? '正在查询平台后台' : '正在读取原页') : data.event !== 'account' && activityLabels[data.event],
      data.calls > 0 && `工具已返回 ${data.calls} 次`, Number.isFinite(idle) && (idle >= 60000 ? `已有 ${elapsed(idle)} 无新进展` : `最近活动 ${Math.max(0, Math.floor(idle / 1000))} 秒前`)].filter(Boolean).join(' · ')
  } else if (data.position || data.blockingReason) {
    title = data.position ? `排队中 · 第 ${data.position} 位` : '排队中'
    detail = [queueReasons[data.blockingReason], data.activeId && `发布 Bot 正在${reason}`,
      data.activeId && data.platform && platformName(data.platform),
      data.activeId && Number.isFinite(data.started) && `已执行 ${elapsed(now - data.started)}`,
    ].filter(Boolean).join(' · ') || '等待发布 Bot 接单'
  } else title = task.autoStart ? '等待执行状态更新' : '等待手动接单'
  return <div className="agent-msg-row task-activity" data-warning={data.disconnected || data.paused || idle >= 60000 || undefined}>
    <div><strong role="status">{title}</strong>
      {Number.isInteger(data.activeCount) && Number.isInteger(data.limit) && <span>并发 {data.activeCount}/{data.limit}</span>}
      {Number.isFinite(since) && !data.disconnected && <time>{own ? '已执行' : '已等待'} {elapsed(now - since)}</time>}</div>
    {detail && <div className="activity-detail">{detail}</div>}
  </div>
}

function FailureActions({entry,disabled,onHistory}) {
  const [action,setAction]=useState('')
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const {task}=entry
  if (task.issueResolution) return <span className="work-sub">{task.issueResolution.decision==='handled'?'已处理':'已忽略'} · {new Date(task.issueResolution.decidedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})}</span>
  if (task.canResume || task.canCheckPublished || task.awaitingUpload || task.result?.chatRequested || task.result?.restartRequest || task.result?.receiptImmediate || task.details?.channel?.status==='published') return null
  const label=action==='handled'?'标记已处理':'忽略此任务'
  async function save() {
    setBusy(true)
    try { await onHistory(entry,action); setAction('') }
    catch (e) { setError(e.message) }
    finally { setBusy(false) }
  }
  return <>
    <Action className="btn btn-soft btn-sm" disabled={disabled || busy} onClick={()=>setAction('handled')}>标记已处理</Action>
    <Action className="text-button" disabled={disabled || busy} onClick={()=>setAction('ignored')}>忽略此任务</Action>
    {action && <Modal id="failure-action" className="dialog-sm" titleId="failure-title" aria-describedby="failure-description" setDialog={()=>{if(!busy){setAction('');setError('')}}}>
      <DialogHeader id="failure-action" titleId="failure-title" title={label}/>
      <div className="dialog-body"><strong>{task.details?.work?.title || entry.workId}</strong>
        <p id="failure-description">关闭这条待办并归档会话。保留原失败记录，发布状态不变。</p><FormError message={error}/>
      </div>
      <footer className="dialog-footer"><Cancel id="failure-action"/><Action className="btn btn-primary" disabled={disabled || busy} onClick={save}>确认{label}</Action></footer>
    </Modal>}
  </>
}

export default function AgentSession({ historyStates, onHistory, entries, bots, groups, activeId, onSelect, works, platformName, request, refresh, runtimeFeed, disabled,
  workspace, workspaceActive = false, workspaceKind = 'review', workspaceLabel = '复盘 Bot 工作区', activeBotId, onBotSelect, handoffProps, activeTaskId, onCheck, onStart, controls, onThread, canCreate, onCancel, onRemove, checkingIds = new Set() }) {
  const active = entries.find(item => item.id === activeId) ?? null
  const [nav, setNav] = useState(true)
  const [mobileNav, setMobileNav] = useState(false)
  const [details, setDetails] = useState(false)
  const detailButton = useRef(null)
  const panel = useRef(null)
  const shown = details && active && !workspaceActive
  function closeDetails() { setDetails(false); detailButton.current?.focus() }
  function closeNav() {
    setMobileNav(false)
    requestAnimationFrame(() => panel.current?.querySelector(':scope > :not([hidden]) .desk-show-nav')?.focus())
  }
  useEffect(() => {
    if (shown) panel.current?.querySelector('.agent-task-details button')?.focus()
  }, [Boolean(shown)])
  useEffect(() => {
    if (mobileNav) panel.current?.querySelector('.sp-head button:last-child')?.focus()
  }, [mobileNav])
  const toggle = <Action className="sp-button desk-show-nav" aria-label="展开会话列表"
    onClick={() => { setNav(true); setMobileNav(matchMedia('(max-width: 800px)').matches) }}>
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M8 3v14"/></svg>
  </Action>
  const publishing = active?.kind === 'publish'
  const runtime = runtimeFeed?.runtimes[active?.botId]
  const chatRequest = publishing ? active.task.result?.chatRequested : null
  const queuedChat = chatRequest?.at
  const schedule = active?.schedule
  const receiptStatus = publishing && (active.task.receiptChecking ? '正在核对' : active.task.result?.receiptImmediate ? '等待核对' : '')
  const [chatStream, setChatStream] = useState(null)
  const liveChat = chatStream && chatStream.id === activeId && chatStream.queuedAt === queuedChat ? chatStream.update : null
  const tool = liveChat?.tool || liveChat?.chatRequested?.tool || chatRequest?.tool
  const messages = useMemo(() => {
    if (!active || !liveChat) return sessionMessages(active, runtime)
    const result = { ...active.task.result, ...liveChat, chatDraft: liveChat.chatDraft || '',
      chatRequested: liveChat.pending ? { ...chatRequest, tool } : undefined }
    return sessionMessages({ ...active, task: { ...active.task, result } })
  }, [active, liveChat, runtime, chatRequest, tool])
  useEffect(() => {
    if (!activeId || !queuedChat) return
    const stream = new EventSource(`/api/agent/tasks/${encodeURIComponent(activeId)}/chat-stream`)
    let closed = false
    stream.onmessage = event => {
      if (closed) return
      const update = JSON.parse(event.data)
      setChatStream({ id: activeId, queuedAt: queuedChat, update })
      if (!update.pending) {
        closed = true
        stream.close()
        void refresh({ quiet: true })
      }
    }
    return () => { closed = true; stream.close(); setChatStream(null) }
  }, [activeId, queuedChat, refresh])
  useEffect(() => {
    if (!receiptStatus || workspaceActive) return
    // Workbench polling pauses while the user is typing a follow-up.
    const timer = setInterval(() => {
      if (!document.hidden && document.activeElement?.id === 'agent-reply-input') void refresh({ quiet: true })
    }, 3000)
    return () => clearInterval(timer)
  }, [activeId, receiptStatus, workspaceActive, refresh])
  const publishDrafts = useRef(new Map())
  const handoffDrafts = useRef(new Map())
  const streamRef = useRef(null)
  const follow = useRef(true)
  const answering = publishing ? liveChat?.pending ?? Boolean(queuedChat)
    : runtime?.status === 'running' && runtime.handoffId === activeId
  const executing = publishing && ['queued', 'running'].includes(active.task.status)
  const waiting = publishing && (active.task.canBackgroundCheck || active.task.backgroundChecking || ['awaiting_login','awaiting_user'].includes(active.task.status))
  const activity = usePublicationActivity(publishing && !workspaceActive && (executing || waiting || answering || receiptStatus) ? active.task : null, request, refresh)
  const showActivity = activity && ((activity.phase === 'survey' && activity.activeId === active.task.id) ||
    activity.position || activity.blockingReason || ((executing || answering || receiptStatus) && (activity.disconnected || activity.paused)) ||
    (executing && !answering && !receiptStatus))
  const currentGuest = publishing ? liveChat?.mentionId || chatRequest?.mentions?.[0] : runtime?.mentionId
  const progress = publishing && answering && toolStatus(tool)
  const last = messages.at(-1)
  const draft = publishing ? last?.kind === 'draft' : answering && runtime.draft
  useEffect(() => {
    follow.current = publishing || !active?.task?.report
    if (streamRef.current) streamRef.current.scrollTop = follow.current ? streamRef.current.scrollHeight : 0
  }, [activeId, workspaceActive])
  useEffect(() => {
    if (streamRef.current && follow.current) streamRef.current.scrollTop = streamRef.current.scrollHeight
  }, [messages.length, last?.id, last?.body, last?.summary?.title, progress, receiptStatus, answering, workspaceActive, Boolean(showActivity), activity?.event])
  const usage = publishing ? liveChat?.agentUsage ?? active.task.result?.agentUsage : null
  return <div ref={panel} className={`agent-session chat-desk${workspaceActive ? ` agent-session-workspace agent-session-${workspaceKind}` : ''}${nav ? '' : ' nav-closed'}${mobileNav ? ' nav-open' : ''}${shown ? ' details-open' : ''}`}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (mobileNav) closeNav()
      else if (shown) closeDetails()
    }}>
    <SessionSidebar historyStates={historyStates} onHistory={onHistory} entries={entries} bots={bots} groups={groups} activeId={activeId} activeBotId={activeBotId}
      onSelect={id => { onSelect(id); if (mobileNav) closeNav() }} onBotSelect={id => { onBotSelect(id); if (mobileNav) closeNav() }}
      works={works} platformName={platformName} canCreate={canCreate} controls={controls}
      onNew={() => { setMobileNav(false); onThread(null) }} onThread={(id, botId) => { setMobileNav(false); onThread(id, botId) }}
      onCollapse={() => { if (!mobileNav) setNav(false); closeNav() }} workspaceActive={workspaceActive} />
    {(shown || mobileNav) && <button className="desk-shade" aria-label="收起侧栏" onClick={mobileNav ? closeNav : closeDetails} />}
    {workspace && <section className="agent-workspace" hidden={!workspaceActive} aria-label={workspaceLabel}>{workspaceActive && toggle}{workspace}</section>}
    <section className="agent-session-stream" hidden={workspaceActive} aria-label="会话记录">
      {active ? <>
        <header className="agent-session-head">
          {toggle}<Logo id={active.task?.platform} small />
          <div className="agent-group-line"><strong>{works.get(active.workId)?.title || active.workId}</strong>
            <span className="work-sub">{[bots.find(bot => bot.id === active.botId)?.name, platformName(active.task?.platform), schedule ? '平台定时发布' : active.label || active.task?.statusLabel].filter(Boolean).join(' · ')}</span></div>
          {usage?.totalTokens > 0 && <span className="agent-usage">{usage.totalTokens} tokens{usage.cost ? ` · $${Number(usage.cost).toFixed(4)}` : ''}</span>}
          <Action ref={detailButton} className="sp-button details-trigger" aria-label="任务详情" aria-expanded={Boolean(shown)} onClick={() => setDetails(!shown)}>
            任务详情 <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M12 3v14"/></svg>
          </Action>
        </header>
        {schedule && <div className={`session-schedule schedule-${schedule.status}`}>
          <strong>{schedule.label}</strong><time dateTime={schedule.at}>{schedule.at.replace('T', ' ')}</time>
        </div>}
        <div className="agent-msg-stream" ref={streamRef} onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }}>
          {messages.map(item => <Message key={`${activeId}-${item.id}`} item={item} platformName={platformName} handoffProps={handoffProps} />)}
          {showActivity && <PublicationActivity data={activity} task={active.task} platformName={platformName} />}
          {receiptStatus && !showActivity && <div className="agent-msg-row system agent-msg-pending" role="status">
            <div className="agent-msg-meta"><span className="agent-msg-author">系统</span><span className="work-sub">{receiptStatus}</span></div>
          </div>}
          {answering && !draft && !showActivity && <div className={`agent-msg-row ${progress ? 'system' : 'bot'} agent-msg-pending`} role="status">
            <div className="agent-msg-meta">{!progress && <BotAvatar id={currentGuest || active.botId} size={18} />}
              <span className="agent-msg-author">{progress ? '系统' : mentionName(currentGuest) || 'Bot'}</span><span className="work-sub">{progress || '正在回答你的问题…'}</span></div>
          </div>}
          {!messages.length && !answering && <p className="empty-state">这条任务还没有执行记录。</p>}
        </div>
        {publishing && <TaskComposer draftsRef={publishDrafts} task={active.task} request={request} refresh={refresh} disabled={disabled} answering={answering || (activity?.phase === 'survey' && activity.activeId === active.task.id)}
          receiptStatus={receiptStatus} workspaceActive={workspaceActive} onSelect={id => { follow.current = true; onSelect(id) }} works={works} />}
        {!publishing && runtimeFeed && <TaskComposer task={active.task} request={request} answering={answering} draftsRef={handoffDrafts}
          disabled={!runtime || Boolean(runtimeFeed.pending[active.botId]) || ['starting','stopping'].includes(runtime?.status) || (runtime?.status === 'running' && !answering)}
          conversation={{ runtime, action: (name, body) => runtimeFeed.action(active.botId, name, body), handoffId: activeId }} />}
      </> : <>{toggle}<p className="empty-state">暂无任务</p></>}
    </section>
    {shown && <TaskDetails entry={active} work={works.get(active.workId)} platformName={platformName} checkLabels={checkLabels} onClose={closeDetails}>
      {publishing && <div className="agent-session-actions">
            {active.task.status==='failed' && <FailureActions key={active.id+active.task.updatedAt} entry={active} disabled={disabled || !!active.phase} onHistory={onHistory} />}
            {active.task?.canCheckPublished && <Action className="btn btn-soft btn-sm" onClick={() => onCheck?.(active.id, true)} disabled={disabled}>核对已发</Action>}
            {active.task?.status === 'queued' && active.task?.autoStart !== true && <Action className="btn btn-sm" onClick={() => onStart?.(active.id)} disabled={disabled}>启动 Bot</Action>}
            {active.task?.status === 'awaiting_user' && <Action className="btn btn-soft btn-sm" onClick={() => onCheck?.(active.id, false)} disabled={disabled || checkingIds.has(active.id)}>{checkingIds.has(active.id) ? '正在核对' : '立即核对'}</Action>}
            {active.task?.status === 'awaiting_user' && <Action className="text-button launch-btn" data-edit={active.workId} data-channel={active.task?.platform} disabled={disabled}>手动登记回执</Action>}
            {['queued', 'running', 'awaiting_login', 'awaiting_user'].includes(active.task?.status)
              ? <Action className="text-button" onClick={() => onCancel?.(active.id)} disabled={disabled}>取消</Action>
              : active.task?.status !== 'done' && !active.task.issueResolution && <Action className="text-button" onClick={() => onRemove?.(active.id)} disabled={disabled}>移出</Action>}
      </div>}
    </TaskDetails>}
  </div>
}
