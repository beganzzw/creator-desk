import React from 'react'
import { editionForPlatform } from '../work-editions.mjs'
import { BarSvg, Cover, Logo, StickerListingLink, WorkChannelPills, PlanProgress, useDesk } from './shared'
import AudienceCards from './AudienceCards'

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const isQueued = ({ channel }) => ['queued', 'review'].includes(channel.status)
const isPendingRelease = ({ channel }) => ['prepared', 'pending'].includes(channel.status)

function featuredCandidates(works, liveCount, byRecent) {
  const prepared = works.filter(work => Object.values(work.channels).some(channel => channel.status === 'prepared'))
    .sort((a, b) => Object.keys(b.channels).length - Object.keys(a.channels).length)[0]
  const recent = works.filter(work => liveCount(work) > 0).sort(byRecent)
  const newestDelivery = works.filter(work => work.videoUpdatedAt && !liveCount(work))
    .sort((a, b) => b.videoUpdatedAt - a.videoUpdatedAt)[0]
  const picks = []
  for (const work of [newestDelivery, prepared, ...recent]) {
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
    return <button type="button" className="btn btn-primary btn-sm" data-launch={work.id} data-channel={id}>发布到 {platform(id).name}</button>
  }
  return (
    <button type="button" className={`btn ${ready.length ? 'btn-primary' : 'btn-soft'} btn-sm`} data-choose-publish={work.id}>
      {ready.length ? '选择平台发布' : '分发到更多平台'}
    </button>
  )
}

function HeroCard({ catalog, heroWorkId }) {
  const { liveCount, byRecent, channelEntries, live, portraitCover, episodeLabel, videoTime, releasedAt, when, platform, snapshotFor, publishBlocked } = useDesk()
  const picks = featuredCandidates(catalog.works, liveCount, byRecent)
  const work = picks.find(item => item.id === heroWorkId) ?? picks[0]
  if (!work) return <section className="panel"><p className="empty-state">暂无作品</p></section>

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
  const lastDate = releasedAt(work)
  const subtitle = [work.series, episodeLabel(work.episode), videoTime(work), lastDate ? `最近更新 ${when(lastDate)}` : `${entries.length} 个关联渠道`].filter(Boolean).join(' · ')
  const assetCount = [work.video, work.cover, ...(work.covers ?? []), work.copy].filter(Boolean).length
  const totalViews = entries.reduce((sum, { id }) => {
    const metrics = snapshotFor(work.id, id)?.metrics
    const value = metrics?.['观看数'] ?? metrics?.['播放次数'] ?? metrics?.['累计发送']
    return sum + (typeof value === 'number' ? value : 0)
  }, 0)
  const ratio = entries.length ? published / entries.length : 0

  return (
    <section className="panel hero" aria-label="焦点作品">
      {cover && <div className="amb" aria-hidden="true"><img className="amb-img" src={cover.href} alt="" /><div className="amb-mask" /></div>}
      <div className="stage">
        <div className="cv">
          {cover ? <img src={cover.href} alt="" decoding="async" /> : <div className="cv-fallback"><span>{work.series}</span><b>{work.title}</b></div>}
          <div className="glare" aria-hidden="true" />
          <span className={`tagz b${awaitingRelease ? ' warn' : ''}`}><i />{badge}</span>
        </div>
      </div>
      <div className="inf">
        <div className="ctabs" role="group" aria-label="切换焦点作品">
          {picks.map(item => {
            const hasReady = Object.values(item.channels).some(channel => channel.status === 'prepared')
            const dotClass = liveCount(item) ? 'ok' : hasReady ? 'warn' : 'wait'
            const label = item.episode ? `${item.series.replace(/\s+/g, '')} ${item.episode}` : item.title.length > 8 ? `${item.title.slice(0, 8)}…` : item.title
            return <button key={item.id} type="button" className={`ct${item.id === work.id ? ' on' : ''}`} data-hero={item.id} aria-label={item.title} aria-pressed={item.id === work.id}><i className={dotClass} />{label}</button>
          })}
        </div>
        <h1>{work.title}</h1>
        <p className="subt">{subtitle}</p>
        <div className="plats">
          {entries.length === 0 && <span className="gpill">尚未关联渠道</span>}
          {entries.map(({ id, channel }) => {
            const name = platform(id).name
            const metrics = snapshotFor(work.id, id)?.metrics
            const firstNumber = Object.entries(metrics ?? {}).find(([, value]) => typeof value === 'number')
            const detail = firstNumber ? `${number.format(firstNumber[1])} ${firstNumber[0].replace(/数|次数/, '')}` : catalog.states[channel.status] ?? channel.status
            const isReady = !reviewing && !publishBlocked.has(channel.status)
            const attrs = isReady ? { 'data-launch': work.id, 'data-channel': id } : { 'data-work': work.id, 'data-edition': editionForPlatform(id) }
            return (
              <button key={id} type="button" className={`pl${live.has(channel.status) ? ' is-live' : isReady ? ' is-ready' : ''}`} {...attrs}>
                <Logo id={id} small /><b>{name}</b><small>{detail}</small>
              </button>
            )
          })}
        </div>
        <div className="hero-foot">
          <div className="nums">
            <div><div className="lab">已发布 / 上架</div><div className="val-sm">{published} / {entries.length}</div></div>
            <div><div className="lab">{totalViews > 0 ? '已归档播放/发送' : '待发渠道'}</div><div className="val-sm">{totalViews > 0 ? number.format(totalViews) : ready.length}</div></div>
            <div><div className="lab">归档素材</div><div className="val-sm">{assetCount}</div></div>
          </div>
          <div className="hero-actions">
            <div className="prog-wrap"><div className="prog-label">分发进度 {Math.round(ratio * 100)}%</div><BarSvg ratio={ratio} fill="#0071e3" className="prog-svg" /></div>
            <div className="hero-btns">
              <HeroPublishButton work={work} ready={ready} />
              {ready.length > 0 && <button type="button" className="btn btn-soft btn-sm" data-agent-pick={work.id}>交给 Agent</button>}
              {!reviewing && <button type="button" className="btn btn-pill btn-sm" data-work={work.id}>查看档案</button>}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

function OverviewWorksCard({ catalog }) {
  const { workPriority, byActivity, channelEntries, publishBlocked, episodeLabel, workHeadlineMetric } = useDesk()
  const works = [...catalog.works].sort((a, b) => workPriority(a) - workPriority(b) || byActivity(a, b)).slice(0, 7)
  return (
    <section className="panel table-panel" aria-label="作品分发一览">
      <div className="table-head-pad"><h3>作品分发一览</h3><a className="strip-link" href="#distribution">全部 {catalog.works.length} 件作品 ›</a></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>作品</th><th>平台状态</th><th>已归档表现</th><th>操作</th></tr></thead>
          <tbody>
            {works.map(work => {
              const ready = channelEntries(work).filter(({ channel }) => !publishBlocked.has(channel.status))
              return (
                <tr key={work.id}>
                  <td>
                    <div className="work-cell">
                      {work.cover ? <Cover work={work} className="mini-cover" /> : <div className="mini-cover placeholder" aria-hidden="true">{work.episode ?? work.series.slice(0, 2)}</div>}
                      <div>
                        <button type="button" className="work-title-btn" data-work={work.id}>{work.title}</button>
                        <div className="work-sub">{work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''}<PlanProgress work={work} /></div>
                      </div>
                    </div>
                  </td>
                  <td><WorkChannelPills work={work} /></td>
                  <td><span className="work-sub">{workHeadlineMetric(work)}</span></td>
                  <td>
                    <div className="row-actions">
                      <StickerListingLink work={work} />
                      {ready.length === 1 && <button type="button" className="text-button launch-btn" data-launch={work.id} data-channel={ready[0].id}>发布</button>}
                      {ready.length > 1 && <button type="button" className="text-button launch-btn" data-choose-publish={work.id}>发布</button>}
                      {ready.length > 0 && <button type="button" className="text-button" data-agent-pick={work.id}>交给 Agent</button>}
                      <button type="button" className="text-button" data-work={work.id}>详情</button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function PlatformStrip({ catalog, slots }) {
  const { live, platformShortNames } = useDesk()
  return (
    <section aria-label="按平台筛选作品" className="plat-strip">
      {catalog.platforms.map(item => {
        const rows = slots.filter(row => row.id === item.id)
        const published = rows.filter(({ channel }) => live.has(channel.status)).length
        const ready = rows.filter(isPendingRelease).length
        const queued = rows.filter(isQueued).length
        const approved = item.id === 'stickers' ? rows.filter(({ channel }) => channel.status === 'approved').length : 0
        const planned = rows.filter(({ channel }) => channel.status === 'planned').length
        const tone = planned ? ' info' : ready || queued || approved ? ' warn' : ''
        const badge = approved ? `待上架 ${approved}` : planned ? `排期 ${planned}` : ready ? `待发 ${ready}` : queued ? `待审 ${queued}` : published ? '已发' : '未发'
        return (
          <button key={item.id} type="button" className="pmini" data-platform={item.id}>
            <div className="pmini-top"><Logo id={item.id} small /><span className="pmini-name">{platformShortNames[item.id] ?? item.name}</span></div>
            <div className="pmini-nums"><strong className="pmini-val">{published}</strong><span className={`pmini-sub${tone}`}>{badge}</span></div>
          </button>
        )
      })}
    </section>
  )
}

function BottomStrip({ catalog, slots }) {
  const { live, shortDate, platform } = useDesk()
  const latest = slots.filter(({ channel }) => live.has(channel.status) && channel.publishedAt).sort((a, b) => b.channel.publishedAt.localeCompare(a.channel.publishedAt))[0]
  const active = catalog.platforms.filter(p => slots.some(({ id, channel }) => id === p.id && live.has(channel.status))).length
  return (
    <footer className="strip">
      <div className="strip-metrics">
        {catalog.workspace && <span>本地工作区 <strong>{catalog.workspace}</strong></span>}
        <span>归档作品 <strong>{catalog.works.length}</strong></span>
        <span>已发渠道 <strong>{active} / {catalog.platforms.length}</strong></span>
        <span>数据快照 <strong>{catalog.snapshots.length}</strong></span>
      </div>
      <div className="strip-right">
        {latest && <span>最近发布：{shortDate(latest.channel.publishedAt)} · {platform(latest.id).name}「{latest.work.title.slice(0, 14)}{latest.work.title.length > 14 ? '…' : ''}」</span>}
        <a className="strip-link" href="#calendar">分发日历 ›</a>
        <a className="strip-link" href="#review">数据复盘 ›</a>
      </div>
    </footer>
  )
}

export default function Overview({ catalog, heroWorkId }) {
  const { channelEntries } = useDesk()
  const slots = catalog.works.flatMap(channelEntries)
  return (
    <>
      <div className="r1">
        <HeroCard catalog={catalog} heroWorkId={heroWorkId} />
        <AudienceCards catalog={catalog} />
      </div>
      <OverviewWorksCard catalog={catalog} />
      <PlatformStrip catalog={catalog} slots={slots} />
      <BottomStrip catalog={catalog} slots={slots} />
    </>
  )
}
