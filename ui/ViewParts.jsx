import React from 'react'
import { useDesk } from './shared'

export function PageHead({ title, children, actions }) {
  return <header className="page-head">
    <div><h1>{title}</h1><p>{children}</p></div>
    {actions && <div className="page-head-actions">{actions}</div>}
  </header>
}

export function Kpi({ label, value, children }) {
  return <div className="kpi-card">
    <span className="kpi-label">{label}</span>
    <strong className="kpi-val">{value}</strong>
    <span className="kpi-sub">{children}</span>
  </div>
}

export function Action({ className = 'text-button', ...props }) {
  return <button type="button" className={className} {...props} />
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
