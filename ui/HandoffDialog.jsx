import React, { useEffect, useRef, useState } from 'react'
import { Cancel, DialogHeader, FormError, Modal, publishPlatforms } from './DialogParts'
import { editionForPlatform } from '../work-editions.mjs'
import { Action, FilterSelect } from './ViewParts'
import { useDesk } from './shared'
import QualityReport, { isQualityReport } from './QualityReport'
import RepairReport, { isRepairReport } from './RepairReport'
import ResultContent from './ResultContent'

const handoffsPath = '/api/agent/handoffs'
const botsPath = '/api/agent/handoff-bots'
const botNameLimit = 80
const instructionsLimit = 4000
const piInstructionsLimit = 500
const resultLimit = 20_000
const reviewNoteLimit = 2000
const activeStatuses = new Set(['manual', 'queued', 'running'])
const terminalStatuses = new Set(['done', 'failed', 'cancelled'])
const profileLists = [
  ['tasks', '任务'], ['inputs', '输入'], ['outputs', '输出'], ['completionCriteria', '完成标准'],
]
const resultTypes = [['text', '文本'], ['media-quality', '素材质检报告']]
const statusLabels = {
  manual: '待手动处理', queued: '排队中', running: '处理中',
  done: '已完成', failed: '失败', cancelled: '已取消',
}
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai',
})

function useDialogList(request, path, key) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  function reload() {
    setError('')
    setLoading(true)
    setAttempt(value => value + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    request(path, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setItems(data[key])
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [request, path, key, attempt])

  return { items, setItems, loading, error, reload }
}

// Existing callers serialize all writes; concurrent callers lock only the supplied scope (or target).
export function useWrite({ concurrent = false } = {}) {
  const pending = useRef(new Map())
  const [writes, setWrites] = useState(new Map())
  const [failures, setFailures] = useState(new Map())

  async function run(target, write, { scope = target } = {}) {
    const key = concurrent ? scope : 'all'
    if (pending.current.has(key)) return
    pending.current.set(key, target)
    setWrites(new Map(pending.current))
    setFailures(current => {
      const next = concurrent ? new Map(current) : new Map()
      next.delete(target)
      return next
    })
    try { await write() }
    catch (error) { setFailures(current => new Map(current).set(target, error.message)) }
    finally {
      pending.current.delete(key)
      setWrites(new Map(pending.current))
    }
  }

  return {
    busy: writes.size > 0, target: [...writes.values()].at(-1) ?? null, run,
    busyFor: scope => writes.has(concurrent ? scope : 'all'),
    isPending: target => [...writes.values()].includes(target),
    errorFor: target => failures.get(target) ?? '',
  }
}

function CopyButton({ label, text }) {
  const [error, setError] = useState('')
  async function copy() {
    setError('')
    try { await navigator.clipboard.writeText(text) }
    catch { setError('无法访问剪贴板。') }
  }
  return <>
    <Action onClick={copy}>{label}</Action>
    <FormError message={error} />
  </>
}

function downloadHandoff({ id, copyText }) {
  const url = URL.createObjectURL(new Blob([copyText], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${id}.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function RecordTime({ value }) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : <time className="work-sub" dateTime={date.toISOString()}>{timeFormat.format(date)}</time>
}

function usePiBot(catalog) {
  const [configured, setConfigured] = useState(null)
  const current = catalog.agentBots?.find(bot => bot.id === 'pi-local')
  const bot = configured && (!current || configured.profileRevision >= (current.profileRevision ?? 0))
    ? { ...current, ...configured } : current
  return [bot, setConfigured]
}

function ProfileSnapshot({ profile, snapshot = true }) {
  return <details className="handoff-profile-snapshot">
    <summary>{snapshot ? '交接时的 Bot 职责' : 'Bot 职责'}{Number.isInteger(profile.revision ?? profile.profileRevision) && ` · 版本 ${profile.revision ?? profile.profileRevision}`}</summary>
    <dl className="handoff-profile-values">
      <div><dt>用途</dt><dd>{profile.purpose}</dd></div>
      {profileLists.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>
        {Array.isArray(profile[key]) && <ul>{profile[key].map((item, index) => <li key={index}>{item}</li>)}</ul>}
      </dd></div>)}
      <div><dt>任务模板</dt><dd>{profile.taskTemplate}</dd></div>
      <div><dt>结果类型</dt><dd>{resultTypes.find(([value]) => value === profile.resultType)?.[1] ?? profile.resultType}</dd></div>
    </dl>
  </details>
}

export function HandoffRecord({ handoff, platformName, disabled, executing, repairing = false, rechecking = false, error, onUpdate, onReview, onQuality, onRecheck, onRepair, onRecheckRepair, showHeading = true }) {
  const [result, setResult] = useState('')
  const [note, setNote] = useState('')
  const active = activeStatuses.has(handoff.status)
  const review = handoff.review
  const reportTask = handoff.packet?.botProfile?.resultType === 'media-quality'
  const awaitingReview = handoff.status === 'done' && handoff.report && !review
  const status = executing ? 'running' : awaitingReview ? 'awaiting_user' : handoff.status
  const statusLabel = executing ? '执行质检中…' : awaitingReview ? '待验收' : statusLabels[handoff.status] ?? handoff.status
  const qualityIssues = isQualityReport(handoff.report) && handoff.status === 'done' && ((Array.isArray(handoff.report.issues) && handoff.report.issues.length > 0) ||
    (Array.isArray(handoff.report.checks) && handoff.report.checks.some(check => check?.status === 'failed')))
  const needsRepair = Boolean(qualityIssues) && handoff.botId === 'local-quality' && Boolean(onRepair)
  const canRecheckRepair = handoff.botId === 'local-repair' && handoff.status === 'done' && Boolean(onRecheckRepair)

  function recordResult(event) {
    event.preventDefault()
    if (disabled) return
    const status = event.nativeEvent.submitter?.value
    const text = result.trim()
    if (text && (status === 'done' || status === 'failed')) onUpdate(handoff.id, status, text)
  }

  function recordReview(event) {
    event.preventDefault()
    if (disabled) return
    const decision = event.nativeEvent.submitter?.value
    if (decision === 'accepted' || (decision === 'rejected' && note.trim())) onReview(handoff.id, decision, note.trim())
  }

  return <article className="channel-detail handoff-record" data-handoff-id={handoff.id} aria-busy={executing || undefined}>
    {showHeading && <div className="channel-top">
      <h3>{handoff.botName || (handoff.botId ?? '临时 Bot')}</h3>
      <span className={`agent-status ${status}`}>{statusLabel}</span>
      {review && <span className={`agent-status ${review.decision === 'accepted' ? 'done' : 'failed'}`}>{review.decision === 'accepted' ? '已验收' : '已退回'}</span>}
      {platformName && <span className="work-sub">{platformName}</span>}
      <RecordTime value={handoff.updatedAt ?? handoff.createdAt} />
    </div>}
    {handoff.packet?.botProfile && <ProfileSnapshot profile={handoff.packet.botProfile} />}
    {handoff.instructions && <details className="fields">
      <summary>交接指令</summary>
      <label className="wide">已提交的交接指令<textarea readOnly rows={2} value={handoff.instructions} /></label>
    </details>}
    {handoff.report && (isQualityReport(handoff.report) ? <QualityReport handoff={handoff} />
      : isRepairReport(handoff.report) ? <RepairReport handoff={handoff} />
      : <FormError message="暂不支持此报告类型或版本。" />)}
    {handoff.result && handoff.result !== handoff.report?.summary && <section className="handoff-text-result" aria-label="处理结果">
      <h4>处理结果</h4>
      <ResultContent text={handoff.result} />
      <CopyButton label="复制结果" text={handoff.result} />
    </section>}
    {review && <div className="handoff-review-result">
      <RecordTime value={review.at} />
      {review.note && <p>{review.note}</p>}
    </div>}
    <div className="row-actions">
      {handoff.copyText && <>
        <CopyButton label="复制交接内容" text={handoff.copyText} />
        <Action onClick={() => downloadHandoff(handoff)}>下载 Markdown</Action>
      </>}
      {handoff.botId === 'local-quality' && handoff.status === 'queued' && <Action disabled={disabled} onClick={() => onQuality(handoff.id)}>{executing ? '执行质检中…' : '执行质检'}</Action>}
      {reportTask && terminalStatuses.has(handoff.status) && <Action disabled={disabled} onClick={() => onRecheck(handoff.id)}>重新检查</Action>}
      {needsRepair && <Action data-repair-handoff={handoff.id} disabled={disabled || repairing} onClick={() => onRepair(handoff.id)}>{repairing ? '正在交给修复 Bot…' : '交给修复 Bot'}</Action>}
      {canRecheckRepair && <Action data-recheck-repair={handoff.id} disabled={disabled || rechecking} onClick={() => onRecheckRepair(handoff.id)}>{rechecking ? '正在重新质检…' : '用修复结果重新质检'}</Action>}
      {active && <Action disabled={disabled} onClick={() => onUpdate(handoff.id, 'cancelled')}>取消交接</Action>}
    </div>
    {awaitingReview && isQualityReport(handoff.report) && <form className="fields handoff-review" onSubmit={recordReview}>
      <label className="wide">验收备注<textarea name="reviewNote" rows={2} maxLength={reviewNoteLimit} value={note} disabled={disabled}
        onChange={event => setNote(event.target.value)} /></label>
      <div className="wide row-actions">
        <Action type="submit" value="accepted" disabled={disabled}>验收通过</Action>
        <Action type="submit" value="rejected" disabled={disabled || !note.trim()}>退回</Action>
      </div>
    </form>}
    {active && !handoff.botId && <details>
      <summary>记录结果</summary>
      <form className="fields" onSubmit={recordResult}>
        <label className="wide">处理结果<textarea required rows={2} maxLength={resultLimit} value={result} disabled={disabled}
          onChange={event => setResult(event.target.value)} /></label>
        <div className="wide row-actions">
          <Action type="submit" value="done" disabled={disabled || !result.trim()}>标记完成</Action>
          <Action type="submit" value="failed" disabled={disabled || !result.trim()}>标记失败</Action>
        </div>
      </form>
    </details>}
    <FormError message={error} />
  </article>
}

export function HandoffDialog({ work, dialog, request, setDialog }) {
  const desk = useDesk()
  const { catalog, platform } = desk
  const bots = useDialogList(request, botsPath, 'bots')
  const query = new URLSearchParams({ workId: work.id })
  const history = useDialogList(request, `${handoffsPath}?${query}`, 'handoffs')
  const write = useWrite()
  const [managing, setManaging] = useState(false)
  const [botId, setBotId] = useState(dialog?.botId ?? '')
  const [botName, setBotName] = useState(dialog?.botName ?? '')
  const [platformId, setPlatformId] = useState(dialog?.platformId ?? '')
  const [instructions, setInstructions] = useState(dialog?.instructions ?? '')
  const autofill = useRef(dialog?.instructionsAutofill ?? null)
  const attempt = useRef(null)
  const recheckAttempts = useRef(new Map())
  const repairAttempts = useRef(new Map())
  const recheckRepairAttempts = useRef(new Map())
  const [piBot, setPiBot] = usePiBot(catalog)
  const enabledBots = bots.items.filter(bot => bot.enabled && bot.id !== 'pi-local')
  const pi = piBot?.status !== 'unavailable' ? piBot : null
  const choices = [['', '临时 Bot'], ...enabledBots.map(bot => [bot.id, bot.name])]
  if (pi) choices.push([pi.id, pi.name])
  const forPi = botId === 'pi-local'
  const selectedBot = forPi ? piBot : bots.items.find(bot => bot.id === botId)
  const taskTemplate = selectedBot?.profile?.taskTemplate

  useEffect(() => {
    if (taskTemplate === undefined && botId) return
    setInstructions(current => {
      if (current.trim() && (autofill.current === null || current !== autofill.current)) return current
      const next = taskTemplate ?? ''
      autofill.current = next
      return next
    })
  }, [botId, taskTemplate])
  const active = new Set((catalog.agentTasks ?? []).filter(task => task.workId === work.id &&
    ['queued', 'running', 'awaiting_login', 'awaiting_user'].includes(task.status)).map(task => task.platform))
  const piBlocked = forPi && !publishPlatforms(work, desk).some(({ id }) => !active.has(id) &&
    (!dialog?.edition || editionForPlatform(id) === dialog.edition))
  const invalidRecipient = !choices.some(([id]) => id === botId)
  if (invalidRecipient) choices.push([botId, '所选 Bot 不可用'])
  const maxInstructions = forPi ? piInstructionsLimit : instructionsLimit
  const text = instructions.trim()
  const disabled = write.busy || (!forPi && history.loading)
  const canSubmit = !disabled && !invalidRecipient && !piBlocked && (forPi || text.length > 0) && text.length <= maxInstructions

  function submit(event) {
    event.preventDefault()
    if (!canSubmit) return
    if (forPi) {
      setDialog({ type: 'enqueue', workId: work.id, edition: dialog?.edition, note: text,
        parent: dialog?.parent, returnHandoff: { ...dialog, botId, botName, platformId, instructions, instructionsAutofill: autofill.current } })
      return
    }
    const name = botName.trim()
    const body = {
      workId: work.id, instructions: text,
      ...(botId ? { botId } : name ? { botName: name } : {}),
      ...(platformId ? { platform: platformId } : {}),
    }
    void write.run('create', async () => {
      const payload = JSON.stringify(body)
      if (attempt.current?.payload !== payload) attempt.current = { payload, id: crypto.randomUUID() }
      const { handoff } = await request(handoffsPath, { ...body, requestId: attempt.current.id })
      history.setItems(items => [handoff, ...items.filter(item => item.id !== handoff.id)])
      attempt.current = null
      autofill.current = null
      setInstructions('')
    })
  }

  function update(id, status, result) {
    void write.run(id, async () => {
      const { handoff } = await request(`${handoffsPath}/update`, { id, status, result })
      history.setItems(items => items.map(item => item.id === handoff.id ? handoff : item))
    })
  }

  function review(id, decision, note) {
    void write.run(id, async () => {
      const { handoff } = await request(`${handoffsPath}/update`, { id, action: 'review', decision, note })
      history.setItems(items => items.map(item => item.id === handoff.id ? handoff : item))
    })
  }

  function executeQuality(id) {
    void write.run(`quality:${id}`, async () => {
      const { handoff } = await request(`${handoffsPath}/quality`, { id })
      history.setItems(items => items.map(item => item.id === handoff.id ? handoff : item))
    })
  }

  function recheck(id) {
    void write.run(id, async () => {
      if (!recheckAttempts.current.has(id)) recheckAttempts.current.set(id, crypto.randomUUID())
      const { handoff } = await request(`${handoffsPath}/recheck`, { id, requestId: recheckAttempts.current.get(id) })
      history.setItems(items => [handoff, ...items.filter(item => item.id !== handoff.id)])
      recheckAttempts.current.delete(id)
    })
  }

  function repair(id) {
    if (!repairAttempts.current.has(id)) repairAttempts.current.set(id, crypto.randomUUID())
    void write.run(`repair:${id}`, async () => {
      const { handoff } = await request(`${handoffsPath}/repair`, { id, requestId: repairAttempts.current.get(id) })
      history.setItems(items => [handoff, ...items.filter(item => item.id !== handoff.id)])
    }).finally(() => repairAttempts.current.delete(id))
  }

  function recheckRepair(id) {
    if (!recheckRepairAttempts.current.has(id)) recheckRepairAttempts.current.set(id, crypto.randomUUID())
    void write.run(`recheck-repair:${id}`, async () => {
      const { handoff } = await request(`${handoffsPath}/quality-from-repair`, { id, requestId: recheckRepairAttempts.current.get(id) })
      history.setItems(items => [handoff, ...items.filter(item => item.id !== handoff.id)])
    }).finally(() => recheckRepairAttempts.current.delete(id))
  }

  if (managing) return <BotRegistry bots={bots} piBot={piBot} setPiBot={setPiBot} request={request} close={() => setManaging(false)} back />

  return <Modal id="handoff" titleId="handoff-title" className="dialog-md" setDialog={() => { if (!write.busy) setDialog(null) }}>
    <DialogHeader id="handoff" titleId="handoff-title" title="交接给 Bot" closeLabel="关闭交接窗口">{work.title}</DialogHeader>
    <div className="dialog-body fields">
      <form id="handoff-form" className="wide fields" onSubmit={submit}>
        <div className="wide field-caption-row">
          <Action className="btn btn-pill btn-sm" aria-haspopup="dialog" disabled={write.busy} onClick={() => setManaging(true)}>管理 Bot</Action>
        </div>
        <label className={forPi ? 'wide' : undefined}>接收 Bot<FilterSelect name="botId" label="接收 Bot" choices={choices} filter={{ botId }} setFilter={value => setBotId(value.botId)}
          disabled={write.busy} menuClassName="handoff-select-menu" /></label>
        {!forPi && <label>平台（可选）<FilterSelect name="platform" label="平台" choices={[
            ['', '不指定平台'], ...catalog.platforms.map(item => [item.id, item.name]),
          ]} filter={{ platform: platformId }} setFilter={value => setPlatformId(value.platform)} disabled={write.busy} menuClassName="handoff-select-menu" /></label>}
        {!botId && <label className="wide">临时 Bot 名称（可选）<input name="botName" maxLength={botNameLimit} value={botName}
          disabled={write.busy} onChange={event => setBotName(event.target.value)} /></label>}
        <label className="wide">{forPi ? '发布准备要求（可选）' : '交接指令'}<textarea name="instructions" rows={3} maxLength={maxInstructions} value={instructions} required={!forPi}
          disabled={write.busy} onChange={event => { autofill.current = null; setInstructions(event.target.value) }} /></label>
        <FormError message={piBlocked && '当前版本的发布平台均已发布或已在队列中。'} />
        <FormError message={bots.error && `无法读取 Bot 列表。${bots.error}`} />
        <FormError message={write.errorFor('create')} />
      </form>
      <section className="wide edition-section" aria-labelledby="handoff-history-title">
        <div className="edition-section-head">
          <h3 id="handoff-history-title">交接记录</h3>
          <Action disabled={write.busy || history.loading} onClick={history.reload}>刷新记录</Action>
        </div>
        <FormError message={history.error} />
        {history.loading && <p className="work-sub" role="status">正在读取交接记录…</p>}
        {!history.loading && !history.error && history.items.length === 0 && <p className="edition-empty">暂无交接记录。</p>}
        {history.items.map(handoff => <HandoffRecord key={handoff.id} handoff={handoff} disabled={write.busy || history.loading}
          executing={write.target === `quality:${handoff.id}`} repairing={write.target === `repair:${handoff.id}`}
          rechecking={write.target === `recheck-repair:${handoff.id}`}
          platformName={platform(handoff.platform)?.name ?? handoff.platform}
          error={write.errorFor(handoff.id) || write.errorFor(`quality:${handoff.id}`) || write.errorFor(`repair:${handoff.id}`) || write.errorFor(`recheck-repair:${handoff.id}`)}
          onUpdate={update} onReview={review} onQuality={executeQuality} onRecheck={recheck} onRepair={repair} onRecheckRepair={recheckRepair} />)}
      </section>
    </div>
    <footer className="dialog-footer">
      <Cancel id="handoff">返回作品</Cancel>
      <Action className="btn btn-primary" type="submit" form="handoff-form" disabled={!canSubmit}>
        {write.busy ? '保存中…' : forPi ? '选择发布平台' : '创建交接'}
      </Action>
    </footer>
  </Modal>
}

function BotProfileEditor({ bot, busy, error, close, save }) {
  const [profile, setProfile] = useState(() => ({
    purpose: bot.profile?.purpose ?? '', taskTemplate: bot.profile?.taskTemplate ?? '',
    resultType: bot.profile?.resultType ?? 'text',
    ...Object.fromEntries(profileLists.map(([key]) => [key, (bot.profile?.[key] ?? []).join('\n')])),
  }))
  const change = (key, value) => setProfile(current => ({ ...current, [key]: value }))

  function submit(event) {
    event.preventDefault()
    if (busy) return
    save({
      purpose: profile.purpose.trim(), taskTemplate: profile.taskTemplate.trim(), resultType: profile.resultType,
      ...Object.fromEntries(profileLists.map(([key]) => [key, profile[key].split(/\r?\n/).map(line => line.trim()).filter(Boolean)])),
    })
  }

  return <Modal id="handoff-bot-profile" titleId="handoff-bot-profile-title" className="dialog-md" setDialog={() => { if (!busy) close() }}>
    <DialogHeader id="handoff-bot-profile" titleId="handoff-bot-profile-title" title="编辑 Bot 职责" closeLabel="关闭 Bot 职责编辑">{bot.name}</DialogHeader>
    <form id="handoff-bot-profile-form" className="dialog-body fields" onSubmit={submit}>
      <label className="wide">用途<textarea name="purpose" rows={2} value={profile.purpose} disabled={busy}
        onChange={event => change('purpose', event.target.value)} /></label>
      {profileLists.map(([key, label]) => <label key={key}>{label}<textarea name={key} rows={3} value={profile[key]} disabled={busy}
        onChange={event => change(key, event.target.value)} /></label>)}
      <label className="wide">任务模板<textarea name="taskTemplate" rows={3} value={profile.taskTemplate} disabled={busy}
        onChange={event => change('taskTemplate', event.target.value)} /></label>
      <label className="wide">结果类型<FilterSelect name="resultType" label="结果类型" choices={resultTypes} filter={profile}
        setFilter={setProfile} disabled={busy} menuClassName="handoff-select-menu" /></label>
      <FormError message={error} />
    </form>
    <footer className="dialog-footer">
      <Cancel id="handoff-bot-profile">返回 Bot 管理</Cancel>
      <Action className="btn btn-primary" type="submit" form="handoff-bot-profile-form" disabled={busy}>{busy ? '保存中…' : '保存职责'}</Action>
    </footer>
  </Modal>
}

const concurrencyChoices = Array.from({ length: 8 }, (_, i) => [String(i + 1), String(i + 1)])
function publishLimit(value) {
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : 3
}

function BotRegistry({ bots, piBot, setPiBot, request, close, back = false }) {
  const { catalog } = useDesk()
  const [limit, setLimit] = useState(() => publishLimit(catalog.publishConcurrency))
  const [readingLimit, setReadingLimit] = useState(Boolean(piBot))
  const [limitError, setLimitError] = useState('')
  const piId = piBot?.id
  useEffect(() => {
    if (!piId) return
    const controller = new AbortController()
    setReadingLimit(true)
    request('/api/catalog', undefined, controller.signal).then(latest => {
      if (!controller.signal.aborted) setLimit(publishLimit(latest.publishConcurrency))
    }).catch(error => {
      if (!controller.signal.aborted) setLimitError(error.message)
    }).finally(() => {
      if (!controller.signal.aborted) setReadingLimit(false)
    })
    return () => controller.abort()
  }, [piId, request, catalog.publishConcurrency])
  const write = useWrite()
  const [name, setName] = useState('')
  const [registration, setRegistration] = useState(null)
  const [editing, setEditing] = useState(null)
  const disabled = write.busy || bots.loading
  const registryBots = [...bots.items.filter(bot => bot.id !== 'pi-local'), ...(piBot ? [piBot] : [])]

  function register(event) {
    event.preventDefault()
    if (disabled || !name.trim()) return
    void write.run('register', async () => {
      const data = await request(botsPath, { action: 'register', name: name.trim() })
      bots.setItems(data.bots)
      setRegistration({ id: data.bot.id, name: data.bot.name, token: data.token })
      setName('')
    })
  }

  function revoke(id) {
    void write.run(id, async () => {
      const data = await request(botsPath, { action: 'revoke', id })
      bots.setItems(data.bots)
      setRegistration(current => current?.id === id ? null : current)
    })
  }

  function configure(profile) {
    void write.run(`configure:${editing.id}`, async () => {
      const data = await request(botsPath, { action: 'configure', id: editing.id, expectedRevision: editing.profileRevision, profile })
      bots.setItems(data.bots)
      if (editing.id === 'pi-local') {
        setPiBot(data.catalog?.agentBots?.find(bot => bot.id === editing.id) ??
          data.bots.find(bot => bot.id === editing.id) ?? { ...editing, profile, profileRevision: editing.profileRevision + 1 })
      }
      setEditing(null)
    })
  }

  function changeLimit({ publishConcurrency }) {
    const next = Number(publishConcurrency)
    if (disabled || readingLimit || next === limit) return
    setLimitError('')
    void write.run('concurrency', async () => {
      const data = await request('/api/agent/concurrency', { limit: next, previous: limit })
      const saved = data.catalog?.publishConcurrency ?? data.limit
      if (publishLimit(saved) !== saved) throw new Error('未取得最大并行任务数。')
      setLimit(saved)
    })
  }

  function reload() {
    bots.reload()
    if (piBot) void write.run('registry', async () => {
      const catalog = await request('/api/catalog')
      setLimit(publishLimit(catalog.publishConcurrency))
      setLimitError('')
      const latest = catalog.agentBots?.find(bot => bot.id === 'pi-local')
      if (latest) setPiBot(latest)
    })
  }

  if (editing) return <BotProfileEditor key={editing.id} bot={editing} busy={write.busy} error={write.errorFor(`configure:${editing.id}`)}
    close={() => setEditing(null)} save={configure} />

  return <Modal id="handoff-bots" titleId="handoff-bots-title" className="dialog-md" setDialog={() => { if (!write.busy) close() }}>
    <DialogHeader id="handoff-bots" titleId="handoff-bots-title" title="管理 Bot" closeLabel="关闭 Bot 管理" />
    <div className="dialog-body fields">
      <form className="wide fields" onSubmit={register}>
        <label className="wide accounts-add">Bot 名称
          <span className="accounts-add-row">
            <input maxLength={botNameLimit} value={name} required disabled={disabled} onChange={event => setName(event.target.value)} />
            <Action className="btn btn-primary" type="submit" disabled={disabled || !name.trim()}>注册 Bot</Action>
          </span>
        </label>
        <FormError message={write.errorFor('register')} />
      </form>
      {registration?.token && <div className="wide fields">
        <label className="wide">{registration.name} 的令牌（仅显示一次）<input value={registration.token} readOnly autoComplete="off" spellCheck={false} /></label>
        <div className="wide row-actions"><CopyButton label="复制令牌" text={registration.token} /></div>
      </div>}
      <section className="wide edition-section" aria-labelledby="registered-bots-title">
        <div className="edition-section-head">
          <h3 id="registered-bots-title">已注册 Bot</h3>
          <Action disabled={disabled || readingLimit} onClick={reload}>刷新列表</Action>
        </div>
        <FormError message={bots.error || write.errorFor('registry')} />
        {bots.loading && <p className="work-sub" role="status">正在读取 Bot 列表…</p>}
        {!bots.loading && !bots.error && registryBots.length === 0 && <p className="edition-empty">暂无已注册 Bot。</p>}
        {registryBots.map(bot => <article key={bot.id} className="channel-detail handoff-bot">
          <div className="channel-top">
            <h4>{bot.name}</h4>
            <span className={`agent-status ${bot.id === 'pi-local' ? bot.status === 'unavailable' ? 'cancelled' : 'done' : bot.enabled ? 'done' : 'cancelled'}`}>
              {bot.id === 'pi-local' ? bot.status === 'unavailable' ? '不可用' : '已启用' : bot.enabled ? '已启用' : '已停用'}
            </span>
            {(bot.builtIn || bot.id === 'pi-local') && <span className="work-sub">内置</span>}
            <RecordTime value={bot.createdAt} />
            <Action disabled={disabled} aria-haspopup="dialog" aria-label={`编辑 ${bot.name} 职责`} onClick={() => setEditing(bot)}>编辑职责</Action>
            {bot.enabled && !bot.builtIn && bot.id !== 'pi-local' && <Action disabled={disabled} aria-label={`撤销 ${bot.name}`} onClick={() => revoke(bot.id)}>撤销</Action>}
          </div>
          {bot.profile?.purpose && <p className="handoff-bot-purpose">{bot.profile.purpose}</p>}
          {bot.id === 'pi-local' && <>
            <label>最大并行任务数<FilterSelect name="publishConcurrency" label="最大并行任务数" choices={concurrencyChoices}
              filter={{ publishConcurrency: String(limit) }} setFilter={changeLimit} menuClassName="handoff-select-menu" disabled={disabled || readingLimit} /></label>
            <FormError message={limitError || write.errorFor('concurrency')} />
          </>}
          {bot.profile && <ProfileSnapshot profile={{ ...bot.profile, revision: bot.profileRevision }} snapshot={false} />}
          <FormError message={write.errorFor(bot.id)} />
        </article>)}
      </section>
    </div>
    <footer className="dialog-footer"><Cancel id="handoff-bots">{back ? '返回交接' : '关闭'}</Cancel></footer>
  </Modal>
}

export function HandoffBotDialog({ request, setDialog }) {
  const { catalog } = useDesk()
  const [piBot, setPiBot] = usePiBot(catalog)
  const bots = useDialogList(request, botsPath, 'bots')
  return <BotRegistry bots={bots} piBot={piBot} setPiBot={setPiBot} request={request} close={() => setDialog(null)} />
}
