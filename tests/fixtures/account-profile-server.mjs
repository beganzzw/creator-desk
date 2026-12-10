import { EventEmitter } from 'node:events'
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
const directory = process.env.CREATOR_DESK_WORKSPACE
const state = () => JSON.parse(readFileSync(join(directory, 'session.json'), 'utf8'))
const observation = input => {
  appendFileSync(join(directory, 'session-calls.jsonl'), JSON.stringify(input) + '\n')
  const current = state()
  if (current.reason) return { status: 'error', reason: current.reason }
  return { status: 'ok', profileId: input.profileId, taskSpaceId: input.taskSpaceId || 701, pageLabel: input.pageLabel || 'p1', identity: current.identity }
}
mock.module('next', { exports: { default: () => ({ prepare() {}, getRequestHandler() {}, close() {} }) } })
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
  agentPiAvailable: () => true,
  listAgentModels: () => ({ models: [{ provider: 'synthetic', id: 'fixture' }] }),
  spawnAgentPi(_cwd, args, { env }) {
    const child = new EventEmitter()
    child.stderr = new EventEmitter()
    const reader = new DatabaseSync(process.env.CREATOR_DESK_DB)
    let closed = false
    const finish = () => { if (closed) return; closed = true; clearInterval(timer); reader.close(); child.emit('close', 0); writeFileSync(join(directory, `${env.CREATOR_DESK_TASK}-exited`), 'done') }
    const timer = setInterval(() => { if (reader.prepare('SELECT status FROM agent_tasks WHERE id=?').get(env.CREATOR_DESK_TASK)?.status !== 'running') finish() }, 10)
    timer.unref()
    child.kill = () => setImmediate(finish)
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
  readDouyin(task, _address, done) {
    const timer = setTimeout(() => {
      let receipt
      try { receipt = JSON.parse(readFileSync(join(directory, `${task.id}-receipt.json`), 'utf8')) } catch {}
      done(receipt || { outcome: 'not_found' })
    }, 15)
    return { kill() { clearTimeout(timer); setImmediate(() => done({ outcome: 'unavailable' })) } }
  },
}) } })
await import('../../server.mjs')
