import React, { useEffect, useState } from 'react'
import { DialogHeader, FormError, Modal } from './DialogParts'
import { InlineSkeleton } from './LoadingSkeleton'
import { Action, SelectControl, IconAction } from './FormControls'
import { Logo, StickerListingLink, todayBeijing, useDesk } from './shared'

const retentionChoices = [['0', '永久'], ['7', '7 天'], ['30', '30 天'], ['90', '90 天']]
const filters = [['all', '全部'], ['pending', '待处理'], ['running', '进行中'], ['notice', '通知']]
const kinds = [['attention', '需要处理'], ['failure', '执行失败'], ['ready', '准备就绪'], ['published', '发布成功'], ['collection', '数据采集']]
const permissionNames = { unsupported: '当前浏览器不支持', default: '未授权', denied: '已被浏览器阻止', granted: '已授权' }
const newest = (a, b) => b.at.localeCompare(a.at)

function permissionState() {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
}

function Preferences({ preferences, busy, run, back }) {
  const [draft, setDraft] = useState(preferences)
  const [permission, setPermission] = useState(permissionState)
  const [asking, setAsking] = useState(false)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    const refresh = () => setPermission(permissionState())
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const change = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
  async function authorize() {
    setAsking(true)
    setFailure('')
    try {
      const result = await Notification.requestPermission()
      setPermission(result)
      if (result === 'granted') change('desktop', true)
    } catch {
      setFailure('无法获取桌面通知权限')
    } finally {
      setAsking(false)
    }
  }
  function option(key, label) {
    const needsPermission = key === 'desktop' && permission !== 'granted'
    return <label className="mc-option" key={key}>{label}
      <input type="checkbox" name={key} checked={draft[key]}
        disabled={needsPermission && !draft[key] && permission !== 'default'}
        onChange={event => needsPermission && event.target.checked ? authorize() : change(key, event.target.checked)} />
    </label>
  }
  async function save(event) {
    event.preventDefault()
    if (await run('preferences', { preferences: draft })) back()
  }
  return <form className="mc-settings" onSubmit={save}>
    <fieldset disabled={busy || asking}>
      <div className="mc-option">已读消息保留期
        <SelectControl menuClassName="retention-options" label="已读消息保留期" choices={retentionChoices} value={String(draft.retentionDays ?? 0)}
          disabled={busy || asking} onValueChange={value => change('retentionDays', Number(value))} />
      </div>
    </fieldset>
    <fieldset disabled={busy || asking}>
      <legend>提醒方式</legend>
      {option('desktop', '桌面通知')}
      <div className="mc-option mc-permission" role="status">{asking ? '正在请求权限' : permissionNames[permission]}
        {permission === 'default' && <Action data-message-permission="" onClick={authorize}>请求授权</Action>}
      </div>
      {option('sound', '提示音')}
    </fieldset>
    <FormError message={failure} />
    <fieldset disabled={busy || asking}>
      <legend>免打扰 · 北京时间</legend>
      <div className="mc-times">
        {['quietStart', 'quietEnd'].map((key, index) => <label key={key}>{index ? '结束' : '开始'}
          <input type="time" name={key} value={draft[key]} required={!!(draft.quietStart || draft.quietEnd)} onChange={event => change(key, event.target.value)} />
        </label>)}
      </div>
      {(draft.quietStart || draft.quietEnd) && <Action onClick={() => setDraft({ ...draft, quietStart: '', quietEnd: '' })}>清除时段</Action>}
    </fieldset>
    <fieldset disabled={busy || asking}>
      <legend>桌面通知类型</legend>
      {kinds.map(([key, label]) => option(key, label))}
    </fieldset>
    <footer><Action className="btn btn-pill" disabled={busy} onClick={back}>取消</Action>
      <Action className="btn btn-primary" type="submit" disabled={busy || asking}>保存设置</Action></footer>
  </form>
}

function Platform({ id }) {
  const { platform, platformShortNames } = useDesk()
  return <span className="mc-platform"><Logo id={id} small />{platformShortNames[id] ?? platform(id)?.name ?? id}</span>
}

function Timestamp({ at, today, relative = false }) {
  if (relative) {
    const elapsed = Math.floor((Date.now() - Date.parse(at.replace(' ','T')+'+08:00')) / 60000)
    const label = elapsed >= 0 && elapsed < 60 ? (elapsed ? `${elapsed} 分钟前` : '刚刚')
      : today === at.slice(0,10) ? `今天 ${at.slice(11,16)}` : `${at.slice(5,10)} ${at.slice(11,16)}`
    return <time dateTime={`${at.replace(' ', 'T')}+08:00`}>{label}</time>
  }
  return <time dateTime={`${at.replace(' ', 'T')}+08:00`}>{today === at.slice(0, 10) ? `今天 ${at.slice(11)}` : at}</time>
}

function Listing({ group }) {
  const { workById } = useDesk()
  return <StickerListingLink work={workById(group.target.workId)} />
}

function GroupAction({ group, merged, busy, openItem }) {
  const listing = group.platform === 'stickers' && group.target?.kind === 'work'
  if (!group.action && !listing) return null
  return <div className="mc-action" data-message-item={group.id}>
    {merged && (group.platform ? <Platform id={group.platform} /> : <span>{group.title}</span>)}
    {listing && <Listing group={group} />}
    {group.action && <Action data-message-open={group.id} disabled={busy} onClick={() => openItem(group)}>{group.action}</Action>}
  </div>
}

function groupEvents(group) {
  const events = new Map((group.events ?? []).map(event => [event.id, event]))
  for (const child of group.children ?? []) {
    for (const event of child.events) if (!events.has(event.id)) events.set(event.id, event)
  }
  return [...events.values()]
}

function MessageGroup({ group, today, busy, read, openItem }) {
  const [open, setExpanded] = useState(false)
  const merged = Boolean(group.children?.length)
  const events = groupEvents(group)
  const unread = events.filter(event => event.unread).map(event => event.id)
  return <article className="mc-group" data-message-group={group.id} data-level={group.preference} data-pending={!!group.pending} data-unread={!!group.unread}>
    <Action className="mc-toggle" aria-expanded={open} onClick={() => setExpanded(!open)}>
      <span className="mc-meta">
        {group.platform && <Platform id={group.platform} />}
        <span className="mc-category">{group.pending ? group.preference === 'failure' ? '异常' : '待处理' : group.category}</span>
        {events.length > 1 && <span className="mc-count">{events.length} 条{unread.length > 0 && ` · ${unread.length} 未读`}</span>}
        <Timestamp at={group.at} today={today} relative />
      </span>
      <strong>{group.title}</strong>
      {group.summary && (!open || events.length > 1 || events[0]?.text !== group.summary) && <span className="mc-summary">{group.summary}</span>}
    </Action>
    {open && <ol className="mc-timeline">
      {events.sort(newest).map(event => <li key={event.id} data-message-event={event.id} data-unread={!!event.unread}>
        <p>{event.platform && <Platform id={event.platform} />}{event.text}</p>
        <div><Timestamp at={event.at} today={today} />
          {event.unread && <Action disabled={busy} data-message-read={event.id} onClick={() => read([event.id])}>标为已读</Action>}
        </div>
      </li>)}
    </ol>}
    <div className="mc-actions" data-merged={merged}>
      {!open && unread.length === 1 && <Action disabled={busy} data-message-read={unread[0]} onClick={() => read(unread)}>标为已读</Action>}
      {unread.length > 1 && <Action disabled={busy} data-message-read-group={group.id} onClick={() => read(unread)}>本组已读</Action>}
      {(merged ? group.children : [group]).map(item => <GroupAction key={item.id} group={item} {...{ merged, busy, openItem }} />)}
    </div>
  </article>
}

export function MessageCenter({ data, close, run, openItem, error, busy, running, openSession }) {
  const { catalog, workById, publishTasks, platform } = useDesk()
  const executing = Object.keys(running ?? {})
  const [filter, setFilter] = useState('all')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [settings, setSettings] = useState(false)
  const { groups = [], preferences, unreadCount = 0, pendingCount = 0 } = data ?? {}
  const visible = groups.filter(group => filter === 'all' || (filter === 'pending' && group.pending) || (filter === 'notice' && !group.pending)).sort(newest)
  const active = visible.filter(group => group.pending || group.unread).sort((a,b)=>Number(b.pending)-Number(a.pending))
  const history = visible.filter(group => !group.pending && !group.unread)
  const canClear = visible.some(group => !group.pending && group.events.some(event => !event.unread))
  function clearRead() {
    if (window.confirm('清空所有已读消息？未读消息和待处理事项将保留。此操作无法撤销。')) {
      void run('clearRead', { confirmed: true })
    }
  }
  const [, tick] = useState(0)
  useEffect(() => {
    const timer=setInterval(()=>tick(v=>v+1),60000)
    return ()=>clearInterval(timer)
  },[])
  const today = todayBeijing().iso
  const read = ids => run('read', { ids })
  const readAll = () => read([...new Set(groups.flatMap(group => groupEvents(group).filter(event => event.unread).map(event => event.id)))])
  const renderGroup = group => <MessageGroup key={group.id} {...{ group, today, busy, read, openItem }} />
  return <Modal id="reminders" titleId="message-center-title" setDialog={() => close()} aria-describedby={undefined}>
    <DialogHeader id="reminders" titleId="message-center-title" title={settings ? '消息偏好设置' : '消息中心'} closeLabel="关闭消息中心" />
    <FormError message={error} />
    {settings ? <Preferences {...{ preferences, run, busy }} back={() => setSettings(false)} /> : <>
      <div className="mc-tools">
        <span aria-live="polite">{unreadCount} 未读 · {pendingCount} 待处理</span>
        <IconAction icon="readAll" label="全部已读" data-message-read-all="" disabled={busy || !unreadCount} onClick={readAll} />
        <IconAction icon="settings" label="偏好设置" data-message-preferences="" disabled={!preferences || busy} onClick={() => setSettings(true)} />
      </div>
      <div className="mc-filters" role="group" aria-label="消息筛选">
        {filters.map(([key, label]) => <Action key={key} className="btn" data-message-filter={key} aria-pressed={filter === key} onClick={() => { setFilter(key); setHistoryOpen(false) }}>{label}</Action>)}
      </div>
      <div className="mc-list" key={filter} aria-busy={!!busy}>
        {filter === 'running' && <>
          {executing.map(id => {
            const task = publishTasks.find(row => row.id === id) ?? catalog.reviewSessions?.find(row => row.id === id)
            const work = task && workById(task.workId)
            return <article className="mc-group" key={id}><strong>{work?.title || '执行中的会话'}</strong>
              {task?.platform && <span> · {platform(task.platform)?.name}</span>}
              <Action onClick={() => openSession(id)}>查看任务</Action>
            </article>
          })}
          {running == null ? <p className="mc-empty">会话状态未读取</p> : !executing.length && <p className="mc-empty">暂无执行中的会话</p>}
          <a className="btn btn-pill" href="#agent" onClick={close}>任务与会话</a>
        </>}
        {active.map(renderGroup)}
        {canClear && <div className="mc-history">
          {history.length > 0 && <Action data-message-history="" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
            历史消息 · {history.length} 组
          </Action>}
          <Action data-message-clear-read="" disabled={busy} onClick={clearRead}>清空已读消息</Action>
        </div>}
        {historyOpen && history.map(renderGroup)}
        {filter !== 'running' && !data && !error && <InlineSkeleton label="正在读取消息…" rows={3} card />}
        {filter !== 'running' && data && !visible.length && <p className="mc-empty">{filter === 'pending' ? '暂无待处理消息' : filter === 'notice' ? '暂无通知' : '暂无消息'}</p>}
      </div>
    </>}
  </Modal>
}
