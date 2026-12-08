const detailBase = 'https://creator.douyin.com/creator-micro/work-management/work-detail/'
const source = '抖音创作者中心 · 单作品详情 · 流量分析 · 内容吸引力'
const windowLabel = '单作品详情当前快照（后台未标注统计起止时间）'
const fields = [
  ['完播率', '完播率', 'completion_rate', '%'],
  ['平均播放时长', '平均播放时长', 'avg_view_second', '秒'],
  ['2秒跳出率', '2s跳出率', 'bounce_rate_2s', '%'],
  ['5秒完播率', '5s完播率', 'completion_rate_5s', '%'],
  ['平均播放占比', '平均播放占比', 'avg_view_proportion', '%'],
]
const units = Object.fromEntries(fields.map(([label,,,unit]) => [label, unit]))
const nativeId = /^[1-9]\d{0,19}$/

// Sample the selected tab and its bound work together. Comparison subtitles and chart points
// have different windows. Only the value and unit shown in the current work's picker qualify.
function inspect({ url, id, owner, publishedAt, fields }) {
  if (location.href !== url) return { reason: 'detail_route_unverified' }
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(el =>
    el.getClientRects().length && getComputedStyle(el).visibility === 'visible')
  const one = (root, selector) => {
    const nodes = shown(root, selector)
    return nodes.length === 1 ? nodes[0] : null
  }
  const tabs = shown(document, '[role="tab"]').filter(el => el.innerText.trim() === '流量分析')
  if (tabs.length !== 1) return null
  if (tabs[0].getAttribute('aria-selected') !== 'true') {
    tabs[0].click()
    return null
  }
  const pickers = shown(document, '[class*="metric-picker-"]').filter(el =>
    shown(el, '[class*="metric-item__title-"]').some(n => n.innerText.trim() === '完播率'))
  if (pickers.length !== 1) return null
  const picker = pickers[0]
  let fiber = picker[Object.keys(picker).find(k => k.startsWith('__reactFiber$'))]
  let props
  for (let i = 0; fiber && i < 16; i++, fiber = fiber.return) {
    const candidate = fiber.memoizedProps
    if (candidate?.currentItem && Array.isArray(candidate.configs)) { props = candidate; break }
  }
  if (!props) return null
  const work = props.currentItem
  if (work.id !== id || work.user_id !== owner || Number(work.create_time) * 1000 !== publishedAt) {
    return { reason: 'detail_identity_unverified' }
  }
  const titles = shown(picker, '[class*="metric-item__title-"]'), metrics = {}
  for (const [label, title, key, unit] of fields) {
    metrics[label] = null
    const nodes = titles.filter(el => el.innerText.trim() === title)
    if (nodes.length !== 1 || props.configs.filter(c => c.title === title && c.key === key).length !== 1) continue
    const item = nodes[0].parentElement
    const text = one(item, '[class*="metric-item__value-"]:not([class*="value-wrapper"])')?.innerText.trim()
    if (one(item, '[class*="metric-item__unit-"]')?.innerText.trim() !== unit || !/^\d+(?:\.\d+)?$/.test(text)) continue
    const raw = work.metrics?.[key], value = Number(text)
    if (!/^\d+(?:\.\d+)?$/.test(String(raw)) || !Number.isFinite(value) || (unit === '%' && value > 100)) continue
    // The live picker rounds seconds and formats fractions as percentage points.
    const displayedPrecision = text.split('.')[1]?.length ?? 0
    if (Math.abs(Number(raw) * (unit === '%' ? 100 : 1) - value) <= 0.5 * 10 ** -displayedPrecision + 1e-8) metrics[label] = value
  }
  return { metrics }
}

async function sample(page, row, identity, readIdentity, deadline) {
  const url = detailBase + row.id, publishedAt = Date.parse(row.publishedAt)
  if (!Number.isFinite(publishedAt)) return { reason: 'detail_publish_time_unverified' }
  const remaining = () => Math.max(1, deadline - Date.now())
  await page.goto(url, { timeout: Math.min(5000, remaining()) })
  const until = Math.min(deadline, Date.now() + 4000)
  let observation
  do {
    observation = await page.evaluate(inspect, { url, id: row.id, owner: identity.id, publishedAt, fields })
    if (observation?.reason) return observation
    if (observation?.metrics && Object.values(observation.metrics).some(Number.isFinite)) break
    if (Date.now() >= until) return { reason: 'detail_unavailable' }
    await new Promise(resolve => setTimeout(resolve, Math.min(180, remaining())))
  } while (true)
  if (Date.now() >= deadline) return { reason: 'detail_time_limit' }
  const after = await readIdentity(page, { platform: 'douyin', entry: url, timeout: Math.min(2500, remaining()) })
  return after?.id === identity.id && after.name === identity.name ? observation : { reason: 'detail_identity_unverified' }
}

// Called for unique works-mode matches from an identity-verified inventory, never account discovery.
export async function readDouyinDetails(page, rows, identity, readIdentity) {
  const deadline = Date.now() + 35000
  let stopped
  // Sort a copy so the catalog keeps its original row order. Entries without a
  // verified publication time never navigate and cannot displace a newer video.
  const newestFirst = rows.slice().sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
  for (const row of newestFirst) {
    let result
    if (stopped) result = { reason: stopped }
    else if (typeof row.id !== 'string' || !nativeId.test(row.id) || row.url !== `https://www.douyin.com/video/${row.id}`) result = { reason: 'detail_video_unverified' }
    else if (!identity?.name || typeof identity.id !== 'string' || !nativeId.test(identity.id)) result = { reason: 'detail_identity_unverified' }
    else if (Date.now() >= deadline) result = { reason: 'detail_time_limit' }
    else {
      try { result = await sample(page, row, identity, readIdentity, deadline) }
      catch { result = { reason: 'detail_unavailable' } }
      if (['detail_identity_unverified', 'detail_route_unverified'].includes(result.reason)) stopped = result.reason
    }
    const metrics = result.metrics ?? Object.fromEntries(fields.map(([label]) => [label, null]))
    const reason = result.reason || (Object.values(metrics).includes(null) ? 'detail_metric_unavailable' : undefined)
    const group = { source, window: windowLabel, metrics, units: { ...units }, ...(reason && { reason }) }
    row.metricGroups = [...(row.metricGroups ?? []).filter(g => g.source !== source), group]
  }
}
