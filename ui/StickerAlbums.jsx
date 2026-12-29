import React from 'react'
import { Action, PageHead, StickerChanges, StickerSyncControl } from './ViewParts'
import { Cover, StatusChip, StickerListingLink, useDesk } from './shared'
import { metricText, TrafficReport, useTrafficSync } from './TrafficSync'
import useStickerSync from './useStickerSync'

const metrics = ['累计下载', '累计发送']
const number = new Intl.NumberFormat('zh-CN')

function AlbumTotal({ rows, name }) {
  const known = rows.filter(({ snap }) => Number.isFinite(snap?.metrics?.[name]))
  const total = known.reduce((sum, { snap }) => sum + snap.metrics[name], 0)
  const approximate = known.some(({ snap }) => snap.approximateMetrics?.includes(name))
  return <div>
    <dt>{name}{known.length !== rows.length && <small> · {known.length}/{rows.length} 套有数据</small>}</dt>
    <dd>{known.length ? (approximate ? '约 ' : '') + number.format(total) : '—'}</dd>
  </div>
}

function AlbumCard({ work, channel, snap, commonTime }) {
  const { episodeLabel, when } = useDesk()
  const listed = channel.status === 'listed'
  const artist = channel.account || channel.configuredAccount
  const date = listed && channel.publishedAt && when(channel.publishedAt).slice(0, 16)
  return <article className="panel album-card" data-album={work.id} aria-label={work.title}>
    <div className="album-identity">
      <Action className="album-open" data-work={work.id} data-channel="stickers" aria-label={`查看专辑 · ${work.title}`}>
        <Cover work={work} className="album-art" />
        <span>
          <span className="album-series">{[work.series, episodeLabel(work.episode)].filter(Boolean).join(' · ')}</span>
          <strong>{work.title}</strong>
          {artist && <span className="album-artist">{artist}</span>}
        </span>
      </Action>
      <StatusChip status={channel.status} />
    </div>
    <dl className="album-values">
      {metrics.map(name => <div key={name}><dt>{name}</dt><dd>{metricText(snap ?? {}, name)}</dd></div>)}
    </dl>
    <footer>
      <div className="album-dates">
        {listed && <span>{date ? <>上架 <time>{date}</time></> : '上架日期待确认'}</span>}
        {!commonTime && snap?.capturedAt && <span>采集 <time>{when(snap.capturedAt).slice(0, 16)}</time></span>}
      </div>
      <StickerListingLink work={work} />
      <Action className="text-button" data-edit={work.id} data-channel="stickers">登记</Action>
      <Action className="text-button" data-work={work.id} data-channel="stickers" data-tab="data">数据记录</Action>
    </footer>
  </article>
}

function AlbumTraffic({ sync }) {
  const { state, error, readError, update } = sync
  const status = state?.batch?.status ?? state?.status
  const active = ['awaiting_login', 'failed', 'partial', 'running'].includes(status)
  const report = (state?.batch || state?.task || state?.lastAutomaticBatch) && <TrafficReport sync={sync} />
  return <>
    {error && <p role="alert" className="traffic-error">{error} {readError && <Action onClick={() => void update()}>重读状态</Action>}</p>}
    {state?.busyElsewhere && <p className="work-sub" role="status">自媒体正在采集</p>}
    {report && <div className="traffic-sync capture-body album-traffic">
      {active ? report : <details className="capture-fold"><summary>上次采集{status === 'cancelled' ? ' · 已取消' : ''}</summary>{report}</details>}
    </div>}
  </>
}

export default function StickerAlbums({ request, refresh, preserveEditingFocus }) {
  const { catalog, snapshotFor, live, when } = useDesk()
  const sync = useTrafficSync(request, refresh, '/api/sticker-traffic')
  const checks = useStickerSync(request, refresh)
  const rows = catalog.works.map(work => ({ work, channel: work.channels.stickers, snap: snapshotFor(work.id, 'stickers') }))
  const published = rows.filter(({ channel }) => live.has(channel.status))
  const checkChanges = checks.job?.changes ?? []
  const times = new Set(rows.map(({ snap }) => snap?.capturedAt).filter(Boolean))
  const commonTime = times.size === 1 && [...times][0]
  const { state, pending, readError, update } = sync
  const running = state?.status === 'running'
  const disabled = !state || !!readError || pending || running || state.busyElsewhere || state.status === 'awaiting_login' || !published.length
  return <div className="album-library">
    <PageHead title="微信表情" actions={<>
      <Action className="btn btn-pill btn-sm" data-create="" data-channel="stickers">新建专辑</Action>
      <Action className="btn btn-primary btn-sm" disabled={disabled}
        onClick={() => void update({ action: 'start', scope: 'all', mode: 'works' })}>{running ? '采集中…' : '采集作品数据'}</Action>
    </>} />
    <section className="panel album-overview" aria-label="专辑概况">
      <div className="album-summary">
        <dl className="album-values">
          <div><dt>专辑</dt><dd>{rows.length}<small>已上架 {published.length}</small></dd></div>
          {metrics.map(name => <AlbumTotal key={name} name={name} rows={published} />)}
        </dl>
        <StickerSyncControl stickerSync={checks} preserveEditingFocus={preserveEditingFocus} />
      </div>
      {checkChanges.length > 0 && <details className="album-changes">
        <summary>核对变更（{checkChanges.length}）</summary><StickerChanges changes={checkChanges} />
      </details>}
      <AlbumTraffic sync={sync} />
    </section>
    <section aria-labelledby="album-section-title">
      <header className="album-grid-head">
        <h2 id="album-section-title">全部专辑</h2>
        {commonTime && <span>最近采集 <time>{when(commonTime).slice(0, 16)}</time></span>}
      </header>
      {rows.length ? <div className="album-grid">
        {rows.map(row => <AlbumCard key={row.work.id} {...row} commonTime={commonTime} />)}
      </div> : <p className="empty-state">暂无微信表情专辑</p>}
    </section>
  </div>
}
