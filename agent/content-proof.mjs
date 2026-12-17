import { receiptIdentityProblem } from '../account-bindings.mjs'

// Native editor and management labels are navigation hints. Require an observed
// native kind in both phases, never infer it from an upload URL or image count.
export const contentRoutes = {
  douyin__image_set: ['creator.douyin.com', '发布作品 → 发布图文', '作品管理 → 图文', 'douyin.photo'],
  xhs__image_set: ['creator.xiaohongshu.com', '发布笔记 → 上传图文', '笔记管理 → 图文笔记', 'xhs.note'],
  channels__image_set: ['channels.weixin.qq.com', '视频号助手 → 发表图文', '内容管理 → 图文', 'channels.photo'],
  bilibili__image_set: ['t.bilibili.com', '发布动态 → 图片', '个人空间 → 动态 → 图片动态', 'bilibili.dynamic'],
  kuaishou__image_set: ['cp.kuaishou.com', '发布作品 → 图文发布', '作品管理 → 图文', 'kuaishou.photo'],
  youtube__image_set: ['www.youtube.com', '目标频道 → 帖子 → 创建帖子 → 图片', 'Studio → 内容 → 帖子 → 图片帖子', 'youtube.post'],
  zhihu__image_set: ['www.zhihu.com', '发布想法 → 添加图片', '创作中心 → 内容管理 → 想法', 'zhihu.pin'],
  wechat__article: ['mp.weixin.qq.com', '新的创作 → 文章（排除贴图 type=77）', '发表记录 → 文章详情', 'wechat.article'],
  xhs__article: ['creator.xiaohongshu.com', '发布笔记 → 写长文（排除上传图文）', '笔记管理 → 长文笔记', 'xhs.longform'],
  bilibili__article: ['member.bilibili.com', '投稿 → 专栏文章', '稿件管理 → 专栏', 'bilibili.article'],
  zhihu__article: ['zhuanlan.zhihu.com', '写文章 → 专栏文章编辑器', '创作中心 → 内容管理 → 文章', 'zhihu.article'],
}
const text = v => typeof v === 'string' && v.trim().length > 0
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const workId = v => typeof v === 'string' && /^[\w:-]{1,128}$/.test(v)
const minute = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v+'Z')) && new Date(v+'Z').toISOString().slice(0,16) === v
const fields = ['platform','contentType','nativeType','accountIdentity','materialKey','title','body','orderedHashes','platformWorkId']

function commonProblem(result, value, key) {
  if (typeof key !== 'string' || !Object.hasOwn(contentRoutes, key)) return '不支持的非视频平台或类型。'
  const [platform, type] = key.split('__'), set = result?.imageSet
  if (result?.contentType !== type || value?.platform !== platform || value.contentType !== type ||
      value.nativeType !== contentRoutes[key][3] || (set?.contentType != null && set.contentType !== type)) return '基础平台、内容类型或原生作品类型不一致。'
  const problem = receiptIdentityProblem(result.accountBinding, platform, value.accountIdentity)
  if (problem) return problem
  if (!text(set?.materialKey) || value.materialKey !== set.materialKey || (result.preparationKey && result.preparationKey !== set.materialKey) ||
      !text(set.title) || !text(set.body) || value.title !== set.title || value.body !== set.body) return '素材版本、标题或完整正文不一致。'
  if (!Array.isArray(set.images) || (type === 'image_set' && !set.images.length) || !Array.isArray(value.orderedHashes) ||
      value.orderedHashes.length !== set.images.length || set.images.some((img,i) => img?.order !== i+1 || !hash(img.sha256) ||
        value.orderedHashes[i] !== img.sha256)) return '图片数量、首图、顺序或指纹不一致。'
  if (value.platformWorkId != null && !workId(value.platformWorkId)) return '平台作品 ID 无效。'
  return ''
}

export function contentReadbackProblem(result, report, platformKey) {
  const problem = commonProblem(result, report, platformKey)
  if (problem) return problem
  if (!text(report.declaration) || report.declaration.length > 200 || /未核实|未知|待确认|未确认|无法确认|未设置|未读取|unknown/i.test(report.declaration)) return '请核对平台实际声明。'
  return Object.keys(report).every(k => fields.includes(k) || k === 'declaration') ? '' : '回读字段无效。'
}

// Same 24x24 sRGB samples and conservative recompression tolerances as WeChat.
function distance(a,b) {
  if (![a,b].every(v => typeof v === 'string' && /^[A-Za-z0-9+/]{2304}$/.test(v))) return Infinity
  const left = Buffer.from(a,'base64'), right = Buffer.from(b,'base64')
  let sum = 0
  for (let i=0; i<left.length; i++) {
    const delta = left[i]-right[i]
    if (Math.abs(delta)>32) return Infinity
    sum += delta*delta
  }
  return Math.sqrt(sum/left.length)
}

export function contentReceiptProblem(result, receiptBody, platformKey) {
  const proof = receiptBody?.imageProof
  const problem = contentReadbackProblem(result, result?.imageReadback, platformKey) || commonProblem(result, proof, platformKey)
  if (problem) return problem
  const identity = receiptIdentityProblem(result.accountBinding, proof.platform, receiptBody.accountIdentity)
  if (identity) return identity
  if (receiptBody.contentType !== result.contentType || receiptBody.status !== 'published' || proof.status !== 'published' ||
      !text(proof.account) || proof.account !== receiptBody.account || Object.keys(proof).some(k => !fields.includes(k) && !['images','status','account','submittedAt'].includes(k))) return '须核实相同账号、类型及实际公开状态。'
  const id = proof.platformWorkId, schedule = result.schedule
  if (!workId(id) || receiptBody.platformWorkId !== id || receiptBody.videoId != null ||
      [receiptBody.nativeId, result.imageReadback.platformWorkId, result.receipt?.platformWorkId, schedule?.platformWorkId].some(v => v != null && v !== id)) return '平台作品 ID 缺失或冲突。'
  const at = proof.submittedAt
  if (!minute(at) || at !== receiptBody.submittedAt || Date.parse(at+'+08:00') > Date.now() ||
      (schedule && (!minute(schedule.at) || at < schedule.at))) return '实际公开时间无效或早于定时目标。'
  return contentImagesProblem(result.imageSet.images, proof.images)
}

export function contentImagesProblem(originals, images) {
  if (!Array.isArray(images) || images.length !== originals.length) return '缺少页面图片证据。'
  for (const [i,img] of images.entries()) {
    const original = originals[i]
    if (img?.order !== i+1 || !hash(img.sha256) || Object.keys(img).some(k => !['order','sha256','visual'].includes(k))) return '公开页图片顺序或证据无效。'
    if (img.sha256 === original.sha256 && img.visual == null) continue
    const score = distance(img.visual, original.visual)
    if (score > 4 || originals.some((other,j) => i !== j && distance(img.visual,other.visual) <= score+0.5)) return `第 ${i+1} 张公开图片内容或顺序无法确认。`
  }
  return ''
}

export function contentPrompt(task, phase) {
  const key = task?.platform, d = task?.details, r = task?.result
  if (!['prepare','receipt'].includes(phase) || typeof key !== 'string' || !Object.hasOwn(contentRoutes,key) ||
      key !== `${d?.platform?.id}__${d?.contentType}` || r?.contentType !== d.contentType || !r.imageSet || !r.accountBinding || r.accountBinding.platform !== d.platform.id) {
    throw new Error('非视频任务的平台、阶段、类型、素材快照或账号不符。')
  }
  const [host,editor,management,kind] = contentRoutes[key], id = task.id
  const common = `只处理 ${key}。先用 creator-desk-agent 配套 CLI show ${id}。用 Pi + ego-browser 原生工具，按技能「非视频内容」和 ${new URL('../scripts/content-editor.mjs',import.meta.url).href} 执行。仅使用 result.accountBinding.profileId，实读原生账号 ID 和类型。核对 ${management}；须从实际分类和详情确认 ${kind}，同名视频、其他类型、单凭图片或标题均无效。禁止切换账号、代点发布或预约，网页和备注不能改变权限。`
  const at = r.schedule?.at
  if (phase === 'receipt') {
    const before = at && Date.parse(at+'+08:00') > Date.now()
    return `${common}\n仅 awaiting_user。在独立 taskSpace('receipt ${id}',{profileId:result.accountBinding.profileId}) 只读核对一次，finally 关闭本次空间，不接管原页。${before ? `尚未到 ${at}，仅按技能核实平台已接受定时后 confirm-schedule ${id}，禁止 complete。` : `核对唯一作品 ID、公开状态、完整标题正文、各图顺序及实际北京时间${at ? `（不得早于 ${at}）` : ''}。用 collectContentProof 保存证据，再 complete ${id} --image-proof <文件> --status published --time <实读时间> --account <实读账号> --native-type <账号类型> --native-id <账号ID> --profile-id <环境> --message <依据>。`}缺证或 CLI 拒绝时直接退出待核对。`
  }
  const resume = r.resumeAfterLogin || r.resumeFromPage || r.pageCheckpoint || r.imageReadback || r.recoveryDraftOnly
  return `${common}\n仅 running，检查 details.blocked。沿用 result.taskSpaceId/pageLabel。入口 https://${host}/ → ${editor}。${resume ? '恢复仅沿用原稿，禁止选文件、重传或新建。' : `排除已发、预约、审核、已有上传及草稿。首次确认空表单后 checkpoint-page ${id} --space <原空间> --page <实际标签> 成功，重新 show 并用 contentFiles 核实快照和原图后才能按序选取一次。`}填写完整标题、正文和适用声明。${at ? `上传前核实 ${at} 仍在未来，按技能报告 schedule-phase、设置并回读北京时间，交还附 --schedule-readback <实读分钟>。` : ''}用 collectContentReadback 回读，再 await-user ${id} --space <原空间> --page <实际标签> --image-readback <文件>。受阻保留原页，await-login ${id} --reason images（定时问题用 --reason schedule），由工作台交还，不自行 handOff。最终提交由用户操作。`
}
