import { useEffect, useRef, useState } from 'react'

const root = '/api/storage/'

// A new request supersedes the previous read, including any scheduled poll.
export function useStorageRead(request, path, revision, shouldPoll) {
  const [result, setResult] = useState({})
  useEffect(() => {
    if (!path) { setResult({}); return }
    const controller = new AbortController()
    let timer
    async function read() {
      try {
        const data = await request(root + path, undefined, controller.signal)
        if (controller.signal.aborted) return
        setResult({ path, revision, data })
        if (shouldPoll?.(data)) timer = setTimeout(read, 1000)
      } catch (error) {
        if (controller.signal.aborted) return
        setResult(last => ({ path, revision, data: last.path === path ? last.data : null, error: error.message }))
        if (shouldPoll && error.status !== 404) timer = setTimeout(read, 3500)
      }
    }
    read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [request, path, revision, shouldPoll])
  return result.path === path ? { ...result, loading: result.revision !== revision } : { loading: true }
}

const scanning = data => data.scan?.status === 'running'
const running = job => job.status === 'running'

export default function useStorage(request, refreshCatalog) {
  const [revision, update] = useState(0)
  const refresh = () => update(value => value + 1)
  const [target, setTarget] = useState(null)
  const [historyOpen, toggleHistory] = useState(false)
  const setHistoryOpen = open => {
    toggleHistory(open)
    if (open) refresh()
  }
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState('')
  const lock = useRef(false)
  const projects = useStorageRead(request, 'projects', revision, scanning)
  const history = useStorageRead(request, historyOpen ? 'history' : '', revision)
  const task = useStorageRead(request, target && `jobs/${encodeURIComponent(target.id)}`, 0, running)
  const job = task.data ?? target?.initial
  const active = target && (!job || running(job))
  const scan = projects.data?.scan
  const busy = Boolean(pending || active || projects.loading || projects.error || scan?.status === 'running')

  useEffect(() => {
    const current = projects.data?.job
    if (current && !projects.loading && running(current)) {
      setTarget(previous => previous?.id === current.id ? previous : { id: current.id, initial: current })
    }
  }, [projects.data, projects.loading])

  useEffect(() => {
    if (job?.kind !== 'cleanup' || running(job)) return
    refresh()
    if (job.items.some(item => item.category === 'purge')) void refreshCatalog()
  }, [job, refreshCatalog])

  async function submit(action, body) {
    if (lock.current) return
    lock.current = true
    setPending(action)
    setError('')
    try {
      const result = await request(root + action, body)
      if (action === 'cancel') {
        setCancelling(body.id)
        if (body.id === scan?.id) refresh()
      } else {
        setCancelling('')
        setHistoryOpen(false)
        if (action === 'scan' || action === 'cancel-duplicate-quality') {
          setTarget(null)
          refresh()
        } else {
          setTarget({ id: result.jobId, localPreview: action === 'preview', category: body.category, projectId: body.projectIds?.[0] })
        }
      }
    } catch (reason) {
      setError(reason.message)
      // A lost response can mean a job already started. Never resend a plan.
      if (action === 'cleanup' || action === 'cancel') setTarget(null)
      refresh()
    } finally {
      lock.current = false
      setPending('')
    }
  }

  return { projects, history, historyOpen, setHistoryOpen, scan, job, target, active, busy, pending,
    error, taskError: target && task.error, cancelling, submit, refresh, dismiss: () => setTarget(null) }
}
