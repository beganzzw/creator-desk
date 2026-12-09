import React, { useLayoutEffect, useRef, useState } from 'react'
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

export function DialogHeader({ id, titleId, title, subtitleId, children, closeLabel = '关闭窗口' }) {
  return <header className="dialog-header">
    <div><Dialog.Title id={titleId}>{title}</Dialog.Title>{children && <small id={subtitleId}>{children}</small>}</div>
    <Dialog.Close className="close-button" data-close={id} aria-label={closeLabel}>×</Dialog.Close>
  </header>
}

export function Cancel({ id, children = '取消' }) {
  return <Dialog.Close className="btn btn-pill" data-close={id}>{children}</Dialog.Close>
}

export function FormError({ id, message }) {
  return <p id={id} className="form-error wide" role="alert" hidden={!message}>{message}</p>
}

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
  const available = catalog.platforms.filter(({ id }) => !publishBlocked.has(work.channels[id]?.status))
  return [...available.filter(({ id }) => work.channels[id]), ...available.filter(({ id }) => !work.channels[id])]
}
