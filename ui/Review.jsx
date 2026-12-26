import React from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Tabs from '@radix-ui/react-tabs'
import { basePlatform, contentKind } from '../content-key.mjs'
import { videoAssets } from '../publish-material.mjs'
import { analysisMetrics, platformMetrics, writtenComparison } from '../traffic-metrics.mjs'
import { buildReviewAdvice } from './review-advice.mjs'
import { Logo, latestSnapshots, useDesk } from './shared'
import { Action, FilterSelect, Kpi, MiniCover, groupByWork } from './ViewParts'
import { metricChange, metricText } from './TrafficSync'

const interactionNames = new Set([
  '点赞数', '评论数', '收藏数', '分享数', '推荐数', '点赞人数', '推荐人数', '分享人数', '留言条数', '划线人数',
  '投币数', '弹幕数', '点赞比', '喜欢总量', '赞同总数', '评论总量', '收藏总量', '转发总数', '分享总量', '累计下载',
])
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

const dayMs = 24 * 60 * 60 * 1000
const headlineMetrics = ['播放次数', '播放量', '播放总量', '观看次数', '观看数', '阅读人数', '阅读量', '累计发送', '累计下载']
const releaseClock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const kindLabels = { video: '视频', image_set: '图文', article: '文章', stickers: '表情专辑' }
const pairKey = ({ platform, workId }) => `${platform}/${workId}`

function channelName(platform, id) {
  const base = basePlatform(id)
  return platform(id)?.name ?? (base === id ? id : `${platform(base)?.name ?? base} · ${kindLabels[contentKind(id)]}`)
}

// Catalog snapshots are JSON. Compare every field, retaining array order and ignoring object key order.
function snapshotContent(snap) {
  return JSON.stringify(snap, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
}

function workSnapshots(catalog) {
  const seen = new Set()
  return catalog.snapshots.filter(snap => {
    if (!snap.workId || !snap.platform || (snap.contentType && snap.contentType !== contentKind(snap.platform))) return false
    const key = snapshotContent(snap)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function reviewRows(catalog, snapshots, live, parseTime) {
  const byWork = new Map(catalog.works.map(work => [work.id, work]))
  const rows = new Map()
  function add(workId, platform, snap) {
    const work = byWork.get(workId)
    const channel = work?.channels[platform]
    if (platform === 'stickers' && channel?.status === 'approved') return
    const publishedAt = channel?.publishedAt?.trim()
    const kind = platform === 'stickers' ? 'stickers' : contentKind(platform)
    const row = { workId, work, platform, base: basePlatform(platform), kind, snap, publishedAt, time: parseTime(publishedAt) }
    rows.set(pairKey(row), row)
  }
  for (const work of catalog.works) {
    for (const [platform, channel] of Object.entries(work.channels)) {
      if (live.has(channel.status)) add(work.id, platform)
    }
  }
  for (const snap of latestSnapshots(snapshots)) add(snap.workId, snap.platform, snap)
  // Account inventory reads only the work list. Keep the latest separate analysis observation dated.
  for (const snap of latestSnapshots(snapshots.filter(item =>
    item.metricGroups?.length && rows.has(pairKey(item)) && rows.get(pairKey(item)).snap?.account === item.account))) {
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

function WorkCell({ workId, work, channel, history, children }) {
  const { episodeLabel } = useDesk()
  const cover = work && channel ? videoAssets(work, channel).covers[0] : work?.cover
  const title = work?.title ?? workId
  const subtitle = [work?.series, episodeLabel(work?.episode)].filter(Boolean).join(' · ')
  return <div className={history ? 'review-work-top' : 'work-cell'}>
    <MiniCover work={{ cover }} fallback={work?.episode ?? work?.series?.slice(0, 2) ?? '作'} />
    <div className={history ? 'wide' : undefined}>
      {history ? <h3>{title}</h3> : <Action className="work-title-btn" data-work={workId} data-channel={channel}>{title}</Action>}
      <div className="work-sub">{subtitle}{history && subtitle && ' · '}{history && children}</div>
      {!history && children}
    </div>
    {history && work && <Action data-work={workId} data-channel={channel}>作品详情</Action>}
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
    aria-label={`${row.work?.title ?? row.workId} · ${channelName(platform, row.platform)} · 分析`}
    onClick={event => onAnalyze(row, event.currentTarget)}>分析</Action>
}

function CommentCount({ row, onAnalyze, compact }) {
  const { platform } = useDesk()
  const count = row.snap ? metricText(row.snap, '评论数') : '—'
  return <Action className="review-comment-count" aria-haspopup="dialog"
    aria-label={`${row.work?.title ?? row.workId} · ${channelName(platform, row.platform)}评论 ${count} · 查看评论`}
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
      <div role="status">{pending ? commentOperations[pending] : error || (['busy', 'error', 'unavailable'].includes(data?.status) && data.message)}</div>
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

function AdvicePlan({ advice }) {
  return <section className="dialog-body review-plan" aria-label="调整方案">
    <div><h3>优先判断</h3><p className="review-judgment">{advice.headline}</p></div>
    <div><h3>依据</h3><p>{advice.evidence}</p>{advice.basis && <p className="review-meta">{advice.basis}</p>}</div>
    <div><h3>具体动作</h3><p>{advice.action}</p></div>
    <div><h3>复核指标</h3><p>{advice.verify}</p></div>
  </section>
}

function AnalysisDialog({ row, initialView, opener, adviceFor, onClose }) {
  const { platform, when } = useDesk()
  const tabList = React.useRef(null)
  const [view, setView] = React.useState(initialView)
  const [visitedComments, setVisitedComments] = React.useState(initialView === 'comments')
  function changeView(next) {
    if (next === 'comments') setVisitedComments(true)
    setView(next)
  }
  function focusTab(event) {
    event.preventDefault()
    tabList.current?.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true })
  }
  function restoreFocus(event) {
    event.preventDefault()
    const target = opener.isConnected ? opener : document.querySelector('[data-review-plat][aria-pressed="true"]')
    target?.focus({ preventScroll: true })
  }
  const { snap, analysis } = row
  const names = new Set([...(platformMetrics[row.base] ?? []), ...Object.keys(snap?.metrics ?? {})])
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="review-drawer-overlay" />
      <Dialog.Content className="review-drawer" aria-describedby={undefined} onOpenAutoFocus={focusTab} onCloseAutoFocus={restoreFocus}
        onInteractOutside={event => event.preventDefault()}>
        <header className="dialog-header">
          <div><div className="plat-cell"><Logo id={row.platform} small />{channelName(platform, row.platform)}</div>
            <Dialog.Title>{row.work?.title ?? row.workId}</Dialog.Title>
            <small>{releaseText(row)}{snap?.account && ` · 账号 ${snap.account}`}</small></div>
          <Dialog.Close className="btn btn-pill">关闭</Dialog.Close>
        </header>
        <Tabs.Root activationMode="manual" value={view} onValueChange={changeView}>
          <Tabs.List ref={tabList} className="review-drawer-switch" aria-label="分析视图">
            <Tabs.Trigger className="filter-pill" value="advice">调整方案</Tabs.Trigger>
            <Tabs.Trigger className="filter-pill" value="metrics">指标</Tabs.Trigger>
            {row.base === 'douyin' && <Tabs.Trigger className="filter-pill" value="comments">评论</Tabs.Trigger>}
          </Tabs.List>
          <Tabs.Content value="advice">{view === 'advice' && <AdvicePlan advice={adviceFor(row)} />}</Tabs.Content>
          <Tabs.Content value="metrics" className="dialog-body">
            <section className="review-metric-section"><h3>流量与互动</h3>
              {snap ? <><p>基础采集于 {when(snap.capturedAt)}{snap.window && ` · ${snap.window}`}</p>
                <MetricList observation={snap} names={[...names]} /></> : <p>待采集</p>}
            </section>
            {analysis ? <MetricGroups snap={analysis} /> : snap && analysisMetrics[row.platform] && <p className="review-meta">暂无详情快照</p>}
            <Sources snap={snap} analysis={analysis} />
          </Tabs.Content>
          {row.base === 'douyin' && <Tabs.Content value="comments" className="dialog-body" forceMount={visitedComments} hidden={view !== 'comments'}>
            <WorkComments row={row} />
          </Tabs.Content>}
        </Tabs.Root>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function PlatformRow({ row, onAnalyze }) {
  const { platform } = useDesk()
  const { snap } = row
  const names = Object.keys(snap?.metrics ?? {})
  const primary = headlineMetrics.find(name => names.includes(name)) ?? platformMetrics[row.base]?.[0] ?? names[0]
  const interactions = names.filter(name => name !== primary && interactionNames.has(name))
  return <li className="review-site-row">
    <div><div className="plat-cell"><Logo id={row.platform} small />{channelName(platform, row.platform)}</div>
      <div className="review-meta">{releaseText(row)}</div></div>
    <div className="review-measure">{snap && primary ? <><strong>{metricText(snap, primary)}</strong> {primary}</> : snap ? '—' : '待采集'}</div>
    <div className="review-interactions">{interactions.map(name => row.base === 'douyin' && name === '评论数'
      ? <CommentCount key={name} row={row} onAnalyze={onAnalyze} compact />
      : <span key={name}>{name} {metricText(snap, name)}</span>)}
      {row.base === 'douyin' && !interactions.includes('评论数') && <CommentCount row={row} onAnalyze={onAnalyze} compact />}
    </div>
    <AnalysisButton row={row} onAnalyze={onAnalyze} />
  </li>
}

function writtenAdvice(row, catalog, parseTime) {
  const { metric, value, median, count } = writtenComparison(row, catalog, parseTime)
  const measured = Number.isFinite(value)
  const reference = median == null ? '同渠道、同账号、同系列且发布时长相近的历史样本不足。' : `同渠道、同账号、同系列的 ${count} 件历史作品在相近发布时长的中位数为 ${number.format(median)}。`
  return {
    kind: median == null ? 'observe' : value < median ? 'experiment' : 'preserve',
    headline: median == null ? '待补齐对照数据' : `${metric}${value < median ? '低于' : value === median ? '等于' : '高于'}历史中位数`,
    evidence: measured ? `${metric} ${metricText(row.snap, metric)}。${reference}` : `尚未采集到${metric}。`,
    basis: row.snap?.capturedAt,
    action: median == null ? `补采同类型作品的${metric}。` : value < median ? '下一期只调整标题开头，写清读者能得到的具体结果。' : '下一期保留本期标题结构，替换主题词。',
    verify: `在相同发布时长复查${metric}，与同渠道作品比较。`,
  }
}

function priorityAdvice(rows, adviceFor) {
  const priority = new Map()
  const followUp = new Map()
  for (const row of rows) {
    const advice = adviceFor(row)
    const bucket = ['experiment', 'preserve'].includes(advice.kind) ? priority : followUp
    const action = advice.action.trim()
    if (!bucket.has(action)) bucket.set(action, { row, advice })
    if (priority.size === 3) break
  }
  for (const [action, item] of followUp) {
    if (priority.size === 3) break
    if (!priority.has(action)) priority.set(action, item)
  }
  return [...priority.values()]
}

function ReviewPanelHead({ platformId, rows, groups, adviceFor, onAnalyze }) {
  const { platform } = useDesk()
  const [open, setOpen] = React.useState(false)
  const title = platformId ? `${platform(platformId)?.name ?? platformId}作品指标` : '作品表现'
  const items = open && priorityAdvice(platformId ? rows : [...groups.values()].flat(), adviceFor)
  return <>
    <div className="table-head-pad"><h3 id="review-sheet-title">{title}</h3>
      <div className="review-panel-actions"><span className="note">{!platformId && `${groups.size} 件作品 · `}最近一次采集</span>
        <Action className="btn btn-soft btn-sm" aria-expanded={open} aria-controls="review-summary" onClick={() => setOpen(!open)}>复盘建议</Action>
      </div>
    </div>
    <section id="review-summary" className="review-summary" aria-label="当前筛选的复盘建议" hidden={!open}>
      {open && <><h4>当前筛选 · 优先实验与复查</h4><ol>{items.map(({ row, advice }) =>
        <li key={pairKey(row)}><strong>{row.work?.title ?? row.workId} · {channelName(platform, row.platform)}</strong>
          <p>{advice.action}</p><Action aria-haspopup="dialog" aria-label={`${row.work?.title ?? row.workId} · ${channelName(platform, row.platform)} · 完整方案`}
            onClick={event => onAnalyze(row, event.currentTarget)}>查看完整方案</Action>
        </li>)}</ol></>}
    </section>
  </>
}

function WorkOverview({ groups, onAnalyze }) {
  return [...groups].map(([workId, rows]) => <article className="review-work" key={workId}>
    <WorkCell workId={workId} work={rows[0].work} channel={rows.length === 1 ? rows[0].platform : undefined} />
    <ul>{rows.map(row => <PlatformRow key={row.platform} row={row} onAnalyze={onAnalyze} />)}</ul>
  </article>)
}

function ReviewMatrix({ platformId, rows, onAnalyze }) {
  const { shortDate } = useDesk()
  const names = [...new Set([...(platformMetrics[platformId] ?? []), ...rows.flatMap(row => Object.keys(row.snap?.metrics ?? {}))])]
  const showKind = rows.some(row => row.platform !== platformId)
  return <div className="table-wrap" role="region" aria-labelledby="review-sheet-title" tabIndex={0}><table aria-labelledby="review-sheet-title">
    <thead><tr><th scope="col">期数与标题</th>{names.map(name => <th scope="col" key={name} className="num-col">{name}</th>)}<th scope="col">分析</th></tr></thead>
    <tbody>{rows.map(row => <tr key={pairKey(row)}>
      <td><WorkCell workId={row.workId} work={row.work} channel={row.platform}>
        <div className="work-sub">{showKind && `${kindLabels[row.kind]} · `}{releaseText(row)} · {row.snap ? `采集于 ${shortDate(row.snap.capturedAt)}` : '待采集'}</div>
      </WorkCell></td>
      {names.map(name => <td key={name} className="num-col">{platformId === 'douyin' && name === '评论数'
        ? <CommentCount row={row} onAnalyze={onAnalyze} /> : row.snap ? metricText(row.snap, name) : '—'}</td>)}
      <td><AnalysisButton row={row} onAnalyze={onAnalyze} /></td>
    </tr>)}</tbody>
  </table></div>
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
      <div className="plat-cell"><Logo id={snap.platform} small /><span>{channelName(platform, snap.platform)}</span></div>
      <time>{when(snap.capturedAt)}{ageText && ` · ${ageText}`}</time>
    </div>
    {snap.window && <p className="review-meta">{snap.window}</p>}
    <MetricList observation={snap} previous={previous} />
    {!!snap.metricGroups?.length && <details className="traffic-history"><summary>作品分析指标</summary><MetricGroups snap={snap} /></details>}
    <Sources snap={snap} analysis={snap} />
  </div>
}

function WorkHistory({ workId, snapshots }) {
  const { workById, platform } = useDesk()
  const channels = Map.groupBy(snapshots, snap => snap.platform)
  const platforms = new Set([...channels.keys()].map(basePlatform))
  const work = workById(workId)
  return <article className="review-work-card">
    <WorkCell workId={workId} work={work} channel={channels.size === 1 ? snapshots[0].platform : undefined} history>
      {platforms.size} 个平台 · {snapshots.length} 次采集
    </WorkCell>
    {[...channels].map(([id, [current, ...history]]) => <div key={id}>
      <Snapshot snap={current} previous={history[0]} work={work} />
      {history.length > 0 && <details className="traffic-history"><summary>{channelName(platform, id)} · 以往采集（{history.length}）</summary>
        {history.map((snap, index) => <Snapshot key={`${snap.id ?? snap.capturedAt}/${index}`} snap={snap} work={work} />)}
      </details>}
    </div>)}
  </article>
}

function ScopedTotals({ rows }) {
  const { platform } = useDesk()
  const written = [...new Set(rows.map(row => row.platform))].filter(id => id !== basePlatform(id)).map(id => {
    const metric = platformMetrics[basePlatform(id)]?.[0]
    return [id, metric, `${channelName(platform, id)} ${metric}`]
  })
  const totals = []
  for (const [id, metric, label] of [['xhs', '观看数', '小红书观看'], ['channels', '播放次数', '视频号播放'],
    ['youtube', '观看次数', 'YouTube 观看'], ['stickers', '累计发送', '表情包发送'], ['stickers', '累计下载', '表情包下载'], ...written]) {
    const items = rows.filter(row => row.platform === id)
    if (!items.length) continue
    const known = items.filter(row => Number.isFinite(row.snap?.metrics[metric]))
    const approx = known.some(row => row.snap.approximateMetrics?.includes(metric))
    const sum = known.reduce((total, row) => total + row.snap.metrics[metric], 0)
    totals.push(`${label} ${known.length ? (approx ? '约 ' : '') + number.format(sum) : '—'}（${known.length}/${items.length} 件有数值）`)
  }
  return totals.length ? <p className="work-sub">当前范围已知数值合计 · {totals.join(' · ')}</p> : null
}

export function Review({ filter = {}, setFilter }) {
  const { catalog, platform, parseTime, live, matchesWork } = useDesk()
  const channel = filter.platform ?? ''
  const active = basePlatform(channel)
  const kind = filter.reviewKind ?? (active === channel ? '' : contentKind(channel))
  const query = filter.reviewQuery?.trim()
  const stickers = active === 'stickers' || kind === 'stickers'
  const rangeKey = stickers ? 'stickerRange' : 'range'
  const range = filter[rangeKey] ?? (stickers ? 'all' : '')
  const allTime = range === 'all'
  const days = range === '30' ? 30 : 7
  const duration = days * dayMs
  const [historyOpen, setHistoryOpen] = React.useState(false)
  const [selected, setSelected] = React.useState(null)
  function openAnalysis(row, opener, initialView = 'advice') {
    setSelected({ key: pairKey(row), initialView, opener })
  }
  const closeAnalysis = React.useCallback(() => setSelected(null), [])
  // Catalog refreshes replace rows. Share advice only for the same observation and catalog.
  const adviceFor = React.useMemo(() => {
    const cache = new WeakMap()
    return row => {
      if (!cache.has(row)) cache.set(row, contentKind(row.platform) === 'video' ? buildReviewAdvice(row, catalog) : writtenAdvice(row, catalog, parseTime))
      return cache.get(row)
    }
  }, [catalog, parseTime])
  const [, tick] = React.useReducer(value => value + 1, 0)
  const snapshots = React.useMemo(() => workSnapshots(catalog), [catalog])
  const rows = React.useMemo(() => reviewRows(catalog, snapshots, live, parseTime), [catalog, snapshots, live, parseTime])
  const platformIds = new Set([...catalog.platforms.map(p => basePlatform(p.id)), ...rows.map(row => row.base)])
  const platformRows = active ? rows.filter(row => row.base === active) : rows
  const kinds = new Set(platformRows.map(row => row.kind))
  if (kind) kinds.add(kind)
  function selectPlatform(id) {
    const compatible = !id || rows.some(row => row.base === id && row.kind === kind)
    setFilter({ ...filter, platform: id, reviewKind: compatible ? kind : '' })
  }
  const now = Date.now()
  // Recheck the window when an open page crosses a publication or date-range boundary.
  React.useEffect(() => {
    if (allTime) return
    const next = Math.min(...rows.flatMap(row => [row.time, row.time + duration]).filter(time => time > now))
    if (Number.isFinite(next)) {
      const timer = setTimeout(tick, Math.min(Math.max(0, next - Date.now()), 2_147_483_647))
      return () => clearTimeout(timer)
    }
  }, [rows, allTime, duration, now])
  const visible = platformRows.filter(row => (!kind || row.kind === kind) &&
    (!query || matchesWork(row.work ?? {}, query, row.workId)) &&
    (filter.coverage === 'pending' ? !row.snap : filter.coverage !== 'captured' || row.snap) && (allTime || (
      (row.platform !== 'stickers' || stickers) && row.time <= now && row.time > now - duration
    )))
  const selectedRow = selected && visible.find(row => pairKey(row) === selected.key)
  React.useLayoutEffect(() => {
    if (selected && !selectedRow) closeAnalysis()
  }, [selected, selectedRow, closeAnalysis])
  const groups = groupByWork(visible)
  const pairs = new Set(visible.map(pairKey))
  const history = snapshots.filter(snap => pairs.has(pairKey(snap)))
  const pending = visible.filter(row => !row.snap).length
  const histories = historyOpen && groupByWork(history.sort((a, b) => parseTime(b.capturedAt) - parseTime(a.capturedAt)))
  const recentLabel = n => `${stickers ? '上架' : '发布'}未满 ${n} 天`
  return <>
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="按平台筛选作品">
        {['', ...platformIds].map(id => <Action key={id} className={`filter-pill${active === id ? ' on' : ''}`} aria-pressed={active === id}
          data-review-plat={id} onClick={() => selectPlatform(id)}>
          {id ? platform(id)?.name ?? id : '全部平台'}
        </Action>)}
      </div>
      {(kinds.size > 1 || kind) && <FilterSelect name="reviewKind" label="按内容类型筛选"
        choices={[[ '', '全部内容类型'], ...Object.entries(kindLabels).filter(([id]) => kinds.has(id))]}
        filter={{ ...filter, platform: active, reviewKind: kind }} setFilter={setFilter} />}
      <FilterSelect name={rangeKey} label="按发布时间筛选" choices={[['', recentLabel(7)], ['30', recentLabel(30)], ['all', '全部时间']]}
        filter={{ ...filter, [rangeKey]: range }} setFilter={setFilter} />
      <FilterSelect name="coverage" label="按采集状态筛选" choices={[[ '', '全部采集状态'], ['captured', '已采集'], ['pending', '待采集']]}
        filter={filter} setFilter={setFilter} />
      <label className="search-field"><span className="nowrap">作品</span>
        <input className="filter-input" type="search" aria-label="搜索作品" data-filter="reviewQuery" value={filter.reviewQuery ?? ''}
          onChange={event => setFilter({ ...filter, reviewQuery: event.target.value })} />
      </label>
    </div>
    <section className="g4" aria-label="当前筛选的复盘统计">
      <Kpi label="作品数" value={groups.size} />
      <Kpi label="作品平台记录" value={visible.length} />
      <Kpi label="已采集记录" value={visible.length - pending} />
      <Kpi label="待采集记录" value={pending} />
    </section>
    <div id="results">{visible.length ? <section className={`panel table-panel ${active ? 'review-sheet' : 'review-overview'}`}>
      <ReviewPanelHead platformId={active} rows={visible} groups={groups} adviceFor={adviceFor} onAnalyze={openAnalysis} />
      {active ? <ReviewMatrix platformId={active} rows={visible} onAnalyze={openAnalysis} /> :
        <WorkOverview groups={groups} onAnalyze={openAnalysis} />}
    </section> : <p className="empty-state">{platform(active)?.name ?? (active || '全部平台')} · {allTime ? '全部时间' : recentLabel(days)}暂无作品记录。</p>}</div>
    {selectedRow && <AnalysisDialog key={selected.key} row={selectedRow} initialView={selected.initialView} opener={selected.opener} adviceFor={adviceFor} onClose={closeAnalysis} />}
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
