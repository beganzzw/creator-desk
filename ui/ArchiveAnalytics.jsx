import React from 'react'
import { basePlatform, contentKind } from '../content-key.mjs'
import { metricUnits } from '../traffic-metrics.mjs'
import { Cover, latestSnapshots, Logo, useDesk } from './shared'
import { videoAssets } from '../publish-material.mjs'
import { Action, FilterSelect } from './ViewParts'
import { metricText } from './TrafficSync'

const kinds = { video: '视频', image_set: '图文', article: '文章', stickers: '表情专辑' }
const toggle = (items, id) => items.includes(id) ? items.filter(item => item !== id) : [...items, id]
const pair = snap => `${snap.platform}/${snap.workId}`

const metricGroups = [
  ['reach', '规模与增长'],
  ['interaction', '互动与反馈'],
  ['quality', '质量与效率'],
  ['other', '其他指标'],
]

function metricCategory(label) {
  const base = label.replace(/（[^）]*）$/, '')
  if (/率$|时长$|占比$/.test(base)) return 'quality'
  if (/^(?:点赞|评论|收藏|分享|弹幕|投币|划线|留言)/.test(base)) return 'interaction'
  if (/观看|播放|阅读|曝光|推荐|涨粉|下载|发送/.test(base)) return 'reach'
  return 'other'
}

function channelBases(work, live, dataIndex) {
  const ids = []
  for (const [id, channel] of Object.entries(work.channels ?? {})) {
    if (id !== 'zsz' && live.has(channel.status)) ids.push(basePlatform(id))
  }
  for (const id of dataIndex.get(work.id) ?? []) ids.push(id)
  return [...new Set(ids)].filter(id => id !== 'zsz')
}

export function comparisonColumns(works, snapshots, live) {
  const selected = new Map(works.map(work => [work.id, work]))
  const valid = snapshots.filter(snap => {
    const work = selected.get(snap.workId)
    if (!work || !snap.platform || (snap.contentType && snap.contentType !== contentKind(snap.platform))) return false
    const channel = work.channels[snap.platform]
    return !(snap.platform === 'stickers' && channel?.status === 'approved') &&
      (!channel?.platformWorkId || !snap.platformWorkId || channel.platformWorkId === snap.platformWorkId) &&
      (!channel?.account || !snap.account || [snap.account, snap.sourceAccount].includes(channel.account))
  })
  const latest = new Map(latestSnapshots(valid).map(snap => [pair(snap), snap]))
  // Account inventory may be newer than the last detail collection.
  const details = latestSnapshots(valid.filter(snap => {
    const current = latest.get(pair(snap))
    return snap.metricGroups?.length && snap.account === current.account &&
      (!current.platformWorkId || !snap.platformWorkId || current.platformWorkId === snap.platformWorkId)
  }))
  const analysis = new Map(details.map(snap => [pair(snap), snap]))
  const platforms = new Map(works.map(work => [work.id, new Set(Object.keys(work.channels).filter(id => live.has(work.channels[id].status)))]))
  for (const snap of latest.values()) platforms.get(snap.workId).add(snap.platform)
  return works.flatMap(work => [...platforms.get(work.id)].map(id => {
    const key = `${id}/${work.id}`
    const snap = latest.get(key), detail = analysis.get(key)
    const values = new Map()
    function add(observation, capturedAt) {
      for (const name of Object.keys(observation?.metrics ?? {})) {
        const unit = observation.units?.[name] ?? metricUnits[name] ?? ''
        const label = unit ? `${name}（${unit}）` : name
        const text = metricText({ ...observation, units: { [name]: unit } }, name)
        values.set(label, {
          text, capturedAt, window: observation.window,
          raw: observation.metrics?.[name], unit,
        })
      }
    }
    add(snap)
    for (const group of detail?.metricGroups ?? []) add(group, group.capturedAt ?? detail.capturedAt)
    return { key, work, id, base: basePlatform(id), kind: id === 'stickers' ? 'stickers' : contentKind(id),
      publishedAt: work.channels[id]?.publishedAt, snap, values }
  }))
}

function ColumnsIcon() {
  return <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
    <rect x="3" y="4" width="4.2" height="12" rx="1.3" fill="currentColor" opacity=".32" />
    <rect x="8.9" y="4" width="4.2" height="12" rx="1.3" fill="currentColor" opacity=".62" />
    <rect x="14.8" y="4" width="2.2" height="12" rx="1.1" fill="currentColor" />
  </svg>
}

function CheckMark({ className = '' }) {
  return <svg className={className} viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
    <path d="m2.4 6.2 2.2 2.2 4.9-5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function Chevron() {
  return <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <path d="m6 3.8 4.2 4.2L6 12.2" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function ToggleCheck({ label, checked, onChange, disabled = false, className = 'cmp-check', nativeClass = '' }) {
  return <>
    <input className={nativeClass} type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
    <span className={className} aria-hidden="true"><CheckMark /></span>
  </>
}

function PlatformMarks({ ids, className = 'cmp-marks', max = 6 }) {
  if (!ids.length) return null
  return <span className={className} aria-hidden="true">
    {ids.slice(0, max).map(id => <Logo key={id} id={id} small />)}
    {ids.length > max && <em>+{ids.length - max}</em>}
  </span>
}

function Gallery({ works, ids, data, select }) {
  const { episodeLabel } = useDesk()
  return <div className="archive-picker cmp-gallery" role="group" aria-label="选择对比作品">
    {works.map(work => {
      const checked = ids.includes(work.id)
      const caption = [work.series, work.episode ? episodeLabel(work.episode) : ''].filter(Boolean).join(' · ')
      const marks = data.get(work.id) ?? []
      return <article className={`cmp-pick${checked ? ' is-selected' : ''}`} key={work.id}>
        <label className="cmp-pick-media">
          <input className="cmp-pick-input" type="checkbox" aria-label={`对比 ${work.title}`} checked={checked}
            onChange={() => select(toggle(ids, work.id))} />
          <Cover work={work} className="cmp-pick-cover" />
          <span className="cmp-check cmp-pick-check" aria-hidden="true"><CheckMark /></span>
          <PlatformMarks ids={marks} className="cmp-pick-marks" max={5} />
        </label>
        <div className="cmp-pick-body">
          <Action className="work-title-btn cmp-pick-title" data-work={work.id}>{work.title}</Action>
          <div className="cmp-pick-meta">
            <span className="cmp-pick-series">{caption || work.series || '未分类'}</span>
            <span className="cmp-pick-count">{marks.length ? `${marks.length} 个平台` : '暂无平台数据'}</span>
          </div>
        </div>
      </article>
    })}
  </div>
}

function Library({ works, ids, data, select, chosen }) {
  const { episodeLabel } = useDesk()
  return <aside className="archive-picker cmp-library" aria-label="作品库">
    <header className="cmp-lib-head">
      <strong>作品库</strong>
      <span className="cmp-lib-count">{chosen.length} / {works.length}</span>
    </header>
    <div className="cmp-lib-list" role="group" aria-label="选择对比作品">
      {works.map(work => {
        const checked = ids.includes(work.id)
        const caption = [work.series, work.episode ? episodeLabel(work.episode) : ''].filter(Boolean).join(' · ')
        return <article className={`cmp-row${checked ? ' is-selected' : ''}`} key={work.id}>
          <label className="cmp-row-pick">
            <ToggleCheck label={`对比 ${work.title}`} checked={checked} onChange={() => select(toggle(ids, work.id))}
              className="cmp-check cmp-row-check" nativeClass="cmp-native" />
            <span className="cmp-row-thumb"><Cover work={work} className="cmp-row-cover" /></span>
            <span className="cmp-row-copy">
              <span className="cmp-row-title">{work.title}</span>
              <span className="cmp-row-meta">
                <span className="cmp-row-series">{caption}</span>
                <PlatformMarks ids={data.get(work.id) ?? []} className="cmp-row-marks" max={4} />
              </span>
            </span>
          </label>
          <Action className="cmp-row-open" data-work={work.id} aria-label={`查看作品 ${work.title}`}><Chevron /></Action>
        </article>
      })}
    </div>
  </aside>
}

function ComparisonTable({ columns, onRemove }) {
  const { platform, episodeLabel, when, parseTime } = useDesk()
  function elapsed({ snap, publishedAt }) {
    const ms = parseTime(snap?.capturedAt) - parseTime(publishedAt)
    if (!Number.isFinite(ms) || ms < 0) return '—'
    const hours = Math.floor(ms / 3600000)
    return hours >= 24 ? `${Math.floor(hours / 24)} 天 ${hours % 24} 小时` : hours ? `${hours} 小时` : '不足 1 小时'
  }
  const metrics = [...new Set(columns.flatMap(column => [...column.values.keys()]))]
  const grouped = metricGroups.map(([id, label]) => ({
    id, label, items: metrics.filter(metric => metricCategory(metric) === id),
  })).filter(group => group.items.length)
  const maxima = new Map(metrics.map(metric => [metric, Math.max(0, ...columns.map(column => {
    const value = column.values.get(metric)?.raw
    return Number.isFinite(value) && value > 0 ? value : 0
  }))]))
  const metaRows = [
    ['账号', column => column.snap?.account || column.work.channels[column.id]?.account || '—', 'cmp-account'],
    ['内容类型', column => kinds[column.kind], ''],
    ['发布 / 上架时间', column => when(column.publishedAt), ''],
    ['采集时间', column => column.snap ? when(column.snap.capturedAt) : '待采集', ''],
    ['发布至采集时长', column => elapsed(column), ''],
  ]
  return <div className="table-wrap archive-matrix cmp-table-wrap" tabIndex={0} role="region" aria-label="作品对比数据">
    <table className="cmp-table" style={{ '--col-count': columns.length, minWidth: `${134 + columns.length * 188}px` }} aria-label="作品平台指标对比">
      <thead>
        <tr>
          <th scope="col" className="cmp-corner">指标</th>
          {columns.map((column, index) => {
            const { key, work, id, base } = column
            const caption = [work.series, work.episode ? episodeLabel(work.episode) : ''].filter(Boolean).join(' · ')
            const firstForWork = columns.findIndex(item => item.work.id === work.id) === index
            return <th scope="col" className="cmp-col" key={key} style={{ '--brand': `var(--p-${base}, var(--t3))` }}>
              <div className="cmp-col-top">
                <span className="cmp-platform-tag"><Logo id={base} small /><span>{platform(base)?.name ?? base}</span></span>
                {firstForWork && <Action className="cmp-remove" aria-label={`移除 ${work.title}`} onClick={() => onRemove(work.id)}>×</Action>}
              </div>
              <div className="cmp-col-hero">
                <Action className="cmp-col-cover" data-work={work.id} data-channel={id} aria-label={`查看作品 ${work.title}`}>
                  <Cover work={{ ...work, cover: videoAssets(work, id).covers[0] }} className="cmp-col-img" />
                </Action>
                <Action className="work-title-btn cmp-col-title" data-work={work.id} data-channel={id}>{work.title}</Action>
                {caption && <div className="cmp-col-series">{caption}</div>}
              </div>
            </th>
          })}
        </tr>
      </thead>
      <tbody className="cmp-meta-body">
        <tr className="cmp-meta-row">
          <th scope="row" colSpan={columns.length + 1} className="cmp-block-label">发布信息</th>
        </tr>
        {metaRows.map(([label, value, className]) => <tr className="cmp-meta-row" key={label}>
          <th scope="row">{label}</th>
          {columns.map(column => <td key={column.key} className={className}>{value(column)}</td>)}
        </tr>)}
      </tbody>
      {grouped.map(group => <tbody className={`cmp-metrics-body is-${group.id}`} key={group.id}>
        <tr className="cmp-meta-row">
          <th scope="row" colSpan={columns.length + 1} className="cmp-block-label cmp-metric-heading">
            <span>{group.label}</span><small>{group.items.length} 项</small>
          </th>
        </tr>
        {group.items.map(metric => {
          const max = maxima.get(metric) ?? 0
          return <tr className="cmp-metric-row" key={metric}>
            <th scope="row" className="cmp-row-label">{metric}</th>
            {columns.map(column => {
              const value = column.values.get(metric)
              const missing = value == null || value.text === '—'
              const bar = value?.raw > 0 && max > 0 && (group.id === 'reach' || group.id === 'interaction')
              const width = bar ? Math.max(8, Math.round(value.raw / max * 100)) : 0
              return <td key={column.key} className={missing ? 'is-missing' : ''}>
                <div className="cmp-value">{value?.text ?? '—'}</div>
                {bar && width >= 8 && <div className="cmp-bar" aria-hidden="true"><i style={{ width: `${width}%` }} /></div>}
                {value?.capturedAt && value.capturedAt !== column.snap?.capturedAt && <div className="work-sub cmp-note">采集于 {when(value.capturedAt)}</div>}
                {value?.window && <div className="work-sub cmp-note">{value.window}</div>}
              </td>
            })}
          </tr>
        })}
      </tbody>)}
    </table>
  </div>
}

export function ArchiveCompare({ works, filter, setFilter }) {
  const { catalog, live, platform } = useDesk()
  const ids = filter.compareIds ?? []
  const chosen = React.useMemo(() => {
    const byId = new Map(catalog.works.map(work => [work.id, work]))
    return [...new Set(ids)].map(id => byId.get(id)).filter(Boolean)
  }, [catalog, ids])
  const columns = React.useMemo(() => comparisonColumns(chosen, catalog.snapshots, live), [chosen, catalog, live])
  const platforms = filter.comparePlatforms ?? []
  const visible = columns.filter(({ base, kind }) => (!platforms.length || platforms.includes(base)) &&
    (!filter.compareKind || kind === filter.compareKind))
  const data = React.useMemo(() => {
    const index = new Map()
    for (const snap of catalog.snapshots) {
      if (!snap.workId || !snap.platform) continue
      let set = index.get(snap.workId)
      if (!set) { set = new Set(); index.set(snap.workId, set) }
      set.add(basePlatform(snap.platform))
    }
    return new Map(works.map(work => [work.id, channelBases(work, live, index)]))
  }, [works, catalog.snapshots, live])
  const select = compareIds => setFilter({ ...filter, compareIds })
  const visiblePlatforms = ['', ...new Set([...columns.map(column => column.base), ...platforms])]
  const rootRef = React.useRef(null)
  const previousCount = React.useRef(chosen.length)
  React.useEffect(() => {
    const before = previousCount.current
    previousCount.current = chosen.length
    if (before === 0 && chosen.length > 0) {
      const input = rootRef.current?.querySelector('.cmp-library .cmp-row.is-selected input[type="checkbox"]')
      input?.focus({ preventScroll: true })
      const list = input?.closest('.cmp-lib-list'), row = input?.closest('.cmp-row')
      if (list && row) list.scrollTop = Math.max(0, list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - 6)
    } else if (before > 0 && chosen.length === 0) {
      rootRef.current?.querySelector('.cmp-gallery .cmp-pick-input')?.focus({ preventScroll: true })
    }
  }, [chosen.length])
  return <section id="results" ref={rootRef} className="archive-compare cmp-root" aria-label="作品对比">
    <div className="cmp-toolbar">
      <div className="cmp-status">
        <span className="cmp-status-icon"><ColumnsIcon /></span>
        <div>
          <strong>已选 {chosen.length} 部作品</strong>
          <span>{chosen.length ? `${columns.length} 个渠道${visible.length < columns.length ? ` · 当前显示 ${visible.length} 个` : ''}` : `${works.length} 部可选`}</span>
        </div>
      </div>
      <div className="cmp-toolbar-actions">
        <Action className="cmp-btn cmp-btn-primary" disabled={!works.length || works.every(work => ids.includes(work.id))}
          onClick={() => select([...new Set([...ids, ...works.map(work => work.id)])])}>全选筛选结果（{works.length}）</Action>
        <Action className="cmp-btn" disabled={!chosen.length} onClick={() => select([])}>清空选择</Action>
      </div>
    </div>
    {!works.length ? <p className="empty-state">没有找到匹配的作品。</p>
      : !chosen.length ? <Gallery works={works} ids={ids} data={data} select={select} />
        : <div className="cmp-workspace">
          <Library works={works} ids={ids} data={data} select={select} chosen={chosen} />
          <div className="cmp-canvas">
            <div className="cmp-canvas-card">
              <div className="cmp-canvas-top">
                <div className="cmp-canvas-title">
                  <strong>对比结果</strong>
                  <span>{visible.length} 个渠道 · {new Set(visible.map(column => column.work.id)).size} 部作品</span>
                </div>
                <div className="cmp-canvas-filters">
                  <div className="filter-pills cmp-platforms" role="group" aria-label="对比平台">
                    {visiblePlatforms.map(id => {
                      const active = id ? platforms.includes(id) : !platforms.length
                      return <Action key={id} className={`filter-pill${active ? ' on' : ''}`} aria-pressed={active}
                        onClick={() => setFilter({ ...filter, comparePlatforms: id ? toggle(platforms, id) : [] })}>
                        {id ? platform(id)?.name ?? id : '全部平台'}
                      </Action>
                    })}
                  </div>
                  <FilterSelect name="compareKind" label="对比内容类型" choices={[['', '全部内容类型'], ...Object.entries(kinds)]}
                    filter={filter} setFilter={setFilter} />
                </div>
              </div>
              {visible.length ? <ComparisonTable columns={visible} onRemove={workId => select(ids.filter(id => id !== workId))} />
                : <div className="cmp-empty"><p className="empty-state">当前范围暂无作品平台记录。</p></div>}
            </div>
          </div>
        </div>}
  </section>
}