import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

// Opt in per work. Only fixed local names are allowed, never paths from the manifest.
function videoVariants(root, locations, read, link, platforms) {
  const known = new Set(platforms.map(platform => platform.id))
  for (const location of locations) {
    const files = readdirSync(join(root, location), { withFileTypes: true }).filter(file => file.isFile())
    if (!files.some(file => file.name === '平台画幅.json')) continue
    let mapping
    try { mapping = JSON.parse(read(join(location, '平台画幅.json'))) } catch { mapping = null }
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) ||
        Object.keys(mapping).some(id => !known.has(id))) {
      return (_, declaredOnly) => declaredOnly ? null : { assetErrors: ['平台画幅.json 格式错误或含未注册的平台。'] }
    }
    return (id, declaredOnly = false) => {
      if (declaredOnly && !Object.hasOwn(mapping, id)) return null
      const aspect = mapping[id]
      const videoError = message => ({ assetErrors: [message], assetErrorFields: { video: message } })
      if (!['16:9', '9:16'].includes(aspect)) return videoError(`平台画幅.json 缺少 ${id} 的有效画幅。`)
      const filename = aspect === '16:9' ? '成片.mp4' : '成片_9x16.mp4'
      const video = files.some(file => file.name === filename) && link(join(location, filename), `视频成片 ${aspect}`)
      return video ? { video } : videoError(`${id} 缺少指定成片 ${filename}。`)
    }
  }
  return () => null
}

// Keep the folder as the stable identity and media lookup key even after a rename.
function deliveryTitle(read, dir, id, series) {
  const raw = read(join(dir, '交付版本.json'))
  if (raw) {
    let plan
    try { plan = JSON.parse(raw) } catch { return basename(dir) }
    if (plan?.workId === id && plan.series === series && typeof plan.title === 'string') {
      const title = plan.title.trim()
      if (title && title.length <= 150 && !/[\r\n]/.test(title)) return title
    }
  }
  return basename(dir)
}

// Shared delivery convention for series that do not have a dedicated importer.
export function scanDeliveryFolders({ root, directories, read, link, save, platforms }, dedicated = []) {
  const excludedSeries = new Set(['自媒体工作台', ...dedicated])
  for (const seriesDir of directories('')) {
    const series = basename(seriesDir)
    if (series.startsWith('.') || excludedSeries.has(series)) continue
    for (const dir of directories(join(seriesDir, '交付'))) {
      const title = basename(dir)
      if (/^(?:策划|历史版本|素材|参考|模板|预览)$/.test(title)) continue
      const bundle = directories(dir).find(path => basename(path) === '发布包')
      const locations = bundle ? [bundle, dir] : [dir]
      let video
      for (const location of locations) {
        const candidates = readdirSync(join(root, location), { withFileTypes: true })
          .filter(file => file.isFile() && /\.mp4$/i.test(file.name) && !/预览|试剪|抽帧|片段|样片|素材|审看|历史|草稿/.test(file.name))
        const named = candidates.filter(file => [title, '成片', '完整成片'].includes(file.name.slice(0, -4)))
        const selected = named.length === 1 ? named[0] : bundle === location && candidates.length === 1 ? candidates[0] : null
        if (selected) { video = link(join(location, selected.name), '视频成片'); break }
      }
      if (!video) continue
      const asset = (filename, label) => locations.map(location => link(join(location, filename), label)).find(Boolean)
      const channels = {}
      const variant = videoVariants(root, locations, read, link, platforms)
      for (const platform of platforms) {
        const filenames = [platform.name + '发布文案.md', platform.name + '.txt']
        const paths = locations.flatMap(location => filenames.map(name => join(location, name)))
        for (const path of paths) {
          const copyText = read(path).trim()
          if (!copyText) continue
          channels[platform.id] = { status: 'prepared', copyText, copyFile: link(path, '平台文案'), ...variant(platform.id) }
          break
        }
        // An explicit cut also applies when the platform reuses another caption.
        if (!channels[platform.id] && platform.id !== 'stickers') {
          const declared = variant(platform.id, true)
          if (declared) channels[platform.id] = { status: 'pending', ...declared }
        }
      }
      const key = createHash('sha256').update(`${series}/${title}`).digest('hex').slice(0, 20)
      const id = `delivery-${key}`
      save({ id, series, title: deliveryTitle(read, dir, id, series), video, channels, copy: asset('发布.md', '发布文案'),
        cover: asset('cover_16x9.png', '横版封面') ?? asset('封面.png', '封面'),
        covers: [asset('cover_3x4.png', '竖版封面 3:4'), asset('cover_4x3.png', '横版封面 4:3')].filter(Boolean) })
    }
  }
}
