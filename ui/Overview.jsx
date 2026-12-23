import React from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { metricUnits, platformMetrics } from '../traffic-metrics.mjs'
import { Action, SelectControl } from './FormControls'
import { basePlatform } from '../content-key.mjs'
import { AdvancedBots, editionForPlatform, isBasePlatform, Logo, StickerListingLink, todayBeijing, useDesk } from './shared'
import { ArchiveCard } from './Views'
import { publishAction } from './PlatformMaterial'
import { aliasMap, canonicalAccount } from '../accounts.mjs'
import { accountOverview, followerReport } from './audience-metrics.mjs'
import { useTrafficSync } from './TrafficSync'

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const fmt = (n, approx = false) => n == null ? '—' : `${approx ? '约 ' : ''}${number.format(n)}`
const net = (n, approx) => n == null ? '—' : `${approx ? '约 ' : ''}${n > 0 ? '+' : ''}${number.format(n)}`
const isQueued = ({ channel }) => ['queued', 'review'].includes(channel.status)
const isPendingRelease = ({ channel }) => ['prepared', 'pending'].includes(channel.status)

function featuredCandidates(works, liveCount, byRecent) {
  const pending = works.filter(work => Object.values(work.channels).some(channel => channel.status === 'prepared'))
    .sort((a, b) => (b.videoUpdatedAt || 0) - (a.videoUpdatedAt || 0) || byRecent(a, b))
  const recent = works.filter(work => liveCount(work) > 0).sort(byRecent)
  const newestDelivery = pending.find(work => !liveCount(work))
  const picks = []
  for (const work of [newestDelivery, ...pending, ...recent]) {
    if (work && !picks.some(item => item.id === work.id)) picks.push(work)
    if (picks.length === 3) break
  }
  return picks.length ? picks : works.slice(0, 3)
}

function HeroPublishButton({ work, ready }) {
  const { platform } = useDesk()
  if (work.deliveryStage === 'review') {
    return <button type="button" className="btn btn-primary btn-sm" data-work={work.id}>查看审看版</button>
  }
  if (!ready.length && work.channels.stickers?.status === 'approved') return <StickerListingLink work={work} className="btn btn-primary btn-sm" />
  if (ready.length === 1) {
    const { id } = ready[0]
    return <button type="button" className="btn btn-primary btn-sm" {...publishAction(work, id)}>发布到 {platform(id).name}</button>
  }
  return (
    <button type="button" className={`btn ${ready.length ? 'btn-primary' : 'btn-soft'} btn-sm`} {...publishAction(work)}>
      {ready.length ? '选择平台发布' : '分发到更多平台'}
    </button>
  )
}

const seriesName = item => item.series?.trim() || '未分类'
const heroLabel = item => `${seriesName(item)} - ${item.title}`
function episodeNumber(item) {
  const label = String(item.episode || item.title.match(/^第\s*(\d+)\s*期/)?.[1] || '')
  const value = label.match(/^(?:第\s*)?(\d+)/)?.[1]
  if (value) return Number(value)
  const chinese = '一二三四五六七八九十'.indexOf(label.replace(/期$/, ''))
  return label && chinese >= 0 ? chinese + 1 : 0
}

function HeroCard({ catalog, heroWorkId, onHeroChange }) {
  const advanced = React.useContext(AdvancedBots)
  const { liveCount, byRecent, channelEntries, live, portraitCover, episodeLabel, platform, publishBlocked } = useDesk()
  const remembered = React.useRef(new Map())
  const touch = React.useRef(null)
  const { groups, featured } = React.useMemo(() => {
    const groups = Map.groupBy(catalog.works, seriesName)
    for (const list of groups.values()) list.sort((a, b) => episodeNumber(a) - episodeNumber(b) ||
      (a.videoUpdatedAt || 0) - (b.videoUpdatedAt || 0) || a.id.localeCompare(b.id))
    const featured = new Map()
    for (const item of featuredCandidates(catalog.works, liveCount, byRecent)) {
      if (!featured.has(seriesName(item))) featured.set(seriesName(item), item)
    }
    for (const [series, list] of groups) if (!featured.has(series)) featured.set(series, list.at(-1))
    return { groups, featured }
  }, [catalog.works, liveCount, byRecent])
  const work = catalog.works.find(item => item.id === heroWorkId) ?? featured.values().next().value
  if (!work) return <section className="panel focus-empty">暂无作品</section>
  const series = seriesName(work)
  const list = groups.get(series)
  const index = list.indexOf(work)
  const choices = [...featured].map(([key, fallback]) => key === series ? work :
    groups.get(key).find(item => item.id === remembered.current.get(key)) ?? fallback)
  const picks = choices.slice(0, 3)
  if (!picks.includes(work)) picks[2] = work
  function select(id) {
    remembered.current.set(series, work.id)
    onHeroChange(id)
  }
  function step(delta) {
    if (list.length > 1) select(list[(index + delta + list.length) % list.length].id)
  }
  function keyStep(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.target.closest('[role="combobox"], [role="listbox"]')) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      step(event.key === 'ArrowLeft' ? -1 : 1)
    }
  }
  function swipe(event) {
    const start = touch.current, end = event.changedTouches[0]
    touch.current = null
    if (!start || !end || start.id !== work.id || event.touches.length) return
    const dx = end.clientX - start.x, dy = end.clientY - start.y
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.6) step(dx < 0 ? 1 : -1)
  }

  const reviewing = work.deliveryStage === 'review'
  const entries = channelEntries(work)
  const published = liveCount(work)
  const ready = entries.filter(({ channel }) => ['prepared', 'planned'].includes(channel.status))
  const queued = entries.filter(isQueued).length
  const awaitingRelease = ready.length > 0 && !published
  let badge = queued ? `${queued} 项待审核` : '准备中'
  if (reviewing) badge = '待审看'
  else if (awaitingRelease) badge = `${ready.length} 平台待发`
  else if (work.channels.stickers?.status === 'approved') badge = '待上架'
  else if (published) badge = `${published}/${entries.length} 平台已发`

  const cover = portraitCover(work)
  const subtitle = [work.series, episodeLabel(work.episode)].filter(Boolean).join(' · ')

  return (
    <section className="panel hero" aria-label="焦点作品" onKeyDown={keyStep}>
      <div className="ctabs" role="group" aria-label="切换作品系列">
        {picks.map(item => {
          const hasReady = Object.values(item.channels).some(channel => channel.status === 'prepared')
          const dotClass = liveCount(item) ? 'ok' : hasReady ? 'warn' : 'wait'
          return <Action key={seriesName(item)} className={`ct${item === work ? ' on' : ''}`} data-hero={item.id}
            onClick={() => select(item.id)} aria-label={heroLabel(item)} aria-pressed={item === work}>
            <i className={dotClass} /><span>{heroLabel(item)}</span>
          </Action>
        })}
        {choices.length > 3 && <SelectControl className="hero-series-picker" menuClassName="hero-series-menu" label="全部系列"
          choices={choices.map(item => [item.id, heroLabel(item)])} value={work.id} onValueChange={select} />}
      </div>
      <div className="hero-body">
      {cover && <div className="amb" aria-hidden="true"><img className="amb-img" src={cover.href} alt="" /><div className="amb-mask" /></div>}
      <div className="stage" onTouchStart={event => {
        const point = event.touches[0]
        touch.current = event.touches.length === 1 ? { x: point.clientX, y: point.clientY, id: work.id } : null
      }} onTouchEnd={swipe} onTouchCancel={() => { touch.current = null }}>
        <div className="hero-art">
        <div className="cv" key={work.id}>
          {cover ? <img src={cover.href} alt="" decoding="async" /> : <div className="cv-fallback"><span>{work.series}</span><b>{work.title}</b></div>}
          <div className="glare" aria-hidden="true" />
          <span className={`tagz b${awaitingRelease ? ' warn' : ''}`}><i />{badge}</span>
        </div>
        </div>
        {list.length > 1 && <div className="hero-pager" role="group" aria-label={`${series}系列作品`}>
          <Action aria-label="同系列上一件作品" onClick={() => step(-1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg></Action>
          <span>{index + 1} / {list.length}</span>
          <Action aria-label="同系列下一件作品" onClick={() => step(1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg></Action>
        </div>}
      </div>
      <div className="inf">
        <h1 aria-live="polite" aria-atomic="true">{work.title}</h1>
        {subtitle && <p className="subt">{subtitle}</p>}
        <div className="plats">
          {entries.length === 0 && <span className="gpill">尚未关联渠道</span>}
          {entries.map(({ id, channel }) => {
            const name = platform(id).name
            const detail = catalog.states[channel.status] ?? channel.status
            const isReady = !reviewing && !publishBlocked.has(channel.status)
            const attrs = isReady ? publishAction(work, id) : { 'data-work': work.id, 'data-edition': editionForPlatform(id) }
            return (
              <button key={id} type="button" className={`pl${live.has(channel.status) ? ' is-live' : isReady ? ' is-ready' : ''}`} {...attrs}>
                <Logo id={id} small /><b>{name}</b><small>{detail}</small>
              </button>
            )
          })}
        </div>
        <div className="hero-foot">
          <div className="hero-btns">
            <Action className="btn btn-primary btn-sm" data-work={work.id} data-tab="creation" aria-haspopup="dialog">继续创作</Action>
            <HeroPublishButton work={work} ready={ready} />
            {advanced && !reviewing && <Action className="btn btn-soft btn-sm" data-enqueue-work={work.id} aria-haspopup="dialog">交给发布 Bot</Action>}
            {!reviewing && <button type="button" className="btn btn-pill btn-sm" data-work={work.id}>查看档案</button>}
          </div>
        </div>
      </div>
      </div>
    </section>
  )
}

function AccountMenu({ id, name }) {
  const trigger = React.useRef(null)
  const restore = () => trigger.current?.focus({ preventScroll: true })
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><Action ref={trigger} className="work-more" aria-label={`更多操作 · ${name}`}>
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="currentColor">{[3,9,15].map(x => <circle key={x} cx={x} cy="9" r="1.6" />)}</svg>
    </Action></Menu.Trigger>
    <Menu.Portal><Menu.Content className="filter-select-content work-menu" align="end" sideOffset={4} collisionPadding={8}>
      <Menu.Item asChild onSelect={restore}><Action className="filter-select-item" data-manage-accounts={id}>账号管理</Action></Menu.Item>
      <Menu.Item asChild onSelect={restore}><Action className="filter-select-item" data-goto="distribution" data-goto-platform={id}>发布计划</Action></Menu.Item>
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}

function PlatformAccounts({ catalog, overview, report, slots, aliases, login }) {
  const { live, platform, platformShortNames } = useDesk()
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  const accountsByPlatform = new Map()
  for (const row of overview.rows) {
    const base = basePlatform(row.platform)
    const accounts = accountsByPlatform.get(base) ?? new Map()
    const account = canonicalAccount(base, row.account, aliases)
    // Follower data belongs to the base account, even with multiple content types.
    if (!accounts.has(account) || row.platform === base) accounts.set(account, { ...row, account })
    accountsByPlatform.set(base, accounts)
  }
  const platforms = catalog.platforms.filter(p => isBasePlatform(p) && accountsByPlatform.has(p.id))
  const week = report.gains[1]
  function card(item) {
    const rows = slots.filter(row => basePlatform(row.id) === item.id)
    const published = rows.filter(({ channel }) => live.has(channel.status)).length
    const ready = rows.filter(row => !row.schedule && isPendingRelease(row)).length
    const queued = rows.filter(row => !row.schedule && isQueued(row)).length
    const approved = item.id === 'stickers' ? rows.filter(({ channel }) => channel.status === 'approved').length : 0
    const planned = rows.filter(row => row.schedule || ['planned','booked'].includes(row.status)).length
    const accounts = [...(accountsByPlatform.get(item.id)?.values() ?? [])]
    const followers = accounts.length && accounts.every(row => row.followers !== null)
      ? accounts.reduce((sum, row) => sum + row.followers, 0)
      : null
    const followersApprox = accounts.some(row => row.followersApprox)
    const week = accounts.length && accounts.every(row => row.weekDelta) ? accounts.reduce((sum, row) => sum + row.weekDelta.value, 0) : null
    const released = item.id === 'stickers' ? '已上架' : '已发'
    const counts = [[released, published, ''], ['待上架', approved, 'warn'], ['待发', ready, 'warn'], ['排期', planned, 'info'], ['待审', queued, '']]
    const primary = followers != null ? ['粉丝', followers] : counts.find(([, n]) => n > 0) ?? counts[0]
    const accountLabel = accounts.length === 1 ? accounts[0].account : `${accounts.length} 个账号`
    return (
      <article key={item.id} className="pac" style={{ '--brand': `var(--p-${item.id}, var(--t3))` }} data-platform={item.id} aria-label={`${name(item.id)} ${accounts.length} 个账号`}>
        <div className="pac-top">
          <Logo id={item.id} small />
          <button type="button" className="pac-name" data-goto="review" data-goto-platform={item.id} aria-label={`${name(item.id)} · ${accountLabel} · 复盘`}>{name(item.id)}</button>
          <AccountMenu id={item.id} name={name(item.id)} />
        </div>
        <span className="pac-account">{accountLabel}</span>
        <div className="focus-numbers">
          <div className="pac-num">{fmt(primary[1], followers != null && followersApprox)}<span className="pac-lab">{primary[0]}</span></div>
          {week != null && <span className="focus-gain" data-change={Math.sign(week)}>
            7 天 {net(week, accounts.some(row => row.weekDelta?.approximate))}
          </span>}
        </div>
        <div className="pac-foot">
          {counts.map(([label, value, tone]) => label !== primary[0] && (value || label === released) ?
            <span key={label} className={label === released ? '' : `pac-pending ${tone}`}>{label} <b>{value}</b></span> : null)}
          {login.has(item.id) && <strong className="pac-login">待登录</strong>}
        </div>
      </article>
    )
  }
  return <section aria-label="各平台与账号" className="focus-accounts">
    <div className="focus-head">
      <h2>平台账号</h2>
      <span className="focus-stat">粉丝合计 <b>{fmt(report.latest.total, report.latest.approximate)}</b> · {report.latest.rows.length} 个账号</span>
      <span className="focus-stat" data-change={Math.sign(week.total)}>近 7 天净增 <b>{net(week.total, week.approximate)}</b> · {week.rows.length} 个可比账号</span>
      <button type="button" className="text-button" data-add-account="">新增账号</button>
      <a className="link-more" href="#analytics">运营概况 ›</a>
    </div>
    {!!platforms.length && <div className="pac-grid">{platforms.map(card)}</div>}
  </section>
}

function useAudience(catalog) {
  const [today, setToday] = React.useState(() => todayBeijing().iso)
  React.useEffect(() => {
    const tick = () => setToday(todayBeijing().iso)
    const midnight = Date.parse(`${today}T00:00:00+08:00`) + 86400000
    const timer = setTimeout(tick, Math.max(0, midnight - Date.now()))
    return () => clearTimeout(timer)
  }, [today])
  const aliases = React.useMemo(() => aliasMap(catalog.accountAliases), [catalog.accountAliases])
  const report = React.useMemo(() => followerReport(catalog.followerSnapshots, today, aliases), [catalog.followerSnapshots, today, aliases])
  const overview = React.useMemo(() => accountOverview(catalog, today, report, { aliases }), [catalog, today, report, aliases])
  return { today, aliases, report, overview }
}

function TaskLink({ href, title, status, ids = [] }) {
  const { platform } = useDesk()
  const platforms = [...new Set(ids.filter(Boolean).map(basePlatform))]
  return <a className="focus-task" href={href}>
    <b>{title}</b>
    <span className="task-platforms">{platforms.map(id => <span key={id} role="img" aria-label={platform(id)?.name ?? id}><Logo id={id} small /></span>)}</span>
    <span>{status}</span><span aria-hidden="true">›</span>
  </a>
}

function Agenda({ slots, today, publications, traffic }) {
  const { platform, parseTime } = useDesk()
  const start = parseTime(today)
  const planned = slots.flatMap(({ id, work, schedule, channel }) => {
    const at = schedule?.at ?? (channel.status === 'planned' ? channel.scheduledAt : null)
    const stamp = parseTime(at)
    if (!(stamp >= start && stamp < start + 2 * 86400000)) return []
    return [{ work, id, stamp, label: schedule?.label ?? '仅计划' }]
  }).sort((a,b) => a.stamp - b.stamp)
  const logins = [], conflicts = []
  for (const { id, last } of publications.state?.platforms ?? []) {
    if (last?.loginRequired || last?.loginAccounts?.length) logins.push(id)
    else if (last?.issues?.length || last?.suggestions?.length || last?.materialChanges?.length) conflicts.push(id)
  }
  const state = traffic.state
  const status = state?.batch?.status ?? state?.status
  const entries = [...(state?.batch?.entries ?? []), ...(state?.waitingBatch?.entries ?? [])]
  const waiting = entries.filter(e => e.status === 'awaiting_login').map(e => e.platform)
  const failed = entries.filter(e => e.status === 'failed' || e.report?.followerError).map(e => e.platform)
  const capture = '#analytics?collection=1'
  const tasks = []
  if (publications.error) tasks.push(['#distribution', '发布核对', '状态读取失败'])
  else {
    if (logins.length) tasks.push(['#distribution', '发布核对', '待登录', logins])
    if (conflicts.length) tasks.push(['#distribution', '发布核对', '待核实', conflicts])
  }
  if (traffic.error) tasks.push([capture, '数据采集', '状态读取失败'])
  else {
    if (waiting.length || status === 'awaiting_login') tasks.push([capture, '数据采集', '处理登录', waiting])
    if (failed.length || status === 'failed') tasks.push([capture, '数据采集', '查看异常', failed])
  }
  return <div className="focus-agenda">
    <section className="panel" aria-label="待处理">
      <div className="focus-head"><h2>待处理</h2><a href="#drafts">AI 草稿 ›</a><a href="#distribution">发布计划 ›</a></div>
      {tasks.map(([href, title, status, ids]) => <TaskLink key={title + status} href={href} title={title} status={status} ids={ids} />)}
      {!tasks.length && <p>{state && publications.state ? '暂无待处理事项' : '正在读取…'}</p>}
    </section>
    <section className="panel" aria-label="今明排期">
    <div className="focus-head"><h2>今明排期</h2><a href="#calendar">日历 ›</a></div>
    {!planned.length ? <p>暂无排期</p> : <div className="focus-days">{[0, 1].map(day => {
      const rows = planned.filter(row => Math.floor((row.stamp - start) / 86400000) === day)
      if (!rows.length) return null
      return <div className="focus-day" key={day}>
        <h3>{day ? '明天' : '今天'} · {clock.format(start + day * 86400000).slice(5,10)}</h3>
        {rows.map(({ work, id, stamp, label }) => <Action key={`${work.id}/${id}`} className="focus-event" data-work={work.id}>
          <time>{clock.format(stamp).slice(11)}</time><Logo id={id} small />
          <span>{work.title}<small>{platform(id)?.name}</small></span><small>{label}</small>
        </Action>)}
      </div>
    })}</div>}
    </section>
  </div>
}

function RecentPublications({ slots, aliases }) {
  const { live, platform, parseTime, snapshotFor } = useDesk()
  const rows = slots.filter(({ channel }) => live.has(channel.status) && Number.isFinite(parseTime(channel.publishedAt)))
    .sort((a, b) => parseTime(b.channel.publishedAt) - parseTime(a.channel.publishedAt)).slice(0, 3)
  if (!rows.length) return null
  const date = text => clock.format(parseTime(text)).slice(0, text.length === 10 ? 10 : 16)
  return <section className="panel focus-recent" aria-label="最近发布">
    <div className="focus-head"><h2>最近发布</h2><a href="#analytics?collection=1">数据采集 ›</a></div>
    {rows.map(({ work, id, channel }) => {
      const snap = snapshotFor(work.id, id)
      const base = basePlatform(id)
      const account = canonicalAccount(base, channel.account || channel.configuredAccount, aliases)
      const matches = snap && parseTime(snap.capturedAt) >= parseTime(channel.publishedAt) &&
        (!channel.platformWorkId || !snap.platformWorkId || channel.platformWorkId === snap.platformWorkId) &&
        (!channel.contentType || !snap.contentType || channel.contentType === snap.contentType) &&
        (!account || !snap.account || account === canonicalAccount(base, snap.account, aliases))
      const key = matches && platformMetrics[base]?.find(k => Number.isSafeInteger(snap.metrics?.[k]) && snap.metrics[k] >= 0 &&
        metricUnits[k] !== '%' && (!snap.units?.[k] || snap.units[k] === metricUnits[k]))
      const windowLabel = snap?.window === 'lifetime' ? '累计' : snap?.window || '窗口未标注'
      return <Action key={`${work.id}/${id}`} className="focus-release" data-work={work.id} data-tab="data">
        <Logo id={id} small />
        <span className="release-title"><b>{work.title}</b><small>{platform(id)?.name ?? id} · {channel.status === 'listed' ? '上架' : '发布'} {date(channel.publishedAt)}</small></span>
        {key && <span className="release-metric">{key} <b>{fmt(snap.metrics[key], snap.approximateMetrics?.includes(key))}</b> {metricUnits[key]}
          <small>{windowLabel} · 采集 {date(snap.capturedAt)}</small></span>}
      </Action>
    })}
  </section>
}

export default function Overview({ catalog, heroWorkId, onHeroChange, request, refresh, publicationSync }) {
  const audience = useAudience(catalog)
  const { distributionEntries, liveCount, byRecent } = useDesk()
  const [wide, setWide] = React.useState(false)
  React.useEffect(() => {
    const screen = window.matchMedia('(min-width:1800px)')
    const update = () => setWide(screen.matches)
    update()
    screen.addEventListener('change', update)
    return () => screen.removeEventListener('change', update)
  }, [])
  const featuredId = heroWorkId || featuredCandidates(catalog.works, liveCount, byRecent)[0]?.id
  const ready = !wide ? [] : catalog.works.filter(work => work.id !== featuredId && work.deliveryStage !== 'review' &&
    distributionEntries(work).some(entry => !entry.schedule && isPendingRelease(entry))).sort((a,b) =>
      (b.videoUpdatedAt || 0) - (a.videoUpdatedAt || 0) || byRecent(a,b)).slice(0,8)
  const slots = catalog.works.flatMap(distributionEntries)
  const traffic = useTrafficSync(request, refresh)
  const login = new Set((publicationSync.state?.platforms ?? []).filter(p => p.last?.loginRequired || p.last?.loginAccounts?.length).map(p => p.id))
  for (const entry of [...(traffic.state?.batch?.entries ?? []), ...(traffic.state?.waitingBatch?.entries ?? [])]) if (entry.status === 'awaiting_login') login.add(basePlatform(entry.platform))
  return <>
    <div className="focus-main">
      <HeroCard catalog={catalog} heroWorkId={heroWorkId} onHeroChange={onHeroChange} />
      <Agenda slots={slots} today={audience.today} publications={publicationSync} traffic={traffic} />
      <RecentPublications slots={slots} aliases={audience.aliases} />
    </div>
    <PlatformAccounts catalog={catalog} {...audience} slots={slots} login={login} />
    {ready.length > 0 && <section className="focus-ready" aria-label="待发布作品">
      <div className="focus-head"><h2>待发布作品</h2><Action className="text-button" data-goto="distribution" data-goto-stage="ready">查看全部 ›</Action></div>
      <div className="archive-grid">{ready.map(work => <ArchiveCard key={work.id} work={work} />)}</div>
    </section>}
  </>
}
