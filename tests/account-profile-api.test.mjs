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
  for await (const line of createInterface({ input: child.stdout })) { const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line); if (match) { origin = match[1]; break } }
  assert.ok(origin)
  db = new DatabaseSync(file('desk.sqlite'))
  db.exec('PRAGMA busy_timeout=5000')
})
after(async () => {
  if (child?.exitCode === null) { const ended = once(child, 'exit'); child.kill(); await ended }
  db?.close(); rmSync(directory, { recursive: true, force: true })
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
