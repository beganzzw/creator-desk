import React from 'react'
import { BarSvg, Logo, latestSnapshots, useDesk } from './shared'
import { Action, FilterSelect, Kpi, MiniCover, PageHead, WorkCardHeading, groupByWork } from './ViewParts'
import TrafficSync, { metricChange, metricText } from './TrafficSync'

const matrixColumns = [
  ['曝光数', '#0071e3'], ['观看数', '#ff2442'], ['封面点击率', '#0071e3'],
  ['平均观看时长', '#0071e3'], ['完播率', '#1f9d4c'],
]
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

function total(items, metric) {
  const counts = items.map(snap => snap.metrics[metric]).filter(Number.isFinite)
  return counts.length ? number.format(counts.reduce((sum, value) => sum + value, 0)) : '—'
}

function latestCoverage(items, metric) {
  const known = items.filter(snap => Number.isFinite(snap.metrics[metric])).length
  return known === items.length ? `${items.length} 件作品 · 最近快照` : `${items.length} 件作品 · ${known} 件有数值`
}

function ReviewMatrix({ snapshots }) {
  const { workById, shortDate } = useDesk()
  if (!snapshots.length) return null
  const maxima = matrixColumns.map(([metric]) => Math.max(1, ...snapshots.map(snap => snap.metrics[metric]).filter(Number.isFinite)))
  return <section className="panel table-panel">
    <div className="table-head-pad"><h3>各作品小红书指标</h3><span className="note">每件作品取最近一次采集，细条按同列最高值对照</span></div>
    <div className="table-wrap"><table>
      <thead><tr>
        <th>期数与标题</th>
        {matrixColumns.map(([metric]) => <th key={metric} className="num-col">{metric}</th>)}
        <th className="num-col">赞 / 评 / 藏</th>
      </tr></thead>
      <tbody>{snapshots.map(snap => {
        const work = workById(snap.workId)
        const reactions = ['点赞数', '评论数', '收藏数']
        return <tr key={snap.workId}>
          <td><div className="work-cell">
            <MiniCover work={work} fallback={work?.episode ?? snap.workId} hidePlaceholder={false} />
            <div>
              <Action className="work-title-btn" data-work={snap.workId}>{work?.title ?? snap.workId}</Action>
              <div className="work-sub">{work?.episode ? `第 ${work.episode} 期 · ` : ''}采集于 {shortDate(snap.capturedAt)}</div>
            </div>
          </div></td>
          {matrixColumns.map(([metric, fill], index) => {
            const value = metricText(snap, metric)
            return <td key={metric} className="num-col">
              {metric === '观看数' ? <strong>{value}</strong> : value}
              {Number.isFinite(snap.metrics[metric]) && <BarSvg ratio={snap.metrics[metric] / maxima[index]} fill={fill} className="cell-bar" />}
            </td>
          })}
          <td className="num-col">{reactions.map(name => metricText(snap, name)).join(' / ')} {reactions.every(name => Number.isFinite(snap.metrics[name])) &&
            <span className="work-sub">({number.format(reactions.reduce((sum, name) => sum + snap.metrics[name], 0))})</span>}</td>
        </tr>
      })}</tbody>
    </table></div>
  </section>
}

function Snapshot({ snap, previous, work }) {
  const { platform, parseTime, when } = useDesk()
  const age = parseTime(snap.capturedAt) - parseTime(work?.channels[snap.platform]?.publishedAt)
  const ageText = Number.isFinite(age) && age >= 0
    ? (age < 3_600_000 ? `发布后约 ${Math.round(age / 60_000)} 分钟采集` : `发布后约 ${(age / 3_600_000).toFixed(1)} 小时采集`)
    : ''
  return <div className="review-plat-block">
    <div className="review-head">
      <div className="plat-cell"><Logo id={snap.platform} small /><span>{platform(snap.platform)?.name ?? snap.platform}</span></div>
      <time>{when(snap.capturedAt)}{ageText && ` · ${ageText}`}</time>
    </div>
    <dl>{Object.keys(snap.metrics).map(name => {
      const change = metricChange(snap, previous, name)
      return <div key={name}><dt>{name}</dt><dd>{metricText(snap, name)}{change && <small>{change}</small>}</dd></div>
    })}</dl>
    {snap.source && <div className="review-foot">{snap.source.href
      ? <a className="asset-link" href={snap.source.href} target="_blank" rel="noopener noreferrer">{snap.source.title || '采集来源'}</a>
      : <span className="work-sub">{snap.source.title || (typeof snap.source === 'string' ? snap.source : '')}</span>}</div>}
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

export function Review({ filter = {}, setFilter, request, refresh }) {
  const { catalog, descriptions, platform, parseTime } = useDesk()
  const { snapshots } = catalog
  const recentFirst = (a, b) => parseTime(b.capturedAt) - parseTime(a.capturedAt) || a.workId.localeCompare(b.workId)
  const latest = latestSnapshots(snapshots).sort(recentFirst)
  const xhs = latest.filter(snap => snap.platform === 'xhs')
  const channels = latest.filter(snap => snap.platform === 'channels')
  const stickers = latest.filter(snap => snap.platform === 'stickers')
  const platformIds = [...new Set(snapshots.map(snap => snap.platform))]
  const active = filter.platform ?? ''
  const filtered = snapshots.filter(snap => !active || snap.platform === active).sort(recentFirst)
  const groups = groupByWork(filtered)
  const choices = [['', '全部平台'], ...platformIds.map(id => [id, platform(id)?.name ?? id])]
  return <>
    <PageHead title="数据复盘">{descriptions.review}</PageHead>
    <section className="g4" aria-label="已归档数据总览">
      <Kpi label="小红书合计观看" value={total(xhs, '观看数')}>{latestCoverage(xhs, '观看数')}</Kpi>
      <Kpi label="视频号合计播放" value={total(channels, '播放次数')}>{latestCoverage(channels, '播放次数')}</Kpi>
      <Kpi label="表情包累计发送" value={total(stickers, '累计发送')}>{latestCoverage(stickers, '累计发送')} · {total(stickers, '累计下载')} 次下载</Kpi>
      <Kpi label="已归档数据快照" value={snapshots.length}>含首轮数据与历次采集</Kpi>
    </section>
    <TrafficSync request={request} refresh={refresh} />
    <ReviewMatrix snapshots={xhs} />
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="按平台筛选快照">
        {choices.map(([id, label]) => <Action key={id} className={`filter-pill${active === id ? ' on' : ''}`} aria-pressed={active === id}
          data-review-plat={id} onClick={event => {
            event.preventDefault()
            setFilter({ ...filter, platform: id })
          }}>{id ? label : '全部快照'} ({id ? snapshots.filter(snap => snap.platform === id).length : snapshots.length})</Action>)}
      </div>
      <FilterSelect name="platform" label="按平台筛选" choices={choices} filter={filter} setFilter={setFilter} />
    </div>
    <div id="results">{groups.size ? <section className="review-work-grid">
      {[...groups].map(([workId, snaps]) => <WorkHistory key={workId} workId={workId} snapshots={snaps} />)}
    </section> : <p className="empty-state">当前平台暂无归档数据快照。</p>}</div>
  </>
}
