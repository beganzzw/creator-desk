import React from 'react'
import { videoAssets } from '../publish-material.mjs'
import { Logo, useDesk } from './shared'
import { Action } from './ViewParts'

function CalendarEvent({ event }) {
  const { catalog, portraitCover, platformShortNames, platform } = useDesk()
  const { work, platforms, status, time, stateLabel } = event
  const single = platforms.length === 1 && platforms[0]
  const thumb = single && (work.platformMaterials?.[single] || work.channels[single]?.cover)
    ? videoAssets(work, single).covers[0] : portraitCover(work)
  const label = platforms.map(id => platformShortNames[id] ?? platform(id)?.name ?? id).join(' / ')
  return <Action className="cal-e" data-work={work.id} data-channel={single || undefined}>
    {thumb ? <img src={thumb.href} alt="" decoding="async" /> : <Logo id={platforms[0]} />}
    <div className="cal-e-body">
      <b>{work.title}</b>
      <div className="cal-e-meta"><i className={`cal-dot ${status}`} />{[time, label].filter(Boolean).join(' · ')}</div>
      <div className={`cal-state schedule-${status}`}>{stateLabel ?? catalog.states[status] ?? status}</div>
    </div>
  </Action>
}

export function Calendar({ calendarMonth, setCalendarMonth, works, entriesFor }) {
  const { live, todayBeijing } = useDesk()
  const today = todayBeijing()
  const { year, month } = calendarMonth ?? today
  const offset = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const cellCount = Math.ceil((offset + days) / 7) * 7
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  const byDay = new Map()
  let monthEvents = 0
  let unscheduledReady = 0
  for (const work of works) {
    for (const { id, channel, schedule } of entriesFor(work)) {
      const released = live.has(channel.status) || channel.publishedAt
      const local = !released && channel.scheduledAt
      const records = []
      if (schedule) records.push([schedule.at, schedule.status, schedule.label])
      if (local && local.replace(' ', 'T').slice(0, 16) !== schedule?.at) records.push([local, 'planned', '仅计划'])
      if (!records.length) records.push([channel.publishedAt || channel.submittedAt || '', channel.status])
      for (const [raw, status, stateLabel] of records) {
        const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/)
        if (!match) {
          if (['prepared', 'pending'].includes(channel.status)) unscheduledReady++
          continue
        }
        const [, date, time = ''] = match
        if (date.startsWith(prefix)) monthEvents++
        if (!byDay.has(date)) byDay.set(date, new Map())
        const day = byDay.get(date)
        const key = `${work.id}/${time}/${status}`
        if (!day.has(key)) day.set(key, { key, work, platforms: [], status, stateLabel, time })
        day.get(key).platforms.push(id)
      }
    }
  }

  function shiftMonth(shift) {
    if (!shift) {
      const current = todayBeijing()
      setCalendarMonth({ year: current.year, month: current.month })
    } else {
      const date = new Date(Date.UTC(year, month - 1 + shift, 1))
      setCalendarMonth({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 })
    }
  }

  const actions = <>
    {[[-1, '‹ 上月'], [0, '本月'], [1, '下月 ›']].map(([shift, label]) =>
      <Action key={shift} className="btn btn-pill btn-sm" data-cal-shift={shift} onClick={event => {
        event.preventDefault()
        shiftMonth(shift)
      }}>{label}</Action>)}
  </>
  return <>
    <div className="cal-lg publish-month">
      <h2>{year} 年 {month} 月</h2><span>本月记录 {monthEvents}</span><span>未排期备稿 {unscheduledReady}</span>
      <div className="page-head-actions">{actions}</div>
    </div>
    <section className="panel cal" aria-label="分发日历">
      <div className="cal-h">{['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map(label => <div key={label}>{label}</div>)}</div>
      <div className="cal-g">{Array.from({ length: cellCount }, (_, index) => {
        const date = new Date(Date.UTC(year, month - 1, index + 1 - offset))
        const iso = date.toISOString().slice(0, 10)
        const cellMonth = date.getUTCMonth() + 1
        const day = date.getUTCDate()
        const isToday = iso === today.iso
        const events = [...(byDay.get(iso)?.values() ?? [])].sort((a, b) => a.time.localeCompare(b.time))
        return <div key={iso} className={`cal-d${cellMonth !== month ? ' out' : ''}${isToday ? ' today' : ''}`}>
          <div className="cal-n"><span>{day === 1 ? `${cellMonth}/${day}` : day}</span>{isToday && <span className="cal-today-pill">今天</span>}</div>
          {events.map(event => <CalendarEvent key={event.key} event={event} />)}
        </div>
      })}</div>
    </section>
  </>
}
