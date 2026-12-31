import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isImageSet } from './PlatformMaterial'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { Modal, DialogHeader } from './DialogParts'
import { InlineSkeleton, WorkbenchLoadError, WorkbenchSkeleton } from './LoadingSkeleton'
import { PreferencesDialog } from './WorkSessions'
import { Analytics } from './Analytics'
import { DraftBoard } from './CreativeDrafts'
import { AdvancedBots, CatalogContext, splitCatalog, todayBeijing } from './shared'
import Storage from './Storage'
import Overview from './Overview'
import useMessages from './useMessages'
import StickerAlbums from './StickerAlbums'
import { usePublicationSync } from './PublicationSync'
import { WorkMonitorProvider } from './WorkMonitor'
import { Distribution, Archive, AgentQueue } from './Views'
import Dialogs from './Dialogs'
import { registerPublishWatch, watchSkipped, fetchDraft } from '../chrome-extension/desk-api'

const views = { overview: '总览', archive: '作品', distribution: '发布', analytics: '数据分析' }
const sections = { stickers: StickerAlbums, overview: Overview, distribution: Distribution, analytics: Analytics, archive: Archive, storage: Storage, drafts: DraftBoard, agent: AgentQueue }
const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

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

function SettingsMenu({ onSelect, disabled, running }) {
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild><button className="btn btn-pill" aria-label="设置" type="button">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
        <path d="M9.5 2h5l.7 2.7 1.7 1 2.7-.7 2.5 4.3-2 2v1.5l2 2-2.5 4.3-2.7-.7-1.7 1-.7 2.6h-5l-.7-2.6-1.7-1-2.7.7-2.5-4.3 2-2v-1.5l-2-2L4.4 5l2.7.7 1.7-1Z"/><circle cx="12" cy="12" r="3.6"/>
      </svg>
    </button></Menu.Trigger>
    <Menu.Portal><Menu.Content className="filter-select-content desk-settings" align="end" sideOffset={8} collisionPadding={10}>
      {Object.entries({ accounts:'账号管理', storage:'存储管理', ai:'AI 设置', collection:'数据采集设置', advanced:'高级功能', about:'关于与更新' }).map(([key, label]) =>
        <Menu.Item key={key} className="filter-select-item" disabled={disabled && key !== 'about'} onSelect={() => onSelect(key)}>
          {label}{key === 'advanced' && running > 0 && <span className="nav-badge">{running}</span>}
        </Menu.Item>)}
    </Menu.Content></Menu.Portal>
  </Menu.Root>
}

function ServiceVersion({ close, disconnected }) {
  const [status, setStatus] = useState(null)
  const [checking, setChecking] = useState(false)
  const [feedback, setFeedback] = useState('')
  const pending = useRef(null)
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

  const source = status?.installed === false
  const version = value => /^\d/.test(value) ? `v${value}` : value
  return <Modal id="about" titleId="service-version-title" className="desk-settings-dialog" setDialog={close} aria-describedby={undefined}>
    <DialogHeader id="about" titleId="service-version-title" title="关于与更新" />
    <section className="dialog-body desk-about">
      <strong>本地服务 {disconnected ? '连接异常' : '运行中'}</strong>
      {status ? <dl>
          <dt>运行版本</dt><dd>{version(status.currentVersion)}</dd>
          <dt>自动更新</dt><dd>{source ? '源码部署' : status.enabled ? '已开启' : '已关闭'}</dd>
          <dt>npm 最新版</dt><dd>{status.latestVersion ? version(status.latestVersion) : '暂无记录'}</dd>
          {status.readyVersion && <><dt>已就绪</dt><dd>{version(status.readyVersion)}</dd></>}
          <dt>上次检查</dt><dd>{status.checkedAt ? <time dateTime={status.checkedAt}>{new Date(status.checkedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}（北京时间）</time> : '尚未检查'}</dd>
      </dl> : !feedback && <InlineSkeleton label="正在读取版本信息…" rows={3} compact />}
      {(feedback || (!checking && status?.message)) && <p role="status" className="service-feedback">{feedback || (!checking && status?.message) || ''}</p>}
      <button type="button" className="btn btn-pill" disabled={checking} onClick={() => load(true)}>{checking ? '检查中…' : '检查更新'}</button>
    </section>
  </Modal>
}

export default function Workbench() {
  const [catalog, setCatalog] = useState(null)
  const [advanced, setAdvanced] = useState(false)
  useEffect(() => {
    try { setAdvanced(localStorage.getItem('creatorDesk:advancedBots') === '1') } catch { /* session only */ }
  }, [])
  function toggleAdvanced() {
    try { localStorage.setItem('creatorDesk:advancedBots', advanced ? '0' : '1') } catch { /* session only */ }
    setAdvanced(!advanced)
  }
  const [settings, setSettings] = useState('')
  const publishFilter = useRef({})
  const [routeReady, setRouteReady] = useState(false)
  const [view, setView] = useState('overview')
  const [filter, setFilter] = useState({})
  const [dialog, updateDialog] = useState(null)
  // Closing a nested form returns to the work that opened it.
  const setDialog = useCallback(next => updateDialog(previous => {
    const target = typeof next === 'function' ? next(previous) : next
    if (!target) return previous?.parent ?? null
    if (target.type === 'detail' && !target.platformId && previous?.parent?.type === 'detail' && previous.parent.workId === target.workId) return previous.parent
    if (target === previous || target.type === 'detail') return target
    if (previous?.type === 'detail' || previous?.type === 'publish') return { ...target, parent: previous }
    return target
  }), [])
  useEffect(() => {
    if (!catalog || !['archive', 'stickers'].includes(view) || !location.hash.startsWith('#' + view + '?')) return
    const hash = new URLSearchParams(location.hash.split('?')[1])
    if (!hash.has('work') || dialog && dialog.type !== 'detail') return
    if (dialog) {
      hash.set('work', dialog.workId)
      hash.set('tab', dialog.tab || 'info')
      hash.delete('reportId')
      if (dialog.reportId) hash.set('report', dialog.reportId)
      else hash.delete('report')
    } else {
      hash.delete('work'); hash.delete('tab'); hash.delete('report'); hash.delete('reportId')
    }
    history.replaceState(null, '', `${location.pathname}${location.search}#${view}${hash.size ? `?${hash}` : ''}`)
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

  const { media, albums } = useMemo(() => splitCatalog(catalog), [catalog])
  const pageCatalog = view === 'stickers' ? albums : Object.hasOwn(views, view) ? media : catalog
  const albumDialog = dialog?.platformId === 'stickers' || (dialog?.workId && albums?.works.some(w => w.id === dialog.workId) &&
    (view === 'stickers' || !media?.works.some(w => w.id === dialog.workId)))
  const dialogCatalog = ['accounts', 'reminders'].includes(dialog?.type) ? catalog : albumDialog ? albums : pageCatalog
  // Preserve previously shared #archive?work=… links to dedicated albums.
  useEffect(() => {
    if (view !== 'archive' || !albumDialog || dialog?.type !== 'detail') return
    setView('stickers')
    setFilter({})
    history.replaceState(null, '', location.hash.replace(/^#archive/, '#stickers'))
  }, [view, albumDialog, dialog])
  const publicationSync = usePublicationSync(['overview', 'distribution'].includes(view) && Boolean(catalog), request, refresh)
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
    if (kind==='stickers' || (kind==='traffic' && group.platform==='stickers')) return go('stickers', {})
    if (kind==='traffic') return go('analytics?collection=1',{view:'overview',collection:'1'})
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

  useIsoLayoutEffect(() => {
    function navigate() {
      reportError('')
      const [route, query] = location.hash.slice(1).split('?')
      const params = new URLSearchParams(query)
      const workId = params.get('work')
      setSettings('')
      const collection = params.get('collection') === '1' && ['overview','archive','analytics'].includes(route)
      const mode = params.get('view')
      const legacyData = route === 'review' || route === 'agent/review/data' || (!workId && route === 'archive' && ['analytics','compare'].includes(mode))
      const legacyReport = route === 'agent/review' && workId
      const review = !legacyReport && (route === 'agent/review' || route === 'agent/review/chat')
      const bot = params.get('bot')
      const botChat = route === 'agent' && ['pi-local', 'local-quality', 'local-repair'].includes(bot)
      const name = legacyData || collection ? 'analytics' : legacyReport ? 'archive' : review ? 'agent' : route === 'calendar' ? 'distribution' : route
      const tab = legacyReport ? 'review' : params.get('tab')
      const analyticsView = route === 'analytics' && mode === 'fans' ? 'fans'
        : mode === 'compare' ? 'compare'
        : mode === 'performance' || (legacyData && route !== 'archive' && !collection) ? 'performance' : 'overview'
      if (legacyReport || legacyData || (collection && route !== 'analytics')) {
        const target = legacyReport ? `archive?work=${encodeURIComponent(workId)}&tab=review` : collection ? 'analytics?collection=1' : analyticsView === 'overview' ? 'analytics' : `analytics?view=${analyticsView}`
        history.replaceState(null, '', `${location.pathname}${location.search}#${target}`)
      }
      if ((name === 'archive' || name === 'stickers') && workId && !legacyData) {
        updateDialog({ type: 'detail', workId, tab, reportId: params.get('report') || params.get('reportId') })
      } else if (name === 'overview' && params.has('accounts')) {
        updateDialog({type:'accounts', platform:params.get('accounts'), add:true})
        history.replaceState(null, '', `${location.pathname}${location.search}#overview`)
      } else updateDialog(null)
      setView(Object.hasOwn(sections, name) ? name : 'overview')
      setFilter({ ...(nextFilter.current ?? (name === 'distribution' ? (route === 'calendar' && !publishFilter.current.view ? { scope:'all' } : publishFilter.current) : {})),
        ...(name === 'distribution' && { view: route === 'calendar' || mode === 'calendar' ? 'calendar' : 'list' }),
        ...(name === 'analytics' && { view: analyticsView, ...(analyticsView === 'fans' && {
          fanPlatform: params.get('platform'), fanAccount: params.get('account'),
          fanPeriod: params.get('period'), fanDate: params.get('date'),
        }) }),
        ...(collection && { collection: '1' }),
        ...(review && { bot: 'local-review', reviewView: route.endsWith('/chat') ? 'chat' : '', reviewWork: workId || '' }),
        ...(botChat && { bot, botChat: true, conversationWork: workId || '' }) })
      nextFilter.current = null
      window.scrollTo(0, 0)
    }
    navigate()
    setRouteReady(true)
    const linked = new URLSearchParams(location.search).get('work')
    if (linked && !location.hash.includes('?work=') && !location.hash.startsWith('#agent')) setDialog({ type: 'detail', workId: linked })
    window.addEventListener('hashchange', navigate)
    return () => { window.removeEventListener('hashchange', navigate) }
  }, [setDialog])

  useEffect(() => {
    void refresh()
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {})
    return () => { generation.current++ }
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
      } catch { if (!disposed && checkVersion) setRunning(null) }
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
  const setAnalyticsFilter = useCallback(next => {
    setFilter(next)
    const params = new URLSearchParams()
    if (['performance','compare','fans'].includes(next.view)) params.set('view', next.view)
    if (next.collection === '1') params.set('collection','1')
    const hash = `#analytics${params.size ? `?${params}` : ''}`
    if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`)
  }, [])
  useEffect(() => {
    if (view === 'distribution') publishFilter.current = filter
  }, [view, filter])
  const setAgentFilter = useCallback(next => {
    setFilter(next)
    const hash = next.bot === 'local-review' ? `${next.reviewWork || next.reviewView === 'chat' ? '#agent/review/chat' : '#agent/review'}${next.reviewWork ? `?work=${encodeURIComponent(next.reviewWork)}` : ''}` : next.botChat && next.bot ? `#agent?bot=${encodeURIComponent(next.bot)}${next.conversationWork ? `&work=${encodeURIComponent(next.conversationWork)}` : ''}` : '#agent'
    if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`)
  }, [])
  function go(name, filters) {
    if (name === 'review') { name = 'analytics?view=performance'; filters = { ...filters, view: 'performance' } }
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
    else if (data.work) setDialog({ type: 'detail', workId: data.work, platformId: data.channel, tab: data.tab, draftId: data.draftId })
    else if (data.edit || 'openPlan' in data) setDialog({ type: 'plan', workId: data.edit, platformId: data.channel || data.defaultPlatform, returnDetail: dialog?.type === 'detail' })
    else if ('openReminders' in data) setDialog({ type: 'reminders' })
    else if ('addAccount' in data) setDialog({ type: 'accounts', add:true })
    else if (data.manageAccounts) setDialog({ type: 'accounts', platform: data.manageAccounts })
    else if ('create' in data) setDialog({ type: 'work', platformId: data.channel })
    else if (data.choosePublish) setDialog({ type: 'publish', workId: data.choosePublish, platformId: data.channel })
    else if (data.launch) setDialog({ type: 'help', workId: data.launch, platformId: data.channel, method: data.method, scheduledAt: data.schedule, materialKey: data.materialKey })
    else if (data.enqueueWork) setDialog({ type: 'enqueue', workId: data.enqueueWork, platformId: data.channel, method: data.method })
    else if (data.agentPick || data.handoffWork) setDialog({ type: 'handoff', workId: data.handoffWork || data.agentPick })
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
      if (data.gotoStage) next.stage = data.gotoStage
      if (data.gotoStatus) next.status = data.gotoStatus
      if (data.gotoPlatform) next.platform = data.gotoPlatform
      go(data.goto, next)
    }
    else if (data.platform) go('distribution', { platform: data.platform })
    else if ('copyAgentPrompt' in data || data.copy) {
      let text
      if (data.copy) {
        const work = catalog.works.find(item => item.id === data.copyWork)
        const config = work?.platformMaterials?.[data.copy]
        if (!isImageSet(work?.channels[data.copy]) && (config?.paths?.copy || config?.copy)) {
          try {
            const query = new URLSearchParams({ workId: work.id, platform: data.copy })
            const draft = await request(`/api/publish?${query}`)
            if (!draft.materials?.sourceText || draft.materialError) throw new Error(draft.materialError || '当前平台缺少文案。')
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
    if (!current.current) setError('')
    try { await refresh() }
    finally { setSyncing(false) }
  }
  const count = Object.keys(running ?? {}).length
  function openSetting(key) {
    if (key === 'accounts') setDialog({ type: 'accounts' })
    else if (key === 'storage') go('storage', {})
    else if (key === 'collection') go('analytics?collection=1', {view:'overview', collection:'1'})
    else setSettings(key)
  }
  const closeSettings = () => setSettings('')
  const Section = sections[view]
  return (
    <AdvancedBots.Provider value={advanced}><CatalogContext.Provider value={catalog}>
      <div onClick={click}>
        <div className="bgfx" aria-hidden="true" />
        <a className="skip" href="#main">跳到主要内容</a>
        <div className="shell" data-view={view}>
          <header className="topbar">
            <div className="top-left">
              <a className="brand" href="#overview">
                <span className="brand-mark" aria-hidden="true">
                  <svg viewBox="0 0 64 64" fill="none">
                    <path d="M23.2 44.8 C20.4 50.6, 17.6 52.8, 11.2 57.6" stroke="#ff643d" strokeWidth="4.2" strokeLinecap="round" />
                    <path d="M46.5 5.5 L23.2 11.8 L38.1 20.3 Z" fill="#ff8a4c" />
                    <path d="M23.2 11.8 L22.6 45.6 L38.1 20.3 Z" fill="#ff5d38" />
                    <path d="M46.5 5.5 L52.8 28.8 L38.1 20.3 Z" fill="#f23c2c" />
                    <path d="M52.8 28.8 L22.6 45.6 L38.1 20.3 Z" fill="#c9211d" />
                  </svg>
                </span>
                <span className="brand-name">风筝</span>
              </a>
            </div>
            <nav className="nav-pills" aria-label="工作台导航">
              {Object.entries(views).map(([name, label]) => (
                <a key={name} href={`#${name}`} data-view={name} aria-current={view === name || (view === 'drafts' && name === 'archive') ? 'page' : undefined}>
                  {label}
                </a>
              ))}
            </nav>
            <div className="top-right">
              {messages.disconnected && <span role="alert" className="form-error">连接异常</span>}
              <div className="top-actions">
                <a className="btn btn-pill album-link" href="#stickers" aria-label="微信表情" aria-current={view === 'stickers' ? 'page' : undefined}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 1 0-9 9c2.7 0 4-1.4 6.1-3.5C20 15.6 21 14.5 21 12Z"/><path d="M13 21c2.2-1.5.3-4.1 2.2-6 1.9-1.9 4.5.1 5.8-2.3M8.8 9.3v.6m6.4-.6v.6M8.6 14a4 4 0 0 0 3 1.6"/>
                  </svg><span>微信表情</span>
                </a>
                <button id="refresh" type="button" className="btn btn-pill" aria-label="同步作品" aria-busy={syncing} disabled={syncing} onMouseDown={preserveEditingFocus} onClick={syncManually}>
                  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 10a8.3 8.3 0 0 0-14-4L3 9m0-6v6h6m-5 5a8.3 8.3 0 0 0 14 4l3-3m0 6v-6h-6"/></svg>
                </button>
                <button id="reminders-btn" type="button" className="btn btn-pill reminders-trigger" data-open-reminders=""
                  disabled={!catalog} onMouseDown={preserveEditingFocus}
                  aria-haspopup="dialog" data-pending={pendingMessages > 0 || undefined}
                  aria-label={`消息中心，${unreadChanges} 组未读，${pendingMessages} 组待处理`}>
                  <svg width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true"><path d="M5.5 10a6.5 6.5 0 0 1 13 0c0 3.8 1.3 5.2 2 6.4a1 1 0 0 1-.9 1.5H4.4a1 1 0 0 1-.9-1.5c.7-1.2 2-2.6 2-6.4ZM10 21a3.3 3.3 0 0 0 4 0M12 2v1.5" /></svg>
                  {unreadChanges > 0 && <span className="nav-badge" aria-hidden="true">{unreadChanges}</span>}
                </button>
                <SettingsMenu onSelect={openSetting} disabled={!catalog} running={count} />
              </div>
            </div>
          </header>
          <main id="main" tabIndex={-1}>
            <div id="content" className="content">
              {actionError && <p className="form-error" role="alert">{actionError}</p>}
              {catalog ? (
                <CatalogContext.Provider value={pageCatalog}>
                <WorkMonitorProvider active={['overview', 'archive', 'distribution'].includes(view)} request={request}>
                <Section toggleAdvanced={toggleAdvanced} dialogOpen={!!dialog} runningSessions={running} catalog={pageCatalog} filter={filter} setFilter={view === 'agent' ? setAgentFilter : view === 'analytics' ? setAnalyticsFilter : setFilter} calendarMonth={calendarMonth}
                  setCalendarMonth={setCalendarMonth} heroWorkId={heroWorkId} onHeroChange={setHero}
                  onReport={openReport} pendingAgentActions={pendingAgentActions} publicationSync={publicationSync} request={request} refresh={refresh} preserveEditingFocus={preserveEditingFocus} />
                </WorkMonitorProvider>
                </CatalogContext.Provider>
              ) : error ? (
                <WorkbenchLoadError error={error} syncing={syncing} onRetry={syncManually} />
              ) : (
                <WorkbenchSkeleton view={view} filter={filter} routeReady={routeReady} />
              )}
            </div>
          </main>
        </div>
        {catalog && <CatalogContext.Provider value={dialogCatalog}>
          <Dialogs archiveFilter={view === 'archive' || view === 'stickers' ? filter : undefined} reviewEnabled={catalog.agentBots?.find(bot => bot.id === 'local-review')?.enabled !== false} dialog={dialog} setDialog={setDialog} refresh={refresh} actionError={actionError} reportError={reportError} request={request} messages={{ ...messages, running, openSession: id => { updateDialog(null); go('agent', {messageTask:{id}}) } }} />
        </CatalogContext.Provider>}
        {settings === 'about' && <ServiceVersion disconnected={messages.disconnected} close={closeSettings} />}
        {settings === 'ai' && <PreferencesDialog close={closeSettings} />}
        {settings === 'advanced' && <Modal id="advanced" titleId="advanced-title" className="desk-settings-dialog" setDialog={closeSettings} aria-describedby={undefined}>
          <DialogHeader id="advanced" titleId="advanced-title" title="高级功能" />
          <div className="dialog-body desk-advanced">
            <a href="#agent" onClick={closeSettings}>任务与会话{count > 0 && ` · ${count} 执行中`} ›</a>
            <a href="#drafts" onClick={closeSettings}>全部创作稿 ›</a>
            <label className="draft-mode"><input type="checkbox" checked={advanced} onChange={toggleAdvanced} />显示 Bot 操作</label>
          </div>
        </Modal>}
      </div>
    </CatalogContext.Provider></AdvancedBots.Provider>
  )
}
