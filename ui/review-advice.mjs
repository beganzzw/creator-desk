import { analysisMetrics, metricUnits, platformMetrics } from '../traffic-metrics.mjs'
import { playThreshold } from './audience-metrics.mjs'

const minute = 60_000
const hour = 60 * minute
const minimumPeers = 3
const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const formatNumber = value => format.format(value)
const sourceName = source => typeof source === 'string' ? source : source?.title || source?.href

// Catalogue wall times are in Beijing. A date alone cannot establish a publication age.
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/.test(value)) return NaN
  const iso = value.trim().replace(' ', 'T').replace(/\s+(?=[+-]\d\d:\d\d$)/, '')
  return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : `${iso}+08:00`)
}

function windowTime(window, captured) {
  if (!window?.startsWith('数据更新至')) return captured
  const match = /^数据更新至\s*(\d{1,2})-(\d{1,2}) (\d\d:\d\d)$/.exec(window)
  if (!match || !Number.isFinite(captured)) return NaN
  const year = new Date(captured + 8 * hour).getUTCFullYear()
  const cutoff = y => instant(`${y}-${match[1].padStart(2, '0')}-${match[2].padStart(2, '0')} ${match[3]}`)
  const stamp = cutoff(year)
  return stamp <= captured ? stamp : cutoff(year - 1)
}

function timing(snap, panel, published) {
  const capturedAt = panel.capturedAt ?? snap.capturedAt
  const captured = instant(capturedAt)
  const age = windowTime(panel.window, captured) - published
  return { captured, capturedAt, age, source: sourceName(panel.source), window: panel.window || '', detail: panel !== snap }
}

function provenance(obs) {
  return [obs.source || '来源未记录', obs.capturedAt ? `采集于 ${obs.capturedAt}` : '采集时间未记录', obs.window].filter(Boolean).join(' · ')
}

function valueOf(panel, name) {
  const value = panel.metrics?.[name]
  const unit = metricUnits[name]
  if (!Number.isFinite(value) || value < 0 || (panel.units?.[name] != null && panel.units[name] !== unit)) return null
  if (unit === '%') return value <= 100 ? value : null
  return unit === '秒' || Number.isSafeInteger(value) ? value : null
}

function reading(panel, name) {
  return `${name} ${panel.approximateMetrics?.includes(name) ? '约 ' : ''}${formatNumber(valueOf(panel, name))}${metricUnits[name]}`
}

const plans = {
  opening: ['首镜', '只换首镜，把能看清结果或主体反应的近景剪到第 0 秒，直接从动作发生处起播。保留后续剪辑和原声。', '沿用本期首镜的入点和景别，下一条用同样的镜头长度呈现新素材。'],
  cover: ['封面', '只换封面主图，截取结果最清楚的一帧，保持标题不变。', '调出本期实际展示的封面，记下主体的位置和画面占比。下期按这两个位置参数取景。'],
  pacing: ['段落衔接', '只缩短开场到第一个关键信息之间的间隔，后续镜头按原顺序剪。', '在时间线上标出本期第一个关键信息出现的秒数，下期把关键信息放在同一时间点。'],
  save: ['收藏', '只在末帧放一张能暂停保存的要点卡，保持总时长不变。', '回看本期，标出值得保存的那一帧，记下它停留的时长，下期用相同时长呈现一个新要点。'],
  share: ['分享', '只加一句写明适用场景的话，让观众知道这条内容可以转给谁。', '回看本期，选一段可以单独转给别人的内容，记录它的长度和位置。下一期在相同位置试着复用。'],
  comment: ['讨论', '只在结尾加一个围绕本期内容的二选一问题，让观众能用一个选项作答。', '对照本期评论和正文，找出被观众提到的内容，下一期沿用该处的提问或呈现方式。'],
  feedback: ['观众反馈', '只在关键画面旁加一句前后对比，帮助观众看清变化。', '回看本期并记下核心内容的呈现顺序，下一期按同样的顺序展示新素材。'],
  highlight: ['划线', '只将核心结论改写为一句脱离上下文也能读懂的话，放回原段落。', '在本期正文选一句可以独立引用的话，记下句式，下一篇用同一句式写核心结论。'],
  follow: ['关注', '只在结尾加一句下一期会解答的具体问题。', '回看本期并记录主题与切入角度，下一期用同一角度回答一个相邻问题。'],
  send: ['表情发送', '下一辑只替换一张表情的配字，改成聊天里可以直接回复对方的一句话。', '保留本辑表达回复语气的方式，下一辑用同一语气画一个新动作。'],
  download: ['专辑下载', '下一辑只调整专辑封面，展示一张缩小后仍能读清表情和配字的代表图。', '下一辑沿用本辑封面的构图和配字大小。'],
  entry: ['标题', '下一期只调整标题的第一句，直接写出这期能看到的具体结果，保留封面与内容结构。', '下一期沿用本期标题的句式，把主题词换成新一期的内容。'],
}

const detailNames = ['2秒跳出率', '2秒退出率', '5秒完播率', '封面点击率', '完播率', '平均播放时长', '平均观看时长', '平均播放占比', '涨粉数', '曝光数']
const interactions = {
  douyin: ['收藏数', '分享数', '评论数', '点赞数'], xhs: ['收藏数', '分享数', '评论数', '点赞数'],
  channels: ['推荐数', '分享数', '评论数', '点赞数'], wechat: ['分享人数', '划线人数', '留言条数', '推荐人数', '点赞人数'],
  bilibili: ['投币数', '收藏数', '弹幕数', '评论数', '分享数', '点赞数'], youtube: ['评论数', '点赞数', '点赞比'],
  kuaishou: ['分享数', '评论数', '点赞数'], zhihu: ['赞同总数', '收藏总量', '评论总量', '转发总数', '分享总量', '喜欢总量'],
  stickers: ['累计发送'],
}

function planFor(name) {
  if (/^[25]秒/.test(name)) return plans.opening
  if (/点击率|曝光数/.test(name)) return plans.cover
  if (/完播率|时长|播放占比/.test(name)) return plans.pacing
  if (/收藏/.test(name)) return plans.save
  if (/分享|转发|推荐/.test(name)) return plans.share
  if (/评论|留言|弹幕/.test(name)) return plans.comment
  if (/点赞|投币|赞同|喜欢/.test(name)) return plans.feedback
  if (name === '划线人数') return plans.highlight
  if (name === '涨粉数') return plans.follow
  if (name === '累计发送') return plans.send
  if (name === '累计下载') return plans.download
  return plans.entry
}

function bound(snap, work, id, platform) {
  const channel = work?.channels?.[platform]
  return snap?.platform === platform && snap.workId === id && (!work || work.id === id) &&
    !(channel?.account && snap.account && channel.account !== snap.account) &&
    !(channel?.platformWorkId && snap.platformWorkId && channel.platformWorkId !== snap.platformWorkId)
}

const pending = panel => /统计中|采集中/.test(panel.window || '') || ['collecting', 'pending', 'running'].includes(panel.status)
const usable = panel => !pending(panel) && (!panel.reason || panel.reason === 'detail_metric_unavailable')
const volumeName = platform => platform === 'stickers' ? '累计下载' : platformMetrics[platform]?.[0]
// Sampling policies for this review, not benchmarks for content quality. XHS exposes its own 100-view diagnosis gate.
const sampleFloor = platform => platform === 'xhs' ? 100 : platform === 'stickers' ? 20 : playThreshold

function signals(snap, groups, published) {
  const { platform } = snap
  const volume = volumeName(platform)
  const count = valueOf(snap, volume)
  if (count === null || count < sampleFloor(platform) || !usable(snap)) return []
  const result = []
  function add(name, panel, normalized = false) {
    const raw = valueOf(panel, name)
    if (raw === null) return
    const unit = metricUnits[name]
    const obs = timing(snap, panel, published)
    if (obs.age < 0) return
    const label = normalized ? (platform === 'stickers' ? '每百次下载的发送次数' : `每百${volume === '阅读人数' ? '名读者' : '次' + volume.replace(/次数|总量|量|数$/, '')}的${name}`) : name
    result.push({ name, panel, snap, obs, normalized, label, unit,
      value: normalized ? 100 * raw / count : raw, approximate: panel.approximateMetrics?.includes(name) || (normalized && snap.approximateMetrics?.includes(volume)) })
  }
  const detailFields = detailNames.filter(name => analysisMetrics[platform]?.includes(name))
  for (const name of detailFields) {
    for (const group of groups.filter(usable)) {
      // An independently dated panel cannot inherit the list sample from a different collection.
      if (!group.capturedAt || instant(group.capturedAt) === instant(snap.capturedAt)) add(name, group)
    }
    // Older imports store their own measured detail fields on the top-level snapshot.
    add(name, snap)
  }
  for (const name of interactions[platform] ?? []) add(name, snap, name !== '点赞比')
  add(volume, snap)
  return result
}

function scope(obs) {
  return obs.window.startsWith('数据更新至') ? '数据更新至（后台截止时间）' : obs.window
}

function comparison(current, history) {
  const { obs } = current
  if (!(obs.age >= 0) || !obs.source || current.approximate || /后台未标注统计窗口/.test(obs.window) || (obs.detail && !obs.window)) return null
  const tolerance = Math.min(2 * hour, Math.max(5 * minute, obs.age / 10))
  const closest = new Map()
  for (const { key, signal } of history) {
    const peer = signal.obs
    if (signal.name !== current.name || signal.normalized !== current.normalized || signal.approximate || peer.detail !== obs.detail ||
        peer.source !== obs.source || scope(peer) !== scope(obs) || peer.captured > obs.captured || !(peer.age >= 0)) continue
    const distance = Math.abs(peer.age - obs.age)
    if (distance > tolerance) continue
    const previous = closest.get(key)
    if (!previous || distance < previous.distance || (distance === previous.distance && peer.captured > previous.time)) {
      closest.set(key, { value: signal.value, distance, time: peer.captured })
    }
  }
  const values = [...closest.values()].map(item => item.value).sort((a, b) => a - b)
  if (values.length < minimumPeers) return null
  const mid = Math.floor(values.length / 2)
  return { median: (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2, size: values.length }
}

function historySignals(catalog, work, current, published) {
  if (!work?.series?.trim() || !current.account?.trim() || !Number.isFinite(published)) return []
  const { platform } = current
  const works = new Map((catalog.works ?? []).map(item => [item.id, item]))
  const history = []
  const ids = new Map()
  const urlIds = new Map()
  const snapshots = (catalog.snapshots ?? []).filter(s => s.platform === platform && s.account === current.account)
  for (const snap of [current, ...snapshots]) {
    const id = snap.platformWorkId || works.get(snap.workId)?.channels?.[platform]?.platformWorkId
    if (!id) continue
    const known = ids.get(snap.workId) ?? new Set()
    known.add(id)
    ids.set(snap.workId, known)
    const url = works.get(snap.workId)?.channels?.[platform]?.url
    if (url) {
      const nativeIds = urlIds.get(url) ?? new Set()
      nativeIds.add(id)
      urlIds.set(url, nativeIds)
    }
  }
  function identityKey(workId) {
    const url = works.get(workId)?.channels?.[platform]?.url
    const identity = ids.get(workId) ?? urlIds.get(url)
    if (identity?.size > 1 || urlIds.get(url)?.size > 1) return null
    if (identity) return `native/${[...identity][0]}`
    return url ? `url/${url}` : `work/${workId}`
  }
  const currentKey = identityKey(current.workId)
  if (!currentKey) return []
  for (const snap of snapshots) {
    const peer = works.get(snap.workId)
    const channel = peer?.channels?.[platform]
    const key = identityKey(snap.workId)
    if (!peer || !key || key === currentKey || peer.series !== work.series || !bound(snap, peer, peer.id, platform)) continue
    const release = instant(channel?.publishedAt)
    if (!(release < published) || instant(snap.capturedAt) < release) continue
    for (const signal of signals(snap, snap.metricGroups ?? [], release)) history.push({ key, signal })
  }
  return history
}

const lowerIsBetter = name => name === '2秒跳出率' || name === '2秒退出率'

function chooseSignal(current, history) {
  // Compare direction only within each metric. Funnel order breaks ties within a priority class.
  const options = current.map(signal => {
    const ref = comparison(signal, history)
    const inverse = lowerIsBetter(signal.name)
    const boundary = signal.unit === '%' && (inverse ? signal.value === 0 : signal.value === 100)
    const atLimit = boundary && !signal.approximate
    const direction = ref ? Math.sign(signal.value - ref.median) * (inverse ? -1 : 1) : 0
    return { signal, ref, atLimit, roundedBoundary: boundary && signal.approximate, preserve: direction > 0 || atLimit, weak: direction < 0 }
  })
  return options.find(item => item.weak) ?? options.find(item => item.preserve) ?? options.find(item => item.ref) ?? options[0]
}

function checkpoint(age, platform) {
  const start = platform === 'stickers' ? '上架' : '发布'
  if (!(age >= 0)) return `本期缺少精确${start}时长，从下期起在${start}后 24 小时固定采样`
  const minutes = Math.round(age / minute)
  return `下期${start}后相同时长（约 ${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟）`
}

export function buildReviewAdvice(row, catalog = {}) {
  const { snap, platform } = row
  const id = row.workId ?? row.work?.id
  const work = row.work ?? catalog.works?.find(item => item.id === id)
  const published = instant(work?.channels?.[platform]?.publishedAt ?? row.publishedAt)
  const base = snap && timing(snap, snap, published)
  const basis = base ? provenance(base) : '尚无采集来源和时间。'
  if (!snap || !bound(snap, work, id, platform) || base.captured < published || base.age < 0) {
    const collecting = pending(row)
    return { kind: 'collect', headline: snap ? '先核实这条快照的作品归属' : collecting ? '作品指标采集中' : '等待首次作品采集', evidence: snap ? '快照与登记的作品、账号或发布时间不一致。' : '当前作品在该平台尚无指标快照。',
      action: collecting && !snap ? '等本轮同步完成后打开这件作品的采集记录。' : '打开平台作品管理，核对账号、作品链接和发布时间，再采集该作品。', verify: '本轮采集完成后核对来源和指标，次日同一时间再采一次。', basis }
  }
  const volume = volumeName(platform)
  const count = valueOf(snap, volume)
  const extra = row.analysis
  const native = observation => observation.platformWorkId || work?.channels?.[platform]?.platformWorkId || null
  const separate = extra && extra !== snap && !snap.metricGroups?.length && bound(extra, work, id, platform) &&
    extra.account && extra.account === snap.account && native(extra) === native(snap) &&
    instant(extra.capturedAt) <= base.captured && !(instant(extra.capturedAt) < published)
  const detail = separate ? extra : snap
  const groups = detail.metricGroups ?? []
  const low = groups.find(g => g.reason === 'low_sample')
  const waiting = groups.find(pending)
  if (platform === 'wechat' && count === 0) {
    return { kind: 'collect', headline: '阅读人数为零，先核实群发与送达', evidence: `${reading(snap, volume)}。这项计数只统计打开文章的读者，账号粉丝数需另查。`,
      action: '在公众平台的发表记录中核对本文是否已群发、群发对象和送达状态，再从收件端或公开链接打开本文核对入口。',
      verify: '核实送达后，次日回到同一篇文章复查阅读人数，并记下采集时间。', basis }
  }
  const knownZeros = (interactions[platform] ?? []).filter(name => name !== '点赞比' && valueOf(snap, name) === 0 && !snap.approximateMetrics?.includes(name))
  if (platform !== 'stickers' && count >= 100 && count < sampleFloor(platform) && usable(snap) && !snap.approximateMetrics?.includes(volume) &&
      !(detail === snap && (low || waiting)) && knownZeros.length) {
    const name = knownZeros[0]
    return { kind: 'experiment', headline: `${name}已记为零，做一次小样本实验`,
      evidence: `${[volume, ...knownZeros].map(key => reading(snap, key)).join('，')}。样本有限，无足够的同口径历史对照判断互动高低。`,
      action: planFor(name)[1], verify: `${checkpoint(base.age, platform)}，在同一作品管理入口记录${volume}和${name}，按相同口径核对每百${volume === '阅读人数' ? '名读者' : '次观看'}的${name}。`, basis }
  }
  const limited = count === null || count < sampleFloor(platform) || !usable(snap) || (detail === snap && (low || waiting))
  if (limited) {
    const marks = detail === snap ? [...new Set([waiting, low].filter(Boolean))] : []
    const note = marks.map(g => `${sourceName(g.source) || '详情面板'}${g.reason === 'low_sample' ? '标记样本不足' : '仍在统计'}`).join('；')
    const headline = count === null ? '先补采作品的基础指标' : count === 0 ? '当前记录为零，先核实作品入口' : pending(snap) || (detail === snap && waiting) ? '数据仍在统计，诊断受限' : !usable(snap) ? '采集状态待核实' : '当前样本不足，暂缓判断'
    const threshold = platform === 'xhs' && low && detail === snap ? '观看数达到 100 后重查开头吸引力面板' : `待${volume || '基础计数'}达到本次复盘的取样量 ${sampleFloor(platform)} 后再判断`
    return { kind: 'collect', headline, evidence: [count === null ? `${volume || '基础计数'}缺少可核实的数值或单位。` : `${reading(snap, volume)}。`, note].filter(Boolean).join(''),
      action: count === null || count === 0 ? '在当前账号的作品管理中打开发布记录，核对公开入口与计数，再同步这件作品。' : '保留当前版本，次日回到同一作品详情补采一次。',
      verify: `次日复查${volume || '基础计数'}，${threshold}。`, basis: [basis, ...marks.map(g => provenance(timing(detail, g, published)))].join('；') }
  }
  const current = signals(snap, detail === snap ? groups : [], published)
  if (separate && !waiting && !low) current.unshift(...signals(detail, groups, published).filter(s => s.obs.detail))
  const history = historySignals(catalog, work, snap, published)
  const { signal, ref, atLimit, roundedBoundary, preserve: good } = chooseSignal(current, history)
  const { name, panel, obs, label, value, unit } = signal
  if (roundedBoundary) {
    return { kind: 'collect', headline: `先核实${name}的显示精度`, evidence: `面板记录${reading(panel, name)}，取整会影响边界判断。`,
      action: '打开该作品的同一指标面板，查看能否读取更精确的数值，并记下统计窗口。',
      verify: `次日复查${name}，拿到精确值后再判断是否复用。`, basis: provenance(obs) }
  }
  const [stage, experiment, retain] = planFor(name)
  const inverse = lowerIsBetter(name)
  const direction = inverse ? '下降' : '上升'
  const fields = [volume, name].filter((key, index, keys) => keys.indexOf(key) === index)
  const evidence = fields.map(key => reading(key === volume ? signal.snap : panel, key))
  if (obs.detail) {
    evidence[0] = `同轮作品列表记录${evidence[0]}`
    evidence[1] = `详情面板记录${evidence[1]}`
  }
  const paired = inverse && valueOf(panel, '5秒完播率') !== null
  if (paired) evidence.push(reading(panel, '5秒完播率'))
  const display = n => `${formatNumber(n)}${unit}`
  if (signal.normalized) evidence.push(`${label} ${signal.approximate ? '约 ' : ''}${display(value)}`)
  const relation = ref && (value === ref.median ? '持平' : value > ref.median ? '高于' : '低于')
  return { kind: good ? 'preserve' : 'experiment',
    headline: ref ? `${label}${relation === '持平' ? '与历史中位数持平' : relation + '历史中位数'}，${good ? '复用' : '试调'}${stage}` : atLimit ? `${label}为 ${display(value)}，保留本期做法` : `先用${label}检验${stage}调整`,
    evidence: evidence.join('，') + (ref ? `。同平台、同账号、同系列的 ${ref.size} 件历史作品在${platform === 'stickers' ? '上架' : '发布'}后相近时长的${label}中位数为 ${display(ref.median)}。` : `。无足够的同口径历史对照，暂不判断${label}高低。`),
    action: good ? retain : experiment,
    verify: `${checkpoint(obs.age, platform)}，在同一入口按相同统计窗口复查${label}，${obs.age >= 0 ? `看能否${good ? '保持本期水平' : `较本期${direction}`}` : '积累可对照的作品'}${paired ? '，同时记录5秒完播率' : ''}。`,
    basis: [...new Set([provenance(timing(signal.snap, signal.snap, published)), provenance(obs)])].join('；') }
}
