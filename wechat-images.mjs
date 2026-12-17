import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectMaterial } from './work-edition-assets.mjs'
import { wechatImageCopy } from './publish-material.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')
const decoded = new Map()
const numberLabel = n => String(n).padStart(2, '0')
const folders = ['独立原图', '六张图']

// Decode the exact bytes hashed by the synchronous scanner. Only new digests
// cross the pipe, in a single batch. Never reopen paths in the child.
if (import.meta.main && process.argv[2] === '--decode') {
  const { default: sharp } = await import('sharp')
  const { imageVisual } = await import('./scripts/wechat-image-receipt.mjs')
  const input = readFileSync(0)
  const result = []
  for (let offset = 0; offset < input.length;) {
    const length = input.readUInt32BE(offset)
    const bytes = input.subarray(offset + 4, offset + 4 + length)
    offset += 4 + length
    try {
      const meta = await sharp(bytes, { failOn: 'warning' }).metadata()
      const { width, height } = meta.autoOrient ?? meta
      result.push({ width, height, visual: await imageVisual(bytes) })
    } catch { result.push(null) }
  }
  process.stdout.write(JSON.stringify(result))
}

function decodeBatch(pending) {
  if (!pending.size) return
  const chunks = []
  for (const bytes of pending.values()) {
    const size = Buffer.alloc(4)
    size.writeUInt32BE(bytes.length)
    chunks.push(size, bytes)
  }
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--decode'], {
    input: Buffer.concat(chunks), timeout: 30000, windowsHide: true,
  })
  if (child.status !== 0) return
  const results = JSON.parse(child.stdout.toString())
  let index = 0
  for (const key of pending.keys()) decoded.set(key, results[index++])
}

function checkedDirectory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isDirectory() || relative(path, realpathSync.native(path))) throw Error('unsafe directory')
  return true
}

function collect(root, folder, pending, errors) {
  const files = []
  for (const name of readdirSync(folder).sort()) {
    const prefix = name.match(/^(\d+)(?=\D)/)?.[1]
    if (!prefix || !/\.(?:png|jpe?g|webp)$/i.test(name) || /预览|拼板|拼图总览|联系表|视频封面|文章插图|preview|contact[-_ ]?sheet/i.test(name)) continue
    const order = Number(prefix)
    const path = join(folder, name)
    if (!Number.isSafeInteger(order) || order < 1 || prefix !== numberLabel(order)) {
      errors.push(`${name} 编号无效，请从 01 开始编号。`)
      continue
    }
    const checked = lstatSync(path, { throwIfNoEntry: false })?.isFile() && inspectMaterial(root, relative(root, path), 'cover', folder, true)
    if (!checked) {
      errors.push(`${name} 路径不安全或图片文件无效。`)
      continue
    }
    try {
      if (fstatSync(checked.fd).size > 104857600) {
        errors.push(`${name} 文件超过贴图入口的 100 MB 限制。`)
        continue
      }
      const bytes = readFileSync(checked.fd)
      const sha256 = digest(bytes)
      if (!decoded.has(sha256)) pending.set(sha256, bytes)
      files.push({ order, name, path: checked.path, sha256 })
    } finally { closeSync(checked.fd) }
  }
  if (!files.length) errors.push(`${basename(folder)} 缺少编号原图。`)
  files.sort((a, b) => a.order - b.order)
  for (const [i, file] of files.entries()) {
    const duplicate = files.slice(0, i).find(item => item.sha256 === file.sha256)
    if (duplicate) errors.push(`原图内容重复：${duplicate.name}、${file.name}。`)
    const previous = files[i - 1]
    const next = (previous?.order ?? 0) + 1
    if (file.order < next) errors.push(`编号 ${numberLabel(file.order)} 重复：${previous.name}、${file.name}。`)
    if (file.order > next) errors.push(`${file.name} 前缺少编号 ${numberLabel(next)}${file.order > next + 1 ? ` 至 ${numberLabel(file.order - 1)}` : ''}。`)
  }
  return files
}

function declaredCounts(body) {
  const counts = new Set()
  const digit = value => '零一二三四五六七八九'.indexOf(value)
  for (const match of body.normalize('NFKC').matchAll(/(\d+|[一二两三四五六七八九]?十[一二三四五六七八九]?|[一二两三四五六七八九])\s*张(?=\s*(?:图|原图|照片|$|[，,。！!、]))/gu)) {
    if (/第\s*$/.test(body.normalize('NFKC').slice(0, match.index))) continue
    const value = match[1].replace('两', '二')
    const [tens, units] = value.split('十')
    counts.add(/^\d+$/.test(value) ? Number(value) : units === undefined ? digit(tens) : 10 * digit(tens || '一') + digit(units || '零'))
  }
  return counts
}

const sequence = files => files.map(({ order, sha256 }) => [order, sha256])

export function scanWechatImages(root, dir, link) {
  const base = resolve(root, dir, '公众号纯图片')
  const assetErrors = []
  const channel = { contentType: 'image_set', images: [], title: '', body: '', copyText: '', assetErrors, materialKey: '', status: 'pending' }
  let current = base
  try {
    if (!lstatSync(base, { throwIfNoEntry: false })) return null
    const workspace = realpathSync.native(root)
    const local = relative(root, base)
    const folder = resolve(workspace, local)
    if (isAbsolute(local) || local.startsWith('..') || !checkedDirectory(folder)) throw Error('unsafe directory')
    current = join(folder, '发布.md')
    const copy = lstatSync(current, { throwIfNoEntry: false })?.isFile() && inspectMaterial(root, relative(workspace, current), 'copy', folder)
    Object.assign(channel, wechatImageCopy(copy?.text ?? ''))
    if (!channel.title) assetErrors.push('发布.md 微信公众号缺少有效标题。')
    if (!channel.body) assetErrors.push('发布.md 微信公众号缺少有效正文。')
    // 公众号「贴图」发布页，2026-12-14。账号端若有更严格的约束，编辑时仍需实读。
    if (channel.title.length > 20) assetErrors.push('发布.md 贴图标题超过 20 字。')
    if (channel.body.length > 1000) assetErrors.push('发布.md 贴图描述超过 1000 字。')
    const pending = new Map()
    const groups = []
    for (const name of folders) {
      current = join(folder, name)
      if (checkedDirectory(current)) groups.push(collect(workspace, current, pending, assetErrors))
    }
    if (!groups.length) assetErrors.push('公众号纯图片缺少独立原图或六张图目录。')
    const [files = [], other] = groups
    if (other && JSON.stringify(sequence(files)) !== JSON.stringify(sequence(other))) assetErrors.push('独立原图与六张图内容冲突。')
    if (files.length > 20) assetErrors.push(`贴图最多 20 张，当前 ${files.length} 张。`)
    decodeBatch(pending)
    for (const { path, ...file } of files) {
      const dimensions = decoded.get(file.sha256)
      if (!dimensions) {
        assetErrors.push(`${file.name} 无法解码。`)
        continue
      }
      const asset = link(path, file.name, 'cover')
      if (!asset) assetErrors.push(`${file.name} 原图已失效。`)
      else channel.images.push({ ...file, ...dimensions, ...asset })
    }
    while (decoded.size > 512) decoded.delete(decoded.keys().next().value)
    for (const count of declaredCounts(channel.body)) {
      if (count !== files.length) assetErrors.push(`发布.md 正文写了 ${count} 张，实际有 ${files.length} 张原图。`)
    }
    if (!assetErrors.length) {
      channel.status = 'prepared'
      channel.materialKey = digest(JSON.stringify([channel.contentType, channel.title, channel.body, sequence(files)]))
    }
  } catch { assetErrors.push(`${basename(current)} 路径不安全或无法读取。`) }
  return channel
}
