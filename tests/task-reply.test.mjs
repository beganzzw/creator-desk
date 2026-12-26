import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { after, afterEach, before, test } from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'desk-reply-'))
const database = join(dir, 'desk.sqlite')
const binding = { version: 1, id: 'synthetic-binding', platform: 'douyin', account: '合成账号', profileId: 'profile-a',
  profileName: '合成环境', nativeType: 'douyin.uid', nativeId: '9007199254740993001', displayName: '合成账号',
  verifiedAt: '2025-01-02 12:00:00', revision: 1 }
let child, origin, db, sequence = 0

before(async () => {
  writeFileSync(join(dir, 'session.json'), JSON.stringify({ profiles: [{ id: binding.profileId, name: binding.profileName, isDefault: true }],
    identity: { nativeType: binding.nativeType, nativeId: binding.nativeId, name: binding.account } }))
  child = spawn(process.execPath, ['--experimental-test-module-mocks', join(import.meta.dirname, 'fixtures/account-profile-server.mjs')], {
    env: { ...process.env, CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0', LOCALAPPDATA: dir,
      XDG_STATE_HOME: dir, CREATOR_DESK_CLOSE_SPACE: '0', CREATOR_DESK_HANDOFF_SPACE: '0', CREATOR_DESK_AUTO_UPDATE: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  for await (const line of createInterface({ input: child.stdout })) {
    const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
    if (match) { origin = match[1]; break }
  }
  assert.ok(origin, '测试工作台未启动')
  db = new DatabaseSync(database)
  db.exec('PRAGMA busy_timeout=5000')
})
// The preparation fixture holds its publishing slot until its row leaves running.
afterEach(() => db.prepare("UPDATE agent_tasks SET status='cancelled' WHERE status IN ('queued','running')").run())
after(async () => {
  if (child?.exitCode === null && child.signalCode === null) { const exit = once(child, 'exit'); child.kill(); await exit }
  db?.close()
  rmSync(dir, { recursive: true, force: true })
})

const row = id => db.prepare('SELECT * FROM agent_tasks WHERE id=?').get(id)
const result = id => JSON.parse(row(id).result_json)
const attempts = id => db.prepare('SELECT count(*) AS n FROM agent_tasks WHERE work_id=?').get(row(id).work_id).n
async function materialKey(workId) {
  const details = await fetch(`${origin}/api/publish?workId=${workId}&platform=douyin`).then(res => res.json())
  assert.ok(details.materialKey)
  return details.materialKey
}
async function seed(status, patch = {}) {
  const taskSpaceId = 700 + ++sequence
  const id = `task-${taskSpaceId}`, workId = `synthetic-${id}`
  const plan = { workId, platform: 'douyin', status: 'pending', account: binding.account, body: '标题：合成标题\n正文：合成正文' }
  db.prepare('INSERT INTO works VALUES (?,?,?)').run(workId, workId, '合成系列')
  db.prepare('INSERT INTO plans VALUES (?,?,?)').run(workId, plan.platform, JSON.stringify(plan))
  const saved = { accountProtocol: 1, accountBinding: binding, expectedAccount: binding.account, taskSpaceId, pageLabel: 'p7',
    preparationKey: await materialKey(workId), message: '合成任务记录', autoStart: status !== 'awaiting_user', ...(status === 'failed' && { interruption: 'timeout' }), ...patch }
  db.prepare('INSERT INTO agent_tasks VALUES (?,?,?,?,?,?,?,?,?)').run(id, workId, plan.platform, 'prepare', status, '',
    JSON.stringify(saved), '2025-01-02 11:00:00', '2025-01-02 11:10:00')
  return id
}

async function reply(id, text, expected, overrides = {}) {
  const before = row(id)
  const res = await fetch(`${origin}/api/agent/reply`, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ id, reply: text, status: before.status, updatedAt: before.updated_at, ...overrides }) })
  const data = await res.json()
  assert.equal(res.status, typeof expected === 'number' ? expected : expected === 'retry' ? 201 : 200, JSON.stringify(data))
  assert.equal(attempts(id), expected === 'retry' ? 2 : 1)
  if (typeof expected === 'number') {
    assert.deepEqual(row(id), before)
    return
  }
  assert.equal(data.action, expected)
  assert.ok(data.task?.id)
  if (expected !== 'retry') assert.equal(data.task.id, id)
  return data.task
}

for (const field of ['status', 'updatedAt']) {
  test(`reply requires ${field}`, async () => {
    const id = await seed('failed')
    await reply(id, '继续', 400, { [field]: undefined })
  })
}

test('stale status or updatedAt prevents recording or dispatching', async () => {
  const id = await seed('failed')
  await reply(id, '继续', 409, { status: 'awaiting_login' })
  await reply(id, '继续', 409, { updatedAt: row(id).created_at })
})

for (const status of ['awaiting_login', 'failed']) {
  for (const text of ['继续', '已登录，继续填写', '已经确认了，继续']) {
    test(`${status} resumes the original task for ${text}`, async () => {
      const id = await seed(status)
      const original = result(id)
      const task = await reply(id, text, 'resume')
      assert.ok(['queued', 'running'].includes(task.status))
      const saved = result(id)
      assert.equal(saved.userReply, text)
      assert.ok(saved.log.some(entry => entry.text === `人工回复：${text}`))
      assert.equal(saved.resumeAfterLogin, true)
      for (const key of ['taskSpaceId', 'pageLabel', 'accountProtocol', 'accountBinding', 'expectedAccount', 'preparationKey']) {
        assert.deepEqual(saved[key], original[key], key)
      }
    })
  }
  test(`${status} cannot continue without the original page`, async () => {
    const id = await seed(status, { pageLabel: '' })
    await reply(id, '继续', 409)
  })
}

test('only explicit material refresh resumes the saved checkpoint after a change', async () => {
  const checkpoint = { taskSpaceId: 908, pageLabel: 'p4', channelId: 'synthetic-channel', videoId: 'synthetic01' }
  const botBinding = { channelId: checkpoint.channelId, account: binding.account }
  const id = await seed('failed', { taskSpaceId: checkpoint.taskSpaceId, pageLabel: checkpoint.pageLabel, checkpoint, botBinding, preparationKey: 'old' })
  await reply(id, '继续', 409)
  await reply(id, '用最新素材继续原页', 'resume')
  const saved = result(id)
  assert.equal(saved.materialsRefreshed, true)
  assert.equal(saved.preparationKey, await materialKey(row(id).work_id))
  assert.deepEqual(saved.botBinding, botBinding)
  assert.equal(saved.resumeFromCheckpoint, true)
  assert.deepEqual(saved.checkpoint, checkpoint)
  assert.deepEqual(saved.accountBinding, binding)
})

const retryable = { interruption: 'content_failure', taskSpaceId: undefined, pageLabel: undefined }
for (const text of ['为什么失败了？', '可以继续填写吗？', '不要继续，也不要重新派发']) {
  test(`failed task stays in chat for ${text}`, async () => {
    const id = await seed('failed', retryable)
    await reply(id, text, 'chat')
    assert.equal(row(id).status, 'failed')
    assert.equal(result(id).userReply, text)
  })
}

test('published confirmation on awaiting_user only schedules receipt checking', async () => {
  const id = await seed('awaiting_user')
  const task = await reply(id, '已发布，帮我核对', 'check')
  assert.equal(task.status, 'awaiting_user')
  assert.equal(task.result.receiptImmediate, true)
  assert.equal(task.result.manualPublished, true)
  assert.ok(!task.result.chatRequested && !task.result.resumeAfterLogin)
})

test('explicit retry cannot duplicate an upload with a saved page or checkpoint', async () => {
  await reply(await seed('failed'), '重新派发', 409)
  const id = await seed('failed', { ...retryable, checkpoint: { taskSpaceId: 908, pageLabel: 'p4', videoId: 'synthetic01' } })
  await reply(id, '重新派发', 409)
})

test('explicit retry creates one new attempt linked to the failed task', async () => {
  const id = await seed('failed', retryable)
  const task = await reply(id, '重新派发', 'retry')
  assert.notEqual(task.id, id)
  assert.equal(result(task.id).retryOf, id)
  assert.equal(row(id).status, 'failed')
})


test('manual upload confirmation resumes a previously blocked login recovery only on its original page', async () => {
  const id = await seed('failed', { interruption: 'content_failure', resumeAfterLogin: true })
  const original = result(id)
  await reply(id, '继续', 409)
  await reply(id, '已上传，继续填写', 'resume')
  assert.equal(result(id).taskSpaceId, original.taskSpaceId)
  assert.equal(result(id).pageLabel, original.pageLabel)
  assert.equal(result(id).resumeFromPage, true)
  await reply(await seed('failed', { interruption: 'content_failure' }), '已上传，继续填写', 409)
})


test('continuation retains the login message only once with the right state', async () => {
  const entry = { at: '2025-01-02 11:10:00', status: 'awaiting_login', text: '合成任务记录' }
  const id = await seed('awaiting_login', { log: [entry] })
  await reply(id, '已确认，继续', 'resume')
  assert.deepEqual(result(id).log.filter(line => line.text === entry.text), [entry])
})

test('legacy upload pause stays actionable after a question and accepts 上传了 on the original task', async () => {
  const id = await seed('failed', { interruption: 'content_failure', resumeAfterLogin: true })
  const original = row(id)
  const view = await fetch(`${origin}/api/agent/tasks/${id}`).then(r => r.json())
  assert.equal(view.task.awaitingUpload, true)
  assert.equal(view.task.statusLabel, '待确认上传')
  assert.deepEqual(row(id), original)
  const task = await reply(id, '上传了', 'resume')
  assert.equal(task.awaitingUpload, false)
  assert.equal(task.result.resumeFromPage, true)
  assert.equal(task.result.pageLabel, 'p7')
  assert.equal(task.result.receipt, undefined)
})
for (const text of ['上传了吗？', '还没上传了', '上传了，不要继续']) {
  test(`${text} does not restart an upload pause`, async () => {
    const id = await seed('failed', { interruption: 'content_failure', resumeAfterLogin: true })
    const task = await reply(id, text, 'chat')
    assert.equal(task.status, 'failed')
    assert.equal(task.awaitingUpload, true)
  })
}

test('a worker can pause for an upload only on the saved page, then resume after confirmation', async () => {
  const id = await seed('running', { resumeAfterLogin: true, autoStart: false, accountProtocol: undefined, accountBinding: undefined })
  const pause = pageLabel => fetch(`${origin}/api/agent/tasks/update`, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ id, status: 'awaiting_login', waitReason: 'upload', taskSpaceId: result(id).taskSpaceId, pageLabel, message: '等待核对原页上传' }) })
  assert.equal((await pause('p9')).status, 409)
  const res = await pause('p7')
  const data = await res.json()
  assert.equal(res.status, 200, JSON.stringify(data).slice(0,200))
  assert.equal(data.task.awaitingUpload, true)
  assert.equal(row(id).status, 'awaiting_login')
  const task = await reply(id, '上传了', 'resume')
  assert.equal(task.result.waitReason, undefined)
  assert.equal(task.result.pageLabel, 'p7')
})

const choose = (id, tool, extra = {}) => writeFileSync(join(dir, `${id}-choice.json`), JSON.stringify({ tool, ...extra }))
async function until(id, predicate) {
  const deadline = Date.now() + 5000
  while (!predicate(result(id))) {
    if (Date.now() > deadline) assert.fail(JSON.stringify(result(id)))
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return result(id)
}
const legacyFirst = { resumeAfterLogin: true, interruption: 'content_failure', message: '尚未选择或上传成片，未上传任何文件。' }

test('history only hides completed sessions, preserves the task and rejects stale or repeated deletes', async () => {
  const id = await seed('done',{receipt:{status:'published',account:'合成账号'}}), previousRow = row(id)
  const post = async (id, action, previous, code, updatedAt = row(id).updated_at) => {
    const res = await fetch(origin+'/api/agent/session-history',{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify({id,action,previous,updatedAt,kind:'publish'})})
    assert.equal(res.status,code,await res.text())
    return (await fetch(origin+'/api/catalog').then(r=>r.json())).sessionHistory[id]
  }
  await post(await seed('failed'),'archive','active',409)
  // Eligible completed sessions are archived automatically. Restore before testing manual archive.
  assert.equal(await post(id,'delete','archived',409,'stale'),'archived')
  assert.equal(await post(id,'archive','active',409),'archived')
  assert.equal(await post(id,'restore','archived',200),undefined)
  assert.equal(await post(id,'archive','active',200),'archived')
  await post(id,'delete','active',409)
  assert.equal(await post(id,'restore','archived',200),undefined)
  assert.equal(await post(id,'delete','active',200),'deleted')
  await post(id,'delete','active',409)
  assert.deepEqual(row(id),previousRow)
})

test('explicit guest delegation proposes only the selected role and needs separate confirmation', async () => {
  const id = await seed('awaiting_login'), text = '@质检 检查这期视频', proof = {mentions:['local-quality'],delegation:'quality'}
  await reply(id,text,400,{...proof,mode:'readonly'})
  await reply(id,text,400,{...proof,delegation:'repair'})
  const proposal = await reply(id,text,'confirm',proof)
  assert.equal(proposal.restartPrompt.kind,'quality')
  assert.deepEqual(proposal.collaborations,[])
  await reply(id,'取消重启','cancel',{restartId:proposal.restartPrompt.id,restartAccount:''})
  assert.equal(result(id).restartRequest,undefined)
})

test('publication conversation schedules a single deferred review only after an explicit scoped confirmation', async () => {
  const id = await seed('awaiting_login')
  choose(id, 'reviewlater')
  const readTask = async () => (await fetch(`${origin}/api/agent/tasks/${id}`).then(x=>x.json())).task
  await reply(id,'发布后一天请帮我做一次复盘','chat')
  await until(id,r => !r.chatRequested)
  const pending = await readTask()
  assert.equal(pending.restartPrompt?.kind,'reviewlater')
  assert.deepEqual(pending.collaborations,[])
  const proof = {restartId:pending.restartPrompt.id,restartAccount:''}
  await reply(id,'确认发布后复盘',400,{...proof,mode:'readonly'})
  await reply(id,'确认素材质检',409,proof)
  await reply(id,'确认发布后复盘','collaboration',proof)
  await reply(id,'确认发布后复盘',409,proof)
  const next = await readTask()
  assert.equal(next.collaborations.length,1)
  assert.equal(next.collaborations[0].tool,'reviewlater')
  assert.equal(next.status,'awaiting_login')
})

test('lost Channels space keeps the same goal, requires scoped profile, never grants upload on unknown coverage', async () => {
  const id = await seed('failed',legacyFirst), workId = row(id).work_id
  const r = result(id)
  delete r.accountBinding; delete r.accountProtocol
  db.prepare('UPDATE plans SET platform=?,payload=? WHERE work_id=?').run('channels',JSON.stringify({workId,platform:'channels',account:binding.account,status:'pending',body:'标题：合成标题\n正文：合成正文'}),workId)
  r.preparationKey = (await fetch(`${origin}/api/publish?workId=${workId}&platform=channels`).then(x => x.json())).materialKey
  db.prepare('UPDATE agent_tasks SET platform=?,result_json=? WHERE id=?').run('channels',JSON.stringify(r),id)
  const task = await reply(id,'继续','confirm')
  assert.equal(task.restartPrompt.kind,'survey')
  const req = {restartId:task.restartPrompt.id,restartAccount:binding.account,restartProfileId:'unknown'}
  await reply(id,'确认检查环境',409,req)
  req.restartProfileId = binding.profileId
  await reply(id,'确认检查环境','chat',req)
  await until(id,r => !r.chatRequested)
  const after = (await fetch(`${origin}/api/agent/tasks/${id}`).then(x=>x.json())).task
  assert.equal(after.restartPrompt?.kind,'rebuild',JSON.stringify(after.result.chatErrors))
  assert.equal(after.mission.progress.videoUploaded,null)
  await reply(id,'确认检查环境',409,req)
  const confirm = {restartId:after.restartPrompt.id,restartAccount:binding.account}
  await reply(id,'确认首次上传',409,confirm)
  await reply(id,'确认重建工作空间','resume',confirm)
  assert.equal(result(id).recoveryHistory.at(-1).taskSpaceId,r.taskSpaceId)
  assert.equal(result(id).recoveryDraftOnly,true)
  assert.equal(result(id).firstUploadRequest,undefined)
  assert.equal(result(id).accountBinding.nativeId,'finder123')
})

test('restart is a proposal until explicit confirmation, preserving original task and consuming first upload once', async () => {
  const id = await seed('failed', legacyFirst)
  const before = result(id)
  const request = await reply(id, '重新进行发布', 'confirm')
  assert.equal(request.status, 'failed')
  assert.equal(request.restartPrompt.kind, 'first')
  assert.equal(request.restartPrompt.account, binding.account)
  assert.equal(result(id).firstUploadRequest, undefined)
  const confirmation = { restartId: request.restartPrompt.id, restartAccount: binding.account }
  await reply(id, '确认首次上传', 409, { ...confirmation, restartAccount: '其他账号' })
  await reply(id, '确认首次上传', 409, { ...confirmation, restartId: 'stale' })
  await reply(id, '确认首次上传', 400, { ...confirmation, mode: 'readonly' })
  await reply(id, '确认首次上传', 'resume', confirmation)
  const saved = await until(id, value => value.firstUploadAttempted && existsSync(join(dir,'launch.json')) && JSON.parse(readFileSync(join(dir,'launch.json'))).id === id)
  assert.equal(saved.taskSpaceId, before.taskSpaceId)
  assert.equal(saved.firstUploadRequest, undefined)
  assert.equal(saved.restartRequest, undefined)
  assert.match(JSON.parse(readFileSync(join(dir,'launch.json'))).args.at(-1), /本轮特例.*无草稿、无提交/)
  await reply(id, '确认首次上传', 409, confirmation)
})

test('model can propose a restart without upload rights and cancellation stays on original task', async () => {
  const id = await seed('failed', { ...legacyFirst, message: '成片上传成功，封面不符' })
  choose(id, 'restart')
  await reply(id, '帮我把刚才这个发布任务重启一下', 'chat')
  const value = await until(id, r => !r.chatRequested)
  assert.equal(value.toolTurns.at(-1).tool, 'restart')
  const { task } = await fetch(`${origin}/api/agent/tasks/${id}`).then(r => r.json())
  assert.equal(task.restartPrompt.kind, 'resume')
  await reply(id, '确认首次上传', 409)
  await reply(id, '取消重启', 'cancel')
  assert.equal(row(id).status, 'failed')
  assert.equal(result(id).restartRequest, undefined)
})

test('restart respects checkpoints, changed materials, read-only messages and linked retry', async () => {
  const id = await seed('failed', { checkpoint: { videoId: 'saved' } })
  assert.equal((await reply(id, '重启任务', 'confirm')).restartPrompt.kind, 'resume')
  await reply(id, '确认继续原页', 'resume')
  assert.equal(result(id).resumeFromCheckpoint, true)
  const changed = await reply(await seed('failed', { preparationKey: 'old' }), '重新发布', 'confirm')
  assert.equal(changed.restartPrompt.kind, 'refresh')
  assert.equal(changed.result.preparationKey, 'old')
  const retryId = await seed('failed', retryable)
  assert.equal((await reply(retryId, '重新发布', 'confirm')).restartPrompt.kind, 'retry')
  const next = await reply(retryId, '确认重新准备', 'retry')
  assert.equal(result(next.id).retryOf, retryId)
})

for (const text of ['你帮进行核对', '你进行核对啊', '请你帮我重新核对一下吧', '劳烦去创作后台瞧一眼，咱们这条现在外面看得见不']) {
  test(`${text} requests a real receipt check without claiming publication`, async () => {
    const id = await seed('awaiting_user')
    choose(id, 'check')
    const task = await reply(id, text, 'chat')
    assert.equal(task.result.chatRequested.tool, 'planning')
    const saved = await until(id, v => v.receiptChecks?.length)
    assert.equal(saved.receiptChecks.at(-1).reader, 'native-douyin')
    assert.ok(!saved.manualPublished && !saved.chatRequested && !saved.agentReplies)
    assert.equal(saved.toolTurns.at(-1).tool, 'check')
  })
}
for (const text of ['你进行核对了吗？','请不要进行核对','可以核对吗']) {
  test(`${text} stays read-only`, async () => {
    const id = await seed('awaiting_user')
    choose(id, 'check')
    await reply(id, text, 'chat')
    const value = await until(id, v => !v.chatRequested)
    assert.ok(!value.receiptImmediate && !value.manualPublished && !value.receiptChecks)
    assert.equal(value.agentReplies.at(-1).text, '合成只读回答。')
  })
}

test('inspect stores the original-page observation as a system event without resuming or emitting internal JSON', async () => {
  const id = await seed('awaiting_login', { pageCheckpoint: {taskSpaceId: 701 + sequence, pageLabel:'p7'} })
  choose(id, 'inspect')
  await reply(id, '回到刚才那个标签页，替我读一下现在的百分比', 'chat')
  const value = await until(id, v => !v.chatRequested)
  assert.equal(row(id).status, 'awaiting_login')
  assert.equal(value.uploadObservation.outcome, 'progress')
  assert.match(value.log.at(-1).text, /35%/)
  assert.ok(!value.chatDraft && !value.resumeAfterLogin)
  assert.equal(value.agentReplies.at(-1).text, '合成只读回答。')
  assert.match(trace(id).prompt, /observationsThisTurn.*35%/)
})

test('semantic resume reuses the saved page, logs one reply and never forwards free-form text as execution instructions', async () => {
  const id = await seed('awaiting_login')
  choose(id, 'resume')
  const text = '那你接着把剩下的补齐吧'
  await reply(id, text, 'chat')
  const saved = await until(id, v => !v.chatRequested)
  assert.equal(saved.toolTurns.at(-1).tool, 'resume')
  assert.equal(saved.replyReadOnly, true)
  assert.equal(saved.resumeAfterLogin, true)
  assert.equal(saved.pageLabel, 'p7')
  assert.equal(saved.log.filter(l => l.text === `人工回复：${text}`).length, 1)
})

test('an upload report can continue the legacy original-page task while leaving receipt ownership untouched', async () => {
  const id = await seed('failed', { interruption:'content_failure', resumeAfterLogin:true })
  choose(id, 'uploaded')
  await reply(id, '刚才网络慢，片子我在旧页面里手动上传好了，辛苦继续填表', 'chat')
  const saved = await until(id, v => !v.chatRequested)
  assert.equal(saved.resumeFromPage, true)
  assert.equal(saved.toolTurns.at(-1).tool, 'uploaded')
  assert.ok(!saved.manualPublished && !saved.receipt)
})

test('rejects a fabricated tool, foreign arguments and an expired snapshot without business execution', async () => {
  for (const [tool, extra, stale] of [['publish', {}, false], ['resume', {id:'task-other'}, false], ['resume', {}, true]]) {
    const id = await seed('awaiting_login')
    choose(id, tool, extra)
    await reply(id, '那你接着把剩下的补齐吧', 'chat')
    if (stale) db.prepare("UPDATE agent_tasks SET result_json=json_set(result_json,'$.pageLabel','p9') WHERE id=?").run(id)
    const saved = await until(id, v => !v.chatRequested)
    assert.equal(row(id).status, 'awaiting_login')
    assert.ok(saved.chatErrors?.length && !saved.agentReplies && !saved.resumeAfterLogin && !saved.receipt)
  }
})

test('model preferences are task-scoped, reversible and do not enqueue, resume or change historical timestamps', async () => {
  const model = { provider:'synthetic', id:'fixture' }
  const change = async (id, previous, model, extra = {}) => {
    const task = row(id)
    return fetch(`${origin}/api/agent/task-model`, {method:'POST', headers:{ origin, 'content-type':'application/json' },
      body:JSON.stringify({id, status:task.status, updatedAt:task.updated_at, previous, model, ...extra})})
  }
  for (const status of ['failed','done','awaiting_login','awaiting_user','cancelled','queued']) {
    const id = await seed(status, {autoStart:false, model:null})
    const before = row(id)
    assert.equal((await change(id,null,model)).status,200)
    assert.deepEqual(result(id).model,model)
    assert.equal((await change(id,null,null)).status,409)
    assert.equal((await change(id,model,{provider:'bogus',id:'invalid'})).status,400)
    assert.equal((await change(id,model,null,{refreshMaterials:true})).status,400)
    assert.equal((await change(id,model,null)).status,200)
    assert.deepEqual(row(id),before)
  }
  const running=await seed('running',{autoStart:false})
  assert.equal((await change(running,null,model)).status,409)
  const pending=await seed('awaiting_user')
  choose(pending,'check')
  await reply(pending,'麻烦去后台看看','chat')
  assert.equal((await change(pending,null,model)).status,409)
  await until(pending, r => r.receiptImmediate)
  const activity = await fetch(`${origin}/api/agent/status?task=${pending}`).then(r => r.json())
  assert.equal(activity.activity.blockingReason,'account')
  assert.equal(activity.activity.activeId,running)
  const released = await fetch(`${origin}/api/agent/tasks/update`, {method:'POST', headers:{ origin, 'content-type':'application/json' },
    body:JSON.stringify({id:running,status:'cancelled'})})
  assert.equal(released.status,200)
  await until(pending, r => r.receiptChecks?.length)
})

const vision = { provider: 'synthetic', id: 'vision' }
const image = { name: '图片.png', type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAE0lEQVQImWP4z8DwnwGM/zMwAAAf7gP9qS/A4gAAAABJRU5ErkJggg==' }
const tracePath = (id, phase = 'chat') => join(dir, `${id}-${phase}.json`)
const trace = (id, phase) => JSON.parse(readFileSync(tracePath(id, phase)))

async function stopTurn(id, expected, changes = {}) {
  const before = row(id)
  const res = await fetch(`${origin}/api/agent/stop-turn`, { method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ id, status: before.status, updatedAt: before.updated_at, ...changes }) })
  const data = await res.json()
  assert.equal(res.status, expected, JSON.stringify(data))
  return data.task
}

for (const [status, text] of [['failed', '重新派发'], ['awaiting_login', '已登录，继续填写'], ['failed', '已发布'],
  ['awaiting_user', '立即核对'], ['awaiting_login', '替我读一下现在的百分比']]) {
  test(`readonly prevents ${text} and preserves previous execution instructions`, async () => {
    const id = await seed(status, { userReply: '旧指令', userReplyAt: '旧时间', ...(text === '重新派发' && retryable) })
    const previous = result(id)
    choose(id, 'inspect')
    const task = await reply(id, text, 'chat', { mode: 'readonly' })
    assert.equal(task.result.chatRequested.tool, 'answer')
    const saved = await until(id, value => !value.chatRequested)
    for (const key of Object.keys(previous)) assert.deepEqual(saved[key], previous[key], key)
    assert.equal(row(id).status, status)
    assert.equal(saved.agentReplies.at(-1).text, '合成只读回答。')
    assert.ok(!saved.toolTurns && !saved.receiptImmediate && !saved.uploadObservation && !saved.manualPublished && !saved.resumeAfterLogin)
    assert.equal(existsSync(tracePath(id, 'planning')), false)
  })
}

test('reference alone bypasses YouTube URL handling and is recorded on the right log entry', async () => {
  const id = await seed('awaiting_user')
  db.prepare("UPDATE agent_tasks SET platform='youtube' WHERE id=?").run(id)
  const referenceWorkId = row(await seed('done')).work_id
  await reply(id, 'https://youtu.be/AbCdEfGhIjK', 'chat', { referenceWorkId })
  const saved = await until(id, value => !value.chatRequested)
  assert.equal(saved.log.at(-1).input.referenceWorkTitle, referenceWorkId)
  assert.ok(!saved.userReply && !saved.receiptVideoId && !saved.receiptImmediate && !saved.toolTurns)
  assert.ok(trace(id).prompt.includes(referenceWorkId))
})

test('attachments force an answer, pipe text and put only temporary images after --', async () => {
  const id = await seed('awaiting_login', { model: vision })
  const text = '绝密合成资料'.repeat(5000)
  const note = { name: '附件.txt', type: 'text/plain', data: Buffer.from(text).toString('base64') }
  await reply(id, '继续', 'chat', { attachments: [note, image], thinking: 'high' })
  const saved = await until(id, value => !value.chatRequested)
  assert.equal(saved.log.at(-1).text, '人工回复：继续')
  assert.deepEqual(saved.log.at(-1).input, { attachments: [note.name, image.name] })
  assert.ok(!saved.userReply && !saved.toolTurns && !saved.resumeAfterLogin)
  const { args, token, prompt } = trace(id)
  assert.equal(token, undefined)
  assert.ok(args.includes('--no-tools'))
  assert.equal(args[args.indexOf('--thinking') + 1], 'high')
  assert.equal(args.at(-2), '--')
  assert.match(args.at(-1), /^@.*1\.png$/)
  assert.ok(prompt.includes(text) && prompt.includes('用户的话：继续'))
  for (const secret of [note.data, '绝密合成资料', image.data, args.at(-1)]) assert.ok(!row(id).result_json.includes(secret))
  assert.equal(existsSync(args.at(-1).slice(1)), false)
})

test('unsupported models, invalid modes, invalid files and oversized bodies fail before any task action', async () => {
  const id = await seed('awaiting_login')
  for (const patch of [{ mode: 'auto' }, { thinking: 'max' }, { mode: 'readonly', thinking: 'low' }, { attachments: [image] },
    { attachments: [{}] }, { referenceWorkId: 'missing' }, { tool: 'resume' }, { attachments: ['x'.repeat(5 * 1024 * 1024)] }]) {
    await reply(id, '继续', 400, patch)
  }
  assert.equal(existsSync(tracePath(id)), false)
})

test('planning stays off and only the actual answer gets the selected thinking level', async () => {
  const id = await seed('awaiting_login', { model: vision })
  await reply(id, '能解释一下吗？', 'chat', { thinking: 'medium' })
  await until(id, value => !value.chatRequested)
  for (const [phase, level] of [['planning', 'off'], ['chat', 'medium']]) {
    const { args } = trace(id, phase)
    assert.equal(args[args.indexOf('--thinking') + 1], level)
  }
})

test('stop-turn validates snapshots, clears queued and active inputs, and leaves the Bot available', async t => {
  // Exercise an actual queued turn as well as an executing one.
  const configure = async (limit, previous) => assert.equal((await fetch(origin+'/api/agent/concurrency', {
    method:'POST', headers:{origin,'content-type':'application/json'}, body:JSON.stringify({limit,previous}) })).status,200)
  await configure(1,3)
  t.after(() => configure(3,1))
  const id = await seed('awaiting_login', { model: vision })
  const queued = await seed('failed', retryable)
  choose(id, 'answer', { delay: 3000 })
  const first = await reply(id, '继续', 'chat', { attachments: [image] })
  await until(id, () => existsSync(tracePath(id)))
  const path = trace(id).args.at(-1).slice(1)
  assert.equal(existsSync(path), true)
  await reply(queued, '重新派发', 'chat', { referenceWorkId: row(id).work_id })
  for (const patch of [{ updatedAt: undefined }, { status: undefined }, { token: 'other' }]) await stopTurn(id, 400, patch)
  for (const patch of [{ updatedAt: 'old' }, { status: 'failed' }]) await stopTurn(id, 409, patch)
  await stopTurn(queued, 200)
  assert.ok(!result(queued).chatRequested && result(id).chatRequested)
  const stopped = await stopTurn(id, 200)
  assert.equal(stopped.status, 'awaiting_login')
  assert.equal(stopped.result.chatErrors.at(-1).reason, 'cancelled')
  assert.equal(existsSync(path), false)
  await stopTurn(id, 409)
  choose(id, 'answer')
  await reply(id, '第二轮', 'chat', { mode: 'readonly' })
  await stopTurn(id, 409, { updatedAt: first.updatedAt })
  await until(id, value => value.agentReplies?.length === 1)
  assert.ok(!existsSync(tracePath(queued)))
})

test('stop-turn checks the live receipt snapshot and suspends the next check', async () => {
  const id = await seed('awaiting_user', { receiptChecks: [{ outcome: 'draft' }] })
  writeFileSync(join(dir, `${id}-hold-receipt`), '')
  const task = await reply(id, '立即核对', 'check')
  await until(id, value => value.receiptAttempts === 1)
  const current = await fetch(`${origin}/api/agent/tasks/${id}`).then(r => r.json())
  assert.equal(current.task.receiptChecking, true)
  assert.notEqual(current.task.updatedAt, task.updatedAt)
  await stopTurn(id, 409, { updatedAt: task.updatedAt })
  const stopped = await stopTurn(id, 200)
  assert.equal(stopped.status, 'awaiting_user')
  assert.equal(stopped.result.receiptNextCheckAt, -1)
  assert.deepEqual(stopped.result.receiptChecks, [{ outcome: 'draft' }])
  assert.equal(stopped.result.taskSpaceId, task.result.taskSpaceId)
  await stopTurn(id, 409)
})

test('stop-turn preserves a preparation checkpoint without rescheduling', async () => {
  const checkpoint = { taskSpaceId: 908, pageLabel: 'p4', videoId: 'synthetic01' }
  const id = await seed('awaiting_login', { ...checkpoint, checkpoint })
  await reply(id, '继续', 'resume')
  await until(id, () => row(id).status === 'running')
  const stopped = await stopTurn(id, 200)
  assert.equal(stopped.status, 'awaiting_login')
  assert.deepEqual(stopped.result.checkpoint, checkpoint)
  assert.equal(stopped.result.resumeFromCheckpoint, true)
  await stopTurn(id, 409)
})

test('multiple mentions answer once each with attachments and never invoke a platform action', async () => {
  const id = await seed('awaiting_user', { userReply: '先前指令' })
  const mentions = ['local-quality', 'local-repair']
  const note = { name: '备注.txt', type: 'text/plain', data: Buffer.from('校验词九号').toString('base64') }
  choose(id, 'check')
  const task = await reply(id, '@素材质检 Bot @修复 Bot @质检 立即核对', 'chat', { mentions, attachments: [note] })
  assert.deepEqual(task.result.chatRequested.mentions, mentions)
  const saved = await until(id, value => !value.chatRequested)
  assert.deepEqual(saved.agentReplies.map(reply => reply.mentionId), mentions)
  assert.equal(saved.log.filter(line => line.text.startsWith('人工回复：')).length, 1)
  assert.equal(saved.userReply, '先前指令')
  assert.equal(row(id).status, 'awaiting_user')
  assert.ok(!saved.receiptImmediate && !saved.toolTurns && !saved.receiptChecks)
  assert.match(trace(id).prompt, /校验词九号/)
  assert.match(trace(id).args.join(' '), /修复 Bot/)
  assert.equal(trace(id).token, undefined)
})

test('server validates mention identity and forces plain text mentions into read-only chat', async () => {
  const id = await seed('awaiting_login')
  await reply(id, '@质检', 400)
  await reply(id, '@质检 继续', 400, { mentions: ['pi-local'] })
  await reply(id, '继续', 400, { mentions: ['external'] })
  await reply(id, '＠发布 Bot 继续', 'chat')
  const saved = await until(id, value => !value.chatRequested)
  assert.equal(saved.agentReplies.at(-1).mentionId, 'pi-local')
  assert.equal(row(id).status, 'awaiting_login')
})

const sequenceOf = (id, ...tools) => writeFileSync(join(dir, `${id}-choice.json`), JSON.stringify(tools.map(tool => ({ tool }))))

test('three reads feed a single final decision, without repeating the human message or granting credentials', async () => {
  const id = await seed('awaiting_login')
  sequenceOf(id, 'facts', 'materials', 'account', 'resume')
  await reply(id, '检查账号和素材，接着把剩下的补齐', 'chat')
  const saved = await until(id, r => !r.chatRequested)
  assert.deepEqual(saved.toolTurns.map(t=>t.tool), ['facts','materials','account','resume'])
  assert.equal(new Set(saved.toolTurns.map(t=>t.turnId)).size, 1)
  assert.equal(saved.toolTurns[2].outcome, 'verified')
  assert.match(trace(id,'planning').prompt, /素材指纹未变.*已核实登录账号/)
  assert.equal(trace(id,'planning').token, undefined)
  assert.equal(saved.log.filter(l=>l.text.startsWith('人工回复：')).length, 1)
  assert.ok(saved.resumeAfterLogin)
})

test('mismatched account ends the loop before a subsequent preparation', async () => {
  const id = await seed('awaiting_login', { accountBinding: { ...binding, nativeId: '1234567890' } })
  sequenceOf(id, 'account', 'resume')
  await reply(id, '帮我看下账号，继续填表', 'chat')
  const saved = await until(id, r => !r.chatRequested)
  assert.equal(saved.toolTurns.at(-1).outcome, 'unverified')
  assert.equal(row(id).status, 'awaiting_login')
  assert.ok(!saved.resumeAfterLogin)
  assert.match(trace(id).prompt, /登录身份与原任务不一致/)
})

test('a repeated read cannot loop or lead to a write', async () => {
  const id = await seed('awaiting_login')
  sequenceOf(id, 'materials','materials','resume')
  await reply(id, '核对一下素材，继续填表', 'chat')
  const saved = await until(id, r => !r.chatRequested)
  assert.equal(saved.toolTurns.length, 1)
  assert.ok(saved.chatErrors.length && !saved.resumeAfterLogin)
})

test('changed media asks before adopting a new fingerprint on the same page', async () => {
  const id = await seed('awaiting_login', {preparationKey:'old'})
  sequenceOf(id, 'materials','restart')
  await reply(id, '封面换好了，重新处理一下', 'chat')
  await until(id, r => !r.chatRequested)
  const { task } = await fetch(`${origin}/api/agent/tasks/${id}`).then(r => r.json())
  assert.equal(task.restartPrompt.kind, 'refresh')
  assert.equal(task.result.preparationKey, 'old')
  await reply(id, '确认用最新素材继续', 'resume')
  assert.equal(result(id).preparationKey, task.details.materialKey)
})

test('no platform evidence after a multi-step lookup restores original failed page and never schedules a retry', async () => {
  const id = await seed('failed', legacyFirst)
  sequenceOf(id, 'facts','check')
  await reply(id, '帮我确认一下到底发出去没有', 'chat')
  const saved = await until(id, r => r.receiptChecks?.length && !r.lookupOrigin)
  assert.equal(row(id).status, 'failed')
  assert.equal(saved.message, legacyFirst.message)
  assert.equal(saved.pageLabel, 'p7')
  assert.ok(!saved.receipt && !saved.receiptImmediate && !saved.manualPublished && !saved.receiptNextCheckAt)
})

test('a verified one-shot check completes the original row and still permits questions', async () => {
  const id = await seed('failed', legacyFirst)
  const submittedAt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).replace(' ', 'T')
  const receipt = { status: 'published', account: binding.account, submittedAt,
    url: 'https://www.douyin.com/video/7000000000000000001', evidence: '合成原生作品、真实账号及平台时间',
    accountIdentity: { nativeType: binding.nativeType, nativeId: binding.nativeId, profileId: binding.profileId } }
  writeFileSync(join(dir, `${id}-receipt.json`), JSON.stringify({ outcome:'published', receipt }))
  await reply(id, '发布了', 'check')
  const saved = await until(id, r => r.receiptChecks?.length)
  assert.equal(row(id).status, 'done')
  assert.equal(saved.receipt.url, receipt.url)
  assert.ok(!saved.lookupOrigin)
  await reply(id, '哪个账号？', 'chat', {mode:'readonly'})
  await until(id, r => !r.chatRequested)
})

test('pause via reply stops only this active preparation and preserves the page', async () => {
  const id = await seed('awaiting_login')
  await reply(id, '继续', 'resume')
  await until(id, () => row(id).status === 'running')
  const stopped = await reply(id, '先别发了', 'pause')
  assert.equal(stopped.status, 'awaiting_login')
  assert.equal(stopped.result.toolTurns.at(-1).tool, 'pause')
  assert.equal(stopped.result.pageLabel, 'p7')
})

test('a late callback after stopping a one-shot lookup cannot restart or overwrite the editor', async () => {
  const id = await seed('failed', legacyFirst)
  writeFileSync(join(dir, `${id}-hold-receipt`), '1')
  await reply(id, '发布了', 'check')
  await until(id, r => r.lookupOrigin && r.receiptAttempts === 1)
  await reply(id, '暂停', 'pause')
  await new Promise(resolve => setTimeout(resolve, 70))
  assert.equal(row(id).status, 'failed')
  const saved = result(id)
  assert.equal(saved.pageLabel, 'p7')
  assert.equal(saved.toolTurns.at(-1).tool, 'pause')
  assert.ok(!saved.receiptImmediate && !saved.lookupOrigin && !saved.receipt)
})

test('legacy lookup requires a listed account and consumes only the matching confirmation', async () => {
  const id = await seed('failed', { ...legacyFirst, expectedAccount: undefined, accountBinding: undefined, accountProtocol: undefined })
  const workId = row(id).work_id
  db.prepare('UPDATE plans SET payload=json_remove(payload,?) WHERE work_id=?').run('$.account',workId)
  const task = await reply(id, '我刚刚发布了', 'confirm')
  assert.equal(task.restartPrompt.kind,'check')
  assert.ok(task.restartPrompt.accounts.includes(binding.account))
  const restartId = task.restartPrompt.id
  await reply(id, '确认核对', 409, {restartId, restartAccount:'其他人'})
  await reply(id, '确认核对', 'check', {restartId, restartAccount:binding.account})
  const saved = await until(id, r => r.receiptChecks?.length && !r.lookupOrigin)
  assert.ok(!saved.expectedAccount && !saved.restartRequest)
  await reply(id, '确认核对', 409, {restartId, restartAccount:binding.account})
})

test('legacy upload question reads history without calling the page reader and offers an optional one-shot check', async () => {
  const id = await seed('failed', { ...legacyFirst, accountBinding:undefined, accountProtocol:undefined, expectedAccount:undefined,
    log:[{at:'2025-01-02 11:10:00',text:legacyFirst.message,status:'failed'}] })
  db.prepare('UPDATE plans SET payload=json_remove(payload,?) WHERE work_id=?').run('$.account',row(id).work_id)
  sequenceOf(id, 'materials','history')
  await reply(id, '帮我检查一下这条任务当前的成片、封面和文案是否可读，再看看原页上传到哪了，告诉我结果。', 'chat')
  const r = await until(id, r => !r.chatRequested)
  assert.deepEqual(r.toolTurns.map(t=>t.tool), ['materials','history'])
  assert.match(r.uploadObservation.detail, /账号环境绑定.*上传检查点.*2025-01-02 11:10:00.*未访问平台/)
  assert.doesNotMatch(trace(id,'planning').prompt, /inspect —/)
  const read = async () => (await fetch(`${origin}/api/agent/tasks/${id}`).then(r=>r.json())).task
  const {restartPrompt:prompt} = await read()
  assert.equal(prompt.kind, 'check')
  assert.ok(prompt.accounts.includes(binding.account))
  assert.equal(row(id).status,'failed')
  assert.ok(!result(id).receiptImmediate)
  await reply(id,'确认核对',409,{restartId:'stale',restartAccount:binding.account})
  await reply(id,'取消重启','cancel',{restartId:prompt.id,restartAccount:''})
  assert.ok(!(await read()).restartPrompt)
})

test('an earlier failed observation offers lookup without changing the saved record or permitting reupload', async () => {
  const at='2025-01-02 11:10:00'
  const id=await seed('failed',{...legacyFirst,uploadObservation:{at,outcome:'unavailable'},log:[{at,text:'原页核对：无法确认'}]})
  const original=row(id)
  const {task}=await fetch(`${origin}/api/agent/tasks/${id}`).then(r=>r.json())
  assert.equal(task.restartPrompt.kind,'check')
  assert.deepEqual(row(id),original)
  await reply(id,'确认首次上传',409,{restartId:task.restartPrompt.id,restartAccount:binding.account})
  await reply(id,'确认核对','check',{restartId:task.restartPrompt.id,restartAccount:binding.account})
  await until(id, r=>r.receiptChecks?.length && !r.lookupOrigin)
  assert.equal(row(id).status,'failed')
})

test('stopping an invited Bot revokes pending responses and rejects fresh mentions', async () => {
  const id = await seed('failed')
  choose(id, 'answer', { delay: 1500 })
  await reply(id, '@质检 @修复 请给建议', 'chat')
  await until(id, () => existsSync(tracePath(id)))
  const res = await fetch(`${origin}/api/agent/bots/local-quality/stop`, {method:'POST', headers:{origin, 'content-type':'application/json'}, body:'{}'})
  assert.equal(res.status, 200)
  assert.ok(!result(id).chatRequested && !result(id).agentReplies)
  await reply(id, '@质检 这次呢', 409)
})

test('STOP revokes active and queued decisions, with no business actions after the old callback', async () => {
  const ids = await Promise.all([seed('awaiting_login'), seed('awaiting_login')])
  for (const id of ids) {
    choose(id, 'resume', {delay: 1500})
    await reply(id, '那你接着把剩下的补齐吧', 'chat')
  }
  const res = await fetch(`${origin}/api/agent/bots/pi-local/stop`, {method:'POST', headers:{origin, 'content-type':'application/json'}, body:'{}'})
  assert.equal(res.status, 200)
  await new Promise(resolve => setTimeout(resolve, 125))
  for (const id of ids) {
    assert.equal(row(id).status, 'awaiting_login')
    assert.equal(result(id).chatErrors.at(-1).reason, 'cancelled')
    assert.ok(!result(id).chatRequested && !result(id).resumeAfterLogin)
    await reply(id, '那你接着把剩下的补齐吧', 409)
  }
})
