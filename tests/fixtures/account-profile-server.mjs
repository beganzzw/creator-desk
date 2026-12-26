import { spawnFakeBotPi } from './fake-bot-pi.mjs'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
const directory = process.env.CREATOR_DESK_WORKSPACE
const state = () => JSON.parse(readFileSync(join(directory, 'session.json'), 'utf8'))
const observation = input => {
  appendFileSync(join(directory, 'session-calls.jsonl'), JSON.stringify(input) + '\n')
  const current = state()
  if (input.action === 'login') return { status: 'awaiting_login', profileId: input.profileId, taskSpaceId: 702, pageLabel: 'p1', reason: 'login_required' }
  if (input.action === 'inspect' && current.reason === 'login_required' && current.handoffLogin) return { status: 'awaiting_login', profileId: input.profileId, taskSpaceId: 702, pageLabel: 'p1', reason: 'login_required' }
  if (current.reason) return { status: 'error', profileId: input.profileId, reason: current.reason }
  return { status: 'ok', profileId: input.profileId, taskSpaceId: input.taskSpaceId || 701, pageLabel: input.pageLabel || 'p1', identity: current.identity }
}
mock.module('../../browser-profile.mjs', { exports: { egoExecutable: () => { throw Error('Real browser disabled in fixture') }, createBrowserProfile: async (_read, name) => {
  const profile = { id: 'synthetic-new', name, isDefault: false }
  return { profile, profiles: [...state().profiles, profile] }
} } })
mock.module('../../agent/channels-recovery.mjs', { exports: { launchChannelsRecovery(input,done) {
  const timer = setTimeout(() => done({ profileId:input.profileId, original:'missing', outcome:'unknown',
    detail:'模拟草稿未查全', coverage:{works:false,drafts:false},identity:{nativeId:'finder123',nativeType:'channels.finder',name:input.account} }),25)
  return {kill(){ clearTimeout(timer) }}
} } })
if (!process.env.DESK_IMAGE_SHOTS) mock.module('next', { exports: { default: () => ({ prepare() {}, getRequestHandler() {}, close() {} }) } })
mock.module('../../scripts/prepare-release.mjs', { exports: { ensureFrontend: app => app, frontendCache: directory } })
mock.module('../../browser-session.mjs', { exports: {
  readBrowserProfiles: async () => ({ profiles: state().profiles }),
  readBrowserSession: async input => observation(input),
  launchBrowserSession(input, done) {
    const timer = setTimeout(() => done(observation(input)), 10)
    return { kill() { clearTimeout(timer); setImmediate(() => done({ status: 'error', reason: 'browser_unavailable' })) } }
  },
} })
mock.module('../../agent-models.mjs', { exports: {
  spawnBotPi: spawnFakeBotPi,
  agentPiAvailable: () => true,
  listAgentModels: () => ({ models: [{ provider: 'synthetic', id: 'fixture' }, { provider: 'synthetic', id: 'vision', reasoning: true, images: true }],
    defaultModel: { provider: 'synthetic', id: 'fixture' } }),
  spawnAgentPi(_cwd, args, { env }) {
    const child = new EventEmitter()
    if (env.CREATOR_DESK_PHASE === 'planning' || (env.CREATOR_DESK_PHASE === 'chat' && env.CREATOR_DESK_TASK !== 'task-stream')) {
      child.stdout = new PassThrough()
      child.stdin = new PassThrough()
      let prompt = ''
      child.stdin.setEncoding('utf8').on('data', chunk => { prompt += chunk }).on('end', () => {
        writeFileSync(join(directory, `${env.CREATOR_DESK_TASK}-${env.CREATOR_DESK_PHASE}.json`), JSON.stringify({ args, prompt, token: env.CREATOR_DESK_RUN_TOKEN }))
      })
      let choice = { tool: 'answer' }
      try { choice = JSON.parse(readFileSync(join(directory, `${env.CREATOR_DESK_TASK}-choice.json`))) } catch {}
      if (Array.isArray(choice) && env.CREATOR_DESK_PHASE === 'planning') {
        const sequence = choice
        choice = sequence.shift() || { tool: 'answer' }
        writeFileSync(join(directory, `${env.CREATOR_DESK_TASK}-choice.json`), JSON.stringify(sequence))
      }
      const output = env.CREATOR_DESK_PHASE === 'planning' ? JSON.stringify(choice) : '合成只读回答。'
      const timer = setTimeout(() => {
        child.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', model: 'fixture', content: [{type: 'text', text: output}] } }) + '\n')
        child.emit('close', 0)
      }, choice.delay ?? 65)
      child.kill = () => { clearTimeout(timer); setImmediate(() => child.emit('close', 1)) }
      return child
    }
    if (env.CREATOR_DESK_TASK === 'task-stream' && env.CREATOR_DESK_PHASE === 'chat') {
      child.stdin = new PassThrough()
      child.stdin.resume()
      child.stdout = new PassThrough()
      const send = record => child.stdout.write(JSON.stringify(record) + '\n')
      const start = setTimeout(() => send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '正在生成' } }), 30)
      const finish = setTimeout(() => {
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', model: 'fixture', content: [{ type: 'text', text: '合成最终答复。' }] } })
        child.emit('close', 0)
      }, 450)
      child.kill = () => { clearTimeout(start); clearTimeout(finish); child.emit('close', 1) }
      return child
    }
    child.stderr = new EventEmitter()
    const reader = new DatabaseSync(process.env.CREATOR_DESK_DB)
    reader.exec('PRAGMA busy_timeout=5000')
    let closed = false
    const finish = () => { if (closed) return; closed = true; clearInterval(timer); reader.close(); child.emit('close', 0); writeFileSync(join(directory, `${env.CREATOR_DESK_TASK}-exited`), 'done') }
    // A schedule confirmation leaves the task awaiting_user even after Pi has replied.
    const holdReceipt = env.CREATOR_DESK_PHASE === 'receipt' && existsSync(join(directory, 'hold-schedule-receipt'))
    const receiptFile = join(directory, `${env.CREATOR_DESK_TASK}-schedule-receipt`)
    const timer = setInterval(() => {
      if (holdReceipt) {
        if (existsSync(`${receiptFile}-finish`)) { finish(); writeFileSync(`${receiptFile}-exited`, 'done') }
      } else if (reader.prepare('SELECT status FROM agent_tasks WHERE id=?').get(env.CREATOR_DESK_TASK)?.status !== 'running') finish()
    }, 10)
    timer.unref()
    child.kill = () => setImmediate(finish)
    if (holdReceipt) writeFileSync(receiptFile, env.CREATOR_DESK_RUN_TOKEN)
    writeFileSync(join(directory, 'launch.json'), JSON.stringify({ token: env.CREATOR_DESK_RUN_TOKEN, id: env.CREATOR_DESK_TASK, args }))
    return child
  },
} })
for (const [file, factory] of [['../../traffic-sync.mjs', 'createTrafficSync'], ['../../sticker-sync.mjs', 'createStickerSync']]) {
  const actual = await import(file)
  mock.module(file, { exports: { [factory]: options => ({ ...actual[factory](options), start() {}, stop() {} }) } })
}
const actualRunner = await import('../../agent-runner.mjs')
mock.module('../../agent-runner.mjs', { exports: { ...actualRunner, createAgentRunner: options => actualRunner.createAgentRunner({ ...options,
  surveyReader(input,done) {
    writeFileSync(join(directory, 'survey-input.json'),JSON.stringify(input))
    const timer=setTimeout(()=>done({outcome:'draft',coverage:{drafts:true},identity:{type:state().identity.nativeType,nativeId:state().identity.nativeId,profileId:input.profileId},candidate:{title:input.title,id:'draft-10'},...(existsSync(join(directory,'survey-login')) && {outcome:'login',identity:undefined})}),50)
    return {kill(){clearTimeout(timer)}}
  },
  readUpload(task, _address, done) {
    if(existsSync(join(directory,'missing-page'))) {
      const timer=setTimeout(()=>done({outcome:'unavailable',detail:'原空间已不存在。',missing:true}),15)
      return {kill(){clearTimeout(timer)}}
    }
    const timer = setTimeout(() => done({ outcome: 'progress', detail: '合成原页上传进度 35%' }), 15)
    return { kill() { clearTimeout(timer) } }
  },
  readDouyin(task, _address, done) {
    const timer = setTimeout(() => {
      let receipt
      try { receipt = JSON.parse(readFileSync(join(directory, `${task.id}-receipt.json`), 'utf8')) } catch {}
      done(receipt || { outcome: 'not_found' })
    }, existsSync(join(directory, `${task.id}-hold-receipt`)) ? 3000 : 15)
    return { kill() { clearTimeout(timer); setImmediate(() => done({ outcome: 'unavailable' })) } }
  },
}) } })
await import('../../server.mjs')
