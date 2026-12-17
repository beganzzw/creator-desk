import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const imageType = 'image_set'
export const changedImages = '原图、顺序或专用文案已变更，请重新核对素材。已上传的页面不能追加或替换图片。'

// A historical task without contentType was always a video. Never re-interpret it
// using a new delivery that appeared after the task was dispatched.
export function wechatChannel(work, saved) {
  const current = work.channels.wechat ?? { status: 'pending' }
  if (!saved || saved.contentType === imageType || current.contentType !== imageType) return current
  const video = { ...(work.wechatVideo ?? { status: 'pending' }) }
  for (const field of ['account','configuredAccount','accountIdentity','url','publishedAt','submittedAt','scheduledAt','receiptEvidence']) {
    if (current[field]) video[field] = current[field]
  }
  if (current.local || current.publishedAt) video.status = current.status
  return video
}

export function imageDetails({ work, channel, platform, edition, assets, saved, blocked, resolveFile }) {
  const contentType = platform.contentType ?? channel.contentType ?? imageType
  const article = contentType === 'article'
  const frozen = saved?.imageSet
  const changed = Boolean(saved && (!frozen || channel.contentType !== contentType || saved.contentType !== contentType || channel.materialKey !== frozen.materialKey))
  const source = frozen ?? channel
  const issues = [...(channel.assetErrors ?? [])]
  if (changed) issues.unshift(changedImages)
  if (!source.title?.trim() || !source.body?.trim() || !source.materialKey || (!article && !source.images?.length)) issues.push(article ? '缺少文章标题或正文。' : '缺少原图或专用文案。')
  const images = (source.images ?? []).map((image, i) => {
    const path = !changed && resolveFile(assets.get(image.href?.slice('/asset/'.length)))
    if (!changed && (!path || image.order !== i + 1 || !/^[0-9a-f]{64}$/.test(image.sha256))) issues.push(`原图无效：${image.name || i + 1}`)
    return { ...image, ...(path && {path}), role: 'image', title: image.name }
  })
  const materialError = [...new Set(issues)].join(' ')
  const materials = { title: source.title ?? '', body: source.body ?? '', topics: '', sourceText: '' }
  return { work: { id:work.id, title:work.title, series:work.series }, edition, platform, contentType,
    channel: { ...channel, contentType, ...materials, images: source.images ?? [], copyText:source.copyText ?? '' },
    materialKey: channel.contentType === contentType ? channel.materialKey : '', materialError, blocked:blocked || materialError,
    materials, images, assets: materialError ? [] : images, draft:null }
}

export function freezeImages(details) {
  const { contentType } = details
  if (contentType !== imageType && contentType !== 'article') return {}
  const { materialKey, materials, images, channel } = details
  const snapshot = images.map(({path, role, ...image}) => image)
  return { contentType, preparationKey:materialKey, imageSet:{ materialKey, title:materials.title, body:materials.body,
    copyText:channel.copyText, images:snapshot } }
}

export function imageFilesProblem(details) {
  if (details.materialError) return details.materialError
  for (const image of details.images) {
    try {
      if (createHash('sha256').update(readFileSync(image.path)).digest('hex') === image.sha256) continue
    } catch { /* Missing or replaced between scan and handoff. */ }
    return `原图已变更或无法读取：${image.name}`
  }
  return ''
}

export function imageReadbackProblem(result, report) {
  const saved = result.imageSet
  if (!report || !saved || report.materialKey !== saved.materialKey || report.title !== saved.title || report.body !== saved.body) return '请核对公众号原生图片组的版本、标题和完整正文。'
  if (!Array.isArray(report.orderedHashes) || report.orderedHashes.length !== saved.images.length ||
      saved.images.some((image, i) => image.sha256 !== report.orderedHashes[i])) return '上传图片的数量、首图或顺序与原任务不一致。'
  if (typeof report.declaration !== 'string' || !report.declaration.trim() || report.declaration.length > 200 ||
      /未核实|未知|待确认|未确认|无法确认|未设置|未读取|unknown/i.test(report.declaration)) return '请核实公众号图片的实际声明。'
  if (report.platformWorkId != null && (typeof report.platformWorkId !== 'string' || !/^[\w:-]{1,128}$/.test(report.platformWorkId))) return '平台作品 ID 无效。'
  if (Object.keys(report).some(key => !['materialKey','title','body','orderedHashes','declaration','platformWorkId'].includes(key))) return '图片核对字段无效。'
  return ''
}
