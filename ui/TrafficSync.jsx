import React, { useCallback, useEffect, useRef, useState } from 'react'
import * as Tabs from '@radix-ui/react-tabs'
import { Action, SelectControl, ActionIcon } from './FormControls'
import { basePlatform } from '../content-key.mjs'
import { Logo, useDesk } from './shared'

const strategies = [['smart', '智能采集'], ['full', '全量采集'], ['off', '关闭自动采集']]
const sweepPlatforms = ['bilibili', 'douyin', 'xhs', 'douyin__image_set', 'xhs__image_set']
const statusNames = { idle: '就绪', queued: '排队中', running: '采集中', awaiting_login: '待登录', done: '已完成', partial: '部分完成', failed: '失败', skipped: '已跳过', cancelled: '已取消' }
const modeNames = { works: '已发作品', account: '账号清单', followers: '账号粉丝' }
const isActive = status => status === 'running' || status === 'awaiting_login'
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

export function metricUnit(row, name) {
  return row.units?.[name] ?? (name.includes('率') ? '%' : name.includes('时长') ? '秒' : '')
}

export function metricText(row, name) {
  const value = row.metrics?.[name]
  if (value == null || value === '') return '—'
  const prefix = row.approximateMetrics?.includes(name) ? '约 ' : ''
  return typeof value === 'number' ? `${prefix}${number.format(value)}${metricUnit(row, name)}` : String(value)
}

export function metricDelta(row, previous, name) {
  const value = row.metrics?.[name], before = previous?.metrics?.[name]
  if (!Number.isFinite(value) || !Number.isFinite(before) || row.approximateMetrics?.includes(name) || previous.approximateMetrics?.includes(name)) return null
  const unit = metricUnit(row, name), oldUnit = metricUnit(previous, name)
  // Imported counts can lack unit metadata. Explicitly different units cannot be compared.
  if (oldUnit && unit && oldUnit !== unit) return null
  const delta = value - before
  const suffix = unit || oldUnit
  const text = delta === 0 ? '持平' : `${delta > 0 ? '+' : '−'}${number.format(Math.abs(delta))}${suffix === '%' ? ' 个百分点' : suffix}`
  return { delta, text }
}

export function metricChange(row, previous, name) {
  const change = metricDelta(row, previous, name)
  if (!change) return ''
  return change.delta === 0 ? '与上次持平' : `较上次 ${change.text}`
}

export function useTrafficSync(request, refresh, endpoint = '/api/traffic-sync') {
  const [state, setState] = useState(null)
  const [pending, setPending] = useState(false)
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')
  const active = useRef(null)
  const timer = useRef(null)
  const version = useRef(null)

  const update = useCallback(async function sync(body) {
    if (active.current?.writing) return
    clearTimeout(timer.current)
    active.current?.controller.abort()
    const controller = new AbortController()
    active.current = { controller, writing: !!body }
    if (body) { setPending(true); setActionError('') }
    let delay = 5000
    try {
      const next = await request(endpoint, body, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      if (controller.signal.aborted) return
      setState(next)
      setReadError('')
      const status = next.batch?.status ?? next.status
      const revision = JSON.stringify([next.version, next.batch?.id, status, next.task?.id, next.status])
      const finishedRound = next.lastAutomaticBatch?.id
      if (version.current && ((finishedRound && finishedRound !== version.current.finishedRound) ||
          (['done', 'partial', 'failed', 'cancelled', 'awaiting_login'].includes(status) && version.current.revision !== revision))) void refresh?.({ quiet: true })
      version.current = { revision, finishedRound }
      delay = isActive(status) || isActive(next.status) || next.busyElsewhere ? 2000 : 15000
      return next
    } catch (error) {
      if (controller.signal.aborted) return
      if (body) { setActionError(error.message); delay = 0 }
      else setReadError(error.message)
    } finally {
      if (!controller.signal.aborted) {
        active.current = null
        setPending(false)
        timer.current = setTimeout(() => sync(), delay)
      }
    }
  }, [request, refresh, endpoint])

  useEffect(() => {
    if (!request) return
    void update()
    return () => { clearTimeout(timer.current); active.current?.controller.abort(); active.current = null }
  }, [update, request])
  return { state, pending, error: readError || actionError, readError, update }
}

function InlineMetrics({ row }) {
  return Object.keys(row.metrics ?? {}).map(name => <span className="traffic-item-metric" key={name}>{name} {metricText(row, name)}</span>)
}

const skipLabels = {
  work_missing: '后台清单中未找到', work_not_found: '后台清单中未找到', ambiguous_work: '多个候选作品，无法唯一匹配',
  work_unmatched_or_ambiguous: '未找到唯一匹配', list_incomplete: '未读到完整清单',
  metrics_unavailable: '平台未显示可读取的指标', unsupported_list_layout: '后台页面结构未识别',
  followers_unavailable: '后台未提供可核实的账号粉丝总数', invalid_follower_observation: '粉丝记录缺少有效日期、总数或来源',
  pagination_stalled: '翻页未完成', invalid_reference: '作品标识无效',
  account_mismatch: '当前登录账号与所选账号不同。',
  account_changed: '采集期间账号发生变化。', account_unverified: '无法核实登录账号。',
  invalid_resume: '原登录页面已失效。', creator_page_unverified: '无法核实创作者后台页面。',
  list_changed: '读取期间作品清单发生变化。', list_unverified: '无法核实平台作品清单。',
  browser_timeout: '浏览器读取超时', browser_disconnected: '浏览器连接中断', browser_context_lost: '浏览器页面会话中断',
  reader_unavailable: '本机采集器不可用', permission_denied: '当前账号没有读取权限',
  browser_error: '浏览器读取失败', creator_navigation_failed: '无法打开创作者后台',
  creator_read_failed: '创作者后台读取失败', creator_route_unverified: '无法核实创作者后台地址',
  login_required: '账号需要登录', resume_page_missing: '原登录窗口已关闭',
  read_time_limit: '后台读取超时', publication_list_missing: '未找到已发布作品列表',
  list_filter_unverified: '无法核实作品列表的筛选条件', pagination_unverified: '无法核实翻页结果',
  '此账号或平台没有已发布或已上架的作品。': '无已发或已上架作品',
}

function reasonText(reason) {
  const value = typeof reason === 'string' ? reason : reason?.message || reason?.reason
  return typeof value === 'string' ? skipLabels[value] ?? value : ''
}

function AccountResults({ record, historical = false }) {
  const { when, platform } = useDesk()
  const [open, setOpen] = useState(false)
  const items = record.items ?? []
  return <details className="traffic-account capture-fold" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <Logo id={record.platform} small />
      <span className="capture-account-title">
        <strong>{platform(record.platform)?.name ?? record.platform} · </strong>
        <span>{historical ? '上次完整列表 · ' : ''}{record.account}<span className="capture-count-separator"> · </span>
          <span className="capture-account-count">{items.length} 件作品（未登记 {items.filter(item => !item.workId).length} 件）</span>
        </span>
      </span>
      {record.complete === false && <span className="capture-warning">部分列表</span>}
    </summary>
    {open && <div className="capture-inventory">
      <p className="work-sub">{record.complete ? '完整列表' : '部分列表'} · 采集于 {when(record.capturedAt)}</p>
      {record.metrics && <p><InlineMetrics row={record} /></p>}
      {items.length > 0 && <div className="table-wrap"><table><thead><tr><th>账号作品</th><th>登记状态</th><th>平台指标</th></tr></thead>
        <tbody>{items.map((item, index) => <tr key={`${item.id || item.url || item.title}/${index}`}>
          <td>{item.url ? <a className="asset-link" href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a> : item.title}
            {item.publishedAt && <div className="work-sub">{when(item.publishedAt)}</div>}</td>
          <td>{item.workId ? <Action data-work={item.workId}>已登记</Action> : '未登记'}</td>
          <td>{Object.keys(item.metrics ?? {}).length ? <InlineMetrics row={item} /> : '—'}</td>
        </tr>)}</tbody></table></div>}
    </div>}
  </details>
}

function AccountDays({ history }) {
  const [open, setOpen] = useState(false)
  return <details className="traffic-account capture-fold capture-days" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span>每日记录（{history.length}）</span></summary>
    {open && <ul>{history.map(day => <li key={day.date}><time>{day.date}</time> · {day.workCount} 件作品 <InlineMetrics row={day} /></li>)}</ul>}
  </details>
}

function AccountHistory({ records }) {
  return <section className="capture-accounts">
    <h3>账号盘点记录（{records.length} 个账号）</h3>
    {records.map(record => <div className="traffic-account-record" key={`${record.platform}/${record.account}`}>
      <AccountResults record={record.partial ?? record} />
      {record.partial && <AccountResults record={record} historical />}
      {record.history?.length > 0 && <AccountDays history={record.history} />}
    </div>)}
  </section>
}

function TaskDetail({ entry, eligible, visibleReason = '' }) {
  const { when } = useDesk()
  const { message, report } = entry
  const coverage = report?.snapshots > 0 ? Object.entries(report.metricCoverage ?? {}).filter(([, count]) => Number.isInteger(count) && count > 0) : []
  const lastFailure = reasonText(entry.lastFailure)
  const detailMessage = reasonText(message)
  const attempts = [entry.mode === 'works' && entry.workIds?.length > 0 && `目标作品 ${entry.workIds.length} 件`,
    Number.isInteger(entry.attempts) && `已尝试 ${entry.attempts} 次`,
    Number.isInteger(entry.autoRetries) && `自动补采 ${entry.autoRetries} 次`].filter(Boolean).join(' · ')
  return <div className="traffic-detail">
    {attempts && <p className="work-sub">{attempts}</p>}
    {detailMessage && detailMessage !== visibleReason && <p>{detailMessage}</p>}
    {lastFailure && lastFailure !== visibleReason && lastFailure !== detailMessage && <p className="work-sub">最近失败 · {lastFailure}</p>}
    {(entry.startedAt || entry.updatedAt) && <p className="work-sub">
      {entry.startedAt && <>开始于 <time>{when(entry.startedAt)}</time></>}
      {entry.startedAt && entry.updatedAt && ' · '}
      {entry.updatedAt && <>更新于 <time>{when(entry.updatedAt)}</time></>}
    </p>}
    {report?.complete === true && entry.mode !== 'followers' && <p className="work-sub">已读取完整列表</p>}
    {coverage.length > 0 && <div className="traffic-coverage"><h4>新快照指标覆盖</h4>
      <dl>{coverage.map(([name, count]) => <div key={name}><dt>{name}</dt><dd>{number.format(count)} / {number.format(report.snapshots)}</dd></div>)}</dl>
    </div>}
    {report?.skipped?.length > 0 && <div className="traffic-skipped-works"><h4>跳过 {report.skipped.length} 件作品</h4>
      <ul>{report.skipped.map((row, index) => <li key={`${row.workId}/${index}`}><span>{eligible.find(work => work.workId === row.workId && work.platform === entry.platform)?.title || row.workId}</span><span>{reasonText(row.reason)}</span></li>)}</ul>
    </div>}
  </div>
}

function TaskIdentity({ entry }) {
  const { platform } = useDesk()
  return <span className="traffic-entry-identity"><strong>{[platform(entry.platform)?.name ?? entry.platform, entry.account || entry.login?.account].filter(Boolean).join(' · ')}</strong>
    <span>{entry.platform === 'stickers' ? `${entry.workIds?.length ?? 0} 套专辑` : modeNames[entry.mode] ?? entry.mode}</span></span>
}

function TaskMetrics({ entry }) {
  const report = entry.report
  if (!report) return null
  const fields = entry.mode === 'followers' ? [] : [['observed', '读取'], ['matched', '匹配'], ['snapshots', '快照']]
  if (Number.isFinite(report.followerSnapshots)) fields.push(['followerSnapshots', '粉丝日记录'])
  return <span className="traffic-result-metrics">{fields.filter(([key]) => Number.isFinite(report[key])).map(([key, label]) => <span key={key}>{label} <b>{number.format(report[key])}</b></span>)}</span>
}

function TaskResult({ entry, eligible }) {
  const stage = entry.status === 'running' || entry.status === 'queued'
  const folded = entry.status === 'skipped' || entry.status === 'cancelled'
  const visibleReason = stage || folded ? reasonText(entry.message) : ''
  return <details className="traffic-result-entry" data-status={entry.status}>
    <summary className="traffic-result-summary">
      <Logo id={entry.platform} small />
      <TaskIdentity entry={entry} />
      <span className="traffic-result-values">
        {visibleReason ? <span className="traffic-stage-message">{visibleReason}</span> : <TaskMetrics entry={entry} />}
        {entry.report?.complete === false && entry.mode !== 'followers' && <span className="traffic-coverage-label">部分列表</span>}
        {entry.report?.followerError && <span className="traffic-follower-error">粉丝读取失败 · {reasonText(entry.report.followerError)}</span>}
      </span>
      <span className="traffic-outcome" data-status={entry.status}>{statusNames[entry.status] ?? entry.status}</span>
    </summary>
    <TaskDetail entry={entry} eligible={eligible} visibleReason={visibleReason} />
  </details>
}

function TaskSummary({ entries, batchId, version, update, disabled, eligible = [], batchDetail }) {
  const { platform } = useDesk()
  const issues = entries.filter(e => e.status === 'failed' || e.status === 'awaiting_login')
  const failed = issues.filter(e => e.status === 'failed' && e.canRetry !== false)
  const retry = taskId => update({ action: 'retry', batchId, version, taskId })
  if (!issues.length) return null
  return <section className="traffic-attention" aria-label="待处理采集">
    {issues.length > 1 && <div className="traffic-section-heading"><h3>待处理 <span>{issues.length}</span></h3>
      {failed.length > 1 && batchId && update && <button type="button" className="text-button" disabled={disabled}
        onClick={() => void retry()}>重试全部失败项（{failed.length}）</button>}
    </div>}
    {issues.map(entry => {
      const waiting = entry.status === 'awaiting_login'
      const label = [platform(entry.platform)?.name ?? entry.platform, entry.account || entry.login?.account, modeNames[entry.mode]].filter(Boolean).join(' · ')
      const message = reasonText(entry.message)
      const reason = waiting && message === '请在保留的页面登录，再继续此任务。' ? '' : (!waiting && reasonText(entry.lastFailure)) || message
      return <article className="traffic-issue" data-status={entry.status} key={entry.id}>
        <Logo id={entry.platform} small />
        <div className="traffic-issue-body">
          <TaskIdentity entry={entry} />
          <p className="traffic-issue-reason"><span className="traffic-outcome" data-status={entry.status}>{statusNames[entry.status]}</span>{reason && ` · ${reason}`}
            {waiting && entry.login?.taskSpaceId && <span className="traffic-login-location">登录窗口 {entry.login.taskSpaceId} {entry.login.pageLabel}</span>}
          </p>
          {entry.report && <TaskMetrics entry={entry} />}
          {entry.report?.followerError && <p className="traffic-follower-error">粉丝读取失败 · {reasonText(entry.report.followerError)}</p>}
          <details className="traffic-entry-details"><summary>采集明细</summary>{batchDetail}<TaskDetail entry={entry} eligible={eligible} visibleReason={reason} /></details>
        </div>
        {update && <div className="traffic-issue-actions">
          {(waiting || (batchId && entry.canRetry !== false)) && <button type="button" className="desk-icon" disabled={disabled}
            aria-label={`${waiting ? '登录后继续' : '重试'} · ${label}`}
            onClick={() => void (waiting ? update({ action: 'resume', taskId: entry.id }) : retry(entry.id))}>
            <ActionIcon name={waiting ? 'login' : 'retry'} /></button>}
          {waiting && <button type="button" className="text-button" disabled={disabled}
            aria-label={`取消此项 · ${label}`} onClick={() => void update({ action: 'cancel', taskId: entry.id })}>取消此项</button>}
        </div>}
      </article>
    })}
  </section>
}

function ReportTotals({ entries }) {
  const workEntries = entries.filter(entry => entry.mode !== 'followers')
  const fields = [['snapshots', '新增快照', workEntries], ['matched', '匹配平台记录', workEntries], ['followerSnapshots', '粉丝日记录', entries]]
  const totals = fields.flatMap(([key, label, scope]) => {
    const known = scope.filter(entry => Number.isFinite(entry.report?.[key]))
    if (!known.length) return []
    return [{ key, label, count: known.length, total: scope.length, value: known.reduce((sum, entry) => sum + entry.report[key], 0) }]
  })
  if (!totals.length) return null
  return <dl className="traffic-report-totals">{totals.map(({ key, label, count, total, value }) => <div key={key}>
    <dt aria-label={count < total ? `已知${label}` : undefined}>{label}</dt><dd>{number.format(value)}</dd>
    {count < total && <small>{count} / {total} 项有数值</small>}
  </div>)}</dl>
}

const endedStates = new Set(['done', 'partial', 'failed', 'skipped', 'cancelled'])

function BatchProgress({ entries, successful }) {
  const ended = entries.filter(entry => endedStates.has(entry.status)).length
  const label = `已结束 ${ended} / ${entries.length} 项`
  return <div className="traffic-progress">
    <span>{label}<span>成功 {successful} 项</span></span>
    <progress value={ended} max={entries.length} aria-label={label} />
    {entries.length <= 32 && <div className="capture-segments" aria-hidden="true">
      {entries.map(entry => <i key={entry.id} data-status={entry.status} />)}
    </div>}
  </div>
}

function BatchResults({ entries, eligible }) {
  const [expanded, setExpanded] = useState(null)
  const open = expanded ?? (entries.length <= 3)
  const incomplete = entries.filter(entry => entry.report?.complete === false && entry.mode !== 'followers').length
  const problems = entries.filter(entry => entry.report?.followerError)
  return <details className="traffic-results traffic-options capture-fold" open={open} onToggle={event => {
    if (event.target === event.currentTarget && event.currentTarget.open !== open) setExpanded(event.currentTarget.open)
  }}>
    <summary>
      <span>采集结果 <b>{entries.length}</b></span>
      <span className="capture-fold-meta">
        {incomplete > 0 && <span className="capture-warning">部分列表 {incomplete} 项</span>}
        {problems.length > 0 && <span className="capture-warning">粉丝读取失败 {problems.length} 项</span>}
      </span>
    </summary>
    {open && entries.map(entry => <TaskResult key={entry.id} entry={entry} eligible={eligible} />)}
  </details>
}

function BatchStatus({ batch, eligible, disabled, update, version, title, history = false }) {
  const { when, platform } = useDesk()
  const entries = batch.entries ?? []
  const platforms = new Set(entries.map(entry => basePlatform(entry.platform)))
  const counts = new Map()
  for (const entry of entries) counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1)
  const successful = counts.get('done') ?? 0
  let headline = statusNames[batch.status] ?? batch.status
  if (['partial', 'failed', 'cancelled'].includes(batch.status)) {
    if (counts.has('failed')) {
      const canRetry = update && entries.every(e => e.status !== 'failed' || e.canRetry !== false)
      headline = `${counts.get('failed')} 项${canRetry ? '待重试' : '失败'}`
    } else if (counts.has('cancelled')) headline = `已结束，${counts.get('cancelled')} 项已取消`
    else headline = counts.has('partial') ? `${counts.get('partial')} 项部分完成` : '已结束'
  } else if (batch.status === 'awaiting_login' && counts.has('awaiting_login')) {
    headline = `${counts.get('awaiting_login')} 项待登录`
  }
  const heading = `${title ?? (batch.startup ? '启动采集' : batch.automatic ? '自动采集' : '手动采集')} · ${headline}`
  const stages = entries.filter(entry => entry.status === 'running')
  const queued = entries.filter(entry => entry.status === 'queued')
  const results = entries.filter(entry => entry.status === 'done' || entry.status === 'partial')
  const folded = entries.filter(entry => entry.status === 'skipped' || entry.status === 'cancelled')
  const other = entries.filter(entry => !['failed', 'awaiting_login', 'running', 'queued', 'done', 'partial', 'skipped', 'cancelled'].includes(entry.status))
  const stamp = batch.startedAt && when(batch.startedAt).replace(/\.\d{3}$/, '')
  const foldStatus = !history && !title && entries.length === 1 && entries[0].platform === 'stickers' &&
    ['awaiting_login', 'failed'].includes(entries[0].status)
  const status = <div className="traffic-status" role="status">
    <div className="traffic-report-title">{!history && <strong>{heading}</strong>}
      <span>{platforms.size} 个平台 · {entries.length} 项{stamp && <> · <time>{stamp}</time></>}</span>
    </div>
    {entries.length > 0 && <BatchProgress entries={entries} successful={successful} />}
  </div>
  const Container = history ? 'details' : 'div'
  return <Container className={history ? 'traffic-history traffic-options traffic-batch-history capture-fold' : 'traffic-batch'}>
    {history && <summary><span>{heading}</span>{stamp && <time className="capture-fold-meta">{stamp.slice(5, 16)}</time>}</summary>}
    <div className="traffic-report">
      {!foldStatus && status}
      <TaskSummary entries={entries} batchDetail={foldStatus && status} eligible={eligible} batchId={batch.id} version={version} update={update} disabled={disabled || batch.status === 'running'} />
      {stages.length > 0 && <section className="traffic-stage" aria-label="进行中的采集">
        {stages.map(entry => <TaskResult key={entry.id} entry={entry} eligible={eligible} />)}
      </section>}
      <div className="traffic-options"><ReportTotals entries={entries} /></div>
      {queued.length > 0 && <details className="traffic-queued traffic-options capture-fold">
        <summary><span>排队中 <b>{queued.length}</b></span></summary>
        {queued.map(entry => <TaskResult key={entry.id} entry={entry} eligible={eligible} />)}
      </details>}
      {results.length > 0 && <BatchResults entries={results} eligible={eligible} />}
      {folded.length > 0 && <details className="traffic-folded traffic-options capture-fold">
        <summary><span>{[
          counts.has('skipped') && `已跳过 ${counts.get('skipped')} 项`, counts.has('cancelled') && `已取消 ${counts.get('cancelled')} 项`,
        ].filter(Boolean).join(' · ')}</span>
          {folded.length === 1 && <span className="capture-fold-meta"><Logo id={folded[0].platform} small />{platform(folded[0].platform)?.name ?? folded[0].platform}</span>}
        </summary>
        {folded.map(entry => <TaskResult key={entry.id} entry={entry} eligible={eligible} />)}
      </details>}
      {other.map(entry => <TaskResult key={entry.id} entry={entry} eligible={eligible} />)}
    </div>
  </Container>
}

function CaptureButton({ sync, compact = false, onCollection, onStarted }) {
  const { state, update, pending, readError } = sync
  const status = state?.batch?.status ?? state?.status
  const entries = state?.batch?.entries ?? []
  const finished = entries.filter(entry => endedStates.has(entry.status)).length
  if (compact && status === 'awaiting_login') return <a className="link-more" href="#analytics?collection=1" onClick={onCollection}>处理登录</a>
  const progress = entries.length ? ` ${finished}/${entries.length}` : '…'
  return <Action className={compact ? 'text-button' : 'btn btn-primary'} disabled={!state || !!readError || pending || isActive(status) || state.busyElsewhere}
    onClick={async () => {
      if (await update({ action: 'start', scope: 'all', mode: 'works' })) onStarted?.()
    }}>
    {status === 'running' ? `采集中${progress}` : '立即全量采集'}
  </Action>
}

export function OverviewCapture({ sync, onCollection }) {
  return <><CaptureButton sync={sync} compact onCollection={onCollection} />
    {sync.error && <span className="traffic-error" role="alert">{sync.error}</span>}</>
}

function Cadence({ rows }) {
  const { platform, when } = useDesk()
  function timing(at, days, shared = false) {
    return <td colSpan={shared ? 2 : 1}>
      {at && <time>{when(at).slice(0, 16)}</time>}
      {days > 0 && <span className="work-sub">{days === 1 ? '每天' : `每 ${days} 天`}</span>}
      {!at && !(days > 0) && '—'}
    </td>
  }
  return <div className="traffic-cadence">
    <table aria-label="智能采集计划（北京时间）"><thead><tr><th>账号</th><th>下次采集作品</th><th>下次采集粉丝</th></tr></thead>
      <tbody>{rows.map(row => {
        const sameTime = row.nextWorkAt && row.nextWorkAt === row.nextFollowerAt && row.workDays === row.followerDays
        return <tr key={`${row.platform}/${row.account}`}>
          <td><div className="cadence-account"><Logo id={row.platform} small />
            <div><span>{platform(row.platform)?.name ?? row.platform}</span><span className="cadence-divider"> · </span>{row.account}
              {row.needsLogin ? <span className="traffic-outcome" data-status="awaiting_login">待登录</span>
                : row.boosted && <span className="cadence-boosted">已提频</span>}</div>
          </div></td>
          {timing(row.nextWorkAt, row.workDays, sameTime)}
          {!sameTime && timing(row.nextFollowerAt, row.followerDays)}
        </tr>
      })}</tbody>
    </table>
  </div>
}

function NextCapture({ rows }) {
  const { when, parseTime } = useDesk()
  let next = null, earliest = Infinity
  for (const row of rows) {
    for (const at of [row.nextWorkAt, row.nextFollowerAt]) {
      const time = parseTime(at)
      if (time < earliest) { earliest = time; next = at }
    }
  }
  return <span className="capture-next">
    {next && <>下次采集 <time>{when(next).slice(5, 16)}</time></>} 北京时间
  </span>
}

function CaptureForm({ disabled, update, onStarted }) {
  const { platform } = useDesk()
  const [rows, setRows] = useState([])
  const nextKey = useRef(0)
  const accounts = rows.map(row => ({ platform: row.platform, account: row.account.trim() }))
  const incomplete = accounts.some(row => !row.platform || !row.account)
  function change(id, patch) {
    setRows(current => current.map(row => row.id === id ? { ...row, ...patch } : row))
  }
  async function start() {
    const targets = [...new Map(accounts.map(row => [JSON.stringify([row.platform, row.account]), row])).values()]
    const result = await update({ action: 'start', scope: 'all', mode: 'account', ...(targets.length ? { accounts: targets } : {}) })
    if (result) {
      if (targets.length) setRows([])
      onStarted()
    }
  }
  return <section className="capture-form" aria-label="账号盘点">
    <div className="traffic-controls">
      <Action className="btn btn-pill" disabled={disabled || incomplete} onClick={start}>全平台采集账号清单</Action>
    </div>
    <div className="traffic-registration">
      {rows.map(row => <div className="traffic-fields" key={row.id}>
        <label>新账号平台<select className="filter-select" value={row.platform} disabled={disabled} onChange={e => change(row.id, { platform: e.target.value })}>
          <option value="">选择平台</option>{sweepPlatforms.filter(id => platform(id)).map(id => <option key={id} value={id}>{platform(id)?.name ?? id}</option>)}
        </select></label>
        <label>账号名称<input className="filter-input" maxLength={128} value={row.account} disabled={disabled} onChange={e => change(row.id, { account: e.target.value })} /></label>
        <button type="button" className="text-button" disabled={disabled} onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>移除</button>
      </div>)}
      <button type="button" className="text-button" disabled={disabled} onClick={() => {
        const row = { id: nextKey.current++, platform: '', account: '' }
        setRows(current => [...current, row])
      }}>添加首次盘点的账号</button>
    </div>
  </section>
}

export function TrafficReport({ sync }) {
  const { state, pending, readError, update } = sync
  const { batch, task, eligible = [], accounts = [], waitingBatch, waitingTask, lastAutomaticBatch } = state ?? {}
  const disabled = !state || pending || !!readError || state.busyElsewhere
  const legacy = task && !batch && { ...task, status: state.status, login: state.login, message: state.message }
  return <>
    {batch && <BatchStatus key={batch.id} batch={batch} eligible={eligible} version={state.version} disabled={disabled || state.status === 'running'} update={update} />}
    {!batch && <div className="traffic-status" role="status"><strong>{state ? statusNames[state.status] ?? state.status : '读取状态中…'}</strong>
      {task ? <span>{modeNames[task.mode]} · {task.account}</span> : <span>{new Set(eligible.map(row => row.workId)).size} 件已发作品 · {accounts.length} 个已盘点账号</span>}
      {!task && state?.message && <span>{state.message}</span>}
    </div>}
    {legacy && <div className="traffic-report traffic-legacy-report">
      <TaskSummary entries={[legacy]} eligible={eligible} disabled={disabled} update={update} />
      {!['failed', 'awaiting_login'].includes(legacy.status) && <TaskResult entry={legacy} eligible={eligible} />}
    </div>}
    {waitingBatch ? <BatchStatus batch={waitingBatch} eligible={eligible} title="暂存的手动采集" /> : waitingTask &&
      <div className="traffic-report"><strong>暂存的手动采集</strong><TaskSummary entries={[waitingTask]} eligible={eligible} /></div>}
    {lastAutomaticBatch && lastAutomaticBatch.id !== batch?.id &&
      <BatchStatus key={lastAutomaticBatch.id} batch={lastAutomaticBatch} eligible={eligible} title="上次自动采集" history />}
  </>
}

export default function TrafficSync({ request, refresh, sync: shared, collectionRef, initiallyOpen = false, drawer = false, header }) {
  const [open, setOpen] = useState(drawer || initiallyOpen)
  const [section, setSection] = useState('progress')
  const panel = useRef(null)
  const body = useRef(null)
  const progressTab = useRef(null)
  React.useImperativeHandle(collectionRef, () => ({ open() {
    setOpen(true)
    panel.current?.scrollIntoView({ block: 'start' })
  } }), [])
  const local = useTrafficSync(shared ? null : request, refresh)
  const sync = shared ?? local
  const { state, pending, error, readError, update } = sync
  const { batch, accounts = [] } = state ?? {}
  const strategy = state?.strategy ?? 'smart'
  const disabled = !state || pending || !!readError
  const busy = state?.busyElsewhere || isActive(batch?.status) || isActive(state?.status)
  const plan = strategy === 'smart' && state?.cadence?.length ? state.cadence : null
  const view = !open || (section === 'plan' && !plan) ? 'progress' : section
  useEffect(() => {
    if (section !== view) setSection(view)
    if (body.current) body.current.scrollTop = 0
  }, [view, section])
  function showProgress() {
    setSection('progress')
    progressTab.current?.focus({ preventScroll: true })
    if (body.current) body.current.scrollTop = 0
  }
  return <Tabs.Root asChild value={view} onValueChange={setSection}>
    <section ref={panel} className="panel review-tools traffic-sync" data-expanded={open} aria-labelledby="traffic-heading">
      <div className="capture-toolbar">
        <div className="traffic-heading">
          {header ?? <h2>账号与作品数据</h2>}
          <div className="capture-actions">
            {!drawer && <Action aria-expanded={open} aria-controls="review-collection" onClick={() => setOpen(!open)}>{open ? '收起采集工具' : '展开采集工具'}</Action>}
            <SelectControl label="采集策略" className="traffic-options" menuClassName={drawer ? 'analytics-collection-menu' : ''} choices={strategies} value={strategy} disabled={disabled}
              onValueChange={strategy => void update({ action: 'settings', strategy })} />
            <CaptureButton sync={sync} onStarted={showProgress} />
          </div>
        </div>
        <div className="capture-navigation traffic-options">
          <Tabs.List className="capture-tabs" id="traffic-heading" aria-label="采集视图">
            <Tabs.Trigger ref={progressTab} value="progress">采集进度</Tabs.Trigger>
            {plan && <Tabs.Trigger value="plan">采集计划</Tabs.Trigger>}
            <Tabs.Trigger value="accounts">账号清单</Tabs.Trigger>
          </Tabs.List>
          {plan && <NextCapture rows={plan} />}
        </div>
        {error && <p role="alert" className="traffic-error">{error} {readError && <Action onClick={() => void update()}>重读状态</Action>}</p>}
      </div>
      <div className="capture-body" id="review-collection">
        <Tabs.Content value="progress" forceMount hidden={view !== 'progress'}>
          {state?.busyElsewhere && <p className="work-sub" role="status">微信表情正在采集</p>}
          <TrafficReport sync={sync} />
        </Tabs.Content>
        {plan && <Tabs.Content value="plan">
          <div className="cadence-heading"><strong>{plan.length} 个账号</strong><span>北京时间</span></div>
          <Cadence rows={plan} />
        </Tabs.Content>}
        <Tabs.Content value="accounts" forceMount hidden={view !== 'accounts'}>
          <CaptureForm disabled={disabled || busy} update={update} onStarted={showProgress} />
          {accounts.length > 0 && <AccountHistory records={accounts} />}
        </Tabs.Content>
      </div>
    </section>
  </Tabs.Root>
}
