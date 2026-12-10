import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createBotHandoffs } from '../bot-handoffs.mjs'
import { botProfile, qualityReport, qualityBotProfile } from '../bot-contracts.mjs'

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec(result.error ? 'ROLLBACK' : 'COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const store = createBotHandoffs(db, transaction)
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
