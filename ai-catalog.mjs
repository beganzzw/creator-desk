import { createHash } from 'node:crypto'
import { fillContentCover, scanContentChannels } from './content-catalog.mjs'
import { inspectMaterial } from './material-files.mjs'
import { readdirSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'

const platforms = new Map(Object.entries({ 小红书: 'xhs', xiaohongshu: 'xhs', 视频号: 'channels', 微信视频号: 'channels',
  wechatChannels: 'channels', 微信公众号: 'wechat', 公众号视频消息: 'wechat', B站: 'bilibili', 抖音: 'douyin', 快手: 'kuaishou', YouTube: 'youtube', 知乎: 'zhihu' }))
const excluded = /历史版|归档|废弃|策划|候选|提案|预演|预览|样片|片段|试稿|抽帧|旧版|前\d+秒/
const isFile = path => path && statSync(path, { throwIfNoEntry: false })?.isFile()

function publicCopy(markdown) {
  const channels = {}
  for (const section of markdown.split(/^##[ \t]+/m).slice(1)) {
    const [heading, ...lines] = section.split(/\r?\n/)
    const platform = platforms.get(heading.replace(/（待授权后发布）|正文$/g, '').replace(/\s/g, ''))
    if (!platform) continue
    const copyText = lines.join('\n').split(/^(?:#{1,6}\s|<!--|(?:平台标注建议|内部说明|发布说明|发布提示)[：:])/m)[0]
      .replace(/^\*\*(主用标题|标题|短标题|摘要)\*\*[ \t　：:]*/gm, '$1：').trim()
    if (copyText) channels[platform] = { status: 'prepared', copyText }
  }
  return channels
}

// Resolve only a file in this delivery. In particular a stale pointer must never
// select a neighbouring episode, or an archived render of the same episode.
function deliveryPath(root, dir, value) {
  if (typeof value !== 'string' || !value) return null
  const path = resolve(root, dir, value)
  const subpath = relative(resolve(root, dir), path)
  if (isAbsolute(subpath) || subpath.split(sep).some(part => part === '..' || excluded.test(part))) return null
  return path
}

function videoIn(root, dir, value) {
  const path = deliveryPath(root, dir, value)
  return path && /\.mp4$/i.test(path) && isFile(path) ? path : null
}

function packageRecord(read, root, pack, file, episode) {
  const text = read(join(pack, file))
  if (!text) return null
  let data
  try { data = JSON.parse(text) } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
  if (!data?.title || (data.episode != null && Number(data.episode) !== Number(episode))) return null
  if (data.video && !deliveryPath(root, pack, data.video)) return null
  return data
}

function soleEpisodeVideo(root, dir, episode, videoPrefix) {
  const number = `0*${Number(episode)}`
  const named = videoPrefix ? `${RegExp.escape(videoPrefix)}[_-]${number}[_-]|` : ''
  const prefix = new RegExp(`^(?:${named}第${number}期[_-])`)
  if (!statSync(resolve(root, dir), { throwIfNoEntry: false })?.isDirectory()) return null
  const files = readdirSync(resolve(root, dir), { withFileTypes: true }).filter(entry => entry.isFile() && prefix.test(entry.name) && /\.mp4$/i.test(entry.name) && !excluded.test(entry.name))
  return files.length === 1 ? resolve(root, dir, files[0].name) : null
}

function coverLinks(root, folder, link) {
  const covers = []
  for (const [name, title] of [['cover_16x9', '横版封面 16:9'], ['cover_4x3', '横版封面 4:3'], ['封面-4x3', '横版封面 4:3'],
    ['cover_3x4', '竖版封面 3:4'], ['封面-3x4', '竖版封面 3:4'], ['小红书封面', '小红书封面']]) {
    const file = ['png', 'jpg', 'jpeg'].map(ext => join(folder, `${name}.${ext}`)).find(path => isFile(resolve(root, path)))
    if (file) covers.push(link(file, title))
  }
  return { cover: covers.shift() ?? null, covers }
}

export function scanAiDeliveries({ root, directories, read, link, normalizeStatus, normalizedTime }, config) {
  const works = []
  for (const dir of directories(join(config.directory, '交付'))) {
    const folder = basename(dir)
    const match = /^第(\d+)期_(.+)$/.exec(folder)
    if (!match || excluded.test(folder)) continue
    const episode = match[1].padStart(2, '0')
    const legacy = config.legacyFolders?.includes(folder)
    const fallback = config.fallbacks?.[folder]
    const id = legacy ? `ai-${episode}` : `ai-${episode}-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}`
    const pack = join(dir, '发布包')
    const receiptFile = join(pack, '发布记录.json')
    const receipt = packageRecord(read, root, pack, '发布记录.json', episode)
    const manifest = packageRecord(read, root, pack, '发布.json', episode)
    const reviewFile = join(dir, '审看说明.md')
    const review = read(reviewFile)
    let materials = dir
    let video = null
    let reviewing = false
    const declared = receipt?.video ?? manifest?.video
    const packedVideo = declared ? videoIn(root, pack, declared) : soleEpisodeVideo(root, pack, episode, config.videoPrefix)
    if (receipt || packedVideo) {
      materials = pack
      video = packedVideo
    } else if (fallback?.video) {
      materials = fallback.materials ?? dir
      video = videoIn(root, dir, fallback.video)
    } else if (review) {
      reviewing = true
      const introduction = review.split(/^##[ \t]+|^上一版/m)[0]
      const declared = introduction.match(/\[(?:完整成片|当前成片|当前审看版)\]\(([^)]+\.mp4)\)/i)?.[1]
      video = declared ? videoIn(root, dir, declared) : soleEpisodeVideo(root, dir, episode, config.videoPrefix)
    } else {
      if (fallback?.subfolder) materials = join(dir, fallback.subfolder)
      video = soleEpisodeVideo(root, materials, episode, config.videoPrefix)
    }
    const content = scanContentChannels(root, dir, link)
    if (!receipt && !video && !Object.keys(content).length) continue
    if (!receipt && !video && manifest) materials = pack
    reviewing ||= /审看|待确认|草稿|未定稿/.test(basename(video ?? ''))
    const copyFile = join(materials, '发布.md')
    const markdown = read(copyFile)
    const channels = video || receipt ? publicCopy(markdown) : {}
    const activeManifest = materials === pack ? manifest : null
    for (const [platform, text] of [['xhs', activeManifest?.xhsBody], ['channels', activeManifest?.channelsBody]]) {
      if (text) channels[platform] = { status: 'prepared', copyText: text }
    }
    for (const [field, kind, title] of [['xhsVideo', 'video', '小红书专剪'], ['xhsCover', 'cover', '小红书封面']]) {
      if (!activeManifest || !Object.hasOwn(activeManifest, field)) continue
      const path = deliveryPath(root, pack, activeManifest[field])
      const checked = path && inspectMaterial(root, relative(root, path), kind, resolve(root, pack))
      const channel = channels.xhs ??= { status: 'pending' }
      channel[kind] = checked ? link(checked.path, title, kind) : null
      if (!channel[kind]) {
        const message = `${title}文件无效，请核对发布清单。`
        channel.assetErrors ??= []
        channel.assetErrorFields ??= {}
        channel.assetErrors.push(message)
        channel.assetErrorFields[kind] = message
      }
    }
    if (reviewing) {
      if (isFile(resolve(root, materials, '小红书封面.png'))) channels.xhs ??= {}
      for (const channel of Object.values(channels)) {
        channel.status = 'pending'
        channel.note = '当前视频为审看版，待定稿。'
      }
    }
    for (const [name, entry] of Object.entries(receipt?.platforms ?? receipt ?? {})) {
      const platform = platforms.get(name)
      if (!platform || !entry) continue
      const evidence = [entry.receiptFile, ...(entry.receipts ?? []), ...(entry.evidence ?? []), entry.receipt]
      channels[platform] = { ...channels[platform], status: normalizeStatus(entry.status, platform), account: entry.account, url: entry.publicUrl,
        publishedAt: normalizedTime(entry.platformTime ?? entry.publishedAtDisplay), note: entry.label ?? entry.aiDeclaration ?? '', body: entry.body,
        evidence: [...new Set(evidence)].map(file => link(deliveryPath(root, pack, file), file)).filter(Boolean) }
    }
    if (!video) delete channels.wechat
    Object.assign(channels, content)
    const title = receipt?.title || activeManifest?.title || ((materials === dir && review) || markdown).match(/^#[ \t]+(?:第\s*\d+\s*期\s*·\s*)?(.+)$/m)?.[1]?.trim() || Object.values(content).find(channel => channel.title)?.title || match[2]
    const source = receipt ? link(receiptFile, '原始发布记录') : materials === dir && review ? link(reviewFile, '审看说明') : null
    const work = { id, episode, title, topic: match[2], deliveryStage: reviewing ? 'review' : undefined, channels, ...coverLinks(root, materials, link),
      video: link(video, reviewing ? '审看版视频（待定稿）' : '视频成片'), source, copy: link(copyFile, '分平台发布文案') }
    fillContentCover(work, root, link, resolve(root, dir))
    works.push(work)
  }
  return works
}
