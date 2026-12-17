import childProcess from 'node:child_process'
import * as browserProfile from '../browser-profile.mjs'
import { resultFor, validInput } from '../scripts/channels-recovery.mjs'

export function parseRecovery(input, stdout, stderr = '') {
  const failed = resultFor(input.profileId)
  try {
    const prefix = 'CHANNELS_RECOVERY='
    const lines = `${stdout}\n${stderr}`.split(/\r?\n/).filter(s => s.startsWith(prefix))
    if (lines.length !== 1) return failed
    const r = JSON.parse(lines[0].slice(prefix.length))
    if (r.profileId !== input.profileId || !['available','missing','delegated','unknown'].includes(r.original) ||
      !['published','pending','draft','unknown','login','mismatch','unavailable'].includes(r.outcome) ||
      r.coverage?.works !== false || r.coverage?.drafts !== false) return failed
    let identity
    if (['published','pending','draft','unknown'].includes(r.outcome)) {
      const id = r.identity
      if (id?.nativeType !== 'channels.finder' || id.name !== input.account || typeof id.nativeId !== 'string' ||
        !/^[\w-]{1,128}$/.test(id.nativeId) || (input.nativeId && input.nativeId !== id.nativeId)) return failed
      identity = { nativeType: 'channels.finder', nativeId: id.nativeId, name: input.account }
    }
    return resultFor(input.profileId, r.outcome, r.original, identity,
      r.detail === resultFor(input.profileId, 'unknown', r.original, identity, true).detail)
  } catch { return failed }
}

export function launchChannelsRecovery(input, callback) {
  const { taskId, account, profileId, nativeId, spaceId, pageLabel, title, body, topics } = input
  const job = structuredClone({ taskId, account, profileId, nativeId, spaceId, pageLabel, title, body, topics })
  if (!validInput(job)) throw Error('invalid_input')
  const encoded = Buffer.from(JSON.stringify(job)).toString('base64url')
  if (encoded.length > 28000) throw Error('invalid_input')
  const script = new URL('../scripts/channels-recovery.mjs', import.meta.url)
  script.searchParams.set('job', encoded)
  const url = script.href.replaceAll("'", '%27').replaceAll('$', '%24').replaceAll('`', '%60')
  return childProcess.execFile(browserProfile.egoExecutable(), ['nodejs', '-e', `await import('${url}')`],
    { shell: false, windowsHide: true, timeout: 90000, maxBuffer: 65536, encoding: 'utf8' },
    (error, stdout, stderr) => callback(error ? resultFor(profileId) : parseRecovery(job, stdout, stderr)))
}
