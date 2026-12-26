import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const hour = 3600000
const beijing = ms => new Date(ms + 8 * hour).toISOString().slice(0, 16)
const at = beijing(Date.now() + 2 * hour)
const other = beijing(Date.parse(`${at}+08:00`) + 60000)
const account = '合成定时账号'
const profileId = 'synthetic-schedule'
const channelId = 'UC' + 'a'.repeat(22)
const videoId = 'AbCdEfGhIjK'
const page = { taskSpaceId: 701, pageLabel: 'p1' }

async function server(t, platform = 'bilibili') {
  const dir = mkdtempSync(join(tmpdir(), 'desk-schedule-'))
  const file = name => join(dir, name)
  const identity = platform === 'youtube' ? { nativeType: 'youtube.channel', nativeId: channelId } : { nativeType: 'bilibili.mid', nativeId: '123456789' }
  writeFileSync(file('session.json'), JSON.stringify({ profiles: [{ id: profileId, name: '合成环境' }], identity: { ...identity, name: account } }))
  writeFileSync(file('hold-schedule-receipt'), '')
  const child = spawn(process.execPath, ['--experimental-test-module-mocks', join(import.meta.dirname, 'fixtures/account-profile-server.mjs')], {
    env: { ...process.env, TZ: 'UTC', CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: file('desk.sqlite'), CREATOR_DESK_PORT: '0',
      LOCALAPPDATA: dir, XDG_STATE_HOME: dir, CREATOR_DESK_CLOSE_SPACE: '0', CREATOR_DESK_HANDOFF_SPACE: '0', CREATOR_DESK_AUTO_UPDATE: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let db, origin
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) { const exit = once(child, 'exit'); child.kill(); await exit }
    db?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  for await (const line of createInterface({ input: child.stdout })) {
    const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; break }
  }
  assert.ok(origin)
  db = new DatabaseSync(file('desk.sqlite'))
  db.exec('PRAGMA busy_timeout=5000')
  async function post(path, body, token, expected = 200) {
    const response = await fetch(origin + '/api/' + path, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...(token && { 'x-desk-run': token }) }, body: JSON.stringify(body) })
    const data = await response.json()
    assert.ok([expected].flat().includes(response.status), `${path} expected ${expected}, got ${response.status} ${data.error || ''}`)
    return data
  }
  const enqueue = (workId, fields, expected = 201) => {
    db.prepare('INSERT INTO works VALUES (?, ?, ?)').run(workId, workId, 'synthetic-series')
    return post('agent/tasks', { workId, platforms: [platform], ...fields }, null, expected)
  }
  const task = id => {
    const row = db.prepare('SELECT status, result_json FROM agent_tasks WHERE id=?').get(id)
    return { status: row.status, result: JSON.parse(row.result_json) }
  }
  async function waitFile(name) {
    const deadline = Date.now() + 5000
    while (!existsSync(file(name)) || !readFileSync(file(name), 'utf8')) {
      if (Date.now() > deadline) assert.fail(`Timed out waiting for ${name}`)
      await delay(15)
    }
    return readFileSync(file(name), 'utf8')
  }
  async function prepare(bound, configured = false) {
    let accounts
    if (bound) {
      await post('accounts', { action: 'add', platform, account })
      const { binding } = await post('accounts/binding', { platform, account, profileId, expectedRevision: null })
      accounts = { [platform]: { id: binding.id, revision: binding.revision } }
    }
    if (configured) db.prepare('INSERT INTO plans VALUES (?, ?, ?)').run('scheduled', platform,
      JSON.stringify({ workId: 'scheduled', platform, status: 'prepared', account }))
    const { created: [id] } = await enqueue('scheduled', { autoStart: true, accounts, schedules: { [platform]: at } })
    const launch = JSON.parse(await waitFile('launch.json'))
    assert.equal(launch.id, id)
    assert.ok(launch.token)
    const update = (patch, expected, token = launch.token) => post('agent/tasks/update', { id, ...patch }, token, expected)
    if (platform === 'youtube') {
      assert.equal(task(id).result.botBinding.channelId, channelId)
      await update({ checkpoint: { ...page, channelId } })
      await update({ checkpoint: { ...page, videoId, channelId } })
    } else if (bound) await update({ pageCheckpoint: page })
    return { id, update, snapshot: () => task(id), accountIdentity: { ...identity, profileId } }
  }
  return { db, enqueue, task, prepare, post, waitFile, file, origin }
}

test('scheduled dispatch rejects invalid selections atomically and saves each Beijing minute', async t => {
  const { db, enqueue, task } = await server(t)
  const platforms = ['bilibili', 'channels']
  for (const [name, schedules] of Object.entries({
    wrongKey: { bilibili: at, douyin: other },
    malformed: { bilibili: at, channels: `${at}:00` },
    calendar: { bilibili: at, channels: `${Number(at.slice(0, 4)) + 1}-02-30T12:00` },
    expired: { bilibili: at, channels: beijing(Date.now() - hour) },
    missing: { bilibili: at },
    extra: { bilibili: at, channels: other, douyin: at },
  })) await t.test(name, async () => {
    await enqueue(name, { platforms, schedules }, [400, 409])
    assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks WHERE work_id=?').get(name).n, 0)
  })
  const schedules = { bilibili: at, channels: other }
  const { created, skipped } = await enqueue('valid', { platforms, schedules })
  assert.deepEqual(skipped, [])
  assert.equal(created.length, 2)
  for (const id of created) {
    const { platform } = db.prepare('SELECT platform FROM agent_tasks WHERE id=?').get(id)
    assert.deepEqual(task(id).result.schedule, { at: schedules[platform], state: 'requested' })
  }
})

const handoff = { status: 'awaiting_user', ...page, scheduleReadback: at }
for (const [name, patch] of Object.entries({ missing: { scheduleReadback: undefined }, mismatch: { scheduleReadback: other }, noAccount: { scheduleAccount: undefined } })) {
  test(`unbound scheduled handoff rejects ${name}`, async t => {
    const { prepare } = await server(t)
    const { update, snapshot } = await prepare(false)
    assert.ok(!snapshot().result.expectedAccount)
    await update({ ...handoff, scheduleAccount: account, ...patch }, [400, 409])
    assert.equal(snapshot().status, 'running')
    assert.equal(snapshot().result.schedule.state, 'requested')
  })
}

test('an existing work account is frozen at dispatch and cannot be replaced during handoff', async t => {
  const { prepare } = await server(t)
  const { update, snapshot } = await prepare(false, true)
  assert.equal(snapshot().result.expectedAccount, account)
  await update({ ...handoff, scheduleAccount: '其他账号' }, 409)
  assert.equal(snapshot().status, 'running')
  await update(handoff)
  assert.equal(snapshot().result.expectedAccount, account)
  assert.equal(snapshot().result.schedule.state, 'filled')
})

for (const [platform, bound] of [['bilibili', false], ['bilibili', true], ['youtube', true]]) {
  test(`${platform} ${bound ? 'bound' : 'unbound'} schedule stays awaiting_user through receipt confirmation`, async t => {
    const { prepare, post, waitFile, file } = await server(t, platform)
    const { id, update, snapshot, accountIdentity } = await prepare(bound)
    await update({ ...handoff, ...(!bound && { scheduleAccount: account }) })
    await waitFile(`${id}-exited`)
    await t.test('handoff freezes the account and marks the matching time filled', () => {
      const { status, result } = snapshot()
      assert.equal(status, 'awaiting_user')
      assert.equal(result.expectedAccount, account)
      assert.equal(result.schedule.at, at)
      assert.equal(result.schedule.readback, at)
      assert.equal(result.schedule.state, 'filled')
    })
    const confirmation = { at, account, evidence: `合成平台作品管理页显示已定时 ${at}`, ...(bound && { accountIdentity }), ...(platform === 'youtube' && { videoId, channelId }) }
    const confirm = (token, patch, expected) => update({ status: 'awaiting_user', scheduleConfirmation: { ...confirmation, ...patch } }, expected, token)
    await confirm(null, {}, 409)
    await confirm(undefined, {}, 409) // expired preparation token
    await post('agent/check-receipt', { id })
    const receiptFile = `${id}-schedule-receipt`
    const token = await waitFile(receiptFile)
    const invalid = { time: { at: other }, evidence: { evidence: '' } }
    if (bound) {
      invalid.missingIdentity = { accountIdentity: undefined }
      invalid.identity = { accountIdentity: { ...accountIdentity, nativeId: platform === 'youtube' ? 'UC' + 'b'.repeat(22) : '987654321' } }
    } else invalid.account = { account: '其他账号' }
    if (platform === 'youtube') Object.assign(invalid, {
      missingVideo: { videoId: undefined }, missingChannel: { channelId: undefined },
      wrongVideo: { videoId: 'ZyXwVuTsRqP' }, wrongChannel: { channelId: 'UC' + 'b'.repeat(22) },
    })
    for (const [name, patch] of Object.entries(invalid)) await t.test(`rejects ${name}`, async () => {
      await confirm(token, patch, [400, 409])
      assert.equal(snapshot().status, 'awaiting_user')
      assert.equal(snapshot().result.schedule.state, 'filled')
    })
    await confirm(token, {}, 200)
    writeFileSync(file(`${receiptFile}-finish`), 'done')
    await waitFile(`${receiptFile}-exited`)
    const { status, result } = snapshot()
    assert.equal(status, 'awaiting_user')
    assert.equal(result.schedule.at, at)
    assert.equal(result.schedule.state, 'confirmed')
    assert.equal(result.schedule.account, account)
    assert.equal(result.schedule.evidence, confirmation.evidence)
    if (bound) assert.deepEqual(result.schedule.accountIdentity, accountIdentity)
    assert.equal(result.receipt, undefined)
    assert.equal(result.receiptNextCheckAt, Date.parse(`${at}+08:00`))
  })
}

test('paused schedule can change time only on its original page with a current snapshot', async t => {
  const { db, prepare, post, waitFile } = await server(t)
  const { id, update, snapshot } = await prepare(false)
  await update({ status: 'awaiting_login', ...page, waitReason: 'schedule', message: '平台限制' })
  await waitFile(`${id}-exited`)
  const updatedAt = db.prepare('select updated_at from agent_tasks where id=?').get(id).updated_at
  const body = { id, status: 'awaiting_login', updatedAt, previous: at, at: other }
  await post('agent/reschedule', { ...body, previous: other }, null, 409)
  await post('agent/reschedule', { ...body, at: '2020-01-01T10:00' }, null, 400)
  await post('agent/reschedule', body)
  await post('agent/reschedule', body, null, 409)
  const {result} = snapshot()
  assert.equal(result.schedule.at, other)
  assert.equal(result.resumeAfterLogin, true)
  assert.equal(result.taskSpaceId, page.taskSpaceId)
  assert.equal(result.pageLabel, page.pageLabel)
})

test('scheduled phase is worker-scoped, monotonic and separate from acceptance', async t => {
  const { prepare } = await server(t)
  const { update, snapshot } = await prepare(true)
  await update({schedulePhase:'uploading'},409,null)
  await update({schedulePhase:'confirmed'},409)
  await update({schedulePhase:'setting',status:'done'},409)
  assert.equal((await update({schedulePhase:'uploading'})).task.statusLabel,'作品上传中')
  const count = snapshot().result.log.length
  await update({schedulePhase:'uploading'})
  assert.equal(snapshot().result.log.length,count)
  assert.equal((await update({schedulePhase:'setting'})).task.statusLabel,'设置平台定时中')
  await update({schedulePhase:'uploading'},409)
  assert.equal(snapshot().result.schedule.state,'requested')
  assert.equal((await update(handoff)).task.statusLabel,'待你确认预约')
  await update({schedulePhase:'setting'},409)
  assert.equal(snapshot().result.schedule.state,'filled')
})

test('status poll identifies the live worker and never starts a waiting task', async t => {
  const { prepare, enqueue, origin, task, post } = await server(t)
  await post('agent/concurrency',{limit:1,previous:3})
  const { id, update } = await prepare(true)
  const { created:[waiting] } = await enqueue('waiting',{ platforms:['channels'],autoStart:true })
  const probe = async key => (await (await fetch(`${origin}/api/agent/status?task=${key}`)).json()).activity
  const before = task(waiting)
  const info = await probe(waiting)
  assert.equal(info.id,waiting)
  assert.equal(info.activeId,id)
  assert.equal(info.position,1)
  assert.equal(info.platform,'bilibili')
  assert.equal(info.phase,'preparation')
  assert.doesNotMatch(JSON.stringify(info),/token|profileId|合成定时账号|command|args/)
  assert.deepEqual(task(waiting),before)
  await update({schedulePhase:'uploading'})
  const live = await probe(id)
  assert.equal(live.schedulePhase,'uploading')
  assert.equal(live.pageRegistered,true)
  assert.equal(live.loginVerified,true)
})

test('parallel dispatch honors the persistent limit, account reservations, stale edits and stop protection', async t => {
  const { enqueue, origin, task, post, db } = await server(t)
  const get = async path => (await fetch(origin+'/api/'+path)).json()
  const configure = (limit, previous, code=200, token) => post('agent/concurrency',{limit,previous},token,code)
  assert.equal((await get('catalog')).publishConcurrency,3)
  for(const n of [0,9,'2',1.2,null]) await configure(n,3,400)
  await configure(2,3,409,'wrong-token')
  await configure(2,3)
  await configure(1,3,409)
  assert.equal(db.prepare('SELECT concurrency FROM publish_settings').get().concurrency,2)
  const { created:ids } = await enqueue('parallel',{platforms:['xhs','channels','wechat'],autoStart:true})
  assert.equal(ids.length,3)
  const until = async check => { for(let i=0;i<100;i++){ if(check()) return; await delay(20) } assert.fail('workers did not dispatch') }
  await until(()=>ids.filter(id=>task(id).status==='running').length===2)
  assert.equal((await get('service')).activeTasks,3)
  const waiting=ids.find(id=>task(id).status==='queued')
  const info=(await get(`agent/status?task=${waiting}`)).activity
  assert.equal(info.blockingReason,'capacity')
  assert.equal(info.activeCount,2)
  await configure(3,2)
  await until(()=>ids.every(id=>task(id).status==='running'))
  const {created:[fourth]}=await enqueue('same-platform',{platforms:['xhs'],autoStart:true})
  await configure(4,3)
  assert.equal((await get(`agent/status?task=${fourth}`)).activity.blockingReason,'account')
  await configure(1,4)
  assert.equal(ids.every(id=>task(id).status==='running'),true)
  assert.equal((await get('agent/bots/runtime')).runtimes.find(x=>x.id==='pi-local').workerActiveCount,3)
})

test('message center tracks schedule handoff, scoped read never accepts a booking or changes the task',async t=>{
  const {post,prepare,origin}=await server(t)
  const get=async()=> (await fetch(origin+'/api/messages')).json()
  const {preferences}=await get()
  await post('messages',{action:'preferences',preferences:{...preferences,desktop:true}})
  const {id,update,snapshot}=await prepare(true)
  await update({...page,status:'awaiting_user',scheduleReadback:at})
  for(let i=0;i<100 && !snapshot().result.receiptNextCheckAt;i++) await delay(20)
  const before=snapshot()
  assert.ok(before.result.receiptNextCheckAt)
  const group=(await get()).groups.find(g=>g.target?.id===id)
  assert.ok(group.pending && group.unread && group.alertId)
  assert.equal(group.category,'定时发布')
  assert.doesNotMatch(JSON.stringify(group),/profileId|合成定时账号|token|nativeId/)
  const ids=[group.alertId]
  await post('messages',{action:'read',ids},'untrusted',409)
  assert.deepEqual((await post('messages',{action:'claim',ids})).claimed,ids)
  assert.deepEqual((await post('messages',{action:'claim',ids})).claimed,[])
  const result=await post('messages',{action:'read',ids})
  const read=result.groups.find(g=>g.id===group.id)
  assert.ok(read.pending && !read.unread)
  assert.deepEqual(snapshot(),before)
})


test('lost editor falls back to the original bound account without upload, appointment or new task',async t=>{
  const {post,prepare,file,waitFile,db,origin}=await server(t)
  const {id,update,snapshot}=await prepare(true)
  writeFileSync(file('missing-page'),'1')
  await update({...page,status:'awaiting_login',message:'请核实上传'})
  await delay(120)
  const {task}=await (await fetch(origin+'/api/agent/tasks/'+id)).json()
  assert.ok(task.canBackgroundCheck,JSON.stringify([task.status,task.details?.materials?.title,task.result.sessionVerifiedAt,task.details?.blocked,task.result.pageCheckpoint]))
  const before=snapshot()
  await post('agent/reply',{id,status:task.status,updatedAt:task.updatedAt,reply:'进行核对'})
  const input=JSON.parse(await waitFile('survey-input.json'))
  assert.equal(input.profileId,profileId)
  assert.equal(input.at,at)
  for(let i=0;i<200 && snapshot().result.chatRequested;i++) await delay(20)
  const after=snapshot()
  assert.equal(after.status,before.status)
  for(const key of ['pageCheckpoint','schedule','accountBinding','preparationKey']) assert.deepEqual(after.result[key],before.result[key])
  assert.equal(after.result.backgroundCheck.outcome,'draft')
  assert.equal(after.result.backgroundCheck.candidateId,'draft-10')
  assert.equal(after.result.uploadObservation.missing,true)
  assert.equal(after.result.uploadObservation.outcome,'unavailable')
  assert.ok(after.result.backgroundCheck.nextAt>Date.now())
  assert.equal(after.result.receipt,undefined)
  assert.equal(db.prepare('select count(*) n from agent_tasks').get().n,1)
})


test('login blocks automatic retries until the original binding is verified, then survey wakes without preparing again',async t=>{
  const {post,prepare,file,db,origin}=await server(t)
  const {id,update,snapshot}=await prepare(true)
  writeFileSync(file('missing-page'),'1')
  writeFileSync(file('survey-login'),'1')
  await update({...page,status:'awaiting_login',message:'等候核对'})
  await delay(120)
  const {task}=await (await fetch(origin+'/api/agent/tasks/'+id)).json()
  await post('agent/reply',{id,status:task.status,updatedAt:task.updatedAt,reply:'核对'})
  for(let i=0;i<200 && snapshot().result.chatRequested;i++) await delay(20)
  assert.equal(snapshot().result.backgroundCheck.outcome,'login')
  assert.equal(snapshot().result.backgroundCheck.nextAt,0)
  rmSync(file('survey-login'))
  await post('accounts/binding',{action:'check',platform:'bilibili',account,profileId,expectedRevision:task.result.accountBinding.revision})
  for(let i=0;i<200 && snapshot().result.backgroundCheck.outcome==='login';i++) await delay(20)
  const after=snapshot()
  assert.equal(after.result.backgroundCheck.outcome,'draft')
  assert.equal(after.result.backgroundHistory.length,2)
  assert.deepEqual(after.result.schedule,task.result.schedule)
  assert.equal(after.status,'awaiting_login')
  assert.equal(db.prepare('select count(*) n from agent_tasks').get().n,1)
})

test('detail receipt for lost editor falls back to the original bound account without upload, appointment or new task',async t=>{
  const {post,prepare,file,waitFile,db,origin}=await server(t)
  const {id,update,snapshot}=await prepare(true)
  writeFileSync(file('missing-page'),'1')
  await update({...page,status:'awaiting_login',message:'请核实上传'})
  await delay(120)
  const {task}=await (await fetch(origin+'/api/agent/tasks/'+id)).json()
  assert.ok(task.canBackgroundCheck,JSON.stringify([task.status,task.details?.materials?.title,task.result.sessionVerifiedAt,task.details?.blocked,task.result.pageCheckpoint]))
  const before=snapshot()
  await post('agent/check-receipt',{workId:task.workId,platform:task.platform,manualPublished:true})
  const input=JSON.parse(await waitFile('survey-input.json'))
  assert.equal(input.profileId,profileId)
  assert.equal(input.at,at)
  for(let i=0;i<200 && snapshot().result.chatRequested;i++) await delay(20)
  const after=snapshot()
  assert.equal(after.status,before.status)
  for(const key of ['pageCheckpoint','schedule','accountBinding','preparationKey']) assert.deepEqual(after.result[key],before.result[key])
  assert.equal(after.result.backgroundCheck.outcome,'draft')
  assert.equal(after.result.backgroundCheck.candidateId,'draft-10')
  assert.equal(after.result.uploadObservation.missing,true)
  assert.equal(after.result.uploadObservation.outcome,'unavailable')
  assert.ok(after.result.backgroundCheck.nextAt>Date.now())
  assert.equal(after.result.receipt,undefined)
  assert.equal(db.prepare('select count(*) n from agent_tasks').get().n,1)
})
test('manual takeover saves a separate local booking without issuing a receipt or changing platform facts',async t=>{
  const {post,prepare,db,origin}=await server(t)
  const {id,update,snapshot}=await prepare(true)
  await update({...page,status:'awaiting_login',message:'等待核实'})
  await delay(150)
  const {task}=await (await fetch(origin+'/api/agent/tasks/'+id)).json()
  const before=snapshot()
  const takeover={id,status:task.status,updatedAt:task.updatedAt,at,state:'requested'}
  const plan={workId:task.workId,platform:task.platform,status:'booked',scheduledAt:other,account,takeover}
  for(const patch of [{takeover:null},{takeover:{...takeover,id:'other'}},{takeover:{...takeover,updatedAt:'old'}},{remove:true},{account:'other'}]) await post('plans',{...plan,...patch},null,409)
  await post('plans',{...plan,status:'published',publishedAt:other},null,400)
  assert.deepEqual(snapshot(),before)
  const saved=await post('plans',plan)
  const channel=saved.works.find(w=>w.id===task.workId).channels[task.platform]
  assert.equal(channel.status,'booked');assert.equal(channel.scheduledAt,other);assert.ok(!channel.publishedAt)
  const after=snapshot();assert.equal(after.status,'cancelled');assert.equal(after.result.manualTakeover.account,account)
  assert.ok(!after.result.receipt);assert.deepEqual(after.result.schedule,before.result.schedule)
  assert.deepEqual(after.result.pageCheckpoint,before.result.pageCheckpoint)
  assert.equal(db.prepare('select count(*) n from agent_tasks').get().n,1)
  await post('plans',plan,null,409)
  await post('plans',{...plan,takeover:undefined,status:'published',publishedAt:beijing(Date.now()-60000)})
  assert.deepEqual(snapshot(),after)
})
