import React from 'react'
import { allChannelsAwaitReview, stickerCheckedTime, Cover, WorkChannelPills, WorkProgressTag, Logo, useDesk } from './shared'
import { Action, FilterSelect, Kpi, MiniCover, PageHead, StickerSync } from './ViewParts'

export { Calendar } from './Calendar'
export { Review } from './Review'
export { AgentQueue } from './AgentQueue'

function Search({ filter, setFilter, placeholder }) {
  return <input className="filter-input" type="search" placeholder={placeholder} data-filter="query"
    value={filter.query ?? ''} onChange={event => setFilter({ ...filter, query: event.target.value })} />
}

function stickerListingDate(work) {
  const sticker = work.channels.stickers
  if (sticker?.status !== 'listed' || Object.keys(work.channels).length !== 1) return ''
  if (!sticker.publishedAt) return '已上架 · 上架日期待确认'
  const label = sticker.publishedAt.length === 10 ? '上架日期' : '上架时间'
  return `${label} ${sticker.publishedAt.replace('T', ' ')}`
}

function DistributionRow({ work }) {
  const { channelEntries, publishBlocked, live, releasedAt, when, episodeLabel, videoTime } = useDesk()
  const entries = channelEntries(work)
  const ready = entries.filter(({ channel }) => !publishBlocked.has(channel.status))
  const planned = entries.find(({ channel }) => channel.scheduledAt && !live.has(channel.status))
  const release = releasedAt(work)
  const sticker = work.channels.stickers
  const checkedAt = stickerCheckedTime(sticker?.stickerSync?.checkedAt)
  const latest = allChannelsAwaitReview(work) ? '等待平台审核' : planned ? `计划 ${when(planned.channel.scheduledAt)}` : release ? when(release) : '待安排'

  return <tr>
    <td><div className="work-cell">
      <MiniCover work={work} fallback={work.episode ?? work.series.slice(0, 2)} />
      <div>
        <Action className="work-title-btn" data-work={work.id}>{work.title}</Action>
        <div className="work-sub">{work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''}<WorkProgressTag work={work} /></div>
      </div>
    </div></td>
    <td><WorkChannelPills work={work} /></td>
    <td>{stickerListingDate(work) || latest}
      {sticker?.stickerSync?.lastUpdated && <div className="work-sub">平台最后更新 {sticker.stickerSync.lastUpdated}</div>}
      {sticker && <div className="work-sub">{checkedAt ? `微信表情最近核对 ${checkedAt}` : '微信表情尚无核对记录'}</div>}
      {work.videoUpdatedAt ? <div className="work-sub">{videoTime(work)}</div> : null}
    </td>
    <td><div className="row-actions">
      {ready.length === 1 && <Action className="text-button launch-btn" data-launch={work.id} data-channel={ready[0].id}>发布</Action>}
      {ready.length > 1 && <Action className="text-button launch-btn" data-choose-publish={work.id}>选择发布</Action>}
      {ready.length > 0 && <Action data-agent-pick={work.id}>交给 Agent</Action>}
      <Action data-edit={work.id}>登记</Action>
      <Action data-work={work.id}>详情</Action>
    </div></td>
  </tr>
}

export function Distribution({ filter = {}, setFilter, request, refresh, preserveEditingFocus }) {
  const { catalog, descriptions, seriesNames, channelEntries, live, liveCount, platform,
    matchesWork, workPriority, byActivity } = useDesk()
  const all = catalog.works
  const slots = all.flatMap(channelEntries)
  const ready = status => ['prepared', 'pending'].includes(status)
  const countWorks = test => all.filter(work => Object.values(work.channels).some(channel => test(channel.status))).length
  const query = (filter.query ?? '').trim().toLowerCase()
  const works = all.filter(work => {
    if (filter.series && work.series !== filter.series) return false
    if (filter.platform && !work.channels[filter.platform]) return false
    const entries = channelEntries(work)
    if (filter.status && !entries.some(({ id, channel }) =>
      (!filter.platform || id === filter.platform) && channel.status === filter.status)) return false
    if (!query) return true
    const channels = entries.map(({ id, channel }) => `${platform(id).name} ${channel.account ?? ''} ${channel.note ?? ''}`).join(' ')
    return matchesWork(work, query, channels)
  }).sort((a, b) => workPriority(a) - workPriority(b) || byActivity(a, b))

  return <>
    <PageHead title="发布计划">{descriptions.distribution}</PageHead>
    <section className="g4" aria-label="作品分发统计">
      <Kpi label="待发布作品" value={countWorks(ready)}>共 {slots.filter(({ channel }) => ready(channel.status)).length} 个待发平台槽位</Kpi>
      <Kpi label="已排期作品" value={countWorks(status => status === 'planned')}>已登记计划发布时间</Kpi>
      <Kpi label="待审核作品" value={countWorks(status => ['queued', 'review'].includes(status))}>已提交等待平台通过</Kpi>
      <Kpi label="已发布作品" value={all.filter(work => liveCount(work) > 0).length}>共 {slots.filter(({ channel }) => live.has(channel.status)).length} 条已发布/上架记录</Kpi>
    </section>
    <div className="filters">
      <Search filter={filter} setFilter={setFilter} placeholder="搜索作品、期号、系列或账号…" />
      <FilterSelect filter={filter} setFilter={setFilter} name="series" label="按系列筛选"
        choices={ [['', '全部系列'], ...seriesNames().map(name => [name, name])] } />
      <FilterSelect filter={filter} setFilter={setFilter} name="platform" label="按包含平台筛选"
        choices={ [['', '全部平台'], ...catalog.platforms.map(item => [item.id, item.name])] } />
      <FilterSelect filter={filter} setFilter={setFilter} name="status" label="按包含状态筛选"
        choices={ [['', '全部状态'], ...Object.entries(catalog.states)] } />
      {(filter.query || filter.platform || filter.status || filter.series) ?
        <Action className="btn btn-pill btn-sm" data-clear-filter="" onClick={event => {
          event.preventDefault()
          setFilter({})
        }}>清空筛选</Action> : null}
      <StickerSync albumCount={all.filter(work => work.channels.stickers).length}
        request={request} refresh={refresh} preserveEditingFocus={preserveEditingFocus} />
    </div>
    <div id="results">{works.length ? <section className="panel table-panel">
      <div className="table-wrap"><table>
        <thead><tr><th>作品</th><th>各平台状态与快捷发布</th><th>最近动态 / 排期</th><th>操作</th></tr></thead>
        <tbody>{works.map(work => <DistributionRow key={work.id} work={work} />)}</tbody>
      </table></div>
    </section> : <p className="empty-state">没有符合筛选条件的作品。</p>}</div>
  </>
}

function ArchiveCard({ work }) {
  const { catalog, channelEntries, publishBlocked, episodeLabel, platform, live, videoTime, releasedAt, shortDate } = useDesk()
  const entries = channelEntries(work)
  const hasReady = entries.some(({ channel }) => !publishBlocked.has(channel.status))
  const release = releasedAt(work)
  return <article className="archive-card">
    <div className="archive-cover-wrap">
      <Cover work={work} className="archive-cover" />
      <span className="archive-series-pill">{work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''}</span>
    </div>
    <div className="archive-body">
      <h2>{work.title}</h2>
      <div className="archive-channels">{entries.length ? entries.map(({ id, channel }) => {
        const status = channel.status
        const tone = live.has(status) ? 'live' : status === 'planned' ? 'planned' : ['prepared', 'queued', 'review'].includes(status) ? 'ready' : ''
        return <span key={id} className={`archive-ch-tag ${tone}`}><Logo id={id} small />{platform(id).name} · {catalog.states[status]}</span>
      }) : <span className="gpill">尚未登记平台</span>}</div>
      {work.videoUpdatedAt ? <div className="work-sub">{videoTime(work)}</div> : null}
      <div className="archive-foot">
        <span className="archive-time">{stickerListingDate(work) || (allChannelsAwaitReview(work) ? '已提交' : release ? shortDate(release) : '未发布')}</span>
        <div className="row-actions">
          {hasReady && <Action className="text-button launch-btn" data-choose-publish={work.id}>发布</Action>}
          {hasReady && <Action data-agent-pick={work.id}>交给 Agent</Action>}
          <Action data-work={work.id}>详情</Action>
        </div>
      </div>
    </div>
  </article>
}

export function Archive({ filter = {}, setFilter }) {
  const { catalog, descriptions, seriesNames, worksFor, matchesWork, byActivity } = useDesk()
  const query = (filter.query ?? '').trim().toLowerCase()
  const list = worksFor(filter.series).filter(work => matchesWork(work, query)).sort(byActivity)
  const series = [['', '全部', catalog.works.length], ...seriesNames().map(name => [name, name, worksFor(name).length])]
  return <>
    <PageHead title="作品档案" actions={<Action className="btn btn-primary" data-create="">＋ 新建作品</Action>}>{descriptions.archive}</PageHead>
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="按系列筛选">
        {series.map(([name, label, count]) => <Action key={name} data-series-pill={name}
          className={`filter-pill${(filter.series ?? '') === name ? ' on' : ''}`} onClick={event => {
            event.preventDefault()
            setFilter({ ...filter, series: name })
          }}>{label} ({count})</Action>)}
      </div>
      <Search filter={filter} setFilter={setFilter} placeholder="搜索作品、期号或选题…" />
    </div>
    <div id="results">{list.length ? <section className="archive-grid">
      {list.map(work => <ArchiveCard key={work.id} work={work} />)}
    </section> : <p className="empty-state">没有找到匹配的作品。</p>}</div>
  </>
}
