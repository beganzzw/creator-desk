import { delegationChoices } from '../bot-mentions.mjs'

// ids comes from validatedMentions(body.reply, body.mentions).
export function validateDelegation(task, body, ids) {
  const { delegation: tool, attachments = [], referenceWorkId = '' } = body
  if (tool === undefined) return { tool: null }
  if (body.mode !== undefined && body.mode !== 'auto') return { error: '只读对话不能委派。' }
  if (!Array.isArray(attachments) || attachments.length || referenceWorkId !== '') {
    return { error: '带附件或作品引用的消息不能委派。' }
  }
  if (body.restartId !== undefined || body.restartAccount !== undefined || body.restartProfileId !== undefined) {
    return { error: '委派和任务确认需要分开发送。' }
  }
  if (!delegationChoices(task, ids).some(([name]) => name === tool)) {
    return { error: '当前任务或提及的 Bot 不支持该委派动作。' }
  }
  return { tool }
}
