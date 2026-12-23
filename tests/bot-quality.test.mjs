import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createBotHandoffs } from '../bot-handoffs.mjs'
import { botProfile, qualityReport, qualityBotProfile } from '../bot-contracts.mjs'

function fixture(t, now = Date.now) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec(result.error ? 'ROLLBACK' : 'COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const store = createBotHandoffs(db, transaction, now)
  const packet = { version: 1, work: { id: 'work', title: '音轨检查', series: '测试' }, assets: [{role:'video', path:'input.mp4'}] }
  const create = (botId = 'local-quality', requestId) => store.create({ workId:'work', botId, botName:'检查 Bot', platform:'youtube',
    instructions:'检查音轨和字幕', packet, requestId })
  return { db, store, create }
}
const report = {
  type:'media-quality', version:1, summary:'机器检查已完成，字幕需人工核对。',
  checks:[{id:'audio', label:'音轨', status:'passed', detail:'有 AAC 音轨', assetIndex:0},
    {id:'captions', label:'字幕画面', status:'unverified', detail:'需人工核对'}],
  issues:[{id:'head', message:'检查开头画面', severity:'warning', assetIndex:0, time:0}],
}

test('role snapshots and optimistic edits preserve task instructions across later Bot changes', t => {
  const {store,create} = fixture(t)
  assert.equal(store.profile('local-quality').profile.resultType,'media-quality')
  const job = create().handoff
  const changed = {...qualityBotProfile, purpose:'只检查成片音频', taskTemplate:'检查新版音频'}
  assert.equal(store.configure('local-quality', 0, changed).error, undefined)
  assert.equal(store.configure('local-quality', 0, qualityBotProfile).errorStatus,409)
  assert.equal(store.profile('local-quality').profileRevision,1)
  assert.equal(job.packet.botProfile.purpose,qualityBotProfile.purpose)
  assert.equal(store.get(job.id).packet.botProfile.revision,0)
  assert.equal(create().handoff.packet.botProfile.purpose,changed.purpose)
  assert.equal(store.revoke('local-quality').errorStatus,409)
  assert.equal(store.configure('local-quality',1,{...changed,resultType:'text'}).errorStatus,400)
  assert.equal(store.profile('local-quality').profileRevision,1)
})

test('quality reports keep executable UI out and bind evidence to a packet asset', () => {
  const assets = [{role:'video'}]
  assert.equal(qualityReport(report,assets).error,undefined)
  for(const changed of [
    {...report,html:'<script>run()</script>'},
    {...report,checks:[{...report.checks[0],status:'success'}]},
    {...report,issues:[{...report.issues[0],assetIndex:8}]},
    {...report,issues:[{...report.issues[0],time:-1}]},
    {...report,checks:[report.checks[0],report.checks[0]]},
  ]) assert.equal(qualityReport(changed,assets).errorStatus,400)
  assert.equal(qualityReport(report,[{role:'cover'}]).errorStatus,400)
  assert.equal(botProfile({...qualityBotProfile,purpose:'x'.repeat(1001)}).errorStatus,400)
})

test('local check completion is separate from review; failed, stale and unverified evidence cannot silently pass', t => {
  const {store,create} = fixture(t)
  const job = create().handoff
  const run = store.startQuality(job.id)
  assert.equal(store.startQuality(job.id).errorStatus,409)
  assert.equal(store.finishQuality(job.id,'wrong',report).errorStatus,409)
  assert.equal(store.finishQuality(job.id,run.runToken,report).handoff.status,'done')
  assert.equal(store.get(job.id).review,null)
  assert.equal(store.review(job.id,'accepted','').errorStatus,400)
  assert.equal(store.review(job.id,'accepted','已人工核对',true).errorStatus,409)
  assert.equal(store.review(job.id,'accepted','已人工核对开头和字幕。').handoff.review.decision,'accepted')
  assert.equal(store.review(job.id,'accepted','已人工核对开头和字幕。').error,undefined)
  assert.equal(store.review(job.id,'rejected','改主意').errorStatus,409)
  const bad = create().handoff
  const next = store.startQuality(bad.id)
  const failed = {...report,checks:[{...report.checks[0],status:'failed'}]}
  store.finishQuality(bad.id,next.runToken,failed)
  assert.equal(store.review(bad.id,'accepted','已确认').errorStatus,409)
  assert.equal(store.review(bad.id,'rejected','请先修复音轨').handoff.review.decision,'rejected')
})

test('worker report rejection is atomic and expired execution cannot replace reviewed results', t => {
  const {store,db} = fixture(t)
  const bot = store.register('质检执行器')
  store.configure(bot.bot.id,0,qualityBotProfile)
  const packet = {work:{id:'work',title:'成片'},assets:[{role:'video'}]}
  const job = store.create({workId:'work',botId:bot.bot.id,platform:'youtube',instructions:'检查',packet}).handoff
  const claim = store.worker('claim',bot.token,{})
  const body = {id:job.id,leaseToken:claim.leaseToken,status:'done',result:'完成'}
  assert.equal(store.worker('finish',bot.token,body).errorStatus,400)
  assert.equal(store.worker('finish',bot.token,{...body,report:{...report,issues:[{...report.issues[0],assetIndex:6}]}}).errorStatus,400)
  assert.equal(store.get(job.id).status,'running')
  assert.equal(store.worker('finish',bot.token,{...body,report}).handoff.status,'done')
  assert.equal(store.worker('finish',bot.token,{...body,report}).error,undefined)
  assert.equal(store.worker('finish',bot.token,{...body,report:{...report,summary:'另一个结果'}}).errorStatus,409)
  assert.equal(db.prepare('SELECT count(*) AS n FROM handoff_reports').get().n,1)
})

test('global handoffs share work hydration, sort by update/create/rowid and never expose credentials', t => {
  let time = Date.parse('2026-01-01T00:00:00Z')
  const { db, store } = fixture(t, () => time)
  const bot = store.register('跨作品执行器')
  const create = (workId, botId = null) => store.create({ workId, botId, instructions: '整理作品',
    packet: { work: { id: workId, title: workId }, assets: [] } }).handoff
  const manual = create('first')
  time += 1000
  const queued = create('second', bot.bot.id)
  const quality = create('first', 'local-quality')
  const laterQuality = create('third', 'local-quality')
  time += 1000
  const later = create('third')
  assert.deepEqual(store.listAll().map(row => row.id), [later.id, laterQuality.id, quality.id, queued.id, manual.id])
  time += 1000
  const lease = store.worker('claim', bot.token, {})
  store.update(manual.id, 'cancelled', '')
  assert.deepEqual(store.listAll().map(row => row.id), [queued.id, manual.id, later.id, laterQuality.id, quality.id])
  assert.deepEqual(store.list('first').map(row => row.id), [quality.id, manual.id])
  time += 16 * 60_000
  const snapshot = () => ({ jobs: db.prepare('SELECT rowid, * FROM bot_handoffs ORDER BY rowid').all(),
    bots: db.prepare('SELECT rowid, * FROM handoff_bots ORDER BY rowid').all() })
  const before = snapshot()
  const all = store.listAll()
  assert.equal(all.find(row => row.id === queued.id).status, 'queued')
  assert.equal(db.prepare('SELECT status FROM bot_handoffs WHERE id = ?').get(queued.id).status, 'running')
  for (const workId of ['first', 'second', 'third']) {
    for (const row of store.list(workId)) assert.deepEqual(all.find(item => item.id === row.id), row)
  }
  for (const row of all) assert.deepEqual(row, store.get(row.id))
  assert.deepEqual(store.summary(), { activeCount: 4, awaitingReviewCount: 0 })
  const serialized = JSON.stringify(all)
  for (const secret of [bot.token, lease.leaseToken, ...before.bots.map(row => row.token_hash), ...before.jobs.map(row => row.lease_hash).filter(Boolean)]) {
    assert.ok(!serialized.includes(secret))
  }
  assert.doesNotMatch(serialized, /"(?:token|token_hash|lease_hash|leaseToken|lease_until)":/)
  assert.deepEqual(snapshot(), before)
})

test('persistent summary keeps active, pending review and reviewed results mutually exclusive', t => {
  const { db, store, create } = fixture(t)
  const summary = (activeCount, awaitingReviewCount) => assert.deepEqual(store.summary(), { activeCount, awaitingReviewCount })
  summary(0, 0)
  store.register('只有登记没有运行的 Bot')
  summary(0, 0)
  const manual = create(null).handoff
  const pending = create().handoff
  const accepted = create().handoff
  const rejected = create().handoff
  const failed = create().handoff
  summary(5, 0)
  store.update(manual.id, 'done', '文本交付完成')
  summary(4, 0)
  for (const job of [pending, accepted, rejected]) {
    const run = store.startQuality(job.id)
    store.finishQuality(job.id, run.runToken, report)
  }
  summary(1, 3)
  store.review(accepted.id, 'accepted', '已核对画面和字幕')
  summary(1, 2)
  store.review(rejected.id, 'rejected', '请修改画面')
  summary(1, 1)
  const run = store.startQuality(failed.id)
  store.finishQuality(failed.id, run.runToken, undefined, '素材无法读取')
  summary(0, 1)
  // Even an inconsistent legacy report cannot turn an active/failed/cancelled row into pending review.
  for (const status of ['manual', 'queued', 'running', 'failed', 'cancelled', 'done']) {
    db.prepare('UPDATE bot_handoffs SET status = ? WHERE id = ?').run(status, pending.id)
    summary(['manual', 'queued', 'running'].includes(status) ? 1 : 0, status === 'done' ? 1 : 0)
  }
})

test('重复质检仅对未接单且满七天的同一交接开放，取消前重读素材、报告与任务', async t => {
  const { statSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir=mkdtempSync(join(tmpdir(),'duplicate-quality-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let clock=Date.now()
  const {db,store}=fixture(t,()=>clock)
  const path=join(dir,'sample.mp4')
  writeFileSync(path,'sample')
  const {size,mtimeMs}=statSync(path)
  const packet={version:1,work:{id:'work',title:'测试'},platform:{id:'youtube'},assets:[{path,role:'video',fingerprint:{size,mtimeMs}}]}
  const add=()=>store.create({workId:'work',platform:'youtube',instructions:'质检',botId:'local-quality',packet}).handoff.id
  const accepted=add(),run=store.startQuality(accepted)
  store.finishQuality(accepted,run.runToken,report)
  clock+=1000
  const id=add()
  clock+=7*86400000-1
  assert.equal(store.duplicateQuality(id),null)
  store.review(accepted,'accepted','已审')
  assert.equal(store.duplicateQuality(id),null)
  clock++
  const match=store.duplicateQuality(id)
  assert.equal(match.acceptedId,accepted)
  assert.equal(store.cancelDuplicateQuality(id,'invalid').errorStatus,409)
  db.exec('CREATE TABLE agent_collaboration(job_id TEXT,recheck_id TEXT)')
  db.prepare('INSERT INTO agent_collaboration VALUES (?,null)').run(id)
  assert.equal(store.duplicateQuality(id),null)
  db.exec('DELETE FROM agent_collaboration')
  const change=db.prepare('UPDATE bot_handoffs SET instructions=? WHERE id=?')
  change.run('新要求',id)
  assert.equal(store.cancelDuplicateQuality(id,match.key).errorStatus,409)
  change.run('质检',id)
  db.prepare("UPDATE bot_handoffs SET status='running',lease_until=1 WHERE id=?").run(id)
  assert.equal(store.get(id).status,'queued')
  assert.equal(store.cancelDuplicateQuality(id,match.key).errorStatus,409)
  db.prepare("UPDATE bot_handoffs SET status='queued',lease_until=null WHERE id=?").run(id)
  const old=db.prepare('SELECT * FROM bot_handoffs WHERE id=?').get(id)
  const result=store.cancelDuplicateQuality(id,match.key)
  assert.equal(result.handoff.status,'cancelled')
  assert.ok(result.handoff.result.includes(accepted))
  assert.equal(store.get(accepted).review.decision,'accepted')
  assert.equal(store.cancelDuplicateQuality(id,match.key).errorStatus,409)
  db.prepare("UPDATE bot_handoffs SET status='queued',result='',updated_at=? WHERE id=?").run(old.updated_at,id)
  writeFileSync(path,'changed video')
  assert.equal(store.cancelDuplicateQuality(id,match.key).errorStatus,409)
  assert.equal(store.get(id).status,'queued')
})
