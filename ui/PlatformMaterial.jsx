import React, { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Action, FormError, SelectControl } from './FormControls'
import { contentKind } from '../content-key.mjs'
import { collectWorkCopySources, resolveLocalCopy, videoAssets } from '../publish-material.mjs'
import { titleLength, titleLimit } from '../chrome-extension/title-limits.js'

export const isImageSet = channel => channel?.contentType === 'image_set'

// Older catalogs stored native WeChat images on the original platform key.
export const materialKind = (work, id) => id === 'wechat' && !work.channels.wechat__image_set && isImageSet(work.channels[id])
  ? 'image_set' : contentKind(id)
export const nonVideo = (work, id) => materialKind(work, id) !== 'video'
export const hasNonVideo = work => Object.keys(work.channels).some(id => nonVideo(work, id))

export function hasDedicatedCopy(work, id) {
  const channel = work?.channels?.[id]
  const selected = work?.platformMaterials?.[id]
  if (selected?.paths?.copy) return Boolean(selected.copyText)
  if (!channel || channel.reusedFrom || channel.assetErrors?.length) return false
  const kind = materialKind(work, id)
  if (kind === 'video') return Boolean(channel.copyFile || channel.copyText?.trim() || channel.body?.trim())
  return channel.contentType === kind && Boolean(channel.materialKey)
}

// The extension captures data-launch before React handles the click.
export function publishAction(work, id) {
  return { 'data-enqueue-work': work.id, 'data-method': 'manual', 'data-channel': id, 'aria-haspopup': 'dialog' }
}

const ordered = images => Array.isArray(images) ? images.filter(Boolean).sort((a, b) => a.order - b.order) : []

const fileNames = { video: '成片', cover: '封面', copy: '文案' }

export function materialError(work, id) {
  const channel = work.channels[id]
  if (channel?.assetErrors?.length) return channel.assetErrors.join(' ')
  const kind = materialKind(work, id)
  if (kind === 'video') {
    if (channel?.contentType && channel.contentType !== 'video' && id !== 'stickers') return '视频渠道的素材类型不一致。'
    const selected = work.platformMaterials?.[id]
    for (const [key, name] of Object.entries(fileNames)) {
      if (selected?.paths?.[key] && !selected[key]?.href) return `${name}文件无效，请重新选择。`
    }
    if (id !== 'stickers' && hasNonVideo(work) && !videoAssets(work, id).video?.href) return '缺少视频素材。'
    return ''
  }
  if (channel?.contentType === kind) {
    if (kind === 'image_set' || channel.images?.length) {
      const images = ordered(channel.images)
      if (!images.length || images.length !== channel.images.length) return '缺少原图。'
      const invalid = images.find((image, index) => !image.href || image.order !== index + 1)
      if (invalid) return `原图文件或编号异常：${invalid.name || invalid.order}`
    }
    const type = kind === 'article' ? '文章' : '图片'
    if (!channel.title?.trim() || !channel.body?.trim()) return `缺少${type}标题或正文。`
    if (!channel.materialKey?.trim()) return `缺少${type}素材指纹。`
    return ''
  }
  return collectWorkCopySources(work, kind).length ? '' : '缺少对应类型的素材。'
}

function ImageStrip({ children, count, error, label }) {
  const list = useRef(null)
  const drag = useRef(null)
  const [edges, setEdges] = useState({ start:true, end:false })
  function sync() {
    const el = list.current
    const start = el.scrollLeft <= 1, end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
    setEdges(old => old.start === start && old.end === end ? old : { start, end })
  }
  useEffect(() => {
    const observer = new ResizeObserver(sync)
    observer.observe(list.current)
    return () => observer.disconnect()
  }, [count])
  function step(direction) {
    const el = list.current
    const stride = el.children[1].offsetLeft - el.children[0].offsetLeft
    const distance = Math.max(1, Math.floor(el.clientWidth / stride)) * stride
    el.scrollBy({ left:direction * distance })
  }
  function move(e) {
    const state = drag.current
    if (!state || state.id !== e.pointerId || !(e.buttons & 1)) return
    const delta = state.x - e.clientX
    if (!state.moved && Math.abs(delta) < 6) return
    if (!state.moved) {
      e.currentTarget.setPointerCapture(e.pointerId)
      e.currentTarget.dataset.dragging = 'true'
      state.moved = true
    }
    e.currentTarget.scrollLeft = state.left + delta
  }
  return <>
    <div className="strip-heading"><strong>{label} · {count} 张</strong>
      {count > 3 && <div className="hero-pager" role="group" aria-label="图片翻页">
        <Action aria-label="上一组图片" disabled={edges.start} onClick={() => step(-1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg></Action>
        <Action aria-label="下一组图片" disabled={edges.end} onClick={() => step(1)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg></Action>
      </div>}
    </div>
    {error}
    <ol className="image-originals image-strip" ref={list} onScroll={sync}
      onPointerDown={e => { drag.current = e.pointerType === 'mouse' && e.button === 0 ? { id:e.pointerId, x:e.clientX, left:e.currentTarget.scrollLeft } : null }}
      onPointerMove={move} onLostPointerCapture={e => { delete e.currentTarget.dataset.dragging }}
      onDragStart={e => e.preventDefault()}
      onClickCapture={e => { if (drag.current?.moved && e.detail) e.preventDefault() }}
      onKeyDown={e => {
        if (!['ArrowLeft','ArrowRight'].includes(e.key)) return
        const item = e.target.closest('li')
        const next = e.key === 'ArrowLeft' ? item?.previousElementSibling : item?.nextElementSibling
        e.preventDefault()
        next?.querySelector('a')?.focus()
      }}>{children}</ol>
  </>
}

export function ImageSet({ images, title, body, error, strip = false, label = '纯图片', header = null, editor = null }) {
  const items = ordered(images)
  const warning = error && <div role="alert" className="form-error">{error}</div>
  const slides = items.map(({ order, href, name, width, height }, index) =>
      <li key={`${order}-${index}`} value={order}>{href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`查看第 ${order} 张原图 ${name || ''}`}>
        <img src={href} alt={name || `第 ${order} 张`} width={width} height={height} decoding="async" />
        <span>{order}</span>
      </a>}</li>)
  return <section className="platform-material wide" aria-label={`${label}素材`}>
    {header}
    {strip ? <ImageStrip label={label} count={items.length} error={warning}>{slides}</ImageStrip> : <>
      <strong>{label} · {items.length} 张</strong>{warning}
      <ol className="image-originals">{slides}</ol>
      {editor || <><strong>{title}</strong><div className="platform-body">{body}</div></>}
    </>}
  </section>
}

export function ArticleBody({ body, images }) {
  const assets = new Map(ordered(images).map(image => [image.name, image]))
  function illustration({ src, alt }) {
    let path
    try { path = decodeURIComponent(src || '') } catch { return alt || null }
    // Match the relative references accepted by the article scanner. Never load a Markdown URL directly.
    const match = path.match(/^(?:\.\/)?(?:(?:图片|插图|原图)\/)?([^./\\:][^/\\:]*\.(?:png|jpe?g|webp))$/i)
    const image = match && assets.get(match[1])
    if (!image?.href) return alt || null
    return <img src={image.href} alt={alt || image.name} width={image.width} height={image.height} decoding="async" />
  }
  return <div className="platform-body">
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
      img: illustration,
      a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    }}>{body ?? ''}</Markdown>
  </div>
}

export function PlatformMaterial({ work, id, strip, label, platformName, editable = false, liveDraft = null, request, refresh, onDraftChange, onDirtyChange }) {
  const channel = work.channels[id]
  const error = materialError(work, id)
  const kind = materialKind(work, id)
  const local = resolveLocalCopy(work, id, platformName)
  const hasLive = Boolean(liveDraft?.materials && liveDraft?.materialKey)
  const copySource = hasLive && liveDraft.copySource ? liveDraft.copySource : local.copySource
  const copySources = hasLive && Array.isArray(liveDraft.copySources) ? liveDraft.copySources : local.copySources
  const adapted = hasLive ? Boolean(liveDraft.adapted) : local.adapted
  const title = hasLive ? (liveDraft.materials.title ?? '') : (local.materials.title ?? '')
  const body = hasLive ? (liveDraft.materials.body ?? '') : (local.materials.body ?? '')
  const topics = hasLive ? (liveDraft.materials.topics ?? '') : (local.materials.topics ?? '')
  const images = hasLive && liveDraft.images?.length ? liveDraft.images : (local.images ?? [])
  const cover = (hasLive ? liveDraft.channel?.cover : null) ?? local.cover ?? null
  const summary = (hasLive ? liveDraft.channel?.summary : '') ?? local.summary ?? ''
  const materialKey = hasLive ? liveDraft.materialKey : local.materialKey

  const [editing, setEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState(title)
  const [draftBody, setDraftBody] = useState(body)
  const [draftTopics, setDraftTopics] = useState(topics)
  const [saving, setSaving] = useState(false)
  const [editError, setEditError] = useState('')

  useEffect(() => {
    setDraftTitle(title)
    setDraftBody(body)
    setDraftTopics(topics)
    setEditError('')
  }, [id, title, body, topics, copySource.platform, copySource.mode])

  const dirty = editing && (draftTitle !== title || draftBody !== body || (kind === 'video' && draftTopics !== topics))
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => () => { onDirtyChange?.(false) }, [onDirtyChange])

  const limit = titleLimit(id)
  const effectiveTitle = editing ? draftTitle : title
  const len = titleLength(effectiveTitle)
  const over = len > (limit || 256)
  const hasOwn = copySources.some(item => item.dedicated)
  const currentSourceValue = copySource.mode === 'fallback' ? '__none__' : (copySource.platform || (hasOwn ? id : ''))
  const sourceChoices = [
    ...copySources.filter(item => item.dedicated).map(item => [item.id, '本平台专属文案']),
    ...copySources.filter(item => !item.dedicated).map(item => [item.id, item.label]),
    ...(kind === 'video' ? [['__none__', '仅作品标题']] : []),
  ]
  const onlyMissingSection = Boolean(hasLive && liveDraft.materialError?.includes('缺少唯一可用的') && liveDraft.copySources?.length && !channel?.assetErrors?.length)
  const canEdit = Boolean(editable && id !== 'stickers' && request && hasLive && (!liveDraft.blocked || onlyMissingSection))
  const showReset = canEdit && !onlyMissingSection && (adapted || (hasOwn && copySource.mode !== 'dedicated') || (copySource.mode === 'fallback' && copySources.length > 0))

  async function savePatch(patch, closeAfter = false) {
    if (!canEdit || saving) return
    setSaving(true)
    setEditError('')
    try {
      const result = await request('/api/publish-copy', {
        workId: work.id, platform: id, materialKey: liveDraft.materialKey, ...patch,
      })
      if (result?.draft) onDraftChange?.(result.draft)
      if (closeAfter) setEditing(false)
      if (refresh) await refresh()
    } catch (reason) {
      setEditError(reason.message)
    } finally {
      setSaving(false)
    }
  }

  function switchSource(nextSource) {
    if (nextSource === currentSourceValue) return
    void savePatch({ sourcePlatform: nextSource }, true)
  }

  function submitEdit() {
    if (!dirty || saving || over) return
    if (kind !== 'video' && !draftBody.trim()) {
      setEditError('图文或文章正文不能为空。')
      return
    }
    void savePatch({
      title: draftTitle.trim(),
      body: draftBody,
      ...(kind === 'video' ? { topics: draftTopics } : {}),
    }, true)
  }

  const badgeTone = copySource.mode === 'dedicated' ? 'is-dedicated' : copySource.mode === 'reused' ? 'is-reused' : 'is-fallback'
  const badgeText = copySource.mode === 'dedicated' ? '本平台专属文案'
    : copySource.mode === 'reused' ? `复用自 · ${copySource.label}`
    : '仅作品标题'

  const copyBar = editable && !strip && id !== 'stickers' ? <div className="copy-source-bar">
    <div className="copy-source-badges">
      <span className={`copy-badge ${badgeTone}`}>{badgeText}</span>
      {adapted && <span className="copy-badge is-adapted">已微调</span>}
      {limit ? <span className={`copy-count${over ? ' is-over' : ''}`}>{len}/{limit} 字{over ? ' · 超限' : ''}</span> : null}
    </div>
    <div className="copy-source-controls">
      {canEdit && sourceChoices.length > 1 && <SelectControl
        label="文案来源"
        className="copy-source-select"
        menuClassName="account-profile-menu"
        choices={sourceChoices}
        value={currentSourceValue}
        disabled={saving}
        onValueChange={switchSource}
      />}
      {canEdit && !onlyMissingSection && <Action className="btn btn-soft btn-sm copy-action-btn" disabled={saving}
        onClick={() => {
          if (editing) { setDraftTitle(title); setDraftBody(body); setDraftTopics(topics); setEditError('') }
          setEditing(!editing)
        }}>{editing ? '取消编辑' : '编辑文案'}</Action>}
      {showReset && <Action className="text-button copy-reset-btn" disabled={saving}
        onClick={() => void savePatch({ reset: true }, true)}>恢复原稿</Action>}
    </div>
    {editError && !editing && <FormError message={editError} />}
  </div> : (!editable && !strip && copySource.mode === 'reused' ? <div className="copy-source-badges">
    <span className="copy-badge is-reused">复用自 · {copySource.label}</span>
    {adapted && <span className="copy-badge is-adapted">已微调</span>}
  </div> : null)

  const copyEditor = editable && editing ? <div className="copy-editor-box" aria-label="编辑当前渠道文案">
    <label className="copy-editor-field">
      <span className="copy-editor-head">
        <span>发布标题</span>
        <span className={`copy-count${over ? ' is-over' : ''}`}>{limit ? `${len} / ${limit} 字${over ? ' · 超限' : ''}` : `${len} 字`}</span>
      </span>
      <input type="text" value={draftTitle} disabled={saving} aria-invalid={over}
        onChange={event => { setDraftTitle(event.target.value); setEditError('') }} />
    </label>
    <label className="copy-editor-field">
      <span>正文</span>
      <textarea rows={kind === 'article' ? 8 : 4} value={draftBody} disabled={saving}
        onChange={event => { setDraftBody(event.target.value); setEditError('') }} />
    </label>
    {kind === 'video' && <label className="copy-editor-field">
      <span>话题 / 标签</span>
      <input type="text" value={draftTopics} maxLength={1000} disabled={saving}
        onChange={event => { setDraftTopics(event.target.value); setEditError('') }} />
    </label>}
    <FormError message={editError} />
    <div className="copy-editor-actions">
      <button type="button" className="btn btn-primary btn-sm"
        disabled={saving || !dirty || over || (kind !== 'video' && !draftBody.trim())}
        onClick={submitEdit}>{saving ? '保存中…' : '保存修改'}</button>
      <button type="button" className="btn btn-pill btn-sm" disabled={saving}
        onClick={() => { setDraftTitle(title); setDraftBody(body); setDraftTopics(topics); setEditError(''); setEditing(false) }}>取消</button>
    </div>
  </div> : null

  if (kind === 'image_set') {
    return <ImageSet images={images} title={title} body={body} error={error} strip={strip}
      label={label ?? (id === 'wechat' || id === 'wechat__image_set' ? '纯图片' : '多图片')}
      header={copyBar} editor={copyEditor} />
  }
  if (kind === 'article') {
    return <section className="platform-material article-material wide" aria-label="文章素材">
      {copyBar}
      {error && <div role="alert" className="form-error">{error}</div>}
      <strong>{label ?? '文章'}{title && ` · ${title}`}</strong>
      {!strip && (copyEditor || <>
        {cover?.href && <img className="article-cover" src={cover.href} alt="文章封面" />}
        {summary && <div className="work-sub">{summary}</div>}
        <ArticleBody body={body} images={images} />
      </>)}
    </section>
  }
  if (error) return <p className="form-error wide" role="alert">{error}</p>
  const { video, covers } = videoAssets(work, id)
  const videoCover = covers[0]
  const configured = work.platformMaterials?.[id]
  const copyIssue = !hasLive && configured?.paths?.copy && !configured.copyText && !work.copyOverrides?.[id]?.sourcePlatform
  return <section className="platform-material wide" aria-label="视频素材">
    {copyBar}
    {hasLive && liveDraft.materialError && <FormError message={liveDraft.materialError} />}
    {video?.href ? <video aria-label="成片预览" controls playsInline preload="none" src={video.href} poster={videoCover?.href} /> : <span>暂无视频</span>}
    {copyIssue ? <FormError message={`文案缺少唯一可用的${platformName(id)}章节。`} /> : copyEditor || <div className="video-caption">
      <strong>{title}</strong>
      {body && <div className="platform-body">{body}</div>}
      {topics && <div className="platform-topics">{topics}</div>}
    </div>}
  </section>
}
