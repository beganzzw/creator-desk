import React from 'react'
import { useDesk } from './shared'
import { Action, PageHead } from './ViewParts'
import { DialogHeader, Modal } from './DialogParts'
import AudienceCards, { useAudienceDay } from './AudienceCards'
import FanAnalytics from './FanAnalytics'
import OverviewMetrics from './OverviewMetrics'
import TrafficSync, { useTrafficSync } from './TrafficSync'
import { Review } from './Review'
import { ArchiveWorks } from './Views'

const views = [['overview', '运营概况'], ['performance', '作品表现'], ['compare', '作品对比'], ['fans', '粉丝分析']]

function Operations({ sync }) {
  const { catalog } = useDesk()
  const today = useAudienceDay()
  return <div className="analytics-overview">
    <AudienceCards catalog={catalog} today={today} showCollection={false} />
    <OverviewMetrics catalog={catalog} today={today} sync={sync.state} />
  </div>
}

export function Analytics({ filter = {}, setFilter, request, refresh }) {
  const view = views.find(([id]) => id === filter.view)?.[0] ?? 'overview'
  const sync = useTrafficSync(request, refresh)
  const status = sync.state?.batch?.status ?? sync.state?.status
  const progress = sync.error ? '采集异常' : { running: '采集中', awaiting_login: '待登录', queued: '排队中', failed: '采集失败' }[status]
  const trigger = React.useRef(null)
  const open = filter.collection === '1'
  function close() {
    const next = { ...filter }
    delete next.collection
    setFilter(next)
  }
  return <>
    <PageHead title="数据分析" actions={<>
      {progress && <span className="work-sub" role="status">{progress}</span>}
      <button ref={trigger} type="button" className="btn btn-primary" aria-haspopup="dialog" aria-expanded={open}
        onClick={() => setFilter({ ...filter, collection: '1' })}>采集工具</button>
    </>} />
    <div className="filter-pills" role="group" aria-label="数据分析视图">
      {views.map(([id, label]) => <Action key={id} className={`filter-pill${view === id ? ' on' : ''}`}
        aria-pressed={view === id} onClick={() => setFilter({ ...filter, view: id })}>{label}</Action>)}
    </div>
    {view === 'overview' && <Operations sync={sync} />}
    {view === 'fans' && <FanAnalytics initialPlatform={filter.fanPlatform} initialAccount={filter.fanAccount}
      initialPeriod={filter.fanPeriod} initialDate={filter.fanDate} />}
    {view === 'performance' && <Review filter={filter} setFilter={setFilter} />}
    {view === 'compare' && <ArchiveWorks compare filter={filter} setFilter={setFilter} />}
    {open && <Modal id="analytics-collection" titleId="analytics-collection-title" aria-describedby={undefined} setDialog={close}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
      <TrafficSync sync={sync} drawer header={
        <DialogHeader id="analytics-collection" titleId="analytics-collection-title" title="采集工具" closeLabel="关闭采集工具" />
      } />
    </Modal>}
  </>
}
