import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CatalogContext, latestSnapshots, Logo, StatusChip, StickerListingLink, WorkProgressTag, useDesk } from './shared'
import { editionForPlatform, editionLabels } from '../work-editions.mjs'
import { metricText } from './TrafficSync'
import { Cancel, DialogHeader, FormError, Modal, publishPlatforms, useDialogSave } from './DialogParts'
import { Action, FilterSelect, StickerChanges, stickerSyncSummary } from './ViewParts'
import { EnqueueDialog, ModelDialog, RetryTaskDialog } from './AgentDialogs'
import { HandoffBotDialog, HandoffDialog } from './HandoffDialog'
import { PlanDialog, WorkDialog } from './RecordDialogs'
import { registerPublishWatch } from '../chrome-extension/desk-api'

function usePublishFeedback() {
  const [feedback, setFeedback] = useState('')
  useLayoutEffect(() => {
    function receive(event) {
      if (typeof event.detail === 'string') setFeedback(event.detail)
    }
    document.addEventListener('desk:publish-feedback', receive)
    document.addEventListener('desk:watch-feedback', receive)
    return () => {
      document.removeEventListener('desk:publish-feedback', receive)
      document.removeEventListener('desk:watch-feedback', receive)
    }
  }, [])
  return feedback
}

function webLink(value) {
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) ? url.href : ''
  } catch { return '' }
}

function AssetLinks({ assets }) {
  return assets.filter(asset => asset?.href).map((asset, i) => <a key={`${asset.href}-${i}`} className="asset-link" href={asset.href} target="_blank" rel="noopener noreferrer">{asset.title}</a>)
}

function DetailRow({ work, id, channel }) {
  const { platform, when, publishBlocked } = useDesk()
  const time = channel.publishedAt ? when(channel.publishedAt) : channel.scheduledAt ? `计划 ${when(channel.scheduledAt)}` : ''
  const link = webLink(channel.url)
  const assets = channel.evidence ?? []
  const config = work.editions?.[editionForPlatform(id)]
  const canCopy = config?.paths?.copy || config?.copy ? Boolean(config.copy) : Boolean(channel.copyText)
  return <tr>
    <td><div className="plat-cell"><Logo id={id} small /><span>{platform(id)?.name ?? id}</span></div></td>
    <td><StatusChip status={channel.status} /></td>
    <td><div>{[channel.account, time].filter(Boolean).join(' · ') || '—'}</div>{channel.note && <div className="work-sub">{channel.note}</div>}</td>
    <td><div className="row-actions">
      {id === 'stickers' && <StickerListingLink work={work} />}
      {!publishBlocked.has(channel.status) && <button type="button" className="text-button launch-btn" data-launch={work.id} data-channel={id}>发布</button>}
      {!publishBlocked.has(channel.status) && id !== 'stickers' && <button type="button" className="text-button" data-check-published={work.id} data-channel={id}>核对已发</button>}
      {canCopy && <button type="button" className="text-button" data-copy={id} data-copy-work={work.id}>复制文案</button>}
      <button type="button" className="text-button" data-edit={work.id} data-channel={id}>登记</button>
    </div>
    {(link || assets.length > 0) && <div className="detail-snap-list">
      {link && <a className="asset-link" href={link} target="_blank" rel="noopener noreferrer">公开页 ↗</a>}
      <AssetLinks assets={assets} />
    </div>}</td>
  </tr>
}

const assetFields = { video: '成片', cover: '封面', copy: '发布文案' }

function EditionPathDialog({ work, dialog: { edition }, ...props }) {
  const currentPaths = Object.fromEntries(Object.keys(assetFields).map(key => [key, work.editions?.[edition]?.paths?.[key] ?? '']))
  const [initial, setInitial] = useState(currentPaths)
  const [paths, setPaths] = useState(initial)
  const { error, setError, busy, save } = useDialogSave(props)
  const dirty = Object.keys(assetFields).some(key => paths[key] !== initial[key])
  const changedElsewhere = Object.keys(assetFields).some(key => currentPaths[key] !== initial[key])
  useEffect(() => {
    if (!dirty) return
    const guard = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [dirty])
  function dismiss() {
    if (!busy && (!dirty || window.confirm('放弃未保存的素材路径更改？'))) props.setDialog(null)
  }
  function submit(event) {
    event.preventDefault()
    if (changedElsewhere || !dirty) return
    void save(async () => {
      try {
        const catalog = await props.request('/api/work-editions', { workId: work.id, edition, paths, expectedPaths: initial })
        return { catalog }
      } catch (error) {
        if (error.status === 409) await props.refresh()
        throw error
      }
    })
  }
  return <Modal id="edition-paths" titleId="edition-paths-title" className="dialog-md" setDialog={dismiss}>
    <form onSubmit={submit}>
      <DialogHeader id="edition-paths" titleId="edition-paths-title" title={`${editionLabels[edition]}素材路径`}>{work.title}</DialogHeader>
      <div className="dialog-body fields">
        {Object.entries(assetFields).map(([key, label]) => <label key={key} className="wide">{label}（工作区相对路径）
          <input name={key} value={paths[key]} spellCheck={false} autoComplete="off" disabled={busy}
            onChange={event => setPaths({ ...paths, [key]: event.target.value })} />
        </label>)}
        {changedElsewhere && <div className="wide edition-conflict" role="status"><p>本版素材路径已在其他位置更改。</p>
          <button className="text-button" type="button" onClick={() => {
            setPaths(currentPaths)
            setInitial(currentPaths)
            setError('')
          }}>放弃草稿，载入最新路径</button>
        </div>}
        <FormError message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="edition-paths" />
        <button type="submit" className="btn btn-primary" disabled={!dirty || busy || changedElsewhere}>{busy ? '保存中…' : '保存素材路径'}</button>
      </footer>
    </form>
  </Modal>
}

// Some legacy works point work.copy at one platform's draft. Only the publish API
// can verify whether that file contains another platform's section.
function InheritedCopy({ work, id, request }) {
  const { platform } = useDesk()
  const [result, setResult] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    setResult(null)
    const query = new URLSearchParams({ workId: work.id, platform: id })
    request(`/api/publish?${query}`, undefined, controller.signal).then(draft => {
      if (!controller.signal.aborted) setResult({ asset: draft.draft, error: draft.materialError })
    }).catch(error => { if (!controller.signal.aborted) setResult({ error: error.message }) })
    return () => controller.abort()
  }, [work, id, request])
  return <div>{platform(id)?.name ?? id} · {result?.asset ? <>沿用共用素材 <AssetLinks assets={[result.asset]} /></>
    : result?.error || (result ? '暂无平台文案' : '正在核对平台文案…')}</div>
}

function EditionAssets({ work, edition, entries, configure, request }) {
  const { platform } = useDesk()
  const config = work.editions?.[edition]
  const usable = entries.filter(({ channel }) => !channel.assetErrors?.length)
  const names = rows => rows.map(({ id }) => platform(id)?.name ?? id).join('、')
  return <section className="edition-section" aria-labelledby="edition-assets-title">
    <div className="edition-section-head"><h3 id="edition-assets-title">{editionLabels[edition]}素材</h3>
      <button type="button" className="text-button" onClick={configure}>设置素材路径</button>
    </div>
    {entries.filter(({ channel }) => channel.assetErrors?.length).map(({ id, channel }) =>
      <p className="form-error" key={id}>{platform(id)?.name ?? id} · {channel.assetErrors.join(' ')}</p>)}
    <dl className="edition-assets">{Object.entries(assetFields).map(([key, label]) => {
      const configured = Boolean(config?.paths?.[key] || config?.[key])
      const specific = ({ channel }) => key === 'copy'
        ? !configured && (channel.copyFile || channel.copyText || channel.body)
        : channel[key]
      const overrides = usable.filter(specific)
      const inherited = usable.filter(row => !specific(row))
      const defaults = configured ? [config[key]] : key === 'cover' ? [work.cover, ...(work.covers ?? [])] : [work[key]]
      const assets = defaults.filter(asset => asset?.href)
      const checkCopy = key === 'copy' && !configured && work.copy?.href && Object.values(work.channels).some(channel => channel.copyFile?.href === work.copy.href)
      return <div key={key}><dt>{label}</dt><dd>
        {overrides.map(({ id, channel }) => <div key={id}><span>{platform(id)?.name ?? id}专用</span> {key === 'copy' && !channel.copyFile
          ? '平台文案记录' : <AssetLinks assets={[key === 'copy' ? channel.copyFile : channel[key]]} />}</div>)}
        {checkCopy && inherited.map(({ id }) => <InheritedCopy key={id} work={work} id={id} request={request} />)}
        {checkCopy && !entries.length && <div>暂无关联平台文案</div>}
        {!checkCopy && (inherited.length > 0 || !entries.length) && <div>
          {overrides.length > 0 && `${names(inherited)} · `}
          {assets.length ? <><span>{configured ? '本版设置' : '沿用共用素材'}</span> <AssetLinks assets={assets} /></> : configured ? '已设置的文件不可用' : '暂无素材'}
        </div>}
        {config?.paths?.[key] && <div className="edition-path">本版路径 · {config[key] ? <a className="asset-link" href={config[key].href} target="_blank" rel="noopener noreferrer">{config.paths[key]}</a> : `${config.paths[key]}（文件不可用）`}</div>}
      </dd></div>
    })}</dl>
    {usable.filter(({ channel }) => channel.assets?.length).map(({ id, channel }) =>
      <div className="assets" key={id}>{platform(id)?.name ?? id}配套素材 <AssetLinks assets={channel.assets} /></div>)}
  </section>
}

function EditionReview({ work, edition }) {
  const { catalog, platform, when } = useDesk()
  const snaps = latestSnapshots(catalog.snapshots).filter(item => item.workId === work.id && editionForPlatform(item.platform) === edition)
  return <section className="edition-section" aria-labelledby="edition-review-title">
    <h3 id="edition-review-title">{editionLabels[edition]}复盘</h3>
    {snaps.length ? <ul className="edition-snapshots">{snaps.map(snap => {
      const name = platform(snap.platform)?.name ?? snap.platform
      const metrics = Object.keys(snap.metrics ?? {}).filter(key => snap.metrics[key] != null)
      const source = snap.source
      return <li key={snap.platform}><strong>{name}</strong>
        <div className="edition-metrics">{metrics.length ? metrics.map(key => <span key={key}>{key} {metricText(snap, key)}</span>) : '尚无统计值'}</div>
        <div className="work-sub">采集 {when(snap.capturedAt)} · 来源 {source?.href ? <AssetLinks assets={[source]} /> : source?.title || (typeof source === 'string' && source) || '未标注'}{snap.account && ` · ${snap.account}`}</div>
      </li>
    })}</ul> : <p className="edition-empty">暂无本版平台数据快照</p>}
  </section>
}

function DetailDialog({ work, dialog, setDialog, actionError, request }) {
  const desk = useDesk()
  const { channelEntries, episodeLabel, publishBlocked, catalog } = desk
  const feedback = usePublishFeedback()
  const all = channelEntries(work)
  const edition = dialog.edition ?? (all.length && all.every(({ id }) => editionForPlatform(id) === 'overseas') ? 'overseas' : 'domestic')
  const entries = all.filter(({ id }) => editionForPlatform(id) === edition)
  const available = publishPlatforms(work, desk).filter(({ id }) => editionForPlatform(id) === edition)
  const hasReady = entries.some(({ channel }) => !publishBlocked.has(channel.status))
  const showPrimaryPublish = available.length > 0 && (hasReady || !entries.length)
  const config = work.editions?.[edition]
  const thumb = (entries.length === 1 && entries[0].channel.cover) || config?.cover || (!config?.paths?.cover && (work.cover ?? work.covers?.[0]))
  const platformId = entries[0]?.id ?? catalog.platforms.find(({ id }) => editionForPlatform(id) === edition)?.id
  return <Modal id="detail" titleId="detail-title" data-work-id={work.id} setDialog={setDialog}>
    <div id="detail-content">
      <DialogHeader id="detail" titleId="detail-title" title={work.title} closeLabel="关闭作品详情">
        {work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''}
      </DialogHeader>
      <div className="dialog-body"><fieldset className="edition-picker" aria-label="作品版本">
        {Object.entries(editionLabels).map(([id, label]) => <label key={id}>
          <input type="radio" name="work-edition" value={id} checked={edition === id} onChange={() => setDialog({ ...dialog, edition: id })} />{label}
        </label>)}
      </fieldset><div className="detail-hero">
        {thumb ? <img className="detail-thumb" src={thumb.href} alt="" decoding="async" /> : <div className="detail-thumb placeholder" aria-hidden="true">{work.episode ? episodeLabel(work.episode) : work.series}</div>}
        <div className="detail-meta-col">
          <div>{editionLabels[edition]}发布进度 <WorkProgressTag work={work} edition={edition} /></div>
          {work.source && <div className="assets">作品来源 <AssetLinks assets={[work.source]} /></div>}
          <div className="row-actions">
            {showPrimaryPublish && <button type="button" className="btn btn-primary btn-sm" data-choose-publish={work.id} data-edition={edition}>选择平台发布</button>}
            <Action className="btn btn-soft btn-sm" data-handoff-work={work.id} data-edition={edition} aria-haspopup="dialog">交接给 Bot</Action>
            {platformId && <button type="button" className="btn btn-pill btn-sm" data-edit={work.id} data-default-platform={platformId}>添加平台记录</button>}
          </div>
          <p className="publish-feedback" role="status" aria-live="polite">{actionError || feedback}</p>
        </div>
      </div>
      {entries.length ? <div className="detail-table-wrap"><table className="detail-table">
        <thead><tr><th>平台</th><th>状态</th><th>账号与时间</th><th>操作与回执</th></tr></thead>
        <tbody>{entries.map(({ id, channel }) => <DetailRow key={id} work={work} id={id} channel={channel} />)}</tbody>
      </table></div> : <p className="edition-empty">本版尚未关联发布平台</p>}
      <EditionAssets work={work} edition={edition} entries={entries} request={request} configure={() => setDialog({ type: 'edition-paths', workId: work.id, edition })} />
      <EditionReview work={work} edition={edition} />
      </div>
    </div>
  </Modal>
}

function PublishTarget({ work, setDialog, actionError }) {
  const desk = useDesk()
  const platforms = publishPlatforms(work, desk)
  const [choice, setChoice] = useState('')
  const selected = platforms.find(item => item.id === choice)?.id ?? platforms[0]?.id ?? ''
  const feedback = usePublishFeedback()
  return <Modal id="publish-target" titleId="publish-target-title" className="dialog-sm" setDialog={setDialog}>
    <DialogHeader id="publish-target" titleId="publish-target-title" title="选择发布平台" />
    <div className="dialog-body fields">
      <label className="wide">发布平台<select id="publish-platform" value={selected} onChange={event => setChoice(event.target.value)}>
        {platforms.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <p id="publish-target-feedback" className="publish-feedback wide" role="status">{actionError || feedback || (!selected && '这件作品暂无可发布的平台。')}</p>
    </div>
    <footer className="dialog-footer"><Cancel id="publish-target" />
      <button type="button" className="btn btn-primary" id="launch-platform" data-launch={work.id} data-channel={selected} disabled={!selected}>打开发布页</button>
    </footer>
  </Modal>
}

function PublishHelp({ dialog: { workId, platformId }, request, setDialog }) {
  const { catalog } = useDesk()
  const [message, setMessage] = useState('如已加载扩展，请刷新工作台再点发布。')
  const [platform, setPlatform] = useState(null)
  const [registering, setRegistering] = useState(false)
  async function openPlatform() {
    // A noopener window.open returns null even on success. Detach before navigating.
    const tab = window.open('about:blank', '_blank')
    if (!tab) { setMessage('浏览器阻止了发布页弹出。请允许弹窗后重试。'); return }
    tab.opener = null
    tab.location.replace(platform.upload)
    setRegistering(true)
    setMessage('已打开发布页，正在登记后台只读核对…')
    const result = await registerPublishWatch('', { workId, platform: platformId })
    setMessage(`已打开${platform.name}发布页。${result.message}`)
    setRegistering(false)
  }
  useEffect(() => {
    let current = true
    const query = new URLSearchParams({ workId, platform: platformId })
    request(`/api/publish?${query}`).then(draft => {
      if (!current) return
      if (draft.blocked) setMessage(draft.blocked)
      else setPlatform(draft.platform)
    }).catch(error => { if (current) setMessage(error.message) })
    return () => { current = false }
  }, [workId, platformId, request])
  return <Modal id="publish-help" titleId="publish-help-title" className="dialog-sm" setDialog={setDialog}>
    <DialogHeader id="publish-help" titleId="publish-help-title" title="使用 Chrome 发布助手" closeLabel="关闭发布窗口" />
    <div className="dialog-body">
      <p className="dialog-lead">在 Chrome 打开扩展程序页（<code>chrome://extensions</code>），开启开发者模式。点击「加载已解压的扩展程序」，选择 <code>{catalog.extensionDirectory ?? 'chrome-extension'}</code>。</p>
      <p id="publish-message" className="publish-feedback" role="status">{message}</p>
    </div>
    <footer className="dialog-footer"><Cancel id="publish-help">关闭</Cancel>
      <button id="publish-link" type="button" className="btn btn-primary" hidden={!platform} disabled={registering} onClick={openPlatform}>{platform ? `打开${platform.name}发布页` : '打开平台发布页'}</button>
    </footer>
  </Modal>
}

function AccountsDialog({ dialog, setDialog, request, refresh }) {
  const { catalog, platform: platformInfo, when } = useDesk()
  const initial = dialog.platform || catalog.platforms[0]?.id || ''
  const [platformId, setPlatformId] = useState(initial)
  const [state, setState] = useState(null)
  const [account, setAccount] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [canonical, setCanonical] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [accountsError, setAccountsError] = useState('')
  const [accountsAttempt, retryAccounts] = useState(0)
  const [profiles, setProfiles] = useState(null)
  const [profilesError, setProfilesError] = useState('')
  const [profilesAttempt, retryProfiles] = useState(0)
  const [profileChoices, setProfileChoices] = useState({})
  const pending = useRef(false)
  const mounted = useRef(false)
  const accountsRead = useRef(null)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => { if (dialog.platform && !pending.current) setPlatformId(dialog.platform) }, [dialog.platform])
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

  const rows = (state?.accounts ?? []).filter(row => row.platform === platformId)
  const groups = new Map()
  for (const row of rows) {
    const name = row.canonical || row.account
    const group = groups.get(name) ?? { canonical: name, aliases: [], binding: null }
    group.aliases.push(row)
    group.binding ||= row.binding ?? (state?.bindings ?? []).find(binding => binding.platform === platformId && binding.account === name)
    groups.set(name, group)
  }
  const supported = state?.supportedPlatforms?.includes(platformId)
  const options = selected.size > 0 ? [...selected] : [...groups.keys()]
  const currentCanonical = options.includes(canonical) ? canonical : options[0] ?? ''

  async function write(body, binding = false) {
    if (pending.current) return
    pending.current = true
    accountsRead.current?.abort()
    setBusy(true)
    setError('')
    try {
      const result = await request(binding ? '/api/accounts/binding' : '/api/accounts', body)
      if (result.accounts && mounted.current) setState(result.accounts)
      if (result.catalog) await refresh({ saved: result.catalog })
      if (!binding && mounted.current) {
        setAccount('')
        setSelected(new Set())
        setCanonical('')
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
  const close = () => { if (!pending.current) setDialog(dialog.returnEnqueue ?? null) }

  return <Modal id="accounts" titleId="accounts-title" className="dialog-lg" setDialog={close}>
    <form onSubmit={event => { event.preventDefault(); if (account.trim()) void write({ action: 'add', platform: platformId, account }) }}>
      <DialogHeader id="accounts" titleId="accounts-title" title="账号管理" closeLabel="关闭账号管理">
        {platformInfo(platformId)?.name ?? platformId}
      </DialogHeader>
      <div className="dialog-body accounts-body fields" aria-busy={busy}>
        <label className="wide">平台<FilterSelect name="platform" label="平台" choices={catalog.platforms.map(item => [item.id, item.name])}
          disabled={busy} menuClassName="account-profile-menu" filter={{ platform: platformId }} setFilter={next => {
            if (pending.current) return
            setPlatformId(next.platform)
            setSelected(new Set())
            setCanonical('')
            setError('')
          }} /></label>
        <label className="wide accounts-add">目标账号名称
          <span className="accounts-add-row">
            <input maxLength={128} value={account} disabled={busy}
              onChange={event => setAccount(event.target.value)} />
            <Action className="btn btn-primary" type="submit" disabled={busy || !account.trim()}>添加账号</Action>
          </span>
        </label>
        <FormError message={error} />
        {accountsError && <div className="wide account-load-error"><FormError message={accountsError} />
          <Action disabled={busy} onClick={() => retryAccounts(value => value + 1)}>重试读取账号</Action>
        </div>}
        {profilesError && <div className="wide account-load-error"><FormError message={profilesError} />
          <Action disabled={busy} onClick={() => retryProfiles(value => value + 1)}>重试读取登录环境</Action>
        </div>}
        {!state && !accountsError && <p className="wide" role="status">正在读取账号…</p>}
        {state && (groups.size === 0 ? <p className="empty-state">这个平台还没有账号记录。</p> : <div className="accounts-groups wide">
          {[...groups.values()].map(group => {
            const binding = group.binding
            const key = JSON.stringify([platformId, group.canonical])
            const profileId = profileChoices[key] ?? binding?.profileId ?? ''
            const profileAvailable = profiles?.some(profile => profile.id === profileId)
            return <section className="accounts-group" key={key} aria-label={`目标账号 ${group.canonical}`}>
              <h3>目标账号 · {group.canonical}<small>{group.aliases.length} 个名称</small></h3>
              <ul>{group.aliases.map(row => <li key={`${row.platform}:${row.account}`}>
                <label className="account-choice">
                  <input type="checkbox" checked={selected.has(row.account)} disabled={busy} onChange={() => toggle(row.account)} />
                  <span>{row.account}</span>
                </label>
                <span className="work-sub">{(row.sources ?? []).join(' · ') || (row.registered ? '手动登记' : '已发现')}</span>
                {row.account !== row.canonical && <Action className="text-button" disabled={busy}
                  onClick={() => write({ action: 'reset', platform: platformId, account: row.account })}>恢复默认</Action>}
              </li>)}</ul>
              <dl className="account-binding-data">
                <div><dt>登录环境</dt><dd>{binding ? binding.profileName || '名称未记录' : '未绑定'}</dd></div>
                <div><dt>实读账号</dt><dd>{binding ? binding.displayName || binding.account : '未核验'}</dd></div>
                {binding?.verifiedAt && <div><dt>核验时间</dt><dd><time dateTime={binding.verifiedAt}>{when(binding.verifiedAt)}</time></dd></div>}
              </dl>
              {binding && <details className="account-native-details"><summary>账号资料</summary>
                <dl className="account-binding-data"><div><dt>平台账号 ID</dt><dd>{binding.nativeId}</dd></div></dl>
              </details>}
              {supported && <div className="account-binding-actions">
                <label>登录环境<FilterSelect name="profile" label={`${group.canonical}的登录环境`}
                  choices={[[ '', profiles?.length === 0 ? '无可用登录环境' : '未选择登录环境' ], ...(profiles ?? []).map(profile => [profile.id, profile.name || '未命名登录环境'])]}
                  disabled={busy || !profiles?.length} filter={{ profile: profileAvailable ? profileId : '' }}
                  setFilter={next => setProfileChoices(current => ({ ...current, [key]: next.profile }))} menuClassName="account-profile-menu" /></label>
                <Action className="btn btn-primary" disabled={busy || !profileAvailable}
                  onClick={() => write({ platform: platformId, account: group.canonical, profileId, expectedRevision: binding?.revision ?? null }, true)}>
                  {busy ? '处理中…' : binding ? '重新核对绑定' : '核对并绑定'}
                </Action>
                {binding && <Action className="btn btn-pill" disabled={busy}
                  onClick={() => write({ action: 'unbind', platform: platformId, account: group.canonical, expectedRevision: binding.revision }, true)}>解除绑定</Action>}
              </div>}
            </section>
          })}
        </div>)}
      </div>
      <footer className="dialog-footer">
        <Cancel id="accounts">{dialog.returnEnqueue ? '返回交接' : '关闭'}</Cancel>
        {options.length > 0 && <label className="accounts-merge">统一为
          <FilterSelect name="canonical" label="统一为" choices={options.map(value => [value, value])} disabled={busy} menuClassName="account-profile-menu"
            filter={{ canonical: currentCanonical }} setFilter={next => setCanonical(next.canonical)} />
        </label>}
        {options.length > 0 && <Action className="btn btn-primary" disabled={busy || selected.size < 2 || !currentCanonical}
          onClick={() => write({ action: 'merge', platform: platformId, aliases: [...selected], canonical: currentCanonical })}>合并所选</Action>}
      </footer>
    </form>
  </Modal>
}

function RemindersDialog({ stickerSync, preserveEditingFocus, setDialog }) {
  const { catalog } = useDesk()
  const { job, pending, readError, actionError, run } = stickerSync ?? {}
  const albumCount = catalog.works.filter(work => work.channels.stickers).length
  const reminders = job?.reminders
  const items = reminders?.items ?? []
  const history = job?.changes ?? []
  const { checkedAt, login, status } = stickerSyncSummary(stickerSync)
  return <Modal id="reminders" titleId="reminders-title" className="dialog-md" setDialog={setDialog}>
    <DialogHeader id="reminders" titleId="reminders-title" title="页面提醒" closeLabel="关闭页面提醒">
      {[albumCount > 0 && `微信表情 · 已登记 ${albumCount} 张专辑`, checkedAt && `最近核对 ${checkedAt}（北京时间）`].filter(Boolean).join(' · ')}
    </DialogHeader>
    <div className="dialog-body reminders-body">
      <div className="sticker-sync-status" role="status">
        {reminders && <strong>{reminders.unreadCount} 条未读变化</strong>}
        {status && <span>{status}</span>}
      </div>
      {readError && <p className="form-error" role="alert">{readError}</p>}
      {actionError && <p className="form-error" role="alert">{actionError}</p>}
      {login && <div className="row-actions">
        <Action className="btn btn-primary btn-sm" disabled={pending} onMouseDown={preserveEditingFocus}
          onClick={() => run('resume')}>登录后继续同步</Action>
      </div>}
      {items.length > 0 ? <div className="sticker-sync-unread">
        <StickerChanges changes={items} />
        <Action className="btn sticker-sync-ack" disabled={pending} onMouseDown={preserveEditingFocus}
          onClick={() => run('acknowledge', items.map(item => item.id))}>标记已读（{items.length} 条）</Action>
      </div> : !login && !readError && !actionError && <p className="work-sub">暂无未读提醒。</p>}
      {history.length > 0 && <details className="sticker-sync-history">
        <summary>历史变化（{history.length} 条）</summary>
        <StickerChanges changes={history} />
      </details>}
    </div>
    <footer className="dialog-footer"><Cancel id="reminders">关闭</Cancel></footer>
  </Modal>
}

export default function Dialogs({ dialog, setDialog, refresh, reportError, actionError, request, stickerSync, preserveEditingFocus }) {
  const { catalog, workById } = useDesk()
  const props = { dialog, setDialog, refresh, reportError, request }
  const work = catalog && dialog?.workId ? workById(dialog.workId) : null
  const task = dialog?.type === 'model' || dialog?.type === 'retry' ? catalog?.agentTasks?.find(item => item.id === dialog.id) : null
  let content = null
  switch (dialog?.type) {
    case 'detail': content = work && <DetailDialog work={work} dialog={dialog} setDialog={setDialog} actionError={actionError} request={request} />; break
    case 'edition-paths': content = work && <EditionPathDialog work={work} {...props} />; break
    case 'plan': content = !!catalog?.works.length && <PlanDialog {...props} />; break
    case 'work': content = catalog && <WorkDialog {...props} />; break
    case 'enqueue': content = work && <EnqueueDialog work={work} {...props} />; break
    case 'handoff': content = work && <HandoffDialog work={work} dialog={dialog} request={request} setDialog={setDialog} />; break
    case 'handoff-bots': content = <HandoffBotDialog request={request} setDialog={setDialog} />; break
    case 'model':
      if (task && (task.status === 'awaiting_login' || task.canResume === true || (task.status === 'queued' && task.autoStart !== true))) {
        content = <ModelDialog task={task} {...props} />
      }
      break
    case 'retry':
      content = task && <RetryTaskDialog task={task} {...props} />
      break
    case 'publish': content = work && <PublishTarget work={work} setDialog={setDialog} actionError={actionError} />; break
    case 'help': content = <PublishHelp {...props} />; break
    case 'reminders': content = catalog && <RemindersDialog stickerSync={stickerSync} preserveEditingFocus={preserveEditingFocus} setDialog={setDialog} />; break
    case 'accounts': content = catalog && <AccountsDialog dialog={dialog} setDialog={setDialog} request={request} refresh={refresh} />; break
  }
  if (content && dialog.edition && ['enqueue', 'publish'].includes(dialog.type)) {
    const platforms = catalog.platforms.filter(({ id }) => editionForPlatform(id) === dialog.edition)
    content = <CatalogContext.Provider value={{ ...catalog, platforms }}>{content}</CatalogContext.Provider>
  }
  // The delegated opener lives outside Radix.Root. Keep it for the entire nested workflow.
  const opener = useRef(null)
  const showing = Boolean(content)
  useLayoutEffect(() => {
    if (showing) opener.current = document.activeElement
    else if (opener.current) {
      const target = opener.current.isConnected && opener.current !== document.body ? opener.current : document.getElementById('main')
      target?.focus({ preventScroll: true })
      opener.current = null
    }
  }, [showing])
  const unavailable = Boolean(dialog && catalog && !content)
  useLayoutEffect(() => { if (unavailable) setDialog(null) }, [unavailable, setDialog])
  return content ? <React.Fragment key={JSON.stringify([dialog.type, dialog.workId, dialog.platformId, dialog.platform, dialog.id])}>{content}</React.Fragment> : null
}
