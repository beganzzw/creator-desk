// Ego account bridge. callback(result) always receives a sanitized result.
// launchBrowserSession returns the owned ChildProcess immediately. The runner owns
// cancellation and must reject callbacks for a revoked slot/token, including late exits.
import childProcess from 'node:child_process'
import { egoExecutable as binary } from './browser-profile.mjs'
import { isAccountAction, validAccountRequest, normalizeIdentity, safeSessionReason, sessionReasons } from './scripts/browser-account-session.mjs'

const marker = 'BROWSER_ACCOUNT_JSON='
const allowedReasons = new Set(sessionReasons)
const maxOutput = 128 * 1024
const validText = (value, max = 256) => typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value)
const validSpace = value => Number.isSafeInteger(value) && value > 0
const validPage = value => typeof value === 'string' && /^p[1-9]\d{0,3}$/.test(value)
const validVideo = value => typeof value === 'string' && value.length === 11 && /^[\w-]{11}$/.test(value)
const recoveryRequest = input => input.action === 'prepare' && input.platform === 'youtube' && validVideo(input.videoId) &&
  (input.recoverKnownVideo === undefined || typeof input.recoverKnownVideo === 'boolean') &&
  (input.recoverKnownVideo !== true || input.resume === true) &&
  input.expected?.nativeType === 'youtube.channel' && validText(input.expected.nativeId, 24) && /^UC[\w-]{22}$/.test(input.expected.nativeId)
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const failure = (input, reason) => input?.action === 'profiles' ? { profiles: [], error: reason } :
  { status: 'error', profileId: validText(input?.profileId) ? input.profileId : '', reason }

function processReason(error) {
  if (error?.code === 'ENOENT') return 'reader_unavailable'
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'unverified_result'
  if (error?.killed || error?.code === 'ETIMEDOUT') return 'browser_timeout'
  return safeSessionReason(error)
}
function verifiedResult(input, value) {
  if (!record(value)) return null
  if (input.action === 'profiles') {
    if (!Array.isArray(value.profiles) || value.profiles.length > 256 ||
        value.profiles.some(row => !validText(row?.id) || !validText(row?.name, 128) || typeof row.isDefault !== 'boolean') ||
        new Set(value.profiles.map(row => row.id)).size !== value.profiles.length ||
        (value.error !== undefined && (!allowedReasons.has(value.error) || value.profiles.length))) return null
    return { profiles: value.profiles.map(({ id, name, isDefault }) => ({ id, name, isDefault })), ...(value.error && { error: value.error }) }
  }
  const requestedProfile = validText(input.profileId) ? input.profileId : ''
  if (!['ok', 'error', 'awaiting_login'].includes(value.status) || value.profileId !== requestedProfile ||
      (value.status !== 'error' && !validText(value.profileId))) return null
  const hasSpace = value.taskSpaceId !== undefined || value.pageLabel !== undefined
  if (hasSpace && (!validSpace(value.taskSpaceId) || !validPage(value.pageLabel))) return null
  if (input.action === 'check' && (hasSpace || value.status === 'awaiting_login')) return null
  if (input.action === 'login' && (value.status === 'ok' || (value.status === 'error' && hasSpace))) return null
  if (value.reason !== undefined && !allowedReasons.has(value.reason)) return null
  const hasRecovered = value.recoveredVideoId !== undefined, hasRequested = value.requestedVideoId !== undefined
  if (hasRecovered || hasRequested) {
    if (!hasSpace || !recoveryRequest(input) || (hasRecovered && hasRequested)) return null
    if (hasRecovered && (value.status !== 'ok' || !validVideo(value.recoveredVideoId) || value.recoveredVideoId !== input.videoId)) return null
    if (hasRequested && (!['error', 'awaiting_login'].includes(value.status) || !validVideo(value.requestedVideoId) || value.requestedVideoId !== input.videoId)) return null
    if (hasRequested && ['invalid_input', 'profile_unavailable', 'profiles_unavailable', 'unsupported_platform',
      'task_space_profile_mismatch', 'task_space_profile_unverified'].includes(value.reason)) return null
  }
  const result = { status: value.status, profileId: value.profileId,
    ...(hasSpace && { taskSpaceId: value.taskSpaceId, pageLabel: value.pageLabel }),
    ...(hasRecovered && { recoveredVideoId: value.recoveredVideoId }),
    ...(hasRequested && { requestedVideoId: value.requestedVideoId }),
    ...(value.reason && { reason: value.reason }) }
  if (value.status === 'error') {
    if (!value.reason || value.identity) return null
    if (hasSpace && input.taskSpaceId !== undefined && !hasRequested &&
        (value.taskSpaceId !== input.taskSpaceId || value.pageLabel !== (input.pageLabel ?? 'p1'))) return null
    return result
  }
  if (value.status === 'awaiting_login') {
    if (!hasSpace || value.identity || value.reason !== 'login_required') return null
    if (input.action === 'space' || (input.action === 'prepare' && input.taskSpaceId !== undefined && !hasRequested &&
        (value.taskSpaceId !== input.taskSpaceId || value.pageLabel !== (input.pageLabel ?? 'p1')))) return null
    return result
  }
  if (value.reason !== undefined) return null
  if (input.action === 'space') {
    if (!hasSpace || value.identity || value.taskSpaceId !== input.taskSpaceId || value.pageLabel !== input.pageLabel) return null
    return result
  }
  if (input.action === 'prepare' && !hasSpace) return null
  const identity = normalizeIdentity(input.platform, value.identity)
  // The protocol requires strings, even where an ID could fit safely in a Number.
  if (!identity || typeof value.identity.nativeId !== 'string') return null
  if (input.taskSpaceId !== undefined && !hasRecovered && (!hasSpace || value.taskSpaceId !== input.taskSpaceId || value.pageLabel !== (input.pageLabel ?? 'p1'))) return null
  if (input.expected && (input.expected.nativeType !== identity.nativeType || input.expected.nativeId !== identity.nativeId)) {
    return { ...failure(input, 'account_mismatch'), ...(hasSpace && { taskSpaceId: value.taskSpaceId, pageLabel: value.pageLabel }),
      ...(hasRecovered && { requestedVideoId: input.videoId }) }
  }
  return { ...result, identity }
}
function parseResult(input, stdout, stderr) {
  if (typeof stdout !== 'string' || typeof stderr !== 'string' || Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > maxOutput) return failure(input, 'unverified_result')
  const lines = [stdout, stderr].flatMap(output => output.split(/\r?\n/)).filter(line => line.startsWith(marker))
  if (lines.length !== 1 || lines[0].length > 64 * 1024) return failure(input, 'unverified_result')
  try { return verifiedResult(input, JSON.parse(lines[0].slice(marker.length))) ?? failure(input, 'unverified_result') }
  catch { return failure(input, 'unverified_result') }
}

export function launchBrowserSession(input, callback) {
  if (!record(input) || typeof callback !== 'function') throw new Error('invalid_input')
  let job, encoded
  try {
    if (isAccountAction(input.action) && !validAccountRequest(input)) throw new Error()
    // Snapshot input so mutation after launch cannot change response verification.
    encoded = Buffer.from(JSON.stringify({ ...input, action: input.action ?? 'inspect' }), 'utf8').toString('base64url')
    if (encoded.length > 16384) throw new Error()
    job = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if ((isAccountAction(job.action) ? !validAccountRequest(job) : !['profiles', 'inspect', 'prepare', 'space'].includes(job.action)) ||
        (job.recoverKnownVideo !== undefined && typeof job.recoverKnownVideo !== 'boolean') ||
        (job.recoverKnownVideo === true && !recoveryRequest(job))) throw new Error()
  } catch { throw new Error('invalid_input') }
  const script = new URL('./scripts/browser-account-session.mjs', import.meta.url)
  script.searchParams.set('input64', encoded)
  // All user data is structured base64url JSON. The only code interpolated into -e
  // is a percent-encoded file URL, passed as an argument with shell disabled.
  const url = script.href.replaceAll("'", '%27').replaceAll('$', '%24').replaceAll('`', '%60')
  let delivered = false
  const deliver = (error, stdout = '', stderr = '') => {
    if (delivered) return
    delivered = true
    const result = error ? failure(job, processReason(error)) : parseResult(job, stdout, stderr)
    callback(result)
  }
  return childProcess.execFile(binary(), ['nodejs', '-e', `await import('${url}')`], {
    shell: false, windowsHide: true, timeout: 70000, maxBuffer: maxOutput, encoding: 'utf8',
  }, deliver)
}

export function readBrowserSession(input) {
  return new Promise(resolve => {
    try { launchBrowserSession(input, resolve) }
    catch (error) { resolve(failure(input, safeSessionReason(error))) }
  })
}
export function readBrowserProfiles() {
  return readBrowserSession({ action: 'profiles' })
}
