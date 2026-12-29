import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { registerMaterial } from './material-files.mjs'
import { canonicalAccount } from './accounts.mjs'
import { scanAiDeliveries } from './ai-catalog.mjs'
import { discoverVlogs, discoverInvestigations, discoverColab } from './series-deliveries.mjs'
import { workspace as root } from './runtime-paths.mjs'
import { scanStickerAlbums } from './sticker-catalog.mjs'
import { scanDeliveryFolders } from './delivery-catalog.mjs'
import { contentPlatforms, missingContent, scanContentFolders } from './content-catalog.mjs'

export { root }
export const platforms = [
  { id: 'douyin', name: '抖音', mark: '音', color: '#22233b', center: 'https://creator.douyin.com/' },
  { id: 'xhs', name: '小红书', mark: '红', color: '#c63356', center: 'https://creator.xiaohongshu.com/' },
  { id: 'channels', name: '微信视频号', mark: '视', color: '#a35c12', center: 'https://channels.weixin.qq.com/' },
  { id: 'wechat', name: '微信公众号', mark: '公', color: '#197050', center: 'https://mp.weixin.qq.com/' },
  { id: 'stickers', name: '微信表情开放平台', mark: '表', color: '#366a47', center: 'https://sticker.weixin.qq.com/' },
  { id: 'bilibili', name: 'B站', mark: 'B', color: '#176e9c', center: 'https://member.bilibili.com/' },
  { id: 'kuaishou', name: '快手', mark: '快', color: '#ab4e26', center: 'https://cp.kuaishou.com/' },
  { id: 'youtube', name: 'YouTube', mark: 'Y', color: '#b32935', center: 'https://studio.youtube.com/' },
  { id: 'zhihu', name: '知乎', mark: '知', color: '#205db4', center: 'https://www.zhihu.com/creator' },
]
export const catalogPlatforms = [...platforms, ...contentPlatforms(platforms)]
const byId = new Map(catalogPlatforms.map(platform => [platform.id, platform]))
export const publishingPages = {
  douyin: 'https://creator.douyin.com/creator-micro/content/upload',
  xhs: 'https://creator.xiaohongshu.com/publish/publish?source=official&target=video',
  channels: 'https://channels.weixin.qq.com/platform/post/create',
  wechat: 'https://mp.weixin.qq.com/',
  stickers: 'https://sticker.weixin.qq.com/',
  bilibili: 'https://member.bilibili.com/platform/upload/video/frame',
  kuaishou: 'https://cp.kuaishou.com/article/publish/video',
  youtube: 'https://studio.youtube.com/',
  zhihu: 'https://www.zhihu.com/upload-video',
}
export const blockedPublish = {
  booked: '已手动登记平台预约，请先核对平台状态。',
  uploaded: '已确认上传，平台审核和上架状态待核实。',
  queued: '作品已提交，正在等平台审核。',
  review: '作品已在平台审核中。',
  published: '这件作品在当前平台已有发布记录。',
  approved: '微信表情已审核通过，等待上架。',
  listed: '这件作品在当前平台已有上架记录。',
  skipped: '这件作品已标记为跳过这个平台。',
}
export const states = { uploaded: '已上传 · 待核实', prepared: '已备稿', planned: '已排期', booked: '已预约（手动登记）', queued: '待审核', review: '审核中', approved: '审核通过 · 待上架', published: '已发布', listed: '已上架', pending: '待准备', skipped: '本期跳过' }
export const liveStates = ['published', 'listed']
const date = '(\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2})'
// Resolve private catalog settings from the selected workspace, including for an installed CLI.
const settingsPath = '自媒体工作台/data/catalog-legacy.json'

function directories(path) {
  try {
    return readdirSync(join(root, path), { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(path, entry.name))
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  }
}

function read(path) {
  try { return readFileSync(join(root, path), 'utf8').replace(/^\uFEFF/, '') } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return ''
    throw error
  }
}

// Keep the last complete record if a generator is in the middle of rewriting JSON.
const completeRecords = new Map()
function json(path) {
  const contents = read(path)
  if (!contents && !existsSync(join(root, path))) { completeRecords.delete(path); return null }
  if (completeRecords.get(path)?.contents === contents) return completeRecords.get(path).value
  try {
    const value = JSON.parse(contents)
    completeRecords.set(path, { contents, value })
    return value
  } catch (error) {
    if (error instanceof SyntaxError) return completeRecords.get(path)?.value ?? null
    throw error
  }
}

function parseColumn(text, label) {
  return text.match(new RegExp(`^- (?:\\*\\*)?${label}(?:\\*\\*)?[：:]\\s*(.+)$`, 'm'))?.[1]?.trim()
}

function normalizeStatus(status = '', platform) {
  if (platform === 'stickers' && /^(?:待上架|审核通过(?:\s*[·，,、]\s*(?:待上架|未上架))?)$/.test(status)) return 'approved'
  if (platform === 'wechat' && Object.hasOwn(states, status)) return status
  if (/未上传|未发布|未发表|未提交/.test(status)) return 'pending'
  if (/已发布|已发表|发布成功/.test(status)) return 'published'
  if (/待审核/.test(status)) return 'queued'
  if (/审核/.test(status)) return 'review'
  if (platform === 'wechat' && /已提交|已上传/.test(status)) return 'uploaded'
  if (/未上架/.test(status)) return 'pending'
  if (/已上架/.test(status)) return 'listed'
  if (/定时|排期/.test(status)) return 'planned'
  return 'pending'
}

function normalizedTime(value) {
  return value?.replace('年', '-').replace('月', '-').replace('日', '') ?? ''
}

export function loadCatalog(overrides, manualWorks = [], applyStickerSources) {
  const settings = existsSync(join(root, settingsPath)) ? JSON.parse(read(settingsPath)) : {}
  const { ai, vlog, investigations, stickers, colab } = settings
  const dedicated = [ai, vlog, investigations, stickers, colab].filter(Boolean).map(config => config.directory)
  const assets = new Map()
  const works = new Map()
  const snapshots = new Map()

  function link(path, title, kind) {
    if (!path || !existsSync(resolve(root, path))) return null
    if (kind) return registerMaterial(assets, resolve(root, path), kind, title)
    const id = Buffer.from(path).toString('base64url')
    assets.set(id, resolve(root, path))
    return { href: `/asset/${id}`, title }
  }

  function save(work) {
    const videoPath = work.video && assets.get(work.video.href.slice('/asset/'.length))
    const modified = videoPath && statSync(videoPath, { throwIfNoEntry: false })?.mtimeMs
    works.set(work.id, { ...work, videoUpdatedAt: modified || null, channels: work.channels ?? {} })
  }

  function snapshot(workId, platform, data, source, capturedAt = data.capturedAt) {
    if (!capturedAt || !data.metrics) return
    snapshots.set(`${workId}/${platform}/${capturedAt}`, { workId, platform, capturedAt, metrics: data.metrics, source })
  }

  if (ai) for (const work of scanAiDeliveries({ root, directories, read, link, normalizeStatus, normalizedTime }, ai)) {
    save({ ...work, series: ai.series })
  }

  const historicalPath = ai?.rundown && join(ai.rundown, '历史同类视频', '历史数据.json')
  const history = historicalPath && json(historicalPath)
  function findAiRelease(episode, title, platform) {
    if (!title) return null
    const matches = [...works.values()].filter(work => work.series === ai.series && work.episode === episode &&
      (work.title === title || work.channels[platform]?.copyText?.match(/^(?:主用标题|短标题|标题)[：:]\s*([^\r\n]+)/m)?.[1]?.trim() === title))
    return matches.length === 1 ? matches[0] : null
  }
  for (const entry of history?.['自有小红书'] ?? []) {
    if (!/^\d{2,}$/.test(entry.key)) continue
    const id = ai.originalNotes?.[entry.noteId] ?? findAiRelease(entry.key, entry.title, 'xhs')?.id ?? (entry.noteId && `ai-history-${entry.noteId}`)
    if (!id) continue
    if (!works.has(id)) save({ id, episode: entry.key, title: entry.title, series: ai.series })
    const work = works.get(id)
    if (!work.source) {
      work.title = entry.title
      work.source = link(historicalPath, '历史作品记录')
    }
    if (!work.channels.xhs?.evidence) {
      work.channels.xhs = { ...work.channels.xhs, status: 'published', account: ai.xhsAccount, publishedAt: entry.publishedAt }
    }
    if (entry.noteId && !work.channels.xhs.platformWorkId) work.channels.xhs.platformWorkId = String(entry.noteId)
    snapshot(id, 'xhs', entry, link(historicalPath, '历史同类视频数据'))
  }
  for (const entry of history?.['视频号历史快照'] ?? []) {
    const work = entry.title ? findAiRelease(entry.key, entry.title, 'channels') : works.get(ai.untitledChannels?.[entry.key])
    if (!work) continue
    if (!work.channels.channels?.evidence) {
      work.channels.channels = { ...work.channels.channels, status: 'published', publishedAt: entry.publishedAt }
    }
    snapshot(work.id, 'channels', { ...entry, metrics: { 播放次数: entry.views ?? null } }, link(historicalPath, '视频号历史快照'))
  }
  for (const dir of ai?.rundown ? directories(ai.rundown) : []) {
    const path = join(dir, '数据快照.json')
    const data = json(path)
    if (!data?.episode) continue
    for (const [name, platform] of [['xiaohongshu', 'xhs'], ['wechatOfficial', 'wechat']]) {
      const entry = data[name]
      const work = findAiRelease(data.episode, entry?.title, platform)
      if (work) snapshot(work.id, platform, entry, link(path, '首轮数据快照'), entry.capturedAt ?? data.capturedAt)
    }
  }

  if (vlog) discoverVlogs({ root, directories, read, json, link, save, parseColumn, normalizeStatus, date }, vlog)
  if (investigations) discoverInvestigations({ root, directories, read, link, save }, investigations)
  if (stickers) scanStickerAlbums({ root, read, directories, link, save, snapshot, normalizeStatus }, stickers)
  if (colab) discoverColab({ root, directories, read, link, save }, colab)

  scanDeliveryFolders({ root, directories, read, link, save, platforms }, dedicated)
  scanContentFolders({ root, directories, link, save, works }, dedicated)
  for (const work of manualWorks) {
    // A manually added album stays in the album library even if its plan is cleared.
    save(work.id.startsWith('local-stickers-') ? { ...work, channels: { stickers: { status: 'pending' } } } : work)
  }
  applyStickerSources?.(works, overrides)
  for (const plan of overrides) {
    const platform = byId.get(plan.platform)
    const work = works.get(plan.workId)
    if (!work || !platform) continue
    // A bare ready marker must not manufacture a video on an image-only delivery.
    if (!platform.contentType && platform.id !== 'stickers' && plan.status === 'prepared' && !work.video &&
        !work.channels[plan.platform] && Object.values(work.channels).some(c => c.contentType) &&
        !plan.account && !plan.receiptEvidence && !plan.note && !plan.scheduledAt && !plan.url) continue
    let channel = work.channels[plan.platform]
    if (!channel && platform.contentType) {
      const reused = plan.reusedFrom && work.channels[plan.reusedFrom]
      if (reused && reused.contentType === platform.contentType && !reused.assetErrors?.length) {
        channel = {
          contentType: platform.contentType, status: 'pending', title: reused.title, body: reused.body,
          copyText: reused.copyText, images: reused.images, cover: reused.cover, covers: reused.covers,
          materialKey: reused.materialKey, reusedFrom: plan.reusedFrom, assetErrors: [],
        }
      } else if (plan.reusedFrom && (liveStates.includes(plan.status) || ['booked', 'queued', 'review'].includes(plan.status))) {
        channel = {
          contentType: platform.contentType, status: 'pending', title: plan.platformTitle ?? '', body: '',
          copyText: '', materialKey: '', images: [], reusedFrom: plan.reusedFrom, assetErrors: [],
        }
      } else {
        channel = missingContent(platform.contentType)
      }
    }
    channel ??= {}
    const edits = { ...plan }
    if (platform.contentType) {
      delete edits.contentType
      // A receipt key describes the submitted version, never the current files.
      if (plan.materialKey) edits.submittedMaterialKey = plan.materialKey
      for (const field of ['materialKey', 'images', 'assetErrors', 'title', 'body', 'copyText', 'copyFile', 'cover', 'covers']) delete edits[field]
      if (channel.assetErrors?.length && edits.status === 'prepared') delete edits.status
    } else if (edits.contentType && edits.contentType !== 'video') delete edits.contentType
    if (edits.account) edits.account = canonicalAccount(platform.basePlatform ?? plan.platform, edits.account)
    if (!edits.account) delete edits.account
    if (!edits.url) delete edits.url
    if (!edits.note) delete edits.note
    if (liveStates.includes(channel.status) || (channel.stickerSync && plan.status === channel.stickerSync.planStatus)) delete edits.status
    const merged = { ...channel, ...edits, local: true, sourceStatus: channel.status }
    work.channels[plan.platform] = merged
  }

  return { assets, coverlessDeliveries: settings.coverlessDeliveries, projectMappings: settings.projectMappings, data: { platforms: catalogPlatforms, states, works: [...works.values()], snapshots: [...snapshots.values()] } }
}
