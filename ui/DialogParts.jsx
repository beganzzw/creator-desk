import React, { useLayoutEffect, useRef, useState } from 'react'

export function Modal({ id, titleId, className, setDialog, children, ...attributes }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const element = ref.current
    element.showModal()
    return () => { if (element.open) element.close() }
  }, [])
  return <dialog {...attributes} id={id} ref={ref} className={className} aria-labelledby={titleId}
    onClose={event => { if (!event.currentTarget.open) setDialog(null) }}>
    {children}
  </dialog>
}

export function DialogHeader({ id, titleId, title, subtitleId, children, closeLabel = '关闭窗口' }) {
  return <header className="dialog-header">
    <div><h2 id={titleId}>{title}</h2><small id={subtitleId}>{children}</small></div>
    <button type="button" className="close-button" data-close={id} aria-label={closeLabel}>×</button>
  </header>
}

export function Cancel({ id, children = '取消' }) {
  return <button type="button" className="btn btn-pill" data-close={id}>{children}</button>
}

export function FormError({ id, message }) {
  return <p id={id} className="form-error wide" role="alert" hidden={!message}>{message}</p>
}

// Refresh after every successful write, even if the user has since opened another dialog.
export function useDialogSave({ refresh, announce, setDialog }) {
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
      const { message, next = null, catalog } = await write()
      try {
        await refresh({ saved: catalog })
      } catch (reason) {
        if (mounted.current) setDialog(null)
        announce(`${message}。同步失败：${reason.message}`)
        return
      }
      if (mounted.current) setDialog(next)
      announce(message)
    } catch (reason) {
      if (mounted.current) setError(reason.message)
      else announce(reason.message)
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
