import { accountEnvironments } from './account-options.mjs'
import { MessageCenter } from './MessageCenter'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { basePlatform } from '../content-key.mjs'
import { AdvancedBots, channelProgress, ChannelStates, ChannelTimes, CatalogContext, editionForPlatform, isBasePlatform, workPlatforms, Logo, StatusChip, StickerListingLink, WorkProgressTag, useDesk } from './shared'
import { editionLabels } from '../work-editions.mjs'
import { nonVideo, materialError, PlatformMaterial, publishAction } from './PlatformMaterial'
import * as Tabs from '@radix-ui/react-tabs'
import { WorkData, WorkComments, WorkAnalysis } from './WorkReviewBot'
import CreativeDrafts from './CreativeDrafts'
import { archiveMatches } from './work-archive.mjs'
import { WorkSessions } from './WorkSessions'
import { Cancel, DialogHeader, FormError, Modal, publishPlatforms, useDialogSave } from './DialogParts'
import { Action, FilterSelect } from './ViewParts'
import { EnqueueDialog, RetryTaskDialog } from './AgentDialogs'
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

function DetailRow({ work, id, channel, schedule }) {
  const { platform, catalog, publishBlocked, publishTasks } = useDesk()
  const written = nonVideo(work, id)
  const videoLabel = !written && Object.keys(work.channels).some(key => key !== id && basePlatform(key) === id)
  const canCheck = !written || publishTasks.some(task => task.workId === work.id && task.platform === id && ['awaiting_login', 'awaiting_user'].includes(task.status))
  const progress = channelProgress(channel, schedule)
  const primary = schedule?.label ?? catalog.states[channel.status]
  const showStatus = !progress.failed && !progress.cancelled && (!progress.detailed || !progress.labels.includes(primary))
  const link = webLink(channel.url)
  const assets = channel.evidence ?? []
  const config = work.editions?.[editionForPlatform(id)]
  const [copyError, setCopyError] = useState('')
  async function copyWritten(event) {
    // The delegated copy handler resolves edition-level video drafts.
    event.preventDefault()
    setCopyError('')
    try { await navigator.clipboard.writeText(channel.copyText) }
    catch { setCopyError('无法访问剪贴板。') }
  }
  const canCopy = !written && (config?.paths?.copy || config?.copy) ? Boolean(config.copy) : Boolean(channel.copyText)
  return <tr>
    <td><div className="plat-cell"><Logo id={id} small /><span>{platform(id)?.name ?? id}{videoLabel && ' · 视频'}</span></div></td>
    <td>{showStatus && (schedule ? <span className={`st-chip planned schedule-${schedule.status}`}>{schedule.label}</span> : channel.status && <StatusChip status={channel.status} />)}
      {progress.detailed && <ChannelStates progress={progress} />}</td>
    <td>{channel.account && <div>{channel.account}</div>}
      <ChannelTimes progress={progress} />
      {channel.platformTitle && <div className="work-sub">{channel.platformTitle}</div>}
      {channel.publicationSync?.id && <div className="work-sub">作品 ID {channel.publicationSync.id}</div>}
      {channel.note && <div className="work-sub">{channel.note}</div>}</td>
    <td><div className="row-actions">
      {id === 'stickers' && <StickerListingLink work={work} />}
      {!schedule && !publishBlocked.has(channel.status) && <button type="button" className="text-button launch-btn" {...publishAction(work, id)} disabled={Boolean(materialError(work, id))}>发布</button>}
      {!publishBlocked.has(channel.status) && canCheck && id !== 'stickers' && <button type="button" className="text-button" data-check-published={work.id} data-channel={id}>核对已发</button>}
      {canCopy && <button type="button" className="text-button" data-copy={id} data-copy-work={work.id} onClick={written ? copyWritten : undefined}>复制文案</button>}
      {copyError && <span className="form-error" role="alert">{copyError}</span>}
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

const detailTabs = [['info', '作品'], ['records', '发布'], ['data', '数据']]

function WorkSwitcher({ filter, work, setDialog, tab }) {
  const desk = useDesk()
  const list = React.useMemo(() => archiveMatches(desk, filter), [desk, filter])
  const selected = useRef(null)
  useLayoutEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' })
  }, [work.id])
  return <nav className="work-switcher" aria-label="切换作品">
    {list.map(item => <Action key={item.id} className="work-switch-item" ref={item.id === work.id ? selected : null}
      aria-current={item.id === work.id ? 'true' : undefined}
      onClick={() => { if (item.id !== work.id) setDialog({ type: 'detail', workId: item.id, tab }) }}>
      <small>{[item.series, item.episode && desk.episodeLabel(item.episode)].filter(Boolean).join(' · ')}</small>
      {item.title}
    </Action>)}
  </nav>
}

function DetailDialog(props) {
  const { dialog, work, setDialog, archiveFilter } = props
  const section = dialog.tab || (dialog.reportId ? 'review' : 'info')
  const tab = ['comments', 'review', 'data'].includes(section) ? 'data' : section === 'records' ? 'records' : 'info'
  return <Modal id="detail" titleId="detail-title" data-work-id={work.id} setDialog={setDialog} className={archiveFilter ? 'work-split' : ''}>
    <DetailContent key={work.id} {...props} tab={tab} section={section} />
    {archiveFilter && <WorkSwitcher filter={archiveFilter} work={work} setDialog={setDialog} tab={tab} />}
  </Modal>
}

function DetailContent({ work, dialog, setDialog, actionError, request, refresh, reviewEnabled, instructions, setInstructions, tab, section }) {
  const advanced = React.useContext(AdvancedBots)
  const select = next => setDialog({ ...dialog, tab: next, reportId: undefined, draftId: undefined })
  const toggle = (id, label, controls) => <Action className="btn btn-soft btn-sm" aria-expanded={section === id} aria-controls={controls}
    onClick={() => select(section === id ? tab : id)}>{label}</Action>
  const desk = useDesk()
  const { distributionEntries, episodeLabel, publishBlocked, catalog } = desk
  const feedback = usePublishFeedback()
  const all = distributionEntries(work)
  const edition = dialog.edition ?? (all.length && all.every(({ id }) => editionForPlatform(id) === 'overseas') ? 'overseas' : 'domestic')
  const entries = all.filter(({ id }) => editionForPlatform(id) === edition)
  const available = publishPlatforms(work, desk).filter(({ id }) => editionForPlatform(id) === edition)
  const hasReady = entries.some(({ channel, schedule }) => !schedule && !publishBlocked.has(channel.status))
  const showPrimaryPublish = available.length > 0 && (hasReady || !entries.length)
  const [preview, setPreview] = useState('')
  const sessionsOpen = section === 'creation'
  const firstWritten = entries.find(({ id }) => nonVideo(work, id))
  const current = firstWritten && (entries.find(item => item.id === preview) ?? firstWritten)
  const publishId = available.find(item => item.id === current?.id)?.id ?? available.find(item => work.channels[item.id]?.status === 'prepared')?.id ?? available[0]?.id
  const written = current && nonVideo(work, current.id)
  const config = work.editions?.[edition]
  const thumb = current?.channel.cover || (entries.length === 1 && entries[0].channel.cover) || config?.cover || (!config?.paths?.cover && (work.cover ?? work.covers?.[0]))
  const platformId = current?.id ?? entries[0]?.id ?? workPlatforms(work, catalog.platforms).find(({ id }) => editionForPlatform(id) === edition)?.id
  return <div id="detail-content">
      <DialogHeader id="detail" titleId="detail-title" title={work.title} closeLabel="关闭作品详情">
        {work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''}
      </DialogHeader>
      <Tabs.Root className="dialog-body work-tabs" activationMode="manual" value={tab} onValueChange={select}>
        <Tabs.List className="work-tab-list" aria-label="作品详情">
          {detailTabs.map(([id, label]) => <Tabs.Trigger key={id} value={id} className="filter-pill">{label}</Tabs.Trigger>)}
        </Tabs.List>
        {(tab === 'info' || tab === 'records') && <fieldset className="edition-picker" aria-label="作品版本">
        {Object.entries(editionLabels).map(([id, label]) => <label key={id}>
          <input type="radio" name="work-edition" value={id} checked={edition === id} onChange={() => setDialog({ ...dialog, edition: id })} />{label}
        </label>)}
      </fieldset>}
      <Tabs.Content value="info">
      <div className="detail-hero">
        {!written && (thumb ? <img className="detail-thumb" src={thumb.href} alt="" decoding="async" /> : <div className="detail-thumb placeholder" aria-hidden="true">{work.episode ? episodeLabel(work.episode) : work.series}</div>)}
        <div className="detail-meta-col">
          <div>{editionLabels[edition]}发布进度 <WorkProgressTag work={work} edition={edition} /></div>
          {work.source && <div className="assets">作品来源 <AssetLinks assets={[work.source]} /></div>}
          <div className="row-actions">
            {toggle('creation', 'AI 创作', 'work-sessions')}
            {toggle('drafts', 'AI 草稿', 'work-drafts')}
            {showPrimaryPublish && <button type="button" className="btn btn-soft btn-sm" {...publishAction(work, publishId)} data-edition={edition}>选择平台发布</button>}
            {advanced && <Action className="btn btn-soft btn-sm" data-handoff-work={work.id} data-edition={edition} aria-haspopup="dialog">交接给 Bot</Action>}
            <Action className="btn btn-soft btn-sm" data-storage-work={work.id}>存储管理</Action>
            {platformId && <button type="button" className="btn btn-pill btn-sm" data-edit={work.id} data-default-platform={platformId}>添加平台记录</button>}
          </div>
          <p className="publish-feedback" role="status" aria-live="polite">{actionError || feedback}</p>
        </div>
      </div>
      <div id="work-sessions" hidden={!sessionsOpen}>
        {sessionsOpen && <WorkSessions key={work.id} workId={work.id} />}
      </div>
      <div id="work-drafts" hidden={section !== 'drafts'}>
        {section === 'drafts' && <CreativeDrafts initialId={dialog.draftId} key={dialog.draftId} workId={work.id} request={request} />}
      </div>
      {current && <section className="edition-section">
        <fieldset className="edition-picker" aria-label="平台素材">
          {entries.map(({ id }) => <label key={id}><input type="radio" name="material-platform" value={id} checked={current.id === id} onChange={() => setPreview(id)} />{desk.platform(id)?.name ?? id}{!nonVideo(work,id) && entries.some(e => e.id !== id && basePlatform(e.id) === id) && ' · 视频'}</label>)}
        </fieldset>
        <PlatformMaterial key={current.id} work={work} id={current.id} />
        {written && current.channel.copyFile && <AssetLinks assets={[current.channel.copyFile]} />}
      </section>}
      {!written && <EditionAssets work={work} edition={edition} entries={current ? [current] : entries} request={request} configure={() => setDialog({ type: 'edition-paths', workId: work.id, edition })} />}
      </Tabs.Content>
      <Tabs.Content value="records">
      {platformId && <Action className="btn btn-pill btn-sm" data-edit={work.id} data-default-platform={platformId}>添加平台记录</Action>}
      {(actionError || feedback) && <p className="publish-feedback" role="status">{actionError || feedback}</p>}
      {entries.length ? <div className="detail-table-wrap"><table className="detail-table">
        <thead><tr><th>平台</th><th>状态</th><th>账号与时间</th><th>操作与回执</th></tr></thead>
        <tbody>{entries.map(entry => <DetailRow key={entry.id} {...entry} />)}</tbody>
      </table></div> : <p className="edition-empty">本版尚未关联发布平台</p>}
      </Tabs.Content>
      <Tabs.Content value="data">
        <div className="row-actions">
          {toggle('review', 'AI 复盘', 'work-analysis')}
          {toggle('comments', '评论', 'work-comments')}
        </div>
        <div id="work-analysis" hidden={section !== 'review'}>
          {section === 'review' && <WorkAnalysis work={work} reportId={dialog.reportId} request={request} refresh={refresh} enabled={reviewEnabled}
            instructions={instructions} setInstructions={setInstructions} />}
        </div>
        <div id="work-comments" hidden={section !== 'comments'}>
          {section === 'comments' && <WorkComments work={work} request={request} />}
        </div>
        <WorkData work={work} request={request} refresh={refresh} />
      </Tabs.Content>
      </Tabs.Root>
    </div>
}

function PublishHelp({ dialog: { workId, platformId, scheduledAt, materialKey }, request, setDialog }) {
  const { catalog, workById } = useDesk()
  const work = workById(workId)
  const requiresExtension = Boolean(scheduledAt || materialKey || (work && nonVideo(work, platformId)))
  const [message, setMessage] = useState('如已加载扩展，请刷新工作台再点发布。')
  const [platform, setPlatform] = useState(null)
  const [registering, setRegistering] = useState(false)
  async function openPlatform() {
    // A noopener window.open returns null even on success. Detach before navigating.
    const tab = window.open('about:blank', '_blank')
    if (!tab) { setMessage('浏览器阻止了发布页弹出。请允许弹窗后重试。'); return }
    tab.opener = null
    tab.location.replace(platform.upload)
    if (platform.watchEnabled === false) { setMessage(`已打开${platform.name}发布页。`); return }
    setRegistering(true)
    setMessage('已打开发布页，正在登记后台只读核对…')
    const result = await registerPublishWatch('', { workId, platform: platformId })
    setMessage(`已打开${platform.name}发布页。${result.message}`)
    setRegistering(false)
  }
  useEffect(() => {
    if (requiresExtension) return
    let current = true
    const query = new URLSearchParams({ workId, platform: platformId })
    request(`/api/publish?${query}`).then(draft => {
      if (!current) return
      if (draft.blocked) setMessage(draft.blocked)
      else setPlatform({ ...draft.platform, watchEnabled: draft.watchEnabled })
    }).catch(error => { if (current) setMessage(error.message) })
    return () => { current = false }
  }, [workId, platformId, request, requiresExtension])
  return <Modal id="publish-help" titleId="publish-help-title" className="dialog-sm" setDialog={setDialog}>
    <DialogHeader id="publish-help" titleId="publish-help-title" title="使用 Chrome 发布助手" closeLabel="关闭发布窗口" />
    <div className="dialog-body">
      {requiresExtension ? <>
        <p id="publish-message" className="form-error" role="alert">未检测到支持此发布方式的 Chrome 发布助手，请加载或重新加载 1.4.2 版。</p>
        <code>{catalog.extensionDirectory ?? 'chrome-extension'}</code>
      </> : <>
      <p className="dialog-lead">在 Chrome 打开扩展程序页（<code>chrome://extensions</code>），开启开发者模式。点击「加载已解压的扩展程序」，选择 <code>{catalog.extensionDirectory ?? 'chrome-extension'}</code>。</p>
      <p id="publish-message" className="publish-feedback" role="status">{message}</p>
      </>}
    </div>
    <footer className="dialog-footer"><Cancel id="publish-help">关闭</Cancel>
      {!requiresExtension && platform && <button id="publish-link" type="button" className="btn btn-primary" disabled={registering} onClick={openPlatform}>打开{platform.name}发布页</button>}
    </footer>
  </Modal>
}

function AccountsDialog({ dialog, setDialog, request, refresh }) {
  const { catalog, platform: platformInfo, when } = useDesk()
  const platforms = catalog.platforms.filter(isBasePlatform)
  const initial = platforms.find(p => p.id === basePlatform(dialog.platform))?.id || platforms[0]?.id || ''
  const [platformId, setPlatformId] = useState(initial)
  const [state, setState] = useState(null)
  const [account, setAccount] = useState('')
  const [selected, setSelected] = useState(() => new Set())
  const [canonical, setCanonical] = useState('')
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
  const [manage, setManage] = useState(false)
  const [editing, setEditing] = useState(null)
  async function updateEnvironment(profile, action) {
    if (pending.current || busy) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await request('/api/browser/profile-preferences', { id: profile.id, name: profile.name,
        revision: profile.revision ?? 0, action, alias: action === 'rename' ? editing.name : undefined })
      if (!result.profiles) throw Error(result.error || '未取得环境列表')
      setProfiles(result.profiles)
      setEditing(null)
    } catch (e) { setError(e.message) }
    finally { pending.current = false; setBusy(false) }
  }
  function switchView(next) {
    setError('')
    setEditing(null)
    setManage(next)
  }

  const pending = useRef(false)
  const mounted = useRef(false)
  const accountsRead = useRef(null)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => { if (!pending.current) setPlatformId(initial) }, [initial])
  const [added, setAdded] = useState('')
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
  const bindings = state?.bindings ?? (state?.accounts ?? []).map(row => row.binding).filter(Boolean)
  const existingNames = new Set(rows.flatMap(row => [row.account, row.canonical]))
  const reusable = [...new Set((state?.accounts ?? []).map(row => row.canonical || row.account)
    .filter(name => name && !existingNames.has(name)))]
  const supported = state?.supportedPlatforms?.includes(platformId)
  const options = selected.size > 0 ? [...selected] : [...groups.keys()]
  const currentCanonical = options.includes(canonical) ? canonical : options[0] ?? ''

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

  async function createProfile(key, account) {
    if (pending.current || flow.current) return
    pending.current = true
    setBusy(true)
    setError('')
    setReading(null)
    try {
      const data = await request('/api/browser/profiles', { platform: platformId, account })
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

  function startLoginAction(action, key, body) {
    if (pending.current || flow.current) return
    setError('')
    const current = { key, body, controller: new AbortController() }
    flow.current = current
    void runLoginAction(current, action)
  }

  async function runLoginAction(current, action) {
    if (!current || flow.current !== current || current.loading) return
    clearTimeout(current.timer)
    if (current.deadline && Date.now() >= current.deadline) return stopWaiting('等待已超时')
    current.loading = true
    const { key, body, controller } = current
    const show = extra => setReading({ key, profileId: body.profileId, result: current.result, ...extra })
    show({ active: true, loading: action, waiting: action === 'complete' })
    try {
      const data = await request('/api/accounts/binding', { ...body, action }, controller.signal)
      if (flow.current !== current) return
      if (action === 'login') {
        if (!data.loginId || data.status !== 'awaiting_login') throw new Error('未取得登录会话')
        current.body = { ...body, loginId: data.loginId }
        current.deadline = Date.now() + 300000
        current.expiry = setTimeout(() => {
          if (flow.current === current) stopWaiting('等待已超时')
        }, 300000)
      }
      current.result = data
      current.loading = false
      if (action !== 'check' && data.status !== 'verified') {
        show({ active: true, waiting: true })
        current.timer = setTimeout(() => runLoginAction(current, 'complete'), 8000)
        return
      }
      if (action === 'complete') {
        if (!data.binding || !data.accounts || !data.catalog) throw new Error('未取得绑定记录')
        clearTimeout(current.expiry)
        accountsRead.current?.abort()
        setState(data.accounts)
        await refresh({ saved: data.catalog })
        if (flow.current !== current) return
      }
      cancelFlow()
      show({})
    } catch (e) {
      if (flow.current !== current) return
      cancelFlow()
      show({ error: e.message })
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
        setAdded(body.action === 'add' ? result.canonical : '')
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
  const close = () => {
    if (pending.current) return
    cancelFlow()
    setDialog(dialog.returnEnqueue ?? null)
  }

  return <Modal id="accounts" titleId="accounts-title" className="dialog-lg" setDialog={close}>
    <form onSubmit={event => { event.preventDefault(); if (!manage && account.trim() && !busy) void write({ action: 'add', platform: platformId, account }) }}>
      <DialogHeader id="accounts" titleId="accounts-title" title="账号管理" closeLabel="关闭账号管理">
        {manage ? <span>{profiles?.length ?? 0} 个登录环境 · {bindings.length} 个已绑定账号</span> :
          <span className="accounts-platform-badge"><Logo id={platformId} small /><span>{platformInfo(platformId)?.name ?? platformId}</span></span>}
      </DialogHeader>
      <div className="dialog-body accounts-body fields" aria-busy={busy}>
        <div className="wide env-nav">
          <Action aria-pressed={!manage} disabled={busy} onClick={() => switchView(false)}>平台账号</Action>
          <Action aria-pressed={manage} disabled={busy} onClick={() => switchView(true)}>环境管理</Action>
          {manage && <Action disabled={busy} onClick={() => { setError(''); setEditing(null); retryProfiles(n => n+1); retryAccounts(n => n+1) }}>刷新环境</Action>}
        </div>
        {manage ? <div className="wide accounts-groups env-list">
          {!profiles && !profilesError && <p role="status">正在读取环境…</p>}
          {profiles?.length === 0 && <p className="accounts-empty">无可用登录环境</p>}
          {profiles?.map(profile => {
            const linked = bindings.filter(b => b.profileId === profile.id)
            const disabled = busy || !state || !!accountsError
            return <section className="accounts-group" key={profile.id} aria-label={`环境 ${profile.id}`}>
              <div className="accounts-group-head"><h3>{profile.alias || profile.name}<small>{profile.id}</small></h3>
                <span>{[profile.preferred && '新增首选',profile.isDefault && 'Ego 默认',profile.archived && '已归档'].filter(Boolean).join(' · ')}</span></div>
              {profile.alias && <small>Ego · {profile.name}</small>}
              {linked.map(b => <div className="env-member" key={b.id}>
                <Logo id={b.platform} small /><span>{platformInfo(b.platform)?.name || b.platform} · {b.account}</span>
                <Action disabled={disabled} onClick={() => {
                  setPlatformId(b.platform); setAccount(''); setSelected(new Set()); setCanonical(''); setAdded(b.account); setReading(null)
                  const key = JSON.stringify([b.platform,b.account])
                  const other = accountEnvironments(profiles.filter(p => p.id !== b.profileId), bindings, b.platform, b.account)
                  setProfileChoices(old => ({ ...old, [key]: other.recommended }))
                  switchView(false)
                }}>迁移账号</Action>
              </div>)}
              {!disabled && !linked.length && <span className="account-profile-id">暂无绑定账号</span>}
              <div className="env-actions">
                {editing?.id === profile.id ? <>
                  <input aria-label="工作台环境名称" maxLength={60} value={editing.name} onChange={e => setEditing({id:profile.id,name:e.target.value})} disabled={busy} />
                  <Action disabled={busy} onClick={() => updateEnvironment(profile,'rename')}>保存名称</Action>
                  <Action disabled={busy} onClick={() => setEditing(null)}>取消</Action>
                </> : profile.archived ? <Action disabled={disabled} onClick={() => updateEnvironment(profile,'restore')}>恢复环境</Action> : <>
                  <Action disabled={disabled} onClick={() => setEditing({id:profile.id,name:profile.alias || profile.name})}>工作台重命名</Action>
                  {!profile.preferred && <Action disabled={disabled} onClick={() => updateEnvironment(profile,'prefer')}>设为新增首选</Action>}
                  {!profile.preferred && !profile.isDefault && !linked.length && <Action disabled={disabled} onClick={() => updateEnvironment(profile,'archive')}>归档闲置环境</Action>}
                </>}
              </div>
            </section>
          })}
        </div> : <div className="wide accounts-toolbar">
          <label className="accounts-platform-field">平台<FilterSelect name="platform" label="平台" choices={platforms.map(item => [item.id, item.name])}
            disabled={saving} menuClassName="account-profile-menu" filter={{ platform: platformId }} setFilter={next => {
              if (pending.current) return
              stopWaiting()
              setPlatformId(next.platform)
              setAccount('')
              setAdded('')
              setSelected(new Set())
              setCanonical('')
              setError('')
            }} /></label>
          {reusable.length > 0 && <label className="accounts-platform-field">复用账号名
            <FilterSelect name="reuse" label="复用账号名" choices={[[ '', '手动输入' ], ...reusable.map(name => [name, name])]}
              disabled={busy} filter={{ reuse: reusable.includes(account) ? account : '' }}
              setFilter={next => setAccount(next.reuse)} menuClassName="account-profile-menu" />
          </label>}
          <label className="accounts-add">目标账号名称
            <span className="accounts-add-row">
              <input autoFocus={dialog.add && Boolean(dialog.platform)} aria-label="目标账号名称" maxLength={128} value={account} disabled={busy}
                onChange={event => setAccount(event.target.value)} />
              <Action className="btn btn-primary" type="submit" disabled={busy || !account.trim()}>添加账号</Action>
            </span>
          </label>
        </div>}
        <FormError message={error} />
        {accountsError && <div className="wide account-load-error"><FormError message={accountsError} />
          <Action disabled={busy} onClick={() => retryAccounts(value => value + 1)}>重试读取账号</Action>
        </div>}
        {profilesError && <div className="wide account-load-error"><FormError message={profilesError} />
          <Action disabled={busy} onClick={() => retryProfiles(value => value + 1)}>重试读取登录环境</Action>
        </div>}
        {!state && !accountsError && <p className="wide accounts-loading" role="status">正在读取账号…</p>}
        {!manage && state && (groups.size === 0 ? <p className="wide empty-state accounts-empty">这个平台还没有账号记录。</p> : <div className="accounts-groups wide">
          {[...groups.values()].sort((a,b) => Number(b.canonical===added)-Number(a.canonical===added)).map(group => {
            const binding = group.binding
            const key = JSON.stringify([platformId, group.canonical])
            const { available, usage, recommended } = accountEnvironments(profiles ?? [], bindings, platformId, group.canonical)
            const profileId = profileChoices[key] ?? binding?.profileId ?? recommended
            const profileAvailable = usage.has(profileId)
            const sharedWith = (usage.get(profileId) ?? []).map(b => `${platformInfo(b.platform)?.name ?? b.platform} · ${b.account}`)
            const body = { platform: platformId, account: group.canonical, profileId, expectedRevision: binding?.revision ?? null }
            const read = reading?.key === key && (!reading.profileId || reading.profileId === profileId) ? reading : null
            const result = read?.result
            const status = { verified: '已核验', awaiting_login: '等待登录', mismatch: '账号不一致', unverified: '未核验' }[result?.status]
            const loading = { login: '正在打开登录窗口…', check: '正在检测登录…', complete: '正在核对绑定…' }[read?.loading]
            return <section className={`accounts-group${binding ? ' is-bound' : ''}`} key={key} aria-label={`目标账号 ${group.canonical}`}>
              <div className="accounts-group-head">
                <h3><Logo id={platformId} small /><span className="accounts-group-title">目标账号 · {group.canonical}</span><small>{group.aliases.length} 个名称</small></h3>
                <span className={`st-chip ${binding ? 'published' : 'pending'}`}><i aria-hidden="true">{binding ? '✓' : '·'}</i>{binding ? '已绑定' : '未绑定'}</span>
              </div>
              <ul className="accounts-aliases">{group.aliases.map(row => <li key={`${row.platform}:${row.account}`}>
                <label className="account-choice">
                  <input type="checkbox" checked={selected.has(row.account)} disabled={busy} onChange={() => toggle(row.account)} />
                  <span>{row.account}</span>
                </label>
                <span className="work-sub">{(row.sources ?? []).join(' · ') || (row.registered ? '手动登记' : '已发现')}</span>
                {row.account !== row.canonical && <Action className="text-button" disabled={busy}
                  onClick={() => write({ action: 'reset', platform: platformId, account: row.account })}>恢复默认</Action>}
              </li>)}</ul>
              <dl className={`account-binding-data${binding?.verifiedAt ? ' has-time' : ''}${binding ? ' is-bound' : ''}`}>
                <div><dt>登录环境</dt><dd>{binding ? `${binding.profileName || '名称未记录'} · ${binding.profileId}` : '未绑定'}</dd></div>
                <div><dt>实读账号</dt><dd>{binding ? binding.displayName || binding.account : '未核验'}</dd></div>
                {binding?.verifiedAt && <div><dt>核验时间</dt><dd><time dateTime={binding.verifiedAt}>{when(binding.verifiedAt)}</time></dd></div>}
              </dl>
              {binding && <details className="account-native-details"><summary>账号资料</summary>
                <dl className="account-binding-data account-native-data"><div><dt>平台账号 ID</dt><dd>{binding.nativeId}</dd></div></dl>
              </details>}
              {supported && <div className="account-binding-actions">
                <div className="account-env-row">
                  <label>登录环境<FilterSelect name="profile" label={`${group.canonical}的登录环境`}
                    choices={[[ '', profiles && !available.length ? '无可用登录环境' : '未选择登录环境' ], ...available.map(profile => {
                      const name = profile.alias || profile.name
                      const duplicate = profiles.some(other => other.id !== profile.id && (other.alias || other.name) === name)
                      return [profile.id, !name || duplicate ? `${name || '未命名登录环境'} · ${profile.id}` : name]
                    })]}
                    disabled={saving || (busy && !read?.waiting) || !available.length} filter={{ profile: profileAvailable ? profileId : '' }}
                    setFilter={next => {
                      stopWaiting()
                      setProfileChoices(current => ({ ...current, [key]: next.profile }))
                    }} menuClassName="account-profile-menu" /></label>
                  <Action className="btn btn-pill" disabled={busy || (!profiles && !profilesError)}
                    onClick={() => createProfile(key, group.canonical)}>创建环境</Action>
                  {profileAvailable && <span className="account-profile-id">环境 ID · <code>{profileId}</code>
                    {sharedWith.length > 0 && `　已绑定 ${sharedWith.join('、')}`}</span>}
                </div>
                <div className="account-action-row">
                  {read?.waiting ? <>
                    <Action className="btn btn-primary" disabled={!!read.loading} onClick={() => runLoginAction(flow.current, 'complete')}>立即核对</Action>
                    <Action className="btn btn-pill" onClick={() => stopWaiting('已停止等待')}>停止等待</Action>
                  </> : <>
                    <Action className="btn btn-primary" disabled={busy || !profileAvailable}
                      onClick={() => startLoginAction('login', key, body)}>{binding ? profileAvailable && profileId !== binding.profileId ? '登录并迁移' : '重新登录' : '登录并绑定'}</Action>
                    <Action className="btn btn-pill" disabled={busy || !profileAvailable}
                      onClick={() => startLoginAction('check', key, body)}>检测登录</Action>
                  </>}
                  <Action className="btn btn-pill" disabled={busy || !profileAvailable}
                    onClick={() => write(body, true)}>
                    {saving ? '处理中…' : binding ? profileAvailable && profileId !== binding.profileId ? '核对并迁移' : '重新核对绑定' : '核对并绑定'}
                  </Action>
                  {binding && <Action className="btn btn-danger-subtle account-unbind-btn" disabled={busy}
                    onClick={() => write({ action: 'unbind', platform: platformId, account: group.canonical, expectedRevision: binding.revision }, true)}>解除绑定</Action>}
                </div>
              </div>}
              {read && <div className="account-login-result" role="status">
                {(loading || read.reason || read.waiting) && <strong>{loading || read.reason || '等待自动核对'}</strong>}
                {result && <dl className="account-binding-data account-result-data">
                  <div><dt>登录状态</dt><dd>{status}{result.pageLabel && ` · ${result.pageLabel}`}</dd></div>
                  <div><dt>实读账号</dt><dd>{result.displayName || '未读取'}</dd></div>
                  {result.checkedAt && <div><dt>检测时间</dt><dd><time dateTime={result.checkedAt}>{when(result.checkedAt)}</time></dd></div>}
                </dl>}
                <FormError message={read.error || (result?.status !== 'verified' && result?.message)} />
              </div>}
            </section>
          })}
        </div>)}
      </div>
      <footer className="dialog-footer accounts-footer">
        {!manage && options.length > 0 && <div className="accounts-merge-group">
          <label className="accounts-merge">统一为
            <FilterSelect name="canonical" label="统一为" choices={options.map(value => [value, value])} disabled={busy} menuClassName="account-profile-menu"
              filter={{ canonical: currentCanonical }} setFilter={next => setCanonical(next.canonical)} />
          </label>
          <Action className={`btn ${selected.size >= 2 ? 'btn-primary' : 'btn-pill'}`} disabled={busy || selected.size < 2 || !currentCanonical}
            onClick={() => write({ action: 'merge', platform: platformId, aliases: [...selected], canonical: currentCanonical })}>合并所选</Action>
        </div>}
        <Cancel id="accounts">{dialog.returnEnqueue ? '返回交接' : '关闭'}</Cancel>
      </footer>
    </form>
  </Modal>
}

export default function Dialogs({ archiveFilter, dialog, setDialog, refresh, reportError, actionError, request, messages, reviewEnabled = true }) {
  const { catalog, workById } = useDesk()
  const [reviewDrafts, setReviewDrafts] = useState({})
  // Help replaces the Radix dialog. Restore the launch choice and its original parent on close.
  const publishOrigin = useRef(null)
  useLayoutEffect(() => {
    if (dialog?.type !== 'help') publishOrigin.current = dialog?.type === 'enqueue' ? dialog : null
  }, [dialog])
  function closePublishHelp() {
    const origin = publishOrigin.current
    if (!origin || origin.workId !== dialog.workId) return setDialog(null)
    setDialog({ ...origin, method: 'manual', platformId: dialog.platformId, scheduledAt: dialog.scheduledAt })
  }
  const props = { dialog, setDialog, refresh, reportError, request }
  const work = catalog && dialog?.workId ? workById(dialog.workId) : null
  const task = dialog?.type === 'model' || dialog?.type === 'retry' ? catalog?.agentTasks?.find(item => item.id === dialog.id) : null
  let content = null
  switch (dialog?.type) {
    case 'detail': content = work && <DetailDialog archiveFilter={archiveFilter} work={work} {...props} actionError={actionError} reviewEnabled={reviewEnabled}
      instructions={reviewDrafts[work.id] ?? ''} setInstructions={value => setReviewDrafts(current => ({ ...current, [work.id]: value }))} />; break
    case 'edition-paths': content = work && <EditionPathDialog work={work} {...props} />; break
    case 'plan': content = !!catalog?.works.length && <PlanDialog {...props} />; break
    case 'work': content = catalog && <WorkDialog {...props} />; break
    case 'enqueue': content = work && <EnqueueDialog key={work.id} work={work} {...props} actionError={actionError} />; break
    case 'handoff': content = work && <HandoffDialog work={work} dialog={dialog} request={request} setDialog={setDialog} />; break
    case 'handoff-bots': content = <HandoffBotDialog request={request} setDialog={setDialog} />; break
    case 'retry':
      content = task && <RetryTaskDialog task={task} {...props} />
      break
    case 'help': content = <PublishHelp {...props} setDialog={closePublishHelp} />; break
    case 'reminders': content = catalog && <MessageCenter {...messages} close={() => setDialog(null)} />; break
    case 'accounts': content = catalog && <AccountsDialog dialog={dialog} setDialog={setDialog} request={request} refresh={refresh} />; break
  }
  const edition = dialog?.edition ?? (dialog?.type === 'enqueue' && dialog.parent?.type === 'detail' && dialog.platformId ? editionForPlatform(dialog.platformId) : undefined)
  if (content && work && (dialog.type === 'handoff' || (edition && dialog.type === 'enqueue'))) {
    const platforms = workPlatforms(work, catalog.platforms).filter(({ id }) => !edition || editionForPlatform(id) === edition)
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
  if (dialog?.type === 'detail') return content
  return content ? <React.Fragment key={JSON.stringify([dialog.type, dialog.workId, dialog.platformId, dialog.platform, dialog.id])}>{content}</React.Fragment> : null
}
