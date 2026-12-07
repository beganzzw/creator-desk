// The caller brackets this read with its authenticated creator identity checks.
// Layout references: CzzzzzzJ/mdldm-maitian @ 847a8fc8, tests/{kuaishou,zhihu}-metrics.test.mjs.
const sites = {
  kuaishou: {
    origin: 'https://cp.kuaishou.com', publicHost: 'kuaishou.com', publicPath: '/short-video/',
    id: /^[A-Za-z0-9][\w-]{0,127}$/, source: '快手创作者服务平台 · 作品管理',
    units: { 播放量: '次', 点赞数: '次', 评论数: '条', 分享数: '次' },
  },
  zhihu: {
    origin: 'https://www.zhihu.com', publicHost: 'zhihu.com', publicPath: '/pin/',
    id: /^[1-9]\d{0,31}$/, source: '知乎创作中心 · 想法作品分析 · 数据总览',
    units: { 播放总量: '次', 喜欢总量: '次', 赞同总数: '次', 评论总量: '条', 收藏总量: '次', 转发总数: '次', 分享总量: '次' },
  },
}
const pinAnalytics = '/creator/analytics/work/pin/'
const managedVideos = '/article/manage/video'

function registeredId(work, platform, site) {
  if (!work || (work.platform && work.platform !== platform)) return null
  const id = work.id ?? ''
  if (typeof id !== 'string' || (id && !site.id.test(id))) return null
  if (!work.url) return id || null
  let link
  try { link = new URL(work.url) } catch { return null }
  if (link.protocol !== 'https:' || link.username || link.password || link.port ||
      ![site.publicHost, `www.${site.publicHost}`].includes(link.hostname)) return null
  const prefix = platform === 'zhihu' && link.origin === site.origin && link.pathname.startsWith(pinAnalytics)
    ? pinAnalytics : site.publicPath
  if (!link.pathname.startsWith(prefix)) return null
  const linked = link.pathname.slice(prefix.length).replace(/\/$/, '')
  return site.id.test(linked) && (!id || linked === id) ? linked : null
}

// All browser-side state, including the route check, is sampled in one evaluation.
function inspect({ platform, origin, path, ids, labels }) {
  const visible = node => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible'
  const elements = selector => [...document.querySelectorAll(selector)].filter(visible)
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
  if (platform === 'kuaishou' && ['https://passport.kuaishou.com', 'https://id.kuaishou.com'].includes(location.origin)) {
    return { reason: 'login_required' }
  }
  if (location.origin !== origin) return { reason: 'creator_route_unverified' }
  if (/^\/(?:signin|login|passport)(?:\/|$)/i.test(location.pathname) ||
      elements('.SignFlow,.SignFlowHomepage,form input[autocomplete="current-password"]').length) return { reason: 'login_required' }
  const pageText = document.body?.innerText || ''
  if (/^(?:扫码登录|验证码登录|密码登录|登录后查看|请先登录|登录或注册|登录即可查看|快手扫码登录)\s*$/mu.test(pageText)) return { reason: 'login_required' }
  if (location.pathname.replace(/\/$/, '') !== path || location.search || location.hash) return { reason: 'creator_route_unverified' }
  if (/^(?:暂无权限|无权查看|该作品不存在|内容不存在|作品已删除)\s*$/mu.test(pageText)) return { reason: 'work_unavailable' }

  const records = []
  if (platform === 'kuaishou') {
    const wanted = new Set(ids), seen = new Set(), ambiguous = new Set()
    for (const card of elements('.video-item')) {
      const state = card.__vue__?.videoInfo ?? card.__vue__?.$props?.videoInfo
      if (!state) continue
      const cover = card.querySelector('img.video-item__cover__img')
      let coverId
      if (cover) {
        try {
          const key = new URL(cover.getAttribute('src'), location.href).searchParams.get('clientCacheKey')
          coverId = key?.match(/^(3x[a-z0-9]+)(?:_cccev2\.jpg)?$/i)?.[1]
        } catch { /* A cover is optional when the component supplies the work ID. */ }
      }
      const id = state.workId || coverId
      if (!wanted.has(id)) continue
      if (seen.has(id) || (coverId && id !== coverId)) ambiguous.add(id)
      seen.add(id)
      const metrics = { 播放量: count(state.playCount), 点赞数: count(state.likeCount), 评论数: count(state.commentCount), 分享数: null }
      if (Object.values(metrics).some(n => n !== null)) records.push({ id, title: typeof state.title === 'string' ? state.title.trim() : '', metrics })
    }
    return { records: records.filter(r => !ambiguous.has(r.id)), reason: ambiguous.size ? 'ambiguous_work' : 'managed_work_unverified' }
  }

  const metrics = Object.fromEntries(labels.map(label => [label, null]))
  const observed = new Set()
  for (const card of elements('.StatisticCard')) {
    const key = Object.keys(card).find(name => name.startsWith('__reactFiber$'))
    let fiber = card[key]
    for (let depth = 0; fiber && depth < 16; depth++, fiber = fiber.return) {
      const props = fiber.memoizedProps
      if (typeof props?.title !== 'string' || !Object.hasOwn(props, 'number')) continue
      const label = props.title.trim()
      if (Object.hasOwn(metrics, label) || label === '赞同') {
        metrics[label] = observed.has(label) ? null : count(props.number)
        observed.add(label)
      }
      break
    }
  }
  if (observed.has('赞同') && !observed.has('赞同总数')) delete metrics.赞同总数
  if (Object.values(metrics).some(n => n !== null)) records.push({ id: ids[0], metrics })
  return { records, reason: 'pin_metrics_unverified' }
}

async function readSurface(page, context, deadline) {
  try {
    await page.goto(context.origin + context.path)
  } catch {
    const current = await page.evaluate(inspect, context).catch(() => null)
    if (current?.reason === 'login_required') throw Error('login_required')
    return { records: [], reason: 'creator_navigation_failed' }
  }
  const until = Math.min(deadline, Date.now() + 6000)
  let sample
  do {
    sample = await page.evaluate(inspect, context).catch(() => ({ records: [], reason: 'creator_read_failed' }))
    if (sample.reason === 'login_required') throw Error('login_required')
    if (!sample.records) return { records: [], reason: sample.reason }
    if (sample.records.length === context.ids.length && (context.platform === 'kuaishou' || sample.records[0].metrics.播放总量 !== null)) break
    if (Date.now() >= until) break
    await new Promise(resolve => setTimeout(resolve, 250))
  } while (true)
  return sample
}

/** Targeted coverage only. Null delegates unmapped inputs to the caller's verified manager.
 * Mixed batches retain verified rows with complete=false. Session expiry throws login_required.
 * workId is a catalog key; only id or a recognized work permalink identifies a native work.
 */
export async function readVideoDetails(page, { platform, works }) {
  if (!Object.hasOwn(sites, platform) || !Array.isArray(works) || !works.length) return null
  const site = sites[platform], targets = new Map(), duplicates = new Set()
  let reason
  for (const work of works) {
    const id = registeredId(work, platform, site)
    if (!id) { reason ||= 'unmapped_work_reference'; continue }
    if (targets.has(id)) duplicates.add(id)
    targets.set(id, work)
  }
  if (!targets.size) return null
  for (const id of duplicates) targets.delete(id)
  if (duplicates.size) reason = 'ambiguous_work'
  const rows = [], ids = [...targets.keys()]
  const groups = platform === 'kuaishou' && ids.length ? [ids] : ids.map(id => [id])
  const deadline = Date.now() + 90_000
  for (const group of groups) {
    if (Date.now() >= deadline) { reason ||= 'read_time_limit'; break }
    const path = platform === 'kuaishou' ? managedVideos : pinAnalytics + group[0]
    const sample = await readSurface(page, { platform, path, origin: site.origin, ids: group, labels: Object.keys(site.units) }, deadline)
    if (sample.records.length < group.length) reason ||= sample.reason
    for (const record of sample.records) {
      const work = targets.get(record.id)
      rows.push({ id: record.id, workId: work.workId, title: record.title || work.platformTitle || work.title || record.id,
        url: `https://www.${site.publicHost}${site.publicPath}${record.id}`, metrics: record.metrics,
        units: Object.fromEntries(Object.keys(record.metrics).map(label => [label, site.units[label] || '次'])), source: site.source })
    }
  }
  return reason ? { rows, complete: false, reason } : { rows, complete: true }
}
