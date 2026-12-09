import { useCallback, useEffect, useRef, useState } from 'react'

const endpoint = '/api/sticker-sync'
const statuses = new Set(['idle', 'running', 'awaiting_login', 'done', 'failed'])

export default function useStickerSync(request, refreshCatalog) {
  const [job, setJob] = useState(null)
  const [pending, setPending] = useState(false)
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')
  const snapshot = useRef(null)
  const active = useRef(null)
  const timer = useRef(null)

  const sync = useCallback(async function update(action, ids) {
    if (active.current) {
      if (!action || active.current.action) return
      active.current.controller.abort()
    }
    clearTimeout(timer.current)
    const controller = new AbortController()
    active.current = { controller, action }
    if (action) {
      setPending(true)
      setActionError('')
    }
    try {
      const body = action === 'acknowledge' ? { action, ids } : action ? { action } : undefined
      const next = await request(endpoint, body, AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      if (controller.signal.aborted) return
      if (!statuses.has(next.status)) throw new Error('工作台返回了无法识别的同步状态。')
      const previous = snapshot.current
      snapshot.current = next
      setJob(next)
      setReadError('')
      if (previous && (next.lastCheckedAt !== previous.lastCheckedAt ||
        (previous.status === 'running' && ['failed', 'done'].includes(next.status)))) void refreshCatalog({ quiet: true })
    } catch (error) {
      if (!controller.signal.aborted) {
        if (action) setActionError(error.message)
        else setReadError(error.message)
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = null
        if (action) setPending(false)
        if (!document.hidden) timer.current = setTimeout(() => update(), snapshot.current?.status === 'running' ? 2000 : 30000)
      }
    }
  }, [request, refreshCatalog])

  useEffect(() => {
    const readVisible = () => {
      if (!document.hidden) void sync()
      else clearTimeout(timer.current)
    }
    readVisible()
    window.addEventListener('focus', readVisible)
    document.addEventListener('visibilitychange', readVisible)
    return () => {
      clearTimeout(timer.current)
      active.current?.controller.abort()
      active.current = null
      window.removeEventListener('focus', readVisible)
      document.removeEventListener('visibilitychange', readVisible)
    }
  }, [sync])

  return { job, pending, readError, actionError, run: sync, reload: () => sync() }
}
