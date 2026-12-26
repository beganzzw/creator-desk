import React, { useEffect, useState } from 'react'
import { Cancel, DialogHeader, FormError, Modal } from './DialogParts'
import { AdvancedBots, Cover, useDesk } from './shared'
import { nonVideo } from './PlatformMaterial'
import { videoAssets } from '../publish-material.mjs'

// Keep wall-clock values in Beijing time, independent of the browser's zone.
const beijing = (offset = 0) => new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 16)
const day = offset => beijing(offset).slice(0, 10)
const shortDate = date => `${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`
const dateName = date => `${shortDate(date)} 周${'日一二三四五六'[new Date(`${date}T00:00Z`).getUTCDay()]}`
const future = value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) && value > beijing()

export function usePublishSchedule(draft, selected, clearError, channelName, manual) {
  const [plan, setPlan] = useState(() => draft ?? { timed: false, date: day(1), time: '19:30', overrides: {} })
  const [editing, edit] = useState(null)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!plan.timed) return
    const timer = setInterval(() => tick(n => n + 1), 10000)
    return () => clearInterval(timer)
  }, [plan.timed])
  function update(patch) {
    clearError('')
    setPlan(current => ({ ...current, ...patch }))
  }
  const at = id => (!manual ? plan.overrides[id] : undefined) ?? `${plan.date}T${plan.time}`
  const schedules = plan.timed ? Object.fromEntries(selected.map(id => [id, at(id)])) : undefined
  function validate() {
    if (!plan.timed) return ''
    if (selected.includes('stickers')) return '微信表情不支持定时发布。'
    const invalid = selected.find(id => !future(at(id)))
    return invalid ? `${channelName(invalid)}的发布时间须晚于当前时间。` : ''
  }
  return { channelName, plan, update, editing, edit, at, schedules, validate, hasStickers: selected.includes('stickers') }
}

const icons = {
  calendar: 'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2',
  down: 'm6 9 6 6 6-6', edit: 'M15 5l4 4M4 20l5-1L21 7l-4-4L5 15z', arrow: 'M4 12h16m-6-6 6 6-6 6',
}
export function ScheduleIcon({ name }) {
  return <svg className="ps-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" aria-hidden="true"><path d={icons[name]} /></svg>
}

export function SchedulePreview({ work, schedule, selected, previewId }) {
  const { episodeLabel } = useDesk()
  const { timed } = schedule.plan
  const groups = new Map()
  for (const id of selected) {
    const key = timed ? schedule.at(id) : '立即'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(schedule.channelName(id))
  }
  const singleId = previewId || (selected.length === 1 ? selected[0] : '')
  const cover = singleId ? videoAssets(work, singleId).covers[0] : work.cover ?? work.covers?.[0]
  const slots = [...groups.keys()].sort()
  return <aside className="ps-preview">
    <div className="ps-work">
      {(!selected.length || selected.some(id => !nonVideo(work, id))) && <Cover work={{ ...work, cover }} className="ps-cover" />}
      <div id="agent-enqueue-work"><p>{work.series}{work.episode && `　/　${episodeLabel(work.episode)}`}</p><h3>{work.title}</h3></div>
    </div>
    <div className="ps-timeline">
      <div className="ps-spread"><b>{timed ? '发布顺序' : '发布平台'}</b>{timed && <small>北京时间</small>}</div>
      {slots.map((key, index) => {
        const [date, time] = key.split('T')
        return <React.Fragment key={key}>
          {timed && date !== slots[index - 1]?.split('T')[0] && <div className="ps-day">{date === day(1) && '明天 · '}{date ? dateName(date) : '未设置日期'}</div>}
          <div className="ps-slot"><time>{timed ? time || '--:--' : key}</time><i /><span>{groups.get(key).join('、')}</span></div>
        </React.Fragment>
      })}
    </div>
  </aside>
}

export function PublishSchedule({ schedule, busy, manual, onMethodChange }) {
  const advanced = React.useContext(AdvancedBots)
  const { plan, update, hasStickers } = schedule
  return <div>
    {(advanced || !manual) && <div className="ps-spread ps-method"><h3>发布方式</h3><div className="ps-tabs" role="group" aria-label="发布方式">
      <button type="button" disabled={busy} aria-pressed={manual} onClick={event => onMethodChange(true, event.currentTarget.form)}>手动发布（Chrome 插件）</button>
      <button type="button" disabled={busy} aria-pressed={!manual} onClick={event => onMethodChange(false, event.currentTarget.form)}>发布 Bot</button>
    </div></div>}
    <div className="ps-spread"><h3>发布时间</h3><div className="ps-tabs" role="group" aria-label="发布时间">
      <button type="button" disabled={busy} aria-pressed={!plan.timed} onClick={() => update({ timed: false })}>立即发布</button>
      <button type="button" disabled={busy || hasStickers} aria-pressed={plan.timed} onClick={() => update({ timed: true })}>定时发布</button>
    </div></div>
    {plan.timed && <div className="ps-timing">
      <div className="ps-spread"><b>{manual ? '发布时间' : '统一发布时间'}</b><small>北京时间 · UTC+8</small></div>
      <div className="ps-fields">
        {['date', 'time'].map(type => <label key={type} className="ps-picker">
          <ScheduleIcon name={type === 'date' ? 'calendar' : 'clock'} />
          <strong>{type === 'date' ? (plan.date ? dateName(plan.date) : '选择日期') : plan.time || '--:--'}</strong>
          <input type={type} aria-label={type === 'date' ? '统一日期' : '统一时间'} min={type === 'date' ? day(0) : undefined}
            value={plan[type]} disabled={busy} onChange={event => update({ [type]: event.target.value })}
            onClick={event => { try { event.currentTarget.showPicker?.() } catch { /* Native input remains usable. */ } }} />
          <ScheduleIcon name="down" />
        </label>)}
      </div>
      <div className="ps-quick">{['今天', '明天', '后天'].map((text, index) => <button key={text} type="button" disabled={busy}
        aria-pressed={plan.date === day(index)} onClick={() => update({ date: day(index) })}>{text}</button>)}</div>
    </div>}
  </div>
}

export function PlatformTime({ schedule, id, name, checked, busy }) {
  const { plan, edit, at } = schedule
  if (!plan.timed) return null
  const [date, time] = at(id).split('T')
  const custom = checked && plan.overrides[id]
  return <button type="button" className={`ps-edit${custom ? ' ps-custom' : ''}`} aria-label={`${name}发布时间`}
    disabled={busy || !checked} onClick={() => edit({ id, name, date, time })}>
    {!checked ? '—' : <><span>{custom ? date === plan.date ? '单独设置' : shortDate(date) : '跟随统一'}</span><b>{time || '--:--'}</b><ScheduleIcon name="edit" /></>}
  </button>
}

export function ScheduleEditor({ schedule }) {
  const { editing, edit, plan, update } = schedule
  const [error, setError] = useState('')
  const { id, name, date, time } = editing
  function finish(value) {
    const overrides = { ...plan.overrides }
    if (value) overrides[id] = value
    else delete overrides[id]
    update({ overrides })
    edit(null)
  }
  return <Modal id="schedule-editor" titleId="schedule-editor-title" setDialog={() => edit(null)}>
    <form onSubmit={event => {
      event.preventDefault()
      const stamp = `${date}T${time}`
      if (!future(stamp)) return setError('请选择未来的时间。')
      finish(stamp)
    }}>
      <DialogHeader id="schedule-editor" titleId="schedule-editor-title" title={`${name}发布时间`}>北京时间 · UTC+8</DialogHeader>
      <div className="dialog-body">
        <div className="ps-fields">
          <input type="date" aria-label="平台日期" min={day(0)} required value={date} onChange={e => { setError(''); edit({ ...editing, date: e.target.value }) }} />
          <input type="time" aria-label="平台时间" required value={time} onChange={e => { setError(''); edit({ ...editing, time: e.target.value }) }} />
        </div>
        <FormError message={error} />
      </div>
      <footer className="dialog-footer"><button type="button" className="text-button" onClick={() => finish(null)}>跟随统一时间</button>
        <Cancel id="schedule-editor" /><button type="submit" className="btn btn-primary">保存时间</button>
      </footer>
    </form>
  </Modal>
}
