import { Fragment, useState } from 'react'
import { Action, FilterSelect, PageHead } from './ViewParts'
import { InlineSkeleton, StorageBodySkeleton } from './LoadingSkeleton'
import { Modal, DialogHeader, Cancel } from './DialogParts'
import { useDesk } from './shared'
import { indexProjects, size } from './WorkStorage'
import { Confirmation, JobReport, ProjectConfirmation, PurgeConfirmation, isProject, isPurge, states, sum, time } from './StorageJobs'
import useStorage from './useStorage'

const labels = { ready: '可预检', removable: '可删工程', purge: '可删作品', blocked: '已阻止', unsupported: '未适配', empty: '无缓存' }
const statusChoices = { ready: '可预检', removable: '可删工程', purge: '可删作品', blocked: '已阻止', unsupported: '未适配', empty: '无缓存' }

function status(project) {
  if (!project.supported && project.purge) return project.purge.reason ? 'blocked' : 'purge'
  if (!project.supported) return 'unsupported'
  if (project.reason && project.reason !== '无缓存') return 'blocked'
  if (!project.bytes || project.reason) return 'empty'
  return project.cacheKind === 'webpack' || project.published > 0 ? 'ready' : 'blocked'
}
const eligible = project => status(project) === 'ready'
const removable = project => Boolean(project.removal && !project.removal.reason)

function matchesStatus(project, value) {
  if (!value) return true
  if (value === 'removable') return removable(project)
  return status(project) === value
}

const pct = (part, total) => total > 0 && part > 0 ? Math.max(0.4, Math.min(100, (part / total) * 100)) : 0

function Capacity({ projects, volume, measured, filterStatus, onFilterStatus }) {
  const ready = projects.filter(eligible)
  const available = sum(ready, 'bytes')
  const projectTotal = sum(projects, 'projectBytes')
  const deliveryTotal = sum(projects, 'deliveryBytes')
  const canRemove = projects.filter(removable)
  const removableTotal = sum(canRemove, 'projectBytes')
  const used = Math.max(0, (volume.total || 0) - (volume.free || 0))
  const nonCacheProject = Math.max(0, projectTotal - available)
  const otherUsed = Math.max(0, used - projectTotal - deliveryTotal)
  const usedPercent = volume.total > 0 ? Math.round((used / volume.total) * 100) : 0
  return <section className="panel storage-capacity" aria-label="磁盘与工程占用">
    <div className="storage-volume">
      <div className="storage-volume-head">
        <strong className="storage-cap-hero">可用 {size(volume.free)}</strong>
        <div className="storage-volume-meta">
          <span>已用 {usedPercent}%</span>
          <span>共 {size(volume.total)}</span>
        </div>
      </div>
      {volume.total > 0 && <>
        <progress className="storage-sr-progress" aria-label="磁盘已用空间" max={volume.total} value={used} />
        <div className="storage-seg-bar" aria-hidden="true">
          {otherUsed > 0 && <span className="seg-other" style={{ width: `${pct(otherUsed, volume.total)}%` }} />}
          {measured && nonCacheProject > 0 && <span className="seg-project" style={{ width: `${pct(nonCacheProject, volume.total)}%` }} />}
          {measured && available > 0 && <span className="seg-cache" style={{ width: `${pct(available, volume.total)}%` }} />}
          {measured && deliveryTotal > 0 && <span className="seg-delivery" style={{ width: `${pct(deliveryTotal, volume.total)}%` }} />}
        </div>
        <div className="storage-legend" aria-hidden="true">
          <span><i className="seg-other" />其他已用</span>
          <span><i className="seg-project" />工程占用</span>
          <span><i className="seg-cache" />可清理缓存</span>
          <span><i className="seg-delivery" />交付包</span>
        </div>
      </>}
    </div>
    <div className="storage-kpis">
      <div className="storage-kpi">
        <span className="storage-cap-label">工程占用</span>
        <strong>{size(measured ? projectTotal : null)}</strong>
      </div>
      <div className="storage-kpi">
        <span className="storage-cap-label">交付包</span>
        <strong>{size(measured ? deliveryTotal : null)}</strong>
      </div>
      <button type="button" className={`storage-kpi storage-kpi-btn${filterStatus === 'ready' ? ' active' : ''}`}
        disabled={!measured || !ready.length} onClick={() => onFilterStatus(filterStatus === 'ready' ? '' : 'ready')}>
        <span className="storage-cap-label">可清理缓存</span>
        <strong className={available > 0 ? 'storage-amount' : 'storage-muted'}>{size(measured ? available : null)}</strong>
      </button>
      <button type="button" className={`storage-kpi storage-kpi-btn${filterStatus === 'removable' ? ' active' : ''}`}
        disabled={!measured || !canRemove.length} onClick={() => onFilterStatus(filterStatus === 'removable' ? '' : 'removable')}>
        <span className="storage-cap-label">可删制作工程</span>
        <strong className={canRemove.length ? 'storage-removable-val' : 'storage-muted'}>{size(measured ? removableTotal : null)}</strong>
      </button>
    </div>
  </section>
}

const releases = { full: '全发', partial: '部分发布', none: '未发布' }
function publication({ published, total }) {
  return !published ? 'none' : published === total ? 'full' : 'partial'
}

function SeriesTotals({ projects, activeSeries, choose }) {
  const groups = new Map()
  for (const project of projects) {
    const name = project.series || ''
    if (!groups.has(name)) groups.set(name, { name, count: 0, projectBytes: 0, deliveryBytes: 0, bytes: 0, removable: 0 })
    const group = groups.get(name)
    group.count++
    group.projectBytes += project.projectBytes
    group.deliveryBytes += project.deliveryBytes
    if (eligible(project)) group.bytes += project.bytes
    if (removable(project)) group.removable++
  }
  const sorted = [...groups.values()].sort((a, b) => b.projectBytes - a.projectBytes)
  const maxBytes = sorted[0]?.projectBytes || 1
  return <details className="panel storage-series">
    <summary>
      <span className="storage-series-title">系列占用汇总（{groups.size}）</span>
      <span className="storage-series-preview" aria-hidden="true">
        {sorted.slice(0, 4).map(group => <span key={group.name} className="storage-series-chip">
          {group.name || '未归类'} <b>{size(group.projectBytes)}</b>
        </span>)}
      </span>
    </summary>
    <div className="table-wrap" role="region" tabIndex={0} aria-label="系列占用汇总">
      <table><thead><tr><th>系列</th><th className="num-col">工程数</th><th className="num-col">工程占用</th>
        <th className="num-col">交付包</th><th className="num-col">可清理</th><th className="num-col">可删工程</th></tr></thead>
        <tbody>{sorted.map(group => <tr key={group.name} data-selected={activeSeries === group.name || undefined}>
          <td>{group.name ? <Action className="work-title-btn" onClick={() => choose(group.name)}>{group.name}</Action> : '未归类'}</td>
          <td className="num-col">{group.count}</td>
          <td className="num-col">
            <div>{size(group.projectBytes)}</div>
            <div className="storage-micro-track" aria-hidden="true"><span style={{ width: `${pct(group.projectBytes, maxBytes)}%` }} /></div>
          </td>
          <td className={`num-col${group.deliveryBytes ? '' : ' storage-muted'}`}>{size(group.deliveryBytes)}</td>
          <td className={`num-col${group.bytes ? ' storage-amount' : ' storage-muted'}`}>{size(group.bytes)}</td>
          <td className={`num-col${group.removable ? '' : ' storage-muted'}`}>{group.removable}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </details>
}

function ProjectDetails({ project, busy, preview, submit }) {
  const { removal, purge } = project
  return <div className="storage-detail">
    <dl className="storage-detail-grid">
      <div><dt>工程目录</dt><dd><code>{project.relativePath}</code></dd></div>
      {!!project.versions.length && <div><dt>关联版本</dt><dd className="storage-detail-list">
        {project.versions.map(version => <div key={version.workId} className="storage-version-row">
          <span>{version.title}</span><code>{version.relativePath}</code>
        </div>)}
      </dd></div>}
      {project.directory && <div>
        <dt>{project.cacheKind === 'webpack' ? 'Webpack 编译缓存' : '候选目录'}</dt>
        <dd className="storage-detail-inline"><code>{project.directory}</code><span className="gpill">{project.fileCount} 个文件</span></dd>
      </div>}
      {removal && <>
        <div><dt>待删目录</dt><dd className="storage-detail-list">{removal.roots.map(path => <code key={path} className="storage-path-danger">{path}</code>)}</dd></div>
        <div><dt>保留交付</dt><dd className="storage-detail-list">{removal.keep.map(path => <code key={path} className="storage-path-keep">{path}</code>)}</dd></div>
      </>}
    </dl>
    {removal && <div className="storage-detail-footer">
      <div className="storage-detail-actions">
        {removal.reason && <span className="storage-block-reason">{removal.reason}</span>}
        {project.duplicateQuality && <Action className="btn" disabled={busy} onClick={event => {
          if (!event.isTrusted) return
          const { id, key } = project.duplicateQuality
          submit('cancel-duplicate-quality', { projectId: project.projectId, id, key })
        }}>取消重复质检</Action>}
        <Action className="btn btn-danger-subtle" disabled={busy || !!removal.reason}
          onClick={() => preview([project.projectId], 'project')}>删除制作工程</Action>
      </div>
    </div>}
    {purge && <div className="storage-detail-footer">
      <div className="storage-detail-actions">
        {purge.reason && <span className="storage-block-reason">{purge.reason}</span>}
        <Action className="btn btn-danger-subtle" disabled={busy || !!purge.reason}
          onClick={() => preview([project.projectId], 'purge')}>彻底删除作品</Action>
      </div>
    </div>}
  </div>
}

function DeepCleanup({ project, close, preview, busy }) {
  const [category, select] = useState(null)
  const available = entry => !entry.reason && entry.bytes > 0
  const chosen = project.deep.find(entry => entry.id === category && available(entry))
  return <Modal id="storage-deep" titleId="storage-deep-title" setDialog={close} aria-describedby={undefined}>
    <DialogHeader id="storage-deep" titleId="storage-deep-title" title="深度清理">{project.title || project.relativePath}</DialogHeader>
    <div className="dialog-body" role="radiogroup" aria-label="文件用途">
      <ul className="storage-items storage-option-list">{project.deep.map(entry => {
        const enabled = available(entry)
        return <li key={entry.id} className={`storage-option-card${chosen === entry ? ' selected' : ''}${enabled ? '' : ' disabled'}`}>
          <label className="storage-option-head">
            <input type="radio" name="storage-category" aria-label={entry.label} disabled={!enabled}
              checked={chosen === entry} onChange={() => select(entry.id)} />
            <strong>{entry.label}</strong>
            <span className="storage-option-size">{entry.count} 个文件，{size(entry.bytes)}</span>
          </label>
          {entry.description && <div className="storage-path">{entry.description}</div>}
          {entry.reason && <div className="storage-option-reason">{entry.reason}</div>}
          {!!entry.paths?.length && <details className="storage-manifest"><summary>文件清单（{entry.paths.length}）</summary><pre tabIndex={0}>{entry.paths.join('\n')}</pre></details>}
        </li>
      })}</ul>
    </div>
    <footer className="dialog-footer">
      <Cancel id="storage-deep" />
      <Action className="btn btn-primary" disabled={busy || !chosen} onClick={() => {
        close(null)
        preview([project.projectId], chosen.id)
      }}>预检</Action>
    </footer>
  </Modal>
}

function Chevron({ open }) {
  return <svg className={`storage-chevron${open ? ' open' : ''}`} width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function Projects({ rows, selected, change, busy, openDeep, preview, submit }) {
  const { episodeLabel } = useDesk()
  const [expanded, expand] = useState([])
  const ids = rows.filter(eligible).map(row => row.projectId)
  const checked = ids.filter(id => selected.includes(id))
  const maxBytes = rows.reduce((max, row) => Math.max(max, row.projectBytes || 0), 0)
  const toggle = id => expand(list => list.includes(id) ? list.filter(value => value !== id) : [...list, id])
  return <div className="table-wrap" role="region" tabIndex={0} aria-label="制作工程">
    <table><thead><tr>
      <th><input type="checkbox" aria-label="全选当前可预检工程" disabled={busy || !ids.length}
        ref={node => { if (node) node.indeterminate = checked.length > 0 && checked.length < ids.length }}
        checked={!!ids.length && checked.length === ids.length}
        onChange={event => change(event.target.checked ? [...new Set([...selected, ...ids])] : selected.filter(id => !ids.includes(id)))} /></th>
      <th>系列与作品</th><th className="num-col">已发布平台</th><th className="num-col">工程占用</th>
      <th className="num-col">交付包</th><th className="num-col">可清理</th><th>状态</th>
    </tr></thead><tbody>{rows.map(project => {
      const { projectId: id, title, series, episode, published, total, projectBytes, deliveryBytes, bytes, reason } = project
      const open = expanded.includes(id)
      const chosen = selected.includes(id)
      const state = status(project)
      const rel = publication(project)
      const canCache = eligible(project)
      const canRemove = removable(project)
      const deletedProject = reason === '制作工程已删除'
      return <Fragment key={`${id}:${project.relativePath}`}><tr data-selected={chosen || undefined} data-expanded={open || undefined}>
        <td><input type="checkbox" aria-label={`选择${title}`} disabled={busy || !canCache} checked={chosen}
          onChange={() => change(chosen ? selected.filter(value => value !== id) : [...selected, id])} /></td>
        <td>
          <Action className="work-title-btn storage-row-toggle" aria-expanded={open} onClick={() => toggle(id)}>
            <Chevron open={open} /><span>{title || project.relativePath}</span>
          </Action>
          <div className="work-sub storage-row-meta">
            <span>{series}{episode ? ` ${episodeLabel(episode)}` : ''}</span>
            {project.versions.length > 1 && <span className="storage-ver-tag">{project.versions.length} 版本</span>}
          </div>
        </td>
        <td className="num-col">
          <div>{published}/{total}</div>
          <div className={`work-sub storage-rel-${rel}`}>{releases[rel]}</div>
        </td>
        <td className="num-col">
          <div className="storage-size-val">{size(projectBytes)}</div>
          {maxBytes > 0 && projectBytes > 0 && <div className="storage-micro-track" aria-hidden="true">
            <span style={{ width: `${pct(projectBytes, maxBytes)}%` }} />
          </div>}
        </td>
        <td className={`num-col${deliveryBytes ? '' : ' storage-muted'}`}>{size(deliveryBytes)}</td>
        <td className={`num-col${canCache && bytes > 0 ? ' storage-amount' : ' storage-muted'}`}>{size(canCache ? bytes : 0)}</td>
        <td>
          <div className="storage-status-cell">
            <span className={`gpill ${deletedProject ? 'good' : canCache ? 'info' : state === 'blocked' ? 'warn' : ''}`}>
              {deletedProject ? '已删工程' : labels[state]}
            </span>
            {canRemove && <button type="button" className="storage-cap-chip" aria-expanded={open} onClick={() => toggle(id)}>可删工程</button>}
            {project.cacheKind === 'webpack' && !!project.deep?.length && <Action className="btn btn-pill storage-deep-action"
              disabled={busy} onClick={() => openDeep(id)}>深度清理</Action>}
          </div>
          {project.purge && !project.supported ? (project.purge.reason && <div className="work-sub storage-reason">{project.purge.reason}</div>) :
            reason && labels[state] !== reason && !deletedProject && <div className="work-sub storage-reason">{reason}</div>}
          {deletedProject && <div className="work-sub">{reason}</div>}
        </td>
      </tr>{open && <tr className="storage-detail-row"><td colSpan={7}><ProjectDetails submit={submit} project={project} busy={busy} preview={preview} /></td></tr>}</Fragment>
    })}</tbody></table>
  </div>
}

export default function Storage({ filter, setFilter, request, refresh: refreshCatalog }) {
  const { projects, history, historyOpen, setHistoryOpen, scan, target, job, active, busy, pending,
    error, taskError, cancelling, submit, refresh, dismiss } = useStorage(request, refreshCatalog)
  const [selection, select] = useState(null)
  const [query, setQuery] = useState('')
  const data = projects.data
  const all = data?.projects ?? []
  const work = filter.storageWork
  const linked = work && indexProjects(all).get(work)
  const term = query.trim().toLowerCase()
  const rows = all.filter(row => (!work || linked === row) && (!filter.series || row.series === filter.series) &&
    (!filter.release || publication(row) === filter.release) && matchesStatus(row, filter.status) &&
    (!term || [row.title, row.series, row.relativePath, ...row.versions.map(v => v.title)].some(s => String(s || '').toLowerCase().includes(term))))
  const sort = filter.sort || 'projectBytes'
  rows.sort((a, b) => sort === 'ascending' ? a.projectBytes - b.projectBytes : b[sort] - a[sort])
  const chosen = all.filter(row => eligible(row) && (selection ? selection.includes(row.projectId) : linked === row))
  const hidden = chosen.filter(project => !rows.includes(project)).length
  const ids = chosen.map(row => row.projectId)
  const [deepId, openDeep] = useState(null)
  const deepProject = all.find(row => row.projectId === deepId && row.deep?.length)
  const previewProject = all.find(row => row.projectId === target?.projectId)
  function preview(projectIds, category) {
    if (category === 'purge' && projectIds.length !== 1) return
    return submit('preview', category ? { projectIds, category } : { projectIds })
  }
  const scanning = scan?.status === 'running'
  const cancel = (id, label) => <Action className="btn btn-pill" disabled={!!pending || cancelling === id}
    onClick={() => submit('cancel', { id })}>{cancelling === id ? '正在取消…' : label}</Action>
  const confirm = job?.kind === 'preview' && job.status === 'done' && target.localPreview && cancelling !== job.id
  function cancelPreview() {
    dismiss()
    if (job.planId) submit('cancel', { id: job.id })
  }
  const counts = {
    all: all.length,
    ready: all.filter(eligible).length,
    removable: all.filter(removable).length,
    blocked: all.filter(row => status(row) === 'blocked').length,
  }
  const hasActiveFilter = Boolean(filter.series || filter.release || filter.status || filter.sort || term)
  return <div className="storage-page">
    <PageHead title="存储管理" actions={<>
      <Action className={`btn btn-pill${historyOpen ? ' active' : ''}`} aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>清理记录</Action>
      {scanning ? cancel(scan.id, '取消扫描') : <Action className="btn btn-primary" disabled={busy}
        onClick={() => submit('scan', {})}>{scan ? '重新扫描' : '扫描'}</Action>}
    </>} />
    <div className="storage-scan-bar" role="status">
      <span className={`storage-dot ${scanning ? 'running' : scan?.status === 'done' ? 'done' : scan?.status === 'failed' ? 'warn' : ''}`} aria-hidden="true" />
      {scan ? <>
        <span>扫描{states[scan.status]}</span>
        <span className="storage-scan-time">{time(scan.at)}</span>
        {scan.progress && <span className="storage-scan-progress">{scan.progress}</span>}
      </> : data ? <span>尚未扫描</span> : projects.loading && <span>正在读取存储数据…</span>}
    </div>
    {[scan?.error, projects.error, taskError, error].map((message, i) => message && <p key={i} className="form-error" role="alert">{message}</p>)}
    {taskError && <Action onClick={() => { dismiss(); refresh() }}>重新读取任务状态</Action>}
    {projects.error && <Action onClick={refresh}>重新读取</Action>}
    {active && !job && <div className="panel storage-current"><div className="storage-line" role="status">正在读取任务…{cancel(target.id, '取消任务')}</div></div>}
    {deepProject && <DeepCleanup project={deepProject} close={openDeep} preview={preview} busy={busy} />}
    {confirm && !pending && (target.category === 'purge' || job.items.some(isPurge)
      ? <PurgeConfirmation key={job.id} job={job} project={target.category === 'purge' ? previewProject : null} close={cancelPreview}
          confirm={(planId, title) => submit('cleanup', { planId, confirm: true, deleteWork: true, title })} />
      : target.category === 'project' || job.items.some(isProject)
      ? <ProjectConfirmation key={job.id} job={job} project={target.category === 'project' ? previewProject : null} close={cancelPreview}
          confirm={planId => submit('cleanup', { planId, confirm: true, deleteProject: true })} />
      : <Confirmation key={job.id} job={job} close={cancelPreview}
          confirm={planId => submit('cleanup', { planId, confirm: true })} />)}
    {pending === 'cleanup' && <p role="status">正在提交清理…</p>}
    {job && !confirm && <div className="panel storage-current"><JobReport job={job} busy={busy} retry={preview}>
      {active ? cancel(job.id, job.kind === 'cleanup' ? '取消清理' : '取消预检') : <Action className="btn btn-pill" onClick={dismiss}>关闭</Action>}
    </JobReport></div>}
    {!data && !projects.error && projects.loading && <StorageBodySkeleton nested />}
    {data && <Capacity projects={all} volume={data.volume} measured={!!all.length || scan?.status === 'done'}
      filterStatus={filter.status ?? ''} onFilterStatus={value => setFilter({ ...filter, status: value })} />}
    {historyOpen && <section className="panel storage-history" aria-label="清理记录">
      <div className="storage-history-head">
        <h2>清理记录{history.data?.jobs?.length ? `（${history.data.jobs.length}）` : ''}</h2>
        <Action className="btn btn-pill" onClick={() => setHistoryOpen(false)}>收起</Action>
      </div>
      {history.error ? <p role="alert" className="form-error">{history.error} <Action onClick={refresh}>重试</Action></p>
        : history.loading ? <InlineSkeleton label="正在读取记录…" rows={2} card /> : !history.data?.jobs.length ? <p className="empty-state">暂无清理记录</p>
          : history.data.jobs.map(record => {
            const purge = record.items.some(isPurge)
            const removal = record.items.some(isProject)
            const tone = record.status === 'done' && !record.items.some(i => ['failed', 'partial', 'readback_failed'].includes(i.status)) ? 'good'
              : record.status === 'failed' || record.items.some(i => ['failed', 'partial', 'readback_failed'].includes(i.status)) ? 'warn' : ''
            return <details key={record.id}>
              <summary>
                <span className="storage-history-left">
                  <span className={`gpill ${tone}`}>{states[record.status]}</span>
                  {purge && <span className="gpill danger">彻底删除作品</span>}
                  {removal && <span className="gpill danger">删除制作工程</span>}
                  <span className="storage-history-time">{time(record.at)}</span>
                  <span className="storage-history-count">{record.items.length} 个{purge ? '作品' : '工程'}</span>
                </span>
                <span className="storage-history-right">已移除 {size(sum(record.items, 'removedBytes'))}</span>
              </summary>
              <JobReport job={record} busy={busy} retry={preview} request={request} />
            </details>
          })}
    </section>}
    {!!all.length && !work && <SeriesTotals projects={all} activeSeries={filter.series ?? ''}
      choose={series => setFilter(filter.series === series ? { ...filter, series: '' } : { series })} />}
    {data && (!!all.length || scan?.status === 'done') && <section className="panel storage-list">
      <div className="storage-toolbar">
        {!work && <div className="storage-toolbar-top">
          <div className="storage-tabs" role="group" aria-label="快捷筛选">
            {[
              ['', `全部 ${counts.all}`],
              ['ready', `可清缓存 ${counts.ready}`],
              ['removable', `可删工程 ${counts.removable}`],
              ['blocked', `已阻止 ${counts.blocked}`],
            ].map(([value, text]) => <button key={value || 'all'} type="button"
              className="storage-tab" aria-pressed={(filter.status ?? '') === value}
              onClick={() => setFilter({ ...filter, status: value })}>{text}</button>)}
          </div>
          <label className="storage-search">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.75 10.75L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input type="search" aria-label="搜索工程" value={query} onChange={event => setQuery(event.target.value)} />
            {query && <button type="button" className="storage-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>×</button>}
          </label>
        </div>}
        <div className="filters">
          {work ? <Action className="btn btn-pill" onClick={() => { select(ids); setFilter({}) }}>全部工程</Action> : <>
            <FilterSelect name="series" label="按系列筛选" filter={filter} setFilter={setFilter}
              choices={[[ '', '全部系列' ], ...[...new Set(all.map(row => row.series).filter(Boolean))].map(name => [name, name])]} />
            <FilterSelect name="release" label="按发布状态筛选" filter={filter} setFilter={setFilter} choices={[[ '', '全部发布状态' ], ...Object.entries(releases)]} />
            <FilterSelect name="status" label="按清理状态筛选" filter={filter} setFilter={setFilter} choices={[[ '', '全部状态' ], ...Object.entries(statusChoices)]} />
            <FilterSelect name="sort" label="排序" filter={filter} setFilter={setFilter}
              choices={[[ '', '工程占用从大到小' ], ['ascending', '工程占用从小到大'], ['deliveryBytes', '交付包从大到小'], ['bytes', '可清理从大到小']]} />
            {hasActiveFilter && <Action className="text-button storage-reset" onClick={() => { setFilter({}); setQuery('') }}>重置筛选</Action>}
          </>}
          <div className={`storage-line storage-selection${ids.length ? ' active' : ''}`}>
            <span>已选 {ids.length} 个工程，{size(sum(chosen, 'bytes'))}{hidden > 0 && `（筛选外 ${hidden} 个）`}</span>
            {!!ids.length && <Action disabled={busy} onClick={() => select([])}>清空选择</Action>}
            <Action className="btn btn-primary" disabled={busy || !ids.length} onClick={() => preview(ids)}>{pending === 'preview' ? '预检中…' : '预检'}</Action>
          </div>
        </div>
      </div>
      {rows.length ? <Projects submit={submit} rows={rows} selected={ids} change={select} busy={busy} openDeep={openDeep} preview={preview} /> : <p className="empty-state">
        {work ? linked === null ? '工程关联冲突' : '未找到关联工程' : '暂无符合条件的工程'}
      </p>}
    </section>}
  </div>
}
