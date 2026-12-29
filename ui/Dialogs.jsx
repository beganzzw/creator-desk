import { AccountsDialog } from './AccountsDialog'
import { MessageCenter } from './MessageCenter'
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { basePlatform } from '../content-key.mjs'
import { AdvancedBots, channelProgress, ChannelStates, ChannelTimes, CatalogContext, Cover, workPlatforms, Logo, StatusChip, StickerListingLink, WorkProgressTag, useDesk } from './shared'
import { videoAssets } from '../publish-material.mjs'
import { nonVideo, materialError, PlatformMaterial, publishAction } from './PlatformMaterial'
import * as Tabs from '@radix-ui/react-tabs'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { DetailIcon, useWorkSnapshots, WorkData, WorkComments, WorkAnalysis } from './WorkReviewBot'
import CreativeDrafts from './CreativeDrafts'
import { archiveMatches } from './work-archive.mjs'
import { WorkSessions } from './WorkSessions'
import { Cancel, DialogHeader, FormError, Modal, publishPlatforms, useDialogSave } from './DialogParts'
import { Action } from './ViewParts'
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
  const config = work.platformMaterials?.[id]
  const [copyError, setCopyError] = useState('')
  async function copyWritten(event) {
    // The delegated copy handler resolves platform video drafts.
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

function MaterialPathDialog({ work, dialog: { platformId }, ...props }) {
  const { platform } = useDesk()
  const name = platform(platformId)?.name ?? platformId
  const currentPaths = Object.fromEntries(Object.keys(assetFields).map(key => [key, work.platformMaterials?.[platformId]?.paths?.[key] ?? '']))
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
        const catalog = await props.request('/api/work-materials', { workId: work.id, platform: platformId, paths, expectedPaths: initial })
        return { catalog }
      } catch (error) {
        if (error.status === 409) await props.refresh()
        throw error
      }
    })
  }
  return <Modal id="material-paths" titleId="material-paths-title" className="dialog-md" setDialog={dismiss}>
    <form onSubmit={submit}>
      <DialogHeader id="material-paths" titleId="material-paths-title" title={`${name}素材`}>{work.title}</DialogHeader>
      <div className="dialog-body fields">
        <h3 className="wide path-heading">工作区相对路径</h3>
        {Object.entries(assetFields).map(([key, label]) => <div className="wide material-path-field" key={key}>
          <div><label htmlFor={`material-path-${key}`}>{label}{key === 'copy' && '文件'}</label>
            {paths[key] ? <button type="button" className="text-button" disabled={busy} aria-label={`${label}恢复默认`}
              onClick={() => setPaths({ ...paths, [key]: '' })}>恢复默认</button> : <span>默认</span>}
          </div>
          <textarea id={`material-path-${key}`} name={key} rows={1} value={paths[key]} spellCheck={false} autoComplete="off" disabled={busy}
            onChange={event => setPaths({ ...paths, [key]: event.target.value })} />
        </div>)}
        {changedElsewhere && <div className="wide material-conflict" role="status"><p>{name}的素材路径已在其他位置更改。</p>
          <button className="text-button" type="button" onClick={() => {
            setPaths(currentPaths)
            setInitial(currentPaths)
            setError('')
          }}>放弃草稿，载入最新路径</button>
        </div>}
        <FormError message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="material-paths" />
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

function MaterialFiles({ work, id, request }) {
  const config = work.platformMaterials?.[id]
  const channel = work.channels[id] ?? {}
  const { video, covers } = videoAssets(work, id)
  const explicitCopy = channel.copyFile || channel.copyText || channel.body
  const sharedCopy = !explicitCopy && work.copy?.href && Object.values(work.channels).some(item => item.copyFile?.href === work.copy.href)
  const files = { video: [video], cover: covers, copy: [channel.copyFile ?? (!explicitCopy && work.copy)] }
  return <dl className="material-files">{Object.entries(assetFields).map(([key, label]) => {
    const path = config?.paths?.[key]
    const links = files[key].filter(asset => asset?.href)
    const dedicated = key === 'copy' ? explicitCopy : channel[key]
    return <div key={key}><dt>{label}</dt><dd>
      {path ? config[key] ? <a className="asset-link" href={config[key].href} target="_blank" rel="noopener noreferrer">{path.split(/[/\\]/).at(-1)}</a>
        : <span className="form-error">{path}（文件不可用）</span>
      : key === 'copy' && sharedCopy ? <InheritedCopy work={work} id={id} request={request} />
      : links.length ? <><span>{dedicated ? '平台专用' : '共用'}</span> <AssetLinks assets={links} /></>
      : key === 'copy' && explicitCopy ? '平台文案记录' : '暂无素材'}
    </dd></div>
  })}
  {channel.assets?.length > 0 && <div><dt>配套素材</dt><dd><AssetLinks assets={channel.assets} /></dd></div>}
  </dl>
}

function MaterialPanel({ work, entries, current, onChange, configure, request }) {
  const { platform, platformShortNames } = useDesk()
  if (!current) return null
  const { id, channel } = current
  const written = nonVideo(work, id)
  const canConfigure = !written && id !== 'stickers'
  const platformName = key => platform(key)?.name ?? key
  return <section className="dialog-section work-materials" aria-labelledby="work-materials-title">
    <div className="dialog-section-head"><h3 id="work-materials-title">平台素材</h3>
      {canConfigure && <button type="button" className="text-button" onClick={configure}>设置素材路径</button>}
    </div>
    {entries.length > 1 && <fieldset className="material-picker" aria-label="平台素材">
      {entries.map(({ id: key }) => {
        const mixed = entries.some(e => e.id !== key && basePlatform(e.id) === basePlatform(key))
        const label = nonVideo(work, key) ? platformName(key) : (platformShortNames[key] ?? platformName(key)) + (mixed ? ' · 视频' : '')
        const override = work.platformMaterials?.[key]
        return <label key={key}>
          <input type="radio" name="material-platform" value={key} checked={id === key} onChange={() => onChange(key)} />
          <Logo id={key} small />{label}
          {override && <span className="material-mark">已设置</span>}
        </label>
      })}
    </fieldset>}
    {id === 'stickers' && <div className="assets"><AssetLinks assets={[work.cover, ...(channel.assets ?? [])]} /></div>}
    {!written && id !== 'stickers' && <MaterialFiles work={work} id={id} request={request} />}
    {id !== 'stickers' && <PlatformMaterial key={id} work={work} id={id} platformName={platformName} />}
    {written && channel.copyFile && <AssetLinks assets={[channel.copyFile]} />}
  </section>
}

const detailTabs = [['info', '作品'], ['records', '发布'], ['data', '数据']]

function workName(title) {
  return title.replace(/^\d{4}-\d\d-\d\d_(?=.)/, '')
}

function WorkSwitcher({ list, index, onSelect, step }) {
  const { episodeLabel } = useDesk()
  const selected = useRef(null)
  useLayoutEffect(() => {
    const item = selected.current
    if (!item) return
    const listPane = item.parentElement
    if (listPane.contains(document.activeElement)) item.focus({ preventScroll: true })
    const reveal = () => {
      const box = item.getBoundingClientRect(), pane = listPane.getBoundingClientRect()
      if (box.top < pane.top || box.bottom > pane.bottom) item.scrollIntoView({ block: 'center' })
    }
    reveal()
    const resize = new ResizeObserver(reveal)
    resize.observe(listPane)
    return () => resize.disconnect()
  }, [index, list[index]?.id])

  function option(item) {
    return <>
      <Cover work={item} className="switch-thumbnail" />
      <span><b>{workName(item.title)}</b>
        <small>{[item.series, item.episode && episodeLabel(item.episode)].filter(Boolean).join(' · ')}</small>
      </span>
    </>
  }
  return <nav className="work-switcher" aria-label="切换作品">
    <div className="work-switch-head">
      <strong>切换作品</strong>
      <Menu.Root>
        <Menu.Trigger className="switch-trigger"><DetailIcon name="list" />切换作品</Menu.Trigger>
        <Menu.Portal>
          <Menu.Content className="switch-menu" align="start" sideOffset={4} collisionPadding={12} aria-label="切换作品"
            onOpenAutoFocus={event => {
              const active = event.currentTarget.querySelector('[aria-current]')
              if (!active) return
              event.preventDefault()
              active.focus({ preventScroll: true })
              requestAnimationFrame(() => active.scrollIntoView({ block: 'center' }))
            }}>
            {list.map((item, i) => <Menu.Item key={item.id} className="work-switch-item" textValue={item.title}
              aria-current={i === index ? 'true' : undefined} onSelect={() => onSelect(item)}>{option(item)}</Menu.Item>)}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      <div className="hero-pager" role="group" aria-label="作品翻页">
        <Action aria-label="上一篇作品" onClick={() => step(-1)}><DetailIcon name="left" /></Action>
        <span>{index + 1} / {list.length}</span>
        <Action aria-label="下一篇作品" onClick={() => step(1)}><DetailIcon name="right" /></Action>
      </div>
    </div>
    <div className="work-switch-list">
      {list.map((item, i) => <Action key={item.id} className="work-switch-item" ref={i === index ? selected : null}
        aria-current={i === index ? 'true' : undefined} onClick={() => onSelect(item)}>{option(item)}</Action>)}
    </div>
  </nav>
}

function DetailDialog(props) {
  const { dialog, work, setDialog, archiveFilter } = props
  const desk = useDesk()
  const section = dialog.tab || (dialog.reportId ? 'review' : 'info')
  const tab = ['comments', 'review', 'data'].includes(section) ? 'data' : section === 'records' ? 'records' : 'info'
  const list = React.useMemo(() => !archiveFilter ? [] : work.channels.stickers
    ? desk.catalog.works : archiveMatches(desk, archiveFilter), [desk, archiveFilter, work])
  const index = list.findIndex(item => item.id === work.id)
  function choose(item) {
    if (item.id !== work.id) setDialog({ type: 'detail', workId: item.id, tab })
  }
  function step(offset) {
    choose(list[(index + offset + list.length) % list.length])
  }
  function onKeyDown(event) {
    if (list.length < 2 || index < 0 || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
    // Radix menus bubble through their portal. Tabs, editors, media and image strips own their arrow keys.
    const target = event.target
    if (!event.currentTarget.contains(target) || target.isContentEditable ||
        target.closest('input, textarea, select, video, audio, [role="tablist"], [role="combobox"], [role="slider"], .image-strip, .snapshot-history')) return
    event.preventDefault()
    if (target.closest('#detail-content')) event.currentTarget.focus({ preventScroll: true })
    step(event.key === 'ArrowLeft' ? -1 : 1)
  }
  const switchable = index >= 0 && list.length > 1
  return <Modal id="detail" titleId="detail-title" data-work-id={work.id} setDialog={setDialog}
    className={switchable ? 'work-split' : ''} onKeyDown={onKeyDown}>
    <DetailContent key={work.id} {...props} tab={tab} section={section} />
    {switchable && <WorkSwitcher list={list} index={index} onSelect={choose} step={step} />}
  </Modal>
}

function WorkHeading({ work, platformId }) {
  const { episodeLabel } = useDesk()
  const channel = work.channels[platformId]
  const cover = !platformId || platformId === 'stickers' ? work.cover : nonVideo(work, platformId)
    ? channel?.cover ?? channel?.covers?.[0] ?? channel?.images?.[0] ?? work.cover
    : videoAssets(work, platformId).covers[0]
  const name = workName(work.title)
  const publishedTitle = channel?.platformTitle || channel?.title
  const subtitle = publishedTitle && publishedTitle !== name && publishedTitle !== work.title ? publishedTitle : ''
  const heading = subtitle && name.endsWith('｜' + subtitle) ? name.slice(0, -subtitle.length - 1) : name
  const eyebrow = <div className="detail-eyebrow">
    <span>{work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''}</span>
    {name !== work.title && <time>{work.title.slice(0, 10)}</time>}
  </div>
  return <DialogHeader id="detail" titleId="detail-title" title={heading} titleLabel={work.title} thumbnail={cover?.href}
    eyebrow={eyebrow} closeLabel="关闭作品详情">{subtitle}</DialogHeader>
}

function DetailContent({ work, dialog, setDialog, actionError, request, refresh, reviewEnabled, instructions, setInstructions, tab, section }) {
  const advanced = React.useContext(AdvancedBots)
  const select = next => setDialog({ ...dialog, tab: next, reportId: undefined, draftId: undefined })
  const toggle = (id, label, controls) => <Action className="btn btn-soft btn-sm" aria-expanded={section === id} aria-controls={controls}
    onClick={() => select(section === id ? tab : id)}>{label}</Action>
  const desk = useDesk()
  const { distributionEntries, catalog } = desk
  const data = useWorkSnapshots(work, dialog.platformId, tab === 'data')
  const feedback = usePublishFeedback()
  const all = distributionEntries(work)
  const compatible = workPlatforms(work, catalog.platforms)
  const entries = [...all]
  for (const { id } of compatible) {
    if (id !== 'stickers' && !nonVideo(work, id) && !entries.some(entry => entry.id === id)) {
      entries.push({ id, channel: work.channels[id] ?? {} })
    }
  }
  const allAvailable = publishPlatforms(work, desk)
  const sessionsOpen = section === 'creation'
  const current = entries.find(item => item.id === dialog.platformId)
    ?? entries.find(({ id }) => nonVideo(work, id)) ?? entries[0]
  const platformId = current?.id ?? compatible[0]?.id
  const album = platformId === 'stickers'
  const showPrimaryPublish = !album && work.deliveryStage !== 'review' && allAvailable.length > 0
  const publishId = allAvailable.find(item => item.id === platformId)?.id
    ?? allAvailable.find(item => work.channels[item.id]?.status === 'prepared')?.id
    ?? allAvailable[0]?.id
  const recordPlatformId = platformId ?? allAvailable[0]?.id
  return <div id="detail-content">
      <WorkHeading work={work} platformId={tab === 'data' ? data.selected : tab === 'info' ? platformId : dialog.platformId} />
      <Tabs.Root className="dialog-body work-tabs" activationMode="manual" value={tab} onValueChange={select}>
        <div className="detail-toolbar">
          <Tabs.List className="work-tab-list" aria-label="作品详情">
            {detailTabs.map(([id, label]) => <Tabs.Trigger key={id} value={id}>{album && id === 'records' ? '上架' : label}</Tabs.Trigger>)}
          </Tabs.List>
          {tab === 'data' && <div className="detail-tools">
            {!album && toggle('comments', <><DetailIcon name="comment" />评论</>, 'work-comments')}
            {toggle('review', <><DetailIcon name="spark" />AI 复盘</>, 'work-analysis')}
          </div>}
        </div>
      <Tabs.Content value="info">
        <div className="detail-meta-col">
          <div>{album ? <>专辑状态 <StatusChip status={current.channel.status} /></> : <>发布进度 <WorkProgressTag work={work} /></>}</div>
          {work.source && <div className="assets">作品来源 <AssetLinks assets={[work.source]} /></div>}
          <div className="row-actions">
            {toggle('creation', 'AI 创作', 'work-sessions')}
            {toggle('drafts', 'AI 草稿', 'work-drafts')}
            {showPrimaryPublish && <button type="button" className="btn btn-soft btn-sm" {...publishAction(work, publishId)}>选择平台发布</button>}
            {advanced && <Action className="btn btn-soft btn-sm" data-handoff-work={work.id} aria-haspopup="dialog">交接给 Bot</Action>}
            <Action className="btn btn-soft btn-sm" data-storage-work={work.id}>存储管理</Action>
            {platformId && <button type="button" className="btn btn-pill btn-sm" data-edit={work.id} data-default-platform={platformId}>{album ? '登记专辑状态' : '添加平台记录'}</button>}
          </div>
          {(actionError || feedback) && <p className="publish-feedback" role="status" aria-live="polite">{actionError || feedback}</p>}
        </div>
      <div id="work-sessions" hidden={!sessionsOpen}>
        {sessionsOpen && <WorkSessions key={work.id} workId={work.id} />}
      </div>
      <div id="work-drafts" hidden={section !== 'drafts'}>
        {section === 'drafts' && <CreativeDrafts initialId={dialog.draftId} key={dialog.draftId} workId={work.id} request={request} />}
      </div>
      <MaterialPanel work={work} entries={entries} current={current} request={request}
        onChange={id => setDialog({ ...dialog, platformId: id })}
        configure={() => setDialog({ type: 'material-paths', workId: work.id, platformId })} />
      </Tabs.Content>
      <Tabs.Content value="records">
      {!album && <div className="row-actions detail-records-bar">
        {showPrimaryPublish && <button type="button" className="btn btn-primary btn-sm" {...publishAction(work)}>选择平台发布</button>}
        {recordPlatformId && <Action className="btn btn-pill btn-sm" data-edit={work.id} data-default-platform={recordPlatformId}>添加平台记录</Action>}
      </div>}
      {(actionError || feedback) && <p className="publish-feedback" role="status">{actionError || feedback}</p>}
      {all.length ? <div className="detail-table-wrap"><table className="detail-table">
        <thead><tr><th>平台</th><th>状态</th><th>账号与时间</th><th>操作与回执</th></tr></thead>
        <tbody>{all.map(entry => <DetailRow key={entry.id} {...entry} />)}</tbody>
      </table></div> : <p className="section-empty">尚未发布到任何平台</p>}
      </Tabs.Content>
      <Tabs.Content value="data">
        <div id="work-analysis" hidden={section !== 'review'}>
          {section === 'review' && <WorkAnalysis work={work} reportId={dialog.reportId} request={request} refresh={refresh} enabled={reviewEnabled}
            instructions={instructions} setInstructions={setInstructions} />}
        </div>
        <div id="work-comments" hidden={section !== 'comments'}>
          {section === 'comments' && <WorkComments work={work} request={request} />}
        </div>
        <WorkData work={work} data={data} request={request} refresh={refresh} />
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
    case 'material-paths': content = work && <MaterialPathDialog work={work} {...props} />; break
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
  if (content && work && dialog.type === 'handoff') {
    const platforms = workPlatforms(work, catalog.platforms)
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
