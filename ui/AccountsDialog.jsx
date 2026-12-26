import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Menu from '@radix-ui/react-dropdown-menu'
import * as Select from '@radix-ui/react-select'
import { basePlatform } from '../content-key.mjs'
import { accountEnvironments } from './account-options.mjs'
import { Cancel, FormError, Modal } from './DialogParts'
import { InlineSkeleton } from './LoadingSkeleton'
import { isBasePlatform, Logo, useDesk } from './shared'
import { Action, FilterSelect } from './ViewParts'

const CREATE_ENV = '__create__'
const MANAGE_ENV = '__manage__'

function LayersIcon() {
  return <svg className="acc-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M8 2.2 14 5.5 8 8.8 2 5.5 8 2.2Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    <path d="m2.5 8.5 5.5 3 5.5-3M2.5 11.4 8 14.4l5.5-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function RefreshIcon() {
  return <svg className="acc-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3M13.2 2.6v2.8h-2.8" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function BackIcon() {
  return <svg className="acc-ico" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
    <path d="M9.8 3.5 5.2 8l4.6 4.5" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
}

function DotsIcon() {
  return <svg className="acc-ico" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
    <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
    <circle cx="8" cy="8" r="1.3" fill="currentColor" />
    <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
  </svg>
}

function PlusIcon() {
  return <svg className="acc-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
}

function EnvironmentSelect({ label, choices, value, emptyLabel, disabled, canCreate, onSelect, onCreate, onManage }) {
  const triggerText = choices.find(([id]) => id === value)?.[1] || emptyLabel
  return <Select.Root value={`:${value}`} disabled={disabled} onValueChange={raw => {
    const picked = raw.slice(1)
    if (raw === CREATE_ENV) onCreate()
    else if (raw === MANAGE_ENV) onManage()
    else onSelect(picked)
  }}>
    <Select.Trigger className={`filter-select filter-select-trigger acc-env-trigger${!value ? ' is-empty' : ''}`} aria-label={label}>
      <span className="acc-env-trigger-text">{triggerText}</span>
      <Select.Icon aria-hidden="true">▾</Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content className="filter-select-content account-profile-menu acc-env-menu" position="popper" sideOffset={5} collisionPadding={8} aria-label={label}>
        <Select.Viewport>
          {choices.length > 0 ? choices.map(([id, text]) => (
            <Select.Item className="filter-select-item" key={id} value={`:${id}`}>
              <Select.ItemText>{text}</Select.ItemText>
              <Select.ItemIndicator aria-hidden="true">✓</Select.ItemIndicator>
            </Select.Item>
          )) : (
            <div className="acc-env-menu-empty">{emptyLabel}</div>
          )}
          <Select.Separator className="acc-menu-sep" />
          <Select.Item className="filter-select-item acc-menu-action" value={CREATE_ENV} disabled={!canCreate}>
            <Select.ItemText>+ 新建空白环境</Select.ItemText>
          </Select.Item>
          <Select.Item className="filter-select-item acc-menu-action" value={MANAGE_ENV}>
            <Select.ItemText>管理全部环境…</Select.ItemText>
          </Select.Item>
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}

function buildPlatformStats(platforms, accounts, bindings, supportedPlatforms) {
  const stats = new Map()
  const supported = new Set(supportedPlatforms ?? [])
  const bindingKey = new Set(bindings.map(b => `${b.platform}\0${b.account}`))
  const byPlatform = new Map()
  for (const row of accounts) {
    const name = row.canonical || row.account
    if (!name) continue
    let set = byPlatform.get(row.platform)
    if (!set) { set = new Set(); byPlatform.set(row.platform, set) }
    set.add(name)
  }
  for (const item of platforms) {
    const names = byPlatform.get(item.id) ?? new Set()
    let bound = 0
    for (const name of names) if (bindingKey.has(`${item.id}\0${name}`)) bound++
    const total = names.size
    stats.set(item.id, { total, bound, unbound: supported.has(item.id) ? total - bound : 0 })
  }
  return stats
}

export function AccountsDialog({ dialog, setDialog, request, refresh }) {
  const { catalog, platform: platformInfo, when } = useDesk()
  const platforms = catalog.platforms.filter(isBasePlatform)
  const initial = platforms.find(p => p.id === basePlatform(dialog.platform))?.id || platforms[0]?.id || ''
  const [platformId, setPlatformId] = useState(initial)
  const [state, setState] = useState(null)
  const [account, setAccount] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [canonical, setCanonical] = useState('')
  const [adding, setAdding] = useState(Boolean(dialog.add))
  const [unbind, setUnbind] = useState(null)
  const [mergeMode, setMergeMode] = useState(false)
  const [saving, setBusy] = useState(false)
  const [reading, setReading] = useState(null)
  const flow = useRef(null)
  const busy = saving || !!reading?.active
  const [error, setError] = useState('')
  const [accountsError, setAccountsError] = useState('')
  const [accountsAttempt, retryAccounts] = useState(0)
  const [profiles, setProfiles] = useState(null)
  const [profilesError, setProfilesError] = useState('')
  const [profilesAttempt, retryProfiles] = useState(0)
  const [profileChoices, setProfileChoices] = useState({})
  const [envOpen, setEnvOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [added, setAdded] = useState('')

  useLayoutEffect(() => {
    document.querySelector('#accounts .is-selected[data-account-platform]')?.scrollIntoView({block:'nearest', inline:'nearest'})
    document.querySelector('#accounts .acc-scroll')?.scrollTo(0,0)
    setUnbind(null)
  }, [platformId, envOpen, added, adding])

  const pending = useRef(false)
  const mounted = useRef(false)
  const accountsRead = useRef(null)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => { if (!pending.current) setPlatformId(initial) }, [initial])

  useEffect(() => {
    const controller = new AbortController()
    accountsRead.current = controller
    setAccountsError('')
    request('/api/accounts', undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setState(data)
    }).catch(e => { if (!controller.signal.aborted) setAccountsError(e.message) })
    return () => controller.abort()
  }, [request, accountsAttempt])

  useEffect(() => {
    const controller = new AbortController()
    setProfilesError('')
    setProfiles(null)
    request('/api/browser/profiles', undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return
      if (data.error) throw new Error(data.error)
      setProfiles(data.profiles ?? [])
    }).catch(e => { if (!controller.signal.aborted) setProfilesError(e.message) })
    return () => controller.abort()
  }, [request, profilesAttempt])

  const allAccounts = state?.accounts ?? []
  const bindings = state?.bindings ?? allAccounts.map(row => row.binding).filter(Boolean)
  const rows = allAccounts.filter(row => row.platform === platformId)
  const groups = new Map()
  for (const row of rows) {
    const name = row.canonical || row.account
    const group = groups.get(name) ?? { canonical: name, aliases: [], binding: null }
    group.aliases.push(row)
    group.binding ||= row.binding ?? bindings.find(b => b.platform === platformId && b.account === name)
    groups.set(name, group)
  }
  const platformStats = buildPlatformStats(platforms, allAccounts, bindings, state?.supportedPlatforms)
  const totals = [...platformStats.values()].reduce((sum, item) => ({
    accounts: sum.accounts + item.total, bound: sum.bound + item.bound,
  }), { accounts: 0, bound: 0 })
  const activePlatformStat = platformStats.get(platformId) ?? { total: 0, bound: 0, unbound: 0 }
  const existingNames = new Set(rows.flatMap(row => [row.account, row.canonical]))
  const reusable = [...new Set(allAccounts.map(row => row.canonical || row.account).filter(name => name && !existingNames.has(name)))]
  const supported = state?.supportedPlatforms?.includes(platformId)
  const options = selected.size > 0 ? [...selected] : [...groups.keys()]
  const currentCanonical = options.includes(canonical) ? canonical : options[0] ?? ''
  const canMerge = rows.length >= 2
  const activeProfiles = (profiles ?? []).filter(p => !p.archived)
  const archivedProfiles = (profiles ?? []).filter(p => p.archived)
  const activePlatformName = platformInfo(platformId)?.name ?? platformId

  function cancelFlow() {
    const current = flow.current
    flow.current = null
    if (!current) return
    clearTimeout(current.timer)
    clearTimeout(current.expiry)
    current.controller.abort()
  }

  function stopWaiting(reason) {
    cancelFlow()
    setReading(previous => reason && previous ? { ...previous, active: false, waiting: false, loading: false, reason } : null)
  }

  useLayoutEffect(() => {
    setReading(null)
    return cancelFlow
  }, [platformId])

  useEffect(() => {
    if (!canMerge && mergeMode) {
      setMergeMode(false)
      setSelected(new Set())
      setCanonical('')
    }
  }, [canMerge, mergeMode])

  function selectPlatform(nextId) {
    if (pending.current || nextId === platformId) {
      if (envOpen && !pending.current) { setEnvOpen(false); setEditing(null); setError('') }
      return
    }
    stopWaiting()
    setEnvOpen(false)
    setEditing(null)
    setAdding(Boolean(dialog.add))
    setPlatformId(nextId)
    setAccount('')
    setAdded('')
    setSelected(new Set())
    setCanonical('')
    setMergeMode(false)
    setError('')
  }

  function openEnvSheet() {
    if (pending.current) return
    stopWaiting()
    setError('')
    setEditing(null)
    setEnvOpen(true)
  }

  function closeEnvSheet() {
    if (pending.current) return
    setError('')
    setEditing(null)
    setEnvOpen(false)
  }

  async function updateEnvironment(profile, action) {
    if (pending.current || busy) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await request('/api/browser/profile-preferences', {
        id: profile.id, name: profile.name,
        revision: profile.revision ?? 0, action,
        alias: action === 'rename' ? editing.name : undefined,
      })
      if (!result.profiles) throw Error(result.error || '未取得环境列表')
      setProfiles(result.profiles)
      setEditing(null)
    } catch (e) { setError(e.message) }
    finally { pending.current = false; setBusy(false) }
  }

  async function createProfile(key, accountName) {
    if (pending.current || flow.current) return
    pending.current = true
    setBusy(true)
    setError('')
    setReading(null)
    try {
      const data = await request('/api/browser/profiles', { platform: platformId, account: accountName })
      if (!mounted.current) return
      if (data.error || !data.profile?.id) throw new Error(data.error || '创建登录环境失败')
      setProfiles(data.profiles)
      setProfilesError('')
      setProfileChoices(current => ({ ...current, [key]: data.profile.id }))
    } catch (e) { if (mounted.current) setReading({ key, error: e.message }) }
    finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function startBindingAction(action, key, body) {
    if (pending.current || flow.current) return
    setError('')
    const current = { key, body, controller: new AbortController() }
    flow.current = current
    void runBindingAction(current, action)
  }

  async function runBindingAction(current, action) {
    if (!current || flow.current !== current || current.loading) return
    clearTimeout(current.timer)
    if (current.deadline && Date.now() >= current.deadline) return stopWaiting('等待已超时')
    current.loading = true
    const lockDialog = ['connect','verify'].includes(action)
    if (lockDialog) { pending.current = true; setBusy(true) }
    const { key, body, controller } = current
    const show = extra => setReading({ key, profileId: body.profileId, result: current.result, ...extra })
    show({ active: true, loading: action, waiting: action === 'complete' })
    try {
      const data = await request('/api/accounts/binding', { ...body, action }, controller.signal)
      if (flow.current !== current) return
      if (action === 'login' || (action === 'connect' && data.status === 'awaiting_login' && data.loginId)) {
        if (!data.loginId || data.status !== 'awaiting_login') throw new Error('未取得登录会话')
        current.body = { ...body, loginId: data.loginId }
        current.deadline = Date.now() + 300000
        current.expiry = setTimeout(() => {
          if (flow.current === current) stopWaiting('等待已超时')
        }, 300000)
        current.result = data
        current.loading = false
        if (lockDialog) { pending.current = false; setBusy(false) }
        show({ active: true, waiting: true })
        current.timer = setTimeout(() => runBindingAction(current, 'complete'), 8000)
        return
      }
      current.result = data
      current.loading = false
      if (action === 'complete' && data.status !== 'verified') {
        show({ active: true, waiting: true })
        current.timer = setTimeout(() => runBindingAction(current, 'complete'), 8000)
        return
      }
      if (data.status === 'verified' && ['complete', 'connect', 'verify'].includes(action)) {
        if (!data.binding || !data.accounts || !data.catalog) throw new Error('未取得绑定记录')
        clearTimeout(current.expiry)
        if (data.accounts) {
          accountsRead.current?.abort()
          setState(data.accounts)
        }
        if (data.catalog) await refresh({ saved: data.catalog })
        if (flow.current !== current) return
        if (action !== 'verify') {
          setProfileChoices(prev => {
            if (!Object.hasOwn(prev, key)) return prev
            const next = { ...prev }
            delete next[key]
            return next
          })
        }
      }
      cancelFlow()
      show({})
    } catch (e) {
      if (flow.current !== current) return
      cancelFlow()
      show({ error: e.message })
    } finally {
      if (lockDialog) {
        pending.current = false
        if (mounted.current) setBusy(false)
      }
    }
  }

  async function write(body, binding = false) {
    if (pending.current || flow.current) return
    setReading(null)
    pending.current = true
    accountsRead.current?.abort()
    setBusy(true)
    setError('')
    try {
      const result = await request(binding ? '/api/accounts/binding' : '/api/accounts', body)
      if (result.accounts && mounted.current) setState(result.accounts)
      if (result.catalog) await refresh({ saved: result.catalog })
      if (!binding && mounted.current) {
        setAdding(false)
        setAdded(body.action === 'add' ? result.canonical : '')
        setAccount('')
        setSelected(new Set())
        setCanonical('')
        if (body.action === 'merge') setMergeMode(false)
      }
    } catch (e) { if (mounted.current) setError(e.message) }
    finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function toggle(value) {
    setSelected(current => {
      const next = new Set(current)
      if (next.has(value)) next.delete(value)
      else next.add(value)
      return next
    })
  }

  function toggleMergeMode() {
    if (busy) return
    setSelected(new Set())
    setCanonical('')
    setMergeMode(!mergeMode)
  }

  function migrateFromEnvironment(binding) {
    setAdding(false)
    setPlatformId(binding.platform)
    setAccount('')
    setSelected(new Set())
    setCanonical('')
    setMergeMode(false)
    setAdded(binding.account)
    setReading(null)
    setError('')
    setEditing(null)
    const key = JSON.stringify([binding.platform, binding.account])
    const other = accountEnvironments((profiles ?? []).filter(p => p.id !== binding.profileId), bindings, binding.platform, binding.account)
    setProfileChoices(old => ({ ...old, [key]: other.recommended }))
    setEnvOpen(false)
  }

  const close = () => {
    if (pending.current) return
    cancelFlow()
    setDialog(dialog.returnEnqueue ?? null)
  }

  const renderEnvCard = profile => {
    const linked = bindings.filter(b => b.profileId === profile.id)
    const disabled = busy || !state || !!accountsError
    const isEditing = editing?.id === profile.id
    return <section className={`acc-env-card${profile.archived ? ' is-archived' : ''}`} key={profile.id} aria-label={`环境 ${profile.id}`}>
      <div className="acc-env-card-head">
        {isEditing ? <div className="acc-env-rename-row">
          <input autoFocus aria-label="工作台环境名称" maxLength={60} value={editing.name} disabled={busy}
            onChange={e => setEditing({ id: profile.id, name: e.target.value })}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); void updateEnvironment(profile, 'rename') }
              else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(null) }
            }} />
          <Action className="btn btn-primary acc-mini-btn" disabled={busy} onClick={() => updateEnvironment(profile, 'rename')}>保存名称</Action>
          <Action className="btn btn-pill acc-mini-btn" disabled={busy} onClick={() => setEditing(null)}>取消</Action>
        </div> : <>
          <div className="acc-env-title-wrap">
            <div className="acc-env-title-line">
              <h4>{profile.alias || profile.name}</h4>
              <code className="acc-id-chip">{profile.id}</code>
              {profile.preferred && <span className="acc-badge is-preferred">新增首选</span>}
              {profile.isDefault && <span className="acc-badge">Ego 默认</span>}
              {profile.archived && <span className="acc-badge is-muted">已归档</span>}
            </div>
            {profile.alias && <span className="acc-env-origin">Ego · {profile.name}</span>}
          </div>
          <div className="env-actions">
            {profile.archived ? (
              <Action className="btn btn-pill acc-mini-btn" disabled={disabled} onClick={() => updateEnvironment(profile, 'restore')}>恢复环境</Action>
            ) : <>
              <Action className="btn btn-pill acc-mini-btn" disabled={disabled} onClick={() => setEditing({ id: profile.id, name: profile.alias || profile.name })}>工作台重命名</Action>
              {!profile.preferred && <Action className="btn btn-pill acc-mini-btn" disabled={disabled} onClick={() => updateEnvironment(profile, 'prefer')}>设为新增首选</Action>}
              {!profile.preferred && !profile.isDefault && !linked.length && <Action className="btn btn-danger-subtle acc-mini-btn" disabled={disabled} onClick={() => updateEnvironment(profile, 'archive')}>归档闲置环境</Action>}
            </>}
          </div>
        </>}
      </div>
      {!profile.archived && (linked.length > 0 ? <div className="acc-env-members">
        {linked.map(b => <div className="env-member" key={b.id}>
          <Logo id={b.platform} small />
          <span className="acc-env-member-text"><span>{platformInfo(b.platform)?.name || b.platform} · </span><strong>{b.account}</strong></span>
          <Action className="btn btn-pill acc-mini-btn" disabled={disabled} onClick={() => migrateFromEnvironment(b)}>迁移账号</Action>
        </div>)}
      </div> : <p className="acc-env-empty">暂无绑定账号</p>)}
    </section>
  }

  return <Modal id="accounts" titleId="accounts-title" className="dialog-lg acc-modal" setDialog={close}
    onEscapeKeyDown={event => {
      if (pending.current) { event.preventDefault(); return }
      if (editing) { event.preventDefault(); setEditing(null); return }
      if (envOpen) { event.preventDefault(); closeEnvSheet() }
    }}>
    <div className="acc-shell">
      <header className="dialog-header acc-topbar">
        <div className="acc-topbar-brand">
          <Dialog.Title id="accounts-title">账号管理</Dialog.Title>
          {state && <span className="acc-topbar-stat">{totals.accounts} 个账号 · {totals.bound} 已绑定</span>}
        </div>
        <div className="acc-topbar-detail">
          {envOpen ? <>
            <div className="acc-platform-title">
              <Action className="acc-back-btn" disabled={busy} onClick={closeEnvSheet}>
                <BackIcon /><span>{activePlatformName}</span>
              </Action>
              <span className="acc-crumb-sep" aria-hidden="true">/</span>
              <h3>浏览器环境</h3>
              {profiles && <span className="acc-platform-count">
                {activeProfiles.length} 个可用{archivedProfiles.length > 0 ? ` · ${archivedProfiles.length} 已归档` : ''}
              </span>}
            </div>
            <div className="acc-topbar-actions">
              <Action className="acc-head-btn" disabled={busy} onClick={() => { setError(''); setEditing(null); retryProfiles(n => n + 1); retryAccounts(n => n + 1) }}>
                <RefreshIcon /><span>刷新环境</span>
              </Action>
              <Dialog.Close className="close-button" data-close="accounts" aria-label="关闭账号管理">×</Dialog.Close>
            </div>
          </> : <>
            <div className="acc-platform-title">
              <Logo id={platformId} small />
              <h3>{activePlatformName}</h3>
              {state && <span className="acc-platform-count">
                {activePlatformStat.total} 个账号{supported ? ` · ${activePlatformStat.bound} 已绑定` : ''}
              </span>}
            </div>
            <div className="acc-topbar-actions">
              <Action className="acc-head-btn" disabled={busy} aria-expanded={adding} onClick={() => setAdding(!adding)}>
                {!adding && <PlusIcon />}{adding ? '收起新增' : '新增账号'}
              </Action>
              <Action className="acc-head-btn" disabled={busy} onClick={openEnvSheet}>
                <LayersIcon /><span>管理环境{profiles ? ` · ${activeProfiles.length}` : ''}</span>
              </Action>
              {canMerge && <Action className={`acc-head-btn${mergeMode ? ' is-active' : ''}`} disabled={busy}
                aria-pressed={mergeMode} onClick={toggleMergeMode}>
                <span>{mergeMode ? '取消合并' : '合并名称'}</span>
              </Action>}
              <Dialog.Close className="close-button" data-close="accounts" aria-label="关闭账号管理">×</Dialog.Close>
            </div>
          </>}
        </div>
      </header>

      <div className="acc-body">
        <nav className="acc-sidebar" aria-label="平台">
          {platforms.map(item => {
            const stat = platformStats.get(item.id) ?? { total: 0, bound: 0, unbound: 0 }
            const active = item.id === platformId && !envOpen
            return <button key={item.id} type="button"
              className={`acc-nav-item${active ? ' is-active' : ''}${item.id === platformId ? ' is-selected' : ''}`}
              data-account-platform={item.id}
              aria-current={active ? 'page' : undefined}
              disabled={saving}
              onClick={() => selectPlatform(item.id)}>
              <Logo id={item.id} small />
              <span className="acc-nav-name">{item.name}</span>
              {stat.unbound > 0 && <span className="acc-nav-dot" aria-label={`${stat.unbound} 个未绑定`} />}
              <span className={`acc-nav-count${stat.total === 0 ? ' is-zero' : ''}`}>{state ? stat.total : '—'}</span>
            </button>
          })}
        </nav>

        <div className="acc-main" aria-busy={busy}>
          <div className="acc-scroll">
            <FormError message={error} />
            {accountsError && <div className="account-load-error">
              <FormError message={accountsError} />
              <Action disabled={busy} onClick={() => retryAccounts(v => v + 1)}>重试读取账号</Action>
            </div>}
            {profilesError && <div className="account-load-error">
              <FormError message={profilesError} />
              <Action disabled={busy} onClick={() => retryProfiles(v => v + 1)}>重试读取登录环境</Action>
            </div>}

            {envOpen ? <div className="acc-env-sheet" role="region" aria-label="浏览器环境">
              {!profiles && !profilesError && <InlineSkeleton label="正在读取环境…" rows={2} card />}
              {profiles && activeProfiles.length === 0 && archivedProfiles.length === 0 && <p className="empty-state accounts-empty">无可用登录环境</p>}
              {activeProfiles.length > 0 && <div className="acc-env-list">{activeProfiles.map(renderEnvCard)}</div>}
              {archivedProfiles.length > 0 && <details className="acc-archived-box">
                <summary>已归档环境（{archivedProfiles.length}）</summary>
                <div className="acc-env-list">{archivedProfiles.map(renderEnvCard)}</div>
              </details>}
            </div> : <>
              {adding && <form className="acc-composer accounts-add" onSubmit={event => {
                event.preventDefault()
                if (account.trim() && !busy) void write({ action: 'add', platform: platformId, account })
              }}>
                <div className="acc-composer-row">
                  <label className="acc-composer-field">
                    <span className="acc-composer-label"><PlusIcon /><span>目标账号名称</span></span>
                    <input autoFocus aria-label="目标账号名称" maxLength={128}
                      value={account} disabled={busy} onChange={e => setAccount(e.target.value)} />
                  </label>
                  <Action className="btn btn-primary acc-add-btn" type="submit" disabled={busy || !account.trim()}>添加账号</Action>
                </div>
                {reusable.length > 0 && <div className="acc-reuse-strip" role="group" aria-label="复用账号名">
                  <span className="acc-reuse-label">复用已有</span>
                  <div className="acc-reuse-chips">
                    {reusable.map(name => (
                      <button key={name} type="button"
                        className={`acc-reuse-chip${account === name ? ' is-selected' : ''}`}
                        disabled={busy}
                        onClick={() => setAccount(cur => cur === name ? '' : name)}>
                        {name}
                      </button>
                    ))}
                  </div>
                </div>}
              </form>}

              {!state && !accountsError && <InlineSkeleton className="accounts-loading" label="正在读取账号…" rows={2} card />}
              {state && (groups.size === 0 ? <p className="empty-state accounts-empty">这个平台还没有账号记录。</p> : <div className="accounts-groups">
                {[...groups.values()].sort((a, b) => Number(b.canonical === added) - Number(a.canonical === added)).map(group => {
                  const binding = group.binding
                  const key = JSON.stringify([platformId, group.canonical])
                  const { available, usage, recommended } = accountEnvironments(profiles ?? [], bindings, platformId, group.canonical)
                  const profileId = profileChoices[key] ?? binding?.profileId ?? recommended
                  const profileAvailable = usage.has(profileId)
                  const sharedWith = (usage.get(profileId) ?? []).map(b => `${platformInfo(b.platform)?.name ?? b.platform} · ${b.account}`)
                  const isMigrating = Boolean(binding && profileAvailable && profileId !== binding.profileId)
                  const body = { platform: platformId, account: group.canonical, profileId, expectedRevision: binding?.revision ?? null }
                  const read = reading?.key === key && (!reading.profileId || reading.profileId === profileId) ? reading : null
                  const result = read?.result
                  const statusLabel = { verified: '已核验', awaiting_login: '等待登录', mismatch: '账号不一致', unverified: '未核验' }[result?.status]
                  const loadingLabel = {
                    connect: isMigrating ? '正在核对并迁移…' : '正在核对并绑定…',
                    check: '正在检测登录…',
                    verify: '正在核对登录状态…',
                    login: '正在打开登录窗口…',
                    complete: '正在核对绑定…',
                  }[read?.loading]
                  const envChoices = available.map(profile => {
                    const name = profile.alias || profile.name
                    const duplicate = (profiles ?? []).some(other => other.id !== profile.id && (other.alias || other.name) === name)
                    return [profile.id, !name || duplicate ? `${name || '未命名登录环境'} · ${profile.id}` : name]
                  })
                  const emptyEnvLabel = !profiles ? (profilesError ? '环境读取失败' : '正在读取环境…') : !available.length ? '无可用登录环境' : '未选择登录环境'
                  const singleRow = group.aliases.length === 1 ? group.aliases[0] : null
                  const singleSources = singleRow ? ((singleRow.sources ?? []).join(' · ') || (singleRow.registered ? '手动登记' : '已发现')) : ''
                  const showAliasList = mergeMode || group.aliases.length > 1
                  const showLoginRecovery = !read?.active && !read?.waiting && ['awaiting_login', 'mismatch'].includes(result?.status) && profileAvailable
                  return <section className={`accounts-group acc-card${binding ? ' is-bound' : ''}${isMigrating ? ' is-migrating' : ''}`}
                    key={key} aria-label={`目标账号 ${group.canonical}`}>
                    <div className="acc-card-head">
                      <div className="acc-card-ident">
                        <div className="acc-card-title-row">
                          <h3><span className="accounts-group-title">{group.canonical}</span></h3>
                          {group.aliases.length > 1 && <span className="acc-alias-pill">{group.aliases.length} 个名称</span>}
                          {binding?.displayName && binding.displayName !== group.canonical && (
                            <span className="acc-display-tag">实读 · {binding.displayName}</span>
                          )}
                        </div>
                        {!showAliasList && singleSources && <p className="acc-sources">{singleSources}</p>}
                      </div>
                      <div className="acc-card-head-right">
                        {supported ? (
                          <span className={`st-chip ${binding ? 'published' : 'pending'}`}>
                            <i aria-hidden="true">{binding ? '✓' : '·'}</i>{binding ? '已绑定' : '未绑定'}
                          </span>
                        ) : <span className="st-chip acc-unsupported-chip">暂不支持绑定</span>}
                        {supported && !read?.waiting && <Menu.Root>
                          <Menu.Trigger asChild>
                            <button type="button" className="acc-more-btn" disabled={busy} aria-label={`更多操作 ${group.canonical}`}>
                              <DotsIcon />
                            </button>
                          </Menu.Trigger>
                          <Menu.Portal>
                            <Menu.Content className="filter-select-content acc-more-menu" align="end" sideOffset={5} collisionPadding={8}>
                              <Menu.Item className="filter-select-item" disabled={busy || !profileAvailable}
                                onSelect={() => startBindingAction('login', key, body)}>
                                {isMigrating ? '登录并迁移' : binding ? '重新登录' : '登录并绑定'}
                              </Menu.Item>
                              <Menu.Item className="filter-select-item" disabled={busy || !profileAvailable} onSelect={() => startBindingAction('check', key, body)}>检测登录</Menu.Item>
                              {binding && <><Menu.Separator className="acc-menu-sep" />
                              <Menu.Item className="filter-select-item acc-menu-danger" disabled={busy}
                                onSelect={() => setUnbind({key,revision: binding.revision})}>
                                解除绑定
                              </Menu.Item></>}
                            </Menu.Content>
                          </Menu.Portal>
                        </Menu.Root>}
                      </div>
                    </div>

                    {binding && unbind?.key === key && binding.revision === unbind.revision && <div className="acc-confirm">
                      <span>解除与「{binding.profileName || binding.profileId}」的绑定？</span>
                      <Action disabled={busy} onClick={() => setUnbind(null)}>取消</Action>
                      <Action className="btn btn-danger-subtle" disabled={busy} onClick={() => {
                        setUnbind(null)
                        write({action:'unbind', platform:platformId, account:group.canonical, expectedRevision:binding.revision}, true)
                      }}>确认解除绑定</Action>
                    </div>}
                    {showAliasList && <ul className="accounts-aliases">{group.aliases.map(row => <li key={`${row.platform}:${row.account}`}>
                      {mergeMode ? <label className="account-choice">
                        <input type="checkbox" checked={selected.has(row.account)} disabled={busy} onChange={() => toggle(row.account)} />
                        <span>{row.account}</span>
                      </label> : <span className="acc-alias-name">{row.account}</span>}
                      <span className="work-sub">{(row.sources ?? []).join(' · ') || (row.registered ? '手动登记' : '已发现')}</span>
                      {row.account !== row.canonical && <Action className="text-button acc-reset-btn" disabled={busy}
                        onClick={() => write({ action: 'reset', platform: platformId, account: row.account })}>恢复默认</Action>}
                    </li>)}</ul>}

                    {supported && <div className="acc-card-panel">
                      <div className="acc-env-line">
                        <span className="acc-row-label">登录环境</span>
                        <div className="acc-env-control">
                          <EnvironmentSelect
                            label={`${group.canonical}的登录环境`}
                            choices={envChoices}
                            value={profileAvailable ? profileId : ''}
                            emptyLabel={emptyEnvLabel}
                            disabled={saving || (busy && !read?.waiting) || !!profilesError || (!profiles && !profilesError)}
                            canCreate={Boolean(profiles) && !busy}
                            onSelect={nextProfile => {
                              stopWaiting()
                              setProfileChoices(current => ({ ...current, [key]: nextProfile }))
                            }}
                            onCreate={() => createProfile(key, group.canonical)}
                            onManage={openEnvSheet}
                          />
                          {binding && !profileAvailable && profiles && <span className="acc-migrate-hint">
                            当前绑定 · {binding.profileName || binding.profileId}{!usage.has(binding.profileId) && '（环境不可用）'}
                          </span>}
                          {profileAvailable && <div className="acc-env-meta">
                            <span className="account-profile-id">
                              <code>{profileId}</code>
                              {sharedWith.length > 0 && ` · 共用 ${sharedWith.join('、')}`}
                            </span>
                            {isMigrating && <span className="acc-migrate-hint">将从「{binding.profileName || binding.profileId}」迁移</span>}
                          </div>}
                        </div>
                      </div>

                      <div className="acc-foot-line">
                        <div className="acc-meta-col">
                          {binding ? <>
                            {binding.verifiedAt && <span className="acc-verified-meta">
                              核验于 <time dateTime={binding.verifiedAt}>{when(binding.verifiedAt)}</time>
                            </span>}
                            <details className="account-native-details acc-id-details">
                              <summary>账号资料</summary>
                              <dl className="account-binding-data account-native-data">
                                <div><dt>登录环境</dt><dd>{`${binding.profileName || '名称未记录'} · ${binding.profileId}`}</dd></div>
                                <div><dt>实读账号</dt><dd>{binding.displayName || binding.account}</dd></div>
                                <div><dt>平台账号 ID</dt><dd>{binding.nativeId}</dd></div>
                              </dl>
                            </details>
                          </> : <span className="acc-unverified-meta">尚未核验</span>}
                        </div>

                        <div className="acc-card-actions">
                          {read?.waiting ? <>
                            <Action className="btn btn-primary acc-act-btn" disabled={!!read.loading}
                              onClick={() => runBindingAction(flow.current, 'complete')}>立即核对</Action>
                            <Action className="btn btn-pill acc-act-btn" onClick={() => stopWaiting('已停止等待')}>停止等待</Action>
                          </> : !binding ? (
                            <Action className="btn btn-primary acc-act-btn" disabled={busy || !profileAvailable}
                              onClick={() => startBindingAction('connect', key, body)}>
                              {read?.loading === 'connect' ? '核对中…' : '绑定此环境'}
                            </Action>
                          ) : isMigrating ? <>
                            <Action className="btn btn-pill acc-act-btn" disabled={busy}
                              onClick={() => setProfileChoices(cur => { const next = { ...cur }; delete next[key]; return next })}>取消</Action>
                            <Action className="btn btn-primary acc-act-btn" disabled={busy || !profileAvailable}
                              onClick={() => startBindingAction('connect', key, body)}>
                              {read?.loading === 'connect' ? '迁移中…' : '迁移到此环境'}
                            </Action>
                          </> : (
                            <Action className="btn btn-pill acc-act-btn" disabled={busy || !profileAvailable}
                              onClick={() => startBindingAction('verify', key, body)}>
                              {read?.loading === 'verify' ? '核对中…' : '核对登录'}
                            </Action>
                          )}
                        </div>
                      </div>
                    </div>}

                    {read && <div className={`account-login-result${result?.status === 'verified' ? ' is-ok' : result?.status && result.status !== 'awaiting_login' ? ' is-warn' : ''}`} role="status">
                      <div className="acc-result-head">
                        {(loadingLabel || read.reason || read.waiting || statusLabel) && (
                          <strong>{loadingLabel || read.reason || (read.waiting ? '等待自动核对' : statusLabel)}</strong>
                        )}
                        {showLoginRecovery && <Action className="btn btn-primary acc-mini-btn" disabled={busy}
                          onClick={() => startBindingAction('login', key, body)}>打开登录窗口</Action>}
                      </div>
                      {result && <dl className="account-binding-data account-result-data">
                        <div><dt>登录状态</dt><dd>{statusLabel}{result.pageLabel && ` · ${result.pageLabel}`}</dd></div>
                        {result.displayName && <div><dt>实读账号</dt><dd>{result.displayName}</dd></div>}
                        {result.checkedAt && <div><dt>检测时间</dt><dd><time dateTime={result.checkedAt}>{when(result.checkedAt)}</time></dd></div>}
                      </dl>}
                      <FormError message={read.error || (result?.status !== 'verified' && result?.message)} />
                    </div>}
                  </section>
                })}
              </div>)}
            </>}
          </div>

          <footer className="dialog-footer acc-footer">
            {!envOpen && (mergeMode || selected.size > 0) && options.length > 0 && <div className="accounts-merge-group">
              <span className="acc-merge-count">已选 {selected.size} 项</span>
              <label className="accounts-merge">统一为
                <FilterSelect name="canonical" label="统一为" choices={options.map(v => [v, v])} disabled={busy}
                  menuClassName="account-profile-menu" filter={{ canonical: currentCanonical }}
                  setFilter={next => setCanonical(next.canonical)} />
              </label>
              <Action className={`btn ${selected.size >= 2 ? 'btn-primary' : 'btn-pill'}`}
                disabled={busy || selected.size < 2 || !currentCanonical}
                onClick={() => write({ action: 'merge', platform: platformId, aliases: [...selected], canonical: currentCanonical })}>
                合并所选
              </Action>
            </div>}
            <Cancel id="accounts">{dialog.returnEnqueue ? '返回交接' : '关闭'}</Cancel>
          </footer>
        </div>
      </div>
    </div>
  </Modal>
}
