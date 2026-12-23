import { archiveOrder } from './archive-order.mjs'

export const workStages = {
  review: '待审看', prepared: '已备稿', planned: '已计划', scheduled: '已预约',
  processing: '发布处理中', verify: '待核实', submitted: '已提交', partial: '部分发布', published: '已发布', unknown: '待确认',
}

export function workStage(work, entries, live) {
  const active = entries.filter(({ channel, schedule }) => schedule || channel.status !== 'skipped')
  const published = active.filter(({ channel }) => live.has(channel.status)).length
  if (published) return published === active.length ? 'published' : 'partial'
  if (active.some(({ schedule, channel }) => channel.status === 'uploaded' || ['due', 'checking', 'manualCheck', 'verifyTime'].includes(schedule?.status))) return 'verify'
  if (active.some(({ channel }) => ['queued', 'review', 'approved'].includes(channel.status))) return 'submitted'
  if (active.some(({ schedule, channel }) => schedule ? ['booked', 'confirmed'].includes(schedule.status) : channel.status === 'booked')) return 'scheduled'
  if (active.some(({ schedule }) => schedule)) return 'processing'
  if (active.some(({ channel }) => channel.status === 'planned')) return 'planned'
  if (work.deliveryStage === 'review') return 'review'
  if (active.some(({ channel }) => channel.status === 'prepared')) return 'prepared'
  return 'unknown'
}

export function archiveMatches(desk, filter, compare = false) {
  const query = (filter.query ?? '').trim().toLowerCase()
  const matches = desk.worksFor(filter.series).filter(work => desk.matchesWork(work, query))
  if (compare) return matches.sort(desk.byActivity)
  return archiveOrder(filter.stage ? matches.filter(work =>
    workStage(work, desk.distributionEntries(work), desk.live) === filter.stage) : matches, desk.byActivity)
}
