import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
const directory = mkdtempSync(join(tmpdir(), 'desk-account-profile-'))
const file = name => join(directory, name)
const profiles = [{ id: 'synthetic-profile-a', name: '合成环境甲' }, { id: 'synthetic-profile-b', name: '合成环境乙' }]
const identity = (id = '9007199254740993001', name = '合成账号甲') => ({ nativeType: 'douyin.uid', nativeId: id, name })
const session = (fields = {}) => writeFileSync(file('session.json'), JSON.stringify({ profiles, identity: identity(), ...fields }))
let db, child, origin
async function request(path, body, token) {
  const res = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers: { origin, 'content-type': 'application/json', ...(token && { 'x-desk-run': token }) }, ...(body !== undefined && { body: JSON.stringify(body) }) })
  return { code: res.status, data: await res.json() }
}
const task = id => db.prepare('SELECT * FROM agent_tasks WHERE id=?').get(id)
async function until(check) {
  const deadline = Date.now() + 3000
  while (!check()) { if (Date.now() > deadline) assert.fail('Synthetic account task did not reach expected state'); await new Promise(resolve => setTimeout(resolve, 10)) }
}
function work(id) { db.prepare('INSERT INTO works VALUES (?, ?, ?)').run(id, id, 'synthetic-series') }
function plan(id, account) { db.prepare('INSERT OR REPLACE INTO plans VALUES (?, ?, ?)').run(id, 'douyin', JSON.stringify({ workId: id, platform: 'douyin', status: 'prepared', title: '合成标题', account })) }
let bindingA, bindingB
before(async () => {
  session()
  child = spawn(process.execPath, ['--experimental-test-module-mocks', join(import.meta.dirname, 'fixtures/account-profile-server.mjs')], {
    env: { ...process.env, CREATOR_DESK_WORKSPACE: directory, CREATOR_DESK_DB: file('desk.sqlite'), CREATOR_DESK_PORT: '0', LOCALAPPDATA: directory,
      CREATOR_DESK_CLOSE_SPACE: '0', CREATOR_DESK_HANDOFF_SPACE: '0', CREATOR_DESK_AUTO_UPDATE: '0' }, stdio: ['ignore', 'pipe', 'inherit'],
  })
  for await (const line of createInterface({ input: child.stdout })) { const match = /^风筝\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line); if (match) { origin = match[1]; break } }
  assert.ok(origin)
  db = new DatabaseSync(file('desk.sqlite'))
  db.exec('PRAGMA busy_timeout=5000')
})
after(async () => {
  if (child?.exitCode === null) { const ended = once(child, 'exit'); child.kill(); await ended }
  db?.close(); rmSync(directory, { recursive: true, force: true })
})

test('catalog exposes daily follower changes independently from total snapshots', async () => {
  const point = { platform: 'xhs', account: 'chart-only', date: '2026-01-02', gained: null, lost: 0,
    net: -3, source: 'chart', capturedAt: '2026-01-03T04:00:00.000Z' }
  const insert = db.prepare(`INSERT INTO traffic_follower_changes
    (platform,account,date,metric,value,source,captured_at) VALUES(?,?,?,?,?,?,?)`)
  for (const metric of ['lost', 'net']) insert.run(point.platform, point.account, point.date, metric, point[metric], point.source, point.capturedAt)
  const { code, data } = await request('/api/catalog')
  assert.equal(code, 200)
  assert.deepEqual(data.followerChanges, [point])
  assert.deepEqual(data.followerSnapshots, [])
  assert.ok((await request('/api/accounts')).data.accounts.some(row => row.platform === point.platform && row.account === point.account))
})

test('new platform account persists across reads without binding, tasks or receipt changes',async()=>{
  const before=db.prepare('select count(*) n from plans').get().n
  const body={action:'add',platform:'zhihu',account:'  新增知乎用户  '}
  const {data,code}=await request('/api/accounts',body)
  assert.equal(code,200);assert.equal(data.canonical,'新增知乎用户')
  assert.ok(data.catalog.accountRegistry.some(row=>row.platform==='zhihu' && row.canonical===data.canonical))
  await request('/api/accounts',body)
  const found=(await request('/api/accounts')).data.accounts.filter(row=>row.account===data.canonical)
  assert.equal(found.length,1);assert.equal(found[0].binding,null)
  assert.equal(db.prepare('select count(*) n from plans').get().n,before)
  assert.equal(db.prepare('select count(*) n from agent_tasks').get().n,0)
})

test('account binding uses the actual Profile and identity, rejects stale writes and wrong logins', async () => {
  for (const account of ['合成账号甲', '合成账号乙']) assert.equal((await request('/api/accounts', { action: 'add', platform: 'douyin', account })).code, 200)
  assert.deepEqual((await request('/api/browser/profiles')).data.profiles, profiles)
  const wrong = await request('/api/accounts/binding', { platform: 'douyin', account: '合成账号乙', profileId: profiles[0].id, expectedRevision: null })
  assert.equal(wrong.code, 409)
  assert.match(wrong.data.error, /实际登录/)
  const first = await request('/api/accounts/binding', { platform: 'douyin', account: '合成账号甲', profileId: profiles[0].id, expectedRevision: null, nativeId: 'client-cannot-attest' })
  assert.equal(first.code, 200)
  bindingA = first.data.binding
  assert.equal(bindingA.nativeId, identity().nativeId)
  assert.equal(bindingA.profileId, profiles[0].id)
  session({ reason: 'profile_unavailable' })
  const unavailable = await request('/api/accounts/binding', { platform: 'douyin', account: '合成账号甲', profileId: profiles[1].id, expectedRevision: 1 })
  assert.equal(unavailable.code, 409)
  assert.equal((await request('/api/accounts')).data.bindings[0].profileId, profiles[0].id)
  session({ identity: identity('9007199254740993002', '合成账号乙') })
  const shared = await request('/api/accounts/binding', { platform: 'douyin', account: '合成账号乙', profileId: profiles[0].id, expectedRevision: null })
  assert.equal(shared.code, 409)
  const second = await request('/api/accounts/binding', { platform: 'douyin', account: '合成账号乙', profileId: profiles[1].id, expectedRevision: null })
  assert.equal(second.code, 200)
  bindingB = second.data.binding
  assert.equal((await request('/api/accounts', { action: 'merge', platform: 'douyin', aliases: ['合成账号甲', '合成账号乙'], canonical: '合成账号甲' })).code, 409)
  assert.equal((await request('/api/accounts')).data.bindings.length, 2)
  session()
})

test('dispatch freezes a chosen identity, refuses another configured destination and stale choices', async () => {
  work('synthetic-target'); plan('synthetic-target', '合成账号甲')
  const base = { workId: 'synthetic-target', platforms: ['douyin'], autoStart: false }
  assert.equal((await request('/api/agent/tasks', base)).code, 409)
  assert.equal((await request('/api/agent/tasks', { ...base, accounts: { douyin: { id: bindingB.id, revision: 1 } } })).code, 409)
  assert.equal((await request('/api/agent/tasks', { ...base, accounts: { douyin: { id: bindingA.id, revision: 99 } } })).code, 409)
  const queued = await request('/api/agent/tasks', { ...base, accounts: { douyin: { id: bindingA.id, revision: 1 } } })
  assert.equal(queued.code, 201)
  const id = queued.data.created[0]
  assert.deepEqual(JSON.parse(task(id).result_json).accountBinding, bindingA)
  assert.equal((await request('/api/agent/tasks/update', { id, status: 'running' })).code, 409)
  assert.equal((await request('/api/agent/tasks/update', { id, status: 'done' })).code, 409)
  // Rechecking a stored binding affects new tasks only.
  const changed = await request('/api/accounts/binding', { platform: 'douyin', account: '合成账号甲', profileId: profiles[0].id, expectedRevision: 1 })
  assert.equal(changed.code, 200)
  assert.equal(changed.data.binding.revision, 2)
  assert.deepEqual(JSON.parse(task(id).result_json).accountBinding, bindingA)
  assert.equal((await request('/api/agent/tasks/update', { id, status: 'cancelled' })).code, 200)
})

test('bound preparation is prechecked, checkpoints the same space, and cannot be completed by manual receipt shortcuts', async () => {
  work('synthetic-publish'); plan('synthetic-publish', '合成账号甲')
  const queued = await request('/api/agent/tasks', { workId: 'synthetic-publish', platforms: ['douyin'], autoStart: true,
    accounts: { douyin: { id: bindingA.id, revision: 2 } } })
  const id = queued.data.created[0]
  await until(() => existsSync(file('launch.json')) && JSON.parse(readFileSync(file('launch.json'))).id === id)
  const launch = JSON.parse(readFileSync(file('launch.json')))
  const current = JSON.parse(task(id).result_json)
  assert.equal(current.taskSpaceId, 701)
  assert.equal(current.sessionIdentity.nativeId, bindingA.nativeId)
  assert.ok(launch.args.join('\n').includes(bindingA.profileId))
  const update = patch => request('/api/agent/tasks/update', { id, ...patch }, launch.token)
  assert.equal((await update({ pageCheckpoint: { taskSpaceId: 999, pageLabel: 'p1' } })).code, 409)
  assert.equal((await update({ status: 'awaiting_user', taskSpaceId: 701, pageLabel: 'p1' })).code, 409)
  assert.equal((await update({ pageCheckpoint: { taskSpaceId: 701, pageLabel: 'p1' } })).code, 200)
  session({ reason: 'account_mismatch' })
  assert.equal((await update({ status: 'awaiting_user', taskSpaceId: 701, pageLabel: 'p1' })).code, 409)
  assert.equal(task(id).status, 'running')
  session()
  assert.equal((await update({ status: 'awaiting_user', taskSpaceId: 701, pageLabel: 'p1' })).code, 200)
  const time = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).replace(' ', 'T')
  assert.equal((await request('/api/publish-receipt', { workId: 'synthetic-publish', platform: 'douyin', status: 'published', account: '合成账号甲', submittedAt: time })).code, 409)
  assert.equal((await request('/api/plans', { workId: 'synthetic-publish', platform: 'douyin', status: 'published', account: '合成账号甲', publishedAt: time })).code, 200)
  assert.equal(task(id).status, 'awaiting_user')
  const receipt = { outcome: 'published', receipt: { status: 'published', account: '合成账号甲', submittedAt: time,
    url: 'https://www.douyin.com/video/7000000000000000001', evidence: '合成原生作品、真实账号及平台时间',
    accountIdentity: { nativeType: bindingA.nativeType, nativeId: bindingA.nativeId, profileId: bindingA.profileId } } }
  await until(() => existsSync(file(`${id}-exited`)))
  writeFileSync(file(`${id}-receipt.json`), JSON.stringify({ ...receipt, receipt: { ...receipt.receipt, accountIdentity: { ...receipt.receipt.accountIdentity, nativeId: bindingB.nativeId } } }))
  assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 200)
  await until(() => JSON.parse(task(id).result_json).receiptChecks?.at(-1)?.outcome === 'write_rejected')
  assert.equal(task(id).status, 'awaiting_user')
  writeFileSync(file(`${id}-receipt.json`), JSON.stringify(receipt))
  assert.equal((await request('/api/agent/check-receipt', { id, manualPublished: true })).code, 200)
  await until(() => task(id).status === 'done')
  assert.deepEqual(JSON.parse(task(id).result_json).receipt.accountIdentity, receipt.receipt.accountIdentity)
  const saved = JSON.parse(db.prepare('SELECT payload FROM plans WHERE work_id=? AND platform=?').get('synthetic-publish', 'douyin').payload)
  assert.deepEqual(saved.accountIdentity, receipt.receipt.accountIdentity)
})


test('unbind preserves identity conflicts and alias merge cannot erase distinct native destinations', async () => {
  assert.equal((await request('/api/accounts/binding', { action: 'unbind', platform: 'douyin', account: bindingB.account, expectedRevision: bindingB.revision })).code, 200)
  const merged = await request('/api/accounts', { action: 'merge', platform: 'douyin', aliases: [bindingA.account, bindingB.account], canonical: bindingA.account })
  assert.equal(merged.code, 409)
  assert.match(merged.data.error, /不能合并/)
  assert.equal((await request('/api/accounts')).data.accounts.find(row => row.account === bindingB.account).canonical, bindingB.account)
})


test('manual receipt only accepts accounts of its own platform', async () => {
  work('synthetic-manual-account')
  const name = '合成跨平台账号'
  assert.equal((await request('/api/accounts', { action: 'add', platform: 'xhs', account: name })).code, 200)
  const payload = { workId: 'synthetic-manual-account', platform: 'douyin', status: 'published', publishedAt: '2026-12-10T18:00' }
  assert.equal((await request('/api/plans', { ...payload, account: name })).code, 400)
  assert.equal((await request('/api/plans', { ...payload, account: '合成账号甲' })).code, 200)
  assert.equal(JSON.parse(db.prepare('SELECT payload FROM plans WHERE work_id=?').get(payload.workId).payload).account, '合成账号甲')
})

test('login scopes completion to its profile, account and revision and checks are read only', async () => {
  const base = { platform: 'douyin', account: '合成账号乙' }
  const create = fields => request('/api/browser/profiles', { ...base, ...fields })
  assert.equal((await create({ profileId:'other' })).code, 400)
  assert.equal((await create({})).data.profile.name, '风筝 douyin 合成账号乙')
  const path = '/api/accounts/binding'
  const call = (action, extra) => request(path, { ...base, profileId:profiles[1].id, expectedRevision:null, action, ...extra })
  assert.equal((await call('unknown')).code, 400)
  assert.equal((await call('complete')).code, 409)
  assert.equal((await call('login', { profileId: profiles[0].id })).code, 409)
  session({reason:'login_required'})
  assert.equal((await call('check')).data.status, 'awaiting_login')
  const login = (await call('login')).data
  assert.ok(login.loginId)
  const complete = extra => call('complete', {loginId:login.loginId,...extra})
  assert.equal((await complete({ loginId:'invalid' })).code,409)
  assert.equal((await complete()).data.status,'awaiting_login')
  session({identity: identity('9007199254740993003',base.account)})
  assert.equal((await complete()).data.status,'mismatch')
  session({identity: identity('9007199254740993002',base.account)})
  assert.equal((await call('check')).data.status,'verified')
  assert.equal((await request('/api/accounts')).data.bindings.length,1)
  const saved = (await complete()).data
  assert.equal(saved.binding.profileId, profiles[1].id)
  assert.equal(saved.status,'verified')
  assert.equal((await complete({ expectedRevision:1 })).code,409)
  const again = (await call('login',{ expectedRevision:1 })).data
  assert.equal((await complete({loginId:again.loginId, expectedRevision:1})).data.binding.revision,1)
  assert.equal((await complete({loginId:again.loginId, expectedRevision:1})).code,409)
  session()
})

test('environment preferences protect live bindings, default and stale revisions', async () => {
  const idle = {id:'unused',name:'空白环境'}, primary={id:'main',name:'主环境',isDefault:true}
  session({profiles:[...profiles,idle,primary]})
  const change = (profile,action,revision=0,alias) => request('/api/browser/profile-preferences',{id:profile.id,name:profile.name,revision,action,alias})
  assert.equal((await change(profiles[1],'archive')).code,409)
  assert.equal((await change(primary,'archive')).code,409)
  assert.equal((await change(idle,'rename',0,'备用')).code,200)
  assert.equal((await change(idle,'archive')).code,409)
  assert.equal((await change(idle,'archive',1)).data.profiles.find(p=>p.id===idle.id).archived,true)
  assert.equal((await change(idle,'prefer',2)).code,409)
  assert.equal((await change(idle,'restore',2)).code,200)
  assert.equal((await change(idle,'prefer',3)).code,200)
  assert.equal((await change(idle,'archive',4)).code,409)
  assert.equal((await change(primary,'prefer')).code,200)
  const rows=(await request('/api/browser/profiles')).data.profiles
  assert.deepEqual(rows.filter(p=>p.preferred).map(p=>p.id),['main'])
  assert.equal(rows.find(p=>p.id===idle.id).alias,'备用')
  session()
})

test('connect and verify consolidate smart bind, login handoff, mismatch, and revision-preserving checks', async () => {
  const path = '/api/accounts/binding'
  const base = { platform: 'douyin', account: '合成账号乙' }
  // Start unbound so we can exercise connect -> awaiting_login -> complete and connect -> instant verified
  assert.equal((await request(path, { action: 'unbind', ...base, expectedRevision: 1 })).code, 200)
  assert.equal((await request(path, { ...base, profileId: profiles[1].id, expectedRevision: null, action: 'verify' })).code, 409)
  // 1. connect when logged in as wrong account returns structured mismatch without 409 dead end
  session({ identity: identity('9007199254740993009', '他人账号') })
  const mismatch = await request(path, { ...base, profileId: profiles[1].id, expectedRevision: null, action: 'connect' })
  assert.equal(mismatch.code, 200)
  assert.equal(mismatch.data.status, 'mismatch')
  assert.equal(mismatch.data.displayName, '他人账号')
  // 2. connect when not logged in hands off login window with loginId, then complete binds
  session({ reason: 'login_required', handoffLogin: true })
  const handed = await request(path, { ...base, profileId: profiles[1].id, expectedRevision: null, action: 'connect' })
  assert.equal(handed.code, 200)
  assert.equal(handed.data.status, 'awaiting_login')
  assert.ok(handed.data.loginId)
  session({ identity: identity('9007199254740993002', base.account) })
  const completed = await request(path, { ...base, profileId: profiles[1].id, expectedRevision: null, action: 'complete', loginId: handed.data.loginId })
  assert.equal(completed.code, 200)
  assert.equal(completed.data.status, 'verified')
  assert.equal(completed.data.binding.revision, 1)
  // 3. verify when unchanged preserves revision while confirming online status
  const verified = await request(path, { ...base, profileId: profiles[1].id, expectedRevision: 1, action: 'verify' })
  assert.equal(verified.code, 200)
  assert.equal(verified.data.status, 'verified')
  assert.equal(verified.data.binding.revision, 1)
  // 4. verify when displayName changed refreshes binding and bumps revision
  session({ identity: identity('9007199254740993002', '合成账号乙新昵称') })
  const refreshed = await request(path, { ...base, profileId: profiles[1].id, expectedRevision: 1, action: 'verify' })
  assert.equal(refreshed.code, 200)
  assert.equal(refreshed.data.status, 'verified')
  assert.equal(refreshed.data.binding.displayName, '合成账号乙新昵称')
  assert.equal(refreshed.data.binding.revision, 2)
  // 5. verify when logged out returns awaiting_login without erroring
  session({ reason: 'login_required' })
  const loggedOut = await request(path, { ...base, profileId: profiles[1].id, expectedRevision: 2, action: 'verify' })
  assert.equal(loggedOut.code, 200)
  assert.equal(loggedOut.data.status, 'awaiting_login')
  // 6. connect when already logged in binds immediately in a single call
  assert.equal((await request(path, { action: 'unbind', ...base, expectedRevision: 2 })).code, 200)
  session({ identity: identity('9007199254740993002', base.account) })
  const instant = await request(path, { ...base, profileId: profiles[1].id, expectedRevision: null, action: 'connect' })
  assert.equal(instant.code, 200)
  assert.equal(instant.data.status, 'verified')
  assert.equal(instant.data.binding.profileId, profiles[1].id)
  session()
})
