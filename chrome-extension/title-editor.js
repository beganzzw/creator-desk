import { titleLimit, titleLength } from './title-limits.js'
import { deskRequest, fetchDraft } from './desk-api.js'

export function titleStats(platform, title) {
  const limit = titleLimit(platform)
  const length = titleLength(title)
  return { length, limit, over: length > (limit || 256) }
}

export const originalTitle = draft => draft.originalTitle ?? draft.materials.originalTitle ?? draft.materials.title ?? ''

export async function savePublishTitle(task, draft, title) {
  const { origin, workId, platform, method, scheduledAt } = task
  const manual = method === 'manual'
  // The scheduled/manual key also binds the account and time. Only the source key identifies the copy.
  const materialKey = manual ? draft.sourceMaterialKey : draft.materialKey
  if (!materialKey || task.materialKey !== draft.materialKey || draft.work.id !== workId ||
      (manual && (draft.channelId !== platform || (draft.scheduledAt || '') !== (scheduledAt || '')))) {
    throw Error('发布素材已变更，请从工作台重新打开发布页。')
  }
  const result = await deskRequest(origin, '/api/publish-title', { workId, platform, materialKey, title })
  if (!result?.ok) throw Error('标题未保存。')
  // Both keys can change after a title edit. Do not send the old key when rebinding.
  const next = await fetchDraft(origin, workId, platform, { method, scheduledAt })
  if (next.blocked || !next.materialKey || next.work?.id !== workId || next.platform?.id !== draft.platform.id ||
      (next.materials?.title ?? '') !== (title || originalTitle(next)) ||
      ['account', 'configuredAccount'].some(key => next.channel?.[key] !== draft.channel[key]) ||
      (manual && (next.method !== method || !next.sourceMaterialKey || next.channelId !== platform ||
        next.contentType !== draft.contentType || (next.scheduledAt || '') !== (scheduledAt || '')))) {
    throw Error('标题已保存，发布信息已变化，请从工作台重新打开发布页。')
  }
  return next
}

export async function savePublishCopy(task, draft, patch) {
  const { origin, workId, platform, method, scheduledAt } = task
  const manual = method === 'manual'
  const materialKey = manual ? draft.sourceMaterialKey : draft.materialKey
  if (!materialKey || task.materialKey !== draft.materialKey || draft.work.id !== workId ||
      (manual && (draft.channelId !== platform || (draft.scheduledAt || '') !== (scheduledAt || '')))) {
    throw Error('发布素材已变更，请从工作台重新打开发布页。')
  }
  const result = await deskRequest(origin, '/api/publish-copy', { workId, platform, materialKey, ...patch })
  if (!result?.ok) throw Error('文案未保存。')
  const next = await fetchDraft(origin, workId, platform, { method, scheduledAt })
  if (next.blocked || !next.materialKey || next.work?.id !== workId || next.platform?.id !== draft.platform.id ||
      ['account', 'configuredAccount'].some(key => next.channel?.[key] !== draft.channel[key]) ||
      (manual && (next.method !== method || !next.sourceMaterialKey || next.channelId !== platform ||
        next.contentType !== draft.contentType || (next.scheduledAt || '') !== (scheduledAt || '')))) {
    throw Error('文案已保存，发布信息已变化，请从工作台重新打开发布页。')
  }
  return next
}
