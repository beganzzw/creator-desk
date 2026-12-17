import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Action, SelectControl } from './FormControls'
import { stickerCheckedTime } from './shared'

const endpoint = '/api/publication-sync'

// Keep an active sync running when the user switches views.
export function usePublicationSync(active, request, refresh) {
  const [state, setState] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const current = useRef(null)
  const needsRefresh = useRef(false)
  const observed = useRef(null)

  const run = useCallback(async body => {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    const { signal } = controller
    setPending(true)
    setError('')
    if (body?.platform) needsRefresh.current = true
    try {
      while (!signal.aborted) {
        const result = await request(endpoint, body, signal)
        if (signal.aborted) return
        if (body?.automatic !== undefined && !Array.isArray(result?.platforms)) {
          body = undefined
          continue
        }
        if (result.last && observed.current && result.last.at !== observed.current && result.last.changed) needsRefresh.current = true
        if (result.last) observed.current = result.last.at
        setState(result)
        if (!result.running) {
          if (needsRefresh.current) {
            needsRefresh.current = false
            await refresh()
          }
          break
        }
        needsRefresh.current = true
        body = undefined
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
    } catch (e) {
      const reason = body?.platform ? '启动同步失败' : body ? '保存自动核对设置失败' : '读取同步状态失败'
      if (!signal.aborted) setError(`${reason}：${e.message}`)
    } finally {
      if (current.current === controller) {
        current.current = null
        setPending(false)
      }
    }
  }, [request, refresh])

  useEffect(() => () => {
    current.current?.abort()
    current.current = null
  }, [])
  useEffect(() => {
    if (!active) return
    void run()
    const timer=setInterval(()=>{if(!document.hidden && !document.querySelector('[role="dialog"]')) void run()},30000)
    return ()=>clearInterval(timer)
  }, [active, run])
  return { state, pending, error, run }
}

export function PublicationSync({ sync, preserveEditingFocus }) {
  const { state, pending, error, run } = sync
  const { platforms = [], last, running } = state ?? {}
  const [selection, select] = useState('all')
  const platform = platforms.some(item => item.id === selection) ? selection : 'all'
  return <section className="publication-sync" aria-label="同步发布状态">
    <div className="publication-sync-actions">
      <SelectControl label="同步平台" choices={[[ 'all', '全部可核对平台' ], ...platforms.map(item => [item.id, item.name])]}
        value={platform} onValueChange={select} disabled={pending || !platforms.length} />
      <Action className="btn btn-pill" disabled={pending || (!error && !platforms.length)} onMouseDown={preserveEditingFocus}
        onClick={() => run(error ? undefined : { platform })}>
        {error ? '重新读取同步状态' : pending && running ? '正在同步发布状态…' : '同步发布状态'}
      </Action>
      <label className="publication-sync-auto">
        <input type="checkbox" role="switch" checked={state?.automatic === true} disabled={pending || !state || Boolean(error)}
          onChange={event => run({ automatic: event.target.checked })} />
        自动核对预约和审核中的作品
      </label>
    </div>
    <div className="publication-sync-result" role="status">
      {last && <>
        <div>最近同步 {stickerCheckedTime(last.at) || last.at} · 核对 {last.checked} 条 · 变更 {last.changed} 条</div>

      </>}
      {!last && state && !running && !error && '暂无同步记录'}
      {state && !platforms.length && !running && <div>暂无可核对平台</div>}
    </div>
    {error && <div className="form-error" role="alert">{error}</div>}
    {!!last?.issues?.length && <ul className="publication-sync-issues" aria-label="冲突与失败原因">
      {last.issues.map((issue, index) => <li key={index}>{issue}</li>)}
    </ul>}
  </section>
}
