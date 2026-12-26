import React, { useEffect, useRef, useState } from 'react'
import { contentKind } from '../content-key.mjs'
import { AdvancedBots, Logo, latestSnapshots, useDesk } from './shared'
import { Action, SelectControl } from './FormControls'
import { InlineSkeleton } from './LoadingSkeleton'
import ResultContent from './ResultContent'
import BotAvatar from './BotAvatar'
import { metricChange, metricText, useTrafficSync } from './TrafficSync'

const endpoint = '/api/agent/work-reviews'
const activeStatus = status => ['queued', 'running'].includes(status)
const statusLabel = { queued: '排队中', running: '分析中', done: '已完成', failed: '分析失败', cancelled: '已取消' }
const failureText = error => typeof error === 'string' ? error : error?.detail || error?.message || ''

function WorkCollection({ work, request, refresh }) {
  const { platform, live } = useDesk()
  const { state, pending, error, update } = useTrafficSync(request, refresh)
  const channels = Object.entries(work.channels || {}).filter(([, channel]) => live.has(channel.status))
  const [chosen, setChosen] = useState(channels[0]?.[0] || '')
  const selected = channels.some(([id]) => id === chosen) ? chosen : channels[0]?.[0] || ''
  const task = state?.task
  const ownTask = task?.mode === 'works' && task.platform === selected && task.workIds?.length === 1 && task.workIds[0] === work.id
  const busy = ['running', 'awaiting_login'].includes(state?.status)
  return <section className="work-review-collection" aria-label="本作品数据采集">
    <SelectControl label="本作品采集平台" value={selected} onValueChange={setChosen} disabled={!channels.length || pending || busy}
      choices={channels.map(([id]) => [id, platform(id)?.name || id])} emptyLabel="暂无已发渠道" />
    <Action className="btn btn-soft btn-sm" disabled={!selected || pending || busy}
      onClick={() => void update({ action: 'start', mode: 'works', platform: selected, workIds: [work.id] })}>
      {pending || (ownTask && task.status === 'running') ? '采集中…' : '采集本作品数据'}
    </Action>
    {ownTask && task.status === 'awaiting_login' && <Action className="btn btn-soft btn-sm" disabled={pending}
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

function Snapshot({ snap, previous }) {
  const { when } = useDesk()
  const source = snap.source
  const title = typeof source === 'string' ? source : source?.title || source?.href
  return <div className="work-snapshot">
    <p className="work-sub">{[`采集 ${when(snap.capturedAt)}`, snap.account, snap.window].filter(Boolean).join(' · ')}
      {title && <> · {/^https?:\/\//i.test(source.href) ? <a className="asset-link" href={source.href} target="_blank" rel="noopener noreferrer">{title}</a> : title}</>}
    </p>
    <dl className="review-values">{Object.keys(snap.metrics || {}).map(name => {
      const change = previous?.metrics && previous.account === snap.account && previous.window === snap.window &&
        previous.platformWorkId === snap.platformWorkId && previous.capturedAt !== snap.capturedAt && metricChange(snap, previous, name)
      return <div key={name}><dt>{name}</dt><dd>{metricText(snap, name)}{change && <small>{change}</small>}</dd></div>
    })}</dl>
    {snap.metricGroups?.map((group, index) => <details className="traffic-history" key={index}>
      <summary>{(typeof group.source === 'string' ? group.source : group.source?.title) || '作品分析指标'}</summary>
      <Snapshot snap={{ ...group, source: null, capturedAt: group.capturedAt || snap.capturedAt }} />
    </details>)}
  </div>
}

export function WorkData({ work, request, refresh }) {
  const { catalog, platform, when, parseTime, live } = useDesk()
  const histories = new Map(Object.entries(work.channels || {}).filter(([, channel]) => live.has(channel.status)).map(([id]) => [id, []]))
  const seen = new Set()
  for (const snap of catalog.snapshots || []) {
    if (snap.workId !== work.id || !snap.platform || (snap.contentType && snap.contentType !== contentKind(snap.platform))) continue
    const key = JSON.stringify(snap)
    if (seen.has(key)) continue
    seen.add(key)
    if (!histories.has(snap.platform)) histories.set(snap.platform, [])
    histories.get(snap.platform).push(snap)
  }
  return <>
    <WorkCollection work={work} request={request} refresh={refresh} />
    {[...histories].map(([id, snapshots]) => {
      const channel = work.channels?.[id]
      const [current, ...history] = snapshots.reverse().sort((a, b) => (parseTime(b.capturedAt) || 0) - (parseTime(a.capturedAt) || 0))
      return <section key={id} className="work-review-platform">
        <h3><Logo id={id} small />{platform(id)?.name || id}</h3>
        {channel?.publishedAt && <p className="work-sub">{[channel.account, `发布 ${when(channel.publishedAt)}`].filter(Boolean).join(' · ')}</p>}
        {current ? <Snapshot snap={current} previous={history[0]} /> : <p className="work-sub">尚无数据快照</p>}
        {history.length > 0 && <details className="traffic-history"><summary>以往采集（{history.length}）</summary>
          {history.map((snap, index) => <Snapshot key={`${snap.capturedAt}/${index}`} snap={snap} previous={history[index + 1]} />)}
        </details>}
      </section>
    })}
  </>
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

