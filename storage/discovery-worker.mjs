import { folderFor } from './tasks.mjs'
import { removalLayout } from './removal-layout.mjs'
import { basePlatform } from '../content-key.mjs'
import { parentPort, workerData } from 'node:worker_threads'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { basename, relative, resolve } from 'node:path'
import { verifyFlow } from './discovery-flow.mjs'
import { pairWhiteboards } from './discovery-whiteboard.mjs'

const { works, assets, projectIds, projectMappings = [], references = [] } = workerData
const root = resolve(workerData.root)
const digest = value => createHash('sha256').update(value).digest('hex')
function canonical(_key, value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value
}
const slash = value => value.replaceAll('\\', '/')
const local = path => slash(relative(root, resolve(root, slash(path))))
const safe = path => path && !path.includes(':') && !path.startsWith('/') &&
  path.split('/').every(part => part && !part.startsWith('.') && !/[. ]$/.test(part)) && path.split('/')[0] !== '自媒体工作台'
const progress = progress => parentPort.postMessage({ progress })
const projects = new Map(), bundles = new Map(), seen = new Set()
const entries = path => readdirSync(resolve(root, path), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
const numbered = name => /^(?:第)?(\d+)(?:期)?[-_](.+)$/.exec(name)
const suffix = /[（(](国内多平台|国内|YouTube Shorts|YouTube字幕|YouTube|海外)版[）)]$/i
const identity = (series, episode, title) => JSON.stringify([series, String(episode).replace(/^0+(?=\d)/, ''), title])
const byId = new Map(works.map(work => [work.id, work]))
const asset = value => {
  const href = typeof value === 'string' ? value : value?.href
  if (!href) return ''
  return href.startsWith('/asset/') ? assets.get(href.slice(7).split(/[?#]/)[0]) : href
}

function project(path, work) {
  if (!safe(path)) throw new Error(`工程路径无效 ${path}`)
  if (!projects.has(path)) {
    const investigation = /^调查视频\/projects\/[^/]+$/.test(path)
    const parts = investigation || work && path.split('/')[1] === '交付' ? null : numbered(basename(path))
    const series = work?.series ?? path.split('/')[0]
    const episode = investigation ? work?.episode ?? '' : parts?.[1] ?? work?.episode ?? numbered(basename(path))?.[1] ?? ''
    const title = parts?.[2] ?? work?.title ?? basename(path)
    projects.set(path, { projectId: 'project-' + digest(path).slice(0, 24), relativePath: path, series, episode, title,
      workIds: [], versions: [], published: 0, total: 0, projectBytes: 0, deliveryBytes: 0,
      reason: '', ...(investigation ? {cacheKind:'webpack'} : {}), supported: investigation || path.split('/')[0] === '海外历史悬疑' && path.split('/').length === 2,
      totalFrames: 0, signature: '' })
  }
  return projects.get(path)
}

// Index the cheap directory level even for a filtered scan. Otherwise a second
// exact match outside the selection could incorrectly turn into a unique match.
function indexFolders() {
  for (const dir of entries('')) {
    if (!dir.isDirectory() || !safe(dir.name) || dir.name === 'node_modules') continue
    const series = dir.name
    let children
    try { children = entries(series) } catch (error) { project(series).reason = error.message; continue }
    for (const child of children) {
      if (!child.isDirectory() || !safe(child.name)) continue
      const path = `${series}/${child.name}`
      if (child.name === '交付') {
        try {
          for (const folder of entries(path)) if (folder.isDirectory() && safe(folder.name) &&
            !/^(?:策划|历史版本|素材|参考|模板|预览)$/.test(folder.name)) bundles.set(`${path}/${folder.name}`, [])
        } catch (error) { project(path).reason = error.message }
      } else if (numbered(child.name) || series === '海外历史悬疑') project(path)
    }
  }
}

function attach(row, work, path) {
  if (row.cacheKind === 'webpack') { row.title = work.title; row.episode = work.episode ?? '' }
  row.workIds.push(work.id)
  row.versions.push({ workId: work.id, title: work.title, relativePath: path })
}

function indexWorks() {
  const explicit = new Map(), owners = new Map(), keys = new Map()
  let invalidMapping = !Array.isArray(projectMappings)
  for (const mapping of invalidMapping ? [] : projectMappings) {
    const path = typeof mapping?.relativePath === 'string' && slash(mapping.relativePath)
    if (!safe(path) || path.split('/').length < 2 || path.split('/')[1] === '交付' || !Array.isArray(mapping.workIds)) {
      invalidMapping = true
      continue
    }
    const row = project(path)
    if (explicit.has(path) || !mapping.workIds.length) row.reason = '工程映射冲突或缺失'
    explicit.set(path, mapping)
    if (mapping.projectId != null && (typeof mapping.projectId !== 'string' || !mapping.projectId.trim())) row.reason = '工程编号无效'
    else if (mapping.projectId) row.projectId = mapping.projectId
    for (const id of mapping.workIds) {
      if (owners.has(id)) owners.get(id).reason = row.reason = '作品映射冲突'
      owners.set(id, row)
      if (!byId.has(id)) row.reason = '映射作品缺失'
    }
  }
  const ids = new Map(), duplicates = new Set(), workIds = new Set()
  for (const work of works) {
    if (workIds.has(work.id)) duplicates.add(work.id)
    workIds.add(work.id)
  }
  for (const row of projects.values()) {
    if (ids.has(row.projectId)) ids.get(row.projectId).reason = row.reason = '工程编号冲突'
    ids.set(row.projectId, row)
    const key = identity(row.series, row.episode, row.title)
    if (!keys.has(key)) keys.set(key, [])
    keys.get(key).push(row)
  }
  for (const work of [...works].sort((a, b) => a.id.localeCompare(b.id))) {
    const media = [work.video, work.cover, work.source, work.copy, ...Object.values(work.channels ?? {}).map(c => c.copyFile)]
      .map(asset).filter(Boolean).map(local).find(safe)
    const parts = media?.split('/') ?? []
    const delivery = parts[1] === '交付' && parts.length > 3 ? parts.slice(0, 3).join('/') : ''
    let row = owners.get(work.id)
    if (delivery) {
      const match = numbered(work.title.replace(suffix, ''))
      const key = identity(work.series, match?.[1] ?? work.episode, match?.[2] ?? work.title.replace(suffix, ''))
      const matches = keys.get(key) ?? []
      if (!row && matches.length === 1 && !explicit.has(matches[0].relativePath)) row = matches[0]
      if (!row) for (const other of matches) other.reason = '交付映射冲突或多解'
      if (row && (parts[0] !== row.relativePath.split('/')[0] || (!owners.has(work.id) &&
          (parts[2] !== work.title || (work.episode && match && Number(work.episode) !== Number(match[1])))))) row.reason = '交付目录与作品映射冲突'
      if (!bundles.has(delivery)) bundles.set(delivery, [])
      bundles.get(delivery).push(work)
    } else if (!row && parts.length >= 3) {
      const depth = ['projects', '辅助素材', 'episodes'].includes(parts[1]) && parts.length >= 4 ? 3 : 2
      row = project(parts.slice(0, depth).join('/'), work)
    }
    if (!row && delivery) row = project(delivery, work)
    if (!row) row = project(`未定位/${digest(String(work.id)).slice(0, 20)}`, work)
    attach(row, work, delivery || row.relativePath)
  }
  for (const [path, list] of bundles) {
    if (!list.length) project(path).reason = '未登记交付包'
    if (list.length > 1) for (const row of projects.values()) {
      if (row.versions.some(v => v.relativePath === path)) row.reason = '交付包关联多件作品'
    }
  }
  for (const row of projects.values()) {
    if (invalidMapping) row.reason = '工程映射格式或路径无效'
    if (row.workIds.some(id => duplicates.has(id))) row.reason = '作品编号重复'
    const channels = new Map()
    for (const id of row.workIds) {
      const record = byId.get(id).channels ?? {}
      if (row.supported && !Object.keys(record).length) row.reason ||= '平台状态缺失'
      for (const [platform, channel] of Object.entries(record)) {
        const status = channel?.status
        if (row.supported && !['prepared', 'published'].includes(status)) row.reason ||= `${platform} 状态不可清理 (${status || '未知'})`
        if (row.supported && channels.has(platform) && channels.get(platform) !== status) row.reason ||= `${platform} 状态冲突`
        channels.set(platform, status)
      }
    }
    row.total = new Set([...channels.keys()].map(basePlatform)).size
    row.published = new Set([...channels].filter(([,status]) => status === 'published').map(([key]) => basePlatform(key))).size
  }
  return explicit
}

// Keep only file identities for accounting. Cache contents never enter the
// dependency map. A directory/link failure is local to the affected project.
function inventory(path, files, row, field) {
  function walk(dir) {
    for (const entry of entries(dir)) {
      const name = `${dir}/${entry.name}`
      if (entry.isSymbolicLink()) { row.reason ||= `存在链接 ${name}`; continue }
      if (entry.isDirectory()) { walk(name); continue }
      const stat = lstatSync(resolve(root, name), { bigint: true })
      if (!stat.isFile()) { row.reason ||= `非普通文件 ${name}`; continue }
      const id = `${stat.dev}:${stat.ino}`
      if (!seen.has(id)) { seen.add(id); row[row.cacheKind === 'webpack' && name.startsWith(row.relativePath+'/outputs/') ? 'deliveryBytes' : field] += Number(stat.size) }
      if (row.supported && !name.startsWith(`${row.relativePath}/${folderFor(row)}/`)) files.set(name, stat)
    }
  }
  let dir = root
  for (const part of path.split('/')) {
    dir = resolve(dir, part)
    if (!lstatSync(dir).isDirectory()) throw new Error(`目录缺失或为链接 ${path}`)
  }
  if (relative(dir, realpathSync.native(dir))) throw new Error(`目录真实路径不一致 ${path}`)
  walk(path)
}

function referencedPaths() {
  const paths = new Set()
  function visit(value) {
    if (typeof value === 'string') {
      const path = asset(value)
      if (!path || !/[\\/]/.test(path) || /[\r\n]/.test(path)) return
      paths.add(local(path).toLowerCase())
    } else if (value instanceof Map || value instanceof Set) {
      for (const child of value.values()) visit(child)
    } else if (value && typeof value === 'object') Object.values(value).forEach(visit)
  }
  for (const path of assets.values()) visit(path)
  visit(works)
  visit(references)
  return [...paths]
}

progress('正在关联作品和交付目录')
indexFolders()
const explicit = indexWorks(), refs = referencedPaths()
const all = [...projects.values()]
const selected = row => !projectIds || projectIds.includes(row.projectId)
const builds = pairWhiteboards({ root, rows: all, selected, videoOf: id => {
  const path = asset(byId.get(id)?.video)
  return path && local(path)
} })
// A purge requires a one-to-one, reproducible catalog identity. A media
// reference or a title alone never grants ownership of its parent directory.
function purgeScope(row) {
  if (row.workIds.length !== 1 || row.versions.length !== 1 || !safe(row.relativePath)) return
  const [id]=row.workIds, work=byId.get(id), path=row.relativePath
  const colab=/^Google Colab Studio\/(\d+)-(.+)$/.exec(path)
  const bundle=/^([^/]+)\/交付\/([^/]+)$/.exec(path)
  if (colab) {
    if (id!==`colab-${colab[1].padStart(2,'0')}` || work.title!==colab[2] || work.episode!==colab[1].padStart(2,'0')) return
  } else if (!bundle || work.series!==bundle[1] || work.title!==bundle[2] ||
    id!==`delivery-${digest(`${bundle[1]}/${bundle[2]}`).slice(0,20)}`) return
  const overlaps = other => {
    const a=other.toLowerCase(), b=path.toLowerCase()
    return a===b || a.startsWith(b+'/') || b.startsWith(a+'/')
  }
  let reason=row.reason
  if (!work.title?.trim() || row.versions[0].relativePath!==path || !Array.isArray(projectMappings) || explicit.has(path) ||
    all.some(other => other!==row && (other.projectId===row.projectId || other.workIds.includes(id) ||
      [other.relativePath,...other.versions.map(v=>v.relativePath)].some(overlaps)))) reason='目录归属重叠或关联多个作品'
  if (colab && entries('Google Colab Studio').filter(e=>e.isDirectory() && Number(/^(\d+)-/.exec(e.name)?.[1])===Number(colab[1])).length!==1)
    reason='同一期存在多个工程目录'
  return {roots:[path],workId:id,reason}
}
const rows = all.filter(selected)
for (const row of rows) {
  progress(`正在统计 ${row.relativePath}`)
  const files = new Map(), bindings = new Map()
  const versions = row.workIds.map(id => byId.get(id))
  try {
    if (!row.relativePath.startsWith('未定位/')) {
      const deliveryOnly = row.relativePath.split('/')[1] === '交付'
      inventory(row.relativePath, files, row, deliveryOnly ? 'deliveryBytes' : 'projectBytes')
      if (builds.has(row)) inventory(builds.get(row), files, row, 'projectBytes')
      for (const path of new Set(row.versions.map(v => v.relativePath))) {
        if (path !== row.relativePath) inventory(path, files, row, 'deliveryBytes')
      }
    }
    const scope=purgeScope(row)
    if (scope) row.purge=scope
    const layout = removalLayout(row, builds.get(row), entries, all)
    if (layout) row.removal=layout
    if (row.supported) {
      const cache = `${row.relativePath}/${folderFor(row)}`.toLowerCase()
      if (refs.some(path => path === cache || path.startsWith(cache + '/'))) row.reason ||= row.cacheKind==='webpack' ? '编译缓存被工作台媒体引用' : '时间轴缓存被工作台媒体引用'
      progress(`正在校验 ${row.relativePath}`)
      await verifyFlow({ root, row, versions, asset, files, bindings })
      if (!layout && row.cacheKind !== 'webpack' && versions.length === 1) {
        const verified = removalLayout(row, builds.get(row), entries, all, true)
        if (verified) row.removal = verified
      }
    }
  } catch (error) { row.reason ||= error.message }
  if (!row.supported) row.reason = '未适配' + (row.reason ? `，${row.reason}` : '')
  else if (row.cacheKind !== 'webpack' && !row.published) row.reason ||= '尚无已发布平台'
  row.signature = digest(JSON.stringify([row.projectId, row.relativePath, explicit.get(row.relativePath), row.versions,
    versions, [...bindings].sort(([a], [b]) => a.localeCompare(b)), row.reason], canonical))
}
parentPort.postMessage({ rows })
