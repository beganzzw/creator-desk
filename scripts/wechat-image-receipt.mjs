import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { inspectPublishedList } from './published-receipt.mjs'

// Read-only adapter contract. The trusted reader must observe the published row
// and its native gallery detail in the bound account. Never infer nativeType
// from the title, a cover, an article's <img> tags or the task itself.
// observation = { timeLink, platformWorkId, nativeType: 'image_set', title, body,
//   imageCount, firstImageUrl, images: [{ order: 1, url, bytes }, ...] }
// timeLink is the row's mpunderline link. Use complete detail text, the actual
// gallery count, first slide and original response bytes in displayed order.
// No fetching, file access or publication here. JSON alone cannot authenticate
// a browser observation. Only admit evidence from the verified task workflow.
const side = 24
const length = side * side * 3
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const text = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : ''
const positive = value => Number.isSafeInteger(value) && value > 0
const workId = value => typeof value === 'string' && /^[1-9]\d{0,19}:[1-9]\d{0,2}$/.test(value)

async function sample(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('缺少图片字节。')
  const image = sharp(bytes, { failOn: 'warning' })
  const meta = await image.metadata()
  if (!['png', 'jpeg', 'webp', 'avif', 'heif', 'gif'].includes(meta.format) || (meta.pages ?? 1) !== 1) {
    throw new Error('无法核对静态原图。')
  }
  const { width, height } = meta.autoOrient ?? meta
  const pixels = await image.autoOrient().flatten({ background: 'white' }).resize(side, side, { fit: 'fill' })
    .toColourspace('srgb').removeAlpha().raw().toBuffer()
  if (pixels.length !== length) throw new Error('图片采样失败。')
  return { width, height, visual: pixels.toString('base64') }
}

// Snapshot this on each task image from the same bytes used for its SHA-256.
export async function imageVisual(bytes) {
  return (await sample(bytes)).visual
}

function pixels(value) {
  if (typeof value !== 'string' || value.length !== length * 4 / 3 || !/^[A-Za-z0-9+/]+$/.test(value)) return null
  return Buffer.from(value, 'base64')
}

// Conservative RGB tolerances for recompression. Reject localized changes as
// well as a large mean error. Ambiguous near-identical slides need review.
function distance(a, b) {
  let sum = 0, peak = 0
  for (let i = 0; i < length; i++) {
    const delta = Math.abs(a[i] - b[i])
    sum += delta * delta
    peak = Math.max(peak, delta)
  }
  return peak > 32 ? Infinity : Math.sqrt(sum / length)
}

function publication(link) {
  const url = new URL(link)
  const field = key => url.searchParams.getAll(key).length === 1 && url.searchParams.get(key)
  const id = `${field('appmsg_id')}:${field('item_idx')}`
  const seconds = field('send_time')
  if (url.origin !== 'https://mp.weixin.qq.com' || url.pathname !== '/cgi-bin/mpunderline' ||
      url.username || url.password || url.hash || !workId(id) || !/^[1-9]\d{0,9}$/.test(seconds)) {
    throw new Error('无法从公众号发表记录确定作品 ID 和时间。')
  }
  return { platformWorkId: id, submittedAt: new Date(Number(seconds) * 1000 + 28_800_000).toISOString().slice(0, 16) }
}

// Strip query tokens before retaining a digest of the resource identity.
function sourceId(value) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      !/^(?:mmbiz|mmbiz-[a-z0-9-]+)\.qpic\.cn$/.test(url.hostname) || url.pathname === '/') {
    throw new Error('缺少微信图片来源。')
  }
  return sha(url.origin + url.pathname)
}

// Self-contained Ego Page.evaluate callback. These are conservative candidate
// selectors pending live verification. Never fall back to counting article images.
export function inspectPublicImageSet() {
  const page = new URL(location.href)
  if (page.origin !== 'https://mp.weixin.qq.com' || page.username || page.password ||
      !/^\/s\/[\w-]{1,128}$/.test(page.pathname) || page.search || document.readyState !== 'complete') return null
  const all = (root, selector) => [...root.querySelectorAll(selector)]
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'
  const one = selector => {
    const nodes = all(document, selector).filter(visible)
    return nodes.length === 1 ? nodes[0] : null
  }
  const gallery = one('#js_image_swiper, #js_image_list, #js_picture_swiper') || one('.picture_page .swiper-container, .rich_media_area_primary .image_swiper')
  const description = one('#js_image_desc, #js_text_desc, #js_picture_desc, .picture_page .rich_media_content')
  if (!gallery || !description || gallery.contains(description) || description.contains(gallery) ||
      document.querySelector('video, mp-video, iframe.video_iframe, #js_video_page, #js_article #js_content img')) return null
  const title = one('#activity-name, #js_image_title, #js_picture_title')?.innerText?.trim() ||
    document.querySelector('meta[property="og:title"]')?.content?.trim()
  const body = description.innerText?.trim()
  if (!title || !body || gallery.querySelector('.swiper-slide-duplicate, [aria-busy="true"]')) return null
  const slides = all(gallery, '.swiper-slide, [data-swiper-slide-index]')
  const pictures = all(gallery, 'img')
  if (!pictures.length || (slides.length && slides.length !== pictures.length)) return null
  const images = []
  for (const [index, img] of pictures.entries()) {
    const slide = slides[index] ?? img
    const position = slide.getAttribute('data-swiper-slide-index')
    if ((slides.length && !slide.contains(img)) || (position !== null && position !== String(index))) return null
    const url = img.getAttribute('data-src') || img.currentSrc || img.getAttribute('src')
    if (!url) return null
    images.push({ order: index + 1, url })
  }
  const total = gallery.querySelector('.swiper-pagination-total')?.textContent?.trim() ?? gallery.getAttribute('data-count')
  if (total != null && total !== String(images.length)) return null
  const first = pictures[0]
  if (!first.complete || !first.naturalWidth || !first.currentSrc || !visible(first)) return null
  return { url: page.origin + page.pathname, nativeType: 'image_set', title, body,
    imageCount: images.length, firstImageUrl: first.currentSrc, images }
}

async function readCdnImage(url) {
  sourceId(url)
  const response = await fetch(url, { method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/') || !response.body) {
    await response.body?.cancel()
    throw new Error('微信图片读取失败。')
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 32 * 1024 * 1024) throw new Error('图片超出采证读取预算。')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

// Ego: after verifying the task's profile and native account, pass the two
// already-open Pages. Serialize the return value as the CLI --image-proof JSON.
// This helper does not navigate, mutate either document, persist data or submit.
export async function collectImageProofFromPages(result, managementPage, publicPage) {
  if (result?.contentType !== 'image_set' || (result.accountBinding?.platform && result.accountBinding.platform !== 'wechat')) {
    throw new Error('仅支持微信公众号原生图片组。')
  }
  const list = await managementPage.evaluate(inspectPublishedList, { platform: 'wechat' })
  if (!list?.ready || list.unreadable || !list.identity?.name || list.identity.name !== list.identity.pageName) {
    throw new Error('公众号已发表列表或账号无法核对。')
  }
  const detail = await publicPage.evaluate(inspectPublicImageSet)
  if (!detail || detail.nativeType !== 'image_set' || text(detail.title) !== text(result?.imageSet?.title) ||
      text(detail.body) !== text(result?.imageSet?.body) || detail.imageCount !== result?.imageSet?.images?.length) {
    throw new Error('公开页无法确认原生图片组、完整文案或张数。')
  }
  const matches = list.rows.filter(row => row.url === detail.url)
  const [row] = matches
  if (matches.length !== 1 || !row.url || row.status !== '已发表' || text(row.title) !== text(detail.title) || row.timeLinks.length !== 1) {
    throw new Error('无法将公开页唯一关联到公众号已发表记录。')
  }
  const [timeLink] = row.timeLinks
  const { platformWorkId, submittedAt } = publication(timeLink)
  if (result.imageReadback?.platformWorkId != null && result.imageReadback.platformWorkId !== platformWorkId) {
    throw new Error('已发表记录与任务作品 ID 不一致。')
  }
  const images = []
  for (const image of detail.images) images.push({ ...image, bytes: await readCdnImage(image.url) })
  const fields = await collectImageProof(result, { ...detail, timeLink, platformWorkId, images })
  fields.imageProof.url = row.url
  fields.imageProof.account = list.identity.name
  return { ...fields, account: list.identity.name, submittedAt, url: row.url }
}

export async function collectImageProof(result, observation) {
  const { platformWorkId, submittedAt } = publication(observation.timeLink)
  const { nativeType, title, body, imageCount, firstImageUrl, images } = observation
  if (!Array.isArray(images) || images.length !== imageCount || imageCount !== result?.imageSet?.images?.length) {
    throw new Error('平台实际图片数与任务不一致。')
  }
  const imageProof = {
    materialKey: result.imageSet.materialKey, platformWorkId: observation.platformWorkId, submittedAt,
    nativeType, title, body, imageCount, firstSourceId: sourceId(firstImageUrl), images: [],
    publishedSeconds: new URL(observation.timeLink).searchParams.get('send_time'),
  }
  for (const { order, url, bytes } of images) {
    imageProof.images.push({ order, sourceId: sourceId(url), ...await sample(bytes), sha256: sha(bytes) })
  }
  const fields = { contentType: 'image_set', platformWorkId, imageProof }
  const error = imageReceiptProblem(result, { ...fields, status: 'published', submittedAt })
  if (error) throw new Error(error)
  return fields
}

// Run before recordReceipt drops extra fields. Account/profile, time window,
// public URL and existing channel conflicts remain recordReceipt's responsibility.
export function imageReceiptProblem(result, receipt) {
  if (result?.contentType !== 'image_set') {
    return receipt?.contentType === 'image_set' || receipt?.imageProof != null ? '原任务不是图片组。' : ''
  }
  if (result.accountBinding?.platform && result.accountBinding.platform !== 'wechat') return '图片组账号不是微信公众号。'
  const set = result.imageSet, proof = receipt?.imageProof
  if (receipt?.status !== 'published' || receipt.contentType !== 'image_set' || proof?.nativeType !== 'image_set' || receipt.videoId) {
    return '缺少已发表的原生图片组证据。'
  }
  const id = receipt.platformWorkId
  if (!workId(id) || proof.platformWorkId !== id || [result.imageReadback?.platformWorkId, receipt.nativeId]
    .some(value => value != null && value !== id) || (result.receipt &&
      (result.receipt.contentType !== 'image_set' || result.receipt.platformWorkId !== id))) return '平台作品 ID 缺失或冲突。'
  if (typeof proof.publishedSeconds !== 'string' || !/^[1-9]\d{0,9}$/.test(proof.publishedSeconds) ||
      new Date(Number(proof.publishedSeconds) * 1000 + 28_800_000).toISOString().slice(0, 16) !== proof.submittedAt ||
      proof.submittedAt !== receipt.submittedAt) return '图片发表时间与回执不一致。'
  if ((proof.url != null && proof.url !== receipt.url) || (proof.account != null && proof.account !== receipt.account)) {
    return '公开页或平台账号与图片采证不一致。'
  }
  if (!text(set?.materialKey) || proof.materialKey !== set.materialKey) return '图片素材版本不一致。'
  if (!text(set.title) || text(proof.title) !== text(set.title)) return '图片标题不一致。'
  if (!text(set.body) || text(proof.body) !== text(set.body)) return '图片完整正文不一致。'
  if (!Array.isArray(set.images) || !positive(proof.imageCount) || proof.imageCount !== set.images.length ||
      !Array.isArray(proof.images) || proof.images.length !== proof.imageCount) return '图片数量不一致。'
  if (!digest(proof.firstSourceId) || proof.firstSourceId !== proof.images[0]?.sourceId) return '无法确认首图。'

  const originals = []
  for (const image of set.images) {
    const visual = pixels(image?.visual)
    if (!visual || !positive(image.width) || !positive(image.height) || !digest(image.sha256) || image.order !== originals.length + 1) {
      return '任务原图指纹、尺寸或顺序缺失。'
    }
    originals.push(visual)
  }
  const sources = new Set(), hashes = new Set()
  for (let i = 0; i < originals.length; i++) {
    const actual = proof.images[i], expected = set.images[i]
    const visual = pixels(actual?.visual)
    if (!visual || actual.order !== i + 1 || !digest(actual.sourceId) || !digest(actual.sha256) ||
        sources.has(actual.sourceId) || hashes.has(actual.sha256)) return `第 ${i + 1} 张图片证据不足、重复或乱序。`
    sources.add(actual.sourceId)
    hashes.add(actual.sha256)
    if (!positive(actual.width) || !positive(actual.height) || actual.width < Math.min(side, expected.width) ||
        actual.height < Math.min(side, expected.height) || Math.abs(actual.width / actual.height / (expected.width / expected.height) - 1) > 0.01) {
      return `第 ${i + 1} 张图片尺寸无法核对。`
    }
    const score = distance(visual, originals[i])
    if (score > 4 || originals.some((other, j) => j !== i && distance(visual, other) <= score + 0.5)) {
      return `第 ${i + 1} 张图片内容或顺序无法确认。`
    }
  }
  return ''
}
