import React from 'react'
import { analysisMetrics, platformMetrics } from '../traffic-metrics.mjs'
import { Logo, latestSnapshots, useDesk } from './shared'
import { Action, FilterSelect, MiniCover, PageHead, WorkCardHeading, groupByWork } from './ViewParts'
import TrafficSync, { metricChange, metricText } from './TrafficSync'

const interactionNames = new Set([
  '点赞数', '评论数', '收藏数', '分享数', '推荐数', '点赞人数', '推荐人数', '分享人数', '留言条数', '划线人数',
  '投币数', '弹幕数', '点赞比', '喜欢总量', '赞同总数', '评论总量', '收藏总量', '转发总数', '分享总量', '累计下载',
])
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

const week = 7 * 24 * 60 * 60 * 1000
const headlineMetrics = ['播放次数', '播放量', '播放总量', '观看次数', '观看数', '阅读人数', '阅读量', '累计发送', '累计下载']
const releaseClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const pairKey = ({ platform, workId }) => `${platform}/${workId}`

function reviewRows(catalog, live, parseTime) {
  const byWork = new Map(catalog.works.map(work => [work.id, work]))
  const rows = new Map()
  function add(workId, platform, snap) {
    const work = byWork.get(workId)
    const channel = work?.channels[platform]
    const publishedAt = channel?.publishedAt?.trim()
    const row = { workId, work, platform, snap, publishedAt, time: parseTime(publishedAt) }
    rows.set(pairKey(row), row)
  }
  for (const work of catalog.works) {
    for (const [platform, channel] of Object.entries(work.channels)) {
      if (live.has(channel.status)) add(work.id, platform)
    }
  }
  for (const snap of latestSnapshots(catalog.snapshots)) add(snap.workId, snap.platform, snap)
  // Account inventory reads only the work list. Keep the latest separate analysis observation dated.
  for (const snap of latestSnapshots(catalog.snapshots.filter(item =>
    item.metricGroups?.length && rows.get(pairKey(item))?.snap?.account === item.account))) {
    rows.get(pairKey(snap)).analysis = snap
  }
  const timeOrLast = row => Number.isFinite(row.time) ? row.time : -Infinity
  return [...rows.values()].sort((a, b) => timeOrLast(b) - timeOrLast(a) || a.workId.localeCompare(b.workId))
}

function releaseText(row) {
  const label = row.platform === 'stickers' ? '上架' : '发布'
  if (!Number.isFinite(row.time)) return `${label}时间未知`
  return `${label} ${row.publishedAt.length === 10 ? row.publishedAt : releaseClock.format(row.time)}`
}

function WorkCell({ row, children }) {
  const { episodeLabel } = useDesk()
  const { work, workId } = row
  return <div className="work-cell">
    <MiniCover work={work} fallback={work?.episode ?? '作'} />
    <div><Action className="work-title-btn" data-work={workId}>{work?.title ?? workId}</Action>
      <div className="work-sub">{[work?.series, episodeLabel(work?.episode)].filter(Boolean).join(' · ')}</div>
      {children}
    </div>
  </div>
}

const detailReasons = {
  low_sample: '样本不足', detail_identity_unverified: '详情页身份未能核实',
  detail_time_limit: '本轮详情读取已到时限', detail_unavailable: '详情页暂无可核对的数据',
}

function MetricList({ observation, names = Object.keys(observation.metrics), previous }) {
  return <dl className="review-values">{names.map(name => {
    const change = previous && metricChange(observation, previous, name)
    return <div key={name}><dt>{name}</dt><dd>{metricText(observation, name)}{change && <small>{change}</small>}</dd></div>
  })}</dl>
}

function MetricGroups({ snap }) {
  const { when } = useDesk()
  return snap.metricGroups.map((group, index) => <section className="review-metric-section" key={`${group.source}/${index}`}>
    <h3>{group.source?.split(' · ').at(-1) || '详情指标'}</h3>
    <p>详情采集于 {when(group.capturedAt ?? snap.capturedAt)}</p>
    <p>{group.window || '统计窗口未标注'}{group.reason && ` · ${detailReasons[group.reason] ?? group.reason}`}</p>
    <MetricList observation={group} />
  </section>)
}

function Sources({ snap, analysis }) {
  const sources = new Map()
  for (const source of [snap?.source, analysis?.source, ...(analysis?.metricGroups ?? []).map(group => group.source)]) {
    if (!source) continue
    const title = typeof source === 'string' ? source : source.title || source.href
    if (title) sources.set(`${title}/${source.href ?? ''}`, { title, href: source.href })
  }
  return sources.size > 0 && <details className="traffic-history review-sources"><summary>数据来源</summary>
    <ul>{[...sources].map(([key, { title, href }]) => <li key={key}>{href
      ? <a className="asset-link" href={href} target="_blank" rel="noopener noreferrer">{title}</a> : title}</li>)}</ul>
  </details>
}

function AnalysisButton({ row, onAnalyze }) {
  const { platform } = useDesk()
  return <Action className="btn btn-soft btn-sm review-analyze" aria-haspopup="dialog"
    aria-label={`${row.work?.title ?? row.workId} · ${platform(row.platform)?.name ?? row.platform} · 分析`}
    onClick={event => onAnalyze(row, event.currentTarget)}>分析</Action>
}

function CommentCount({ row, onAnalyze, compact }) {
  const count = row.snap ? metricText(row.snap, '评论数') : '—'
  return <Action className="review-comment-count" aria-haspopup="dialog"
    aria-label={`${row.work?.title ?? row.workId} · 抖音评论 ${count} · 查看评论`}
    onClick={event => onAnalyze(row, event.currentTarget, 'comments')}>{compact && '评 '}{count}</Action>
}

function CommentBody({ item }) {
  const { when } = useDesk()
  const timestamp = typeof item.createdAt === 'number'
    ? item.createdAt * (Math.abs(item.createdAt) < 1e11 ? 1000 : 1) : NaN
  const createdAt = Number.isFinite(new Date(timestamp).getTime()) ? releaseClock.format(timestamp) :
    typeof item.createdAt === 'string' ? when(item.createdAt) : ''
  return <>
    <div className="review-comment-byline"><strong>{item.author || '未知用户'}</strong>
      {item.isAuthor && <span className="review-author-role">作品作者</span>}
      {createdAt && <time>{/刚刚|今天|昨天|前天|前$/.test(createdAt) ? `读取时显示「${createdAt}」` : createdAt}</time>}
    </div>
    <p className="review-comment-text">{item.text}</p>
  </>
}

function CommentThread({ item, busy, load }) {
  const [expanded, setExpanded] = React.useState(false)
  const replies = item.replies ?? []
  const count = Math.max(item.replyCount || 0, replies.length)
  const loadable = item.canLoadReplies && (item.hasMoreReplies ?? count > replies.length)
  function toggle() {
    setExpanded(!expanded)
    if (!expanded && !replies.length && loadable && !busy) load('replies', item.id)
  }
  return <li><CommentBody item={item} />
    {(replies.length > 0 || loadable) && <Action className="text-button review-reply-toggle" aria-expanded={expanded} onClick={toggle}>
      {expanded ? '收起回复' : '展开回复'}{count > 0 && `（${count}）`}
    </Action>}
    {count > 0 && !replies.length && !loadable && <p className="review-meta">{count} 条回复 · 暂无可读取的正文</p>}
    {expanded && (replies.length > 0 || loadable) && <div className="review-replies">
      {replies.length > 0 ? <ul>{replies.map(reply => <li key={reply.id}><CommentBody item={reply} /></li>)}</ul> :
        <p className="review-meta">暂无已缓存的回复正文</p>}
      {(loadable || replies.length > 0) && <Action className="text-button" aria-disabled={busy || !loadable}
        onClick={() => loadable && !busy && load('replies', item.id)}>
        {loadable ? replies.length ? '更多回复' : '读取回复' : '已显示缓存回复'}
      </Action>}
    </div>}
  </li>
}

const commentStates = {
  idle: '待同步', ready: '已就绪', unavailable: '暂不可用', busy: '同步中', error: '同步失败',
  cached: '已缓存', ok: '已同步', empty: '已确认无评论',
}
const commentOperations = { cache: '正在读取缓存', refresh: '正在刷新评论', more: '正在加载主评', replies: '正在读取回复' }

function WorkComments({ row }) {
  const { when } = useDesk()
  const [data, setData] = React.useState(null)
  const [pending, setPending] = React.useState('cache')
  const [error, setError] = React.useState('')
  const active = React.useRef(null)
  const { workId, platform } = row
  const load = React.useCallback(async (action = 'cache', commentId) => {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending(action)
    setError('')
    async function read(operation) {
      const readCache = operation === 'cache'
      const endpoint = readCache ? `/api/work-comments?${new URLSearchParams({ workId, platform })}` : '/api/work-comments'
      const response = await fetch(endpoint, readCache ? { cache: 'no-store', signal: controller.signal } : {
        method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workId, platform, action: operation, commentId }),
      })
      const result = await response.json().catch(() => null)
      if (controller.signal.aborted) return
      if (!response.ok) {
        setData(previous => ({ ...previous, ...result, status: result?.status || 'error', url: result?.url || '' }))
        throw new Error(result?.message || result?.error || `读取评论失败（HTTP ${response.status}）`)
      }
      if (!Array.isArray(result?.items)) throw new Error('返回的评论数据格式有误。')
      setData(result)
      return result
    }
    try {
      const result = await read(action)
      if (action === 'cache' && result?.status === 'idle' && !controller.signal.aborted) {
        setPending('refresh')
        await read('refresh')
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err.message || '读取评论失败')
    } finally {
      if (active.current === controller) {
        active.current = null
        setPending('')
      }
    }
  }, [workId, platform])
  React.useEffect(() => {
    load()
    return () => { active.current?.abort(); active.current = null }
  }, [load])
  const items = data?.items ?? []
  const replies = items.reduce((sum, item) => sum + (item.replies?.length ?? 0), 0)
  const url = /^https?:\/\//i.test(data?.url) ? data.url : ''
  const source = typeof data?.source === 'string' ? data.source : data?.source?.title || data?.source?.href
  return <section className="review-comments" aria-label="作品评论">
    <dl className="review-comment-stats">
      <div><dt>平台快照评论数</dt><dd>{row.snap ? metricText(row.snap, '评论数') : '—'}</dd>
        <small>采集于 {when(row.snap?.capturedAt)}</small></div>
      <div><dt>已缓存正文</dt><dd>{data ? items.length + replies : '—'}</dd>
        {data && <small>主评 {items.length} 条 · 回复 {replies} 条</small>}</div>
    </dl>
    <div className="review-comment-sync">
      <p>同步状态 · {commentStates[data?.status] ?? (data?.status || '暂无记录')}</p>
      <p>来源 · {source || '—'}</p><p>更新时间 · {Number.isFinite(Date.parse(data?.updatedAt)) ? releaseClock.format(Date.parse(data.updatedAt)) : '—'}</p>
      <div role="status">{pending ? commentOperations[pending] : error || data?.message}</div>
    </div>
    <div className="review-comment-actions">
      <Action className="btn btn-soft btn-sm" aria-disabled={!!pending} onClick={() => load('refresh')}>刷新评论</Action>
      {url && <a className="asset-link" href={url} target="_blank" rel="noopener noreferrer">打开抖音作品 ↗</a>}
    </div>
    {items.length > 0 ? <ul className="review-comment-list">{items.map(item =>
      <CommentThread key={item.id} item={item} busy={!!pending} load={load} />)}</ul> :
      data && <p className="review-meta">暂无已缓存的主评正文</p>}
    {(data?.hasMore || items.length > 0) && <Action className="btn btn-soft btn-sm review-more" aria-disabled={!!pending || !data.hasMore}
      onClick={() => data.hasMore && load('more')}>{data.hasMore ? '加载更多主评' : '已显示缓存主评'}</Action>}
  </section>
}

function AnalysisDialog({ row, initialView, onClose }) {
  const { platform, when } = useDesk()
  const dialog = React.useRef(null)
  const [view, setView] = React.useState(initialView)
  const [visitedComments, setVisitedComments] = React.useState(initialView === 'comments')
  React.useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal()
    dialog.current.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true })
  }, [])
  const { snap, analysis } = row
  const names = new Set([...(platformMetrics[row.platform] ?? []), ...Object.keys(snap?.metrics ?? {})])
  return <dialog ref={dialog} className="review-drawer" aria-labelledby="review-analysis-title" onClose={onClose}>
    <header className="dialog-header">
      <div><div className="plat-cell"><Logo id={row.platform} small />{platform(row.platform)?.name ?? row.platform}</div>
        <h2 id="review-analysis-title">{row.work?.title ?? row.workId}</h2><small>{releaseText(row)}</small></div>
      <Action className="btn btn-pill" onClick={() => dialog.current.close()}>关闭</Action>
    </header>
    {row.platform === 'douyin' && <div className="review-drawer-switch" role="group" aria-label="分析视图">
      <Action className="filter-pill" aria-pressed={view === 'metrics'} onClick={() => setView('metrics')}>指标</Action>
      <Action className="filter-pill" aria-pressed={view === 'comments'} onClick={() => {
        setVisitedComments(true)
        setView('comments')
      }}>评论</Action>
    </div>}
    {visitedComments && <div className="dialog-body" hidden={view !== 'comments'}><WorkComments row={row} /></div>}
    <div className="dialog-body" hidden={view !== 'metrics'}>
      <section className="review-metric-section"><h3>流量与互动</h3>
        {snap ? <><p>基础采集于 {when(snap.capturedAt)}{snap.window && ` · ${snap.window}`}</p>
          <MetricList observation={snap} names={[...names]} /></> : <p>待采集</p>}
      </section>
      {analysis ? <MetricGroups snap={analysis} /> : snap && analysisMetrics[row.platform] && <p className="review-meta">暂无详情快照</p>}
      <Sources snap={snap} analysis={analysis} />
    </div>
  </dialog>
}

function PlatformRow({ row, onAnalyze }) {
  const { platform } = useDesk()
  const { snap } = row
  const names = Object.keys(snap?.metrics ?? {})
  const primary = headlineMetrics.find(name => names.includes(name)) ?? platformMetrics[row.platform]?.[0] ?? names[0]
  const interactions = names.filter(name => name !== primary && interactionNames.has(name))
  return <li className="review-site-row">
    <div><div className="plat-cell"><Logo id={row.platform} small />{platform(row.platform)?.name ?? row.platform}</div>
      <div className="review-meta">{releaseText(row)}</div></div>
    <div className="review-measure">{snap && primary ? <><strong>{metricText(snap, primary)}</strong> {primary}</> : snap ? '—' : '待采集'}</div>
    <div className="review-interactions">{interactions.map(name => row.platform === 'douyin' && name === '评论数'
      ? <CommentCount key={name} row={row} onAnalyze={onAnalyze} compact />
      : <span key={name}>{name} {metricText(snap, name)}</span>)}
      {row.platform === 'douyin' && !interactions.includes('评论数') && <CommentCount row={row} onAnalyze={onAnalyze} compact />}
    </div>
    <AnalysisButton row={row} onAnalyze={onAnalyze} />
  </li>
}

function WorkOverview({ groups, onAnalyze }) {
  return <section className="panel table-panel review-overview">
    <div className="table-head-pad"><h3>作品表现</h3><span className="note">{groups.size} 件作品 · 最近一次采集</span></div>
    {[...groups].map(([workId, rows]) => <article className="review-work" key={workId}>
      <WorkCell row={rows[0]} />
      <ul>{rows.map(row => <PlatformRow key={row.platform} row={row} onAnalyze={onAnalyze} />)}</ul>
    </article>)}
  </section>
}

function ReviewMatrix({ platformId, rows, onAnalyze }) {
  const { shortDate, platform } = useDesk()
  const names = [...new Set([...(platformMetrics[platformId] ?? []), ...rows.flatMap(row => Object.keys(row.snap?.metrics ?? {}))])]
  return <section className="panel table-panel review-sheet">
    <div className="table-head-pad"><h3 id="review-sheet-title">{platform(platformId)?.name ?? platformId}作品指标</h3><span className="note">最近一次采集</span></div>
    <div className="table-wrap" role="region" aria-labelledby="review-sheet-title" tabIndex={0}><table aria-labelledby="review-sheet-title">
      <thead><tr><th scope="col">期数与标题</th>{names.map(name => <th scope="col" key={name} className="num-col">{name}</th>)}<th scope="col">分析</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.workId}>
        <td><WorkCell row={row}><div className="work-sub">{releaseText(row)} · {row.snap ? `采集于 ${shortDate(row.snap.capturedAt)}` : '待采集'}</div></WorkCell></td>
        {names.map(name => <td key={name} className="num-col">{platformId === 'douyin' && name === '评论数'
          ? <CommentCount row={row} onAnalyze={onAnalyze} /> : row.snap ? metricText(row.snap, name) : '—'}</td>)}
        <td><AnalysisButton row={row} onAnalyze={onAnalyze} /></td>
      </tr>)}</tbody>
    </table></div>
  </section>
}

function Snapshot({ snap, previous, work }) {
  const { platform, parseTime, when } = useDesk()
  const publishedAt = work?.channels[snap.platform]?.publishedAt
  const age = publishedAt?.length > 10 && snap.capturedAt?.length > 10 ? parseTime(snap.capturedAt) - parseTime(publishedAt) : NaN
  const ageText = Number.isFinite(age) && age >= 0
    ? (age < 3_600_000 ? `发布后约 ${Math.round(age / 60_000)} 分钟采集` : `发布后约 ${(age / 3_600_000).toFixed(1)} 小时采集`)
    : ''
  return <div className="review-plat-block">
    <div className="review-head">
      <div className="plat-cell"><Logo id={snap.platform} small /><span>{platform(snap.platform)?.name ?? snap.platform}</span></div>
      <time>{when(snap.capturedAt)}{ageText && ` · ${ageText}`}</time>
    </div>
    <MetricList observation={snap} previous={previous} />
    {!!snap.metricGroups?.length && <details className="traffic-history"><summary>作品分析指标</summary><MetricGroups snap={snap} /></details>}
    <Sources snap={snap} analysis={snap} />
  </div>
}

function WorkHistory({ workId, snapshots }) {
  const { workById, platform } = useDesk()
  const platforms = [...new Set(snapshots.map(s => s.platform))]
  const work = workById(workId)
  return <article className="review-work-card">
    <WorkCardHeading workId={workId}>{platforms.length} 个平台 · {snapshots.length} 次采集</WorkCardHeading>
    {platforms.map(id => {
      const [current, ...history] = snapshots.filter(s => s.platform === id)
      return <div key={id}>
        <Snapshot snap={current} previous={history[0]} work={work} />
        {history.length > 0 && <details className="traffic-history"><summary>{platform(id)?.name} · 以往采集（{history.length}）</summary>
          {history.map((snap, index) => <Snapshot key={snap.id ?? `${snap.capturedAt}/${index}`} snap={snap} work={work} />)}
        </details>}
      </div>
    })}
  </article>
}

function ScopedTotals({ rows }) {
  const totals = []
  for (const [id, metric, label] of [['xhs', '观看数', '小红书观看'], ['channels', '播放次数', '视频号播放'],
    ['stickers', '累计发送', '表情包发送'], ['stickers', '累计下载', '表情包下载']]) {
    const items = rows.filter(row => row.platform === id)
    if (!items.length) continue
    const known = items.filter(row => Number.isFinite(row.snap?.metrics[metric]))
    const approx = known.some(row => row.snap.approximateMetrics?.includes(metric))
    const sum = known.reduce((total, row) => total + row.snap.metrics[metric], 0)
    totals.push(`${label} ${known.length ? (approx ? '约 ' : '') + number.format(sum) : '—'}（${known.length}/${items.length} 件有数值）`)
  }
  return totals.length ? <p className="work-sub">当前范围已知数值合计 · {totals.join(' · ')}</p> : null
}

function CollectionTools({ request, refresh }) {
  const [open, setOpen] = React.useState(false)
  return <section className="panel review-tools" data-expanded={open}>
    <Action className="text-button" aria-expanded={open} aria-controls="review-collection" onClick={() => setOpen(!open)}>
      {open ? '收起采集工具' : '展开采集工具'}
    </Action>
    <div id="review-collection"><TrafficSync request={request} refresh={refresh} /></div>
  </section>
}

export function Review({ filter = {}, setFilter, request, refresh }) {
  const { catalog, platform, parseTime, live } = useDesk()
  const active = filter.platform ?? ''
  const rangeKey = active === 'stickers' ? 'stickerRange' : 'range'
  const range = filter[rangeKey] ?? (active === 'stickers' ? 'all' : '')
  const allTime = range === 'all'
  const [historyOpen, setHistoryOpen] = React.useState(false)
  const [selected, setSelected] = React.useState(null)
  const opener = React.useRef(null)
  function openAnalysis(row, button, initialView = 'metrics') {
    opener.current = button
    setSelected({ row, initialView })
  }
  function closeAnalysis() {
    setSelected(null)
    const target = opener.current?.isConnected ? opener.current : document.querySelector('[data-review-plat][aria-pressed="true"]')
    target?.focus({ preventScroll: true })
    opener.current = null
  }
  const [, tick] = React.useReducer(value => value + 1, 0)
  const rows = React.useMemo(() => reviewRows(catalog, live, parseTime), [catalog, live, parseTime])
  const platformIds = [...new Set([...catalog.platforms.map(p => p.id), ...rows.map(row => row.platform)])]
  const now = Date.now()
  // Recheck the window when an open page crosses a publication or seven-day boundary.
  React.useEffect(() => {
    if (allTime) return
    const next = Math.min(...rows.flatMap(row => [row.time, row.time + week]).filter(time => time > now))
    if (Number.isFinite(next)) {
      const timer = setTimeout(tick, Math.min(Math.max(0, next - Date.now()), 2_147_483_647))
      return () => clearTimeout(timer)
    }
  }, [rows, allTime, now])
  const visible = rows.filter(row => (!active || row.platform === active) && (allTime || (
    (row.platform !== 'stickers' || active === 'stickers') && row.time <= now && row.time > now - week
  )))
  const groups = groupByWork(visible)
  const pairs = new Set(visible.map(pairKey))
  const history = catalog.snapshots.filter(snap => pairs.has(pairKey(snap)))
  const histories = historyOpen && groupByWork(history.sort((a, b) => parseTime(b.capturedAt) - parseTime(a.capturedAt)))
  const recentLabel = active === 'stickers' ? '上架未满 7 天' : '发布未满 7 天'
  return <>
    <PageHead title="数据复盘" />
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="按平台筛选作品">
        {['', ...platformIds].map(id => <Action key={id} className={`filter-pill${active === id ? ' on' : ''}`} aria-pressed={active === id}
          data-review-plat={id} onClick={() => setFilter({ ...filter, platform: id })}>
          {id ? platform(id)?.name ?? id : '全部平台'}
        </Action>)}
      </div>
      <FilterSelect name={rangeKey} label="按发布时间筛选" choices={[['', recentLabel], ['all', '全部时间']]}
        filter={{ ...filter, [rangeKey]: range }} setFilter={setFilter} />
    </div>
    <CollectionTools request={request} refresh={refresh} />
    <div id="results">{visible.length ? active ? <ReviewMatrix platformId={active} rows={visible} onAnalyze={openAnalysis} /> :
      <WorkOverview groups={groups} onAnalyze={openAnalysis} /> :
      <p className="empty-state">{platform(active)?.name ?? (active || '全部平台')} · {allTime ? '全部时间' : recentLabel}暂无作品记录。</p>}</div>
    {selected && <AnalysisDialog {...selected} onClose={closeAnalysis} />}
    <details className="panel review-history" onToggle={event => {
      if (event.target === event.currentTarget) setHistoryOpen(event.currentTarget.open)
    }}>
      <summary>快照历史（{history.length}）</summary>
      {historyOpen && <ScopedTotals rows={visible} />}
      {historyOpen && (histories.size ? <div className="review-work-grid">{[...histories].map(([workId, snaps]) =>
        <WorkHistory key={workId} workId={workId} snapshots={snaps} />)}</div> : <p className="work-sub">当前范围暂无归档快照。</p>)}
    </details>
  </>
}
