import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { accountBindingPlatforms, validAccountBinding } from './account-identity.mjs'

export const nonempty = value => typeof value === 'string' && value.trim().length > 0
export const basePlatform = key => key.replace(/__(image_set|article)$/, '')

export function beijingMinute(value) {
  if (!nonempty(value) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false
  const date = new Date(`${value}Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 16) === value
}

// Tests compare these tables with the desk's routes and editor.
const articles = ['wechat', 'xhs', 'bilibili', 'zhihu']
const titleLimits = new Map(Object.entries({ xhs: 20, channels: 16, wechat: 64, douyin: 30, bilibili: 80, youtube: 100 }))
const guides = { video: 'video', non_video: 'non-video', wechat_image_set: 'wechat-image', stickers: 'stickers' }
const productionNote = /AI\s*画面演绎|(?:使用\s*)?AI\s*生成(?:的)?(?:画面(?:或配音)?|配音)|(?:制作|发布)说明\s*[：:]|visuals and voice created with AI/iu

function checkCopy(materials, key, content, error, warn) {
  const count = value => nonempty(value) ? Array.from(value.trim()).length : 0
  const title = count(materials?.title), body = count(materials?.body)
  const limit = titleLimits.get(basePlatform(key))
  if (!title && !(key === 'kuaishou' && body)) error('missing_title', 'title', '缺少标题。')
  if (limit && (title > limit || (key === 'channels' && title > 0 && title < 6))) {
    // Only the measured fields are hard gates. Other editors can count characters differently.
    const issue = ['channels', 'xhs', 'xhs__image_set'].includes(key) ? error : warn
    const range = key === 'channels' ? '要求 6–16' : `${issue === error ? '最多' : '参考上限'} ${limit}`
    issue('title_length', 'title', `标题 ${title} 字，${range} 字。`)
  }
  if (key === 'wechat' && content === 'video' && body > 300) error('body_length', 'body', `公众号视频简介 ${body} 字，最多 300 字。`)
  for (const field of ['title', 'body', 'topics', 'firstComment']) {
    const value = materials?.[field]
    const match = (Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : '').match(productionNote)
    if (match) warn('production_note', field, `发现「${match[0]}」，请核实是否属于公开文案。`)
  }
}

function checkFiles(details, content, error) {
  const assets = Array.isArray(details.assets) ? details.assets : []
  const written = content === 'non_video' || content === 'wechat_image_set'
  const images = written && Array.isArray(details.images) ? details.images : []
  if (content === 'video' && assets.filter(a => a?.role === 'video').length !== 1) {
    error('video_count', 'assets', '须有一份视频成片。')
  }
  if (content === 'stickers' && !assets.length) error('missing_assets', 'assets', '缺少表情专辑素材。')
  const checked = new Set()
  for (const [group, files] of [['assets', assets], ['images', images]]) {
    for (const [i, file] of files.entries()) {
      const path = file?.path, field = `${group}[${i}].path`
      if (!nonempty(path) || !isAbsolute(path)) {
        error('asset_path', field, '缺少本地文件绝对路径。')
        continue
      }
      if (checked.has(path)) continue
      checked.add(path)
      try {
        const stat = statSync(path)
        if (!stat.isFile() || stat.size === 0) error('empty_asset', field, '素材为空或不是普通文件。')
      } catch { error('missing_asset', field, '素材不存在或无法访问。') }
    }
  }
}

function checkSnapshot(kind, result, details, receipt, error) {
  const set = result.imageSet
  if (!nonempty(set?.materialKey) || !nonempty(set.title) || !nonempty(set.body) || !Array.isArray(set.images) ||
      (kind === 'image_set' && !set.images.length) || (set.contentType != null && set.contentType !== kind) ||
      (result.preparationKey && result.preparationKey !== set.materialKey)) {
    error('invalid_snapshot', 'result.imageSet', '缺少一致的图文或文章快照。')
    return
  }
  // An already submitted work must remain verifiable even if its local originals disappear.
  if (receipt) return
  const fields = ['order', 'sha256', 'width', 'height', 'name', 'href']
  if (details.materialKey !== set.materialKey || details.materials?.title !== set.title || details.materials?.body !== set.body ||
      !Array.isArray(details.images) || details.images.length !== set.images.length || set.images.some((img, i) =>
        img?.order !== i + 1 || !/^[a-f0-9]{64}$/i.test(img.sha256) || fields.some(k => details.images[i]?.[k] !== img[k]))) {
    error('snapshot_changed', 'result.imageSet', '图文版本、标题、正文、原图或顺序与任务快照不一致。')
  }
}

function bindingProblem(result, base, written) {
  const binding = result.accountBinding
  if (result.accountProtocol == null && binding == null && !written) return false
  if (result.accountProtocol != null && result.accountProtocol !== 1) return true
  return !validAccountBinding(binding, base)
}

function contentRoute(base, kind) {
  if (base === 'stickers') return 'stickers'
  if (kind === 'video') return 'video'
  return base === 'wechat' && kind === 'image_set' ? 'wechat_image_set' : 'non_video'
}

export function preflight(task, { phase, now = Date.now() } = {}) {
  const { id: taskId, platform: key, status } = task
  const result = task.result ?? {}, details = task.details ?? {}
  const errors = [], warnings = []
  const error = (code, field, message) => errors.push({ code, field, message })
  const warn = (code, field, message) => warnings.push({ code, field, message })
  const receipt = phase ? phase === 'receipt' : status === 'awaiting_user' || task.mode === 'receipt'
  const queued = !phase && !receipt && status === 'queued'
  const expected = receipt ? 'awaiting_user' : queued ? 'queued' : 'running'
  if (status !== expected || (!receipt && task.mode === 'receipt')) error('wrong_phase', 'status', `当前阶段要求任务为 ${expected}。`)
  const base = basePlatform(key)
  const historicalImages = key === 'wechat' && result.contentType === 'image_set'
  const kind = historicalImages ? 'image_set' : key.split('__')[1] ?? 'video'
  const written = kind !== 'video'
  const content = contentRoute(base, kind)
  if ((key !== 'stickers' && !accountBindingPlatforms.includes(base)) || (kind === 'article' && !articles.includes(base)) ||
      (details.platform?.id != null && details.platform.id !== base) || (result.contentType ?? 'video') !== kind ||
      (details.contentType ?? (receipt ? kind : 'video')) !== kind || (!written && result.imageSet != null)) {
    error('content_conflict', 'platform', '平台、内容类型或任务快照不一致，不能改走其他类型。')
  }
  if (bindingProblem(result, base, written)) {
    error('invalid_binding', 'result.accountBinding', '账号协议、原生身份或登录环境缺失或与平台不符。')
  }
  if (written) checkSnapshot(kind, result, details, receipt, error)

  const schedule = result.schedule
  const scheduled = ['requested', 'filled', 'confirmed'].includes(schedule?.state) && beijingMinute(schedule.at)
  const beforeTarget = scheduled && Date.parse(`${schedule.at}+08:00`) > now
  if (schedule != null && (!scheduled || content === 'stickers')) error('invalid_schedule', 'result.schedule', '定时状态、北京时间或平台不支持定时，不可降级为立即发布。')
  if (!receipt && scheduled && !beforeTarget) error('schedule_expired', 'result.schedule.at', '已到定时目标，禁止上传。')
  if (!receipt && scheduled && schedule.state !== 'requested') error('schedule_submitted', 'result.schedule.state', '定时表单已经回读或确认，禁止重复准备。')

  const draftIssue = receipt ? warn : error
  const blocked = Array.isArray(details.blocked) ? details.blocked.length : details.blocked
  if (blocked) draftIssue('blocked', 'details.blocked', nonempty(blocked) ? blocked : '该渠道已阻止重复准备。')
  else if (!task.details || details.materialError) draftIssue('material_error', 'details', '缺少可用的发布素材。')
  if (task.materialChanged || (result.preparationKey && result.preparationKey !== details.materialKey)) {
    draftIssue('material_changed', 'details.materialKey', '当前素材与任务准备时的指纹不一致。')
  }
  if (!receipt) {
    checkFiles(details, content, error)
    checkCopy(details.materials, key, content, error, warn)
  }

  // Recovery controls what may be touched. Scheduling and content still select their own guides.
  let route = scheduled ? 'scheduled' : content
  if (receipt) {
    route = !beforeTarget ? 'receipt' : schedule.state === 'filled' && schedule.readback === schedule.at ? 'confirm_schedule' : 'wait_schedule'
  } else if (result.recoveryDraftOnly) route = 'recovery_draft'
  else if (result.resumeAfterLogin) route = 'resume_after_login'
  else if (result.resumeFromPage || result.checkpoint || result.pageCheckpoint || result.imageReadback) route = 'resume_from_page'
  const references = [guides[content]]
  if (scheduled) references.push('schedule')
  if (['recovery_draft', 'resume_after_login', 'resume_from_page'].includes(route)) references.push('recovery')
  const claim = result.accountBinding || task.autoStart || result.autoStart ? 'start_bot' : 'claim'
  return { ok: !errors.length, taskId, platform: key, status, phase: receipt ? 'receipt' : 'prepare', route, content, scheduled,
    next: errors.length ? 'stop' : queued ? claim : route,
    requiresVideoProof: details.requiresVideoProof === true, references: references.map(name => `references/${name}.md`), errors, warnings }
}

export function channelsHandoffProblem(task, message, account) {
  if (task.platform !== 'channels') return ''
  const name = typeof message === 'string' && message.match(/^微信视频号[ \t]+([^\r\n]+?)[ \t]+的发布页已填好。/u)?.[1]?.trim()
  if (!name || name === '<账号名>') return '视频号 --message 须以「微信视频号 <账号名> 的发布页已填好。」开头，填写页面实读账号。'
  const channel = task.details?.channel
  // Bound accounts may have a new nickname. The server verifies their native identity.
  const names = task.result?.accountBinding ? [] : [channel?.account, channel?.configuredAccount, task.result?.expectedAccount]
  if ([account, ...names].some(value => nonempty(value) && value.trim() !== name)) return '视频号交接消息中的账号与任务或定时回读账号不一致。'
  return ''
}
