import React from 'react'
import * as Select from '@radix-ui/react-select'
import { StickerListingLink, stickerCheckedTime, useDesk } from './shared'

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
  return <div className="sticker-sync-control">
    {meta && <span className={readError || actionError || job?.status === 'failed' ? 'form-error' : 'work-sub'} role={readError || actionError ? 'alert' : 'status'}>{meta}</span>}
    <Action className="btn btn-pill" disabled={pending || (!job && !readError)} onMouseDown={preserveEditingFocus}
      onClick={() => readOnly ? reload() : run(login ? 'resume' : 'start')}>
      {readOnly ? '查看同步状态' : login ? '登录后继续同步' : '同步平台状态'}
    </Action>
  </div>
}

export function FilterSelect({ name, label, choices, filter, setFilter, disabled, menuClassName = '' }) {
  const value = filter[name] ?? ''
  // Radix reserves the empty string. Prefix every value so series names cannot collide.
  return <Select.Root value={`:${value}`} onValueChange={item => setFilter({ ...filter, [name]: item.slice(1) })} disabled={disabled}>
    <Select.Trigger className="filter-select filter-select-trigger" aria-label={label} data-filter={name}>
      <Select.Value>{choices.find(([key]) => key === value)?.[1] ?? value}</Select.Value>
      <Select.Icon aria-hidden="true">▾</Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content className={`filter-select-content ${menuClassName}`} position="popper" sideOffset={4} collisionPadding={8} aria-label={label}>
        <Select.Viewport>
          {choices.map(([key, text]) => <Select.Item className="filter-select-item" key={key} value={`:${key}`}>
            <Select.ItemText>{text}</Select.ItemText>
            <Select.ItemIndicator aria-hidden="true">✓</Select.ItemIndicator>
          </Select.Item>)}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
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
