import React from 'react'
import { Logo, useDesk } from './shared'
import { Action, PageHead } from './ViewParts'

function CalendarEvent({ event }) {
  const { catalog, portraitCover, platformShortNames, platform } = useDesk()
  const { work, platforms, status, time } = event
  const thumb = portraitCover(work)
  const label = platforms.map(id => platformShortNames[id] ?? platform(id).name).join(' / ')
  return <Action className="cal-e" data-work={work.id} title={`${work.title} · ${label} · ${catalog.states[status]}`}>
    {thumb ? <img src={thumb.href} alt="" decoding="async" /> : <Logo id={platforms[0]} />}
    <div className="cal-e-body">
      <b>{work.title}</b>
      <div className="cal-e-meta"><i className={`cal-dot ${status}`} />{[time, label].filter(Boolean).join(' · ')}</div>
    </div>
  </Action>
}

export function Calendar({ calendarMonth, setCalendarMonth }) {
  const { catalog, channelEntries, live, todayBeijing } = useDesk()
  const today = todayBeijing()
  const { year, month } = calendarMonth ?? today
  const offset = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const cellCount = Math.ceil((offset + days) / 7) * 7
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  const byDay = new Map()
  let monthEvents = 0
  let unscheduledReady = 0
  for (const work of catalog.works) {
    for (const { id, channel } of channelEntries(work)) {
      const raw = channel.scheduledAt && !live.has(channel.status)
        ? channel.scheduledAt : channel.publishedAt || channel.submittedAt || channel.scheduledAt || ''
      const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/)
      if (!match) {
        if (['prepared', 'pending'].includes(channel.status)) unscheduledReady++
        continue
      }
      const [, date, time = ''] = match
      if (date.startsWith(prefix)) monthEvents++
      if (!byDay.has(date)) byDay.set(date, new Map())
      const day = byDay.get(date)
      const existing = day.get(work.id)
      if (existing) {
        existing.platforms.push(id)
        if (time && (!existing.time || time < existing.time)) existing.time = time
      } else {
        day.set(work.id, { work, platforms: [id], status: channel.status, time })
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
    <Action className="btn btn-primary btn-sm" data-open-plan="">＋ 登记排期</Action>
  </>
  return <>
    <PageHead title={`日历 · ${year} 年 ${month} 月`} actions={actions}>
      本月共有 {monthEvents} 条已发布或已排期记录。{unscheduledReady ? `另有 ${unscheduledReady} 条备稿尚未设置排期日期。` : ''}
    </PageHead>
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
          {events.map(event => <CalendarEvent key={event.work.id} event={event} />)}
        </div>
      })}</div>
    </section>
    <div className="cal-lg">
      <span><i className="cal-dot published" />已发布 / 已上架</span>
      <span><i className="cal-dot planned" />已排期</span>
      <span><i className="cal-dot queued" />待审核 / 审核中</span>
    </div>
  </>
}
