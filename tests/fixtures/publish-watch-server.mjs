import { PassThrough } from 'node:stream'
import { spawnFakeBotPi } from './fake-bot-pi.mjs'
// Run the HTTP server with its real database and scheduler, using a local stand-in for Pi.
import { EventEmitter } from 'node:events'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'node:test'

mock.module('next', { exports: { default: () => ({ prepare() {}, getRequestHandler() {}, close() {} }) } })
mock.module('../../scripts/prepare-release.mjs', { exports: { ensureFrontend: app => app, frontendCache: process.env.CREATOR_DESK_WORKSPACE } })
mock.module('../../agent-models.mjs', { exports: {
  spawnBotPi: spawnFakeBotPi,
  agentPiAvailable: () => true,
  listAgentModels: () => ({ models: [{ provider: 'test', id: 'selected' }] }),
  spawnAgentPi(_cwd, args, { env }) {
    const child = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => setImmediate(() => child.emit('close', 0))
    if (env.CREATOR_DESK_PHASE === 'planning') {
      child.stdin = new PassThrough()
      child.stdout = new PassThrough()
      setImmediate(() => {
        child.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '{"tool":"check"}' }] } }) + '\n')
        child.emit('close', 0)
      })
      return child
    }
    const launch = { id: env.CREATOR_DESK_TASK, phase: env.CREATOR_DESK_PHASE, token: env.CREATOR_DESK_RUN_TOKEN, args }
    const launchFile = join(process.env.CREATOR_DESK_WORKSPACE, 'launch.json')
    writeFileSync(`${launchFile}.tmp`, JSON.stringify(launch))
    // A Windows reader can briefly hold the previous launch file during replacement.
    for (let attempt = 0; ; attempt++) {
      try { renameSync(`${launchFile}.tmp`, launchFile); break } catch (error) {
        if (attempt === 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      }
    }
    return child
  },
} })
const runner = await import('../../agent-runner.mjs')
const readStudioAccount = () => JSON.parse(readFileSync(join(process.env.CREATOR_DESK_WORKSPACE, 'studio-account.json')))
mock.module('../../agent-runner.mjs', { exports: {
  ...runner,
  readYoutubeBotAccount: async () => readStudioAccount(),
  createAgentRunner: options => runner.createAgentRunner({ ...options,
    verifyYoutubeAccount(done) {
      const timer = setTimeout(() => done(readStudioAccount()), 10)
      return { kill() { clearTimeout(timer); setImmediate(() => done(null)) } }
    },
    readPublished(task, _address, done) {
      const timer = setTimeout(() => {
        let result
        try { result = JSON.parse(readFileSync(join(process.env.CREATOR_DESK_WORKSPACE, `${task.id}.json`))) } catch {}
        done(result)
      }, 10)
      return { kill() { clearTimeout(timer); setImmediate(() => done(null)) } }
    },
    readYoutube(task, _address, done) {
      const timer = setTimeout(() => {
        let result
        try { result = JSON.parse(readFileSync(join(process.env.CREATOR_DESK_WORKSPACE, `${task.id}.json`))) } catch {}
        done(result)
      }, 10)
      return { kill() { clearTimeout(timer); setImmediate(() => done(null)) } }
    },
  }),
} })
await import('../../server.mjs')
