import React, { useRef, useState } from 'react'
import { FormError } from './DialogParts'
import { Action } from './ViewParts'

const checkLabels = { passed: '通过', failed: '未通过', unverified: '未验证' }
const text = value => typeof value === 'string' ? value : ''

export function isQualityReport(report) {
  return report?.type === 'media-quality' && report.version === 1
}

function mediaKind(asset) {
  if (!['video', 'cover'].includes(asset?.role)) return ''
  const mime = text(asset?.mimeType || asset?.mime || asset?.contentType)
  const path = text(asset?.path || asset?.name || asset?.title).split(/[?#]/)[0]
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv|avi)$/i.test(path) || asset?.role === 'video') return 'video'
  if (mime.startsWith('audio/') || /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(path) || asset?.role === 'audio') return 'audio'
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(path) || asset?.role === 'cover') return 'image'
  return ''
}

function mediaTime(value) {
  const seconds = Math.floor(value)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export default function QualityReport({ handoff }) {
  const media = useRef(new Map())
  const pendingSeek = useRef(null)
  const [errors, setErrors] = useState({})
  const report = handoff.report
  if (!isQualityReport(report)) return null

  // Keep the packet's original indices: checks refer to this immutable asset list.
  const assets = Array.isArray(handoff.packet?.assets) ? handoff.packet.assets : []
  const checks = (Array.isArray(report.checks) ? report.checks : []).filter(item => item && typeof item === 'object')
  const issues = (Array.isArray(report.issues) ? report.issues : []).filter(item => item && typeof item === 'object')
  const counts = { passed: 0, failed: 0, unverified: 0 }
  const checkStatus = value => Object.hasOwn(checkLabels, value) ? value : 'unverified'
  for (const check of checks) counts[checkStatus(check.status)] += 1
  const attention = checks.filter(check => checkStatus(check.status) !== 'passed')
  const passed = checks.filter(check => checkStatus(check.status) === 'passed')

  const validIndex = index => Number.isInteger(index) && index >= 0 && index < assets.length
  const assetName = index => `素材 ${index + 1} · ${text(assets[index]?.title) || text(assets[index]?.name) || '未命名素材'}`
  const assetUrl = index => `/api/agent/handoffs/${encodeURIComponent(handoff.id)}/assets/${encodeURIComponent(index)}`
  const setError = (index, message) => setErrors(current => ({ ...current, [index]: message }))

  function startPlayback(index, time) {
    const player = media.current.get(index)
    if (!player) return
    try {
      if (Number.isFinite(player.duration) && time > player.duration) {
        setError(index, '片段时间超出素材时长。')
        return
      }
      player.currentTime = time
      const playing = player.play()
      playing?.catch(error => {
        if (error.name !== 'AbortError') setError(index, `无法播放片段。${error.message}`)
      })
    } catch (error) { setError(index, `无法播放片段。${error.message}`) }
  }

  function playIssue(index, time) {
    const player = media.current.get(index)
    if (!player) return
    setError(index, '')
    pendingSeek.current = null
    player.scrollIntoView({ block: 'nearest' })
    player.focus({ preventScroll: true })
    if (player.readyState >= 1) startPlayback(index, time)
    else {
      pendingSeek.current = { index, time }
      player.load()
    }
  }

  function metadataReady(index) {
    if (pendingSeek.current?.index !== index) return
    const { time } = pendingSeek.current
    pendingSeek.current = null
    startPlayback(index, time)
  }

  async function previewError(index) {
    if (pendingSeek.current?.index === index) pendingSeek.current = null
    setError(index, '无法读取素材预览。')
    try {
      const response = await fetch(assetUrl(index), { cache: 'no-store', headers: { Range: 'bytes=0-0' } })
      if (!response.ok) {
        const data = await response.json()
        if (text(data.error)) setError(index, data.error)
      } else await response.body?.cancel()
    } catch { /* Keep the preview error when the endpoint is unreachable. */ }
  }

  function assetReference(index) {
    if (index === undefined) return null
    return <span className="work-sub">{validIndex(index) ? assetName(index) : '素材引用无效'}</span>
  }

  function checkRow(check, index) {
    const status = checkStatus(check.status)
    return <li key={`${text(check.id)}-${index}`}>
      <div className="handoff-quality-heading">
        <strong>{text(check.label)}</strong>
        <span className={`handoff-quality-status ${status}`}>{checkLabels[status]}</span>
        {assetReference(check.assetIndex)}
      </div>
      {text(check.detail) && <p>{check.detail}</p>}
    </li>
  }

  return <section className="handoff-quality" aria-label="素材质检报告">
    <div className="handoff-quality-heading">
      <h4>素材质检报告</h4>
      <div className="handoff-quality-counts" aria-label="检查结果统计">
        {Object.entries(counts).map(([status, count]) => <span key={status} className={`handoff-quality-status ${count ? status : ''}`}>{checkLabels[status]} {count}</span>)}
      </div>
    </div>
    {text(report.summary) && <p className="handoff-quality-summary">{report.summary}</p>}
    <section className="handoff-quality-section" aria-label="问题列表">
      <h5>问题（{issues.length}）</h5>
      {issues.length === 0 ? <p className="work-sub">未记录问题</p> : <ul className="handoff-quality-list">
        {issues.map((issue, index) => {
          const severity = issue.severity === 'error' ? 'error' : 'warning'
          const kind = validIndex(issue.assetIndex) && mediaKind(assets[issue.assetIndex])
          const timed = typeof issue.time === 'number' && Number.isFinite(issue.time) && issue.time >= 0
          return <li key={`${text(issue.id)}-${index}`} className={`handoff-quality-issue ${severity}`}>
            <div className="handoff-quality-heading">
              <span className={`handoff-quality-status ${severity}`}>{severity === 'error' ? '错误' : '警告'}</span>
              {assetReference(issue.assetIndex)}
              {timed && <span className="work-sub">{mediaTime(issue.time)}</span>}
            </div>
            <p>{text(issue.message)}</p>
            {timed && (kind === 'video' || kind === 'audio') && <Action onClick={() => playIssue(issue.assetIndex, issue.time)}>播放片段</Action>}
          </li>
        })}
      </ul>}
    </section>
    {attention.length > 0 && <section className="handoff-quality-section" aria-label="需处理或人工核对">
      <h5>需处理或人工核对（{attention.length}）</h5>
      <ul className="handoff-quality-list">{attention.map(checkRow)}</ul>
    </section>}
    {passed.length > 0 && <details className="handoff-quality-section" aria-label="已通过的检查项">
      <summary>已通过的检查项（{passed.length}）</summary>
      <ul className="handoff-quality-list">{passed.map(checkRow)}</ul>
    </details>}
    <section className="handoff-quality-section" aria-label="交接素材">
      <h5>交接素材（{assets.length}）</h5>
      {assets.length === 0 ? <p className="work-sub">无交接素材</p> : <div className="handoff-quality-assets">
        {assets.map((asset, index) => {
          const kind = mediaKind(asset)
          const src = assetUrl(index)
          const label = assetName(index)
          const player = {
            src, controls: true, preload: 'metadata', 'aria-label': label,
            ref: node => { if (node) media.current.set(index, node); else media.current.delete(index) },
            onLoadedMetadata: () => metadataReady(index), onError: () => previewError(index),
          }
          return <figure key={index}>
            <figcaption>{label}{text(asset?.scope) && <span className="work-sub"> · {asset.scope}</span>}</figcaption>
            {kind === 'video' ? <video {...player} playsInline /> : kind === 'audio' ? <audio {...player} /> :
              kind === 'image' ? <img src={src} alt={label} loading="lazy" onError={() => previewError(index)} /> : null}
            <FormError message={errors[index]} />
          </figure>
        })}
      </div>}
    </section>
  </section>
}
