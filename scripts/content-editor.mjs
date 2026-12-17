// Ego nodejs helpers. The caller observes the native page, selects files and
// fills controls. These functions never navigate, click, submit or call the API.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { receiptIdentityProblem } from '../account-bindings.mjs'
import { contentRoutes, contentImagesProblem, contentReadbackProblem, contentReceiptProblem } from '../agent/content-proof.mjs'
import { imageVisual } from './wechat-image-receipt.mjs'

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
function check(ok, reason) { if (!ok) throw new Error(reason) }

function verify(task, page, receipt = false) {
  const { platform:key, details:d, result:r } = task
  check(task.status === (receipt ? 'awaiting_user' : 'running') && !r?.receipt &&
    Object.hasOwn(contentRoutes,key) && key === `${d?.platform?.id}__${d?.contentType}` &&
    d.contentType === r?.contentType && r.imageSet, '任务状态、平台、类型或快照不符。')
  check(page?.platform === d.platform.id && page.contentType === r.contentType && page.nativeType === contentRoutes[key][3], '页面原生类型不符。')
  const problem = receiptIdentityProblem(r.accountBinding, page.platform, page.accountIdentity)
  check(!problem,problem)
  if (receipt) return
  const set = r.imageSet
  check(!task.materialChanged && !d.blocked && !d.materialError && !r.manualPublished &&
    d.materialKey === set.materialKey && set.materialKey && (!r.preparationKey || r.preparationKey === set.materialKey) &&
    d.materials?.title === set.title && d.materials?.body === set.body && set.title?.trim() && set.body?.trim() &&
    Array.isArray(d.images) && Array.isArray(set.images) && d.images.length === set.images.length &&
    (r.contentType === 'article' || d.images.length), '任务受阻或素材已变更。')
  check(Number.isSafeInteger(r.taskSpaceId) && r.taskSpaceId > 0 && /^p\d+$/.test(r.pageLabel) &&
    r.taskSpaceId === page.spaceId && r.pageLabel === page.label && r.pageCheckpoint?.taskSpaceId === page.spaceId &&
    r.pageCheckpoint.pageLabel === page.label, '须登记并沿用原空间、原编辑标签。')
  if (r.schedule) check(Date.parse(r.schedule.at + '+08:00') > Date.now(), '定时目标无效或已过期。')
}

// Call once after checkpoint-page on the first attempt only.
export async function contentFiles(task, page) {
  verify(task,page)
  const { result:r, details:d } = task
  check(page.empty === true && !r.resumeAfterLogin && !r.resumeFromPage && !r.recoveryDraftOnly && !r.imageReadback, '恢复或已有内容时禁止选文件。')
  const paths = []
  for (const [i,img] of d.images.entries()) {
    check(img?.order === i+1 && ['order','name','href','sha256','width','height'].every(k => img[k] === r.imageSet.images[i]?.[k]) &&
      isAbsolute(img.path) && basename(img.path) === img.name && digest(await readFile(img.path)) === img.sha256, `第 ${i+1} 张原图已变更。`)
    paths.push(img.path)
  }
  verify(task,page)
  return paths
}

async function observed(task, page, receipt) {
  verify(task,page,receipt)
  const { platform,contentType,nativeType,accountIdentity,platformWorkId } = page
  let {title,body} = page
  const set = task.result.imageSet
  if (page.singleText != null) {
    check(contentType === 'image_set' && typeof page.singleText === 'string', '单文本框只适用于图文。')
    const split = page.singleText.indexOf('\n\n')
    check(split > 0, '缺少标题或正文分隔。')
    title = page.singleText.slice(0,split)
    body = page.singleText.slice(split+2)
  }
  if (contentType === 'article' && set.images.length) {
    const refs = [...set.body.matchAll(/!\[[^\]\n]*\]\([^)\n]+\)/g)]
    check(refs.length === set.images.length && Array.isArray(page.bodyParts) && page.bodyParts.length === refs.length+1 &&
      page.bodyParts.every(part => typeof part === 'string'), '须按实际插图位置分段回读文章。')
    body = page.bodyParts.map((part,i) => part+(refs[i]?.[0] ?? '')).join('')
  }
  check(Array.isArray(page.images) && page.images.length === set.images.length, '页面实际图片数量不符。')
  const images = []
  for (const [i,bytes] of page.images.entries()) {
    check(bytes instanceof Uint8Array && bytes.length, '须提供页面按序读取的图片字节。')
    const sha256 = digest(bytes)
    images.push({order:i+1, sha256, ...(sha256 !== set.images[i].sha256 && {visual:await imageVisual(bytes)})})
  }
  const problem = contentImagesProblem(set.images,images)
  check(!problem,problem)
  const fields = {platform,contentType,nativeType,accountIdentity,title,body,platformWorkId,
    materialKey:set.materialKey, orderedHashes:set.images.map(img => img.sha256)}
  return { fields, images }
}

export async function collectContentReadback(task,page) {
  const {fields} = await observed(task,page,false)
  const report = {...fields,declaration:page.declaration}
  const problem = contentReadbackProblem(task.result, report, task.platform)
  check(!problem,problem)
  return report
}

// row is the unique management record. page is its independently observed public detail.
export async function collectContentProof(task,row,page) {
  verify(task,row,true)
  check(row.status === 'published' && page.status === 'published' && row.platformWorkId === page.platformWorkId &&
    row.account === page.account && (!page.submittedAt || row.submittedAt === page.submittedAt), '管理记录和公开作品不一致。')
  const { fields, images } = await observed(task,page,true)
  const { platformWorkId, account, submittedAt, status, accountIdentity, contentType } = row
  const imageProof = {...fields,images,account,submittedAt,status}
  const receipt = {contentType,platformWorkId,imageProof,account,submittedAt,status,accountIdentity}
  const problem = contentReceiptProblem(task.result,receipt,task.platform)
  check(!problem,problem)
  return {contentType,platformWorkId,imageProof}
}
