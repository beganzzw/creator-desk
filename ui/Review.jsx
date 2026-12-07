import React from 'react'
import { BarSvg, Logo, useDesk } from './shared'
import { Action, FilterSelect, Kpi, MiniCover, PageHead, WorkCardHeading, groupByWork } from './ViewParts'

const matrixColumns = [
  ['曝光数', '#0071e3'], ['观看数', '#ff2442'], ['封面点击率', '#0071e3'],
  ['平均观看时长', '#0071e3'], ['完播率', '#1f9d4c'],
]
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

function ReviewMatrix({ snapshots }) {
  const { workById, shortDate, formatMetric } = useDesk()
  const rows = [...snapshots].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.workId.localeCompare(a.workId))
  if (!rows.length) return null
  const maxima = matrixColumns.map(([metric]) => Math.max(1, ...rows.map(snap => snap.metrics[metric] ?? 0)))
  return <section className="panel table-panel">
    <div className="table-head-pad"><h3>各作品小红书指标</h3><span className="note">细条为该指标在本系列已归档期数中的相对占比</span></div>
    <div className="table-wrap"><table>
      <thead><tr>
        <th>期数与标题</th>
        {matrixColumns.map(([metric]) => <th key={metric} className="num-col">{metric}</th>)}
        <th className="num-col">赞 / 评 / 藏</th>
      </tr></thead>
      <tbody>{rows.map(snap => {
        const work = workById(snap.workId)
        const m = snap.metrics
        const likes = m['点赞数'] ?? 0
        const comments = m['评论数'] ?? 0
        const saves = m['收藏数'] ?? 0
        return <tr key={`${snap.workId}/${snap.capturedAt}`}>
          <td><div className="work-cell">
            <MiniCover work={work} fallback={work?.episode ?? snap.workId} hidePlaceholder={false} />
            <div>
              <Action className="work-title-btn" data-work={snap.workId}>{work?.title ?? snap.workId}</Action>
              <div className="work-sub">{work?.episode ? `第 ${work.episode} 期 · ` : ''}采集于 {shortDate(snap.capturedAt)}</div>
            </div>
          </div></td>
          {matrixColumns.map(([metric, fill], index) => {
            const value = formatMetric(metric, m[metric])
            return <td key={metric} className="num-col">
              {metric === '观看数' ? <strong>{value}</strong> : value}
              <BarSvg ratio={(m[metric] ?? 0) / maxima[index]} fill={fill} className="cell-bar" />
            </td>
          })}
          <td className="num-col">{likes} / {comments} / {saves} <span className="work-sub">({likes + comments + saves})</span></td>
        </tr>
      })}</tbody>
    </table></div>
  </section>
}

function Snapshot({ snap, work }) {
  const { platform, parseTime, when, formatMetric } = useDesk()
  const age = parseTime(snap.capturedAt) - parseTime(work?.channels[snap.platform]?.publishedAt)
  const ageText = Number.isFinite(age) && age >= 0
    ? (age < 3_600_000 ? `发布后约 ${Math.round(age / 60_000)} 分钟采集` : `发布后约 ${(age / 3_600_000).toFixed(1)} 小时采集`)
    : ''
  return <div className="review-plat-block">
    <div className="review-head">
      <div className="plat-cell"><Logo id={snap.platform} small /><span>{platform(snap.platform).name}</span></div>
      <time>采集 {when(snap.capturedAt)}{ageText && ` · ${ageText}`}</time>
    </div>
    <dl>{Object.entries(snap.metrics).map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{formatMetric(name, value)}</dd></div>)}</dl>
    <div className="review-foot">{snap.source?.href && <a className="asset-link" href={snap.source.href} target="_blank" rel="noopener noreferrer">{snap.source.title}</a>}</div>
  </div>
}

export function Review({ filter = {}, setFilter }) {
  const { catalog, descriptions, workById, platform } = useDesk()
  const { snapshots } = catalog
  const xhs = snapshots.filter(snap => snap.platform === 'xhs')
  const channels = snapshots.filter(snap => snap.platform === 'channels')
  const stickers = snapshots.filter(snap => snap.platform === 'stickers')
  const total = (items, metric) => number.format(items.reduce((sum, snap) => sum + (snap.metrics[metric] ?? 0), 0))
  const platformIds = [...new Set(snapshots.map(snap => snap.platform))]
  const active = filter.platform ?? ''
  const filtered = snapshots.filter(snap => !active || snap.platform === active)
    .sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || a.workId.localeCompare(b.workId))
  const groups = groupByWork(filtered)
  const choices = [['', '全部平台'], ...platformIds.map(id => [id, platform(id).name])]
  return <>
    <PageHead title="数据复盘">{descriptions.review}</PageHead>
    <section className="g4" aria-label="已归档数据总览">
      <Kpi label="小红书合计观看" value={total(xhs, '观看数')}>{xhs.length} 份后台快照（按口径单列）</Kpi>
      <Kpi label="视频号合计播放" value={total(channels, '播放次数')}>{channels.length} 份历史快照</Kpi>
      <Kpi label="表情包累计发送" value={total(stickers, '累计发送')}>{stickers.length} 份快照 · {total(stickers, '累计下载')} 次下载</Kpi>
      <Kpi label="已归档数据快照" value={snapshots.length}>保留平台原始指标与采集时间</Kpi>
    </section>
    <ReviewMatrix snapshots={xhs} />
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="按平台筛选快照">
        {choices.map(([id, label]) => <Action key={id} className={`filter-pill${active === id ? ' on' : ''}`}
          data-review-plat={id} onClick={event => {
            event.preventDefault()
            setFilter({ ...filter, platform: id })
          }}>{id ? label : '全部快照'} ({id ? snapshots.filter(snap => snap.platform === id).length : snapshots.length})</Action>)}
      </div>
      <FilterSelect name="platform" label="按平台筛选" choices={choices} filter={filter} setFilter={setFilter} />
    </div>
    <div id="results">{groups.size ? <section className="review-work-grid">
      {[...groups].map(([workId, snaps]) => <article key={workId} className="review-work-card">
        <WorkCardHeading workId={workId}>{snaps.length} 个平台快照</WorkCardHeading>
        {snaps.map(snap => <Snapshot key={`${snap.platform}/${snap.capturedAt}`} snap={snap} work={workById(workId)} />)}
      </article>)}
    </section> : <p className="empty-state">当前平台暂无归档数据快照。</p>}</div>
  </>
}
