import React, { useEffect, useRef, useState } from 'react'
import { contentKind } from '../content-key.mjs'
import { AdvancedBots, Logo, latestSnapshots, useDesk } from './shared'
import { Action, SelectControl } from './FormControls'
import { InlineSkeleton } from './LoadingSkeleton'
import ResultContent from './ResultContent'
import BotAvatar from './BotAvatar'
import { metricDelta, metricText, metricUnit, useTrafficSync } from './TrafficSync'

const endpoint = '/api/agent/work-reviews'
const activeStatus = status => ['queued', 'running'].includes(status)
const statusLabel = { queued: '排队中', running: '分析中', done: '已完成', failed: '分析失败', cancelled: '已取消' }
const failureText = error => typeof error === 'string' ? error : error?.detail || error?.message || ''

const detailIcons = {
  list: 'M4 6h16M4 12h16M4 18h16', left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', down: 'M6 9l6 6 6-6',
  spark: 'M10 3C9 10 8 11 2 12c6 1 7 2 8 9 1-7 2-8 8-9-6-1-7-2-8-9ZM19 2v6m-3-3h6',
  comment: 'M21 11.5c0 5-4 8.5-9 8.5a10 10 0 0 1-3.5-.5L3 21l1.5-5A9 9 0 0 1 3 11.5C3 6.7 7 3 12 3s9 3.7 9 8.5Z M8 10h8m-8 4h5',
  sync: 'M20 9a8.5 8.5 0 0 0-14.7-3L3 9m0-6v6h6M4 15a8.5 8.5 0 0 0 14.7 3l2.3-3m0 6v-6h-6',
  history: 'M3 12a9 9 0 1 0 9-9C8.6 3 5.7 4.7 3.4 7.6M3 3v5h5m4-1v5l3.5 2',
  eye: 'M2 12s3.4-7 10-7 10 7 10 7-3.4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  like: 'M6.5 10v11H3V10zM6.5 11 11 6l.7-3c2-.4 3.5.6 3.2 3l-.8 3h4a2.6 2.6 0 0 1 2.6 3.2l-1.3 6.1c-.4 1.9-1.4 2.7-3.3 2.7H6.5',
  share: 'M3 19c1-7 4-11 11-11V3l8 8-8 8v-5c-5 0-8 1-11 5Z',
  star: 'm12 2 3.1 6.45L22 9.47l-5 4.9 1.18 6.9L12 18l-6.18 3.27L7 14.37l-5-4.9 6.9-1.02Z',
  pen: 'm4 16 1-4L16 1l4 4-11 11-5 1ZM2 21h20M13 4l4 4',
  bars: 'M5 20V10M12 20V4M19 20v-7', equal: 'M5 9h14M5 15h14',
}

export function DetailIcon({ name }) {
  return <svg className="detail-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={detailIcons[name]} /></svg>
}

export function useWorkSnapshots(work, preferred, enabled) {
  const { catalog, live, parseTime } = useDesk()
  const [chosen, select] = useState()
  const histories = React.useMemo(() => {
    const result = new Map()
    if (!enabled) return result
    for (const [id, channel] of Object.entries(work.channels)) {
      if (live.has(channel.status)) result.set(id, [])
    }
    const seen = new Set()
    for (const snap of catalog.snapshots || []) {
      if (snap.workId !== work.id || !snap.platform || (snap.contentType && snap.contentType !== contentKind(snap.platform))) continue
      const key = JSON.stringify(snap)
      if (seen.has(key)) continue
      seen.add(key)
      if (!result.has(snap.platform)) result.set(snap.platform, [])
      result.get(snap.platform).push(snap)
    }
    for (const rows of result.values()) {
      rows.reverse().sort((a, b) => (parseTime(b.capturedAt) || 0) - (parseTime(a.capturedAt) || 0))
    }
    return result
  }, [catalog.snapshots, work, enabled, live, parseTime])
  const ids = [...histories.keys()]
  const selected = [chosen, preferred].find(id => histories.has(id)) ?? ids.find(id => histories.get(id).length) ?? ids[0]
  return { ids, selected, select, rows: histories.get(selected) ?? [] }
}

function WorkCollection({ work, data, request, refresh }) {
  const { platform, live, when, platformShortNames } = useDesk()
  const { ids, selected, select, rows } = data
  const album = selected === 'stickers'
  const { state, pending, error, readError, update } = useTrafficSync(request, refresh, album ? '/api/sticker-traffic' : undefined)
  const channel = work.channels[selected]
  const task = state?.task
  const ownTask = task?.mode === 'works' && task.platform === selected && task.workIds?.length === 1 && task.workIds[0] === work.id
  const busy = !state || !!readError || state.busyElsewhere || ['running', 'awaiting_login'].includes(state.status)
  const canCollect = live.has(channel?.status)
  const collecting = pending || (ownTask && task.status === 'running')
  const account = channel?.account || rows[0]?.account
  const label = platform(selected)?.name || selected
  const multiple = ids.length > 1
  return <section className="work-review-collection" aria-label="本作品数据采集">
    {multiple && <fieldset className="material-picker" aria-label="本作品采集平台">
      {ids.map(id => <label key={id}>
        <input type="radio" name="data-platform" value={id} checked={id === selected} disabled={pending} onChange={() => select(id)} />
        <Logo id={id} small />{platformShortNames[id] ?? platform(id)?.name ?? id}
      </label>)}
    </fieldset>}
    <div className="snapshot-platform">
      {!multiple && <Logo id={selected} />}
      <div>
        <strong>{multiple && account ? account : label}</strong>
        {!multiple && account && <span>{account}</span>}
        {channel?.publishedAt && <span>{album ? '上架于' : '发布于'} <time>{when(channel.publishedAt)}</time></span>}
      </div>
    </div>
    {canCollect && <Action className="btn btn-sm snapshot-collect" aria-label={collecting ? '采集中…' : '采集本作品数据'}
      disabled={pending || busy} onClick={() => void update({ action: 'start', mode: 'works', platform: selected, workIds: [work.id] })}>
      <DetailIcon name="sync" />{collecting ? '采集中…' : '采集数据'}
    </Action>}
    {state?.busyElsewhere && <span className="work-sub" role="status">{album ? '自媒体' : '微信表情'}正在采集</span>}
    {ownTask && task.status === 'awaiting_login' && <Action className="btn btn-soft btn-sm" disabled={pending || !!readError || state.busyElsewhere}
      onClick={() => void update({ action: 'resume', taskId: task.id })}>登录后继续采集</Action>}
    {ownTask && <span className="work-sub" role="status">{({ running: '正在采集本作品', awaiting_login: '等待登录', done: '本轮采集完成', failed: '本轮采集失败', cancelled: '采集已取消' })[task.status] || task.status}</span>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>
}

export function WorkComments({ work, request }) {
  const { catalog, platform } = useDesk()
  const channels = ['douyin', 'douyin__image_set'].filter(id => work.channels?.[id]?.status === 'published')
  const latest = latestSnapshots(catalog.snapshots || []).filter(item => item.workId === work.id)
  if (!channels.length) return <p className="section-empty">暂无已发布的抖音视频或图文</p>
  return channels.map(id => <section key={id} className="work-review-platform">
    <h3><Logo id={id} small />{platform(id)?.name || id}</h3>
    <CommentCollection work={work} request={request} platform={id} snap={latest.find(item => item.platform === id)} />
  </section>)
}

function CommentBody({ item }) {
  const { when } = useDesk()
  const time = typeof item.createdAt === 'number' ? item.createdAt * (item.createdAt < 1e11 ? 1000 : 1) : item.createdAt
  return <>
    <div className="review-comment-byline"><strong>{item.author || '未知用户'}</strong>
      {item.isAuthor && <span className="review-author-role">作品作者</span>}
      {time && <time>{typeof time === 'number' ? new Date(time).toLocaleString('zh-CN') : when(time)}</time>}
    </div>
    <p className="review-comment-text">{item.text}</p>
  </>
}

function CommentCollection({ work, request, platform, snap }) {
  const { when } = useDesk()
  const [cache, setCache] = useState(null)
  const [pending, setPending] = useState(true)
  const [error, setError] = useState('')
  const active = useRef(null)
  const load = React.useCallback(async (action, commentId) => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending(true); setError('')
    try {
      const target = { workId: work.id, platform }
      const data = action === 'cache'
        ? await request(`/api/work-comments?${new URLSearchParams(target)}`, undefined, controller.signal)
        : await request('/api/work-comments', { ...target, action, commentId }, controller.signal)
      if (controller.signal.aborted) return
      setCache(data)
      if (['busy', 'error', 'unavailable'].includes(data.status)) setError(data.message || '评论读取失败。')
    } catch (error) { if (!controller.signal.aborted) setError(error.message) }
    finally { if (active.current === controller) { active.current = null; setPending(false) } }
  }, [work.id, request, platform])
  useEffect(() => {
    void load('cache')
    return () => { active.current?.abort(); active.current = null }
  }, [load])
  const items = cache?.items || []
  return <div className="review-comments">
    <div className="review-comment-actions">
      <Action className="btn btn-soft btn-sm" disabled={pending} onClick={() => load('refresh')}>{pending ? '评论读取中…' : '刷新评论'}</Action>
      {snap && <span className="work-sub">平台评论数 {metricText(snap, '评论数')}</span>}
      {cache && <span className="work-sub">已缓存 {items.length} 条主评 · {items.reduce((sum, item) => sum + (item.replies?.length || 0), 0)} 条回复</span>}
      {cache?.updatedAt && <time className="work-sub">{when(cache.updatedAt)}</time>}
      {/^https?:\/\//i.test(cache?.url) && <a className="asset-link" href={cache.url} target="_blank" rel="noopener noreferrer">公开页 ↗</a>}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {items.length > 0 ? <ul className="review-comment-list">{items.map(item => {
      const replies = item.replies || []
      const count = Math.max(item.replyCount || 0, replies.length)
      const more = item.canLoadReplies && (item.hasMoreReplies ?? count > replies.length)
      return <li key={item.id}><CommentBody item={item} />
        {replies.length || more ? <details className="review-replies">
          <summary>回复（{count}）</summary>
          <ul>{replies.map(reply => <li key={reply.id}><CommentBody item={reply} /></li>)}</ul>
          {more && <Action disabled={pending} onClick={() => load('replies', item.id)}>{replies.length ? '更多回复' : '读取回复'}</Action>}
        </details> : count > 0 && <span className="work-sub">{count} 条回复</span>}
      </li>
    })}</ul> : !pending && !error && <p className="work-sub">{cache?.status === 'empty' ? '暂无评论' : '暂无缓存评论'}</p>}
    {cache?.hasMore && <Action className="btn btn-soft btn-sm review-more" disabled={pending} onClick={() => load('more')}>加载更多主评</Action>}
  </div>
}

function MetricIcon({ name }) {
  const icon = /阅读|观看|播放|曝光/.test(name) ? 'eye' : /赞/.test(name) ? 'like' : /分享|转发/.test(name) ? 'share'
    : /推荐|收藏/.test(name) ? 'star' : /留言|评论|弹幕/.test(name) ? 'comment' : /划线/.test(name) ? 'pen' : 'bars'
  return <DetailIcon name={icon} />
}

function MetricValue({ row, name }) {
  const unit = typeof row.metrics?.[name] === 'number' ? metricUnit(row, name) : ''
  const text = metricText(row, name)
  return unit ? <>{text.slice(0, -unit.length)}<em>{unit}</em></> : text
}

function compareMetrics(current, previous, parseTime) {
  // Keep each observation visible even when the pair cannot establish a change.
  const comparable = previous && parseTime(current.capturedAt) > parseTime(previous.capturedAt) &&
    ['account', 'accountId', 'platformAccountId', 'platformWorkId', 'window'].every(key => current[key] === previous[key])
  const names = new Set([...Object.keys(current.metrics ?? {}), ...Object.keys(previous?.metrics ?? {})])
  return [...names].map(name => ({ name, change: comparable ? metricDelta(current, previous, name) : null }))
}

function Change({ change }) {
  if (!change) return '—'
  return <span className={change.delta > 0 ? 'gain' : change.delta < 0 ? 'loss' : undefined}>{change.text}</span>
}

function Changes({ metrics }) {
  const moved = metrics.filter(item => item.change?.delta)
  const level = metrics.filter(item => item.change?.delta === 0).length
  if (!moved.length && !level) return null
  return <div className="snapshot-changes">
    {!moved.length ? <><DetailIcon name="equal" />{level} 项指标与上次持平</> : <>
      较上次{moved.map(({ name, change }) => <span key={name}>{name} <Change change={change} /></span>)}
      {level > 0 && <span>{level} 项持平</span>}
    </>}
  </div>
}

function Source({ source }) {
  const title = typeof source === 'string' ? source : source?.title || source?.href
  return /^https?:\/\//i.test(source?.href) ? <a className="asset-link" href={source.href} target="_blank" rel="noopener noreferrer">{title}</a> : title
}

function SnapshotGroups({ snap }) {
  const { when } = useDesk()
  return snap.metricGroups?.map((group, index) => <details className="traffic-history" key={index}>
    <summary>{(typeof group.source === 'string' ? group.source : group.source?.title)?.split(/\s+[·•]\s+/).at(-1) || '作品分析指标'}</summary>
    <p className="work-sub">{[when(group.capturedAt || snap.capturedAt), group.account, group.window].filter(Boolean).join(' · ')}
      {group.source && <> · <Source source={group.source} /></>}
    </p>
    <dl className="review-values">{Object.keys(group.metrics ?? {}).map(name =>
      <div key={name}><dt>{name}</dt><dd>{metricText(group, name)}</dd></div>)}</dl>
    <SnapshotGroups snap={group} />
  </details>)
}

function SnapshotTable({ rows }) {
  const { when, shortDate, parseTime } = useDesk()
  const [offset, setOffset] = useState(0)
  const index = Math.min(offset, rows.length - 2)
  const current = rows[index], previous = rows[index + 1]
  const metrics = compareMetrics(current, previous, parseTime)
  const pair = [previous, current]
  const showChange = metrics.some(item => item.change?.delta !== 0)
  return <>
    {rows.length > 2 && <div className="snapshot-pages">
      <Action disabled={index === rows.length - 2} onClick={() => setOffset(index + 1)}><DetailIcon name="left" />更早一组</Action>
      <SelectControl label="选择采集记录" menuClassName="snapshot-choices" value={String(index)}
        choices={rows.slice(0, -1).map((row, i) => [String(i), `第 ${rows.length - i - 1}–${rows.length - i} 次`])}
        onValueChange={value => setOffset(Number(value))} />
      <Action disabled={index === 0} onClick={() => setOffset(index - 1)}>更新一组<DetailIcon name="right" /></Action>
    </div>}
    <table className="snapshot-table" aria-label="采集记录对照">
      <thead><tr><th scope="col">指标</th>
        {pair.map((row, i) => <th scope="col" key={i}>{i ? '本次' : '上次'}<time>{shortDate(row.capturedAt)}</time></th>)}
        {showChange && <th scope="col">变化</th>}</tr></thead>
      <tbody>{metrics.map(({ name, change }) => <tr key={name}>
        <th scope="row"><MetricIcon name={name} />{name}</th>
        <td><MetricValue row={previous} name={name} /></td>
        <td><MetricValue row={current} name={name} /></td>
        {showChange && <td><Change change={change} /></td>}
      </tr>)}</tbody>
    </table>
    <div className="snapshot-sources" aria-live="polite">
      {pair.map((row, i) => <div key={index + '/' + i}>
        <b>{i ? '本次' : '上次'}</b> <time>{when(row.capturedAt)}</time>
        <div>{[row.account, row.window].filter(Boolean).join(' · ')}{row.source && <> <Source source={row.source} /></>}</div>
        <SnapshotGroups snap={row} />
      </div>)}
    </div>
  </>
}

function Snapshot({ rows, channel }) {
  const { shortDate, when, parseTime } = useDesk()
  const [current, previous] = rows
  const [open, setOpen] = useState(false)
  const history = useRef(null)
  React.useLayoutEffect(() => {
    if (open) history.current?.scrollIntoView({ block: 'nearest' })
  }, [open])
  const keys = Object.keys(current.metrics ?? {})
  return <div className="work-snapshot">
    {keys.length > 0 && <dl className="work-metrics">{keys.map(name => <div key={name}>
      <dt><MetricIcon name={name} />{name}</dt><dd><MetricValue row={current} name={name} /></dd>
    </div>)}</dl>}
    <div className="snapshot-meta">
      <Changes metrics={compareMetrics(current, previous, parseTime)} />
      <div>{current.account && channel?.account && current.account !== channel.account && <span>采集账号 {current.account}</span>}
        {current.window && <span>{current.window}</span>}<Source source={current.source} /></div>
    </div>
    <SnapshotGroups snap={current} />
    {previous ? <details className="snapshot-history" ref={history} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><span><DetailIcon name="history" />采集记录 <b>{rows.length}</b></span>
        <span>最近采集 {shortDate(current.capturedAt)}<DetailIcon name="down" /></span></summary>
      {open && <SnapshotTable rows={rows} />}
    </details> : <p className="snapshot-once"><DetailIcon name="history" />采集时间 <time>{when(current.capturedAt)}</time></p>}
  </div>
}

export function WorkData({ work, data, request, refresh }) {
  const { selected, rows } = data
  if (!selected) return <p className="section-empty">{work.channels.stickers ? '专辑尚未上架' : '暂无已发渠道'}</p>
  return <div className="work-data">
    <WorkCollection work={work} data={data} request={request} refresh={refresh} />
    {rows.length ? <Snapshot key={selected + '/' + rows[0].capturedAt} rows={rows} channel={work.channels[selected]} />
      : <p className="section-empty">尚无数据快照</p>}
  </div>
}

export function WorkAnalysis({ reportId, work, request, refresh, instructions, setInstructions, enabled = true }) {
  const { when } = useDesk()
  const advanced = React.useContext(AdvancedBots)
  const [reviews, setReviews] = useState([])
  const [readError, setReadError] = useState('')
  const [writeError, setWriteError] = useState('')
  const [pending, setPending] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [reload, retryRead] = useState(0)
  const attempt = useRef(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => {
    const controller = new AbortController()
    request(`${endpoint}?workId=${encodeURIComponent(work.id)}`, undefined, controller.signal).then(result => {
      if (!Array.isArray(result.reviews)) throw new Error('未取得有效的复盘记录。')
      if (!controller.signal.aborted) { setReviews(result.reviews.filter(item => item.workId === work.id)); setReadError(''); setLoaded(true) }
    }).catch(error => { if (!controller.signal.aborted) setReadError(error.message) })
    return () => controller.abort()
  }, [work.id, request, reload])
  const selectedReport = useRef(null)
  useEffect(() => {
    if (loaded && reportId) selectedReport.current?.scrollIntoView({ block: 'start' })
  }, [loaded, reportId])
  const running = reviews.find(item => activeStatus(item.status))
  function merge(review) {
    if (!review || review.workId !== work.id) return
    setReviews(current => [review, ...current.filter(item => item.id !== review.id)]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))))
  }
  useEffect(() => {
    if (!running?.id) return
    const stream = new EventSource(`${endpoint}/${encodeURIComponent(running.id)}/stream`)
    stream.onmessage = event => {
      const { review } = JSON.parse(event.data)
      merge(review)
      if (review && !activeStatus(review.status)) { stream.close(); void refresh({ quiet: true }) }
    }
    stream.onerror = () => {
      // A reconnect starts with the persisted task, including a completed report.
      if (stream.readyState === EventSource.CLOSED) retryRead(value => value + 1)
    }
    return () => stream.close()
  }, [running?.id])
  async function start(event) {
    event.preventDefault()
    if (pending || running || !loaded || !enabled) return
    setPending(true); setWriteError('')
    if (!attempt.current) attempt.current = crypto.randomUUID()
    try {
      const result = await request(endpoint, { workId: work.id, instructions: instructions.trim(), requestId: attempt.current })
      if (mounted.current) { merge(result.review); attempt.current = null; void refresh({ quiet: true }) }
    } catch (error) { if (mounted.current) setWriteError(error.message) }
    finally { if (mounted.current) setPending(false) }
  }
  return <div className="work-review-analysis">
    {!advanced && loaded && !readError && !reviews.length && <p className="section-empty">暂无复盘记录</p>}
    {(advanced || running) && <div className="row-actions"><Action className="btn btn-soft btn-sm" data-review-chat={work.id}>进入复盘会话</Action></div>}
    {advanced && <form className="work-review-form" onSubmit={start}>
      <label htmlFor="work-review-instructions">复盘重点<textarea id="work-review-instructions" rows={2} maxLength={2000}
        value={instructions} onChange={event => { setInstructions(event.target.value); attempt.current = null }} disabled={pending || Boolean(running)} /></label>
      <button type="submit" className="btn btn-primary" disabled={pending || Boolean(running) || !loaded || !enabled}>
        {pending ? '提交中…' : running ? '分析中…' : reviews.some(item => item.status === 'done') ? '重新复盘' : '开始复盘'}
      </button>
      {!enabled && <p className="work-sub" role="status">复盘 Bot 已停止</p>}
      {writeError && <p className="form-error" role="alert">{writeError}</p>}
    </form>}
    {readError && <div><p className="form-error" role="alert">{readError}</p><Action className="btn btn-pill btn-sm" onClick={() => retryRead(value => value + 1)}>重新读取</Action></div>}
    {!loaded && !readError && <InlineSkeleton label="正在读取复盘记录…" rows={2} card />}
    {loaded && reportId && !reviews.some(review => review.id === reportId) && <p className="form-error" role="alert">未找到该作品的指定复盘报告。</p>}
    <div className="work-review-reports" aria-label="本作品复盘记录">
      {reviews.map(review => <article key={review.id} ref={review.id === reportId ? selectedReport : null} aria-current={review.id === reportId || undefined} className="work-review-report" data-status={review.status}>
        <header><BotAvatar id="local-review" size={24} /><strong>{statusLabel[review.status] || review.status}</strong><time>{when(review.createdAt)}</time></header>
        {review.instructions && <p className="work-review-question">复盘重点：{review.instructions}</p>}
        {activeStatus(review.status) && <div role="status" className="work-review-draft">{review.draft || '正在读取本作品的数据并分析…'}</div>}
        {review.status === 'done' && review.report && <ResultContent text={review.report} />}
        {failureText(review.error) && <p className="form-error" role="alert">{failureText(review.error)}</p>}
        {review.usage?.totalTokens > 0 && <p className="work-sub">本次用量 {review.usage.totalTokens} tokens</p>}
        {review.packet && <details className="work-review-evidence"><summary>本次分析依据</summary>
          <FrozenEvidence packet={review.packet} />
        </details>}
      </article>)}
    </div>
  </div>
}

function FrozenEvidence({ packet }) {
  // The backend owns the frozen schema. Keep evidence scoped to this work and its sources.
  const { platform, when } = useDesk()
  const observations = (packet.platforms || []).flatMap(item =>
    (item.observations || []).map(snap => ({ ...snap, platform: item.id, platformLabel: item.name })))
  const comments = packet.comments

  return <div className="work-review-frozen">
    {packet.capturedAt && <p className="work-sub">保存时间：{when(packet.capturedAt)}</p>}
    <p className="work-sub">{packet.summary?.platformCount ?? 0} 个平台 · {packet.summary?.observationCount ?? 0} 条快照</p>
    {(packet.platforms || []).map(item => <p className="work-sub" key={item.id}>
      {item.name || platform(item.id)?.name || item.id}：{item.coverage?.includedObservations ?? item.observations?.length ?? 0} 条快照
      {item.coverage?.omittedObservations > 0 ? `，另有 ${item.coverage.omittedObservations} 条未纳入` : ''}
      {item.coverage?.attributionConflicts > 0 ? '，存在账号或作品归属冲突' : ''}
    </p>)}
    {(comments?.channels ?? [comments]).map(item => <p key={item?.platform ?? 'comments'} className="work-sub">{item?.platform && platform(item.platform)?.name}评论：{item?.status === 'cached' ? `${item.includedComments ?? item.items?.length ?? 0} 条缓存记录` : item?.status === 'unverified_cache' ? '缓存归属尚未核实，本次未采用' : '未取得可用缓存'}</p>)}
    {observations.map((snap, index) => <section key={index}>
      <strong>{snap.platformLabel || platform(snap.platform)?.name || snap.platform} · {snap.account || '账号未记录'}</strong>
      <p className="work-sub">{snap.capturedAt}{snap.window ? ` · ${snap.window}` : ''}</p>
      <dl className="review-values">{Object.keys(snap.metrics || {}).map(name => <div key={name}><dt>{name}</dt><dd>{metricText(snap, name)}</dd></div>)}</dl>
      {snap.source && <p className="work-sub">来源：{typeof snap.source === 'string' ? snap.source : snap.source.title || snap.source.href}</p>}
    </section>)}
    {!observations.length && <p className="work-sub">本次提交时尚无可用指标快照。</p>}
  </div>
}

