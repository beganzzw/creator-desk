import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { qualityBotProfile } from '../bot-contracts.mjs'

// The child serves the real HTTP routes and SQLite store with all scheduling disabled.
if (process.argv.includes('--workbench-fixture')) {
  mock.module('next', { exports: { default: () => ({ prepare() {}, getRequestHandler() {}, close() {} }) } })
  mock.module('../scripts/prepare-release.mjs', { exports: {
    ensureFrontend: app => app, frontendCache: process.env.CREATOR_DESK_WORKSPACE,
  } })
  const unexpectedExecution = () => { throw new Error('Read-only workbench tests must not execute a publishing task') }
  mock.module('../agent-models.mjs', { exports: { agentPiAvailable: () => false, spawnBotPi: () => { throw new Error('Tests must not launch Bot Pi') }, listAgentModels: unexpectedExecution, spawnAgentPi: unexpectedExecution } })
  mock.module('../agent-runner.mjs', { exports: {
    createAgentRunner: () => ({ activeTaskId: () => '', checkingReceipt: () => false, start() {}, stop() {}, schedule: unexpectedExecution }),
    cleanupTaskSpaces: unexpectedExecution, handOffTaskSpace: unexpectedExecution, readYoutubeBotAccount: unexpectedExecution,
  } })
  for (const [module, factory] of [['../sticker-sync.mjs', 'createStickerSync'], ['../traffic-sync.mjs', 'createTrafficSync']]) {
    const actual = await import(module)
    mock.module(module, { exports: { [factory]: options => ({ ...actual[factory](options), start() {}, stop() {} }) } })
  }
  await import('../server.mjs')
} else {
  const jobs = '/api/agent/handoffs'
  const bots = '/api/agent/handoff-bots'
  const report = { type: 'media-quality', version: 1, summary: '检查完成，等待验收。',
    checks: [{ id: 'packet', label: '素材清单', status: 'passed', detail: '已核对交接清单' }], issues: [] }

  async function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), 'bot-workbench-'))
    const database = join(dir, 'desk.sqlite')
    let child, db, origin, diagnostics = ''
    async function stop() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return
      const exit = once(child, 'exit')
      child.kill()
      await exit
    }
    t.after(async () => { await stop(); db?.close(); rmSync(dir, { recursive: true, force: true }) })
    async function start() {
      child = spawn(process.execPath, ['--experimental-test-module-mocks', fileURLToPath(import.meta.url), '--workbench-fixture'], {
        env: { ...process.env, CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0',
          LOCALAPPDATA: dir, XDG_STATE_HOME: dir, CREATOR_DESK_CLOSE_SPACE: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child.stderr.on('data', chunk => { diagnostics += chunk })
      for await (const line of createInterface({ input: child.stdout })) {
        const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
        if (match) { origin = match[1]; return }
      }
      throw new Error(`测试工作台未启动：${diagnostics}`)
    }
    await start()
    db = new DatabaseSync(database)
    db.exec('PRAGMA busy_timeout = 5000')
    for (const id of ['first', 'second', 'third']) db.prepare('INSERT INTO works VALUES (?, ?, ?)').run(id, id, '测试系列')
    async function request(path, body, code = 200, headers = {}) {
      const res = await fetch(origin + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
      const data = await res.json()
      assert.equal(res.status, code, `${path}: ${JSON.stringify(data)}`)
      return data
    }
    const worker = (bot, action, body, code = 200) => request(`/api/agent/handoff-worker/${action}`, body, code, { authorization: `Bearer ${bot.token}` })
    const register = name => request(bots, { action: 'register', name }, 201)
    const create = async (workId, botId) => (await request(jobs, { workId, botId, instructions: '整理交接清单' }, 201)).handoff
    async function summary(activeCount, awaitingReviewCount, previousVersion) {
      const catalog = await request('/api/catalog')
      assert.deepEqual(catalog.handoffSummary, { activeCount, awaitingReviewCount })
      assert.equal((await request('/api/agent/status')).version, catalog.agentVersion)
      if (previousVersion) assert.notEqual(catalog.agentVersion, previousVersion)
      return catalog.agentVersion
    }
    return { db, request, worker, register, create, summary, restart: async () => { await stop(); await start() } }
  }

  test('global HTTP listing preserves per-work records and credentials without touching either task system', { timeout: 20_000 }, async t => {
    const { db, request, worker, register, create, summary, restart } = await fixture(t)
    const author = await register('注册执行器')
    const other = await register('另一个执行器')
    await summary(0, 0)
    const manual = await create('first')
    const queued = await create('second', author.bot.id)
    const quality = await create('third', 'local-quality')
    const otherJob = await create('first', other.bot.id)
    const claim = await worker(author, 'claim', {})
    assert.equal(claim.handoff.id, queued.id)
    assert.deepEqual((await request('/api/agent/status')).runningSessions, { [queued.id]: 'handoff' })
    assert.deepEqual((await request('/api/catalog')).runningSessions, { [queued.id]: 'handoff' })
    // Legacy publication IDs, execution tokens and states belong exclusively to agent_tasks.
    const at = '2026-01-01 08:00:00'
    for (const status of ['queued', 'running', 'awaiting_login', 'awaiting_user', 'done', 'failed', 'cancelled']) {
      db.prepare('INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(`legacy-${status}`, 'first', 'youtube',
        'prepare', status, '保留原任务', JSON.stringify({ botId: 'pi-local', runToken: `legacy-token-${status}`, autoStart: false }), at, at)
    }
    db.prepare('INSERT INTO plans VALUES (?, ?, ?)').run('first', 'youtube', JSON.stringify({ workId: 'first', platform: 'youtube', status: 'published' }))
    const snapshot = () => Object.fromEntries(['agent_tasks', 'agent_bots', 'plans', 'bot_handoffs', 'handoff_bots', 'handoff_reports']
      .map(table => [table, db.prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all()]))
    const before = snapshot()
    const all = await request(`${jobs}?scope=all`)
    assert.deepEqual(Object.keys(all), ['handoffs'])
    assert.deepEqual(new Set(all.handoffs.map(row => row.id)), new Set([manual.id, queued.id, quality.id, otherJob.id]))
    assert.deepEqual(all.handoffs.map(row => row.id), db.prepare('SELECT id FROM bot_handoffs ORDER BY updated_at DESC, created_at DESC, rowid DESC').all().map(row => row.id))
    for (const workId of ['first', 'second', 'third', 'unknown']) {
      const filtered = await request(`${jobs}?workId=${workId}`)
      assert.deepEqual(new Set(filtered.handoffs.map(row => row.id)), new Set(all.handoffs.filter(row => row.workId === workId).map(row => row.id)))
      for (const row of filtered.handoffs) assert.deepEqual(row, all.handoffs.find(item => item.id === row.id))
    }
    const serialized = JSON.stringify(all)
    for (const secret of [author.token, other.token, claim.leaseToken, ...before.handoff_bots.map(row => row.token_hash), ...before.bot_handoffs.map(row => row.lease_hash).filter(Boolean)]) {
      assert.ok(!serialized.includes(secret))
    }
    assert.doesNotMatch(serialized, /"(?:token|token_hash|lease_hash|leaseToken|lease_until)":/)
    for (const query of ['', '?workId=', '?scope=other', '?scope=ALL', '?scope=', '?scope=%20all', '?scope=all&scope=other', '?scope=other&workId=first']) {
      await request(jobs + query, undefined, 400)
    }
    for (const path of [`${jobs}?scope=all`, `${jobs}?workId=first`, `${jobs}/${quality.id}/assets/0`, bots, '/api/catalog', '/api/agent/status', '/api/agent/tasks/legacy-running']) {
      await request(path, undefined, 403, { authorization: `Bearer ${author.token}` })
    }
    await request(`${jobs}?scope=all`, undefined, 403, { origin: 'https://other.example' })
    await worker(other, 'renew', { id: queued.id, leaseToken: claim.leaseToken }, 409)
    await worker(other, 'finish', { id: queued.id, leaseToken: claim.leaseToken, status: 'done', result: '不能代写' }, 409)
    assert.deepEqual(snapshot(), before)
    const otherClaim = await worker(other, 'claim', {})
    assert.equal(otherClaim.handoff.id, otherJob.id)
    // Claiming another Bot's own job is the only expected mutation in this section.
    const afterClaim = snapshot()
    const version = await summary(4, 0)
    const roster = (await request('/api/catalog')).agentBots
    assert.deepEqual(roster.map(bot => bot.id), ['pi-local', 'local-review'])
    assert.equal(roster[1].workspace, 'review')
    assert.equal(roster[1].name, '复盘 Bot')
    assert.ok(roster[1].profile.completionCriteria.includes('区分缺失与零值'))
    assert.equal((await request('/api/catalog')).agentBots[0].status, 'unavailable')
    assert.equal(await summary(4, 0), version)
    assert.deepEqual(snapshot(), afterClaim)
    for (const table of ['agent_tasks', 'agent_bots', 'plans', 'handoff_bots', 'handoff_reports']) assert.deepEqual(afterClaim[table], before[table])
    await restart()
    const persisted = await request(`${jobs}?scope=all`)
    assert.equal(persisted.handoffs.length, 4)
    assert.deepEqual(snapshot(), afterClaim)
    assert.deepEqual(persisted, await request(`${jobs}?scope=all`))
    assert.notEqual(await summary(4, 0), version)
  })

  test('catalog and status versions follow cancellation from manual, queued, running and expired leases', { timeout: 20_000 }, async t => {
    const { db, request, worker, register, create, summary } = await fixture(t)
    let version = await summary(0, 0)
    const bot = await register('取消测试执行器')
    version = await summary(0, 0, version)
    const manual = await create('first')
    version = await summary(1, 0, version)
    await request(`${jobs}/update`, { id: manual.id, status: 'cancelled' })
    version = await summary(0, 0, version)
    const queued = await create('second', bot.bot.id)
    version = await summary(1, 0, version)
    await request(`${jobs}/update`, { id: queued.id, status: 'cancelled' })
    version = await summary(0, 0, version)
    for (const expired of [false, true]) {
      const job = await create('third', bot.bot.id)
      version = await summary(1, 0, version)
      const claim = await worker(bot, 'claim', {})
      assert.equal(claim.handoff.id, job.id)
      version = await summary(1, 0, version)
      await worker(bot, 'renew', { id: job.id, leaseToken: claim.leaseToken })
      version = await summary(1, 0, version)
      if (expired) {
        db.prepare('UPDATE bot_handoffs SET lease_until = 1 WHERE id = ?').run(job.id)
        const list = await request(`${jobs}?scope=all`)
        assert.equal(list.handoffs.find(row => row.id === job.id).status, 'queued')
        assert.equal(db.prepare('SELECT status FROM bot_handoffs WHERE id = ?').get(job.id).status, 'running')
        assert.equal(await summary(1, 0), version)
      }
      await request(`${jobs}/update`, { id: job.id, status: 'cancelled' })
      version = await summary(0, 0, version)
      await worker(bot, 'finish', { id: job.id, leaseToken: claim.leaseToken, status: 'done', result: '过期回填' }, 409)
      assert.equal(await summary(0, 0), version)
    }
    const local = await create('first', 'local-quality')
    version = await summary(1, 0, version)
    await request(`${jobs}/update`, { id: local.id, status: 'cancelled' })
    await summary(0, 0, version)
    assert.equal(db.prepare('SELECT count(*) AS n FROM agent_tasks').get().n, 0)
  })

  test('worker completion and accepted/rejected reviews refresh catalog counts and the existing queue version', { timeout: 20_000 }, async t => {
    const { request, worker, register, create, summary } = await fixture(t)
    const bot = await register('交付质检报告的执行器')
    await request(bots, { action: 'configure', id: bot.bot.id, expectedRevision: 0, profile: qualityBotProfile })
    let version = await summary(0, 0)
    const text = await create('first')
    version = await summary(1, 0, version)
    await request(`${jobs}/update`, { id: text.id, status: 'done', result: '文本任务完成，无质检报告' })
    version = await summary(0, 0, version)
    for (const [index, decision] of ['pending', 'accepted', 'rejected', 'failed'].entries()) {
      const job = await create(index % 2 ? 'first' : 'second', bot.bot.id)
      const pendingBefore = decision === 'pending' ? 0 : 1
      version = await summary(1, pendingBefore, version)
      const claim = await worker(bot, 'claim', {})
      assert.equal(claim.handoff.id, job.id)
      version = await summary(1, pendingBefore, version)
      const failed = decision === 'failed'
      await worker(bot, 'finish', { id: job.id, leaseToken: claim.leaseToken, status: failed ? 'failed' : 'done',
        result: failed ? '检查失败' : report.summary, ...(!failed && { report }) })
      version = await summary(0, pendingBefore + Number(!failed), version)
      if (['accepted', 'rejected'].includes(decision)) {
        const reviewed = await request(`${jobs}/update`, { id: job.id, action: 'review', decision, note: decision === 'accepted' ? '已核对' : '请修改' })
        assert.equal(reviewed.handoff.status, 'done')
        assert.equal(reviewed.handoff.review.decision, decision)
        version = await summary(0, 1, version)
      }
    }
    const all = (await request(`${jobs}?scope=all`)).handoffs
    assert.equal(all.filter(row => row.status === 'done' && row.report && !row.review).length, 1)
    assert.equal(all.filter(row => row.review?.decision === 'accepted').length, 1)
    assert.equal(all.filter(row => row.review?.decision === 'rejected').length, 1)
    assert.equal(all.filter(row => row.status === 'done' && !row.report).length, 1)
    assert.equal(all.filter(row => row.status === 'failed').length, 1)
    assert.equal(await summary(0, 1), version)
  })
}
