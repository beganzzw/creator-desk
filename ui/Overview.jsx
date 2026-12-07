import React from 'react'
import { BarSvg, Cover, latestSnapshots, Logo, WorkChannelPills, WorkProgressTag, useDesk } from './shared'

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const isQueued = ({ channel }) => ['queued', 'review'].includes(channel.status)
const isPendingRelease = ({ channel }) => ['prepared', 'pending'].includes(channel.status)

function releasedAt(work) {
  return Object.values(work.channels).map(channel => channel.publishedAt ?? channel.scheduledAt ?? '').sort().at(-1) ?? ''
}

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
  const { liveCount, byRecent, channelEntries, live, portraitCover, episodeLabel, videoTime, when, platform, snapshotFor, publishBlocked } = useDesk()
  const picks = featuredCandidates(catalog.works, liveCount, byRecent)
  const work = picks.find(item => item.id === heroWorkId) ?? picks[0]
  if (!work) return <section className="panel"><p className="empty-state">工作区暂无作品，点击「新建作品」开始记录。</p></section>

  const reviewing = work.deliveryStage === 'review'
  const entries = channelEntries(work)
  const published = liveCount(work)
  const ready = entries.filter(({ channel }) => ['prepared', 'planned'].includes(channel.status))
  const queued = entries.filter(isQueued).length
  const awaitingRelease = ready.length > 0 && !published
  let badge = queued ? `${queued} 项待审核` : '准备中'
  let eyebrow = '进度追踪'
  if (reviewing) {
    badge = '待审看'
    eyebrow = '最新成片 · 审看版'
  } else if (awaitingRelease) {
    badge = `${ready.length} 平台备稿待发`
    eyebrow = '备稿齐备 · 可直接发布'
  } else if (published) {
    badge = `${published}/${entries.length} 平台已发`
    eyebrow = '近期发布'
  }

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
          <span className="tagz a">{work.episode ? `${work.series} · ${work.episode}` : work.series}</span>
          <span className={`tagz b${awaitingRelease ? ' warn' : ''}`}><i />{badge}</span>
        </div>
      </div>
      <div className="inf">
        <div className="ctabs" role="tablist" aria-label="切换焦点作品">
          {picks.map(item => {
            const hasReady = Object.values(item.channels).some(channel => channel.status === 'prepared')
            const dotClass = liveCount(item) ? 'ok' : hasReady ? 'warn' : 'wait'
            const label = item.episode ? `${item.series.replace(/\s+/g, '')} ${item.episode}` : item.title.length > 8 ? `${item.title.slice(0, 8)}…` : item.title
            return <button key={item.id} type="button" className={`ct${item.id === work.id ? ' on' : ''}`} data-hero={item.id} title={item.title}><i className={dotClass} />{label}</button>
          })}
        </div>
        <div className="eyebrow">{eyebrow}</div>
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
            const attrs = isReady ? { 'data-launch': work.id, 'data-channel': id, title: `点击打开${name}发布页与侧栏` } : { 'data-work': work.id, title: '查看作品与回执' }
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

function XhsPulse({ snapshots, toggle }) {
  const { workById } = useDesk()
  const label = snap => { const work = workById(snap.workId); return work?.episode ? `第${work.episode}期` : work?.title ?? snap.workId }
  const totalViews = snapshots.reduce((sum, snap) => sum + (snap.metrics['观看数'] ?? 0), 0)
  const exposures = snapshots.map(snap => snap.metrics['曝光数']).filter(Number.isFinite)
  const totalExposures = exposures.reduce((sum, value) => sum + value, 0)
  const best = snapshots.reduce((a, b) => (b.metrics['观看数'] ?? 0) > (a.metrics['观看数'] ?? 0) ? b : a)
  const maxValue = Math.max(10, ...snapshots.map(({ metrics }) => Math.max(metrics['曝光数'] ?? 0, metrics['观看数'] ?? 0)))
  const width = 320, height = 148, top = 18, baseline = height - 22
  const barHeight = value => value ? Math.max(4, value / maxValue * (baseline - top)) : 0
  const step = width / snapshots.length

  return (
    <section className="panel pulse" aria-label="小红书数据脉搏">
      <div className="ph"><h3>数据脉搏</h3>{toggle}</div>
      <div className="val-xl">{number.format(totalViews)}</div>
      <div className="pulse-pills">
        <span className="gpill">{snapshots.length} 件作品合计观看</span>
        <span className="gpill good">最高 {label(best)} · {best.metrics['观看数']}</span>
        {exposures.length > 0 && <span className="gpill">{exposures.length} 件作品曝光 {number.format(totalExposures)}</span>}
      </div>
      <div className="chart-area">
        <div className="chart-legend"><span>各期曝光与观看对比</span><div className="legend-dots"><span><i className="dot exp" />曝光</span><span><i className="dot xhs" />观看</span></div></div>
        <svg className="pulse-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="各作品小红书曝光与观看柱状图">
          <line x1="0" y1={baseline} x2={width} y2={baseline} stroke="rgba(0,0,0,.08)" />
          <line x1="0" y1={(baseline + top) / 2} x2={width} y2={(baseline + top) / 2} stroke="rgba(0,0,0,.04)" strokeDasharray="3 3" />
          {snapshots.map((snap, index) => {
            const views = snap.metrics['观看数'] ?? 0
            const cx = index * step + step / 2
            const expH = barHeight(snap.metrics['曝光数'])
            const viewH = barHeight(views)
            return (
              <g key={`${snap.workId}-${index}`}>
                {expH > 0 && <rect x={(cx - 11).toFixed(1)} y={(baseline - expH).toFixed(1)} width="10" height={expH.toFixed(1)} rx="3" fill="#dce3ef" />}
                <rect x={(cx + 1).toFixed(1)} y={(baseline - viewH).toFixed(1)} width="10" height={viewH.toFixed(1)} rx="3" fill="#ff2442" />
                <text className="val-label" x={(cx + 6).toFixed(1)} y={Math.max(11, baseline - viewH - 5).toFixed(1)} textAnchor="middle">{views}</text>
                <text className="axis-label" x={cx.toFixed(1)} y={height - 4} textAnchor="middle">{label(snap)}</text>
              </g>
            )
          })}
        </svg>
      </div>
      <div className="pulse-foot">最近采集于 {snapshots.map(s => s.capturedAt).sort().at(-1)}</div>
    </section>
  )
}

function PulseCard({ catalog, pulseMode, slots }) {
  const { seriesNames, worksFor, channelEntries, live } = useDesk()
  const toggle = (
    <div className="seg-mini" role="group" aria-label="切换脉搏视图">
      <button type="button" className={pulseMode === 'xhs' ? 'on' : ''} data-pulse="xhs">小红书观看</button>
      <button type="button" className={pulseMode === 'dist' ? 'on' : ''} data-pulse="dist">系列分布</button>
    </div>
  )
  if (pulseMode === 'xhs') {
    const snapshots = latestSnapshots(catalog.snapshots.filter(snap => snap.platform === 'xhs' && snap.metrics['观看数'] != null))
      .sort((a, b) => a.workId.localeCompare(b.workId))
    if (snapshots.length) return <XhsPulse snapshots={snapshots} toggle={toggle} />
  }
  const isLive = ({ channel }) => live.has(channel.status)
  const liveTotal = slots.filter(isLive).length
  const stats = seriesNames().map(name => {
    const seriesSlots = worksFor(name).flatMap(channelEntries)
    return { name, live: seriesSlots.filter(isLive).length, total: Math.max(1, seriesSlots.length) }
  }).sort((a, b) => b.total - a.total)
  const maxSlots = Math.max(1, ...stats.map(series => series.total))
  const rowHeight = 29
  return (
    <section className="panel pulse" aria-label="系列发布分布">
      <div className="ph"><h3>发布分布</h3>{toggle}</div>
      <div className="val-xl">{liveTotal}</div>
      <div className="pulse-pills">
        <span className="gpill good">已发布/上架 {liveTotal}</span>
        <span className="gpill warn">待发布 {slots.filter(isPendingRelease).length}</span>
        <span className="gpill">待审核 {slots.filter(isQueued).length}</span>
      </div>
      <div className="chart-area">
        <div className="chart-legend"><span>各系列已发 / 关联渠道数</span><div className="legend-dots"><span><i className="dot blue" />已发</span><span><i className="dot exp" />待处理</span></div></div>
        <svg className="pulse-svg" viewBox={`0 0 320 ${stats.length * rowHeight + 6}`} role="img" aria-label="各系列渠道分布条形图">
          {stats.map((series, index) => {
            const y = index * rowHeight + 4
            return (
              <g key={series.name}>
                <text x="0" y={y + 13}>{series.name}</text>
                <rect x="92" y={y + 4} width={Math.max(8, series.total / maxSlots * 168).toFixed(1)} height="10" rx="5" fill="#e6eaf2" />
                {series.live > 0 && <rect x="92" y={y + 4} width={(series.live / maxSlots * 168).toFixed(1)} height="10" rx="5" fill="#0071e3" />}
                <text className="val-label" x="316" y={y + 13} textAnchor="end">{series.live}/{series.total}</text>
              </g>
            )
          })}
        </svg>
      </div>
      <div className="pulse-foot">覆盖 {catalog.works.length} 件归档作品 · {stats.length} 个内容系列</div>
    </section>
  )
}

function Insight({ tag, tone, children, ...attrs }) {
  return <button type="button" className="ins-item" {...attrs}><span className={`ins-tag ${tone}`}>{tag}</span><span className="ins-text">{children}</span></button>
}

function InsightsCard({ catalog, slots }) {
  const { byRecent, workById, formatMetric, when } = useDesk()
  const prepared = catalog.works.map(work => ({ work, count: Object.values(work.channels).filter(c => c.status === 'prepared').length }))
    .filter(item => item.count > 0).sort((a, b) => b.count - a.count)[0]
  const queued = slots.filter(isQueued)
  const newest = [...catalog.snapshots].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
  const xhs = newest.find(s => s.platform === 'xhs' && s.metrics['封面点击率'] != null)
  const sticker = newest.find(s => s.platform === 'stickers' && s.metrics['累计下载'] != null && s.metrics['累计发送'] != null)
  const latest = (!prepared || !queued.length || !xhs || !sticker) && [...catalog.works].sort(byRecent)[0]
  return (
    <section className="panel insights" aria-label="工作台速览">
      <div className="ph"><h3>工作台速览</h3><span className="note">基于本地记录</span></div>
      <div className="ins-list">
        {prepared && <Insight tag="待发布" tone="warn" data-work={prepared.work.id}><strong>「{prepared.work.title}」</strong>已有 {prepared.count} 个平台分平台文案与封面就绪，可直接发起发布。</Insight>}
        {queued.length > 0 && <Insight tag="待审核" tone="warn" data-goto="distribution" data-goto-status="queued"><strong>{queued.slice(0, 3).map(({ work }) => work.title).join('、')}</strong> 等 {queued.length} 条记录正在平台待审核队列中。</Insight>}
        {xhs && <Insight tag="小红书" tone="info" data-goto="review"><strong>「{workById(xhs.workId)?.title}」</strong>封面点击率 {formatMetric('封面点击率', xhs.metrics['封面点击率'])}，完播率 {formatMetric('完播率', xhs.metrics['完播率'])}。</Insight>}
        {sticker && <Insight tag="表情包" tone="good" data-work={sticker.workId}><strong>「{workById(sticker.workId)?.title}」</strong>累计 {number.format(sticker.metrics['累计下载'])} 次下载、{number.format(sticker.metrics['累计发送'])} 次发送。</Insight>}
        {latest && <Insight tag="近期" tone="good" data-work={latest.id}>最近更新作品为<strong>「{latest.title}」</strong>（{when(releasedAt(latest))}）。</Insight>}
      </div>
    </section>
  )
}

function OverviewWorksCard({ catalog }) {
  const { workPriority, byActivity, channelEntries, publishBlocked, episodeLabel, workHeadlineMetric } = useDesk()
  const works = [...catalog.works].sort((a, b) => workPriority(a) - workPriority(b) || byActivity(a, b)).slice(0, 7)
  return (
    <section className="panel table-panel" aria-label="作品分发一览">
      <div className="table-head-pad"><h3>作品分发一览</h3><span className="note">一行对应一件作品 · 点击蓝色边框平台可直接发布 · <a className="strip-link" href="#distribution">全部 {catalog.works.length} 件作品 ›</a></span></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>作品</th><th>各平台状态与快捷发布</th><th>已归档表现</th><th>操作</th></tr></thead>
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
                        <div className="work-sub">{work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''}<WorkProgressTag work={work} /></div>
                      </div>
                    </div>
                  </td>
                  <td><WorkChannelPills work={work} /></td>
                  <td><span className="work-sub">{workHeadlineMetric(work)}</span></td>
                  <td>
                    <div className="row-actions">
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
        const planned = rows.filter(({ channel }) => channel.status === 'planned').length
        const tone = planned ? ' info' : ready || queued ? ' warn' : ''
        const badge = planned ? `排期 ${planned}` : ready ? `待发 ${ready}` : queued ? `待审 ${queued}` : published ? '已发' : '未发'
        return (
          <button key={item.id} type="button" className="pmini" data-platform={item.id} title={`筛选包含${item.name}的作品`}>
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
  const latest = slots.filter(({ channel }) => channel.publishedAt).sort((a, b) => b.channel.publishedAt.localeCompare(a.channel.publishedAt))[0]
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

export default function Overview({ catalog, heroWorkId, pulseMode }) {
  const { channelEntries } = useDesk()
  const slots = catalog.works.flatMap(channelEntries)
  return (
    <>
      <div className="r1">
        <HeroCard catalog={catalog} heroWorkId={heroWorkId} />
        <PulseCard catalog={catalog} pulseMode={pulseMode} slots={slots} />
        <InsightsCard catalog={catalog} slots={slots} />
      </div>
      <OverviewWorksCard catalog={catalog} />
      <PlatformStrip catalog={catalog} slots={slots} />
      <BottomStrip catalog={catalog} slots={slots} />
    </>
  )
}
