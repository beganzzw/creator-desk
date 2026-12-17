import { execFile } from 'node:child_process'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { basePlatform, contentKind } from '../content-key.mjs'
import { validAccountBinding } from '../account-bindings.mjs'

// Older WeChat image tasks shared the video platform key. A partial snapshot
// must still keep a task out of all video readers.
export function isVideoTask(key, result) {
  return contentKind(key) === 'video' && (result.contentType ?? 'video') === 'video' && result.imageSet == null
}

const minute = 60000
const fields = ['published','scheduled','pending','drafts','materials']
const labels = { login:'平台登录已失效，请在原账号环境完成登录。', mismatch:'账号或登录环境不一致，已暂停核对。', unavailable:'未能读取平台后台，保留原上传记录。', unknown:'后台证据不足，不能判断是否保留素材。', draft:'发现草稿候选，尚未验证素材和封面。', uploaded:'发现素材候选，尚未验证编辑页是否引用。', pending:'发现审核记录候选，等待后续核实。', scheduled:'发现定时记录候选，尚未确认预约。', published:'发现已发表候选，仍须核验公开状态和回执。' }

export function surveyJob(task, current) {
  const {result:r,details:d}=task, b=r.accountBinding, platform=basePlatform(task.platform)
  if (!isVideoTask(task.platform,r) || (d?.contentType ?? 'video') !== 'video' || (d?.platform?.id && d.platform.id !== platform)) return null
  if (task.mode!=='prepare' || !['awaiting_login','failed'].includes(task.status) || !r.autoStart || r.accountProtocol!==1 ||
      !validAccountBinding(b,platform) || !validAccountBinding(current,platform) || ['id','revision','nativeId','profileId','account'].some(k=>b[k]!==current[k]) ||
      r.expectedAccount && r.expectedAccount!==b.account || r.receipt || r.manualPublished || r.lookupOrigin || r.receiptRecovery || r.receiptImmediate ||
      !r.preparationKey || r.preparationKey!==d?.materialKey || d.blocked || d.materialError || task.mission?.registration || !d.materials?.title?.trim()) return null
  const page=platform==='youtube'?r.checkpoint:r.pageCheckpoint
  if (!page || page.taskSpaceId!==r.taskSpaceId || page.pageLabel!==r.pageLabel || !r.sessionVerifiedAt || page.channelId && page.channelId!==b.nativeId) return null
  const {title,body,topics}=d.materials
  return {taskId:task.id,workId:task.workId,platform,account:b.account,nativeId:b.nativeId,nativeType:b.nativeType,profileId:b.profileId,title,body,topics,
    filename:basename(d.assets?.find(a=>a.role==='video')?.path || ''),at:r.schedule?.at,since:task.createdAt?.slice(0,19).replace(' ','T'),spaceId:r.taskSpaceId,pageLabel:r.pageLabel}
}

export function runSurvey(input, callback) {
  const script=fileURLToPath(new URL(input.platform==='wechat'?'../scripts/wechat-survey.mjs':'../scripts/platform-survey.mjs',import.meta.url))
  const env={...process.env}
  for(const name of Object.keys(env)) if (/^CREATOR_DESK_(RUN_TOKEN|TASK|PHASE|TOKEN)$/.test(name)) delete env[name]
  const child=execFile(process.execPath,[script],{env,windowsHide:true,maxBuffer:65536,encoding:'utf8'},(error,stdout)=>{
    let result
    try { if(!error) result=JSON.parse(stdout) } catch { /* incomplete response */ }
    callback(result)
  })
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(input))
  return child
}

// A platform search result is a lead. It never grants upload, submission or receipt authority.
export function summarizeSurvey(input, raw, previous, at, now) {
  let outcome=Object.hasOwn(labels,raw?.outcome)?raw.outcome:'unavailable'
  const identity=raw?.identity
  const verified=identity?.profileId===input.profileId && identity?.nativeId===input.nativeId && identity?.type===input.nativeType
  if(!['login','mismatch','unavailable'].includes(outcome) && !verified) outcome=identity?'mismatch':'unavailable'
  const coverage=Object.fromEntries(fields.map(k=>[k,verified && raw?.coverage?.[k]===true]))
  const hit=raw?.candidate
  const sameTitle=typeof hit?.title==='string' && hit.title.trim().replace(/\s+/gu,' ')===input.title.trim().replace(/\s+/gu,' ')
  if(['published','scheduled'].includes(outcome) && (!sameTitle || !hit.id)) outcome='unknown'
  const id=typeof hit?.id==='string' && /^[\w:-]{1,128}$/.test(hit.id) ? hit.id : undefined
  const count=previous?.outcome===outcome ? Math.min((previous.count||1)+1,20) : 1
  const target=input.at && Date.parse(input.at+':00+08:00')
  let nextAt=now+Math.min(240,10*2**(count-1))*minute
  if(['login','mismatch'].includes(outcome) || (count>=5 && !['pending','scheduled'].includes(outcome))) nextAt=0
  if(target>now && !['login','mismatch'].includes(outcome)) nextAt=outcome==='scheduled'||!nextAt ? target : Math.min(target,nextAt)
  let detail=labels[outcome]
  if(outcome===raw?.outcome && verified && !['mismatch','login'].includes(outcome) && typeof raw.detail==='string' && raw.detail.length<=240 && !/https?:|cookie|secret|token|password|[\\/]|[\r\n]/i.test(raw.detail)) detail+=raw.detail
  return {at,outcome,coverage,detail,count,nextAt,...(verified && id && (sameTitle || outcome==='uploaded' && input.filename && [input.filename,input.filename.replace(/\.(mp4|mov|m4v|webm)$/i,'')].includes(hit?.title)) && !['unknown','unavailable','mismatch'].includes(outcome) && {candidateId:id})}
}

export function surveyDue(row, result) {
  if (!isVideoTask(row.platform, result) || result.restartRequest || result.chatRequested || result.backgroundStopped || result.waitReason==='schedule' || result.interruption==='pause') return 0
  if (result.backgroundCheck) return result.backgroundCheck.nextAt || 0
  const stamp=Date.parse(row.updated_at.replace(' ','T')+'+08:00')
  return Number.isFinite(stamp) ? stamp+2*minute : 0
}

// A list row with the same title or the requested minute alone is never booking proof.
export function verifiedBooking(input,raw,check,now) {
  const hit=raw?.candidate
  if(!input.at || !input.body?.trim() || check.outcome!=='scheduled' || check.coverage.scheduled!==true ||
      !check.candidateId || hit?.id!==check.candidateId || hit.exactContent!==true || raw.identity?.name!==input.account) return false
  const target=Date.parse(input.at+':00+08:00')
  const actual=hit.time===input.at ? target : typeof hit.time==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(hit.time) ? Date.parse(hit.time) : NaN
  return target>now && Math.floor(actual/minute)===Math.floor(target/minute)
}
