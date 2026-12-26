import React from 'react'
import { Action } from './FormControls'
export { Action, FilterSelect } from './FormControls'
import { StickerListingLink, stickerCheckedTime, useDesk } from './shared'

export function PageHead({ title, actions }) {
  return <header className="page-head">
    <h1>{title}</h1>
    {actions && <div className="page-head-actions">{actions}</div>}
  </header>
}

const useIsoLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect

export function SegmentedControl({ label, options, value, onChange, className = '' }) {
  const railRef = React.useRef(null)
  const itemRefs = React.useRef(new Map())
  const [thumb, setThumb] = React.useState(null)
  const [animated, setAnimated] = React.useState(false)

  const measure = React.useCallback(() => {
    const rail = railRef.current
    const active = itemRefs.current.get(value)
    if (!rail || !active) return
    const railBox = rail.getBoundingClientRect()
    const itemBox = active.getBoundingClientRect()
    if (!itemBox.width) return
    const left = itemBox.left - railBox.left
    const top = itemBox.top - railBox.top
    setThumb(prev => prev && Math.abs(prev.left - left) < .5 && Math.abs(prev.top - top) < .5 &&
      Math.abs(prev.width - itemBox.width) < .5 && Math.abs(prev.height - itemBox.height) < .5
      ? prev : { left, top, width: itemBox.width, height: itemBox.height })
  }, [value])

  useIsoLayoutEffect(() => {
    measure()
    const rail = railRef.current
    if (!rail || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(rail)
    return () => observer.disconnect()
  }, [measure, options.length])

  React.useEffect(() => {
    if (!thumb || animated) return
    const frame = requestAnimationFrame(() => setAnimated(true))
    return () => cancelAnimationFrame(frame)
  }, [thumb, animated])

  return <div ref={railRef} className={`seg-control ${className}`.trim()} role="group" aria-label={label}
    data-ready={thumb ? 'true' : undefined} data-animated={animated ? 'true' : undefined}>
    {thumb && <span className="seg-thumb" aria-hidden="true"
      style={{ width: thumb.width, height: thumb.height, transform: `translate3d(${thumb.left}px, ${thumb.top}px, 0)` }} />}
    {options.map(([id, text]) => <Action key={id} ref={node => { if (node) itemRefs.current.set(id, node); else itemRefs.current.delete(id) }}
      className={`seg-btn${value === id ? ' on' : ''}`} aria-pressed={value === id} onClick={() => onChange(id)}>{text}</Action>)}
  </div>
}

export function Kpi({ label, value, children }) {
  return <div className="kpi-card">
    <span className="kpi-label">{label}</span>
    <strong className="kpi-val">{value}</strong>
    {children && <span className="kpi-sub">{children}</span>}
  </div>
}

export function StickerChanges({ changes }) {
  const { catalog, workById } = useDesk()
  return <ul className="sticker-change-list">{changes.map(change => {
    const checkedAt = stickerCheckedTime(change.checkedAt)
    return <li key={change.id ?? `${change.workId}-${change.checkedAt}`}>
      <strong>{change.title}</strong>
      <span>{catalog.states[change.from] ?? change.from} → {catalog.states[change.to] ?? change.to}
        {change.to === 'approved' && <> <StickerListingLink work={workById(change.workId)} /></>}
      </span>
      {checkedAt && <time dateTime={change.checkedAt}>核对时间 {checkedAt}（北京时间）</time>}
    </li>
  })}</ul>
}

export function stickerSyncSummary(stickerSync) {
  const { job, readError } = stickerSync ?? {}
  const checkedAt = stickerCheckedTime(job?.lastCheckedAt)
  const login = job?.status === 'awaiting_login'
  const running = job?.status === 'running'
  const report = job?.report
  let status = job?.message
  if (login) {
    status = ['待登录', job.login?.account, job.login?.taskSpaceId && `浏览器空间 #${job.login.taskSpaceId}`, job.login?.pageLabel].filter(Boolean).join(' · ')
  } else if (running) {
    status = job.message || '正在核对微信表情专辑…'
  } else if (job?.status === 'failed') {
    status = job.message || '同步失败'
  } else if (job?.status === 'done' && report?.checked > 0 && !report.skipped && !report.unbound) {
    status = `已核对 ${report.checked} 张专辑`
  } else if (!job && !readError) {
    status = '正在读取平台状态…'
  }
  return { checkedAt, login, running, status, readOnly: Boolean(readError) || running }
}

export function StickerSyncControl({ stickerSync, preserveEditingFocus }) {
  const { job, pending, readError, actionError, run, reload } = stickerSync ?? {}
  const { checkedAt, login, status, readOnly } = stickerSyncSummary(stickerSync)
  const meta = readError || actionError || (login || job?.status === 'running' || job?.status === 'failed' ? status : checkedAt ? `最近核对 ${checkedAt}` : '')
  const failed = readError || actionError || job?.status === 'failed'
  return <div className="sticker-sync-control" role="group" aria-label="微信表情核对">
    <Action className="btn btn-pill" disabled={pending || (!job && !readError)} onMouseDown={preserveEditingFocus}
      onClick={() => readOnly ? reload() : run(login ? 'resume' : 'start')}>
      {readOnly ? '查看微信表情核对状态' : login ? '登录后继续微信表情核对' : '微信表情核对'}
    </Action>
    {meta && <span className={failed ? 'form-error' : 'work-sub'} role={failed ? 'alert' : 'status'}>{meta}</span>}
  </div>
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
