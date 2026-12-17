import { useCallback, useEffect, useRef, useState } from 'react'

const endpoint = '/api/messages'
export default function useMessages(request, showing, navigate) {
  const [data,setData] = useState(null)
  const [busy,setBusy] = useState(false)
  const [failure,setFailure] = useState('')
  const [readError,setReadError] = useState('')
  const [disconnected,setDisconnected] = useState(false)
  const writing = useRef(false)
  const version = useRef(0)
  const open = useRef(null)
  const run = useCallback(async (action,payload) => {
    if (writing.current) return false
    writing.current=true
    ++version.current
    setBusy(true)
    setFailure('')
    try {
      const result=await request(endpoint,{action,...payload},AbortSignal.timeout(12000))
      setData(result)
      setReadError('')
      return true
    } catch (e) { setFailure(e.message); return false }
    finally { writing.current=false; setBusy(false) }
  },[request])
  function openItem(group) {
    const ids=group.events.filter(e=>e.unread).map(e=>e.id)
    if (ids.length) void run('read',{ids})
    navigate(group)
  }
  open.current=openItem
  useEffect(()=>{
    setFailure('')
    let timer, loading=false
    const controller=new AbortController()
    async function poll() {
      if (loading || controller.signal.aborted) return
      loading=true
      clearTimeout(timer)
      const revision=version.current
      try {
        if (writing.current) return
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])
        const result=await request(endpoint,undefined,signal)
        if (controller.signal.aborted || revision!==version.current || !Array.isArray(result.groups)) return
        setData(old=>JSON.stringify(old)===JSON.stringify(result)?old:result)
        setReadError('')
        setDisconnected(false)
        if (!result.preferences?.desktop || window.Notification?.permission!=='granted') return
        const idsOf=g=>(g.children || [g]).map(item=>item.alertId).filter(Boolean)
        const ids=result.groups.flatMap(idsOf)
        if (!ids.length) return
        // The server hands each alert to one tab, independently of its read status.
        const {claimed}=await request(endpoint,{action:'claim',ids},signal)
        for (const group of result.groups) {
          if (!idsOf(group).some(id=>claimed.includes(id))) continue
          const notice=new Notification(group.title,{body:group.summary,tag:`desk-${group.id}`,silent:!result.preferences.sound})
          notice.onclick=()=>{ notice.close(); window.focus(); if (!document.querySelector('[role=dialog]:not(#reminders)')) open.current(group) }
        }
      } catch (e) {
        if (!controller.signal.aborted && revision===version.current) {
          setDisconnected(e instanceof TypeError || e.name==='TimeoutError')
          setReadError(`消息中心暂时无法刷新。${e.message}`)
        }
      }
      finally {
        loading=false
        if (!controller.signal.aborted) timer=setTimeout(poll,document.hidden?10000:5000)
      }
    }
    void poll()
    document.addEventListener('visibilitychange',poll)
    window.addEventListener('focus',poll)
    return ()=>{ controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange',poll); window.removeEventListener('focus',poll) }
  },[request,showing])
  return {data,busy,disconnected,error:failure || readError,run,openItem}
}
