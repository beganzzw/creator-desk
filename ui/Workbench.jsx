import { useCallback, useEffect, useRef, useState } from 'react'
import { editionForPlatform } from '../work-editions.mjs'
import { CatalogContext, todayBeijing } from './shared'
import Overview from './Overview'
import useStickerSync from './useStickerSync'
import { Distribution, Archive, Calendar, Review, AgentQueue } from './Views'
import Dialogs from './Dialogs'
import { registerPublishWatch } from '../chrome-extension/desk-api'

const views = { overview: '总览', distribution: '发布计划', calendar: '日历', archive: '档案', review: '复盘', agent: 'Bot' }
const sections = { overview: Overview, distribution: Distribution, calendar: Calendar, archive: Archive, review: Review, agent: AgentQueue }
const activeStatuses = new Set(['queued', 'running', 'awaiting_login', 'awaiting_user'])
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

function ServiceVersion({ preserveEditingFocus }) {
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
    <button type="button" ref={trigger} className="light ok service-trigger" aria-expanded={open} aria-controls="service-version-panel"
      onMouseDown={preserveEditingFocus} onClick={() => {
        if (!open && !pending.current) void load()
        setOpen(!open)
      }}>
      本地服务 运行中 <span>{status?.currentVersion ? version(status.currentVersion) : '版本'}</span>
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
  const [heroWorkId, setHero] = useState('')
  const [calendarMonth, setCalendarMonth] = useState(todayBeijing)
  const [actionError, reportError] = useState('')
  const [error, setError] = useState('')
  const [syncing, setSyncing] = useState(false)
  const current = useRef(null)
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
  const unreadChanges = stickerSync.job?.reminders?.unreadCount ?? 0

  useEffect(() => {
    function navigate() {
      reportError('')
      const name = location.hash.slice(1)
      setView(Object.hasOwn(views, name) ? name : 'overview')
      setFilter(nextFilter.current || {})
      nextFilter.current = null
      window.scrollTo(0, 0)
    }
    navigate()
    const linked = new URLSearchParams(location.search).get('work')
    if (linked) setDialog({ type: 'detail', workId: linked })
    void refresh()
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {})
    window.addEventListener('hashchange', navigate)
    return () => { window.removeEventListener('hashchange', navigate); generation.current++ }
  }, [refresh])

  useEffect(() => {
    if (dialog || syncing) return
    let disposed = false, busy = false
    const idle = () => !document.hidden && !hasEditingFocus() && window.getSelection()?.isCollapsed !== false &&
      !document.querySelector('[role="listbox"][data-state="open"]')
    async function poll(checkVersion) {
      if (busy || !idle()) return
      busy = true
      try {
        if (checkVersion && (await request('/api/agent/status')).version === current.current?.agentVersion) return
        if (!disposed && idle()) await refresh({ quiet: true })
      } catch { /* Retry on the next visible poll. */ }
      finally { busy = false }
    }
    const check = () => poll(view === 'agent')
    const show = () => poll(false)
    const onPageShow = event => { if (event.persisted) show() }
    const timer = setInterval(check, view === 'agent' ? 3000 : 60000)
    if (view === 'agent') check()
    window.addEventListener('focus', show)
    window.addEventListener('pageshow', onPageShow)
    document.addEventListener('visibilitychange', show)
    return () => { disposed = true; clearInterval(timer); window.removeEventListener('focus', show); window.removeEventListener('pageshow', onPageShow); document.removeEventListener('visibilitychange', show) }
  }, [view, dialog, syncing, refresh])

  useEffect(() => {
    let launch
    function captureLaunch(event) {
      const button = event.target.closest?.('button[data-launch][data-channel]')
      if (!event.isTrusted || !button || button.disabled) return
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
      setDialog(previous => previous?.type === 'publish' && previous.workId === target.workId ? null : previous)
      // v1.2 already registered in the worker, even if Chrome couldn't show its panel.
      if (target.watch && !target.watch.watching) reportError(target.watch.message)
      if (!target.watch) void registerPublishWatch('', target).then(result => {
        if (!result.watching) reportError(result.message)
        document.dispatchEvent(new CustomEvent('desk:watch-feedback', { detail: result.message }))
      })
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

  function go(name, filters) {
    if (location.hash === `#${name}`) setFilter(filters)
    else { nextFilter.current = filters; location.hash = name }
  }
  async function act(id, path, params) {
    if (pending.current.has(id)) return
    pending.current.add(id)
    setPendingActions(new Set(pending.current))
    try {
      const result = await request(path, { id, ...params })
      await refresh({ saved: result.catalog })
    }
    catch (e) { reportError(e.message) }
    finally { pending.current.delete(id); setPendingActions(new Set(pending.current)) }
  }
  async function click(event) {
    const button = event.target.closest?.('button')
    if (!button || event.defaultPrevented || button.disabled || !catalog) return
    reportError('')
    const data = button.dataset
    if (data.work) setDialog({ type: 'detail', workId: data.work, edition: data.edition })
    else if (data.edit || 'openPlan' in data) setDialog({ type: 'plan', workId: data.edit, platformId: data.channel || data.defaultPlatform, returnDetail: dialog?.type === 'detail' })
    else if ('openReminders' in data) setDialog({ type: 'reminders' })
    else if (data.manageAccounts) setDialog({ type: 'accounts', platform: data.manageAccounts })
    else if ('create' in data) setDialog({ type: 'work' })
    else if (data.choosePublish) setDialog({ type: 'publish', workId: data.choosePublish, edition: data.edition })
    else if (data.launch) setDialog({ type: 'help', workId: data.launch, platformId: data.channel })
    else if (data.agentPick || data.handoffWork) setDialog({ type: 'handoff', workId: data.handoffWork || data.agentPick, edition: data.edition })
    else if ('manageHandoffBots' in data) setDialog({ type: 'handoff-bots' })
    else if (data.agentModel) setDialog({ type: 'model', id: data.agentModel })
    else if (data.agentRetry) setDialog({ type: 'retry', id: data.agentRetry })
    else if (data.agentBindBot) await act(data.agentBindBot, '/api/agent/bots/bind', {})
    else if (data.agentStart) await act(data.agentStart, '/api/agent/start', {})
    else if (data.agentResume) await act(data.agentResume, '/api/agent/resume', data.refreshMaterials ? { refreshMaterials: true } : {})
    else if (data.agentCheck) await act(data.agentCheck, '/api/agent/check-receipt', data.manualPublished ? { manualPublished: true } : {})
    else if (data.checkPublished) await act(`${data.checkPublished}:${data.channel}`, '/api/agent/check-receipt', { workId: data.checkPublished, platform: data.channel, manualPublished: true })
    else if (data.agentCancel) await act(data.agentCancel, '/api/agent/tasks/update', { status: 'cancelled', message: '用户在工作台取消任务' })
    else if (data.agentRemove) await act(data.agentRemove, '/api/agent/tasks/remove', {})
    else if (data.hero) setHero(data.hero)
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
        if (config?.paths?.copy || config?.copy) {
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
  const count = (catalog?.agentTasks?.filter(t => activeStatuses.has(t.status) || t.canResume || t.canCheckPublished).length || 0) +
    (catalog?.handoffSummary?.activeCount || 0) + (catalog?.handoffSummary?.awaitingReviewCount || 0)
  const Section = sections[view]
  return (
    <CatalogContext.Provider value={catalog}>
      <div onClick={click}>
        <div className="bgfx" aria-hidden="true" />
        <a className="skip" href="#main">跳到主要内容</a>
        <div className="shell">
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
                  {name === 'agent' && <span className="nav-badge" id="agent-badge" hidden={!count}>{count}</span>}
                </a>
              ))}
            </nav>
            <div className="top-right">
              <div className="lights" id="top-lights" aria-label="工作区状态">
                <ServiceVersion preserveEditingFocus={preserveEditingFocus} />
                <span className={'light' + (catalog ? ' ok' : '')} id="light-works">
                  {catalog ? `${catalog.works.length} 件作品 · ${new Set(catalog.works.map(w => w.series)).size} 系列` : '读取中'}
                </span>
              </div>
              <div className="top-actions">
                <button id="reminders-btn" type="button" className="btn btn-pill reminders-trigger" data-open-reminders=""
                  disabled={!catalog} onMouseDown={preserveEditingFocus}
                  aria-label={unreadChanges > 0 ? `页面提醒，${unreadChanges} 条未读` : '页面提醒'}>
                  提醒{unreadChanges > 0 && <span className="nav-badge" aria-hidden="true">{unreadChanges}</span>}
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
                <Section catalog={catalog} filter={filter} setFilter={setFilter} calendarMonth={calendarMonth}
                  setCalendarMonth={setCalendarMonth} heroWorkId={heroWorkId}
                  pendingAgentActions={pendingAgentActions} stickerSync={stickerSync} request={request} refresh={refresh} preserveEditingFocus={preserveEditingFocus} />
              ) : <p className="empty-state">{error || '正在读取工作区记录…'}</p>}
            </div>
          </main>
        </div>
        {catalog && <Dialogs dialog={dialog} setDialog={setDialog} refresh={refresh} actionError={actionError} reportError={reportError} request={request} stickerSync={stickerSync} preserveEditingFocus={preserveEditingFocus} />}
      </div>
    </CatalogContext.Provider>
  )
}
