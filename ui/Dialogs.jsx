import React, { useEffect, useLayoutEffect, useState } from 'react'
import { Logo, StatusChip, WorkProgressTag, useDesk } from './shared'
import { Cancel, DialogHeader, Modal, publishPlatforms } from './DialogParts'
import { EnqueueDialog, ModelDialog } from './AgentDialogs'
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
  const { platform, snapshotFor, formatMetric, when, shortDate, publishBlocked } = useDesk()
  const snap = snapshotFor(work.id, id)
  const metrics = Object.entries(snap?.metrics ?? {}).filter(([, value]) => value != null).slice(0, 3)
  const time = channel.publishedAt ? when(channel.publishedAt) : channel.scheduledAt ? `计划 ${when(channel.scheduledAt)}` : ''
  const link = webLink(channel.url)
  const assets = [...(channel.evidence ?? []).slice(0, 2), channel.copyFile].filter(asset => asset?.href)
  return <tr>
    <td><div className="plat-cell"><Logo id={id} small /><span>{platform(id)?.name ?? id}</span></div></td>
    <td><StatusChip status={channel.status} /></td>
    <td><div>{[channel.account, time].filter(Boolean).join(' · ') || '—'}</div>{channel.note && <div className="work-sub">{channel.note}</div>}</td>
    <td><div>{metrics.map(([name, value]) => `${name.replace(/人数|数|次数/, '')} ${formatMetric(name, value)}`).join(' · ') || '—'}</div>
      {snap?.capturedAt && <div className="work-sub">采集 {shortDate(snap.capturedAt)}</div>}
    </td>
    <td><div className="row-actions">
      {!publishBlocked.has(channel.status) && <button type="button" className="text-button launch-btn" data-launch={work.id} data-channel={id}>发布</button>}
      {channel.copyText && <button type="button" className="text-button" data-copy={id} data-copy-work={work.id}>复制文案</button>}
      <button type="button" className="text-button" data-edit={work.id} data-channel={id}>登记</button>
    </div>
    {(link || assets.length > 0) && <div className="detail-snap-list">
      {link && <a className="asset-link" href={link} target="_blank" rel="noopener noreferrer">公开页 ↗</a>}
      <AssetLinks assets={assets} />
    </div>}</td>
  </tr>
}

function DetailDialog({ work, setDialog, actionError }) {
  const desk = useDesk()
  const { channelEntries, portraitCover, episodeLabel, videoTime, publishBlocked } = desk
  const feedback = usePublishFeedback()
  const entries = channelEntries(work)
  const hasReady = entries.some(({ channel }) => !publishBlocked.has(channel.status))
  const showPrimaryPublish = hasReady || !entries.length
  const hasOtherPlatforms = publishPlatforms(work, desk).length > 0
  const thumb = portraitCover(work)
  return <Modal id="detail" titleId="detail-title" data-work-id={work.id} setDialog={setDialog}>
    <div id="detail-content">
      <DialogHeader id="detail" titleId="detail-title" title={work.title} closeLabel="关闭作品详情">
        {work.series}{work.episode ? ` · ${episodeLabel(work.episode)}` : ''} <WorkProgressTag work={work} />
      </DialogHeader>
      <div className="dialog-body"><div className="detail-hero">
        {thumb ? <img className="detail-thumb" src={thumb.href} alt="" decoding="async" /> : <div className="detail-thumb placeholder" aria-hidden="true">{work.episode ? episodeLabel(work.episode) : work.series}</div>}
        <div className="detail-meta-col">
          {Boolean(work.videoUpdatedAt) && <div>{videoTime(work)}</div>}
          <div className="assets"><AssetLinks assets={[work.source, work.video, work.cover, ...(work.covers ?? []), work.copy]} /></div>
          <div className="row-actions">
            {showPrimaryPublish ? <>
              <button type="button" className="btn btn-primary btn-sm" data-choose-publish={work.id}>选择平台发布</button>
              <button type="button" className="btn btn-soft btn-sm" data-agent-pick={work.id}>交给 Agent 填好</button>
            </> : hasOtherPlatforms && <button type="button" className="btn btn-pill btn-sm" data-agent-pick={work.id}>分发到其他平台</button>}
            <button type="button" className="btn btn-pill btn-sm" data-edit={work.id}>添加平台记录</button>
          </div>
          <p className="publish-feedback" role="status" aria-live="polite">{actionError || feedback}</p>
        </div>
      </div>
      {entries.length ? <div className="detail-table-wrap"><table className="detail-table">
        <thead><tr><th>平台</th><th>状态</th><th>账号与时间</th><th>已归档数据</th><th>操作</th></tr></thead>
        <tbody>{entries.map(({ id, channel }) => <DetailRow key={id} work={work} id={id} channel={channel} />)}</tbody>
      </table></div> : <p className="empty-state">这件作品还没有关联平台。</p>}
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

export default function Dialogs({ dialog, setDialog, refresh, reportError, actionError, request }) {
  const { catalog, workById } = useDesk()
  const props = { dialog, setDialog, refresh, reportError, request }
  const work = catalog && dialog?.workId ? workById(dialog.workId) : null
  const task = dialog?.type === 'model' && catalog?.agentTasks?.find(item => item.id === dialog.id)
  let content = null
  switch (dialog?.type) {
    case 'detail': content = work && <DetailDialog work={work} setDialog={setDialog} actionError={actionError} />; break
    case 'plan': content = !!catalog?.works.length && <PlanDialog {...props} />; break
    case 'work': content = catalog && <WorkDialog {...props} />; break
    case 'enqueue': content = work && <EnqueueDialog work={work} {...props} />; break
    case 'model':
      if (task && (task.status === 'awaiting_login' || (task.status === 'queued' && task.autoStart !== true))) {
        content = <ModelDialog task={task} {...props} />
      }
      break
    case 'publish': content = work && <PublishTarget work={work} setDialog={setDialog} />; break
    case 'help': content = <PublishHelp {...props} />; break
  }
  const unavailable = Boolean(dialog && catalog && !content)
  useLayoutEffect(() => { if (unavailable) setDialog(null) }, [unavailable, setDialog])
  return content ? <React.Fragment key={JSON.stringify([dialog.type, dialog.workId, dialog.platformId, dialog.id])}>{content}</React.Fragment> : null
}
