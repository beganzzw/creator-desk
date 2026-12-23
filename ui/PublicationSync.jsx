import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Action, SelectControl } from './FormControls'
import { channelProgress, ChannelStates, ChannelTimes, editionForPlatform, Logo, stickerCheckedTime, useDesk } from './shared'
import { basePlatform } from '../content-key.mjs'
import { StickerSyncControl, stickerSyncSummary } from './ViewParts'

const endpoint = '/api/publication-sync'

// Keep an active sync running when the user switches views.
export function usePublicationSync(active, request, refresh) {
  const [state, setState] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const current = useRef(null)
  const needsRefresh = useRef(false)
  const observed = useRef(null)

  const run = useCallback(async body => {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setPending(true)
    setError('')
    if (body?.platform) needsRefresh.current = true
    try {
      while (!signal.aborted) {
        const result = await request(endpoint, body, signal)
        if (signal.aborted) return
        if (body && !Array.isArray(result?.platforms)) {
          body = undefined
          continue
        }
        if (result.last && observed.current && result.last.at !== observed.current && result.last.changed) needsRefresh.current = true
        if (result.last) observed.current = result.last.at
        setState(result)
        if (!result.running) {
          if (needsRefresh.current) {
            needsRefresh.current = false
            await refresh()
          }
          break
        }
        needsRefresh.current = true
        body = undefined
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
    } catch (e) {
      const reason = body?.platform ? '启动同步失败' : body ? '保存自动核对设置失败' : '读取同步状态失败'
      if (!signal.aborted) setError(`${reason}：${e.message}`)
    } finally {
      if (current.current === controller) {
        current.current = null
        setPending(false)
      }
    }
  }, [request, refresh])

  useEffect(() => () => {
    current.current?.abort()
    current.current = null
  }, [])
  useEffect(() => {
    if (!active) return
    void run()
    const timer=setInterval(()=>{if(!document.hidden && !document.querySelector('[role="dialog"]')) void run()},30000)
    return ()=>clearInterval(timer)
  }, [active, run])
  return { state, pending, error, run }
}

function SyncResult({ last, run, busy, platformId }) {
  const [selected, select] = useState(null)
  const issues = [...new Set(last.issues ?? [])]
  if (last.loginRequired && !issues.some(issue => issue.includes('登录'))) issues.unshift('待登录')
  const waitingLogin = Boolean(last.loginRequired || last.loginAccounts?.length)
  return <>
    <div>最近同步 {stickerCheckedTime(last.at) || last.at}</div>
    <div>核对 {last.checked} 条 · 变更 {last.changed} 条</div>
    {issues.length > 0 && <ul className="publication-sync-issues" aria-label="冲突与失败原因">
      {issues.map(issue => <li key={issue}>{issue}</li>)}
    </ul>}
    {(waitingLogin || issues.length > 0 && !last.suggestions?.length && !last.materialChanges?.length) && run && <div className="publication-login">
      <Action className="btn btn-pill" disabled={busy} onClick={() => void run({ platform: platformId || 'all' })}>{waitingLogin ? last.loginPageNeeded ? '打开登录页' : '已登录，继续核对' : '重新核对'}</Action>
    </div>}
    {last.materialChanges?.map(item => <div className="publication-material-change" key={`${item.workId}/${item.platform}`}>
      <span>当前素材与登记版本不同</span>
      <Action className="btn btn-pill" disabled={busy} onClick={() => void run({action:'rebind-material', workId:item.workId, platform:item.platform})}>确认当前素材并重新核对</Action>
    </div>)}
    {run && last.suggestions?.map(s => <div key={s.token} className="publication-candidate">
      <strong>{s.platformTitle}</strong>
      <div>{s.account} · {s.duration || '视频'}</div>
      <div>本地已发布 {s.publishedAt}</div><div>平台{s.status==='booked'?'已预约':'已发布'} {s.at}</div>
      <div>笔记 ID {s.noteId}</div>
      {selected===s.token ? <>
        <Action className="btn btn-pill" disabled={busy} onClick={()=>{select(null);void run({platform:'xhs',confirmBooking:s.token})}} >{s.status==='booked'?'确认改为预约':'确认关联笔记'}</Action>
        <Action className="text-button" onClick={()=>select(null)}>取消</Action>
      </> : <Action className="btn btn-pill" disabled={busy} onClick={()=>select(s.token)}>关联笔记并更正本地登记</Action>}
    </div>)}
  </>
}

function PublicationChannels({ platform }) {
  const { catalog, distributionEntries, platform: lookup } = useDesk()
  const records = []
  for (const work of catalog.works) {
    for (const { id, channel, schedule } of distributionEntries(work)) {
      if (platform !== 'all' && basePlatform(id) !== platform) continue
      const progress = channelProgress(channel, schedule)
      if (progress.detailed || (channel.publicationSync && progress.labels.length)) records.push({ work, id, channel, progress })
    }
  }
  if (!records.length) return null
  records.sort((a, b) => Number(b.progress.failed) - Number(a.progress.failed))
  return <div className="publication-channels" role="region" aria-label="渠道发布状态">
    {records.map(({ work, id, channel, progress }) => <div className="publication-channel" key={`${work.id}/${id}`}>
      <Action className="work-title-btn" data-work={work.id} data-edition={editionForPlatform(id)} data-tab="records"><Logo id={id} small />{lookup(id)?.name ?? id} · {work.title}</Action>
      <ChannelStates progress={progress} />
      <div>{channel.account}<ChannelTimes progress={progress} /></div>
    </div>)}
  </div>
}

function SyncIcon({ name }) {
  const paths = {
    enabled: 'M12 2 3.5 5.5V11c0 5.6 4.3 9.2 8.5 11 4.2-1.8 8.5-5.4 8.5-11V5.5L12 2Z M8 12l2.7 2.7L16 9',
    idle: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M9.5 9v6m5-6v6',
    refresh: 'M20.5 10A8.7 8.7 0 0 0 5 6.5L3 9m0-5v5h5 M3.5 14A8.7 8.7 0 0 0 19 17.5l2-2.5m0 5v-5h-5',
    down: 'M6 9l6 6 6-6',
  }
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>
}

export function PublicationSync({ sync, stickerSync, preserveEditingFocus }) {
  const { state, pending, error, run } = sync
  const { platforms = [], last, running, current } = state ?? {}
  const detailed = platforms.some(item => Object.hasOwn(item, 'last') || item.pending != null)
  const active = running && !error ? platforms.find(item => item.id === current) : null
  const busy = pending || Boolean(running && !error)
  const [expanded, expand] = useState(false)
  const [selection, select] = useState('all')
  const platform = expanded && platforms.some(item => item.id === selection) ? selection : 'all'
  const waiting = platforms.filter(item => item.pending > 0)
  const pendingCount = platforms.reduce((total, item) => total + (item.pending ?? 0), 0)
  const needsAttention = result => result?.loginRequired || result?.loginAccounts?.length || result?.issues?.length ||
    result?.suggestions?.length || result?.materialChanges?.length
  const visible = platforms.filter(item => expanded || needsAttention(item.last))
  const sticker = stickerSync?.job
  const showSticker = stickerSync && (expanded || stickerSync.readError || stickerSync.actionError ||
    ['running', 'failed'].includes(sticker?.status) || stickerSyncSummary(stickerSync).login)
  const latest = detailed ? platforms.map(item => item.last?.at).filter(Boolean).sort().at(-1) : last?.at
  const checked = stickerCheckedTime(latest)
  const today = stickerCheckedTime(new Date().toISOString()).slice(0, 10)
  const automatic = state?.automatic
  return <section className="publication-sync" aria-label="同步发布状态">
    <div className="publication-sync-bar">
      <div className="publication-sync-summary" role="status">
        <span className="publication-mode" data-auto={automatic === true && !error}>
          <span className="publication-mode-icon"><SyncIcon name={automatic && !error ? 'enabled' : 'idle'} /></span>
          {error ? '核对状态不可用' : !state ? '读取核对状态…' : automatic ? '自动核对已开启' : '自动核对已关闭'}
        </span>
        {detailed && <span className="publication-count">待核对 <strong>{pendingCount}</strong> 条</span>}
        {waiting.length > 0 && !expanded && <span className="publication-breakdown">
          {waiting.slice(0,3).map(item => <span key={item.id}><Logo id={item.id} small />{item.name} <b>{item.pending}</b></span>)}
          {waiting.length > 3 && <span>另 {waiting.length - 3} 个平台</span>}
        </span>}
      </div>
      <div className="publication-sync-buttons">
        {running && !error ? <span className="publication-sync-running">正在同步{active?.name || '发布状态'}…</span> :
          checked && <span className="publication-last">最近同步 {checked.startsWith(today) ? checked.slice(11) : checked}</span>}
        <Action className="btn btn-pill publication-now" data-running={!!running} disabled={busy || (!error && !platforms.length)} onMouseDown={preserveEditingFocus}
          onClick={() => run(error ? undefined : { platform })}>
          <SyncIcon name="refresh" />{error ? '重新读取同步状态' : platform === 'all' ? '立即同步' : `同步${platforms.find(item => item.id === platform).name}`}
        </Action>
        <Action aria-expanded={expanded} aria-controls="publication-options" onClick={() => { select('all'); expand(!expanded) }}>
          核对详情 <SyncIcon name="down" />
        </Action>
      </div>
    </div>
    <div id="publication-options" hidden={!expanded}>
      <div className="publication-sync-actions">
        <SelectControl label="同步平台" choices={[[ 'all', '全部作品平台' ], ...platforms.map(item => [item.id, item.name])]}
          value={platform} onValueChange={select} disabled={busy || !platforms.length} />
        <label className="publication-sync-auto">
          <input type="checkbox" role="switch" checked={state?.automatic === true} disabled={busy || !state || Boolean(error)}
            onChange={event => run({ automatic: event.target.checked })} />
          自动核对预约和审核中的作品
        </label>
      </div>
      {expanded && <PublicationChannels platform={platform} />}
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {state && (detailed ? visible.length > 0 : expanded || needsAttention(last)) && <div className="publication-sync-result" role="status">
      {detailed ? visible.map(item => <div className="publication-sync-platform" data-alert={Boolean(needsAttention(item.last))} key={item.id}>
        <div className="publication-sync-heading">
          <Logo id={item.id} small /><strong>{item.name}</strong>
          {active?.id === item.id && <span className="publication-sync-running">核对中</span>}
          {item.pending != null && <span>{item.pending === 0 && !item.last ? '无待核对记录' : `待核对 ${item.pending} 条`}</span>}
        </div>
        {item.last ? <SyncResult last={item.last} run={run} busy={busy} platformId={item.id} /> : item.pending !== 0 && active?.id !== item.id && '暂无同步记录'}
      </div>) : <div>
        {last && <SyncResult last={last} run={run} busy={busy} platformId="all" />}
        {!last && !running && !error && (platforms.length ? '暂无同步记录' : '暂无可核对平台')}
      </div>}
    </div>}
    {showSticker && <StickerSyncControl stickerSync={stickerSync} preserveEditingFocus={preserveEditingFocus} />}
  </section>
}
