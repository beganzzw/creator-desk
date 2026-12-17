// ego-browser nodejs -e "await import('file:///.../inspect-upload.mjs?task=task-abcd&desk=http://127.0.0.1:8789')"
import { validAccountBinding } from '../account-bindings.mjs'

const unavailable = detail => ({ outcome: 'unavailable', detail })
const mismatch = detail => ({ outcome: 'mismatch', detail })
const unknown = { outcome: 'unknown', detail: '原页没有可唯一确认的视频上传状态。' }
const delegated = unavailable('原空间由用户控制，无法无干扰读取，未接管或查看页面。')
const routes = {
  wechat: ['mp.weixin.qq.com', '/cgi-bin/appmsg', '/cgi-bin/video', '/cgi-bin/videomsg', '/cgi-bin/operate_video', '/cgi-bin/video_edit', '/cgi-bin/mmvideo'],
  channels: ['channels.weixin.qq.com', '/platform/post/create'],
  douyin: ['creator.douyin.com', '/creator-micro/content/upload', '/creator-micro/content/publish'],
  xhs: ['creator.xiaohongshu.com', '/publish/publish'],
  bilibili: ['member.bilibili.com', '/platform/upload/video/frame'],
  kuaishou: ['cp.kuaishou.com', '/article/publish/video'],
  zhihu: ['www.zhihu.com', '/upload-video'],
  youtube: ['studio.youtube.com'],
}

// Use the reader's actual eligibility checks before offering live inspection to the model.
export function uploadInspectionProblem(task) {
  const r = task.result
  const page = task.platform === 'youtube' ? r.checkpoint : r.pageCheckpoint
  const issues = []
  if (!validAccountBinding(r.accountBinding, task.platform)) issues.push('没有可核验的账号环境绑定')
  if (!page) issues.push('没有登记上传检查点')
  else if (page.taskSpaceId !== r.taskSpaceId || page.pageLabel !== r.pageLabel) issues.push('上传检查点与原页不一致')
  if (issues.length) return `这条任务${issues.join('，')}，无法读取原页进度。`
  const ctx = context({ ...task, result: { ...r, chatRequested: { tool: 'inspect' } } }, task.id)
  if (ctx?.handedOff) return '原页已经交还，不能直接读取进度。'
  return ctx ? '' : '当前任务不满足原页读取条件。'
}

function context(task, id) {
  const r = task?.result
  if (task?.id !== id || task.mode !== 'prepare' || (r?.chatRequested?.tool !== 'inspect' && task.backgroundChecking!==true) ||
      !(task.status === 'awaiting_login' || (task.status === 'failed' && (task.awaitingUpload === true || task.backgroundChecking===true))) ||
      r.receipt || r.receiptRecovery || r.manualPublished || task.materialChanged) return null
  if (r.handedOffAt || r.manualHandoff) return { handedOff: true }
  const { taskSpaceId: spaceId, pageLabel: label } = r
  const platform = task.platform
  if (typeof platform !== 'string' || !Object.hasOwn(routes, platform) || !Number.isSafeInteger(spaceId) || spaceId < 1 ||
      typeof label !== 'string' || !/^p[1-9]\d{0,3}$/.test(label)) return null
  const [host, ...paths] = routes[platform]
  const binding = r.accountBinding
  if ((r.accountProtocol !== undefined && r.accountProtocol !== 1) || !validAccountBinding(binding, platform)) return null
  const { profileId, nativeId } = binding
  const checkpoint = platform === 'youtube' ? r.checkpoint : r.pageCheckpoint
  if (checkpoint && (checkpoint.taskSpaceId !== spaceId || checkpoint.pageLabel !== label)) return null
  if (platform === 'youtube' ? r.pageCheckpoint : r.checkpoint) return null
  if (platform === 'youtube') {
    if ((checkpoint && checkpoint.channelId !== nativeId) || (r.botBinding && r.botBinding.channelId !== nativeId)) return null
    if (checkpoint?.videoId != null && (typeof checkpoint.videoId !== 'string' || !/^[\w-]{11}$/.test(checkpoint.videoId))) return null
    paths.push(`/channel/${nativeId}`, `/channel/${nativeId}/videos/upload`, `/channel/${nativeId}/videos/short`)
  }
  return { id, spaceId, label, profileId, nativeId, platform, host, paths, status: task.status,
    turn: r.chatRequested?.turnId, request: r.chatRequested?.at, background: task.backgroundChecking===true, updated: task.updatedAt, registered: Boolean(checkpoint),
    videoId: platform === 'youtube' ? checkpoint?.videoId : undefined }
}

// Runs in the original document. Never request a URL (it may contain a token), a
// snapshot, an input value, file metadata, editor text or the contents of a form.
export function observeUpload({ host, paths, platform, videoId }) {
  if (location.origin !== `https://${host}` || !paths.includes(location.pathname)) return 'route'
  const visible = el => el.getClientRects().length && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest('[hidden],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"]),[role="textbox"]')
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible)
  const account = platform === 'wechat' ? window.wx?.data?.user_name : undefined
  if (platform === 'wechat' && (typeof account !== 'string' || !/^gh_[\w-]{1,100}$/.test(account))) return 'identity'
  const youtube = platform === 'youtube'
  const roots = shown(document, youtube ? 'ytcp-uploads-dialog' : [
    '#js_video_upload', '#js_video_uploader', '#js_upload_video', '#video_upload', '.video_upload', '.video_uploader',
    '.video-upload', '.video-uploader', '.upload-video', '.upload_video', '.video-upload-container',
    '.video_upload_area', '.video_upload_box', '.video-upload-box', '.js_video_upload', '.js_video_uploader',
    '.weui-desktop-video-upload', '.weui-desktop-video-uploader', '[data-type="video"][class*="upload"]',
  ].join(','))
  const outer = roots.filter(el => !roots.some(other => other !== el && other.contains(el)))
  if (outer.length !== 1) return outer.length ? 'multiple' : 'surface'
  const [root] = outer
  if (youtube && videoId && root.videoId !== videoId) return 'video'
  const sample = state => ({ state, account })
  const bars = shown(root, 'progress,[role="progressbar"],.weui-desktop-progress__bar,.weui-desktop-progress__inner,.upload_progress_bar,.upload-progress-bar')
  const labels = shown(root, '.upload_status,.upload-status,.video_upload_status,.upload_state,.upload-progress-text,.upload_progress_text,.progress_percent,.progress-percent,.weui-desktop-progress__percent,.weui-desktop-progress__text,.weui-desktop-upload__status,ytcp-video-upload-progress #progress-label')
  if (bars.length > 1 || labels.length > 6 || shown(root, '.upload-item,.upload_item,.video-item,.video_item').length > 1) return 'multiple'
  const values = new Set(), phases = new Set()
  let processingPercent
  const percent = value => {
    if (!/^\d{1,3}(?:\.\d{1,3})?$/.test(value) || Number(value) > 100) return false
    values.add(Number(value))
    return true
  }
  for (const el of labels) {
    // Only a short, standalone status text node. Never concatenate descendants.
    if (el.childNodes.length !== 1 || el.firstChild.nodeType !== 3 || el.firstChild.length > 40) return sample('unknown')
    const text = el.firstChild.data.trim()
    const match = /^(?:(?:视频)?(上传中|正在上传|已上传|Uploading)\s*[:：]?\s*)?(\d{1,3}(?:\.\d{1,3})?)\s*[%％]$/i.exec(text)
    if (match) {
      if (!percent(match[2])) return sample('unknown')
      if (match[1]) phases.add('progress')
    } else if (/^(?:视频)?(?:正在上传|上传中|Uploading)[.…]*$/i.test(text)) phases.add('progress')
    else if (/^(?:视频)?(?:正在转码|转码中|正在处理|处理中|Processing)(?:\s*\d{1,2}%)?[.…]*$/i.test(text)) {
      phases.add('processing')
      const n = text.match(/(\d{1,2})%/)
      if (n && processingPercent != null && processingPercent !== Number(n[1])) return sample('unknown')
      if (n) processingPercent = Number(n[1])
    }
    else if (/^(?:视频)?(?:上传完成|上传成功|Upload complete)$/i.test(text)) phases.add('ready')
    else if (/^(?:未选择视频|尚未选择视频|未选择文件|No file selected)$/i.test(text)) phases.add('empty')
    else if (/^(?:视频)?上传(?:失败|已取消|已暂停)$/.test(text)) return sample('interrupted')
    else return sample('unknown')
  }
  for (const bar of bars) {
    const attr = name => bar.getAttribute(name)
    if (bar.localName === 'progress') {
      const val = attr('value'), max = attr('max') ?? '1'
      if (val === null || ![val, max].every(v => /^\d+(?:\.\d+)?$/.test(v) && Number.isFinite(+v)) || +max <= 0 || +val > +max) return sample('unknown')
      values.add(Number((+val / +max * 100).toFixed(3)))
    } else if (attr('aria-valuenow') !== null) {
      if ((attr('aria-valuemin') ?? '0') !== '0' || (attr('aria-valuemax') ?? '100') !== '100' || !percent(attr('aria-valuenow'))) return sample('unknown')
    } else if (bar.style.width.endsWith('%') && phases.has('progress')) {
      if (!percent(bar.style.width.slice(0, -1))) return sample('unknown')
    }
  }
  if (values.size > 1 || phases.size > 1) return sample('unknown')
  const [value] = values, [phase] = phases
  if (phase === 'empty' && (bars.length || values.size || shown(root, 'video').length)) return sample('unknown')
  if (phase === 'processing') {
    if (processingPercent != null && value != null && value !== processingPercent && value !== 100) return sample('unknown')
    return { ...sample(phase), processingPercent }
  }
  if (phase === 'ready') return sample(value == null || value === 100 ? phase : 'unknown')
  if (value != null && (phase === 'progress' || (!youtube && bars.length === 1 && value > 0))) return sample(value)
  return sample(phase || 'unknown')
}

function describe(reading, task) {
  if (reading === 'route' || reading === 'surface') return mismatch('无法确认原页仍是目标平台的视频上传页。')
  if (reading === 'video') return mismatch('无法核实原页视频与任务登记的视频一致。')
  if (reading === 'multiple') return { outcome: 'unknown', detail: '原页有多个上传控件或条目，无法确定本次进度。' }
  if (task.platform === 'wechat' && reading?.account !== task.nativeId) return mismatch('未能确认原页公众号与任务绑定账号一致。')
  const state = reading?.state
  if (Number.isFinite(state) && state >= 0 && state <= 100) return { outcome: 'progress', detail: `原页视频上传区显示 ${state}%，未确认处理或发布结果。` }
  switch (state) {
    case 'progress': return { outcome: state, detail: '原页显示正在上传视频，未确认百分比。' }
    case 'processing': {
      const n = reading.processingPercent
      const progress = Number.isInteger(n) && n >= 0 && n < 100 ? `，处理进度 ${n}%` : ''
      return { outcome: state, detail: `原页显示视频正在处理或转码${progress}，未核实发布状态。` }
    }
    case 'ready': return { outcome: state, detail: '原页显示视频上传完成，未核实发布状态。' }
    case 'empty': return { outcome: state, detail: '原页视频上传控件显示未选择文件，无法确认此前上传结果。' }
    case 'interrupted': return { outcome: 'unknown', detail: '原页显示上传失败、暂停或取消，未确认上传完成。' }
    default: return unknown
  }
}

export async function runInspectUpload(params, runtime = globalThis) {
  const id = params.get('task'), desk = params.get('desk')
  const port = desk?.match(/^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/)?.[1]
  if (params.size !== 2 || !/^task-[a-f\d]{1,64}$/i.test(id ?? '') || !port || +port > 65535 ||
      (process.env.CREATOR_DESK_TASK && process.env.CREATOR_DESK_TASK !== id)) return unavailable('任务或工作台地址无效。')
  const readTask = async () => {
    const res = await runtime.fetch(new URL(`/api/agent/tasks/${id}`, desk), { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(3000) })
    return res.ok ? context((await res.json())?.task, id) : null
  }
  let failure = '无法读取工作台任务。'
  try {
    const task = await readTask()
    if (task?.handedOff) return unavailable('任务已记录页面交还，未接管或查看页面。')
    if (!task) return unavailable('无法确认任务授权、账号绑定或原上传页登记。')
    const { spaceId, profileId, label } = task
    const prefix = `洞察发布 ${id}`
    const namePattern = new RegExp(`^${prefix}(?: [a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})?$`)
    let name
    async function checkSpace() {
      const matches = (await runtime.listTaskSpaces()).filter(s => s?.id === spaceId)
      if (!matches.length) return { ...unavailable('原空间已不存在。'), missing:true }
      if (matches.length !== 1) return unavailable('原空间不存在或无法唯一定位。')
      const [entry] = matches
      if (entry.createdBy !== 'agent' || typeof entry.name !== 'string' || !namePattern.test(entry.name) ||
          (name && entry.name !== name) || entry.profileId !== profileId) return mismatch('原空间的任务标识、创建者或浏览器环境不符。')
      name = entry.name
      if (['user', 'agentDelegatedToUser'].includes(entry.ownership)) return delegated
      if (entry.ownership !== 'agent') return unavailable('无法确认原空间控制权，未访问页面。')
    }
    failure = '无法核实原空间及浏览器环境。'
    const denied = await checkSpace()
    if (denied) return denied
    if (!task.registered) return unavailable('任务没有登记上传检查点，无法确认原上传页，未读取页面。')
    if ((await runtime.profiles()).filter(p => p?.id === profileId).length !== 1) return unavailable('任务绑定的浏览器环境无法唯一确认。')
    const changed = unavailable('任务、原页或控制权已变化，未确认上传进度。')
    const validate = async () => JSON.stringify(await readTask()) !== JSON.stringify(task) ? changed : await checkSpace()
    const beforeOpen = await validate()
    if (beforeOpen) return beforeOpen
    const space = await runtime.taskSpace(spaceId)
    const getPage = async () => {
      if (space.spaceId !== spaceId || space.name !== name || space.ownership !== 'agent') return null
      const pages = (await space.pages()).filter(p => p?.label === label)
      const [page] = pages
      return pages.length === 1 && page.spaceId === spaceId && ['agent', 'sdk'].includes(page.openedBy) &&
        typeof page.targetId === 'string' && page.targetId ? page : null
    }
    failure = '无法确认原页面标签、来源或控制权。'
    const page = await getPage()
    if (!page) return mismatch(failure)
    const target = page.targetId
    const before = await validate()
    if (before) return before
    failure = '原页只读核对未完成，无法确认上传进度。'
    const { host, paths, platform, videoId } = task
    const reading = await page.evaluate(observeUpload, { host, paths, platform, videoId })
    const after = await validate()
    if (after) return changed
    if ((await getPage())?.targetId !== target) return changed
    return describe(reading, task)
  } catch { return unavailable(failure) }
}

const params = new URL(import.meta.url).searchParams
if (params.has('task')) console.log('DESK_UPLOAD_JSON=' + JSON.stringify(await runInspectUpload(params)))

