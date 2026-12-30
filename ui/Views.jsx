import React from 'react'
import { ActionIcon, IconAction } from './FormControls'
import { Review } from './Review'
import { archiveMatches, workStage, workStages } from './work-archive.mjs'
import { archiveOrder } from './archive-order.mjs'
import { ArchiveCompare } from './ArchiveAnalytics'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { defaultChannelForBase, DialogHeader, Modal, publishPlatforms } from './DialogParts'
import { basePlatform } from '../content-key.mjs'
import { publishAction, nonVideo, materialKind, PlatformMaterial } from './PlatformMaterial'
import { scheduleLabels } from './publish-schedule.mjs'
import { PublicationSync } from './PublicationSync'
import { WorkAlerts } from './WorkMonitor'
import { AdvancedBots, isBasePlatform, allChannelsAwaitReview, platformStateChoices, Cover, WorkChannelPills, Logo, useDesk } from './shared'
import { Action, FilterSelect, PageHead } from './ViewParts'
import { Calendar } from './Calendar'

export { Calendar }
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

function matchesPlatform(id, filter) {
  return !filter || id === filter || basePlatform(id) === filter
}

function WorkMenu({ work, archived, channel }) {
  const advanced = React.useContext(AdvancedBots)
  const desk = useDesk()
  const trigger = React.useRef(null)
  const canPublish = work.deliveryStage !== 'review' && publishPlatforms(work, desk).length > 0
  const item = (label, action) => <Menu.Item asChild onSelect={() => trigger.current?.focus({ preventScroll: true })}>
    <Action className="filter-select-item" {...action}>{label}</Action>
  </Menu.Item>
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><Action ref={trigger} className="work-more desk-icon" data-work-menu={work.id} aria-label={`更多操作 · ${work.title}`}>
      <ActionIcon name="more" />
    </Action></Menu.Trigger>
    <Menu.Portal><Menu.Content className="filter-select-content work-menu" align="end" sideOffset={4} collisionPadding={8}>
      {item('AI 草稿', { 'data-work':work.id, 'data-tab':'drafts' })}
      {advanced && !archived && item('交接给 Bot', { 'data-handoff-work':work.id })}
      {canPublish && item('发布到其他平台', publishAction(work))}
      {item('登记', { 'data-edit':work.id, 'data-channel':channel })}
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
  const status = allChannelsAwaitReview(work) ? '已提交' : entries.length ? `${done.length}/${entries.length} 已发` : '暂无平台'
  const time = next ? `${next.label} ${shortDate(next.at)}` : date ? shortDate(date).slice(0,5) : ''
  return <span className="work-summary">{[!compact && work.series, status, time].filter(Boolean).join(' · ')}</span>
}

function MaterialPreview({ work, entries }) {
  const { platform } = useDesk()
  const [open, setOpen] = React.useState(false)
  const trigger = React.useRef(null)
  const materials = entries.filter(({ id }) => nonVideo(work,id))
  if (!materials.length) return null
  return <>
    <IconAction ref={trigger} icon="preview" label="预览素材" aria-haspopup="dialog" onClick={() => setOpen(true)} />
    {open && <Modal id="card-material" titleId="card-material-title" className="dialog-md" setDialog={() => setOpen(false)}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
      <DialogHeader id="card-material" titleId="card-material-title" title={work.title} />
      <div className="dialog-body">{materials.map(({id}) => <PlatformMaterial key={id} work={work} id={id}
        strip={materialKind(work,id) === 'image_set'} label={id === 'wechat' ? undefined : platform(id)?.name} />)}</div>
    </Modal>}
  </>
}

function DistributionCard({ work, archived, platformId, columns, all }) {
  const desk = useDesk()
  const { episodeLabel, platform } = desk
  const entries = all.filter(({ id }) => matchesPlatform(id, platformId))
  const channel = platformId ? entries[0]?.id : undefined
  return <article className="distribution-card" aria-label={work.title}>
    <Action className="distribution-card-media" data-work={work.id} aria-label={`查看作品 · ${work.title}`}>
      <Cover work={work} className="distribution-card-cover" />
      {work.episode && <span className="work-corner">{episodeLabel(work.episode)}</span>}
    </Action>
    <div className="distribution-card-body">
      <h2><Action className="work-title-btn" data-work={work.id}>{work.title}</Action></h2>
      <WorkAlerts workId={work.id} />
      <WorkSummary work={work} entries={all} />
    </div>
    <div className="distribution-card-platforms">
      {columns.map(id => {
        const group = entries.filter(entry => basePlatform(entry.id) === id)
        if (group.length) {
          return <div key={id} className="matrix-cell" data-platform-column={id}>
            <WorkChannelPills work={work} entries={group} />
          </div>
        }
        const quick = defaultChannelForBase(work, id, desk)
        return <div key={id} className={`matrix-cell${quick ? ' is-addable' : ''}`} data-platform-column={id}>
          {quick && <Action className="matrix-add" aria-label={`发布《${work.title}》到${platform(quick)?.name ?? id}`}
            {...publishAction(work, quick)}>＋</Action>}
        </div>
      })}
      {!entries.length && <span className="gpill">暂未关联平台</span>}
    </div>
    <div className="distribution-card-actions">
      <MaterialPreview work={work} entries={entries} />
      <IconAction icon="info" label="详情" data-work={work.id} />
      <WorkMenu work={work} archived={archived} channel={channel} />
    </div>
  </article>
}

const stages = [
  ['ready', '待发布', status => ['prepared', 'pending'].includes(status)],
  ['scheduled', '已排期', status => ['planned', 'booked'].includes(status) || Object.hasOwn(scheduleLabels, status)],
  ['review', '待审核', status => ['queued', 'review'].includes(status)],
]

export function Distribution({ filter = {}, setFilter, publicationSync, preserveEditingFocus, calendarMonth, setCalendarMonth }) {
  const { catalog, seriesNames, distributionEntries, live, platform, platformShortNames, matchesWork, byActivity } = useDesk()
  const calendar = filter.view === 'calendar'
  const all = catalog.works
  const records = new Map(all.map(work => [work, distributionEntries(work)]))
  const channelEntries = work => records.get(work)
  const slots = all.flatMap(channelEntries)
  const platforms = catalog.platforms.filter(item => isBasePlatform(item) || slots.some(entry => entry.id === item.id))
  const stage = stages.find(([id]) => id === filter.stage)?.[2]
  const matchesEntry = ({ id, status }) => matchesPlatform(id, filter.platform) &&
    (!filter.status || status === filter.status) && (!stage || stage(status))
  const query = (filter.query ?? '').trim().toLowerCase()
  const archived = filter.scope === 'archived'
  const showAll = filter.scope === 'all' && !stage
  const candidates = all.filter(work => {
    if (filter.series && work.series !== filter.series) return false
    const entries = channelEntries(work)
    if (filter.platform && !entries.some(entry => matchesPlatform(entry.id, filter.platform))) return false
    if (!query) return true
    const channels = entries.map(({ id, channel }) => `${platform(id)?.name ?? id} ${channel.account ?? ''} ${channel.note ?? ''}`).join(' ')
    return matchesWork(work, query, channels)
  })
  const completed = work => {
    const channels = channelEntries(work)
    return channels.length > 0 && channels.every(({ channel }) => live.has(channel.status))
  }
  const matching = candidates.filter(work => !filter.status || channelEntries(work).some(entry =>
    matchesPlatform(entry.id, filter.platform) && entry.status === filter.status))
  const archiveCount = matching.filter(completed).length
  const works = archiveOrder(matching.filter(work => (showAll || completed(work) === archived) &&
    (!stage || channelEntries(work).some(matchesEntry))), byActivity)
  const ids = new Set(works.flatMap(channelEntries).filter(entry => matchesPlatform(entry.id, filter.platform)).map(entry => basePlatform(entry.id)))
  const columns = [...new Set([...platforms.map(item => basePlatform(item.id)), ...ids])].filter(id => ids.has(id))

  return <div className="publish-board">
    <PageHead title="发布" actions={<>
      <nav className="filter-pills" aria-label="发布视图">
        <a href="#distribution" className={`filter-pill${calendar ? '' : ' on'}`} aria-current={!calendar ? 'page' : undefined} aria-label="列表"><ActionIcon name="list" /></a>
        <a href="#calendar" className={`filter-pill${calendar ? ' on' : ''}`} aria-current={calendar ? 'page' : undefined} aria-label="日历"><ActionIcon name="calendar" /></a>
      </nav>
      <IconAction icon="account" label="新增账号" data-add-account="" />
      <Action id="new-plan" className="btn btn-primary btn-sm" data-open-plan="">＋ 登记计划</Action>
    </>} />
    <PublicationSync sync={publicationSync} preserveEditingFocus={preserveEditingFocus} />
    <div className="filters publish-filters">
      <div className="filter-pills" role="group" aria-label="发布计划范围">
        <Action className={`filter-pill${showAll ? ' on' : ''}`} aria-pressed={showAll}
          onClick={() => setFilter({ ...filter, stage:'', scope:'all' })}>全部 ({matching.length})</Action>
        <Action className={`filter-pill${archived || stage || showAll ? '' : ' on'}`} aria-pressed={!archived && !stage && !showAll}
          onClick={() => setFilter({ ...filter, stage: '', scope: 'active' })}>进行中 ({matching.length - archiveCount})</Action>
        {stages.map(([id, label, test]) => {
          const count = candidates.filter(work => !completed(work) && channelEntries(work).some(entry =>
            matchesPlatform(entry.id, filter.platform) && test(entry.status))).length
          if (!count && filter.stage !== id) return null
          return <Action key={id} className={`filter-pill${filter.stage === id ? ' on' : ''}`} aria-pressed={filter.stage === id}
            onClick={() => setFilter({ ...filter, scope: '', status: '', stage: filter.stage === id ? '' : id })}>{label} ({count})</Action>
        })}
        <Action className={`filter-pill${archived ? ' on' : ''}`} aria-pressed={archived}
          onClick={() => setFilter({ ...filter, stage: '', scope: 'archived' })}>已归档 ({archiveCount})</Action>
      </div>
      <Search filter={filter} setFilter={setFilter} />
      <FilterSelect filter={filter} setFilter={setFilter} name="series" label="按系列筛选"
        choices={ [['', '全部系列'], ...seriesNames().map(name => [name, name])] } />
      <FilterSelect filter={filter} setFilter={setFilter} name="platform" label="按包含平台筛选"
        choices={ [['', '全部平台'], ...platforms.map(item => [item.id, item.name])] } />
      <FilterSelect filter={filter} setFilter={next => setFilter({ ...next, stage: '' })} name="status" label="按包含状态筛选"
        choices={ [['', '全部状态'], ...platformStateChoices({ ...catalog.states, planned: '仅计划', ...scheduleLabels }, filter.platform).filter(([id]) => !['approved', 'listed'].includes(id))] } />
      {(filter.query || filter.platform || filter.status || filter.series || stage) ?
        <Action className="btn btn-pill btn-sm" data-clear-filter="" onClick={event => {
          event.preventDefault()
          setFilter({ view: filter.view, scope: filter.scope })
        }}>清空筛选</Action> : null}
    </div>
    {calendar ? <Calendar calendarMonth={calendarMonth} setCalendarMonth={setCalendarMonth} works={works}
      entriesFor={work => channelEntries(work).filter(matchesEntry)} /> :
      <div id="results">{works.length ? <section className="distribution-grid publish-matrix" aria-label={archived ? '已归档作品' : '进行中作品'}
        style={{ '--platform-count': Math.max(1, columns.length) }}>
        <div className="matrix-head"><span>作品</span><div className="matrix-columns">
          {columns.map(id => <span key={id}>{platformShortNames[id] ?? platform(id)?.name ?? id}</span>)}
        </div><span>操作</span></div>
        {works.map(work => <DistributionCard key={work.id} work={work} all={channelEntries(work)} archived={completed(work)} platformId={filter.platform} columns={columns} />)}
      </section> : <p className="empty-state">没有符合筛选条件的作品。</p>}</div>}
  </div>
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

export function ArchiveCard({ work, singleSeries }) {
  const desk = useDesk()
  const { distributionEntries, publishBlocked, episodeLabel, live } = desk
  const entries = distributionEntries(work)
  const stage = workStage(work, entries, live)
  const hasReady = work.deliveryStage !== 'review' && entries.some(({ channel, schedule }) => !schedule && !publishBlocked.has(channel.status))
  const canDistribute = work.deliveryStage !== 'review' && publishPlatforms(work, desk).length > 0
  const caption = [(!singleSeries || !work.episode) && work.series, work.episode && episodeLabel(work.episode)].filter(Boolean).join(' · ')
  return <article className="archive-card" aria-label={work.title}>
    <div className="archive-cover-wrap">
      <Action className="archive-open" data-work={work.id} aria-label={`查看作品 · ${work.title}`}><Cover work={work} className="archive-cover" /></Action>
      {caption && <span className="work-corner">{caption}</span>}
      <ArchivePlatforms entries={entries} />
    </div>
    <div className="archive-body">
      <h2><Action className="work-title-btn" data-work={work.id}>{work.title}</Action></h2>
      <WorkAlerts workId={work.id} />
      <div className="archive-foot">
        <span className="archive-stage">{workStages[stage]}</span>
        <WorkSummary work={work} entries={entries} compact />
        {hasReady ? <Action className="text-button launch-btn" {...publishAction(work)}>发布</Action>
          : canDistribute && <Action className="text-button launch-btn" {...publishAction(work)}>分发</Action>}
        <WorkMenu work={work} />
      </div>
    </div>
  </article>
}

export function Archive({ filter = {}, setFilter }) {
  // Legacy callers can still supply a view directly. Workbench routes these hashes to Analytics.
  if (filter.view === 'analytics') return <Review filter={filter} setFilter={setFilter} />
  if (filter.view === 'compare') return <ArchiveWorks compare filter={filter} setFilter={setFilter} />
  return <>
    <PageHead title="作品" actions={<Action className="btn btn-primary" data-create="">＋ 新建作品</Action>} />
    <ArchiveWorks filter={filter} setFilter={setFilter} />
  </>
}

export function ArchiveWorks({ compare, filter = {}, setFilter }) {
  const desk = useDesk()
  const { catalog, seriesNames, worksFor } = desk
  const list = archiveMatches(desk, filter, compare)
  const layout = filter.layout === 'list' ? 'list' : 'grid'
  const series = [['', '全部', catalog.works.length], ...seriesNames().map(name => [name, name, worksFor(name).length])]
  return <>
    <div className="filters">
      <div className="filter-pills" role="group" aria-label="按系列筛选">
        {series.map(([name, label, count]) => <Action key={name} data-series-pill={name} aria-pressed={(filter.series ?? '') === name}
          className={`filter-pill${(filter.series ?? '') === name ? ' on' : ''}`} onClick={event => {
            event.preventDefault()
            setFilter({ ...filter, series: name })
          }}>{label} ({count})</Action>)}
      </div>
      {!compare && <>
        <FilterSelect name="stage" label="按作品阶段筛选" filter={filter} setFilter={setFilter}
          choices={[[ '', '全部阶段' ], ...Object.entries(workStages)]} />
        <div className="filter-pills" role="group" aria-label="作品布局">
          {['grid', 'list'].map(id => <Action key={id} className={`filter-pill${layout === id ? ' on' : ''}`}
            aria-pressed={layout === id} onClick={() => setFilter({ ...filter, layout: id })}>{id === 'grid' ? '网格' : '列表'}</Action>)}
        </div>
      </>}
      <Search filter={filter} setFilter={setFilter} />
    </div>
    {compare ? <ArchiveCompare works={list} filter={filter} setFilter={setFilter} /> : <ArchiveList layout={layout} list={list} singleSeries={Boolean(filter.series)} />}
  </>
}

function ArchiveList({ list, singleSeries, layout }) {
  return <div id="results">{list.length ? <section className={`archive-${layout}`} aria-label={`作品（${list.length}）`}>
    {list.map(work => <ArchiveCard key={work.id} work={work} singleSeries={singleSeries} />)}
  </section> : <p className="empty-state">没有找到匹配的作品。</p>}</div>
}
