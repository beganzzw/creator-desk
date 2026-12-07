import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useDesk } from './shared'

const endpoint = '/api/traffic-sync'
const sweepPlatforms = ['bilibili', 'douyin', 'xhs']
const statusNames = { idle: '就绪', running: '采集中', awaiting_login: '等待登录', done: '已完成', failed: '采集失败', cancelled: '已取消' }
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
      const terminal = ['done', 'failed', 'cancelled'].includes(next.status)
      if (terminal && version.current !== next.version) void refresh({ quiet: true })
      version.current = next.version
      delay = next.status === 'running' || next.status === 'awaiting_login' ? 2000 : 15000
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
  pagination_stalled: '翻页未完成', invalid_reference: '作品标识无效',
  account_mismatch: '当前登录账号与所选账号不同，请核对账号后重试。',
  account_changed: '采集期间账号发生变化，请重新采集。', account_unverified: '无法核实登录账号，请在创作者后台检查登录状态。',
  invalid_resume: '原登录页面已失效，请取消后重新采集。', creator_page_unverified: '无法核实创作者后台页面。',
  list_changed: '读取期间作品清单发生变化，请重新采集。', list_unverified: '无法核实平台作品清单。',
}

function AccountResults({ record, historical = false }) {
  const { when } = useDesk()
  const items = record.items ?? []
  return <details className="traffic-account" open={!historical}>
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

function CaptureForm({ mode, platformId, eligible, records, schedule, autoTrack, disabled, update }) {
  const { catalog, when, parseTime } = useDesk()
  const [workId, chooseWork] = useState('')
  const [typed, setTyped] = useState(null)
  const registered = mode === 'works'
  const selected = registered && eligible.find(row => row.workId === workId)
  const accounts = [...new Set([...eligible, ...records].map(row => row.account).filter(Boolean))]
  const needsAccount = registered && (selected ? !selected.account : eligible.some(row => !row.account))
  const account = selected?.account || (typed ?? (!needsAccount && accounts.length === 1 ? accounts[0] : ''))
  const match = account.trim()
  const targets = eligible.filter(row => (!selected || row.workId === selected.workId) && (!match || !row.account || row.account === match))
  const targetIds = new Set(targets.map(row => row.workId))
  const accountRecords = records.filter(record => !match || record.account === match)
  const last = (registered ? catalog.snapshots.filter(s => s.platform === platformId && targetIds.has(s.workId)) : accountRecords.map(r => r.partial ?? r))
    .map(row => row.capturedAt).filter(Boolean).sort((a, b) => parseTime(b) - parseTime(a))[0]
  const scheduled = registered ? schedule.filter(row => row.platform === platformId && targetIds.has(row.workId)) : accountRecords.map(row => row.schedule).filter(Boolean)
  const nextAt = autoTrack && scheduled.map(row => row.nextAt).filter(Boolean).sort()[0]
  const needsLogin = scheduled.some(row => row.needsLogin)
  const valid = platformId && match && (!registered || ((!workId || selected) && targets.length > 0))
  function submit(event) {
    event.preventDefault()
    if (!valid || disabled) return
    void update({ action: 'start', mode, platform: platformId, account: match, ...(selected ? { workIds: [selected.workId] } : {}) })
  }
  return <>
    <form className="traffic-form" onSubmit={submit}>
      {registered && <label>作品<select className="filter-select" value={workId} onChange={e => chooseWork(e.target.value)}>
        {workId && !selected && <option value={workId}>作品已不在采集范围</option>}
        <option value="">全部已发作品</option>{eligible.map(row => <option key={row.workId} value={row.workId}>{row.title}</option>)}
      </select></label>}
      <label>平台账号<input className="filter-input" list="traffic-accounts" required maxLength={128} value={account} readOnly={!!selected?.account}
        placeholder="输入账号" onChange={e => setTyped(e.target.value)} /></label>
      <datalist id="traffic-accounts">{accounts.map(name => <option key={name} value={name} />)}</datalist>
      <button className="btn btn-primary" type="submit" disabled={disabled || !valid}>{registered ? '手动采集已发作品' : '采集账号作品'}</button>
    </form>
    <p className="work-sub">{registered ? `${targets.length} 件已发作品` : '含未登记作品'} · 最近采集 {last ? when(last) : '暂无记录'}{nextAt && ` · 下次自动采集 ${when(nextAt)}`}{needsLogin && ' · 需要登录'}</p>
    {!registered && accountRecords.map(record => <React.Fragment key={record.account}>
      <AccountResults record={record.partial ?? record} />
      {record.partial && <AccountResults record={record} historical />}
      {record.history?.length > 0 && <details className="traffic-account"><summary>{record.account} · 每日记录（{record.history.length}）</summary>
        <ul>{record.history.map(day => <li key={day.date}><time>{day.date}</time> · {day.workCount} 件作品 <InlineMetrics row={day} /></li>)}</ul>
      </details>}
    </React.Fragment>)}
  </>
}

export default function TrafficSync({ request, refresh }) {
  const { platform } = useDesk()
  const { state, pending, error, readError, update } = useTrafficSync(request, refresh)
  const [mode, setMode] = useState('works')
  const [choice, selectPlatform] = useState('')
  const eligible = state?.eligible ?? []
  const ids = mode === 'account' ? sweepPlatforms : [...new Set(eligible.map(row => row.platform))]
  const platformId = ids.includes(choice) ? choice : ids[0] || ''
  const running = state?.status === 'running', login = state?.status === 'awaiting_login'
  const task = state?.task
  const disabled = !state || !!readError || pending || running || login
  return <section className="panel traffic-sync" aria-labelledby="traffic-heading">
    <div className="traffic-heading"><h2 id="traffic-heading">流量采集</h2>
      <label className="traffic-auto"><input type="checkbox" role="switch" aria-describedby="traffic-cadence" checked={state?.autoTrack ?? false} disabled={!state || pending || !!readError}
        onChange={e => void update({ action: 'settings', autoTrack: e.target.checked })} />自动采集</label></div>
    <div className="traffic-controls"><div className="filter-pills" role="group" aria-label="采集范围">
      {[['works', '已发作品'], ['account', '账号作品']].map(([id, text]) => <button key={id} type="button" aria-pressed={mode === id}
        className={`filter-pill${mode === id ? ' on' : ''}`} onClick={() => setMode(id)}>{text}</button>)}
    </div><span id="traffic-cadence" className="work-sub">发布后 3 天内每 6 小时采集，第 4 至 30 天每天采集。手动完整采集过的账号每天刷新作品列表。</span></div>
    <div className="traffic-fields"><label>平台<select className="filter-select" value={platformId} onChange={e => selectPlatform(e.target.value)}>
      {!ids.length && <option value="">{state ? '暂无已发作品' : '读取中…'}</option>}
      {ids.map(id => <option key={id} value={id}>{platform(id)?.name ?? id}</option>)}
    </select></label>
    <CaptureForm key={`${mode}/${platformId}`} mode={mode} platformId={platformId} eligible={eligible.filter(row => row.platform === platformId)}
      records={(state?.accounts ?? []).filter(row => row.platform === platformId)} schedule={state?.schedule ?? []} autoTrack={state?.autoTrack} disabled={disabled} update={update} />
    </div>
    <div className="traffic-status" role="status">
      <strong>{statusNames[state?.status] || '读取状态中…'}</strong>
      {task && <span>{platform(task.platform)?.name} · {state.login?.account || task.account}</span>}
      {running && <progress aria-label="采集进度" />}
      {state?.message && <span>{Object.hasOwn(skipLabels, state.message) ? skipLabels[state.message] : state.message}</span>}
    </div>
    {task?.report?.skipped?.length > 0 && <details className="traffic-history">
      <summary>跳过 {task.report.skipped.length} 件作品</summary>
      <ul>{task.report.skipped.map(row => <li key={row.workId}>{eligible.find(work => work.workId === row.workId && work.platform === task.platform)?.title || row.workId} · {skipLabels[row.reason] || '平台数据未能核实'}</li>)}</ul>
    </details>}
    {login && task && <div className="traffic-controls">
      <button type="button" className="btn btn-soft btn-sm" disabled={pending} onClick={() => void update({ action: 'resume', taskId: task.id })}>登录后继续采集</button>
      <button type="button" className="text-button" disabled={pending} onClick={() => void update({ action: 'cancel', taskId: task.id })}>取消采集</button>
    </div>}
    {error && <p role="alert" className="traffic-error">{error} {readError && <button type="button" className="text-button" onClick={() => void update()}>重读状态</button>}</p>}
  </section>
}
