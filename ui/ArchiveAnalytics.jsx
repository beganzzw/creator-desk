import React from 'react'
import { basePlatform, contentKind } from '../content-key.mjs'
import { metricUnits } from '../traffic-metrics.mjs'
import { editionForPlatform, latestSnapshots, Logo, useDesk } from './shared'
import { Action, FilterSelect } from './ViewParts'
import { metricText } from './TrafficSync'

const kinds = { video: '视频', image_set: '图文', article: '文章', stickers: '表情专辑' }
const toggle = (items, id) => items.includes(id) ? items.filter(item => item !== id) : [...items, id]
const pair = snap => `${snap.platform}/${snap.workId}`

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
        values.set(label, { text, capturedAt, window: observation.window })
      }
    }
    add(snap)
    for (const group of detail?.metricGroups ?? []) add(group, group.capturedAt ?? detail.capturedAt)
    return { key, work, id, base: basePlatform(id), kind: id === 'stickers' ? 'stickers' : contentKind(id),
      publishedAt: work.channels[id]?.publishedAt, snap, values }
  }))
}

function ComparisonTable({ columns }) {
  const { platform, episodeLabel, when, parseTime } = useDesk()
  function elapsed({ snap, publishedAt }) {
    const ms = parseTime(snap?.capturedAt) - parseTime(publishedAt)
    if (!Number.isFinite(ms) || ms < 0) return '—'
    const hours = Math.floor(ms / 3600000)
    return hours >= 24 ? `${Math.floor(hours / 24)} 天 ${hours % 24} 小时` : hours ? `${hours} 小时` : '不足 1 小时'
  }
  const metrics = [...new Set(columns.flatMap(column => [...column.values.keys()]))]
  return <div className="table-wrap archive-matrix" tabIndex={0} role="region" aria-label="作品对比数据">
    <table aria-label="作品平台指标对比">
      <thead><tr><th scope="col">作品</th>{columns.map(({ key, work, id }) => <th scope="col" key={key}>
        <Action className="work-title-btn" data-work={work.id} data-edition={editionForPlatform(id)}>{work.title}</Action>
        <div className="work-sub">{[work.series, episodeLabel(work.episode)].filter(Boolean).join(' · ')}</div>
      </th>)}</tr></thead>
      <tbody>
        <tr><th scope="row">平台</th>{columns.map(({ key, base }) => <td key={key}>
          <span className="plat-cell"><Logo id={base} small />{platform(base)?.name ?? base}</span>
        </td>)}</tr>
        <tr><th scope="row">账号</th>{columns.map(({ key, work, id, snap }) => <td key={key}>{snap?.account || work.channels[id]?.account || '—'}</td>)}</tr>
        <tr><th scope="row">内容类型</th>{columns.map(({ key, kind }) => <td key={key}>{kinds[kind]}</td>)}</tr>
        <tr><th scope="row">发布 / 上架时间</th>{columns.map(({ key, publishedAt }) => <td key={key}>{when(publishedAt)}</td>)}</tr>
        <tr><th scope="row">采集时间</th>{columns.map(({ key, snap }) => <td key={key}>{snap ? when(snap.capturedAt) : '待采集'}</td>)}</tr>
        <tr><th scope="row">发布至采集时长</th>{columns.map(column => <td key={column.key}>{elapsed(column)}</td>)}</tr>
        {metrics.map(label => <tr key={label}><th scope="row">{label}</th>{columns.map(({ key, values, snap }) => {
          const value = values.get(label)
          return <td key={key}>{value?.text ?? '—'}
            {value?.capturedAt && value.capturedAt !== snap.capturedAt && <div className="work-sub">采集于 {when(value.capturedAt)}</div>}
            {value?.window && <div className="work-sub">{value.window}</div>}
          </td>
        })}</tr>)}
      </tbody>
    </table>
  </div>
}

export function ArchiveCompare({ works, filter, setFilter }) {
  const { catalog, episodeLabel, live, platform } = useDesk()
  const ids = filter.compareIds ?? []
  const chosen = React.useMemo(() => {
    const byId = new Map(catalog.works.map(work => [work.id, work]))
    return [...new Set(ids)].map(id => byId.get(id)).filter(Boolean)
  }, [catalog, ids])
  const columns = React.useMemo(() => comparisonColumns(chosen, catalog.snapshots, live), [chosen, catalog, live])
  const platforms = filter.comparePlatforms ?? []
  const visible = columns.filter(({ base, kind }) => (!platforms.length || platforms.includes(base)) &&
    (!filter.compareKind || kind === filter.compareKind))
  const select = compareIds => setFilter({ ...filter, compareIds })
  return <section id="results" className="archive-compare" aria-label="作品对比">
    <div className="filters">
      <strong>已选 {chosen.length} 部作品</strong>
      <Action disabled={!works.length || works.every(work => ids.includes(work.id))}
        onClick={() => select([...new Set([...ids, ...works.map(work => work.id)])])}>全选筛选结果（{works.length}）</Action>
      <Action disabled={!chosen.length} onClick={() => select([])}>清空选择</Action>
    </div>
    {works.length ? <div className="archive-picker" role="group" aria-label="选择对比作品">
      {works.map(work => <div key={work.id}>
        <input type="checkbox" aria-label={`对比 ${work.title}`} checked={ids.includes(work.id)} onChange={() => select(toggle(ids, work.id))} />
        <div><Action className="work-title-btn" data-work={work.id}>{work.title}</Action>
          <div className="work-sub">{[work.series, episodeLabel(work.episode)].filter(Boolean).join(' · ')}</div>
        </div>
      </div>)}
    </div> : <p className="empty-state">没有找到匹配的作品。</p>}
    {chosen.length > 0 && <>
      <div className="filter-pills" role="group" aria-label="已选作品">
        {chosen.map(work => <Action key={work.id} className="filter-pill" aria-label={`移除 ${work.title}`}
          onClick={() => select(toggle(ids, work.id))}>{work.title} ×</Action>)}
      </div>
      <div className="filters">
        <div className="filter-pills" role="group" aria-label="对比平台">
          {['', ...new Set([...columns.map(column => column.base), ...platforms])].map(id => {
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
      {visible.length ? <ComparisonTable columns={visible} /> : <p className="empty-state">当前范围暂无作品平台记录。</p>}
    </>}
  </section>
}
