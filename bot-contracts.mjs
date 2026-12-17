import { isAbsolute } from 'node:path'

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
export const repairBotProfile = {
  purpose: '修复质检发现的可自动处理问题，只调整封面比例和过低音量，其余问题交回人工。',
  tasks: ['读取质检报告和素材清单', '把封面裁剪或缩放到目标比例', '提升过低音量并另存新文件', '记录修复后的素材和剩余问题'],
  inputs: ['当前版本的成片和封面', '质检报告', '目标平台（可选）'],
  outputs: ['修复后的素材副本和路径', '每项修复的实际结果', '仍需人工处理的项目'],
  completionCriteria: ['只处理封面比例和过低音量', '不覆盖、不改动原素材', '每项结果可核对', '其余问题交回人工'],
  taskTemplate: '根据质检报告修复本次交接的封面比例和过低音量，输出新文件并保留原素材；其他问题不要改动，标记为需人工处理。',
  resultType: 'media-repair',
}
export const reviewBotProfile = {
  purpose: '分析所选作品的平台数据与评论，或对比指定系列的作品表现。',
  tasks: ['汇总本作品各平台的发布与采集记录', '分析播放和互动表现及历史变化', '结合评论归纳反馈', '给出下一次可验证的改进建议'],
  inputs: ['指定作品', '该作品的平台数据快照', '已核实归属的评论', '复盘重点'],
  outputs: ['针对本作品的复盘报告', '使用的数据和来源', '可执行的改进建议与待补数据'],
  completionCriteria: ['区分缺失与零值', '保留数据来源和观察时间', '结论指向本作品且有指标依据', '不将相关性写成已证实的因果关系'],
  taskTemplate: '', resultType: 'text',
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
      !text(input.purpose, 1000) || !text(input.taskTemplate, 4000) || !['text', 'media-quality', 'media-repair'].includes(input.resultType)) {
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

const repairItemKeys = ['assetIndex', 'kind', 'status', 'detail', 'output', 'verified']
const repairOutputKeys = ['path', 'size', 'mtimeMs']

function repairOutput(input) {
  if (!keys(input, repairOutputKeys) || !text(input.path, 4000) || !isAbsolute(input.path) ||
      typeof input.size !== 'number' || !Number.isFinite(input.size) || input.size < 0 ||
      typeof input.mtimeMs !== 'number' || !Number.isFinite(input.mtimeMs)) return null
  return { path: input.path, size: input.size, mtimeMs: input.mtimeMs }
}

export function repairReport(input, assets) {
  if (!keys(input, ['type', 'version', 'summary', 'items']) || input.type !== 'media-repair' || input.version !== 1 ||
      !text(input.summary, 600) || !input.summary.trim() || !Array.isArray(input.items) || input.items.length > 64) {
    return error('修复报告须包含有效的摘要和修复项列表。')
  }
  const value = { type: 'media-repair', version: 1, summary: input.summary.trim(), items: [] }
  for (const item of input.items) {
    if (!keys(item, repairItemKeys) || !Number.isSafeInteger(item.assetIndex) || item.assetIndex < 0 || item.assetIndex >= assets.length ||
        !['cover-ratio', 'audio-loudness', 'manual'].includes(item.kind) ||
        !['fixed', 'manual', 'failed'].includes(item.status) || !text(item.detail, 600) || !item.detail.trim() ||
        (item.verified != null && typeof item.verified !== 'boolean' && !(text(item.verified, 600) && item.verified.trim()))) {
      return error('修复报告包含无效的修复项、素材引用或状态。')
    }
    const copy = { assetIndex: item.assetIndex, kind: item.kind, status: item.status, detail: item.detail.trim() }
    if (item.verified != null) copy.verified = typeof item.verified === 'boolean' ? item.verified : item.verified.trim()
    if (item.output != null) {
      const output = repairOutput(item.output)
      if (!output) return error('修复后的素材须给出绝对路径、文件大小和修改时间。')
      copy.output = output
    }
    if (item.status === 'fixed' && !copy.output) return error('标记为已修复的修复项必须给出修复后的素材。')
    value.items.push(copy)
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
