import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { extname, isAbsolute, relative, resolve } from 'node:path'


export function contentHash(path, size) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(1024 * 1024)
    let offset = 0, read
    while ((read = readSync(fd, chunk, 0, chunk.length, offset)) > 0) { hash.update(chunk.subarray(0, read)); offset += read }
    return offset === Number(size) ? hash.digest('hex') : ''
  } finally { closeSync(fd) }
}

export const materialLabels = { video: '成片', cover: '封面', copy: '文案' }
const extensions = { video: ['.mp4'], cover: ['.png', '.jpg', '.jpeg', '.webp'], copy: ['.txt', '.md'] }
const privatePart = /(?:^|[._ -])(?:自媒体工作台|creator-desk|node_modules|private|secrets?|credentials?|auth|cookies?|passwords?|api[_-]?keys?|access[_-]?tokens?|refresh[_-]?tokens?)(?:$|[._ -])|私密|隐私|密码|密钥|凭据/i
const privateFile = /^(?:agents|skill|id_rsa|id_ed25519|tokens?)(?:$|\.(?:md|txt)$)/i

function publicRelative(path) {
  if (!path || isAbsolute(path) || /[\x00-\x1f:]/.test(path)) return false
  const parts = path.split(/[\\/]/)
  return parts.every(part => part && !part.startsWith('.') && !/[. ]$/.test(part) && !privatePart.test(part)) && !privateFile.test(parts.at(-1))
}

function mediaHeader(fd, ext) {
  const header = Buffer.alloc(12)
  if (readSync(fd, header, 0, header.length, 0) < header.length) return false
  if (ext === '.mp4') return header.toString('ascii', 4, 8) === 'ftyp'
  if (ext === '.png') return header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  if (ext === '.webp') return header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP'
  return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff
}

function readAt(fd, offset, length) {
  const buffer = Buffer.alloc(length)
  return readSync(fd, buffer, 0, length, offset) === length ? buffer : null
}

// Walk ISO-BMFF boxes in [start, end). A truncated or overlapping layout fails.
function forEachBox(fd, start, end, visit, depth = 0) {
  if (depth > 6) return false
  let offset = start
  while (offset + 8 <= end) {
    const header = readAt(fd, offset, 8)
    if (!header) return false
    let size = header.readUInt32BE(0)
    const type = header.toString('latin1', 4, 8)
    let payload = offset + 8
    if (size === 1) {
      const large = readAt(fd, offset + 8, 8)
      if (!large) return false
      const wide = large.readBigUInt64BE(0)
      if (wide > BigInt(Number.MAX_SAFE_INTEGER)) return false
      size = Number(wide)
      payload = offset + 16
    } else if (size === 0) {
      size = end - offset
    }
    if (size < payload - offset || offset + size > end) return false
    visit(type, payload, offset + size, depth)
    offset += size
  }
  return offset === end
}

// A valid MP4 must expose a moov box with at least one video and one audio track.
export function inspectVideoStructure(fd, size) {
  const handlers = new Set()
  let moov = false
  let layout = true
  layout = forEachBox(fd, 0, size, (type, start, end, depth) => {
    if (type !== 'moov') return
    moov = true
    forEachBox(fd, start, end, (child, childStart, childEnd) => {
      if (child !== 'trak') return
      forEachBox(fd, childStart, childEnd, (mdia, mdiaStart, mdiaEnd) => {
        if (mdia !== 'mdia') return
        forEachBox(fd, mdiaStart, mdiaEnd, (box, boxStart) => {
          if (box !== 'hdlr') return
          const handler = readAt(fd, boxStart + 8, 4)
          if (handler) handlers.add(handler.toString('latin1'))
        }, depth + 3)
      }, depth + 2)
    }, depth + 1)
  })
  return { readable: layout && moov, hasVideo: handlers.has('vide'), hasAudio: handlers.has('soun') }
}

export function videoProblem(result) {
  if (!result?.readable) return '成片文件不完整或已损坏，无法读取视频结构。'
  if (!result.hasVideo) return '成片缺少视频轨。'
  if (!result.hasAudio) return '成片缺少音轨，上传后观众将听不到声音。'
  return ''
}

// Validate both names. A link may have a public name and point to private state.
export function inspectMaterial(root, local, kind, scope = root, keepOpen = false) {
  if (typeof local !== 'string' || !publicRelative(local)) return null
  const ext = extname(local).toLowerCase()
  if (!extensions[kind]?.includes(ext)) return null
  let fd
  try {
    const path = realpathSync.native(resolve(root, local))
    const workspace = realpathSync.native(root)
    if (!publicRelative(relative(workspace, path)) || (scope !== root && !publicRelative(relative(realpathSync.native(scope), path))) || extname(path).toLowerCase() !== ext) return null
    const before = statSync(path, { bigint: true })
    if (!before.isFile()) return null
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const stat = fstatSync(fd, { bigint: true })
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== before.dev || stat.ino !== before.ino || realpathSync.native(path) !== path) return null
    const result = { path }
    if (kind === 'copy') {
      if (!stat.size || stat.size > 1024n * 1024n) return null
      result.text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)).trim()
      if (!result.text || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(result.text)) return null
    } else if (!mediaHeader(fd, ext)) return null
    if (kind === 'video') {
      const structure = inspectVideoStructure(fd, Number(stat.size))
      if (videoProblem(structure)) return null
      result.video = structure
    }
    if (keepOpen) {
      result.fd = fd
      fd = undefined
    }
    return result
  } catch { return null } finally { if (fd !== undefined) closeSync(fd) }
}

export function registerMaterial(assets, path, kind, title) {
  const id = `${kind}.${Buffer.from(path).toString('base64url')}`
  assets.set(id, path)
  return { href: `/asset/${id}`, title }
}
