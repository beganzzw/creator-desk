import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve } from 'node:path'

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
