import React, { useLayoutEffect, useRef, useState } from 'react'
import { basePlatform } from '../content-key.mjs'
import { materialError } from './PlatformMaterial'
import { workPlatforms } from './shared'
import * as Dialog from '@radix-ui/react-dialog'

export function Modal({ id, titleId, className = '', setDialog, children, ...attributes }) {
  // The body portal keeps document capture (extension) and React bubbling (Workbench).
  return <Dialog.Root open onOpenChange={open => { if (!open) setDialog(null) }}>
    <Dialog.Portal>
      <Dialog.Overlay className="business-dialog-overlay" />
      <Dialog.Content {...attributes} id={id} className={`business-dialog ${className}`} aria-labelledby={titleId} aria-modal="true"
        onInteractOutside={event => event.preventDefault()}>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function DialogHeader({ id, titleId, title, titleLabel, thumbnail, eyebrow, subtitleId, children, closeLabel = '关闭窗口' }) {
  return <header className="dialog-header">
    {thumbnail && <img className="dialog-thumbnail detail-thumb" src={thumbnail} alt="" decoding="async" />}
    <div>{eyebrow}<Dialog.Title id={titleId} aria-label={titleLabel}>{title}</Dialog.Title>{children && <small id={subtitleId}>{children}</small>}</div>
    <Dialog.Close className="close-button" data-close={id} aria-label={closeLabel}>×</Dialog.Close>
  </header>
}

export function Cancel({ id, children = '取消' }) {
  return <Dialog.Close className="btn btn-pill" data-close={id}>{children}</Dialog.Close>
}

export { FormError } from './FormControls'

// Refresh after every successful write, even if the user has since opened another dialog.
export function useDialogSave({ refresh, reportError, setDialog }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  async function save(write) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const { next = null, catalog } = await write()
      try {
        await refresh({ saved: catalog })
      } catch (reason) {
        if (mounted.current) setDialog(null)
        reportError(`已保存，但同步失败：${reason.message}`)
        return
      }
      if (mounted.current) setDialog(next)
    } catch (reason) {
      if (mounted.current) setError(reason.message)
      else reportError(reason.message)
    } finally {
      pending.current = false
      if (mounted.current) setBusy(false)
    }
  }
  return { error, setError, busy, save }
}

export function publishPlatforms(work, { catalog, publishBlocked }) {
  const available = workPlatforms(work, catalog.platforms).filter(({ id }) => !publishBlocked.has(work.channels[id]?.status))
  const rank = ({ id }) => {
    const ch = work.channels[id]
    if (ch?.status === 'prepared' && !ch.reusedFrom) return 0
    if (ch && !ch.reusedFrom) return 1
    if (ch) return 2
    return 3
  }
  return [...available].sort((a, b) => rank(a) - rank(b))
}

export function defaultChannelForBase(work, baseId, { catalog, publishBlocked }) {
  if (!work || work.deliveryStage === 'review' || baseId === 'stickers') return null
  const candidates = publishPlatforms(work, { catalog, publishBlocked })
    .filter(({ id }) => basePlatform(id) === baseId && !materialError(work, id))
  return candidates[0]?.id ?? null
}
