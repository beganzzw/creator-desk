import React from 'react'
import { Review } from './Review'
import { archiveOrder } from './archive-order.mjs'
import { ArchiveCompare } from './ArchiveAnalytics'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { DialogHeader, Modal } from './DialogParts'
import { basePlatform } from '../content-key.mjs'
import { publishAction, nonVideo, materialKind, PlatformMaterial } from './PlatformMaterial'
import { scheduleLabels } from './publish-schedule.mjs'
import { PublicationSync } from './PublicationSync'
import { isBasePlatform, allChannelsAwaitReview, platformStateChoices, StickerListingLink, Cover, WorkChannelPills, Logo, useDesk } from './shared'
import { Action, FilterSelect, Kpi, PageHead, StickerSyncControl } from './ViewParts'

export { Calendar } from './Calendar'
export { AgentQueue } from './AgentQueue'

function Search({ filter, setFilter }) {
  const value = filter.query ?? ''
  return <label className="search-field">
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10.75 10.75L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
    <input className="filter-input" type="search" data-filter="query" aria-label="搜索作品"
      value={value} onChange={event => setFilter({ ...filter, query: event.target.value })} />
    {value && <button type="button" className="search-clear" aria-label="清空搜索" onClick={() => setFilter({ ...filter, query: '' })}>×</button>}
  </label>
}

function stickerListingInfo(work) {
  const sticker = work.channels.stickers
  if (!sticker || Object.keys(work.channels).length !== 1) return ''
  if (sticker.status === 'approved') return '待上架'
  if (sticker.status !== 'listed') return ''
  if (!sticker.publishedAt) return '已上架 · 上架日期待确认'
  const label = sticker.publishedAt.length === 10 ? '上架日期' : '上架时间'
  return `${label} ${sticker.publishedAt.replace('T', ' ')}`
}

function matchesPlatform(id, filter) {
  return !filter || id === filter || basePlatform(id) === filter
}

function WorkMenu({ work, archived, channel }) {
  const trigger = React.useRef(null)
  const item = (label, action) => <Menu.Item asChild onSelect={() => trigger.current?.focus({ preventScroll: true })}>
    <Action className="filter-select-item" {...action}>{label}</Action>
  </Menu.Item>
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><Action ref={trigger} className="work-more" data-work-menu={work.id} aria-label={`更多操作 · ${work.title}`}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor">{[3,9,15].map(x => <circle key={x} cx={x} cy="9" r="1.6" />)}</svg>
    </Action></Menu.Trigger>
    <Menu.Portal><Menu.Content className="filter-select-content work-menu" align="end" sideOffset={4} collisionPadding={8}>
      {!archived && item('交接给 Bot', { 'data-handoff-work':work.id })}
      {!archived && item('登记', { 'data-edit':work.id, 'data-channel':channel })}
      {item('数据复盘', { 'data-review-work':work.id })}
      {item('存储管理', { 'data-storage-work':work.id })}
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}

function WorkSummary({ work, entries, compact = false }) {
  const { live, shortDate } = useDesk()
  const done = entries.filter(e => live.has(e.channel.status))
  const next = entries.map(({ schedule, channel }) => schedule ?? (channel.status === 'planned' && channel.scheduledAt
    ? { label:'仅计划', at:channel.scheduledAt } : null)).filter(Boolean).sort((a,b) => a.at.localeCompare(b.at))[0]
  const date = done.map(e => e.channel.publishedAt).filter(Boolean).sort().at(-1)
  const sticker = stickerListingInfo(work)
  const status = sticker || (allChannelsAwaitReview(work) ? '已提交' : entries.length ? `${done.length}/${entries.length} 已发` : '暂无平台')
  const time = next ? `${next.label} ${shortDate(next.at)}` : !sticker && date ? shortDate(date).slice(0,5) : ''
  return <span className="work-summary">{[!compact && work.series, status, time].filter(Boolean).join(' · ')}</span>
}

function MaterialPreview({ work, entries }) {
  const { platform } = useDesk()
  const [open, setOpen] = React.useState(false)
  const trigger = React.useRef(null)
  const materials = entries.filter(({ id }) => nonVideo(work,id))
  if (!materials.length) return null
  return <>
    <Action ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>预览素材</Action>
    {open && <Modal id="card-material" titleId="card-material-title" className="dialog-md" setDialog={() => setOpen(false)}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
      <DialogHeader id="card-material" titleId="card-material-title" title={work.title} />
      <div className="dialog-body">{materials.map(({id}) => <PlatformMaterial key={id} work={work} id={id}
        strip={materialKind(work,id) === 'image_set'} label={id === 'wechat' ? undefined : platform(id)?.name} />)}</div>
    </Modal>}
  </>
}

function DistributionCard({ work, archived, platformId }) {
  const { distributionEntries, episodeLabel } = useDesk()
  const all = distributionEntries(work)
  const entries = all.filter(({ id }) => matchesPlatform(id, platformId))
  const channel = platformId ? entries[0]?.id : work.channels.stickers?.status === 'approved' ? 'stickers' : undefined
  return <article className="distribution-card" aria-label={work.title}>
    <Action className="distribution-card-media" data-work={work.id} aria-label={`查看作品 · ${work.title}`}>
      <Cover work={work} className="distribution-card-cover" />
      {work.episode && <span className="work-corner">{episodeLabel(work.episode)}</span>}
    </Action>
    <div className="distribution-card-body">
      <h2><Action className="work-title-btn" data-work={work.id}>{work.title}</Action></h2>
      <WorkSummary work={work} entries={all} />
    </div>
    <div className="distribution-card-platforms"><WorkChannelPills work={work} entries={entries} /></div>
    <div className="distribution-card-actions">
      <StickerListingLink work={work} />
      <MaterialPreview work={work} entries={entries} />
      <Action data-work={work.id}>详情</Action>
      <WorkMenu work={work} archived={archived} channel={channel} />
    </div>
  </article>
}

export function Distribution({ filter = {}, setFilter, stickerSync, publicationSync, preserveEditingFocus }) {
  const { catalog, seriesNames, distributionEntries: channelEntries, live, liveCount, platform,
    matchesWork, byActivity } = useDesk()
  const all = catalog.works
  const slots = all.flatMap(channelEntries)
  const platforms = catalog.platforms.filter(item => isBasePlatform(item) || slots.some(entry => entry.id === item.id))
  const ready = status => ['prepared', 'pending'].includes(status)
  const countWorks = test => all.filter(work => channelEntries(work).some(entry => test(entry.status))).length
  const query = (filter.query ?? '').trim().toLowerCase()
  function setPlatformFilter(next) {
    if (next.platform && next.platform !== 'stickers' && next.status === 'approved') setFilter({ ...next, status: '' })
    else setFilter(next)
  }
  const archived = filter.scope === 'archived'
  const matching = all.filter(work => {
    if (filter.series && work.series !== filter.series) return false
    const entries = channelEntries(work)
    if (filter.platform && !entries.some(entry => matchesPlatform(entry.id, filter.platform))) return false
    if (filter.status && !entries.some(({ id, status }) =>
      matchesPlatform(id, filter.platform) && status === filter.status)) return false
    if (!query) return true
    const channels = entries.map(({ id, channel }) => `${platform(id)?.name ?? id} ${channel.account ?? ''} ${channel.note ?? ''}`).join(' ')
    return matchesWork(work, query, channels)
  })
  const completed = work => {
    const channels = channelEntries(work)
    return channels.length > 0 && channels.every(({ channel }) => live.has(channel.status))
  }
  const archiveCount = matching.filter(completed).length
  const works = archiveOrder(matching.filter(work => completed(work) === archived), byActivity)

  return <>
    <PageHead title="发布计划" actions={<StickerSyncControl stickerSync={stickerSync} preserveEditingFocus={preserveEditingFocus} />} />
    <PublicationSync sync={publicationSync} preserveEditingFocus={preserveEditingFocus} />
    <section className="g4 distribution-kpis" aria-label="作品分发统计">
      <Kpi label="待发布作品" value={countWorks(ready)}>共 {slots.filter(({ status }) => ready(status)).length} 个待发平台槽位</Kpi>
      <Kpi label="已排期作品" value={countWorks(status => ['planned', 'booked'].includes(status) || Object.hasOwn(scheduleLabels, status))}>
        {Object.entries({ ...scheduleLabels, booked: catalog.states.booked, planned: '仅计划' }).map(([status, label]) => {
          const count = countWorks(value => value === status)
          return count ? `${label} ${count}` : ''
        }).filter(Boolean).join(' · ')}
      </Kpi>
      <Kpi label="待审核作品" value={countWorks(status => ['queued', 'review'].includes(status))} />
      <Kpi label="待上架作品" value={all.filter(work => work.channels.stickers?.status === 'approved').length} />
      <Kpi label="已发布作品" value={all.filter(work => liveCount(work) > 0).length}>共 {slots.filter(({ channel }) => live.has(channel.status)).length} 条已发布/上架记录</Kpi>
    </section>
    <div className="filters">
      <Search filter={filter} setFilter={setFilter} />
      <FilterSelect filter={filter} setFilter={setFilter} name="series" label="按系列筛选"
        choices={ [['', '全部系列'], ...seriesNames().map(name => [name, name])] } />
      <FilterSelect filter={filter} setFilter={setPlatformFilter} name="platform" label="按包含平台筛选"
        choices={ [['', '全部平台'], ...platforms.map(item => [item.id, item.name])] } />
      <FilterSelect filter={filter} setFilter={setFilter} name="status" label="按包含状态筛选"
        choices={ [['', '全部状态'], ...platformStateChoices({ ...catalog.states, planned: '仅计划', ...scheduleLabels }, filter.platform)] } />
      {(filter.query || filter.platform || filter.status || filter.series) ?
        <Action className="btn btn-pill btn-sm" data-clear-filter="" onClick={event => {
          event.preventDefault()
          setFilter(archived ? { scope: 'archived' } : {})
        }}>清空筛选</Action> : null}
    </div>
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="发布计划范围">
        <Action className={`filter-pill${archived ? '' : ' on'}`} aria-pressed={!archived}
          onClick={() => setFilter({ ...filter, scope: '' })}>进行中 ({matching.length - archiveCount})</Action>
        <Action className={`filter-pill${archived ? ' on' : ''}`} aria-pressed={archived}
          onClick={() => setFilter({ ...filter, scope: 'archived' })}>已归档 ({archiveCount})</Action>
      </div>
    </div>
    <div id="results">{works.length ? <section className="distribution-grid" aria-label={archived ? '已归档作品' : '进行中作品'}>
      {works.map(work => <DistributionCard key={work.id} work={work} archived={archived} platformId={filter.platform} />)}
    </section> : <p className="empty-state">没有符合筛选条件的作品。</p>}</div>
  </>
}

function ArchivePlatforms({ entries }) {
  const { platform, live, catalog } = useDesk()
  const groups = new Map()
  for (const entry of entries) {
    const base = basePlatform(entry.id)
    if (!groups.has(base)) groups.set(base, [])
    groups.get(base).push(entry)
  }
  if (!groups.size) return null
  const description = entries.map(e => `${platform(e.id)?.name ?? e.id} ${e.schedule?.label ?? catalog.states[e.status] ?? e.status}`).join('，')
  return <span className="archive-platforms" role="img" aria-label={description}>
    {[...groups].slice(0,4).map(([id, items]) => {
      const count = items.filter(e => live.has(e.channel.status)).length
      return <span key={id} className={count === items.length ? 'complete' : count ? 'partial' : 'waiting'}><Logo id={id} small /></span>
    })}
    {groups.size > 4 && <b>+{groups.size - 4}</b>}
  </span>
}

function ArchiveCard({ work, singleSeries }) {
  const { distributionEntries, publishBlocked, episodeLabel } = useDesk()
  const entries = distributionEntries(work)
  const hasReady = entries.some(({ channel, schedule }) => !schedule && !publishBlocked.has(channel.status))
  const caption = [(!singleSeries || !work.episode) && work.series, work.episode && episodeLabel(work.episode)].filter(Boolean).join(' · ')
  return <article className="archive-card" aria-label={work.title}>
    <div className="archive-cover-wrap">
      <Action className="archive-open" data-work={work.id} aria-label={`查看作品 · ${work.title}`}><Cover work={work} className="archive-cover" /></Action>
      {caption && <span className="work-corner">{caption}</span>}
      <ArchivePlatforms entries={entries} />
    </div>
    <div className="archive-body">
      <h2><Action className="work-title-btn" data-work={work.id}>{work.title}</Action></h2>
      <div className="archive-foot">
        <WorkSummary work={work} entries={entries} compact />
        <StickerListingLink work={work} />
        {hasReady && <Action className="text-button launch-btn" {...publishAction(work)}>发布</Action>}
        <WorkMenu work={work} />
      </div>
    </div>
  </article>
}

const archiveViews = [['list', '作品列表'], ['analytics', '数据分析'], ['compare', '作品对比']]

export function Archive({ filter = {}, setFilter, request }) {
  const view = archiveViews.find(([id]) => id === filter.view)?.[0] ?? 'list'
  return <>
    <PageHead title="作品档案" actions={<Action className="btn btn-primary" data-create="">＋ 新建作品</Action>} />
    <div className="filter-pills" role="group" aria-label="作品档案视图">
      {archiveViews.map(([id, label]) => <Action key={id} className={`filter-pill${view === id ? ' on' : ''}`}
        aria-pressed={view === id} onClick={() => setFilter({ ...filter, view: id })}>{label}</Action>)}
    </div>
    {view === 'analytics'
      ? <Review filter={filter} setFilter={setFilter} />
      : <ArchiveWorks compare={view === 'compare'} filter={filter} setFilter={setFilter} />}
  </>
}

function ArchiveWorks({ compare, filter, setFilter }) {
  const { catalog, seriesNames, worksFor, matchesWork, byActivity } = useDesk()
  const query = (filter.query ?? '').trim().toLowerCase()
  const matches = worksFor(filter.series).filter(work => matchesWork(work, query))
  const list = compare ? matches.sort(byActivity) : archiveOrder(matches, byActivity)
  const series = [['', '全部', catalog.works.length], ...seriesNames().map(name => [name, name, worksFor(name).length])]
  return <>
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="按系列筛选">
        {series.map(([name, label, count]) => <Action key={name} data-series-pill={name}
          className={`filter-pill${(filter.series ?? '') === name ? ' on' : ''}`} onClick={event => {
            event.preventDefault()
            setFilter({ ...filter, series: name })
          }}>{label} ({count})</Action>)}
      </div>
      <Search filter={filter} setFilter={setFilter} />
    </div>
    {compare ? <ArchiveCompare works={list} filter={filter} setFilter={setFilter} /> : <ArchiveList list={list} singleSeries={Boolean(filter.series)} />}
  </>
}

function ArchiveList({ list, singleSeries }) {
  return <div id="results">{list.length ? <section className="archive-grid">
    {list.map(work => <ArchiveCard key={work.id} work={work} singleSeries={singleSeries} />)}
  </section> : <p className="empty-state">没有找到匹配的作品。</p>}</div>
}
