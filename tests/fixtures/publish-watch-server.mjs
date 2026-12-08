// Run the HTTP server with its real database and scheduler, using a local stand-in for Pi.
import { EventEmitter } from 'node:events'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mock } from 'node:test'

mock.module('next', { exports: { default: () => ({ prepare() {}, getRequestHandler() {}, close() {} }) } })
mock.module('../../scripts/prepare-release.mjs', { exports: { ensureFrontend: app => app, frontendCache: process.env.CREATOR_DESK_WORKSPACE } })
mock.module('../../agent-models.mjs', { exports: {
  listAgentModels: () => ({ models: [{ provider: 'test', id: 'selected' }] }),
  spawnAgentPi(_cwd, args, { env }) {
    const child = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => setImmediate(() => child.emit('close', 0))
    const launch = { id: env.CREATOR_DESK_TASK, phase: env.CREATOR_DESK_PHASE, token: env.CREATOR_DESK_RUN_TOKEN, args }
    writeFileSync(join(process.env.CREATOR_DESK_WORKSPACE, 'launch.json'), JSON.stringify(launch))
    return child
  },
} })
await import('../../server.mjs')
