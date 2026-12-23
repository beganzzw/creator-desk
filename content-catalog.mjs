import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectMaterial } from './work-edition-assets.mjs'
import { scanWechatImages } from './wechat-images.mjs'
import { wechatImageCopy } from './publish-material.mjs'

const names = {
  douyin: ['抖音'], xhs: ['小红书'], channels: ['微信视频号', '视频号'], wechat: ['微信公众号', '公众号'],
  bilibili: ['B站', '哔哩哔哩'], kuaishou: ['快手'], youtube: ['YouTube'], zhihu: ['知乎'],
}
const types = {
  image_set: { label: '图文', dirs: ['图文', '图片组', '纯图片'], ids: Object.keys(names) },
  article: { label: '文章', dirs: ['文章'], ids: ['wechat', 'xhs', 'bilibili', 'zhihu'] },
}
const key = (id, type) => `${id}__${type}`
const digest = value => createHash('sha256').update(value).digest('hex')
const exists = path => lstatSync(path, { throwIfNoEntry: false })
const aliases = id => [id, ...names[id]]
function variants(dir, choices) {
  const paths = choices.map(name => join(dir, name)).filter(exists)
  // YouTube and youtube may be the same entry on a case-insensitive volume.
  return paths.filter((path, i) => !paths.slice(0, i).some(other => !relative(other, path)))
}

export function contentPlatforms(platforms) {
  return Object.entries(types).flatMap(([contentType, { ids, label }]) => ids.map(basePlatform => ({
    id: key(basePlatform, contentType), name: `${platforms.find(p => p.id === basePlatform).name} · ${label}`, basePlatform, contentType,
  })))
}

export function missingContent(contentType) {
  return { contentType, status: 'pending', title: '', body: '', copyText: '', materialKey: '', images: [],
    assetErrors: [`缺少${types[contentType].label}素材目录。`] }
}

function safePath(path, directory) {
  const stat = exists(path)
  if (!(directory ? stat?.isDirectory() : stat?.isFile()) || relative(path, realpathSync.native(path))) throw Error(`${basename(path)} 路径不安全或不可用。`)
  return path
}

function one(paths) {
  if (paths.length > 1) throw Error(`素材冲突：${paths.map(path => basename(path)).join('、')}。`)
  return paths[0]
}

// Use the original gallery decoder and visual receipt sampling on exactly the bytes hashed here.
const decoder = fileURLToPath(new URL('./wechat-images.mjs', import.meta.url))
const decoded = new Map()
function decode(blobs) {
  const pending = [...blobs].filter(([hash]) => !decoded.has(hash))
  if (!pending.length) return
  const input = Buffer.concat(pending.flatMap(([, bytes]) => {
    const size = Buffer.alloc(4)
    size.writeUInt32BE(bytes.length)
    return [size, bytes]
  }))
  const result = JSON.parse(execFileSync(process.execPath, [decoder, '--decode'], { input, timeout: 30000, windowsHide: true }))
  pending.forEach(([hash], i) => decoded.set(hash, result[i]))
  while (decoded.size > 512) decoded.delete(decoded.keys().next().value)
}

function readImages(root, folder, files, link) {
  const blobs = new Map()
  const images = files.map((name, i) => {
    const file = safePath(join(folder, name), false)
    const checked = inspectMaterial(root, relative(root, file), 'cover', folder, true)
    if (!checked) throw Error(`${name} 图片无效。`)
    try {
      if (fstatSync(checked.fd).size > 104857600) throw Error(`${name} 超过 100 MB。`)
      const bytes = readFileSync(checked.fd)
      const sha256 = digest(bytes)
      if (blobs.has(sha256)) throw Error(`${name} 图片内容重复。`)
      blobs.set(sha256, bytes)
      return { order: i + 1, name: basename(name), sha256, path: checked.path }
    } finally { closeSync(checked.fd) }
  })
  decode(blobs)
  return images.map(({ path, ...image }) => {
    const meta = decoded.get(image.sha256)
    const asset = meta && link(path, image.name, 'cover')
    if (!asset) throw Error(`${image.name} 无法解码或已失效。`)
    return { ...image, ...meta, ...asset }
  })
}

// Article covers are display assets. Never add them to the ordered upload list.
const generalCovers = [
  ['cover_16x9', '横版封面 16:9'], ['封面', '通用封面'], ['cover', '通用封面'],
  ['cover_4x3', '横版封面 4:3'], ['封面-4x3', '横版封面 4:3'],
  ['cover_3x4', '竖版封面 3:4'], ['封面-3x4', '竖版封面 3:4'],
]
const wechatCovers = ['封面_900x383', 'cover_900x383', 'cover_235x100'].map(name => [name, '公众号首图 2.35:1'])
const coverNames = new Map([...wechatCovers, ...generalCovers])
const coverStem = name => /^(.+)\.(?:png|jpe?g|webp)$/i.exec(name)?.[1].toLowerCase()
function coversOnly(folder) {
  const files = readdirSync(safePath(folder, true))
  return files.length > 0 && files.every(name => coverNames.has(coverStem(name)))
}
function coverReader(root, link) {
  const cache = new Map()
  return (folder, errors) => {
    if (!cache.has(folder)) {
      const items = [], problems = []
      try {
        if (exists(folder)) for (const name of readdirSync(safePath(folder, true)).sort()) {
          const stem = coverStem(name)
          if (!coverNames.has(stem)) continue
          try {
            const [{ href, width, height, sha256 }] = readImages(root, folder, [name], link)
            items.push({ href, name, title: coverNames.get(stem), width, height, sha256, stem })
          } catch { problems.push(`封面 ${name} 路径不安全或无法解码。`) }
        }
      } catch { problems.push(`封面目录 ${basename(folder)} 路径不安全或不可用。`) }
      cache.set(folder, { items, problems })
    }
    const { items, problems } = cache.get(folder)
    errors.push(...problems)
    return items
  }
}

function articleCovers(root, delivery, channels, link) {
  const read = coverReader(root, link)
  const base = join(delivery, '文章')
  for (const id of types.article.ids) {
    const channel = channels[key(id, 'article')]
    if (!channel) continue
    const own = names[id].map(name => join(delivery, `${name}文章`))
    if (id === 'wechat') own.unshift(join(delivery, '公众号图文'), join(delivery, '微信公众号图文'))
    own.push(...aliases(id).map(name => join(base, name)))
    const priority = (id === 'wechat' ? [...wechatCovers, ...generalCovers] : [...generalCovers, ...wechatCovers]).map(([stem]) => stem)
    const folders = [...own, join(base, '共享'), join(base, '通用'), base, delivery]
    const errors = []
    const candidates = folders.flatMap(folder => [...read(folder, errors)].sort((a,b) => priority.indexOf(a.stem) - priority.indexOf(b.stem)))
    channel.covers = candidates.map(({ stem, ...cover }) => cover)
    channel.cover = channel.covers[0] ?? null
    if (errors.length) {
      channel.assetErrors.push(...new Set(errors))
      channel.status = 'pending'
      channel.materialKey = ''
    }
  }
}

export function fillContentCover(work, root, link, delivery) {
  if (work.video || work.cover) return
  const channels = Object.values(work.channels ?? {})
  const articles = channels.filter(c => c.contentType === 'article')
  const gallery = channels.find(c => c.contentType === 'image_set' && c.images?.[0]?.order === 1)
  if (!articles.length && !gallery) return
  let covers = articles.flatMap(c => c.covers ?? [])
  if (!articles.length && delivery) {
    const errors = []
    covers = coverReader(root, link)(delivery, errors).map(({ stem, ...cover }) => cover)
    if (errors.length) work.coverErrors = errors
  }
  const unique = [...new Map(covers.map(c => [c.href, c])).values()]
  work.cover = unique.shift() ?? (!articles.length && gallery ? { href: gallery.images[0].href, title: '图组首图' } : null)
  work.covers = unique
}

function originals(dir) {
  const folder = one(variants(dir, ['独立原图', '原图', '图片', '六张图', '共享原图']))
  const path = folder ? safePath(folder, true) : dir
  const files = readdirSync(path).filter(name => /^\d+.*\.(png|jpe?g|webp)$/i.test(name) && !/预览|拼板|拼图总览|联系表|视频封面|文章插图|preview|contact[-_ ]?sheet/i.test(name))
  if (!folder && !files.length) return null
  files.sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
  for (const [i, file] of files.entries()) {
    if (file.match(/^\d+/)[0] !== String(i + 1).padStart(2, '0')) throw Error(`${file} 原图编号须从 01 连续且唯一。`)
  }
  return { path, files }
}

function articleImages(body) {
  const files = []
  const rest = body.replace(/!\[[^\]\n]*\]\(([^)\n]+)\)/g, (_, ref) => {
    const file = ref.replace(/^\.\//, '')
    if (!/^(?:(?:图片|插图|原图)\/)?[^./\\:][^/\\:]*\.(png|jpe?g|webp)$/i.test(file)) throw Error('文章插图须为本稿目录内的图片。')
    files.push(file)
    return ''
  })
  if (/!\[|<img\b/i.test(rest)) throw Error('文章插图引用无效。')
  return files
}

function articleFolder(refs, folders) {
  // Select a whole illustration set. A partial override must never mix two editions.
  for (const folder of folders.filter(Boolean)) {
    safePath(folder, true)
    if (refs.some(ref => exists(join(folder, ref.split('/')[0])))) return folder
  }
  throw Error('缺少文章引用的插图。')
}

const headingIds = new Map(Object.keys(names).flatMap(id => aliases(id).map(name => [name.toLowerCase(), id])))
function section(text, id) {
  const headings = [...text.matchAll(/^##[ \t]+(.+)$/gm)].map(match => ({
    index: match.index, start: match.index + match[0].length,
    id: headingIds.get(match[1].trim().replace(/(?:发布文案|文案|正文)$/, '').toLowerCase()),
  }))
  if (!headings.some(item => item.id)) return text
  const matches = headings.filter(item => item.id === id)
  if (!matches.length) return null
  if (matches.length > 1) throw Error('平台文案分节重复。')
  const [item] = matches
  return text.slice(item.start, headings.find(other => other.index > item.index && other.id)?.index).trim()
}

function fields(text, type) {
  const normalized = text.replace(/^#[ \t]+([^\n]+)/, '标题：$1').replace(/^\*\*(标题|正文|主用标题)[:：]?\*\*[ \t：:]*/gm, '$1：')
  if (type === 'image_set') return wechatImageCopy(`## 微信公众号\n${normalized}`)
  const match = normalized.match(/^(?:标题|主用标题)[ \t]*[：:][ \t]*([^\n]+)\n([\s\S]*)$/)
  const title = match?.[1].trim() ?? ''
  const body = match?.[2].trim().replace(/^正文[ \t]*[：:]\s*/, '') ?? ''
  return { title, body, copyText: title && body ? `标题：${title}\n\n${body}` : '' }
}

function scanVariant(root, base, id, type, link, dedicated = false, skipShared = false) {
  const channel = missingContent(type)
  const errors = channel.assetErrors = []
  try {
    safePath(base, true)
    const own = dedicated ? base : one(variants(base, aliases(id)))
    if (own) safePath(own, true)
    const sharedDirs = dedicated ? [] : variants(base, ['共享', '通用'])
    const shared = one(type === 'article' ? sharedDirs.filter(dir => !coversOnly(dir)) : sharedDirs)
    const files = type === 'article' ? ['文章.md', '图文.md', '正文.md', '发布.md'] : ['发布.md', '文案.md', '图文.md', '发布文案.md']
    const flat = dedicated ? [] : variants(base, aliases(id).flatMap(name => [`${name}.md`, `${name}发布文案.md`, `${name}.txt`]))
    const specific = one([...flat, ...(own ? variants(own, files) : [])])
    if (type === 'article' && own && coversOnly(own) && (dedicated || skipShared)) return null
    if (skipShared && !own && !specific) return null
    const copy = specific || (shared && one(variants(safePath(shared, true), files))) || one(variants(base, files))
    let text
    if (copy) {
      const checked = inspectMaterial(root, relative(root, safePath(copy, false)), 'copy', dirname(copy))
      if (!checked) throw Error(`${basename(copy)} 文案无效。`)
      text = section(checked.text.replace(/<!--[^]*?(?:-->|$)/g, '').replace(/\r\n?/g, '\n').trim(), id)
      if (text == null && !own && !specific) return null
      channel.copyFile = link(copy, '平台文案', 'copy')
    } else if (!own && !shared && (type === 'article' || !originals(base))) return null
    Object.assign(channel, fields(text ?? '', type))
    if (!channel.title || !channel.body) errors.push('缺少有效标题或正文。')
    if (type === 'image_set') {
      const group = (own && originals(own)) || (shared && originals(safePath(shared, true))) || (!dedicated && originals(base))
      if (!group?.files.length) errors.push('缺少编号原图。')
      else channel.images = readImages(root, group.path, group.files, link)
      if (id === 'wechat' && (channel.title.length > 20 || channel.body.length > 1000 || channel.images.length > 20)) errors.push('公众号贴图超过 20 字标题、1000 字描述或 20 张原图限制。')
    } else if (copy) {
      const refs = articleImages(channel.body)
      if (refs.length) {
        const folder = articleFolder(refs, [own, shared, base])
        channel.images = readImages(root, folder, refs, link)
      }
    }
    if (!errors.length) {
      channel.materialKey = digest(JSON.stringify([type, channel.title, channel.body, channel.images.map(image => [image.order, image.sha256])]))
      channel.status = 'prepared'
    }
  } catch (error) {
    errors.push(error.code || error.cmd ? '素材路径不安全、无法读取或解码失败。' : error.message)
  }
  return channel
}

export function scanContentChannels(root, dir, link) {
  const channels = {}
  const add = (id, type, channel) => {
    if (!channel) return
    const name = key(id, type)
    channels[name] = channels[name] ? { ...missingContent(type), assetErrors: ['同渠道存在多个素材目录。'] } : channel
  }
  add('wechat', 'image_set', scanWechatImages(root, dir, link))
  const delivery = resolve(root, dir)
  for (const [type, { dirs, ids }] of Object.entries(types)) {
    const common = variants(delivery, dirs)
    for (const id of ids) {
      const folders = names[id].flatMap(name => type === 'article' ? [`${name}文章`] : [`${name}图文`, `${name}纯图片`])
      if (id === 'wechat' && type === 'article') folders.push('公众号图文', '微信公众号图文')
      for (const base of variants(delivery, folders)) {
        if (type === 'image_set' && ['公众号纯图片', '公众号图文', '微信公众号图文'].includes(basename(base))) continue
        add(id, type, scanVariant(root, base, id, type, link, true))
      }
      const hasDedicated = Boolean(channels[key(id, type)])
      for (const base of common) add(id, type, scanVariant(root, base, id, type, link, false, hasDedicated))
    }
  }
  articleCovers(root, delivery, channels, link)
  return channels
}

// Match delivery-catalog's stable id, including when a video is added or removed later.
export function scanContentFolders({ root, directories, link, save, works }, dedicated) {
  for (const series of directories('')) {
    if (series.startsWith('.') || series === '自媒体工作台' || dedicated.includes(series)) continue
    for (const dir of directories(join(series, '交付'))) {
      const title = basename(dir)
      if (/^(?:策划|历史版本|素材|参考|模板|预览)$/.test(title)) continue
      const channels = scanContentChannels(root, dir, link)
      if (!Object.keys(channels).length) continue
      const id = `delivery-${digest(`${series}/${title}`).slice(0, 20)}`
      const work = works.get(id)
      const target = work ?? { id, series, title, video: null, channels }
      if (work) Object.assign(work.channels, channels)
      fillContentCover(target, root, link, resolve(root, dir))
      if (!work) save(target)
    }
  }
}
