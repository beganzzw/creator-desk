import React from 'react'
import { ActionIcon } from './FormControls'
import { PageHead } from './ViewParts'

function Bar({ w = '100%', h = 13, r, soft = false, className = '', style }) {
  const inline = { width: w, height: h, ...(r != null ? { borderRadius: r } : {}), ...style }
  return <span aria-hidden="true" className={`sk${soft ? ' is-soft' : ''}${className ? ` ${className}` : ''}`} style={inline} />
}

function Pill({ w = 72, h = 30, soft = false, className = '' }) {
  return <Bar w={w} h={h} soft={soft} className={`is-pill${className ? ` ${className}` : ''}`} />
}

function Circle({ size = 20, soft = false, className = '' }) {
  return <Bar w={size} h={size} soft={soft} className={`is-circle${className ? ` ${className}` : ''}`} />
}

const inlineWidths = ['84%', '62%', '74%', '52%', '68%']

export function InlineSkeleton({ label = '正在读取…', rows = 2, card = false, compact = false, className = '' }) {
  const count = Math.max(1, rows)
  return <div className={`sk-inline${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`} role="status" aria-busy="true">
    <span className="sr-only">{label}</span>
    {Array.from({ length: count }, (_, i) => card ? <div key={i} className="sk-inline-card" aria-hidden="true">
      <div className="sk-inline-row">
        <Bar w={i % 2 ? '38%' : '46%'} h={14} />
        <Bar w={64} h={12} soft />
      </div>
      <Bar w={inlineWidths[i % inlineWidths.length]} h={12} soft />
    </div> : <Bar key={i} w={inlineWidths[i % inlineWidths.length]} h={compact ? 12 : 13} soft={i > 0} />)}
  </div>
}

export function WorkbenchLoadError({ error, syncing = false, onRetry }) {
  return <section className="panel sk-error" role="alert" aria-live="assertive">
    <span className="sk-error-icon" aria-hidden="true">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9.5" />
        <path d="M12 7.5v5.5" />
        <circle cx="12" cy="16.5" r=".75" fill="currentColor" stroke="none" />
      </svg>
    </span>
    <h2>无法读取工作区记录</h2>
    <p>{error}</p>
    {onRetry && <button type="button" className="btn btn-primary" disabled={syncing} onClick={onRetry}>
      {syncing ? '重试中…' : '重试'}
    </button>}
  </section>
}

function OverviewSkeleton() {
  return <>
    <div className="focus-main">
      <section className="panel hero sk-hero" aria-hidden="true">
        <div className="hero-body">
          <div className="stage"><Bar className="sk-hero-cover" h="auto" r={12} /></div>
          <div className="hero-nav sk-between"><Bar w="36%" h={13} soft /><Bar w={70} h={13} soft /></div>
          <Bar className="sk-hero-title" w="94%" h={24} r={6} />
          <div className="plats">
            {[2, 2, 1].map((n, i) => <div className="sk-col" key={i}>
              <Bar w={56} h={12} soft />
              <div className="sk-row">{Array.from({length:n}, (_, j) => <Bar key={j} w={24} h={24} r={7} />)}</div>
            </div>)}
          </div>
          <div className="hero-foot">
            <Bar w={102} h={36} r={10} />
            <Bar w={58} h={12} soft />
            <Bar w={58} h={12} soft />
          </div>
        </div>
      </section>
      <div className="focus-agenda" aria-hidden="true">
        <section className="panel">
          <div className="sk-between">
            <Bar w={64} h={17} />
            <div className="sk-row"><Bar w={52} h={12} soft /><Bar w={58} h={12} soft /></div>
          </div>
          <div className="sk-agenda-row">
            <Bar w="100%" h={38} r={12} soft />
          </div>
        </section>
        <section className="panel">
          <div className="sk-between">
            <Bar w={76} h={17} />
            <Bar w={40} h={12} soft />
          </div>
          <div className="sk-agenda-row">
            {[0, 1].map(i => <div key={i} className="sk-row">
              <Pill w={52} h={24} soft />
              <Circle size={20} soft />
              <Bar w={i ? '48%' : '62%'} h={13} />
            </div>)}
          </div>
        </section>
      </div>
      <section className="panel focus-recent" aria-hidden="true">
        <div className="sk-between" style={{ marginBottom: 8 }}>
          <Bar w={74} h={17} />
          <Bar w={66} h={12} soft />
        </div>
        {[0, 1, 2].map(i => <div key={i} className="sk-release-row">
          <Circle size={22} soft />
          <div className="sk-col" style={{ gap: 5 }}>
            <Bar w={i === 1 ? '44%' : '56%'} h={14} />
            <Bar w="34%" h={11} soft />
          </div>
          <div className="sk-col" style={{ flex: 'none', justifyItems: 'end', gap: 4 }}>
            <Bar w={64} h={15} />
            <Bar w={84} h={11} soft />
          </div>
        </div>)}
      </section>
    </div>
    <section className="focus-accounts" aria-hidden="true">
      <div className="focus-head">
        <Bar w={92} h={18} />
        <div className="sk-seg">
          {[0, 1, 2, 3].map(i => <span key={i} className={`sk sk-seg-item${i === 2 ? ' is-on' : ''}`} />)}
        </div>
        <Pill w={76} h={28} soft />
      </div>
      <div className="fan-summary sk-fan-rail">
        <div className="fan-rail-metrics">
          {[82, 74, 62, 62].map((w, i) => <span key={i} className="focus-stat">
            <Bar w={36} h={12} soft />
            <Bar w={w} h={18} />
          </span>)}
        </div>
        <Bar w={68} h={14} soft />
      </div>
      <div className="pac-grid">
        {Array.from({ length: 7 }, (_, i) => <article key={i} className="pac sk-pac">
          <div className="pac-top">
            <Circle size={22} />
            <Bar w={52} h={13} />
            <Bar w={46} h={11} soft style={{ marginLeft: 'auto' }} />
          </div>
          <div className="sk-between" style={{ marginTop: 4 }}>
            <Bar w={56} h={26} r={8} />
            <Pill w={44} h={20} soft />
          </div>
          <div className="sk-row" style={{ gap: 8 }}>
            <Bar w={44} h={12} soft />
            <Bar w={44} h={12} soft />
          </div>
          <Bar w="100%" h={22} r={8} soft />
          <div className="pac-foot">
            <Bar w={48} h={11} soft />
            <Bar w={40} h={11} soft style={{ marginLeft: 'auto' }} />
          </div>
        </article>)}
      </div>
    </section>
  </>
}

function ArchiveSkeleton({ layout = 'grid' }) {
  return <>
    <PageHead title="作品" actions={<Pill w={98} h={34} />} />
    <div className="filters" aria-hidden="true">
      <div className="filter-pills">
        {[68, 92, 84, 78].map((w, i) => <Pill key={i} w={w} h={32} soft={i > 0} />)}
      </div>
      <Pill w={96} h={34} soft />
      <div className="filter-pills">
        <Pill w={52} h={32} />
        <Pill w={52} h={32} soft />
      </div>
      <Pill w={172} h={34} soft />
    </div>
    {layout === 'list' ? <section className="archive-list" aria-hidden="true">
      {Array.from({ length: 6 }, (_, i) => <article key={i} className="archive-card sk-archive-card">
        <div className="archive-cover-wrap"><Bar className="sk-archive-cover" w="100%" h="100%" /></div>
        <div className="archive-body sk-archive-body">
          <Bar w={i % 2 ? '58%' : '70%'} h={16} />
          <div className="sk-row">
            <Pill w={54} h={22} soft />
            <Bar w={120} h={12} soft />
          </div>
        </div>
      </article>)}
    </section> : <section className="archive-grid" aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) => <article key={i} className="archive-card sk-archive-card">
        <div className="archive-cover-wrap"><Bar className="sk-archive-cover" w="100%" h="100%" /></div>
        <div className="archive-body sk-archive-body">
          <Bar w={i % 2 ? '86%' : '74%'} h={15} />
          <Bar w="52%" h={13} soft />
          <div className="sk-between" style={{ marginTop: 4 }}>
            <Pill w={52} h={21} soft />
            <Bar w={68} h={12} soft />
          </div>
        </div>
      </article>)}
    </section>}
  </>
}

const calEvents = new Set([2, 5, 9, 11, 16, 18, 23, 25])

function DistributionSkeleton({ calendar = false }) {
  return <div className="publish-board">
    <PageHead title="发布" actions={<>
      <nav className="filter-pills sk-nav-pills" aria-label="发布视图">
        <a href="#distribution" className={`filter-pill${calendar ? '' : ' on'}`} aria-current={!calendar ? 'page' : undefined} aria-label="列表"><ActionIcon name="list" /></a>
        <a href="#calendar" className={`filter-pill${calendar ? ' on' : ''}`} aria-current={calendar ? 'page' : undefined} aria-label="日历"><ActionIcon name="calendar" /></a>
      </nav>
      <Circle size={32} soft />
      <Pill w={92} h={32} />
    </>} />
    <div className="publication-sync sk-sync-bar" aria-hidden="true">
      <div className="publication-sync-bar">
        <div className="publication-sync-summary">
          <div className="sk-row"><Circle size={30} soft /><Bar w={118} h={14} /></div>
          <Bar w={140} h={13} soft />
        </div>
        <div className="publication-sync-buttons">
          {[0,1,2].map(i => <Circle key={i} size={32} soft />)}
        </div>
      </div>
    </div>
    <div className="filters publish-filters" aria-hidden="true">
      <div className="filter-pills">
        {[66, 80, 74, 72].map((w, i) => <Pill key={i} w={w} h={32} soft={i !== 1} />)}
      </div>
      <Pill w={164} h={34} soft />
      <Pill w={92} h={34} soft />
      <Pill w={92} h={34} soft />
      <Pill w={92} h={34} soft />
    </div>
    {calendar ? <>
      <div className="cal-lg publish-month" aria-hidden="true">
        <Bar w={106} h={20} />
        <Bar w={76} h={13} soft />
        <Bar w={84} h={13} soft />
        <div className="page-head-actions">
          <Pill w={62} h={30} soft />
          <Pill w={52} h={30} soft />
          <Pill w={62} h={30} soft />
        </div>
      </div>
      <section className="panel cal" aria-hidden="true">
        <div className="cal-h">{['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map(label => <div key={label}>{label}</div>)}</div>
        <div className="cal-g">{Array.from({ length: 35 }, (_, i) => <div key={i} className={`cal-d${i < 3 || i > 32 ? ' out' : ''}`}>
          <div className="cal-n"><Bar w={18} h={12} soft /></div>
          {calEvents.has(i) && <div className="sk-cal-event">
            <Bar w="84%" h={11} />
            <Bar w="56%" h={10} soft />
          </div>}
        </div>)}</div>
      </section>
    </> : <section className="distribution-grid publish-matrix" style={{ '--platform-count': 6 }} aria-hidden="true">
      <div className="matrix-head">
        <span>作品</span>
        <div className="matrix-columns">{[0, 1, 2, 3, 4, 5].map(i => <Bar key={i} w={34} h={11} soft style={{ margin: '0 auto' }} />)}</div>
        <span>操作</span>
      </div>
      {Array.from({ length: 6 }, (_, i) => <article key={i} className="distribution-card sk-matrix-row">
        <div className="distribution-card-media"><Bar w="100%" h="100%" r={6} /></div>
        <div className="distribution-card-body sk-col" style={{ gap: 6 }}>
          <Bar w={i % 2 ? '76%' : '88%'} h={14} />
          <Bar w="54%" h={11} soft />
        </div>
        <div className="distribution-card-platforms">
          {[0, 1, 2, 3, 4, 5].map(col => <div key={col} className="matrix-cell">
            <Circle size={30} soft style={{ margin: '0 auto' }} />
          </div>)}
        </div>
        <div className="distribution-card-actions">
          {[0,1,2].map(i => <Circle key={i} size={32} soft />)}
        </div>
      </article>)}
    </section>}
  </div>
}

const analyticsTabs = [
  ['overview', '运营概况', '#analytics'],
  ['performance', '作品表现', '#analytics?view=performance'],
  ['compare', '作品对比', '#analytics?view=compare'],
  ['fans', '粉丝分析', '#analytics?view=fans'],
]

const fanBarHeights = [42, 68, 34, 86, 56, 74, 48]
const fanRankWidths = ['56%', '34%', '22%', '16%', '12%', '10%']

function FanAnalyticsSkeleton() {
  return <div className="fan-analysis sk-fans" aria-hidden="true">
    <div className="fa-controls">
      <div className="sk-seg">
        {[0, 1, 2, 3, 4].map(i => <span key={i} className={`sk sk-seg-item${i === 2 ? ' is-on' : ''}`} />)}
      </div>
      <div className="fa-filters">
        <Pill w={96} h={34} soft />
        <Pill w={96} h={34} soft />
      </div>
    </div>
    <section className="panel fa-summary-panel">
      <div className="ph">
        <Bar w={168} h={16} />
        <Bar w={210} h={12} soft />
      </div>
      <dl className="fa-summary">
        {[0, 1, 2, 3].map(i => <div key={i} className="fa-kpi">
          <div className="fa-kpi-top">
            <Bar w={54} h={12} soft />
            <Pill w={46} h={18} soft />
          </div>
          <Bar w={i === 0 ? 84 : 62} h={30} r={8} />
        </div>)}
      </dl>
    </section>
    <div className="fa-charts">
      <section className="panel fa-trends">
        <div className="ph">
          <div className="sk-row">
            <Bar w={68} h={16} />
            <Pill w={44} h={20} soft />
            <Pill w={44} h={20} soft />
          </div>
          <div className="sk-seg">
            <span className="sk sk-seg-item is-on" />
            <span className="sk sk-seg-item" />
          </div>
        </div>
        <div className="sk-chart-stage">
          {fanBarHeights.map((pct, i) => <div key={i} className="sk-chart-col">
            <Bar className="sk-chart-bar" w={24} h={`${pct}%`} soft={i % 2 === 1} />
            <Bar w={28} h={10} soft />
          </div>)}
        </div>
        <div className="sk-row-wrap" style={{ paddingTop: 2 }}>
          <Bar w={84} h={13} />
          <Bar w={92} h={12} soft />
          <Bar w={78} h={12} soft />
        </div>
      </section>
      <section className="panel fa-platforms">
        <div className="ph">
          <Bar w={98} h={16} />
          <Bar w={118} h={12} soft />
        </div>
        <Bar className="sk-comp-bar" w="100%" h={7} r={999} soft />
        <div className="sk-rank-list">
          {fanRankWidths.map((barW, i) => <div key={i} className="sk-rank-row">
            <div className="sk-row" style={{ gap: 7 }}>
              <Circle size={20} className="sk-rank-icon" />
              <Bar w={52} h={13} />
            </div>
            <Bar w={barW} h={8} r={999} soft={i > 2} />
            <Bar w={26} h={12} soft className="sk-rank-nums" />
            <Bar w={26} h={12} soft className="sk-rank-nums" />
            <Bar w={32} h={12} className="sk-rank-nums" />
          </div>)}
        </div>
      </section>
    </div>
    <section className="panel fa-details">
      <div className="ph">
        <div className="sk-row">
          <Bar w={68} h={16} />
          <Pill w={148} h={30} soft />
        </div>
        <Bar w={164} h={12} soft />
      </div>
      <div className="sk-detail-list">
        {Array.from({ length: 5 }, (_, i) => <div key={i} className="fa-detail">
          <div className="sk-row" style={{ gap: 8 }}>
            <Circle size={20} />
            <Bar w={i % 2 ? 132 : 112} h={13} />
          </div>
          <dl>
            <div><Bar w={36} h={13} /></div>
            <div><Bar w={32} h={13} soft /></div>
            <div><Bar w={26} h={13} soft /></div>
            <div><Bar w={26} h={13} soft /></div>
          </dl>
          <div className="fa-detail-meta">
            <Bar w={92} h={11} soft />
            <Bar w={110} h={11} soft />
          </div>
        </div>)}
      </div>
    </section>
  </div>
}

const overviewBarHeights = [28, 44, 38, 62, 54, 72, 66, 80, 58, 70, 88, 64, 76, 84]

function AnalyticsOverviewSkeleton() {
  return <div className="analytics-overview" aria-hidden="true">
    <section className="panel sk-ao-panel">
      <div className="sk-between">
        <Bar w={60} h={17} />
        <Bar w={116} h={12} soft />
      </div>
      <div className="sk-row" style={{ gap: 18 }}>
        <Bar w={96} h={34} r={9} />
        <Pill w={68} h={22} soft />
        <Pill w={76} h={22} soft />
      </div>
      <div className="sk-ao-bars">
        {overviewBarHeights.map((pct, i) => <Bar key={i} w="100%" h={`${pct}%`} r={4} soft={i % 3 === 0} />)}
      </div>
      <div className="sk-between">
        <Bar w={120} h={12} soft />
        <Bar w={84} h={12} soft />
      </div>
    </section>
    <section className="panel sk-ao-panel">
      <div className="sk-between">
        <Bar w={78} h={17} />
        <Bar w={92} h={12} soft />
      </div>
      <div className="sk-ao-grid">
        {[0, 1, 2, 3].map(i => <div key={i} className="sk-ao-cell">
          <Bar w={64} h={11} soft />
          <Bar w={52} h={22} />
        </div>)}
      </div>
      <div className="sk-col" style={{ gap: 10 }}>
        {[78, 56, 40].map((w, i) => <div key={i} className="sk-row">
          <Circle size={18} soft />
          <Bar w={56} h={12} />
          <Bar w={`${w}%`} h={7} r={999} soft style={{ flex: 1 }} />
        </div>)}
      </div>
    </section>
    <section className="panel overview-metrics sk-ao-panel">
      <div className="om-head">
        <Bar w={112} h={17} />
        <div className="sk-row">
          <Pill w={66} h={30} />
          <Pill w={72} h={30} soft />
        </div>
      </div>
      <div className="om-grid">
        {[0, 1].map(col => <div key={col} className="om-metric">
          <Bar w={82} h={14} soft />
          <Bar w={104} h={28} r={8} style={{ marginTop: 8, marginBottom: 12 }} />
          <div className="sk-ao-bars">
            {overviewBarHeights.slice(0, 10).map((pct, i) => <Bar key={i} w="100%" h={`${Math.max(20, (pct + col * 17) % 92)}%`} r={4} soft={i % 2 === 1} />)}
          </div>
          <div className="sk-om-rank">
            {[0, 1, 2].map(row => <div key={row} className="sk-om-rank-row">
              <Bar w={row === 1 ? '52%' : '64%'} h={13} />
              <Bar w={54} h={13} soft />
            </div>)}
          </div>
        </div>)}
      </div>
    </section>
  </div>
}

function PerformanceSkeleton() {
  return <>
    <div className="filters" aria-hidden="true">
      <Pill w={92} h={34} soft />
      <div className="filter-pills">
        {[74, 58, 66, 52, 62].map((w, i) => <Pill key={i} w={w} h={32} soft={i > 0} />)}
      </div>
      <Pill w={108} h={34} soft />
      <Pill w={102} h={34} soft />
    </div>
    <section className="g4" aria-hidden="true">
      {[0, 1, 2, 3].map(i => <div key={i} className="kpi-card">
        <Bar w={72} h={12} soft />
        <Bar w={58} h={26} r={7} style={{ marginTop: 8 }} />
      </div>)}
    </section>
    <section className="panel sk-review-list" aria-hidden="true">
      {[0, 1, 2].map(i => <article key={i} className="review-work">
        <div className="sk-review-work-head">
          <Bar w={70} h={48} r={8} />
          <div className="sk-col" style={{ gap: 6 }}>
            <Bar w={i === 1 ? '44%' : '56%'} h={16} />
            <Bar w="28%" h={12} soft />
          </div>
        </div>
        <div className="sk-review-work-rows">
          {[0, 1].map(row => <div key={row} className="review-site-row">
            <div className="sk-row"><Circle size={20} soft /><Bar w={72} h={13} /></div>
            <Bar w={84} h={20} />
            <div className="sk-row-wrap"><Bar w={52} h={12} soft /><Bar w={52} h={12} soft /><Bar w={52} h={12} soft /></div>
            <Pill w={66} h={30} soft />
          </div>)}
        </div>
      </article>)}
    </section>
  </>
}

function CompareSkeleton() {
  return <>
    <div className="filters" aria-hidden="true">
      <div className="filter-pills">
        {[68, 92, 84, 78].map((w, i) => <Pill key={i} w={w} h={32} soft={i > 0} />)}
      </div>
      <Pill w={172} h={34} soft />
    </div>
    <section className="archive-compare cmp-root" aria-hidden="true">
      <div className="cmp-toolbar sk-cmp-toolbar">
        <div className="cmp-status">
          <Bar w={34} h={34} r={11} soft />
          <div style={{ gap: 5 }}>
            <Bar w={112} h={14} />
            <Bar w={148} h={11} soft />
          </div>
        </div>
        <div className="cmp-toolbar-actions">
          <Pill w={122} h={32} soft />
          <Pill w={72} h={32} soft />
        </div>
      </div>
      <div className="archive-picker cmp-gallery">
        {Array.from({ length: 12 }, (_, i) => <div className="cmp-pick sk-cmp-pick" key={i}>
          <div className="cmp-pick-media"><Bar w="100%" h="100%" className="sk-cmp-cover" /></div>
          <div className="cmp-pick-body">
            <Bar w={i % 2 ? '84%' : '68%'} h={13} />
            <Bar w={i % 3 ? '58%' : '72%'} h={13} />
            <div className="cmp-pick-meta"><Bar w={62} h={10} soft /><Bar w={44} h={10} soft /></div>
          </div>
        </div>)}
      </div>
    </section>
  </>
}

function AnalyticsSkeleton({ subview = 'overview' }) {
  const active = analyticsTabs.some(([id]) => id === subview) ? subview : 'overview'
  return <>
    <PageHead title="数据分析" actions={<Pill w={88} h={36} />} />
    <nav className="filter-pills sk-nav-pills" aria-label="数据分析视图">
      {analyticsTabs.map(([id, label, href]) => <a key={id} href={href}
        className={`filter-pill${active === id ? ' on' : ''}`} aria-current={active === id ? 'page' : undefined}>{label}</a>)}
    </nav>
    {active === 'fans' && <FanAnalyticsSkeleton />}
    {active === 'overview' && <AnalyticsOverviewSkeleton />}
    {active === 'performance' && <PerformanceSkeleton />}
    {active === 'compare' && <CompareSkeleton />}
  </>
}

export function StorageBodySkeleton({ nested = false }) {
  const body = <>
    <section className="panel storage-capacity" aria-hidden="true">
      <div className="storage-volume">
        <div className="storage-volume-head">
          <div className="sk-col" style={{ gap: 6 }}>
            <Bar w={84} h={12} soft />
            <Bar w={164} h={26} r={8} />
          </div>
          <Bar w={132} h={14} soft />
        </div>
        <Bar w="100%" h={12} r={999} soft />
      </div>
      <div className="sk-storage-bars">
        {[0, 1, 2, 3].map(i => <div key={i} className="sk-storage-stat">
          <Bar w={68} h={11} soft />
          <Bar w={82} h={20} />
        </div>)}
      </div>
    </section>
    <section className="panel storage-list" aria-hidden="true">
      <div className="storage-toolbar">
        <div className="storage-toolbar-top">
          <div className="sk-row-wrap">
            {[64, 82, 82, 68].map((w, i) => <Pill key={i} w={w} h={30} soft={i > 0} />)}
          </div>
          <Pill w={164} h={32} soft />
        </div>
        <div className="filters">
          <Pill w={92} h={32} soft />
          <Pill w={104} h={32} soft />
          <Pill w={96} h={32} soft />
          <Pill w={128} h={32} soft />
        </div>
      </div>
      <div className="sk-storage-list-body">
        {Array.from({ length: 5 }, (_, i) => <div key={i} className="sk-storage-row">
          <Bar w={17} h={17} r={5} soft />
          <div className="sk-col" style={{ gap: 5 }}>
            <Bar w={i % 2 ? '62%' : '76%'} h={14} />
            <Bar w="38%" h={11} soft />
          </div>
          <div className="sk-storage-bar-col sk-col" style={{ gap: 5 }}>
            <Bar w="100%" h={8} r={999} soft />
            <Bar w="44%" h={11} soft />
          </div>
          <div className="sk-storage-act-col sk-row">
            <Bar w={58} h={14} />
            <Pill w={66} h={28} soft />
          </div>
        </div>)}
      </div>
    </section>
  </>
  if (nested) return body
  return <div className="sk-shell" role="status" aria-busy="true">
    <span className="sr-only">正在读取存储数据…</span>
    {body}
  </div>
}

function StorageSkeleton() {
  return <div className="storage-page">
    <PageHead title="存储管理" actions={<><Pill w={76} h={34} soft /><Pill w={72} h={34} /></>} />
    <div className="storage-scan-bar" aria-hidden="true">
      <span className="storage-dot running" />
      <Bar w={118} h={12} soft />
    </div>
    <StorageBodySkeleton nested />
  </div>
}

export function DraftListSkeleton({ nested = false, label = '正在读取草稿…' }) {
  const list = <ul className="sk-draft-list" aria-hidden="true">
    {Array.from({ length: 5 }, (_, i) => <li key={i}>
      <div className="sk-col" style={{ gap: 6 }}>
        <Bar w="42%" h={12} soft />
        <Bar w={i % 2 ? '76%' : '66%'} h={16} />
      </div>
      <div className="sk-col" style={{ gap: 6 }}>
        <Bar w={92} h={13} />
        <Bar w={118} h={12} soft />
      </div>
      <div className="row-actions">
        <Pill w={78} h={30} soft />
        <Pill w={72} h={30} soft />
      </div>
    </li>)}
  </ul>
  if (nested) return list
  return <div className="sk-shell" role="status" aria-busy="true">
    <span className="sr-only">{label}</span>
    {list}
  </div>
}

function DraftsSkeleton() {
  return <section className="draft-board">
    <PageHead title="创作稿" actions={<><Pill w={76} h={32} soft /><Pill w={98} h={32} soft /><Pill w={104} h={24} soft /></>} />
    <div className="row-actions" aria-hidden="true">
      <Pill w={96} h={32} soft />
      <Pill w={96} h={32} soft />
      <Pill w={78} h={32} soft />
    </div>
    <DraftListSkeleton nested />
  </section>
}

function AgentSkeleton() {
  return <div className="bot-workbench" aria-hidden="true">
    <div className="agent-session chat-desk sk-agent">
      <aside className="agent-session-nav sp-nav sk-agent-nav">
        <Bar w="100%" h={32} r={8} />
        <div className="sp-filters">
          <Bar w="100%" h={32} r={8} soft />
          <Bar w="100%" h={32} r={8} soft />
        </div>
        <Bar w="100%" h={32} r={8} soft />
        {Array.from({ length: 6 }, (_, i) => <div key={i} className="sk-agent-item">
          <Circle size={22} soft />
          <div className="sk-col" style={{ gap: 5 }}>
            <Bar w={i % 2 ? '72%' : '86%'} h={12} />
            <Bar w="52%" h={10} soft />
          </div>
        </div>)}
      </aside>
      <section className="agent-session-stream sk-agent-stream">
        <header className="agent-session-head">
          <Circle size={22} />
          <div className="sk-col" style={{ gap: 5 }}>
            <Bar w={164} h={14} />
            <Bar w={112} h={11} soft />
          </div>
          <Pill w={82} h={30} soft style={{ marginLeft: 'auto' }} />
        </header>
        <div className="sk-agent-msgs">
          <div className="sk-agent-msg">
            <div className="sk-row"><Circle size={20} /><Bar w={76} h={12} soft /></div>
            <Bar w="78%" h={14} />
            <Bar w="62%" h={14} soft />
          </div>
          <div className="sk-agent-msg is-user">
            <Bar w="86%" h={13} />
            <Bar w="54%" h={13} soft />
          </div>
          <div className="sk-agent-msg">
            <div className="sk-row"><Circle size={20} /><Bar w={84} h={12} soft /></div>
            <Bar w="88%" h={14} />
            <Bar w="74%" h={14} soft />
            <Bar w="48%" h={14} soft />
          </div>
        </div>
        <div className="sk-agent-composer">
          <div className="sk-agent-input">
            <Bar w="44%" h={13} soft />
            <Pill w={64} h={28} />
          </div>
        </div>
      </section>
    </div>
  </div>
}

export function WorkbenchSkeleton({ view = 'overview', filter = {}, routeReady = true }) {
  if (!routeReady) {
    return <div className="sk-shell sk-boot" aria-busy="true" role="status">
      <span className="sr-only">正在读取工作区记录…</span>
    </div>
  }
  return <div className="sk-shell" data-skeleton-view={view} aria-busy="true">
    <span className="sr-only" role="status">正在读取工作区记录…</span>
    {view === 'overview' && <OverviewSkeleton />}
    {view === 'stickers' && <ArchiveSkeleton layout="grid" />}
    {view === 'archive' && <ArchiveSkeleton layout={filter.layout === 'list' ? 'list' : 'grid'} />}
    {view === 'distribution' && <DistributionSkeleton calendar={filter.view === 'calendar'} />}
    {view === 'analytics' && <AnalyticsSkeleton subview={filter.view} />}
    {view === 'storage' && <StorageSkeleton />}
    {view === 'drafts' && <DraftsSkeleton />}
    {view === 'agent' && <AgentSkeleton />}
  </div>
}
