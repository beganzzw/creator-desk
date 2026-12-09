/*
 * WeChat sticker album status reader. Run via ego-browser nodejs -e "await import('<file URL>?mode=sync')".
 * Build the module URL with pathToFileURL and URL.searchParams. Supported query parameters:
 *   mode=sync|probe (default probe). Only sync may hand the space to the user for login.
 *   taskSpaceId=<positive integer>&pageLabel=p1 together, only in sync, after the user confirms login.
 *   account=<optional expected artist display name>. Pass the same account on resume.
 * Parse the single output line beginning STICKER_PLATFORM_JSON= as JSON after that prefix (stdout or stderr).
 *   {status:'ok',account:string,complete:boolean,albums:[{name:string,status:'listed'|'approved'|'queued'|'review'|'unknown',lastUpdated:string|null,manageUrl:string|null}],reason:string|null}
 *   {status:'awaiting_login',taskSpaceId:number,pageLabel:'p1'} | {status:'login_required'}
 *   {status:'error',reason:string}
 * account is the platform's 艺术家主页信息 → 名称. Compare it before applying a result when no expected account was passed.
 * Dates preserve displayed precision. Unknown statuses must not overwrite a known local status.
 * A partial result contains observed rows only. Never infer removals from it. Errors have no albums.
 */
import { ReaderError, fail, readVerifiedAlbums } from './sticker-albums.mjs'

const spacePrefix = '微信表情专辑同步 '

function options() {
  const query = new URL(import.meta.url).searchParams
  for (const key of query.keys()) {
    if (!['mode', 'taskSpaceId', 'pageLabel', 'account'].includes(key) || query.getAll(key).length !== 1) fail('invalid_params')
  }
  const mode = query.get('mode') ?? 'probe'
  const id = query.get('taskSpaceId')
  if (!['sync', 'probe'].includes(mode) || (id !== null) !== query.has('pageLabel')) fail('invalid_params')
  if (id !== null && (mode !== 'sync' || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || query.get('pageLabel') !== 'p1')) fail('invalid_params')
  const account = query.get('account')?.trim()
  if (query.has('account') && (!account || account.length > 128)) fail('invalid_params')
  return { mode, id: Number(id), account }
}

async function openSpace(id) {
  if (!id) return taskSpace(spacePrefix + crypto.randomUUID())
  const entry = (await listTaskSpaces()).find(item => item.id === id)
  if (!entry || !entry.name.startsWith(spacePrefix) || entry.ownership !== 'agentDelegatedToUser') fail('invalid_resume')
  return takeOverTaskSpace(id)
}

async function run() {
  const { mode, id, account: expected } = options()
  const space = await openSpace(id)
  let handedOff = false
  try {
    const page = space.page('p1')
    if (id && !(await space.pages()).some(p => p.label === 'p1')) fail('resume_page_missing')
    const { account, complete, reason, albums } = await readVerifiedAlbums(page, expected, { manageLinks: true })
    return { status: 'ok', account, complete, reason, albums: albums.map(({ name, status, lastUpdated, manageUrl }) => ({ name, status, lastUpdated, manageUrl })) }
  } catch (e) {
    if (!(e instanceof ReaderError) || e.message !== 'login_required') throw e
    if (mode === 'probe') return { status: 'login_required' }
    await space.handOff()
    handedOff = true
    return { status: 'awaiting_login', taskSpaceId: space.spaceId, pageLabel: 'p1' }
  } finally {
    if (!handedOff) await space.finish({ keep: [] })
  }
}

let result
try { result = await run() }
catch (e) { result = { status: 'error', reason: e instanceof ReaderError ? e.message : 'browser_error' } }
console.log('STICKER_PLATFORM_JSON=' + JSON.stringify(result))
