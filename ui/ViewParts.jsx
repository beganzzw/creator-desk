import React, { useEffect, useState } from 'react'
import { stickerCheckedTime, useDesk } from './shared'

export function PageHead({ title, actions }) {
  return <header className="page-head">
    <h1>{title}</h1>
    {actions && <div className="page-head-actions">{actions}</div>}
  </header>
}

export function Kpi({ label, value, children }) {
  return <div className="kpi-card">
    <span className="kpi-label">{label}</span>
    <strong className="kpi-val">{value}</strong>
    {children && <span className="kpi-sub">{children}</span>}
  </div>
}

export function Action({ className = 'text-button', ...props }) {
  return <button type="button" className={className} {...props} />
}

function StickerChanges({ changes, currentRun }) {
  const { catalog } = useDesk()
  const describe = change => `${change.title}（${catalog.states[change.from] ?? change.from} → ${catalog.states[change.to] ?? change.to}）`
  const label = currentRun ? '本次变化' : '最近变化'
  if (changes.length === 1) return <p>{label} · {describe(changes[0])}</p>
  return <details><summary>{label} {changes.length} 条 · {describe(changes[0])}</summary>
    <ul>{changes.map(change => <li key={`${change.workId}-${change.checkedAt}`}>{describe(change)} · {stickerCheckedTime(change.checkedAt)}</li>)}</ul>
  </details>
}

export function StickerSync({ albumCount, request, refresh, preserveEditingFocus }) {
  const [command, setCommand] = useState({})
  const [job, setJob] = useState(null)
  const [busy, setBusy] = useState(true)
  const [readError, setReadError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    let timer
    let polls = 0
    let sawRunning = false
    async function update(action) {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
        const snapshot = await request('/api/sticker-sync', action ? { action } : undefined, signal)
        if (controller.signal.aborted) return
        if (!['idle', 'running', 'awaiting_login', 'done', 'failed'].includes(snapshot?.status)) {
          throw new Error('工作台返回了无法识别的任务状态。')
        }
        setJob(snapshot)
        if (snapshot.status === 'running') {
          sawRunning = true
          if (polls < 30) {
            polls++
            timer = setTimeout(() => update(), 2000)
            return
          }
        } else if (command.userInitiated || sawRunning) {
          await refresh()
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setReadError(`暂时无法确认同步状态。${error.message}`)
      }
      if (!controller.signal.aborted) setBusy(false)
    }
    void update(command.action)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [command, request, refresh])

  const login = job?.status === 'awaiting_login'
  const running = job?.status === 'running'
  const terminal = job?.status === 'done' || job?.status === 'failed'
  const changedCount = job?.report?.changed
  const changes = (job?.changes ?? []).slice(0, changedCount ?? 3)
  const checkedAt = stickerCheckedTime(job?.lastCheckedAt)
  const label = readError || (running && !busy) ? '查看同步状态' : login ? '登录后继续同步' : running ? '正在同步…' : '同步平台状态'
  function activate() {
    if (busy) return
    const action = readError || running ? undefined : login ? 'resume' : 'start'
    setBusy(true)
    setCommand({ action, userInitiated: true })
    setReadError('')
  }
  return <section className="sticker-sync" aria-label="微信表情状态同步">
    <div className="sticker-sync-controls">
      <Action className="btn btn-soft btn-sm" aria-disabled={busy} onMouseDown={preserveEditingFocus} onClick={activate}>{label}</Action>
      <span>已登记 {albumCount} 张专辑</span>
    </div>
    <div className="sticker-sync-result" role="status">
      {readError || <>{login ? ['待登录', job.login?.account, job.login?.taskSpaceId && `浏览器空间 #${job.login.taskSpaceId}`, job.login?.pageLabel].filter(Boolean).join(' · ') : job?.message}
        {checkedAt && <span> · 最近核对 {checkedAt}</span>}
        {terminal && changes.length > 0 && <StickerChanges changes={changes} currentRun={changedCount === changes.length} />}
      </>}
    </div>
  </section>
}

export function FilterSelect({ name, label, choices, filter, setFilter }) {
  return <select className="filter-select" aria-label={label} data-filter={name}
    value={filter[name] ?? ''} onChange={event => setFilter({ ...filter, [name]: event.target.value })}>
    {choices.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
  </select>
}

export function MiniCover({ work, fallback, hidePlaceholder = true }) {
  return work?.cover
    ? <img className="mini-cover" src={work.cover.href} alt="" decoding="async" />
    : <div className="mini-cover placeholder" aria-hidden={hidePlaceholder || undefined}>{fallback}</div>
}

export function WorkCardHeading({ workId, children }) {
  const { workById, episodeLabel } = useDesk()
  const work = workById(workId)
  return <div className="review-work-top">
    <MiniCover work={work} fallback={work?.episode ?? work?.series?.slice(0, 2) ?? '作'} />
    <div className="wide">
      <h3>{work?.title ?? workId}</h3>
      <div className="work-sub">{work?.series}{work?.episode ? ` · ${episodeLabel(work.episode)}` : ''} · {children}</div>
    </div>
    {work && <Action data-work={work.id}>作品详情</Action>}
  </div>
}

export function groupByWork(items) {
  const groups = new Map()
  for (const item of items) {
    if (!groups.has(item.workId)) groups.set(item.workId, [])
    groups.get(item.workId).push(item)
  }
  return groups
}
