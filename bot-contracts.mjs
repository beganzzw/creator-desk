const profileKeys = ['purpose', 'tasks', 'inputs', 'outputs', 'completionCriteria', 'taskTemplate', 'resultType']
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const text = (value, limit) => typeof value === 'string' && value.length <= limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)
const keys = (value, allowed) => object(value) && Object.keys(value).every(key => allowed.includes(key))
const error = message => ({ errorStatus: 400, error: message })

export const defaultBotProfile = {
  purpose: '', tasks: [], inputs: [], outputs: [], completionCriteria: [], taskTemplate: '', resultType: 'text',
}
export const qualityBotProfile = {
  purpose: '检查作品实际成片和封面，交回有素材依据的质检结果。',
  tasks: ['读取视频和音轨结构', '解码检查成片', '检查音频电平和静音段', '记录封面尺寸'],
  inputs: ['当前版本的成片', '封面', '目标平台（可选）'],
  outputs: ['检查项及实际结果', '问题位置和素材引用', '仍需人工核对的项目'],
  completionCriteria: ['检查对应的素材版本', '每项结果有依据', '人工画面和字幕检查不标作机器通过'],
  taskTemplate: '检查本次交接的成片和封面，列出可验证的问题与时间点，并标明仍需人工核对的项目。',
  resultType: 'media-quality',
}
export const piBotProfile = {
  purpose: '在指定平台准备作品发布页面，并交还用户确认。',
  tasks: ['核对平台账号', '上传并填写发布页', '保留原草稿供继续填写'],
  inputs: ['成片', '封面', '平台文案', '目标平台和账号'],
  outputs: ['已填写的发布页面', '草稿和浏览器交接记录'],
  completionCriteria: ['素材与当前版本一致', '账号和声明已核对', '页面已交还用户'],
  taskTemplate: '', resultType: 'text',
}

export function botProfile(input) {
  if (!keys(input, profileKeys) || !profileKeys.every(key => Object.hasOwn(input, key)) ||
      !text(input.purpose, 1000) || !text(input.taskTemplate, 4000) || !['text', 'media-quality'].includes(input.resultType)) {
    return error('职责配置格式无效，请填写职责、任务模板和结果类型。')
  }
  const value = { purpose: input.purpose.trim(), taskTemplate: input.taskTemplate.trim(), resultType: input.resultType }
  for (const key of ['tasks', 'inputs', 'outputs', 'completionCriteria']) {
    if (!Array.isArray(input[key]) || input[key].length > 20 || input[key].some(item => !text(item, 300) || !item.trim())) {
      return error('任务、输入、交付和完成标准各最多 20 项，每项最多 300 字。')
    }
    value[key] = input[key].map(item => item.trim())
  }
  return { value }
}

export function qualityReport(input, assets) {
  if (!keys(input, ['type', 'version', 'summary', 'checks', 'issues']) || input.type !== 'media-quality' || input.version !== 1 ||
      !text(input.summary, 2000) || !input.summary.trim() || !Array.isArray(input.checks) || !input.checks.length || input.checks.length > 200 ||
      !Array.isArray(input.issues) || input.issues.length > 200) return error('质检报告须包含有效的摘要、检查项和问题列表。')
  const value = { type: 'media-quality', version: 1, summary: input.summary.trim(), checks: [], issues: [] }
  const reference = item => item.assetIndex == null || (Number.isSafeInteger(item.assetIndex) && item.assetIndex >= 0 && item.assetIndex < assets.length)
  for (const [collection, allowed] of [['checks', ['id', 'label', 'status', 'detail', 'assetIndex']],
    ['issues', ['id', 'message', 'severity', 'assetIndex', 'time']]]) {
    const seen = new Set()
    for (const item of input[collection]) {
      if (!keys(item, allowed) || !text(item.id, 100) || !item.id.trim() || seen.has(item.id) || !reference(item)) {
        return error('质检报告包含重复检查项或无效的素材引用。')
      }
      seen.add(item.id)
      if (collection === 'checks') {
        if (!text(item.label, 150) || !item.label.trim() || !text(item.detail, 2500) || !['passed', 'failed', 'unverified'].includes(item.status)) {
          return error('质检检查项状态或说明无效。')
        }
      } else if (!text(item.message, 2500) || !item.message.trim() || !['error', 'warning'].includes(item.severity) ||
          (item.time != null && (!Number.isFinite(item.time) || item.time < 0 || item.time > 86400 ||
            !Number.isSafeInteger(item.assetIndex) || assets[item.assetIndex]?.role !== 'video'))) {
        return error('质检问题的位置、级别或说明无效。')
      }
      value[collection].push({ ...item })
    }
  }
  return { value }
}
