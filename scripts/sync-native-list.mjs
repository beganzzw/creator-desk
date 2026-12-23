// Read-only profile-bound worker. Never reuse an editor or send login data to the desk.
import { canSyncPublication } from '../content-key.mjs'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { validAccountBinding, validAccountIdentity } from '../account-bindings.mjs'
import { egoExecutable } from '../browser-profile.mjs'
import { accountEntries, inspectAccount, nativeTypes, readProfiles, safeSessionReason } from './browser-account-session.mjs'

const readers = {
  wechat: async () => (await import('./sync-wechat-list.mjs')).readWechatPage,
  channels: async () => (await import('./sync-wechat-list.mjs')).readWechatPage,
  bilibili: async () => (await import('./sync-domestic-list.mjs')).readDomesticList,
  douyin: async () => (await import('./sync-domestic-list.mjs')).readDomesticList,
  youtube: async () => (await import('./sync-youtube-list.mjs')).readYoutubeList,
  zhihu: async () => (await import('./sync-creator-list.mjs')).readCreatorList,
  kuaishou: async () => (await import('./sync-creator-list.mjs')).readCreatorList,
}
const marker = 'NATIVE_LIST_JSON='
function fail(reason) { throw new Error(reason) }
function validate(job) {
  const { platform, accountBinding: b } = job ?? {}
  if (!Object.hasOwn(readers,platform) || (b != null && (!validAccountBinding(b, platform) ||
    (job.account != null && job.account !== b.account) || (job.nativeId != null && job.nativeId !== b.nativeId))) ||
    (job.profileId != null && job.profileId !== b?.profileId)) fail('invalid_input')
  const { account, nativeId } = b ?? job
  if (typeof account !== 'string' || !account || account !== account.trim() || account.length > 128 || /[\x00-\x1f\x7f]/.test(account) ||
    !validAccountIdentity(platform, { nativeType: nativeTypes[platform], nativeId }) || !/^[\w-]+$/.test(nativeId)) fail('invalid_input')
  const targets = job.targets ?? []
  if (!Array.isArray(targets) || targets.some(t => !t || typeof t.title !== 'string' || t.title.length > 1024 ||
      typeof t.id !== 'string' || !/^[\w:-]{0,128}$/.test(t.id) || !['video','image_set','article'].includes(t.contentType) ||
      !canSyncPublication(t.contentType==='video' ? platform : `${platform}__${t.contentType}`))) fail('invalid_input')
  return { platform, account, nativeId, targets, ...(b && { accountBinding: b }), interactive: job.interactive === true }
}

// Pages handed to the user for QR login stay in Ego until the next check resumes them.
async function handedOffSpaces(runtime, profileId, prefix) {
  const entries = await runtime.listTaskSpaces()
  return (Array.isArray(entries) ? entries : []).filter(s => s && s.profileId === profileId && s.createdBy === 'agent' &&
    typeof s.name === 'string' && s.name.startsWith(prefix) && ['agentDelegatedToUser', 'user'].includes(s.ownership))
    .sort((a, b) => b.id - a.id)
}

async function resumeSpace(runtime, row) {
  return row.ownership === 'agentDelegatedToUser' ? runtime.takeOverTaskSpace(row.id) : runtime.claimTaskSpace(row.id)
}

export async function collectNativeList(input, runtime = globalThis) {
  const job = validate(input), { platform, account, nativeId, accountBinding } = job
  const { profiles, error } = await readProfiles(runtime)
  if (error) fail(error)
  const selected = profiles.filter(p => accountBinding ? p.id === accountBinding.profileId : p.isDefault)
  if (selected.length !== 1) fail('profile_unavailable')
  const profileId = selected[0].id, prefix = `${platform} 作品只读核对 `
  // After the user scans the QR code on a handed-off page, a manual check resumes that same space.
  const pending = job.interactive ? await handedOffSpaces(runtime, profileId, prefix) : []
  const resume = pending[0] && typeof runtime.takeOverTaskSpace === 'function' ? pending[0] : null
  const name = resume ? resume.name : `${prefix}${randomUUID()}`
  const task = resume ? await resumeSpace(runtime, resume) : await runtime.taskSpace(name, { profileId })
  const checkSpace = async () => {
    const found = (await runtime.listTaskSpaces()).filter(s => s.id === task.spaceId)
    if (found.length !== 1 || found[0].name !== name || found[0].ownership !== 'agent') fail('browser_control_required')
    if (found[0].profileId !== profileId) fail('task_space_profile_mismatch')
  }
  let controlled = true, completed = false
  try {
    await checkSpace()
    const page = task.page('p1'), home = accountEntries[platform]
    const checkError = async reason => {
      if (reason === 'login_required' && job.interactive) {
        await checkSpace()
        await task.handOff()
        controlled = false
      }
      if (reason) fail(reason)
    }
    const identify = async () => {
      await page.goto(home, { timeout: 15000 })
      const identity = await inspectAccount(page, platform)
      await checkError(identity.error)
      if (identity.nativeType !== nativeTypes[platform] || identity.nativeId !== nativeId) fail('account_mismatch')
      return identity.name
    }
    const first = await identify()
    await checkSpace()
    const read = await readers[platform]()
    let view
    try {
      view = await read(page, {platform,nativeId,name:first,targets:job.targets}, checkSpace)
    } catch (error) {
      await checkError(safeSessionReason(error))
    }
    await checkError(view?.error)
    if (!Array.isArray(view?.rows)) fail('unverified_result')
    await checkSpace()
    if (await identify() !== first) fail('account_mismatch')
    await checkSpace()
    completed = true
    return { identity: { nativeType: nativeTypes[platform], nativeId, profileId }, account, rows: view.rows, complete: view.complete === true }
  } catch (error) {
    if (safeSessionReason(error) === 'browser_control_required') controlled = false
    throw error
  } finally {
    if (controlled) {
      await checkSpace()
      await task.finish({ keep: [] })
      if (completed) {
        // Close older login pages handed off for this profile once the account is readable again.
        for (const extra of pending) {
          if (extra.id === task.spaceId || typeof runtime.takeOverTaskSpace !== 'function') continue
          try {
            const current = (await runtime.listTaskSpaces()).find(s => s.id === extra.id && s.name === extra.name &&
              s.profileId === profileId && s.createdBy === 'agent' && s.ownership === 'agentDelegatedToUser')
            if (current) await (await resumeSpace(runtime, current)).finish({ keep: [] })
          } catch { /* best effort */ }
        }
      }
    }
  }
}

export async function readNativeList(input) {
  const job = validate(input), dir = await mkdtemp(join(tmpdir(), 'desk-native-list-'))
  try {
    const path = join(dir, 'input.json'), worker = new URL(import.meta.url)
    await writeFile(path, JSON.stringify(job), { flag: 'wx', mode: 0o600 })
    worker.searchParams.set('input', path)
    const { stdout, stderr } = await promisify(execFile)(egoExecutable(), ['nodejs', '-e', `await import('${worker.href.replaceAll("'", '%27')}')`],
      { windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }).catch(e => fail(safeSessionReason(e)))
    const lines = [stdout, stderr].flatMap(s => s.split(/\r?\n/)).filter(s => s.startsWith(marker))
    if (lines.length !== 1) fail('unverified_result')
    const result = JSON.parse(lines[0].slice(marker.length))
    if (result?.error) fail(safeSessionReason(result.error))
    const identity = result?.identity
    if (!Array.isArray(result?.rows) || typeof result.complete !== 'boolean' || result.account !== job.account ||
      identity?.nativeType !== nativeTypes[job.platform] || identity.nativeId !== job.nativeId || !identity.profileId ||
      (job.accountBinding && identity.profileId !== job.accountBinding.profileId)) fail('unverified_result')
    return result
  } finally { await rm(dir, { recursive: true, force: true }) }
}

const path = new URL(import.meta.url).searchParams.get('input')
if (path) {
  try { console.log(marker + JSON.stringify(await collectNativeList(JSON.parse(await readFile(path, 'utf8'))))) }
  catch (error) { console.log(marker + JSON.stringify({ error: safeSessionReason(error) })) }
}
