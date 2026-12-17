import { randomUUID } from 'node:crypto'
import { validAccountBinding, validAccountIdentity } from '../account-bindings.mjs'

export function surveyEligible(task) {
  const r = task.result
  return task.platform === 'channels' && task.mode === 'prepare' && task.canRequestRestart && !task.materialChanged &&
    ['failed','awaiting_login'].includes(task.status) && !r.checkpoint && !r.botBinding && !r.lookupOrigin &&
    !r.receipt && !r.receiptImmediate && !r.manualPublished && !r.receiptRecovery &&
    (r.accountProtocol == null && !r.accountBinding || r.accountProtocol === 1 && validAccountBinding(r.accountBinding,'channels'))
}

// A historical account name is not an identity. Bind only this recovery attempt, never the global registry.
export function recoveryTarget(task, account, profile, bindings) {
  if ([task.result.expectedAccount,task.details?.channel?.configuredAccount,task.details?.channel?.account].some(value => value && value !== account)) return null
  if (!surveyEligible(task) || !account || !profile?.id || !profile.name) return null
  const fixed = task.result.accountBinding
  const current = bindings.forAccount('channels', account)
  const known = bindings.knownIdentity('channels', account)
  if (fixed && (fixed.account !== account || fixed.profileId !== profile.id || current &&
      (fixed.nativeId !== current.nativeId || fixed.profileId !== current.profileId))) return null
  if (current && current.profileId !== profile.id) return null
  if (bindings.list().some(b => b.platform === 'channels' && b.profileId === profile.id && b.account !== account)) return null
  const nativeId = fixed?.nativeId || current?.nativeId || known?.nativeId
  if (known && known.nativeId !== nativeId) return null
  return { account, profileId: profile.id, profileName: profile.name, nativeId, revision: current?.revision ?? null, bindingId: current?.id ?? null }
}

export function surveyInput(task, target) {
  const { title, body, topics } = task.details.materials
  return { taskId: task.id, account: target.account, profileId: target.profileId, nativeId: target.nativeId,
    spaceId: task.result.taskSpaceId, pageLabel: task.result.pageLabel, title, body, topics }
}

export function surveyDecision(task, target, info, bindings, at) {
  const identity = info?.identity
  const current = recoveryTarget(task, target.account, { id: target.profileId, name: target.profileName }, bindings)
  const reason = { login: '该环境需要登录视频号，请完成登录后重新检查。', mismatch: '实际账号或环境与本任务不一致。', unavailable: '本次无法读取视频号，原任务已保留。' }
  if (!current || current.revision !== target.revision || current.bindingId !== target.bindingId || current.nativeId !== target.nativeId ||
      info?.profileId !== target.profileId || !validAccountIdentity('channels', identity) || !identity.name ||
      (target.nativeId ? target.nativeId !== identity.nativeId : identity.name !== target.account) ||
      !['published','pending','draft','clear','unknown'].includes(info.outcome)) {
    return { outcome: 'unverified', detail: reason[info?.outcome] || '无法确认本任务的实际账号和环境，未改变原页。' }
  }
  const other = bindings.forIdentity('channels', identity)
  if (other && other.account !== target.account) return { outcome: 'unverified', detail: '真实账号的已有归属与所选账号冲突。' }
  const binding = task.result.accountBinding || other || { version:1, id:`recovery-${randomUUID()}`, platform:'channels',
    account:target.account, profileId:target.profileId, profileName:target.profileName, nativeType:identity.nativeType,
    nativeId:identity.nativeId, displayName:identity.name, verifiedAt:at, revision:1 }
  if (!validAccountBinding(binding,'channels')) return { outcome:'unverified', detail:'账号身份不完整，无法继续。' }
  const { result:r } = task
  const coverage = { works:info.coverage?.works === true, drafts:info.coverage?.drafts === true }
  const original = ['available','missing','delegated'].includes(info.original) ? info.original : 'unknown'
  const outcome = info.outcome === 'clear' && (!coverage.works || !coverage.drafts) ? 'unknown' : info.outcome
  const possibleUpload = r.pageCheckpoint || r.firstUploadAttempted || r.preparedMaterials || r.priorUploadEvidence ||
    ['progress','processing','ready'].includes(r.uploadObservation?.outcome) || task.mission?.progress?.videoUploaded === true ||
    r.log?.some(line => !line.readonly && /上传成功|已(?:经)?(?:手动)?上传|人工回复：(?:上传了|上传好了|我?发布了)/.test(line.text))
  const kind = ['published','pending'].includes(outcome) ? 'check' : ['available','delegated'].includes(original) ? 'resume' : original !== 'missing' ? null :
    outcome === 'clear' && !possibleUpload && /未上传任何文件|尚未选择或上传|尚未选片|未选择任何文件/.test(r.message) ? 'fresh' : 'rebuild'
  const summary = typeof info.detail === 'string' ? info.detail.slice(0,360) : ''
  const detail = `${summary}${kind === 'rebuild' ? '可建立新空间查找并恢复已有草稿，不允许选片。' : kind === 'fresh' ? '首次选片仍需单独确认。' : ''}`
  return { outcome, detail, coverage, original, binding, kind }
}

export function stageRecovery(task, decision, kind, now) {
  if (!surveyEligible(task) || decision?.kind !== kind || decision.original !== 'missing' || !validAccountBinding(decision.binding,'channels')) return null
  const r = task.result
  const previous = { taskSpaceId:r.taskSpaceId, pageLabel:r.pageLabel, pageCheckpoint:r.pageCheckpoint, at:now,
    interruption:r.interruption, message:r.message, accountBinding:r.accountBinding }
  r.recoveryHistory = [...(r.recoveryHistory || []), previous]
  for (const key of ['taskSpaceId','pageLabel','pageCheckpoint','resumeAfterLogin','resumeFromPage','resumeFromCheckpoint','waitReason','firstUploadRequest','restartRequest','chatRequested','chatDraft']) delete r[key]
  Object.assign(r, { accountBinding:decision.binding, accountProtocol:1, expectedAccount:decision.binding.account,
    recoveryLaunch:kind, recoveryDraftOnly:true, autoStart:true, replyReadOnly:true, preparationKey:task.details.materialKey,
    message:kind === 'fresh' ? '已确认首次上传，等待再次检查账号和重复作品。' : '等待在核实的环境内恢复已有草稿，不重新选片。' })
  return r
}
