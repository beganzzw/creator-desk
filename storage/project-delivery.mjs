import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { copyForPlatform, publishMaterial } from '../publish-material.mjs'
import { basePlatform } from '../content-key.mjs'

const run = promisify(execFile)
const check = (ok, message) => { if (!ok) throw new Error(message) }
const text = value => typeof value === 'string' && value.trim()
const slash = path => path.replaceAll('\\', '/')
const key = path => slash(path).toLowerCase()
const inside = (path, dir) => key(path) === key(dir) || key(path).startsWith(key(dir) + '/')
const identity = st => [st.dev, st.ino, st.birthtimeNs, st.size, st.mtimeNs, st.ctimeNs, st.nlink].join(':')
function canonical(_, value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value
}

function local(name) {
  check(text(name) && slash(name).split('/').every(part => part && !/[. ]$|[:\x00-\x1f]/.test(part)), `工作区相对路径无效或越界 ${name}`)
  return slash(name)
}

async function probe(path) {
  try {
    const { stdout, stderr } = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,avi',
      '-select_streams', 'V:0', '-count_packets', '-show_entries', 'stream=width,height,nb_frames,nb_read_packets:format=duration', '-of', 'json', path],
    { windowsHide: true, timeout: 60000 })
    const { streams: [stream], format } = JSON.parse(stdout)
    if (!stderr && format.duration > 0 && stream?.width > 0 && stream.height > 0 && stream.nb_read_packets > 0 &&
        (!Number(stream.nb_frames) || Number(stream.nb_frames) === Number(stream.nb_read_packets))) return
  } catch { /* Include the affected delivery in the error. */ }
  throw new Error(`ffprobe 无法完整读取视频 ${path}`)
}

async function hashFile(path, before) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const hash = createHash('sha256')
    const unchanged = async () => check(identity(await file.stat({ bigint: true })) === before, `校验期间文件变化 ${path}`)
    await unchanged()
    for await (const chunk of file.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 })) hash.update(chunk)
    await unchanged()
    return hash.digest('hex')
  } finally { await file.close() }
}

const roles = new Map(Object.entries({ video: '视频', cover: '封面', covers: '封面', copy: '文案', copyFile: '文案',
  subtitle: '字幕', subtitles: '字幕', captions: '字幕', subtitleFile: '字幕', images: '图片', assets: '附件' }))

// Only the removal workflow supplies roots and keep. Roots may already be absent at readback.
export async function verifyDelivery({ root, row, catalog }) {
  try {
    const works = catalog?.data?.works, assets = catalog?.assets
    check(Array.isArray(works) && assets instanceof Map, '作品目录或素材索引缺失')
    const ids = row?.workIds
    check(Array.isArray(ids) && ids.length && ids.every(text) && new Set(ids).size === ids.length, '工程作品编号缺失或重复')
    const selected = [...ids].sort().map(id => {
      const matches = works.filter(w => w.id === id)
      check(matches.length === 1, `作品缺失或编号重复 ${id}`)
      return matches[0]
    })
    const paths = field => {
      const list = row.removal?.[field]
      check(Array.isArray(list) && list.length, `工程路径清单缺失 ${field}`)
      return list.map(local).sort()
    }
    const roots = paths('roots'), keep = paths('keep'), all = [...roots, ...keep]
    for (const [i, path] of all.entries()) {
      check(!all.slice(i + 1).some(other => inside(path, other) || inside(other, path)), `待删或保留路径重叠 ${path}`)
    }
    const base = realpathSync.native(root)
    const absolute = name => resolve(base, name)
    const stats = new Map()
    function inspect(name, optional = false) {
      let prefix = '', st
      for (const part of name.split('/')) {
        prefix = prefix ? prefix + '/' + part : part
        st = stats.get(prefix)
        if (!st) {
          const path = absolute(prefix)
          st = lstatSync(path, { bigint: true, throwIfNoEntry: false })
          if (!st && optional) return
          check(st, `文件或目录缺失 ${prefix}`)
          check(!st.isSymbolicLink() && !relative(path, realpathSync.native(path)), `路径含链接或越界 ${prefix}`)
          check(st.isDirectory() || st.isFile(), `非普通文件或目录 ${prefix}`)
          stats.set(prefix, st)
        }
        check(prefix === name || st.isDirectory(), `路径父级不是目录 ${prefix}`)
      }
      return st
    }
    for (const dir of roots) inspect(dir, true)
    const bindings = new Map()
    function reference(value, label) {
      const href = typeof value === 'string' ? value : value?.href ?? value?.path
      check(text(href), `${label} 引用缺失`)
      const path = href.startsWith('/asset/') ? assets.get(href.slice(7).split(/[?#]/)[0]) : href
      check(text(path), `${label} 素材无法解析 ${href}`)
      check(!/[\r\n]/.test(path) && !slash(path).split('/').includes('..'), `${label} 引用路径越界 ${path}`)
      const name = local(isAbsolute(slash(path)) ? relative(base, slash(path)) : path)
      check(!roots.some(dir => inside(name, dir)), `${label} 引用了待删工程 ${name}`)
      inspect(name, true)
      return name
    }
    // Include assets registered during catalog construction and raw platform override paths
    // even when a missing file prevented registration of its /asset/ link.
    for (const path of new Set(assets.values())) reference(path, '工作台素材')
    const media = new Map()
    function visit(value, label, scope, role = '') {
      if (value == null || value === '') return
      if (Array.isArray(value)) {
        for (const item of value) {
          if (scope && role) check(item, `${label} 登记素材缺失`)
          visit(item, label, scope, role)
        }
        return
      }
      if (typeof value === 'object' && !Object.hasOwn(value, 'href') && !(role && Object.hasOwn(value, 'path'))) {
        check(!role || Object.values(value).some(Boolean), `${label} 登记素材缺失`)
        for (const [field, child] of Object.entries(value)) {
          visit(child, `${label}.${field}`, scope, roles.get(field) || role)
        }
        return
      }
      if (!role && typeof value !== 'object') {
        if (typeof value !== 'string' || /[\r\n]/.test(value) || /^https?:\/\//i.test(value)) return
        if (!isAbsolute(value) && !/\.(?:path|source|\w+Path|\w+File)$/i.test(label) &&
            !roots.some(dir => inside(value, dir))) return
      }
      const name = reference(value, label)
      if (!scope) return
      const st = inspect(name)
      check(st.isFile() && st.size > 0n, `${label} ${role}文件缺失或为空 ${name}`)
      bindings.set(typeof value === 'string' ? value : value.href ?? value.path, name)
      if (!role) return
      check(scope.some(dir => inside(name, dir)), `${label} ${role}不在该版本保留交付目录 ${name}`)
      check(st.nlink === 1n, `${role}存在硬链接，交付不独立 ${name}`)
      if (!media.has(name)) media.set(name, { kinds: new Set(), hashes: new Set() })
      media.get(name).kinds.add(role)
      if (value.sha256) media.get(name).hashes.add(value.sha256)
    }
    for (const work of works) {
      const version = row.versions?.find(v => v.workId === work.id)?.relativePath
      const folder = version && keep.find(dir => key(dir) === key(version))
      visit(work, work.id, selected.includes(work) ? (folder ? [folder] : keep) : null)
    }

    const movies = new Set()
    for (const work of selected) {
      const label = work.title || work.id
      check(work.video, `${label} 缺少独立视频`)
      const video = reference(work.video, label)
      const movie = key(video)
      check(!movies.has(movie), `${label} 与其他版本共用成片，交付不独立`)
      movies.add(movie)
      if (work.cover) reference(work.cover, label)
      else {
        // Absence alone is not proof. Pin the exact historical export and publication.
        const record = catalog.coverlessDeliveries?.[work.id]
        const channel = work.channels?.[record?.platform]
        check(work.cover == null && record?.video === video && /^[a-f0-9]{64}$/.test(record.sha256) &&
          text(record.url) && channel?.status === 'published' && channel.url === record.url &&
          Object.keys(work.channels).length === 1 && !work.covers?.length && !channel.cover && !channel.covers?.length &&
          !Object.values(work.platformMaterials ?? {}).some(m => m.cover || m.covers?.length || m.paths?.cover) &&
          !inspect(local(`${row.relativePath}/封面`), true), `${label} 缺少封面，未核实该交付版本无需独立封面`)
        media.get(video).hashes.add(record.sha256)
      }
      const channels = Object.entries(work.channels ?? {})
      check(channels.length, `${label} 缺少渠道状态`)
      for (const [platform, record] of Object.entries(work.platformMaterials ?? {})) {
        for (const [field, path] of Object.entries(record.paths ?? {})) {
          if (path) check(record[field] && key(reference(record[field], label)) === key(reference(path, label)), `${label} ${platform} 平台素材无效 ${field}`)
        }
      }
      for (const [platform, channel] of channels) {
        const where = `${label} ${platform}`
        check(['prepared', 'published'].includes(channel?.status), `${where} 渠道状态不可删除工程 (${channel?.status || '未知'})`)
        check(!channel.assetErrors?.length, `${where} 素材异常 ${channel.assetErrors}`)
        const written = ['image_set', 'article'].includes(channel.contentType)
        if (written) {
          check(text(channel.title) && text(channel.body), `${where} 图文标题或正文缺失`)
          check(Array.isArray(channel.images) && (channel.contentType === 'article' || channel.images.length), `${where} 图文图片缺失`)
        }
        const override = work.platformMaterials?.[basePlatform(platform)]
        let draft = channel
        if (!written && (override?.copy || (!text(channel.copyText) && !text(channel.body)))) {
          const copy = override?.copy ?? channel.copyFile ?? work.copy
          check(copy, `${where} 文案缺失`)
          const source = readFileSync(absolute(reference(copy, where)), 'utf8')
          const shared = !override?.copy && !channel.copyFile && channels.some(([, other]) => other?.copyFile?.href && other.copyFile.href === copy.href)
          draft = { ...channel, body: '', copyText: copyForPlatform(source, platform, shared) }
        }
        const { title, body } = publishMaterial(work, draft)
        check(text(title) && text(body), `${where} 文案标题或正文缺失`)
      }
    }

    const hashes = new Map(), tree = new Map()
    async function walk(name) {
      const st = inspect(name), path = absolute(name)
      tree.set(name, identity(st))
      if (st.isDirectory()) {
        for (const child of readdirSync(path).sort()) await walk(local(`${name}/${child}`))
        return
      }
      check(st.nlink === 1n, `保留文件存在硬链接 ${name}`)
      hashes.set(name, await hashFile(path, identity(st)))
    }
    for (const dir of keep) await walk(dir)
    const byName = new Map([...hashes].map(([name, hash]) => [key(name), hash]))
    for (const [name, { kinds, hashes: expected }] of media) {
      const path = absolute(name), hash = byName.get(key(name))
      check(hash && [...expected].every(value => value === hash), `登记素材哈希不符 ${name}`)
      if (kinds.has('视频')) await probe(path)
      if (kinds.has('封面') || kinds.has('图片')) {
        try { await sharp(path, { failOn: 'warning' }).resize(1, 1).raw().toBuffer() }
        catch { throw new Error(`封面或图片损坏 ${name}`) }
      }
      if (kinds.has('文案') || kinds.has('字幕')) {
        check(text(readFileSync(path, 'utf8')), `文案或字幕为空 ${name}`)
      }
    }
    for (const [name, before] of tree) {
      const path = absolute(name)
      check(identity(lstatSync(path, { bigint: true })) === before && !relative(path, realpathSync.native(path)), `校验期间交付变化 ${name}`)
    }
    const keepHashes = Object.fromEntries(hashes)
    const signature = createHash('sha256').update(JSON.stringify([roots, keep, selected, Object.fromEntries(bindings),
      Object.fromEntries(tree), keepHashes], canonical)).digest('hex')
    const result = { signature, keepHashes }
    if (roots.some(r => r.startsWith('ai知识大赏/白板/build/'))) {
      // Appending evidence changes ancestor timestamps. Keep every other identity exact.
      result.inventory = Object.fromEntries(tree)
      result.references = createHash('sha256').update(JSON.stringify([selected, Object.fromEntries(bindings)], canonical)).digest('hex')
    }
    return result
  } catch (error) {
    throw new Error(`交付校验失败，${error.message}`, { cause: error })
  }
}
