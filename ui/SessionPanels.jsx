import React, { useState } from 'react'
import { useDesk } from './shared'
import { videoAssets } from '../publish-material.mjs'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Action, FormError, SelectControl } from './FormControls'
import { ArticleBody, ImageSet, isImageSet } from './PlatformMaterial'
import { Cancel, DialogHeader, Modal } from './DialogParts'

const icons = {
  add: 'M12 5v14M5 12h14',
  collapse: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM9 4v16',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
  close: 'M6 6l12 12M6 18 18 6',
  manage: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm6 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z',
}
function Icon({ name }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none"><path d={icons[name]} /></svg>
}

const dayNames = ['执行中', '今天', '昨天', '近7天', '更早']
const phases = { chat:'正在回复', receipt:'正在核对', survey:'后台核对中', preparation:'准备发布中', quality:'质检中', repair:'修复中', review:'复盘中', handoff:'处理中', running:'执行中' }
// The desk stores Beijing wall time without a zone. Also accept ISO instants.
function localStamp(value) {
  if (!value) return ''
  const raw = value.replace(' ', 'T')
  const ms = Date.parse(/T.*(Z|[+-]\d\d:?\d\d)$/i.test(raw) ? raw : `${raw.length === 10 ? raw + 'T00:00' : raw}+08:00`)
  return Number.isFinite(ms) ? new Date(ms + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ') : ''
}
function statusText({ task, label, schedule }) {
  if (schedule) return schedule.label
  return task.receiptChecking ? '正在核对' : label || task.statusLabel || task.status
}
function platformText(task, platformName) {
  const id = task.platform || task.packet?.platform?.id
  return (id && platformName(id)) || task.packet?.platform?.name || task.details?.platform?.name
}
function taskTitle(entry, work) {
  return work?.title || entry.task.details?.work?.title || entry.task.packet?.work?.title || entry.workId || entry.id
}
function canManage(entry) {
  return entry.group === 'ended' && ['done','cancelled'].includes(entry.status || entry.task.status) && !entry.task.result?.chatRequested && !entry.task.result?.restartRequest
}

function HistoryRow({ children, archived, busy, onAction }) {
  const [open, setOpen] = useState(false)
  function showMenu(event) {
    event.preventDefault()
    if (!busy) setOpen(true)
  }
  return <div className="sp-row" onContextMenu={showMenu} onKeyDown={event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) showMenu(event)
  }}>
    {children}
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger asChild><Action className="sp-button sp-more" aria-label="会话操作" disabled={busy}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
          {[3,8,13].map(x => <circle key={x} cx={x} cy="8" r="1.35" />)}
        </svg>
      </Action></Menu.Trigger>
      <Menu.Portal>
        <Menu.Content className="filter-select-content sp-history-menu" align="end" sideOffset={3} collisionPadding={8}>
          <Menu.Item className="filter-select-item" disabled={busy} onSelect={() => onAction(archived ? 'restore' : 'archive')}>
            {archived ? '取消归档' : '归档'}
          </Menu.Item>
          <Menu.Item className="filter-select-item sp-delete" disabled={busy} onSelect={() => onAction('delete')}>删除</Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  </div>
}

function TaskList({ entries, groups, activeId, onSelect, works, platformName, bots, roster, selected, onThread, workspaceActive, historyStates, onHistory }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [botFilter, setBotFilter] = useState('')
  const [deleteId, setDeleteId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const {catalog} = useDesk()
  const allowed = catalog.sessionManageable && new Set(catalog.sessionManageable)
  const eligible = entry => !entry.phase && entry.group === 'ended' && (allowed ? allowed.has(entry.id) : canManage(entry))
  const [picked,setPicked] = useState(null)
  const [confirm,setConfirm] = useState(null)
  const [retention,setRetention] = useState(null)
  const manageable = []
  const archived = filter === 'archived'
  function reset() { setPicked(null); setError('') }
  function toggle(entry) {
    setPicked(old=>old.some(item=>item.id===entry.id) ? old.filter(item=>item.id!==entry.id) : [...old,entry])
  }
  async function changeHistory(entry, action) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onHistory(entry, action)
      setDeleteId(null); setConfirm(null); setRetention(null); reset()
    } catch (reason) {
      setError(reason?.message || String(reason || '会话操作失败'))
    } finally {
      setBusy(false)
    }
  }
  const today = localStamp(new Date().toISOString()).slice(0, 10)
  const term = query.trim().toLowerCase()
  const counts = new Map()
  const days = dayNames.map(() => [])
  let total = 0
  function addRow(row, group, extra = []) {
    const { title, meta, stamp } = row
    if (term && ![title, meta, ...extra].join(' ').toLowerCase().includes(term)) return
    if (group !== 'archived') total++
    counts.set(group, (counts.get(group) || 0) + 1)
    if (filter ? group !== filter : group === 'archived') return
    if (row.entry && eligible(row.entry)) manageable.push(row.entry)
    if (group === 'running') { days[0].push(row); return }
    const age = (Date.parse(today) - Date.parse(stamp.slice(0, 10))) / 86400000
    days[age <= 0 ? 1 : age === 1 ? 2 : age < 7 ? 3 : 4].push(row)
  }
  for (const entry of entries) {
    const { task, botId } = entry
    if (botFilter && botFilter !== botId) continue
    const state = eligible(entry) && historyStates[task.id || entry.id]
    if (state === 'deleted') continue
    const title = taskTitle(entry, works.get(entry.workId))
    const group = entry.phase ? 'running' : entry.group === 'running' ? 'queued' : entry.group
    const status = entry.phase ? (entry.phase === 'running' ? statusText(entry) : phases[entry.phase]) : entry.group === 'running' ? '等待更新' : !entry.schedule && statusText(entry)
    const meta = [roster.get(botId), platformText(task, platformName), status].filter(Boolean).join(' · ')
    const stamp = localStamp(entry.at || task.updatedAt || task.createdAt)
    addRow({ entry, title, meta, stamp, phase:entry.phase }, state === 'archived' ? 'archived' : group,
      [entry.id, entry.workId, task.instructions, task.note, task.result?.expectedAccount, task.details?.materials?.title])
  }
  for (const bot of bots) {
    if (botFilter && botFilter !== bot.id) continue
    for (const thread of bot.runtime?.threads || []) {
      const phase = bot.runningSessions == null
        ? (bot.runtime.status === 'running' && !bot.runtime.handoffId && bot.runtime.threadId === thread.id && 'chat')
        : bot.runningSessions[`thread:${bot.id}:${thread.id}`]
      const id = `thread:${bot.id}:${thread.id}`
      const entry = {id,kind:'thread',botId:bot.id,group:'ended',phase,task:{...thread,status:'done',details:{work:{title:thread.title || '新对话'}}}}
      const state = eligible(entry) && historyStates[id]
      if (state === 'deleted') continue
      addRow({ entry, bot, thread, phase, title: thread.title || thread.id, meta: phase ? `${bot.name} · 正在回复` : bot.name,
        stamp: localStamp(thread.updatedAt || thread.createdAt) }, phase ? 'running' : state === 'archived' ? 'archived' : '')
    }
  }
  const deleting = deleteId && manageable.find(entry=>entry.id===deleteId)
  const choices = [['', `当前 ${total}`]]
  for (const [id, label] of [...groups, ['archived', '已归档']]) {
    choices.push([id, `${label} ${counts.get(id) || 0}`])
  }
  return <>
    <div className="sp-filters">
      <label className="sp-search"><Icon name="search" /><input type="search" aria-label="搜索任务" value={query} onChange={event => { reset(); setQuery(event.target.value) }} /></label>
      <SelectControl label="筛选 Bot" choices={[['', '全部 Bot'], ...roster]} value={botFilter} onValueChange={v=>{ reset(); setBotFilter(v) }} />
      <SelectControl label="任务状态" choices={choices} value={filter} onValueChange={v=>{ reset(); setFilter(v) }} />
    </div>
    <div className="sp-tidy">
      {picked ? <>
        <Action disabled={busy} onClick={()=>setPicked(picked.length===manageable.length ? [] : manageable)}>{picked.length===manageable.length ? '全不选' : '全选'} · {picked.length}</Action>
        <Action disabled={busy || !picked.length} onClick={()=>changeHistory(picked,archived?'restore':'archive')}>{archived?'恢复':'归档'}</Action>
        <Action className="sp-delete" disabled={busy || !picked.length} onClick={()=>setConfirm(picked)}>移除</Action>
        <Action disabled={busy} onClick={reset}>取消</Action>
      </> : <>
        <Action aria-pressed={archived} onClick={()=>setFilter(archived?'':'archived')}>{archived?'返回当前':`已归档 ${counts.get('archived') || 0}`}</Action>
        <Action disabled={!manageable.length || busy} onClick={()=>setPicked([])}>多选</Action>
        {archived && <Action disabled={!manageable.length || busy} onClick={()=>setConfirm(manageable)}>清空</Action>}
        <Action onClick={()=>setRetention({days:catalog.sessionRetention || 0,previous:catalog.sessionRetention || 0})}>保留期限</Action>
      </>}
    </div>
    {error && !deleting && !confirm && !retention && <FormError message={error} />}
    <div className="sp-tasks" aria-label="任务">
      {!days.some(rows=>rows.length) && <p className="sp-blank">{archived?'暂无归档会话':'暂无匹配会话'}</p>}
      {days.map((rows, index) => rows.length > 0 && <details open key={index} className={index === 0 ? 'sp-running' : undefined}>
        <summary>{dayNames[index]}<span>{rows.length}</span></summary>
        {rows.sort((a, b) => b.stamp.localeCompare(a.stamp)).map(({ entry, bot, thread, title, meta, stamp, phase }) => {
          const content = <>
            <span className="sp-line"><span className="sp-cut">{title}</span>
              {phase && <span className="sp-spinner" role="img" aria-label="执行中" />}</span>
            {entry?.schedule && <span className={`sp-meta schedule-${entry.schedule.status}`}>{entry.label}</span>}
            <span className="sp-meta"><span className="sp-cut">{meta}</span>
              {!phase && stamp && <time>{index === 1 ? stamp.slice(11, 16) : stamp.slice(stamp.slice(0, 4) === today.slice(0, 4) ? 5 : 0, 10)}</time>}
            </span>
          </>
          if (picked && eligible(entry)) return <label className="sp-pick" key={entry.id}>
            <input type="checkbox" disabled={busy} checked={picked.some(item=>item.id===entry.id)} onChange={()=>toggle(entry)} />
            <span className="sp-task">{content}</span>
          </label>
          const task = thread ? <Action key={`thread:${bot.id}:${thread.id}`} className="sp-task" data-thread={thread.id}
            aria-current={workspaceActive && selected === bot.id && bot.runtime.threadId === thread.id || undefined}
            onClick={() => onThread(thread.id, bot.id)}>{content}</Action>
            : <Action key={entry.id} className="sp-task" data-agent-session={entry.id} data-session-task={entry.id}
            aria-current={entry.id === activeId || undefined} onClick={() => onSelect(entry.id)}>{content}</Action>
          if (!eligible(entry)) return task
          return <HistoryRow key={entry.id} archived={filter === 'archived'} busy={busy} onAction={action => {
            if (action === 'delete') { setError(''); setDeleteId(entry.id) }
            else void changeHistory(entry, action)
          }}>{task}</HistoryRow>
        })}
      </details>)}
    </div>
    {(confirm || retention) && <Modal id="sp-clean" titleId="sp-clean-title" className="dialog-sm" aria-describedby="sp-clean-desc"
      setDialog={()=>{ if (!busy) { setConfirm(null); setRetention(null); setError('') } }}>
      <DialogHeader id="sp-clean" titleId="sp-clean-title" title={confirm ? `移除 ${confirm.length} 条会话` : '归档会话保留期限'} />
      <div className="dialog-body">
        {retention && <SelectControl menuClassName="retention-options" label="归档会话保留期限" value={String(retention.days)} choices={['0','7','30','90'].map(v=>[v,v==='0'?'永久保留':`${v} 天`])}
          onValueChange={v=>setRetention({...retention,days:Number(v)})} />}
        <p id="sp-clean-desc">{confirm ? '从会话列表永久移除所选记录。' : retention.days ? `保存后立即移除最后更新已满 ${retention.days} 天的归档会话，以后自动清理。` : '归档会话不自动清理。'}任务、回执和复盘数据保留。</p>
        <FormError message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="sp-clean" />
        <Action className="btn btn-primary" disabled={busy || !!retention && retention.days===retention.previous} onClick={()=>changeHistory(confirm || retention,confirm?'delete':'retention')}>{confirm?'确认移除':retention.days?'保存并清理':'保存'}</Action>
      </footer>
    </Modal>}
    {deleting && <Modal id="sp-delete" titleId="sp-delete-title" className="dialog-sm" aria-describedby="sp-delete-description"
      setDialog={() => { if (!busy) { setDeleteId(null); setError('') } }}>
      <DialogHeader id="sp-delete" titleId="sp-delete-title" title="删除会话" />
      <div className="dialog-body">
        <strong className="sp-cut">{taskTitle(deleting, works.get(deleting.workId))}</strong>
        <div className="work-sub">{[roster.get(deleting.botId), platformText(deleting.task, platformName), localStamp(deleting.at)].filter(Boolean).join(' · ')}</div>
        <p id="sp-delete-description">仅从会话列表删除，业务记录保留。</p>
        <FormError message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="sp-delete" />
        <Action className="btn btn-primary sp-confirm" disabled={busy} onClick={() => changeHistory(deleting, 'delete')}>确认删除</Action>
      </footer>
    </Modal>}
  </>
}

export function SessionSidebar({ entries, bots, groups, activeId, activeBotId, onSelect, onBotSelect, works, platformName, onNew, onThread, controls, canCreate, onCollapse, workspaceActive, historyStates = {}, onHistory }) {
  const selected = activeBotId || entries.find(item => item.id === activeId)?.botId || bots[0]?.id
  const roster = new Map(bots.map(bot => [bot.id, bot.name]))
  for (const { botId, task } of entries) {
    if (!roster.has(botId)) roster.set(botId, task.botName || ({ manual: '临时 Bot', 'legacy-publish': '历史发布任务' })[botId] || botId)
  }
  return <aside className="agent-session-nav sp-nav" aria-label="Bot 会话">
    <div className="sp-head">
      <Action className="sp-button" disabled={!canCreate} onClick={() => onNew()}><Icon name="add" />新建会话</Action>
      <SelectControl label="切换 Bot" choices={bots.map(bot => [bot.id, bot.name])} disabled={!bots.length}
        value={workspaceActive ? selected || '' : ''} emptyLabel="切换 Bot" onValueChange={id => onBotSelect(id)} />
      <Action className="sp-button" aria-label="折叠侧栏" onClick={() => onCollapse()}><Icon name="collapse" /></Action>
    </div>
    <TaskList bots={bots} roster={roster} selected={selected} onThread={onThread} workspaceActive={workspaceActive}
      entries={entries} groups={groups} activeId={workspaceActive ? null : activeId} historyStates={historyStates} onHistory={onHistory}
      onSelect={onSelect} works={works} platformName={platformName} />
    {controls}
    <Action className="sp-button sp-manage" aria-haspopup="dialog" data-manage-handoff-bots=""><Icon name="manage" />管理 Bot</Action>
  </aside>
}

function safeHref(value, local = false) {
  if (typeof value !== 'string') return ''
  if (local && /^\/(?:asset|api)\//.test(value)) return value
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) ? url.href : ''
  } catch { return '' }
}
function Link({ href, children }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children || href}</a>
}
function Preview({ asset, handoffId, index }) {
  const { role, path, title } = asset
  const href = safeHref(asset.href, true) || (handoffId && ['video', 'cover'].includes(role)
    ? `/api/agent/handoffs/${encodeURIComponent(handoffId)}/assets/${index}` : '')
  const name = path?.split(/[\\/]/).pop() || title || href
  if (!href) return name && <span>{name}</span>
  const source = `${name} ${href}`
  return <div className="sp-preview">
    {role === 'video' || /\.(mp4|mov|webm|m4v)\b/i.test(source)
      ? <video src={href} controls playsInline preload="metadata" aria-label={name} />
      : (role === 'cover' || /\.(png|jpe?g|gif|webp|avif)\b/i.test(source)) && <Link href={href}><img src={href} alt={name} loading="lazy" /></Link>}
    <Link href={href}>{name}</Link>
  </div>
}
function Fields({ rows }) {
  return <dl>{rows.map(([name, value]) => value ? <React.Fragment key={name}><dt>{name}</dt><dd>{value}</dd></React.Fragment> : null)}</dl>
}

const missionSteps = [
  ['materialsChecked', '素材检查'], ['loginVerified', '登录核验'], ['videoUploaded', '视频上传'],
  ['coverUploaded', '封面上传'], ['formCompleted', '表单填写'], ['publicationVerified', '发布核验'],
]
const missionStates = {
  queued: '排队中', running: '执行中', awaiting_login: '等待登录', awaiting_user: '等待确认',
  blocked: '受阻', failed: '失败', done: '已完成', completed: '已完成', cancelled: '已取消',
  unknown: '未知',
}
const uploadStates = {
  progress: '上传中', processing: '处理中', ready: '已就绪', empty: '未上传', unknown: '未知',
  mismatch: '视频不匹配', unavailable: '无法读取',
}
const interruptions = {
  timeout: '超时', exit: '进程退出', restart: '服务重启', pause: '已暂停', account_verification: '账号核验失败',
  materials_changed: '素材有变更', materials_unavailable: '素材不可用', blocked: '受阻', content_failure: '内容处理失败',
}
function MissionDetails({ mission, events, platformName, checkLabels }) {
  const { goal = {}, progress = {}, state, recovery } = mission || {}
  const steps = Object.hasOwn(progress, 'imagesUploaded')
    ? [...missionSteps.slice(0, 2), ['imagesUploaded', '图片组上传'], ...missionSteps.slice(4)] : missionSteps
  const recent = [...(events || [])].sort((a, b) => localStamp(b.at).localeCompare(localStamp(a.at))).slice(0, 10)
  const records = {
    status: ['任务状态', missionStates], snapshot: ['任务记录', missionStates],
    receipt_check: ['回执核对', checkLabels], upload: ['视频上传', uploadStates],
  }
  const saved = [recovery?.hasSavedPage && '原页', recovery?.hasCheckpoint && '检查点', recovery?.hasVideoId && '视频标识'].filter(Boolean)
  return <>
    {mission && <details open><summary>业务目标<span>{missionStates[mission.objectiveState || state] || state}</span></summary>
      <Fields rows={[
        ['目标', { publish_work: '发布作品', verify_receipt: '核对发布回执' }[goal.type]],
        ['作品', goal.workId], ['平台', goal.platform && platformName(goal.platform)], ['目标账号', goal.targetAccount],
        ['最终提交', goal.finalSubmit === 'user' && '用户确认提交'],
        ['已保存', saved.join('、')], ['中断原因', interruptions[recovery?.interruption]],
        ['上传状态', recovery?.awaitingUpload ? '等待上传' : uploadStates[recovery?.uploadOutcome]],
        ['最近核对', checkLabels[recovery?.lastCheck]],
        ['已登记发布', mission.registration && [mission.registration.account, mission.registration.at].filter(Boolean).join(' · ')],
        ['任务', mission.taskId], ['原任务', mission.rootTaskId !== mission.taskId && mission.rootTaskId],
        ['更新', localStamp(mission.updatedAt)],
      ]} />
    </details>}
    {mission && <details open><summary>执行进度</summary>
      <Fields rows={steps.map(([key, label]) => [label,
        progress[key] === true ? '已完成' : progress[key] === false ? '未完成' : '未知',
      ])} />
    </details>}
    {recent.length > 0 && <details><summary>最近执行历史<span>{recent.length}</span></summary>
      <ol>{recent.map(({ kind, detail, at }, index) => {
        const [label, values] = records[kind] || []
        return <li key={index}><time>{localStamp(at)}</time>{[label, values?.[detail] || detail || kind].filter(Boolean).join(' · ')}</li>
      })}</ol>
    </details>}
  </>
}

export function TaskDetails({ entry, work, platformName, checkLabels, onClose, children }) {
  if (!entry?.task) return null
  const { task } = entry
  const { details, packet } = task
  const result = task.result || {}
  const imageTask = isImageSet(result.contentType ? result : details)
  const articleTask = (result.contentType ?? details?.contentType) === 'article'
  const materials = imageTask || articleTask ? details?.materials ?? {} : result.preparedMaterials || result.receiptMaterials || details?.materials || packet?.materials || {}
  const channel = details?.channel || work?.channels?.[task.platform]
  const receipt = result.receipt
  const url = safeHref(receipt?.url)
  const account = result.expectedAccount || result.accountBinding?.account || result.botBinding?.account || channel?.account || channel?.configuredAccount
  const page = result.pageCheckpoint || result.checkpoint
  const space = result.taskSpaceId || page?.taskSpaceId || result.checkpoint?.taskSpaceId
  const label = result.pageLabel || page?.pageLabel || result.checkpoint?.pageLabel
  const media = work && !imageTask && !articleTask ? videoAssets(work, task.platform, channel) : null
  const assets = details?.assets ?? packet?.assets ?? (media ? [media.video, ...media.covers].filter(Boolean) : [])
  const draft = safeHref(details?.draft?.href, true)
  const log = Array.isArray(result.log) ? result.log : []
  const history = log.length ? log : [
    { at: task.createdAt, text: task.instructions || task.note },
    { at: task.updatedAt, text: typeof result === 'string' ? result : result.message || task.report?.summary },
    { at: task.review?.at, text: task.review?.note },
  ].filter(line => line.text)
  const title = materials.title || taskTitle(entry, work)
  return <aside key={entry.id} className="agent-task-details" aria-label="任务详情">
    <div className="sp-head"><strong>任务详情</strong><Action className="sp-button" aria-label="关闭任务详情" onClick={() => onClose()}><Icon name="close" /></Action></div>
    <div className="sp-info">
      <Fields rows={[['平台', platformText(task, platformName)], ['账号', account || receipt?.account], ['状态', statusText(entry)], ['更新', localStamp(task.updatedAt || entry.at)]]} />
      {children && <div className="sp-actions">{children}</div>}
    </div>
    {entry.schedule && <details open><summary>平台定时发布</summary><Fields rows={[
      ['北京时间', entry.schedule.at.replace('T', ' ')],
      ['回读', typeof entry.schedule.readback === 'string' && entry.schedule.readback], ['证据', typeof entry.schedule.evidence === 'string' && entry.schedule.evidence],
    ]} /></details>}
    {entry.kind === 'publish' && <MissionDetails mission={task.mission} events={task.missionEvents} platformName={platformName} checkLabels={checkLabels} />}
    {receipt && <details open><summary>发布回执</summary><Fields rows={[
      ['状态', (channel?.status === receipt.status && channel?.statusLabel) || receipt.status], ['账号', account && receipt.account !== account && receipt.account], ['提交', receipt.submittedAt?.replace('T', ' ')],
      ['公开页', url && <Link href={url} />], ['证据', safeHref(receipt.evidence) ? <Link href={receipt.evidence} /> : receipt.evidence],
    ]} /></details>}
    {articleTask && <section className="platform-material article-material"><strong>文章 · {materials.title}</strong>{details?.materialError && <p role="alert">{details.materialError}</p>}<ArticleBody body={materials.body} images={details?.images} /></section>}
    {imageTask && <ImageSet images={details?.images} title={materials.title} body={materials.body} error={details?.materialError} />}
    {!articleTask && !imageTask && (assets.length > 0 || details?.materialError || draft) && <details open><summary>素材</summary>
      <div className="sp-assets">
        {details?.materialError && <span className="form-error">{details.materialError}</span>}
        {assets.map((asset, index) => <Preview key={asset.href || asset.path || index} asset={asset} index={index} handoffId={packet?.assets && task.id} />)}
        {draft && <Link href={draft}>{details.draft.title || '文案文件'}</Link>}
      </div>
    </details>}
    {!articleTask && !imageTask && <details open><summary>文案</summary><Fields rows={[
      ['标题', title], ['正文', materials.body], ['话题', Array.isArray(materials.topics) ? materials.topics.join(' ') : materials.topics],
    ]} /></details>}
    {(space || label) && <details open><summary>原浏览器</summary><Fields rows={[['空间', space], ['标签', label]]} /></details>}
    {history.length > 0 && <details><summary>历史日志<span>{history.length}</span></summary>
      <ol>{history.map((line, index) => <li key={index}><time>{localStamp(line.at)}</time>{line.text}</li>)}</ol>
    </details>}
  </aside>
}
