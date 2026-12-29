import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Modal, DialogHeader } from './DialogParts'
import { Action, SelectControl } from './FormControls'
import { Logo, stickerCheckedTime } from './shared'

const labels = { violation: '违规', limited: '限制推荐', removed: '下架', private: '仅自己可见', deleted: '已删除' }
const categories = { all: '全部', abnormal: '异常', failed: '待核实' }
const Monitor = createContext(null)
const abnormal = item => Boolean(item.observedAt && item.flags?.length)
const flagText = flags => flags.map(flag => labels[flag] ?? flag).join('、')

function matches(item, status) {
  switch (status) {
    case 'all': return true
    case 'abnormal': return abnormal(item)
    case 'normal': return item.observedAt && !item.error && !abnormal(item)
    case 'unknown': return !item.observedAt && !item.error
    case 'failed': return Boolean(item.error)
    default: return abnormal(item) && item.flags.includes(status)
  }
}

export function WorkMonitorProvider({ active, request, children }) {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const current = useRef(null)
  const run = useCallback(async body => {
    if (current.current) {
      if (!body || current.current.post) return
      current.current.controller.abort()
    }
    const controller = new AbortController()
    current.current = { controller, post: Boolean(body) }
    if (body) setSaving(true)
    try {
      const result = await request('/api/work-monitor', body, controller.signal)
      if (controller.signal.aborted) return
      setState(result)
      setError('')
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message)
    } finally {
      if (current.current?.controller === controller) {
        current.current = null
        setSaving(false)
      }
    }
  }, [request])
  useEffect(() => () => {
    current.current?.controller.abort()
    current.current = null
  }, [])
  useEffect(() => { if (active) void run() }, [active, run])
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => { if (!document.hidden) void run() }, state?.running ? 2000 : 30000)
    return () => clearInterval(timer)
  }, [active, run, state?.running])
  const byWork = useMemo(() => {
    const map = new Map()
    for (const item of state?.items ?? []) {
      if (!abnormal(item)) continue
      if (!map.has(item.workId)) map.set(item.workId, new Set())
      for (const flag of item.flags) map.get(item.workId).add(flag)
    }
    return map
  }, [state])
  return <Monitor.Provider value={{ state, error, saving, run, byWork }}>{children}</Monitor.Provider>
}

export function WorkAlerts({ workId }) {
  const flags = useContext(Monitor)?.byWork.get(workId)
  return flags ? <div className="work-monitor-alert">小红书 · {flagText([...flags])}</div> : null
}

function MonitorRow({ item }) {
  const tone = abnormal(item) ? 'red' : item.error ? 'amber' : item.observedAt ? 'green' : 'gray'
  const status = abnormal(item) ? flagText(item.flags) : item.error ? '待核实' : item.observedAt ? '未见异常' : '未检测'
  return <details className="wm-row">
    <summary>
      <span className="wm-title">{item.title || item.workId}</span>
      <span className="wm-status" data-tone={tone}>{item.error && abnormal(item) && '上次'}{status}</span>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
      {item.error && <span className="wm-error">{item.error}</span>}
    </summary>
    <div className="wm-info">
      {item.id && <div>笔记 ID <span>{item.id}</span></div>}
      {item.checkedAt && <div>最近检测 <time>{stickerCheckedTime(item.checkedAt)}</time></div>}
      {item.observedAt && stickerCheckedTime(item.observedAt) !== stickerCheckedTime(item.checkedAt) && <div>最近观测 <time>{stickerCheckedTime(item.observedAt)}</time></div>}
      {item.evidence && <div>平台标记 <span>{item.evidence}</span></div>}
      {!!item.history?.length && <section aria-label="状态变化">
        <strong>状态变化</strong>
        {item.history.map(({ at, flags, evidence }, index) => <div key={at + index}>
          <time>{stickerCheckedTime(at)}</time>
          <span>{flags?.length ? flagText(flags) : '未见异常'}{evidence && evidence !== item.evidence && evidence !== flagText(flags || []) && ' · ' + evidence}</span>
        </div>)}
      </section>}
    </div>
  </details>
}

export function WorkMonitor() {
  const monitor = useContext(Monitor)
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState('all')
  const [type, setType] = useState('all')
  const [account, setAccount] = useState('')
  const trigger = useRef(null)
  if (!monitor) return null
  const { state, saving, error, run } = monitor
  const items = state?.items ?? []
  const busy = saving || state?.running
  const accounts = [...new Set(items.map(item => item.account).filter(Boolean))]
  const selected = accounts.includes(account) ? account : ''
  const scoped = selected ? items.filter(item => item.account === selected) : items
  const attention = items.filter(abnormal).length
  const pending = items.filter(item=>item.error).length
  const types = status === 'all' ? {all:'所有状态', normal:'未见异常', unknown:'未检测', ...labels} : {all:'所有类型', ...labels}
  const rank = item => abnormal(item) ? 0 : item.error ? 1 : !item.observedAt ? 2 : 3
  const visible = scoped.filter(item=>matches(item,status) && matches(item,type)).sort((a,b)=>rank(a)-rank(b))
  const choose = key => { setStatus(key); setType('all') }
  const failure = error || (!/^\d+ 件作品未能核实状态$/.test(state?.error) ? state?.error : '')
  return <>
    <button ref={trigger} type="button" className="wm-entry" aria-haspopup="dialog" onClick={()=>{
      choose('all'); setOpen(true); void run()
    }}>
      <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M5 12h4l2-5 2 10 2-5h4"/></svg>
      作品状态
      {attention ? <span data-tone="red">异常 {attention}</span> : pending ? <span data-tone="amber">待核实 {pending}</span> : failure ? <span data-tone="amber">!</span> : null}
    </button>
    {open && <Modal id="work-monitor" titleId="wm-title" data-compact={items.length<6} setDialog={()=>setOpen(false)} aria-describedby={undefined}
      onCloseAutoFocus={e=>{e.preventDefault();trigger.current?.focus()}}>
      <DialogHeader id="work-monitor" titleId="wm-title" title="作品状态" closeLabel="关闭作品状态" />
      <div className="wm-meta">
        <Logo id="xhs" small /><strong>小红书</strong>
        {accounts.length===1 && <span>{accounts[0]}</span>}
        {accounts.length>1 && <SelectControl label="监测账号" menuClassName="wm-menu" value={selected} choices={[['','全部账号'],...accounts.map(name=>[name,name])]} onValueChange={setAccount} />}
        <span role="status">{state?.running ? '检测中…' : state?.lastAt ? '最近检测 ' + stickerCheckedTime(state.lastAt) : ''}</span>
      </div>
      <div className="wm-toolbar">
        <div className="wm-segments" role="group" aria-label="监测状态">
          {Object.entries(categories).map(([key,label])=><Action key={key} className="wm-tab" aria-pressed={status===key} onClick={()=>choose(key)}>
            {label} <span>{scoped.filter(item=>matches(item,key)).length}</span>
          </Action>)}
        </div>
        {status!=='failed' && <SelectControl label="筛选状态" menuClassName="wm-menu" value={type} choices={Object.entries(types)} onValueChange={setType} />}
      </div>
      {failure && <div role="alert" className="wm-failure">{failure}</div>}
      <div className="wm-scroll" key={JSON.stringify([selected,status,type])}>
        {visible.length ? <div className="wm-list">{visible.map(item=><MonitorRow key={JSON.stringify([item.workId,item.account,item.id])} item={item}/>)}</div>
          : <div className="wm-empty">{!state ? (error || '正在读取…') : status==='failed' ? '没有待核实的作品' : status==='abnormal' && type==='all' ? '未发现异常作品' : '没有符合条件的作品'}</div>}
      </div>
      <div className="wm-footer">
        <label><input type="checkbox" role="switch" checked={!!state?.enabled} disabled={!state || busy}
          onChange={event=>run({enabled:event.target.checked})}/>自动检测</label>
        <Action className="btn btn-primary btn-pill" disabled={busy || (!state && !error)} onClick={()=>run(!state ? undefined : {})}>
          {state?.running ? '检测中…' : !state && error ? '重新读取' : '立即检测全部'}
        </Action>
      </div>
    </Modal>}
  </>
}
