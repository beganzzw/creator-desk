import { useCallback, useEffect, useRef, useState } from 'react'
import { isImageSet } from './PlatformMaterial'
import { editionForPlatform } from '../work-editions.mjs'
import { CatalogContext, todayBeijing } from './shared'
import Storage from './Storage'
import Overview from './Overview'
import useMessages from './useMessages'
import useStickerSync from './useStickerSync'
import { usePublicationSync } from './PublicationSync'
import { Distribution, Archive, Calendar, AgentQueue } from './Views'
import Dialogs from './Dialogs'
import { registerPublishWatch, watchSkipped, fetchDraft } from '../chrome-extension/desk-api'

const views = { overview: '总览', distribution: '发布计划', calendar: '日历', archive: '作品档案', storage: '存储管理', agent: 'Bot' }
const sections = { overview: Overview, distribution: Distribution, calendar: Calendar, archive: Archive, storage: Storage, agent: AgentQueue }
const clockFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

async function request(path, body, signal) {
  const res = await fetch(path, body === undefined ? { cache: 'no-store', signal } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  const payload = await res.json()
  if (!res.ok) {
    const error = new Error(payload.error || '工作台暂时无法读取资料。')
    error.status = res.status
    throw error
  }
  return payload
}

function hasEditingFocus() {
  return document.activeElement?.closest('input, select, textarea, [contenteditable=true], [data-filter], .filter-select-content')
}

function Clock() {
  const [parts, setParts] = useState({})
  useEffect(() => {
    function tick() { setParts(Object.fromEntries(clockFormat.formatToParts(new Date()).map(p => [p.type, p.value]))) }
    tick()
    const timer = setInterval(tick, 15000)
    return () => clearInterval(timer)
  }, [])
  return <time id="clock" className="clock" aria-label="当前时间"><small>{parts.month || '--'}/{parts.day || '--'} {parts.weekday}</small>{parts.hour || '--'}:{parts.minute || '--'}</time>
}

function ServiceVersion({ preserveEditingFocus, disconnected }) {
  const [status, setStatus] = useState(null)
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [feedback, setFeedback] = useState('')
  const pending = useRef(null)
  const container = useRef(null)
  const trigger = useRef(null)

  const load = useCallback(async (check = false) => {
    if (pending.current?.check) return
    pending.current?.controller.abort()
    const controller = new AbortController()
    pending.current = { controller, check }
    setChecking(check)
    setFeedback('')
    try {
      const result = await request('/api/update', check ? { action: 'check' } : undefined, controller.signal)
      if (!controller.signal.aborted) setStatus(result)
    } catch (e) {
      if (!controller.signal.aborted) setFeedback(`无法${check ? '检查更新' : '读取版本信息'}。请确认${check ? '网络连接' : '本地服务连接'}后重试。${e instanceof SyntaxError ? '' : e.message}`)
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null
        setChecking(false)
      }
    }
  }, [])

  useEffect(() => {
    void load()
    return () => pending.current?.controller.abort()
  }, [load])

  useEffect(() => {
    if (!open) return
    function dismissOutside(event) {
      if (!container.current.contains(event.target)) setOpen(false)
    }
    function escape(event) {
      if (event.key !== 'Escape') return
      if (container.current.contains(document.activeElement)) trigger.current.focus()
      setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('focusin', dismissOutside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('focusin', dismissOutside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const source = status?.installed === false
  const version = value => /^\d/.test(value) ? `v${value}` : value
  return <div className="service-version" ref={container}>
    <button type="button" ref={trigger} className={`light service-trigger ${disconnected ? '' : 'ok'}`} aria-expanded={open} aria-controls="service-version-panel"
      onMouseDown={preserveEditingFocus} onClick={() => {
        if (!open && !pending.current) void load()
        setOpen(!open)
      }}>
      本地服务 {disconnected ? '连接异常' : '运行中'} <span>{status?.currentVersion ? version(status.currentVersion) : '版本'}</span>
    </button>
    <section id="service-version-panel" className="service-panel" aria-labelledby="service-version-title" hidden={!open}>
      <h2 id="service-version-title">服务版本与更新</h2>
      {status && <dl>
          <dt>运行版本</dt><dd>{version(status.currentVersion)}</dd>
          <dt>自动更新</dt><dd>{source ? '源码部署' : status.enabled ? '已开启' : '已关闭'}</dd>
          <dt>npm 最新版</dt><dd>{status.latestVersion ? version(status.latestVersion) : '暂无记录'}</dd>
          {status.readyVersion && <><dt>已就绪</dt><dd>{version(status.readyVersion)}</dd></>}
          <dt>上次检查</dt><dd>{status.checkedAt ? <time dateTime={status.checkedAt}>{new Date(status.checkedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间）</time> : '尚未检查'}</dd>
      </dl>}
      <p role="status" className="service-feedback">{feedback || (!checking && status?.message) || (!status && !checking ? '正在读取…' : '')}</p>
      <button type="button" className="btn btn-pill" aria-disabled={checking} onMouseDown={preserveEditingFocus} onClick={() => load(true)}>{checking ? '检查中…' : '检查更新'}</button>
    </section>
  </div>
}

export default function Workbench() {
  const [catalog, setCatalog] = useState(null)
  const [view, setView] = useState('overview')
  const [filter, setFilter] = useState({})
  const [dialog, updateDialog] = useState(null)
  // Closing a nested form returns to the work that opened it.
  const setDialog = useCallback(next => updateDialog(previous => {
    const target = typeof next === 'function' ? next(previous) : next
    if (!target) return previous?.parent ?? null
    if (target.type === 'detail' && !target.edition && previous?.parent?.type === 'detail' && previous.parent.workId === target.workId) return previous.parent
    if (target === previous || target.type === 'detail') return target
    if (previous?.type === 'detail' || previous?.type === 'publish') return { ...target, parent: previous }
    return target
  }), [])
  useEffect(() => {
    if (!catalog || view !== 'archive' || !location.hash.startsWith('#archive?')) return
    const hash = new URLSearchParams(location.hash.split('?')[1])
    if (!hash.has('work') || dialog && dialog.type !== 'detail') return
    if (dialog) {
      hash.set('work', dialog.workId)
      hash.set('tab', dialog.tab || 'info')
      if (!dialog.reportId) hash.delete('report')
    } else {
      hash.delete('work'); hash.delete('tab'); hash.delete('report')
    }
    history.replaceState(null, '', `${location.pathname}${location.search}#archive${hash.size ? `?${hash}` : ''}`)
  }, [catalog, dialog, view])
  const [heroWorkId, setHero] = useState('')
  const [calendarMonth, setCalendarMonth] = useState(todayBeijing)
  const [actionError, reportError] = useState('')
  const [error, setError] = useState('')
  const [syncing, setSyncing] = useState(false)
  const current = useRef(null)
  const [running, setRunning] = useState(null)
  const generation = useRef(0)
  const nextFilter = useRef(null)
  const pending = useRef(new Set())
  const [pendingAgentActions, setPendingActions] = useState(new Set())
  const refresh = useCallback(async ({ quiet = false, saved } = {}) => {
    const serial = ++generation.current
    try {
      const updated = saved ?? await request('/api/catalog')
      if (serial !== generation.current) return
      setError('')
      setRunning(updated.runningSessions ?? null)
      if (JSON.stringify(current.current) !== JSON.stringify(updated)) {
        current.current = updated
        setCatalog(updated)
      }
    } catch (e) {
      if (serial !== generation.current) return
      if (!current.current) setError(e.message)
      else if (!quiet) reportError(`同步失败：${e.message}`)
    }
  }, [])

  const stickerSync = useStickerSync(request, refresh)
  const publicationSync = usePublicationSync(view === 'distribution' && Boolean(catalog), request, refresh)
  const messages = useMessages(request, dialog?.type === 'reminders', openMessage)
  const unreadChanges = messages.data?.unreadCount ?? 0
  const pendingMessages = messages.data?.pendingCount ?? 0
  async function openMessage(group) {
    if (dialog && dialog.type !== 'reminders') return
    const target=group.target
    if (!target || group.children) { setDialog({type:'reminders'}); return }
    const {kind,workId,id}=target
    const source=await request('/api/catalog').catch(()=>null)
    if (!source) { reportError('无法刷新消息对应的任务。'); setDialog(null); return }
    await refresh({quiet:true,saved:source})
    updateDialog(null)
    if (kind==='traffic') return go('overview?collection=1',{collection:'1'})
    if (kind==='stickers') return go('distribution',{platform:'stickers'})
    if (kind==='accounts') return setDialog({type:'accounts',platform:group.platform})
    if (kind==='work') {
      if (source.works.some(w=>w.id===workId)) return setDialog({type:'detail',workId})
      return reportError('该作品已不在当前工作区。')
    }
    if (source.sessionHistory?.[id]==='deleted') return reportError('该会话已从列表移除。')
    if (kind==='review') return openReport(workId,id)
    if (kind==='publish' && !source.agentTasks.some(t=>t.id===id)) return reportError('该发布任务已不在列表中。')
    if (kind==='publish' || kind==='handoff') go('agent',{messageTask:{id,kind}})
  }

  useEffect(() => {
    function navigate() {
      reportError('')
      const [route, query] = location.hash.slice(1).split('?')
      const params = new URLSearchParams(query)
      const workId = params.get('work')
      const legacyData = route === 'review' || route === 'agent/review/data'
      const legacyReport = route === 'agent/review' && workId
      const review = !legacyReport && (route === 'agent/review' || route === 'agent/review/chat')
      const bot = params.get('bot')
      const botChat = route === 'agent' && ['pi-local', 'local-quality', 'local-repair'].includes(bot)
      const name = legacyData || legacyReport ? 'archive' : review ? 'agent' : route
      const mode = legacyData ? 'analytics' : params.get('view')
      const tab = legacyReport ? 'review' : params.get('tab')
      if (legacyData || legacyReport) {
        const target = legacyData ? 'view=analytics' : `work=${encodeURIComponent(workId)}&tab=review`
        history.replaceState(null, '', `${location.pathname}${location.search}#archive?${target}`)
      }
      if (name === 'archive' && workId && !legacyData) {
        updateDialog({ type: 'detail', workId, tab, reportId: params.get('report') })
      } else updateDialog(null)
      setView(Object.hasOwn(views, name) ? name : 'overview')
      setFilter({ ...(nextFilter.current || {}),
        ...(name === 'archive' && ['analytics','compare'].includes(mode) && { view: mode }),
        ...(name === 'overview' && params.get('collection') === '1' && { collection: '1' }),
        ...(review && { bot: 'local-review', reviewView: route.endsWith('/chat') ? 'chat' : '', reviewWork: workId || '' }),
        ...(botChat && { bot, botChat: true, conversationWork: workId || '' }) })
      nextFilter.current = null
      window.scrollTo(0, 0)
    }
    navigate()
    const linked = new URLSearchParams(location.search).get('work')
    if (linked && !location.hash.includes('?work=') && !location.hash.startsWith('#agent')) setDialog({ type: 'detail', workId: linked })
    void refresh()
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {})
    window.addEventListener('hashchange', navigate)
    return () => { window.removeEventListener('hashchange', navigate); generation.current++ }
  }, [refresh])

  useEffect(() => {
    let disposed = false, busy = false
    const idle = () => !dialog && !syncing && !document.hidden && !hasEditingFocus() && window.getSelection()?.isCollapsed !== false &&
      !document.querySelector('[role="listbox"][data-state="open"]')
    async function poll(checkVersion) {
      if (busy || document.hidden) return
      busy = true
      try {
        if (checkVersion) {
          const before = generation.current
          const status = await request('/api/agent/status', undefined, AbortSignal.timeout(6000))
          if (disposed || generation.current !== before) return
          if (status.runningSessions) setRunning(old => JSON.stringify(old) === JSON.stringify(status.runningSessions) ? old : status.runningSessions)
          if (!agentOnly || status.version === current.current?.agentVersion) return
        }
        if (!disposed && idle()) await refresh({ quiet: true })
      } catch { if (!disposed && checkVersion) setRunning({}) }
      finally { busy = false }
    }
    const agentOnly = view === 'agent'
    let last = Date.now()
    const check = () => {
      const full = !agentOnly && Date.now() - last >= 60000 && idle()
      if (full) last = Date.now()
      return poll(!full)
    }
    const show = () => poll(false)
    const onPageShow = event => { if (event.persisted) show() }
    const timer = setInterval(check, agentOnly ? 2500 : 10000)
    if (view === 'agent') check()
    window.addEventListener('focus', show)
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('visibilitychange', show)
    return () => { disposed = true; clearInterval(timer); window.removeEventListener('focus', show); window.removeEventListener('pageshow', onPageShow); document.removeEventListener('visibilitychange', show) }
  }, [view, filter.bot, dialog, syncing, refresh])

  useEffect(() => {
    let launch
    function captureLaunch(event) {
      const button = event.target.closest?.('button[data-launch][data-channel]')
      if (!event.isTrusted || !button || button.disabled) return
      const { launch: workId, channel: platformId, schedule: scheduledAt, materialKey } = button.dataset
      // Older content scripts drop time and content type. Stop before their document capture listener.
      if ((scheduledAt || materialKey || platformId.includes('__')) && document.dispatchEvent(new Event('desk:manual-probe', { cancelable: true }))) {
        event.preventDefault()
        event.stopPropagation()
        setDialog({ type: 'help', method: 'manual', workId, platformId, scheduledAt, materialKey })
        return
      }
      // v1.1 claims the click at document capture, then emits a bare success event.
      // Keep its request unambiguous if a second platform is clicked before the reply.
      if (launch?.event.defaultPrevented) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      reportError('')
      launch = { event, workId: button.dataset.launch, platform: button.dataset.channel }
    }
    function opened(event) {
      const target = event.detail ?? (launch?.event.defaultPrevented && launch)
      launch = null
      if (!target?.workId || !target.platform) return
      setDialog(previous => ['publish', 'enqueue'].includes(previous?.type) && previous.workId === target.workId ? null : previous)
      // v1.2 already registered in the worker, even if Chrome couldn't show its panel.
      if (target.manualReceipt || watchSkipped(target.watch)) return
      if (target.watch && !target.watch.watching) reportError(target.watch.message)
      if (!target.watch) void fetchDraft('', target.workId, target.platform)
        .then(draft => registerPublishWatch('', target, draft.watchEnabled)).then(result => {
        if (watchSkipped(result)) return
        if (!result.watching) reportError(result.message)
        document.dispatchEvent(new CustomEvent('desk:watch-feedback', { detail: result.message }))
      }).catch(error => reportError(error.message))
    }
    function finishLaunch(event) {
      if (launch?.event.defaultPrevented && typeof event.detail === 'string') reportError(event.detail)
      launch = null
    }
    window.addEventListener('click', captureLaunch, true)
    document.addEventListener('desk:publish-opened', opened)
    document.addEventListener('desk:publish-feedback', finishLaunch)
    return () => {
      window.removeEventListener('click', captureLaunch, true)
      document.removeEventListener('desk:publish-opened', opened)
      document.removeEventListener('desk:publish-feedback', finishLaunch)
    }
  }, [setDialog])

  useEffect(() => {
    const saved = () => refresh()
    document.addEventListener('desk:receipt-saved', saved)
    return () => document.removeEventListener('desk:receipt-saved', saved)
  }, [refresh])

  function openReport(workId, reportId) {
    if (!current.current?.works.some(work => work.id === workId)) return reportError('该作品已不在当前工作区。')
    updateDialog({ type: 'detail', workId, tab: 'review', reportId })
  }
  const setArchiveFilter = useCallback(next => {
    setFilter(next)
    const hash = ['analytics', 'compare'].includes(next.view) ? `#archive?view=${next.view}` : '#archive'
    if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`)
  }, [])
  const setAgentFilter = useCallback(next => {
    setFilter(next)
    const hash = next.bot === 'local-review' ? `${next.reviewWork || next.reviewView === 'chat' ? '#agent/review/chat' : '#agent/review'}${next.reviewWork ? `?work=${encodeURIComponent(next.reviewWork)}` : ''}` : next.botChat && next.bot ? `#agent?bot=${encodeURIComponent(next.bot)}${next.conversationWork ? `&work=${encodeURIComponent(next.conversationWork)}` : ''}` : '#agent'
    if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`)
  }, [])
  function go(name, filters) {
    if (name === 'review') { name = 'archive?view=analytics'; filters = { ...filters, view: 'analytics' } }
    if (name === 'agent/review/chat') filters = { ...filters, bot: 'local-review', reviewView: 'chat' }
    const hash = `${name}${name.startsWith('agent/review') && filters?.reviewWork ? `?work=${encodeURIComponent(filters.reviewWork)}` : ''}`
    if (location.hash === `#${hash}`) setFilter(filters)
    else { nextFilter.current = filters; location.hash = hash }
  }
  function act(id, path, params) {
    return runAction(id, path, { id, ...params })
  }
  async function runAction(key, path, body) {
    if (pending.current.has(key)) return
    pending.current.add(key)
    setPendingActions(new Set(pending.current))
    try {
      const result = await request(path, body)
      await refresh({ saved: result.catalog })
    }
    catch (e) { reportError(e.message) }
    finally { pending.current.delete(key); setPendingActions(new Set(pending.current)) }
  }
  async function click(event) {
    const button = event.target.closest?.('button')
    if (!button || event.defaultPrevented || button.disabled || !catalog) return
    reportError('')
    const data = button.dataset
    if (data.storageWork) {
      updateDialog(null)
      go('storage', { storageWork: data.storageWork })
    }
    else if (data.reviewChat) {
      updateDialog(null)
      go('agent/review/chat', { reviewWork: data.reviewChat })
    }
    else if (data.reviewWork) openReport(data.reviewWork)
    else if (data.work) setDialog({ type: 'detail', workId: data.work, edition: data.edition, tab: data.tab })
    else if (data.edit || 'openPlan' in data) setDialog({ type: 'plan', workId: data.edit, platformId: data.channel || data.defaultPlatform, returnDetail: dialog?.type === 'detail' })
    else if ('openReminders' in data) setDialog({ type: 'reminders' })
    else if (data.manageAccounts) setDialog({ type: 'accounts', platform: data.manageAccounts })
    else if ('create' in data) setDialog({ type: 'work' })
    else if (data.choosePublish) setDialog({ type: 'publish', workId: data.choosePublish, edition: data.edition, platformId: data.channel })
    else if (data.launch) setDialog({ type: 'help', workId: data.launch, platformId: data.channel, method: data.method, scheduledAt: data.schedule, materialKey: data.materialKey })
    else if (data.enqueueWork) setDialog({ type: 'enqueue', workId: data.enqueueWork, platformId: data.channel, method: data.method })
    else if (data.agentPick || data.handoffWork) setDialog({ type: 'handoff', workId: data.handoffWork || data.agentPick, edition: data.edition })
    else if ('manageHandoffBots' in data) setDialog({ type: 'handoff-bots' })
    else if (data.agentRetry) setDialog({ type: 'retry', id: data.agentRetry })
    else if (data.agentBindBot) await act(data.agentBindBot, '/api/agent/bots/bind', {})
    else if (data.agentStart) await act(data.agentStart, '/api/agent/start', {})
    else if (data.agentResume) await act(data.agentResume, '/api/agent/resume', data.refreshMaterials ? { refreshMaterials: true } : {})
    else if (data.agentCheck) await act(data.agentCheck, '/api/agent/check-receipt', data.manualPublished ? { manualPublished: true } : {})
    else if (data.checkPublished) await runAction(`${data.checkPublished}:${data.channel}`, '/api/agent/check-receipt', { workId: data.checkPublished, platform: data.channel, manualPublished: true })
    else if (data.agentCancel) await act(data.agentCancel, '/api/agent/tasks/update', { status: 'cancelled', message: '用户在工作台取消任务' })
    else if (data.agentRemove) await act(data.agentRemove, '/api/agent/tasks/remove', {})
    else if (data.goto) {
      const next = {}
      if (data.gotoStatus) next.status = data.gotoStatus
      if (data.gotoPlatform) next.platform = data.gotoPlatform
      go(data.goto, next)
    }
    else if (data.platform) go('distribution', { platform: data.platform })
    else if ('copyAgentPrompt' in data || data.copy) {
      let text
      if (data.copy) {
        const work = catalog.works.find(item => item.id === data.copyWork)
        const config = work?.editions?.[editionForPlatform(data.copy)]
        if (!isImageSet(work?.channels[data.copy]) && (config?.paths?.copy || config?.copy)) {
          try {
            const query = new URLSearchParams({ workId: work.id, platform: data.copy })
            const draft = await request(`/api/publish?${query}`)
            if (!draft.materials?.sourceText || draft.materialError) throw new Error(draft.materialError || '当前版本缺少平台文案。')
            text = draft.materials.sourceText
          } catch (error) { reportError(error.message); return }
        } else text = work?.channels[data.copy]?.copyText
      } else text = document.getElementById('agent-prompt-code')?.textContent
      try { await navigator.clipboard.writeText(text || '') }
      catch { reportError('无法访问剪贴板。') }
    }
  }
  function preserveEditingFocus(event) {
    if (hasEditingFocus() || window.getSelection()?.isCollapsed === false) {
      event.preventDefault()
    }
  }
  async function syncManually() {
    setSyncing(true)
    reportError('')
    try { await refresh() }
    finally { setSyncing(false) }
  }
  const count = Object.keys(running ?? {}).length
  const Section = sections[view]
  return (
    <CatalogContext.Provider value={catalog}>
      <div onClick={click}>
        <div className="bgfx" aria-hidden="true" />
        <a className="skip" href="#main">跳到主要内容</a>
        <div className="shell" data-view={view}>
          <header className="topbar">
            <div className="top-left">
              <a className="brand" href="#overview">
                <span className="brand-mark" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                    <path d="M4 19V9 M10 19V5 M16 19v-7 M21 19v-4" />
                  </svg>
                </span>
                <span className="brand-name">洞察</span>
              </a>
            </div>
            <nav className="nav-pills" aria-label="工作台导航">
              {Object.entries(views).map(([name, label]) => (
                <a key={name} href={`#${name}`} data-view={name} aria-current={view === name ? 'page' : undefined}>
                  {label}
                  {name === 'agent' && <span className="nav-badge" id="agent-badge" aria-label={`${count} 个会话执行中`} hidden={!count}>{count}</span>}
                </a>
              ))}
            </nav>
            <div className="top-right">
              <div className="lights" id="top-lights" aria-label="工作区状态">
                <ServiceVersion preserveEditingFocus={preserveEditingFocus} disconnected={messages.disconnected} />
                <span className={'light' + (catalog ? ' ok' : '')} id="light-works">
                  {catalog ? `${catalog.works.length} 件作品 · ${new Set(catalog.works.map(w => w.series)).size} 系列` : '读取中'}
                </span>
              </div>
              <div className="top-actions">
                <button id="reminders-btn" type="button" className="btn btn-pill reminders-trigger" data-open-reminders=""
                  disabled={!catalog} onMouseDown={preserveEditingFocus}
                  aria-haspopup="dialog" data-pending={pendingMessages > 0 || undefined}
                  aria-label={`消息中心，${unreadChanges} 组未读，${pendingMessages} 组待处理`}>
                  <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true"><path d="M5.5 10a6.5 6.5 0 0 1 13 0c0 3.8 1.3 5.2 2 6.4a1 1 0 0 1-.9 1.5H4.4a1 1 0 0 1-.9-1.5c.7-1.2 2-2.6 2-6.4ZM10 21a3.3 3.3 0 0 0 4 0M12 2v1.5" /></svg>
                  {unreadChanges > 0 && <span className="nav-badge" aria-hidden="true">{unreadChanges}</span>}
                </button>
                <button id="refresh" className="btn btn-pill" disabled={syncing} onMouseDown={preserveEditingFocus} onClick={syncManually}>
                  {syncing ? '同步中…' : '同步作品'}
                </button>
                <button id="new-plan" className="btn btn-primary" data-open-plan="" disabled={!catalog}>＋ 登记计划</button>
              </div>
              <Clock />
            </div>
          </header>
          <main id="main" tabIndex={-1}>
            <div id="content" className="content">
              {actionError && <p className="form-error" role="alert">{actionError}</p>}
              {catalog ? (
                <Section runningSessions={running} catalog={catalog} filter={filter} setFilter={view === 'agent' ? setAgentFilter : view === 'archive' ? setArchiveFilter : setFilter} calendarMonth={calendarMonth}
                  setCalendarMonth={setCalendarMonth} heroWorkId={heroWorkId} onHeroChange={setHero}
                  onReport={openReport} pendingAgentActions={pendingAgentActions} publicationSync={publicationSync} stickerSync={stickerSync} request={request} refresh={refresh} preserveEditingFocus={preserveEditingFocus} />
              ) : <p className="empty-state">{error || '正在读取工作区记录…'}</p>}
            </div>
          </main>
        </div>
        {catalog && <Dialogs reviewEnabled={catalog.agentBots?.find(bot => bot.id === 'local-review')?.enabled !== false} dialog={dialog} setDialog={setDialog} refresh={refresh} actionError={actionError} reportError={reportError} request={request} messages={messages} />}
      </div>
    </CatalogContext.Provider>
  )
}
