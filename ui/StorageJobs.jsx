import { useEffect, useState } from 'react'
import { Action } from './FormControls'
import { InlineSkeleton } from './LoadingSkeleton'
import { Modal, DialogHeader, Cancel } from './DialogParts'
import { size } from './WorkStorage'

export const retained = '保留原片、成片、交付包、工作台数据与回执、母卡、参考图、旧版素材、音频、字幕、剪辑表、修复数据、脚本、提示词、史料、清单及验收审计资料。'
export const states = { running: '进行中', done: '完成', failed: '失败', cancelled: '已取消' }
const itemStates = { ...states, pending: '等待中', ready: '符合条件', skipped: '已跳过', partial: '部分失败', done: '清理成功', readback_failed: '回读失败', empty: '无缓存' }
const failures = new Set(['failed', 'partial', 'readback_failed'])
export const sum = (items, key) => items.reduce((total, item) => total + (item[key] ?? 0), 0)
export const time = iso => iso && new Date(iso).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
const delta = bytes => (bytes > 0 ? '+' : '') + size(bytes)

function Summary({ items }) {
  const bytes = sum(items, 'removedBytes')
  const measured = items.filter(item => Number.isFinite(item.freeDelta))
  const change = measured.length && items.every(item => !item.removed || Number.isFinite(item.freeDelta))
    ? delta(sum(measured, 'freeDelta')) : '—'
  const deltaTone = measured.length && change !== '—' ? (sum(measured, 'freeDelta') > 0 ? 'good' : sum(measured, 'freeDelta') < 0 ? 'warn' : '') : ''
  return <div className="storage-summary-grid">
    <div className="storage-summary-cell">
      <span className="storage-summary-label">移除文件</span>
      <strong>已移除 {sum(items, 'removed')} 个文件</strong>
    </div>
    <div className="storage-summary-cell">
      <span className="storage-summary-label">逻辑大小</span>
      <strong>{size(bytes)}</strong>
      <span className="storage-summary-sub">{bytes.toLocaleString('zh-CN')} B</span>
    </div>
    <div className="storage-summary-cell">
      <span className="storage-summary-label">卷可用空间变化</span>
      <strong className={deltaTone ? `storage-delta-${deltaTone}` : undefined}>{change}</strong>
    </div>
  </div>
}

const fileStates = { removed: '已移除', unverified: '待核实', retained: '已保留' }

function Manifest({ request, jobId, projectId }) {
  const [open, setOpen] = useState(false)
  const [files, setFiles] = useState(null)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!open || files) return
    const controller = new AbortController()
    const query = new URLSearchParams({ projectId })
    setError('')
    request(`/api/storage/jobs/${encodeURIComponent(jobId)}/files?${query}`, undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setFiles(data.files) })
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message) })
    return () => controller.abort()
  }, [open, request, jobId, projectId, files, attempt])
  return <details className="storage-manifest" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>文件清单{files && `（${files.length}）`}</summary>
    {open && (error ? <p className="form-error" role="alert">{error} <Action onClick={() => retry(attempt + 1)}>重试</Action></p>
      : !files ? <InlineSkeleton label="正在读取清单…" rows={3} compact /> : !files.length ? <p>无文件记录</p>
        : <pre tabIndex={0}>{files.map(file => `${fileStates[file.status]}　${file.name}　${size(file.bytes)}`).join('\n')}</pre>)}
  </details>
}

export const isPurge = item => item.category === 'purge'
export const isProject = item => !isPurge(item) && (item.cacheKind === 'project' || item.category === 'project')
const isRemoval = item => isPurge(item) || isProject(item)
const isDeep = item => item.cacheKind === 'deep' && !isRemoval(item)
const isTimeline = item => !isRemoval(item) && !isDeep(item) && item.cacheKind !== 'webpack'

function Paths({ paths }) {
  return paths?.length ? <details className="storage-manifest"><summary>文件清单（{paths.length}）</summary><pre tabIndex={0}>{paths.join('\n')}</pre></details> : null
}

function hasScope(removal) {
  return Array.isArray(removal?.roots) && removal.roots.length > 0 && Array.isArray(removal.keep)
}

function RemovalScope({ removal, versions, compact = false }) {
  return <div className="storage-scope-grid">
    <div className="storage-scope-box danger">
      <strong>{compact ? '删除目录' : '永久删除以下制作目录及其中的原片和全部文件'}</strong>
      <ul className="storage-code-list">{removal.roots.map(path => <li key={path}><code>{path}</code></li>)}</ul>
    </div>
    <div className="storage-scope-box keep">
      <strong>{compact ? '保留交付' : <>保留工作台档案、回执{removal.keep.length > 0 && '和以下交付目录'}</>}</strong>
      {removal.keep.length > 0 && <ul className="storage-code-list">{removal.keep.map(path => <li key={path}><code>{path}</code></li>)}</ul>}
      {!!versions?.length && <div className="storage-scope-versions">
        <span className="storage-scope-sub">关联作品版本（{versions.length}）</span>
        {versions.map(version => <div key={version.workId} className="storage-version-row">
          <span>{version.title}</span>
          {!removal.keep.includes(version.relativePath) && <code>{version.relativePath}</code>}
        </div>)}
      </div>}
    </div>
  </div>
}

function PurgeScope({ item }) {
  return <div className="storage-scope-box danger">
    <strong>永久删除以下目录及全部文件</strong>
    <ul className="storage-code-list">{item.purge?.roots?.map(path => <li key={path}><code>{path}</code></li>)}</ul>
    <strong>从工作台作品列表移除的作品编号</strong>
    <ul className="storage-code-list">{item.workIds?.map(id => <li key={id}><code>{id}</code></li>)}</ul>
  </div>
}

function Remaining({ item }) {
  const { remaining, unverifiedCount, pendingFile } = item
  const pending = unverifiedCount > 1 ? `中断后待核对 ${unverifiedCount} 个文件`
    : pendingFile ? `待核实 ${pendingFile}` : unverifiedCount === 1 ? '待核对 1 个文件' : ''
  const parts = [remaining > 0 && `剩余 ${remaining} 个文件`, pending].filter(Boolean)
  return parts.length ? <div className="storage-remaining">{parts.join('，')}</div> : null
}

function Items({ job, request }) {
  const preview = job.kind === 'preview'
  return <ul className="storage-items">{job.items.map(item => {
    const reason = item.reason || (isPurge(item) ? item.purge?.reason : isProject(item) && item.removal?.reason)
    const runningProject = job.status === 'running' && isRemoval(item) && item.status === 'running'
    const stopped = item.status === 'pending' && job.status !== 'running'
    const tone = failures.has(item.status) ? 'warn' : ['done', 'ready'].includes(item.status) ? 'good' : item.status === 'running' ? 'info' : ''
    const readbackTone = item.readback === true ? 'good' : (item.readback === false || item.status === 'readback_failed') ? 'warn' : ''
    const readbackLabel = item.readback === true ? '回读通过' : item.readback === false || item.status === 'readback_failed' ? '回读失败' : '未回读'
    return <li key={item.projectId} className="storage-item-card">
      <div className="storage-item-head">
        <div className="storage-line">
          <strong>{item.title || item.relativePath}</strong>
          <span className={`gpill ${tone}`}>{stopped ? '未执行' : itemStates[item.status]}</span>
          {!preview && !runningProject && <span className={`gpill ${readbackTone}`}>{readbackLabel}</span>}
        </div>
        <div className="storage-item-metrics">
          {isDeep(item) && <span>{item.categoryLabel || item.category}{preview ? `，${item.fileCount} 个文件，${size(item.bytes)}` : ''}</span>}
          {isRemoval(item) && preview && <span>{item.fileCount} 个文件，{size(item.bytes)}</span>}
          {preview && !isRemoval(item) && !isDeep(item) && item.status === 'ready' && <span>{item.cacheKind === 'webpack' ? `Webpack 编译缓存 ${item.packCount} 个` : `PNG ${item.pngCount} 张，标记 ${item.markerCount} 个`}，{size(item.bytes)}</span>}
          {!preview && <span>已移除 {item.removed} 个文件，{size(item.removedBytes)}，卷可用空间变化 {delta(item.freeDelta)}</span>}
        </div>
      </div>
      {isDeep(item) && (preview ? <div className="storage-item-notes">
        <div>{item.description}</div>
        <div className="storage-path">保留原始素材、当前交付包及其他用途文件；不自动重建。</div>
      </div> : item.description && <div className="storage-path">{item.description}</div>)}
      {!preview && <Remaining item={item} />}
      {reason && <p className={failures.has(item.status) ? 'form-error' : 'storage-path'}>{reason}</p>}
      {isPurge(item) ? <PurgeScope item={item} /> : isProject(item) && hasScope(item.removal) ? <RemovalScope removal={item.removal} compact={!preview} /> : <div className="storage-item-paths">
        <code className="storage-path">{item.relativePath}</code>
        {item.directory && <div className="storage-path">候选目录 <code>{item.directory}</code></div>}
      </div>}
      {request && !preview && !((isDeep(item) || isRemoval(item)) && item.paths?.length) && (item.manifestHash || ['partial', 'done', 'readback_failed', 'failed'].includes(item.status))
        ? <Manifest request={request} jobId={job.id} projectId={item.projectId} />
        : <Paths paths={item.paths} />}
    </li>
  })}</ul>
}

function usePlanExpiry(job) {
  const deadline = Date.parse(job.expiresAt)
  const [expired, setExpired] = useState(!(deadline > Date.now()))
  useEffect(() => {
    if (!Number.isFinite(deadline)) return
    const timer = setTimeout(() => setExpired(true), Math.max(0, deadline - Date.now()))
    return () => clearTimeout(timer)
  }, [deadline])
  return { expired: expired || !job.planId, valid: () => deadline > Date.now() && !!job.planId }
}

function sameScope(expected, actual) {
  if (!Array.isArray(expected) || !Array.isArray(actual) || expected.length !== actual.length) return false
  const values = new Set(actual)
  return values.size === expected.length && expected.every(value => values.has(value))
}

export function PurgeConfirmation({ job, project, close, confirm }) {
  const [checked, setChecked] = useState(false)
  const [title, setTitle] = useState('')
  const { expired, valid } = usePlanExpiry(job)
  const [item] = job.items
  const matches = job.items.length === 1 && project?.purge && item.projectId === project.projectId &&
    isPurge(item) && item.cacheKind === 'project' && item.title?.trim() && item.title === project.title &&
    item.purge?.roots?.length > 0 && sameScope(project.purge.roots, item.purge.roots) &&
    item.workIds?.length === 1 && sameScope(project.workIds ?? project.versions.map(version => version.workId), item.workIds) &&
    Array.isArray(item.paths) && item.paths.length > 0 && item.paths.length === item.fileCount &&
    item.paths.every(path => typeof path === 'string' && path.length > 0) && Number.isFinite(item.bytes) && item.bytes >= 0
  const reason = job.error || item?.reason || item?.purge?.reason || project?.purge?.reason ||
    (!matches ? '删除范围与所选作品不符或文件清单不完整' :
      item.status !== 'ready' ? '作品未通过预检' : expired ? '预检单已失效' : '')
  const allowed = !reason && checked && title === item.title
  return <Modal id="storage-purge" titleId="storage-purge-title" setDialog={close} aria-describedby="storage-purge-risk">
    <DialogHeader id="storage-purge" titleId="storage-purge-title" title="彻底删除作品">{project?.title || item?.title}</DialogHeader>
    <div className="dialog-body">
      {reason && <p className="form-error" role="alert">{reason}</p>}
      {matches && <>
        <div className="storage-remove-stat"><span>预计永久移除</span>
          <strong>共 {item.fileCount} 个文件，{size(item.bytes)}（{item.bytes.toLocaleString('zh-CN')} B）</strong>
        </div>
        <PurgeScope item={item} />
        <div className="storage-manifest"><strong>全部文件清单（{item.fileCount}）</strong><pre tabIndex={0}>{item.paths.join('\n')}</pre></div>
      </>}
      <div className="storage-risk-box">
        <p id="storage-purge-risk">上述目录内的原片、工程、成片、交付包及其他文件将永久删除，不留核验归档，删除后不可恢复。目录外的文件不受影响。</p>
        <label className="storage-confirm-check"><input type="checkbox" disabled={!!reason} checked={checked}
          onChange={event => setChecked(event.target.checked)} />我确认彻底删除此作品及上述目录内的全部文件</label>
        <label>手输作品标题「{item?.title}」<input type="text" aria-label="作品标题" autoComplete="off" disabled={!!reason}
          value={title} onChange={event => setTitle(event.target.value)} /></label>
      </div>
    </div>
    <footer className="dialog-footer">
      <Cancel id="storage-purge" />
      <Action className="btn btn-primary" disabled={!allowed} onClick={() => {
        if (allowed && valid()) confirm(job.planId, title)
      }}>确认彻底删除作品</Action>
    </footer>
  </Modal>
}

export function ProjectConfirmation({ job, project, close, confirm }) {
  const [checked, setChecked] = useState(false)
  const { expired, valid } = usePlanExpiry(job)
  const [item] = job.items
  const scope = item?.removal
  const matches = job.items.length === 1 && project && item.projectId === project.projectId &&
    item.cacheKind === 'project' && item.category === 'project' && hasScope(scope)
  const reason = job.error || item?.reason || scope?.reason || project?.removal?.reason ||
    (!matches ? '删除范围与所选工程不符或不完整' :
      item.status !== 'ready' ? '工程未通过预检' : expired ? '预检单已失效' : '')
  const versions = project?.versions ?? item?.versions ?? []
  return <Modal id="storage-remove" titleId="storage-remove-title" setDialog={close} aria-describedby="storage-risk">
    <DialogHeader id="storage-remove" titleId="storage-remove-title" title="删除制作工程">
      {project?.title || item?.title || item?.relativePath}
    </DialogHeader>
    <div className="dialog-body">
      {reason && <p className="form-error" role="alert">{reason}</p>}
      {matches ? <>
        <div className="storage-remove-stat">
          <span>预计永久移除</span>
          <strong>共 {item.fileCount} 个文件，{size(item.bytes)}</strong>
        </div>
        {item.archive && <div className="storage-scope-box keep">
          <strong>删除前归档并校验 {item.archive.count} 个核验文件，{size(item.archive.bytes)}</strong>
          <ul className="storage-code-list"><li><code>{item.archive.directory}</code></li></ul>
        </div>}
        <RemovalScope removal={scope} versions={versions} />
        <Paths paths={item.paths} />
      </> : <>
        <strong>关联作品版本（{versions.length}）</strong>
        {versions.map(version => <div key={version.workId} className="storage-version-row"><span>{version.title}</span><code>{version.relativePath}</code></div>)}
      </>}
      <div className="storage-risk-box">
        <p id="storage-risk">删除后不可恢复，将无法使用原片和工程文件重新剪辑。</p>
        <label className="storage-confirm-check"><input type="checkbox" disabled={!!reason} checked={checked}
          onChange={event => setChecked(event.target.checked)} /><span>我确认永久删除上述制作工程及原片</span></label>
      </div>
    </div>
    <footer className="dialog-footer">
      <Cancel id="storage-remove" />
      <Action className="btn btn-primary" disabled={!!reason || !checked} onClick={() => {
        if (checked && !reason && valid()) confirm(job.planId)
      }}>确认删除制作工程</Action>
    </footer>
  </Modal>
}

export function Confirmation({ job, close, confirm }) {
  const ready = job.items.filter(item => item.status === 'ready')
  const deep = job.items.some(isDeep)
  const packs = sum(ready.filter(item => item.cacheKind === 'webpack'), 'packCount')
  const { expired, valid } = usePlanExpiry(job)
  const allowed = !!ready.length && !expired
  return <Modal id="storage-confirm" titleId="storage-confirm-title" setDialog={close} aria-describedby="storage-impact">
    <DialogHeader id="storage-confirm" titleId="storage-confirm-title" title={deep ? '确认深度清理' : '清理制作缓存'}>
      预检 {job.items.length} 个工程，符合条件 {ready.length} 个，预计释放 {size(sum(ready, 'bytes'))}
    </DialogHeader>
    <div className="dialog-body">
      <div id="storage-impact" className="storage-impact-box">
        {deep && !!ready.length && <p>将永久删除「{ready[0].categoryLabel || ready[0].category}」中的 {ready[0].fileCount} 个文件。</p>}
        {ready.some(isTimeline) && <p>永久移除 {sum(ready, 'pngCount')} 张时间轴 PNG 和 {sum(ready, 'markerCount')} 个 .sig 标记。再次剪辑需要重新生成缓存。</p>}
        {packs > 0 && <p>永久移除 {packs} 个 Webpack 编译缓存文件。下次打包会重新编译，网页采帧和各版交付文件保留。</p>}
        {job.items.some(isTimeline) && <p className="storage-path">{retained}</p>}
      </div>
      <Items job={job} />
    </div>
    <footer className="dialog-footer">
      <span role="status">{!ready.length ? '无符合条件的工程' : expired ? '预检单已失效' : `有效期至 ${time(job.expiresAt)}`}</span>
      <Cancel id="storage-confirm" />
      <Action className="btn btn-primary" disabled={!allowed} onClick={() => {
        if (allowed && valid()) confirm(job.planId)
      }}>确认清理</Action>
    </footer>
  </Modal>
}

function duration(seconds) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const parts = []
  if (hours) parts.push(`${hours} 小时`)
  if (minutes) parts.push(`${minutes} 分`)
  if (seconds % 60 || seconds === 0) parts.push(`${seconds % 60} 秒`)
  return parts.join(' ')
}

function LiveRemovalReport({ job, item, cleanup, children }) {
  const { phase, removed, remaining, fileCount, filesPerSecond, etaSeconds, removedBytes, bytes } = item
  const checking = !cleanup || phase === 'checking'
  const hasProgress = item.status === 'running' && phase === 'deleting' && removed > 0
  const percent = fileCount > 0 && removed != null ? Math.min(100, Math.round((removed / fileCount) * 100)) : 0
  return <section className="storage-report storage-live">
    <div className="storage-live-head" role="status">
      <div className="storage-live-title">
        <span className="storage-pulse" aria-hidden="true" />
        <strong>{isPurge(item) ? '彻底删除作品' : '删除制作工程'}{!cleanup && '预检'}{states[job.status]}</strong>
        <span className="storage-live-name">{item.title || item.relativePath}</span>
        {phase === 'readback' && <span className="gpill info">正在回读</span>}
        {checking && <span className="gpill info">正在预检文件</span>}
      </div>
      <div className="storage-live-actions">
        <span className="storage-live-time">{time(job.finishedAt || job.at)}</span>
        {children}
      </div>
    </div>
    {!checking && fileCount > 0 && removed != null && <div className="storage-live-track">
      <div className="storage-bar-row">
        <progress className="storage-progress-bar" max={fileCount} value={removed} aria-label="文件进度" />
        <span className="storage-bar-pct">{percent}%</span>
      </div>
      <div className="storage-live-metrics">
        <span className="storage-metric-strong">已移除 {removed}/{fileCount} 个文件</span>
        {remaining != null && <span>剩余 {remaining} 个文件</span>}
        {removedBytes > 0 && <span>已释放 {size(removedBytes)}{bytes > 0 ? ` / ${size(bytes)}` : ''}</span>}
        {hasProgress && Number.isFinite(filesPerSecond) && filesPerSecond > 0 &&
          <span className="storage-metric-accent">实测速度 {Number(filesPerSecond.toPrecision(4))} 个文件/秒</span>}
        {hasProgress && Number.isInteger(etaSeconds) && etaSeconds >= 0 &&
          <span>预计剩余 {duration(etaSeconds)}</span>}
      </div>
    </div>}
    {isPurge(item) ? <PurgeScope item={item} /> : hasScope(item.removal) ? <RemovalScope removal={item.removal} compact /> : <div className="storage-live-path">
      <code>{item.relativePath}</code>
    </div>}
  </section>
}

export function JobReport({ job, busy, retry, request, children }) {
  const cleanup = job.kind === 'cleanup'
  const failed = job.items.filter(item => failures.has(item.status))
  const rebuild = job.items.some(isTimeline) && job.rebuild
  const project = job.items.find(isRemoval)
  const removal = !!project
  const purge = job.items.some(isPurge)
  const operation = purge ? '彻底删除作品' : removal ? '删除制作工程' : ''
  if (job.status === 'running' && removal && job.items.length === 1) {
    return <LiveRemovalReport job={job} item={project} cleanup={cleanup}>{children}</LiveRemovalReport>
  }
  const category = purge ? 'purge' : removal ? 'project' : failed.find(isDeep)?.category
  const finished = job.items.filter(item => !['pending', 'running'].includes(item.status)).length
  return <section className="storage-report">
    <div className="storage-live-head" role="status">
      <div className="storage-live-title">
        {job.status === 'running' && <span className="storage-pulse" aria-hidden="true" />}
        <strong>{operation}{cleanup ? (removal ? '' : '清理') : '预检'}{states[job.status]}</strong>
        <span className="storage-live-time">{time(job.finishedAt || job.at)}</span>
      </div>
      <div className="storage-live-actions">{children}</div>
    </div>
    {job.status === 'running' && <div className="storage-live-track">
      <div className="storage-bar-row">
        <progress className="storage-progress-bar" max={job.items.length || 1} value={finished} aria-label="工程进度" />
        <span className="storage-bar-pct">{finished}/{job.items.length}</span>
      </div>
      {job.current && <div className="storage-live-metrics"><span>{job.current}</span></div>}
    </div>}
    {job.error && <p className="form-error" role="alert">{job.error}</p>}
    {cleanup && job.status !== 'running' && <Summary items={job.items} />}
    {cleanup && (job.operator || rebuild) && <div className="storage-meta-bar">
      {job.operator && <span>操作人 {job.operator}</span>}
      {rebuild && <span>历史短片工程根目录重建命令 <code>{rebuild}</code></span>}
    </div>}
    <Items job={job} request={request} />
    {!!failed.length && (!removal || job.items.length === 1) && job.status !== 'running' && <Action className="btn btn-pill" disabled={busy}
      onClick={() => retry(failed.map(item => item.projectId), category)}>{removal ? `重新预检${operation}` : '仅对失败项重新预检'}</Action>}
  </section>
}
