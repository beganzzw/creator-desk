import React, { useEffect, useRef, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Action } from './FormControls'
import { editionForPlatform } from '../work-editions.mjs'
import { contentKind } from '../content-key.mjs'
import { publishMaterial } from '../publish-material.mjs'

export const isImageSet = channel => channel?.contentType === 'image_set'

// Older catalogs stored native WeChat images on the original platform key.
export const materialKind = (work, id) => id === 'wechat' && !work.channels.wechat__image_set && isImageSet(work.channels[id])
  ? 'image_set' : contentKind(id)
export const nonVideo = (work, id) => materialKind(work, id) !== 'video'
export const hasNonVideo = work => Object.keys(work.channels).some(id => nonVideo(work, id))

// The extension captures data-launch before React handles the click.
export function publishAction(work, id) {
  return { 'data-enqueue-work': work.id, 'data-method': 'manual', 'data-channel': id, 'aria-haspopup': 'dialog' }
}

const ordered = images => Array.isArray(images) ? images.filter(Boolean).sort((a, b) => a.order - b.order) : []

function platformVideo(work, id) {
  const config = work.editions?.[editionForPlatform(id)]
  return work.channels[id]?.video ?? config?.video ?? (!config?.paths?.video && work.video)
}

export function materialError(work, id) {
  const channel = work.channels[id]
  if (channel?.assetErrors?.length) return channel.assetErrors.join(' ')
  const kind = materialKind(work, id)
  if (kind === 'video') {
    if (channel?.contentType && channel.contentType !== 'video' && id !== 'stickers') return '视频渠道的素材类型不一致。'
    if (id !== 'stickers' && hasNonVideo(work) && !platformVideo(work, id)?.href) return '缺少视频素材。'
    return ''
  }
  if (channel?.contentType !== kind) return '缺少对应类型的素材。'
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

export function ImageSet({ images, title, body, error, strip = false, label = '纯图片' }) {
  const items = ordered(images)
  const warning = error && <div role="alert" className="form-error">{error}</div>
  const slides = items.map(({ order, href, name, width, height }, index) =>
      <li key={`${order}-${index}`} value={order}>{href && <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`查看第 ${order} 张原图 ${name || ''}`}>
        <img src={href} alt={name || `第 ${order} 张`} width={width} height={height} decoding="async" />
        <span>{order}</span>
      </a>}</li>)
  return <section className="platform-material wide" aria-label={`${label}素材`}>
    {strip ? <ImageStrip label={label} count={items.length} error={warning}>{slides}</ImageStrip> : <>
      <strong>{label} · {items.length} 张</strong>{warning}
      <ol className="image-originals">{slides}</ol>
      <strong>{title}</strong><div className="platform-body">{body}</div>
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

export function PlatformMaterial({ work, id, strip, label }) {
  const channel = work.channels[id]
  const error = materialError(work, id)
  const kind = materialKind(work, id)
  if (kind === 'image_set') return <ImageSet {...channel} label={label ?? (id === 'wechat' || id === 'wechat__image_set' ? '纯图片' : '多图片')} error={error} strip={strip} />
  if (kind === 'article') return <section className="platform-material article-material wide" aria-label="文章素材">
    {error && <div role="alert" className="form-error">{error}</div>}
    <strong>{label ?? '文章'}{channel?.title && ` · ${channel.title}`}</strong>
    {!strip && <>
      {channel?.cover?.href && <img className="article-cover" src={channel.cover.href} alt="文章封面" />}
      {channel?.summary && <div className="work-sub">{channel.summary}</div>}
      <ArticleBody body={channel?.body} images={channel?.images} />
    </>}
  </section>
  if (error) return <p className="form-error wide" role="alert">{error}</p>
  const config = work.editions?.[editionForPlatform(id)]
  const video = platformVideo(work, id)
  const cover = channel?.cover ?? config?.cover ?? (!config?.paths?.cover && (work.cover ?? work.covers?.[0]))
  const copy = publishMaterial(work, channel)
  return <section className="platform-material wide" aria-label="视频素材">
    {video?.href ? <><strong>视频</strong><video controls playsInline preload="none" src={video.href} poster={cover?.href} /></> : <span>暂无视频</span>}
    <strong>{channel?.title || copy.title}</strong><div className="platform-body">{copy.body}</div>
  </section>
}
