import { metricUnits } from '../traffic-metrics.mjs'

const labels = ['曝光数', '封面点击率', '平均观看时长', '完播率', '2秒退出率', '涨粉数']
const hook = '5秒完播率'
const detailPage = 'https://creator.xiaohongshu.com/statistics/note-detail'
const basicSource = '笔记数据详情 · 核心数据 · 基础数据'
const hookSource = '笔记数据详情 · 笔记诊断 · 开头吸引力'
const listSource = '小红书创作服务平台 · 笔记管理'

// The scope is the single-note overview. The platform gives a refresh cutoff, but no start date.
// Keep its two panels separate from each other and from the manager's counters.
function group(source, names, sample, reason) {
  const metrics = {}, units = {}, approximateMetrics = []
  for (const name of names) {
    const unit = metricUnits[name], raw = sample?.values[name] ?? ''
    units[name] = unit
    metrics[name] = null
    if (unit === '%' || unit === '秒') {
      const m = raw.match(/^(\d+(?:\.\d+)?)\s*(%|秒)$/u)
      const n = m && Number(m[1])
      if (m?.[2] === unit && Number.isFinite(n) && (unit !== '%' || n <= 100)) metrics[name] = n
    } else {
      const m = raw.match(/^(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(万|亿)?$/u)
      if (!m || (m[2] && !m[3])) continue
      const n = Math.round(Number(m[1].replaceAll(',', '') + (m[2] || '')) * ({ 万: 1e4, 亿: 1e8 }[m[3]] || 1))
      if (!Number.isSafeInteger(n)) continue
      metrics[name] = n
      if (m[3]) approximateMetrics.push(name)
    }
  }
  return { source, window: sample?.window || '后台未标注统计窗口', metrics, units, approximateMetrics,
    ...(reason && { reason }) }
}

// Runs inside the supplied Page. The only UI action selects one read-only diagnosis tab.
// Check the bound route, creator name and list title again every time before reading or clicking.
function inspect({ url, account, title, labels, hook }) {
  if (location.href !== url) return { reason: 'detail_route_unverified', stop: /(?:^|\/)login(?:\/|$)/.test(location.pathname) }
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
  const one = (root, selector) => {
    const found = shown(root, selector)
    return found.length === 1 ? found[0] : null
  }
  const text = el => el?.innerText.trim() || ''
  const user = text(one(document, '.user-info .name-box'))
  const heading = text(one(document, '.note-overview-card .note-title'))
  if (user && user !== account) return { reason: 'detail_identity_unverified', stop: true }
  if (heading && heading !== title) return { reason: 'detail_work_unverified' }
  if (!user || !heading) return {}
  const windowText = el => {
    const value = text(el)
    return !value || /^(?:数据更新至\s*\d{1,2}-\d{1,2}\s+\d\d:\d\d|部分数据统计中，次日可查看|数据按天更新|数据实时更新)$/.test(value) ? value : null
  }
  const headers = shown(document, '.core-data-header').filter(h =>
    shown(h, '.core-data-name > span').some(el => text(el) === '基础数据'))
  let basic
  if (headers.length === 1) {
    const header = headers[0], values = {}
    for (const card of shown(header.parentElement, ':scope > .data-row > .block')) {
      const key = text(one(card, ':scope > .des'))
      if (!labels.includes(key)) continue
      // A card marked realtime has a different window from this panel's update cutoff.
      values[key] = Object.hasOwn(values, key) || shown(card, ':scope > .real-time-text').length
        ? '' : text(one(card, ':scope > .content'))
    }
    const window = windowText(one(header, '.core-data-name .update-time'))
    if (window !== null && Object.keys(values).length) basic = { window, values }
  }
  const panel = one(document, '.shell-container--diagnosis')
  if (!panel) return { basic }
  const window = windowText(one(panel, '.shell-header .update-time'))
  if (window === null) return { basic }
  if (/^观看数不足100，暂时无法分析$/mu.test(panel.innerText)) return { basic, diagnosis: { window, values: {}, reason: 'low_sample' } }
  const button = shown(panel, 'button.diagnosis-tab').filter(b => text(b) === '开头吸引力')
  if (button.length !== 1) return { basic }
  if (!button[0].classList.contains('diagnosis-tab--active')) {
    button[0].click()
    return { basic }
  }
  const cards = shown(panel, '.diagnosis-summary__metric').filter(el => text(one(el, ':scope > span')) === hook)
  const value = cards.length === 1 && text(one(cards[0], ':scope > strong'))
  return { basic, ...(value && { diagnosis: { window, values: { [hook]: value } } }) }
}

async function sampleDetail(page, row, identity, deadline, readIdentity) {
  const url = `${detailPage}?noteId=${row.id}`
  const remaining = () => Math.max(1, deadline - Date.now())
  await page.goto(url, { timeout: Math.min(5000, remaining()) })
  if (Date.now() >= deadline) return { reason: 'detail_time_limit' }
  let sample = {}
  const until = Math.min(deadline, Date.now() + 3000)
  do {
    sample = await page.evaluate(inspect, { url, title: row.title, account: identity.name, labels, hook })
    if (sample.reason) return sample
    if (sample.basic && sample.diagnosis) break
    if (Date.now() >= until) break
    await new Promise(resolve => setTimeout(resolve, Math.min(150, remaining())))
  } while (Date.now() < until)
  if (!sample.basic && !sample.diagnosis) return { reason: 'detail_unavailable' }
  if (Date.now() >= deadline) return { reason: 'detail_time_limit' }
  const after = await page.evaluate(readIdentity, { platform: 'xhs', entry: url, timeout: Math.min(2500, remaining()) })
  if (after?.id !== identity.id || after.name !== identity.name) return { reason: 'detail_identity_unverified', stop: true }
  return sample
}

export async function readXhsDetails(page, rows, identity, readIdentity) {
  const deadline = Date.now() + 45000
  let stopped
  for (const row of rows) {
    let sample
    if (Date.now() >= deadline) stopped ||= 'detail_time_limit'
    if (stopped) sample = { reason: stopped }
    else {
      try { sample = await sampleDetail(page, row, identity, deadline, readIdentity) }
      catch { sample = { reason: 'detail_unavailable' } }
      if (sample.stop) stopped = sample.reason
    }
    row.source = listSource + (sample.basic || sample.diagnosis ? ' + 笔记数据详情' : '')
    row.metricGroups = [group(basicSource, labels, sample.basic, sample.basic ? undefined : sample.reason || 'detail_unavailable'),
      group(hookSource, [hook], sample.diagnosis, sample.diagnosis?.reason || (!sample.diagnosis && (sample.reason || 'detail_unavailable')))]
  }
}
