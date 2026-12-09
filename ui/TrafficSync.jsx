import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useDesk } from './shared'

const endpoint = '/api/traffic-sync'
const sweepPlatforms = ['bilibili', 'douyin', 'xhs']
const statusNames = { idle: '就绪', queued: '排队中', running: '采集中', awaiting_login: '待登录', done: '已完成', partial: '部分完成', failed: '失败', skipped: '已跳过', cancelled: '已取消' }
const modeNames = { works: '已发作品', account: '账号清单', followers: '账号粉丝' }
const isActive = status => status === 'running' || status === 'awaiting_login'
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

function metricUnit(row, name) {
  return row.units?.[name] ?? (name.includes('率') ? '%' : name.includes('时长') ? '秒' : '')
}

export function metricText(row, name) {
  const value = row.metrics?.[name]
  if (value == null || value === '') return '—'
  const prefix = row.approximateMetrics?.includes(name) ? '约 ' : ''
  return typeof value === 'number' ? `${prefix}${number.format(value)}${metricUnit(row, name)}` : String(value)
}

export function metricChange(row, previous, name) {
  const value = row.metrics[name], before = previous?.metrics[name]
  if (!Number.isFinite(value) || !Number.isFinite(before) || row.approximateMetrics?.includes(name) || previous?.approximateMetrics?.includes(name)) return ''
  const unit = metricUnit(row, name), oldUnit = metricUnit(previous, name)
  // Imported counts can lack unit metadata. Explicitly different units cannot be compared.
  if (oldUnit && unit && oldUnit !== unit) return ''
  if (value === before) return '与上次持平'
  const suffix = unit || oldUnit
  return `较上次 ${value > before ? '+' : '−'}${number.format(Math.abs(value - before))}${suffix === '%' ? ' 个百分点' : suffix}`
}

function useTrafficSync(request, refresh) {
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
      if ((finishedRound && finishedRound !== version.current?.finishedRound) ||
          (['done', 'partial', 'failed', 'cancelled'].includes(status) && version.current?.revision !== revision)) void refresh({ quiet: true })
      version.current = { revision, finishedRound }
      delay = isActive(status) || isActive(next.status) ? 2000 : 15000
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
  }, [request, refresh])

  useEffect(() => {
    void update()
    return () => { clearTimeout(timer.current); active.current?.controller.abort(); active.current = null }
  }, [update])
  return { state, pending, error: readError || actionError, readError, update }
}

function InlineMetrics({ row }) {
  return Object.keys(row.metrics ?? {}).map(name => <span className="traffic-item-metric" key={name}>{name} {metricText(row, name)}</span>)
}

const skipLabels = {
  work_missing: '后台清单中未找到', ambiguous_work: '多个候选作品，无法唯一匹配',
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
  const { when } = useDesk()
  const items = record.items ?? []
  return <details className="traffic-account">
    <summary>{historical ? '上次完整列表 · ' : ''}{record.account} · {items.length} 件作品（未登记 {items.filter(item => !item.workId).length} 件）</summary>
    <p className="work-sub">{record.complete ? '完整列表' : '部分列表'} · 采集于 {when(record.capturedAt)}</p>
    {record.metrics && <p><InlineMetrics row={record} /></p>}
    {items.length > 0 && <div className="table-wrap"><table><thead><tr><th>账号作品</th><th>登记状态</th><th>平台指标</th></tr></thead>
      <tbody>{items.map((item, index) => <tr key={`${item.id || item.url || item.title}/${index}`}>
        <td>{item.url ? <a className="asset-link" href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a> : item.title}
          {item.publishedAt && <div className="work-sub">{when(item.publishedAt)}</div>}</td>
        <td>{item.workId ? <button className="text-button" type="button" data-work={item.workId}>已登记</button> : '未登记'}</td>
        <td>{Object.keys(item.metrics ?? {}).length ? <InlineMetrics row={item} /> : '—'}</td>
      </tr>)}</tbody></table></div>}
  </details>
}

function AccountHistory({ records }) {
  const { platform } = useDesk()
  const [open, setOpen] = useState(false)
  return <details className="traffic-history traffic-options" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open)
  }}><summary>账号盘点记录（{records.length} 个账号）</summary>
    {open && records.map(record => <div className="traffic-detail" key={`${record.platform}/${record.account}`}>
      <strong>{platform(record.platform)?.name ?? record.platform} · {record.account}</strong>
      <AccountResults record={record.partial ?? record} />
      {record.partial && <AccountResults record={record} historical />}
      {record.history?.length > 0 && <details className="traffic-account"><summary>每日记录（{record.history.length}）</summary>
        <ul>{record.history.map(day => <li key={day.date}><time>{day.date}</time> · {day.workCount} 件作品 <InlineMetrics row={day} /></li>)}</ul>
      </details>}
    </div>)}
  </details>
}

function TaskDetail({ entry, eligible }) {
  const { status, message, report } = entry
  const coverage = report?.snapshots > 0 ? Object.entries(report.metricCoverage ?? {}).filter(([, count]) => Number.isInteger(count) && count > 0) : []
  const lastFailure = reasonText(entry.lastFailure)
  const attempts = [entry.mode === 'works' && entry.workIds?.length > 0 && `目标作品 ${entry.workIds.length} 件`,
    Number.isInteger(entry.attempts) && `已尝试 ${entry.attempts} 次`,
    Number.isInteger(entry.autoRetries) && `自动补采 ${entry.autoRetries} 次`].filter(Boolean).join(' · ')
  return <div className="traffic-detail">
    <strong>{[entry.account, modeNames[entry.mode], statusNames[status] ?? status].filter(Boolean).join(' · ')}</strong>
    {attempts && <p className="work-sub">{attempts}</p>}
    {message && <p>{reasonText(message)}</p>}
    {lastFailure && lastFailure !== reasonText(message) && <p className="work-sub">最近失败 · {lastFailure}</p>}
    {report && entry.mode !== 'followers' && <p className="work-sub">{[['observed', '读取记录'], ['matched', '匹配作品'], ['snapshots', '新增快照']]
      .filter(([key]) => Number.isFinite(report[key])).map(([key, label]) => `${label} ${report[key]}`).join(' · ')}</p>}
    {entry.mode !== 'followers' && Number.isInteger(report?.followerSnapshots) && <p className="work-sub">已核对账号粉丝 · 写入 {report.followerSnapshots} 份每日记录</p>}
    {report?.followerError && <p className="work-sub">账号粉丝读取失败 · {skipLabels[report.followerError] ?? report.followerError}</p>}
    {coverage.length > 0 && <p className="work-sub">新快照指标覆盖 · {coverage.map(([name, count]) => `${name} ${count}/${report.snapshots}`).join(' · ')}</p>}
    {report?.skipped?.length > 0 && <details><summary>跳过 {report.skipped.length} 件作品</summary>
      <ul>{report.skipped.map(row => <li key={row.workId}>{eligible.find(work => work.workId === row.workId && work.platform === entry.platform)?.title || row.workId} · {skipLabels[row.reason] || row.reason}</li>)}</ul>
    </details>}
  </div>
}

function TaskSummary({ entries, batchId, version, update, disabled }) {
  const { platform } = useDesk()
  const issues = entries.filter(e => e.status === 'failed' || e.status === 'awaiting_login')
  const failed = issues.filter(e => e.status === 'failed' && e.canRetry !== false)
  const retry = taskId => update({ action: 'retry', batchId, version, taskId })
  const skips = new Map()
  for (const entry of entries) {
    const name = [platform(entry.platform)?.name ?? entry.platform, entry.account].filter(Boolean).join(' · ')
    const reasons = new Set((entry.report?.skipped ?? []).map(row => reasonText(row.reason)))
    if (entry.status === 'skipped') reasons.add(reasonText(entry.message))
    for (const reason of reasons) {
      if (!skips.has(reason)) skips.set(reason, new Set())
      skips.get(reason).add(name)
    }
  }
  return <>
    {issues.map(entry => {
      const waiting = entry.status === 'awaiting_login'
      const label = [platform(entry.platform)?.name ?? entry.platform, entry.account || entry.login?.account, modeNames[entry.mode]].filter(Boolean).join(' · ')
      const reason = (!waiting && reasonText(entry.lastFailure)) || reasonText(entry.message)
      return <div className="traffic-issue" key={entry.id}>
        <strong>{label}</strong><span>{statusNames[entry.status]}{reason && ` · ${reason}`}</span>
        {waiting && entry.login?.taskSpaceId && <span>登录窗口 {entry.login.taskSpaceId} {entry.login.pageLabel}</span>}
        {update && (waiting || (batchId && entry.canRetry !== false)) && <button type="button" className="text-button" disabled={disabled}
          aria-label={`${waiting ? '登录后继续' : '重试'} · ${label}`}
          onClick={() => void (waiting ? update({ action: 'resume', taskId: entry.id }) : retry(entry.id))}>
          {waiting ? '登录后继续' : '重试此项'}</button>}
        {waiting && update && <button type="button" className="text-button traffic-options" disabled={disabled}
          aria-label={`取消此项 · ${label}`} onClick={() => void update({ action: 'cancel', taskId: entry.id })}>取消此项</button>}
      </div>
    })}
    {failed.length > 1 && batchId && update && <button type="button" className="text-button" disabled={disabled}
      onClick={() => void retry()}>重试全部失败项（{failed.length}）</button>}
    {[...skips].map(([reason, names]) => <p className="work-sub traffic-skips" key={reason}>已跳过{reason && ` · ${reason}`} · {[...names].join('、')}</p>)}
  </>
}

function BatchStatus({ batch, eligible, disabled, update, version, title, history = false }) {
  const { platform, when } = useDesk()
  const entries = batch.entries ?? []
  const platforms = [...new Set(entries.map(entry => entry.platform))]
  const counts = new Map()
  for (const entry of entries) counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1)
  let headline = statusNames[batch.status] ?? batch.status
  let counted = batch.status
  if (['partial', 'failed', 'cancelled'].includes(batch.status)) {
    if (counts.has('failed')) {
      const canRetry = update && entries.every(e => e.status !== 'failed' || e.canRetry !== false)
      headline = `${counts.get('failed')} 项${canRetry ? '待重试' : '失败'}`
      counted = 'failed'
    } else if (counts.has('cancelled')) {
      headline = `已结束，${counts.get('cancelled')} 项已取消`
      counted = 'cancelled'
    } else headline = '已结束'
  } else if (batch.status === 'awaiting_login' && counts.has('awaiting_login')) {
    headline = `${counts.get('awaiting_login')} 项待登录`
  }
  const heading = `${title ?? (batch.automatic ? '自动采集' : '手动采集')} · ${headline}`
  const headingIncludesTotal = ['failed', 'cancelled', 'awaiting_login'].includes(counted) && counts.get(counted) === entries.length
  const Container = history ? 'details' : 'div'
  return <Container className={history ? 'traffic-history traffic-options' : undefined}>
    {history && <summary>{heading}</summary>}
    <div className="traffic-status" role="status">
      {!history && <strong>{heading}</strong>}
      <span>{platforms.length} 个平台{!headingIncludesTotal && ` · ${entries.length} 项`}</span>
      {batch.startedAt && <span className="traffic-options">开始于 <time>{when(batch.startedAt)}</time></span>}
      {[...counts].filter(([status]) => status !== counted).map(([status, count]) => <span key={status}>{statusNames[status] ?? status} {count}</span>)}
    </div>
    <TaskSummary entries={entries} batchId={batch.id} version={version} update={update} disabled={disabled || batch.status === 'running'} />
    {platforms.map(id => <section className="traffic-options traffic-history" key={id}>
      <strong>{platform(id)?.name ?? id}</strong>
      {entries.filter(entry => entry.platform === id).map(entry => <TaskDetail key={entry.id} entry={entry} eligible={eligible} />)}
    </section>)}
  </Container>
}

function CaptureForm({ disabled, update }) {
  const { platform } = useDesk()
  const [mode, setMode] = useState('works')
  const [rows, setRows] = useState([])
  const nextKey = useRef(0)
  const accounts = mode === 'account' ? rows.map(row => ({ platform: row.platform, account: row.account.trim() })) : []
  const incomplete = accounts.some(row => !row.platform || !row.account)
  function change(id, patch) {
    setRows(current => current.map(row => row.id === id ? { ...row, ...patch } : row))
  }
  async function start() {
    const targets = [...new Map(accounts.map(row => [JSON.stringify(row), row])).values()]
    const result = await update({ action: 'start', scope: 'all', mode, ...(targets.length ? { accounts: targets } : {}) })
    if (result && targets.length) setRows([])
  }
  return <>
    <div className="traffic-controls">
      <div className="filter-pills traffic-options" role="group" aria-label="采集范围">{['works', 'account'].map(id =>
        <button type="button" key={id} className={`filter-pill${mode === id ? ' on' : ''}`} aria-pressed={mode === id} disabled={disabled} onClick={() => setMode(id)}>{modeNames[id]}</button>)}</div>
      <button type="button" className="btn btn-primary" disabled={disabled || incomplete} onClick={start}>全平台采集{modeNames[mode]}</button>
    </div>
    {mode === 'account' && <div className="traffic-registration">
      {rows.map(row => <div className="traffic-fields" key={row.id}>
        <label>新账号平台<select className="filter-select" value={row.platform} disabled={disabled} onChange={e => change(row.id, { platform: e.target.value })}>
          <option value="">选择平台</option>{sweepPlatforms.map(id => <option key={id} value={id}>{platform(id)?.name ?? id}</option>)}
        </select></label>
        <label>账号名称<input className="filter-input" maxLength={128} value={row.account} disabled={disabled} onChange={e => change(row.id, { account: e.target.value })} /></label>
        <button type="button" className="text-button" disabled={disabled} onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>移除</button>
      </div>)}
      <button type="button" className="text-button" disabled={disabled} onClick={() => {
        const row = { id: nextKey.current++, platform: '', account: '' }
        setRows(current => [...current, row])
      }}>添加首次盘点的账号</button>
    </div>}
  </>
}

export default function TrafficSync({ request, refresh }) {
  const { state, pending, error, readError, update } = useTrafficSync(request, refresh)
  const { batch, task, eligible = [], accounts = [], waitingBatch, waitingTask, lastAutomaticBatch } = state ?? {}
  const { when } = useDesk()
  const nextAt = state?.autoTrack && [...(state.schedule ?? []), ...accounts.map(row => row.schedule)]
    .map(row => row?.nextAt).filter(Boolean).sort()[0]
  const disabled = !state || pending || !!readError
  const busy = isActive(batch?.status) || isActive(state?.status)
  const legacy = task && !batch && { ...task, status: state.status, login: state.login, message: state.message }
  return <section className="panel traffic-sync" aria-labelledby="traffic-heading">
    <div className="traffic-heading"><h2 id="traffic-heading">流量采集</h2>
      <label className="traffic-auto"><input type="checkbox" role="switch" checked={state?.autoTrack ?? false} disabled={disabled}
        onChange={e => void update({ action: 'settings', autoTrack: e.target.checked })} />全平台自动采集到期项</label></div>
    <CaptureForm disabled={disabled || busy} update={update} />
    {nextAt && <p className="work-sub traffic-options">下次到期 {when(nextAt)}</p>}
    {batch && <BatchStatus key={batch.id} batch={batch} eligible={eligible} version={state.version} disabled={disabled || state.status === 'running'} update={update} />}
    {!batch && <div className="traffic-status" role="status"><strong>{state ? statusNames[state.status] ?? state.status : '读取状态中…'}</strong>
      {task ? <span>{modeNames[task.mode]} · {task.account}</span> : <span>{new Set(eligible.map(row => row.workId)).size} 件已发作品 · {accounts.length} 个已盘点账号</span>}
      {!task && state?.message && <span>{state.message}</span>}
    </div>}
    {legacy && <>
      <TaskSummary entries={[legacy]} disabled={disabled} update={update} />
      <div className="traffic-options"><TaskDetail entry={legacy} eligible={eligible} /></div>
    </>}
    {waitingBatch ? <BatchStatus batch={waitingBatch} eligible={eligible} title="暂存的手动采集" /> : waitingTask &&
      <div><strong>暂存的手动采集</strong><TaskSummary entries={[waitingTask]} /></div>}
    {lastAutomaticBatch && lastAutomaticBatch.id !== batch?.id && <BatchStatus batch={lastAutomaticBatch} eligible={eligible} title="上次自动采集" history />}
    {accounts.length > 0 && <AccountHistory records={accounts} />}
    {error && <p role="alert" className="traffic-error">{error} {readError && <button type="button" className="text-button" onClick={() => void update()}>重读状态</button>}</p>}
  </section>
}
