import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createBotHandoffs } from '../bot-handoffs.mjs'
import { repairBotProfile, repairReport } from '../bot-contracts.mjs'

const temp = mkdtempSync(join(tmpdir(), 'desk-bot-repair-'))
process.on('exit', () => { try { rmSync(temp, { recursive: true, force: true }) } catch {} })
const repo = fileURLToPath(new URL('..', import.meta.url))
const repoUrl = name => new URL(`../${name}`, import.meta.url).href

const fingerprint = path => {
  const stat = statSync(path)
  return { size: stat.size, mtimeMs: stat.mtimeMs }
}

function fixture(t, now = Date.now) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec(result.error ? 'ROLLBACK' : 'COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const store = createBotHandoffs(db, transaction, now)
  const dir = mkdtempSync(join(temp, 'work-'))
  const cover = join(dir, 'cover-4x5.png')
  const video = join(dir, 'cut.mp4')
  writeFileSync(cover, 'cover-4x5')
  writeFileSync(video, 'video-bytes')
  const assets = [
    { role: 'cover', title: 'YouTube 封面', path: cover, fingerprint: fingerprint(cover) },
    { role: 'video', title: '成片', path: video, fingerprint: fingerprint(video) },
  ]
  const packet = { version: 1, work: { id: 'work', title: '封面与音量', series: '测试' }, assets }
  const create = (requestId) => store.create({ workId: 'work', botId: 'local-quality', botName: '检查 Bot', platform: 'youtube',
    instructions: '检查封面和音轨', packet, requestId })
  return { db, store, packet, cover, video, dir, create }
}

// 真机由 media-quality.mjs / media-repair.mjs 提供；这里只替换两个执行函数，避免依赖 ffmpeg。
function mockInspectQuality(packet) {
  return {
    type: 'media-quality', version: 1, summary: '封面比例不符，音轨偏低，字幕需人工核对。',
    checks: [
      { id: 'cover', label: '封面比例', status: 'failed', detail: '封面为 4:5，YouTube 封面需 16:9', assetIndex: 0 },
      { id: 'audio', label: '音轨电平', status: 'failed', detail: '平均音量 -31 dB，低于 -14 dB 目标', assetIndex: 1 },
      { id: 'captions', label: '字幕画面', status: 'unverified', detail: '需人工核对字幕' },
    ],
    issues: [
      { id: 'cover-ratio', message: '封面比例不符', severity: 'error', assetIndex: 0 },
      { id: 'loudness', message: '音轨过低', severity: 'error', assetIndex: 1 },
    ],
  }
}

function mockRunRepairs(packet, dir) {
  const output = join(dir, 'cover-16x9.png')
  writeFileSync(output, 'cover-16x9-repaired')
  return {
    type: 'media-repair', version: 1, summary: '已按 16:9 重新生成封面；音轨偏低需人工处理。',
    items: [
      { assetIndex: 0, kind: 'cover-ratio', status: 'fixed', detail: '裁切并缩放到 16:9，另存新文件', output: { path: output, ...fingerprint(output) }, verified: '复测输出 1920×1080 像素' },
      { assetIndex: 1, kind: 'audio-loudness', status: 'manual', detail: '音轨整体偏低，需人工重录或换轨' },
    ],
  }
}

const cleanReport = summary => ({ type: 'media-quality', version: 1, summary,
  checks: [{ id: 'cover', label: '封面比例', status: 'passed', detail: '封面为 16:9' }], issues: [] })

function completedQuality(store, create, report = mockInspectQuality(), requestId) {
  const job = create(requestId).handoff
  const run = store.startQuality(job.id)
  return { job, run, done: store.finishQuality(job.id, run.runToken, report).handoff }
}

test('quality without findings refuses to start a repair task', t => {
  const { store, create } = fixture(t)
  const clean = completedQuality(store, create, cleanReport('封面和音轨都符合要求。'))
  assert.equal(clean.done.status, 'done')
  const refused = store.createRepair(clean.job.id)
  assert.equal(refused.errorStatus, 409)
  assert.match(refused.error, /没有需要修复/)
  assert.equal(store.listAll().filter(row => row.botId === 'local-repair').length, 0)
})

test('quality, repair and re-check keep handoff lineage and rebuild the repaired packet', t => {
  const { store, create, dir, cover } = fixture(t)
  const first = completedQuality(store, create)
  const repaired = store.createRepair(first.job.id, 'repair-1')
  assert.equal(repaired.error, undefined)
  const repair = repaired.handoff
  assert.equal(repair.botId, 'local-repair')
  assert.equal(repair.botName, '修复 Bot')
  assert.equal(repair.status, 'queued')
  assert.equal(repair.packet.sourceHandoffId, first.job.id)
  assert.equal(repair.packet.sourceReport.type, 'media-quality')
  assert.equal(repair.packet.botProfile.resultType, 'media-repair')
  assert.equal(repair.packet.assets[0].path, cover)

  const run = store.startRepair(repair.id)
  const report = mockRunRepairs(repair.packet, dir)
  assert.equal(repairReport(report, repair.packet.assets).error, undefined)
  const finished = store.finishRepair(repair.id, run.runToken, report).handoff
  assert.equal(finished.status, 'done')
  assert.equal(finished.report.type, 'media-repair')
  assert.equal(finished.review, null)

  const recheck = store.createQualityFromRepair(repair.id, 'recheck-1')
  assert.equal(recheck.error, undefined)
  const next = recheck.handoff
  assert.equal(next.botId, 'local-quality')
  assert.equal(next.botName, '素材质检 Bot')
  assert.equal(next.status, 'queued')
  assert.equal(next.packet.sourceHandoffId, repair.id)
  assert.equal(next.packet.sourceRepairReport.type, 'media-repair')
  assert.equal(next.packet.sourceReport.type, 'media-quality')
  assert.equal(next.packet.assets[0].path, report.items[0].output.path)
  assert.deepEqual(next.packet.assets[0].fingerprint, fingerprint(report.items[0].output.path))
  assert.notDeepEqual(next.packet.assets[0].fingerprint, first.done.packet.assets[0].fingerprint)
  assert.deepEqual(next.packet.assets[1], first.done.packet.assets[1])
  assert.equal(next.packet.assets[1].path, first.done.packet.assets[1].path)

  // 同一 requestId 幂等，返回同一条再质检任务。
  assert.equal(store.createQualityFromRepair(repair.id, 'recheck-1').handoff.id, next.id)
  const rerun = store.startQuality(next.id)
  const passed = store.finishQuality(next.id, rerun.runToken, cleanReport('修复后的封面为 16:9，音轨已人工核对。')).handoff
  assert.equal(passed.status, 'done')
  assert.equal(store.review(next.id, 'accepted', '已核对修复后的封面。').handoff.review.decision, 'accepted')
  const listed = store.list('work').find(row => row.id === next.id)
  assert.equal(listed.botName, '素材质检 Bot')
  assert.equal(listed.report.summary, '修复后的封面为 16:9，音轨已人工核对。')
  assert.equal(listed.review.decision, 'accepted')
  const repairListed = store.list('work').find(row => row.id === repair.id)
  assert.equal(repairListed.botName, '修复 Bot')
  assert.equal(repairListed.report.type, 'media-repair')
})

test('repair requests are idempotent by requestId and refuse a second task for the same check', t => {
  const { store, create } = fixture(t)
  const first = completedQuality(store, create)
  const created = store.createRepair(first.job.id, 'repair-1').handoff
  assert.equal(store.createRepair(first.job.id, 'repair-1').handoff.id, created.id)
  assert.equal(store.createRepair(first.job.id, 'repair-1').error, undefined)
  assert.equal(store.createRepair(first.job.id, 'repair-2').errorStatus, 409)
  assert.match(store.createRepair(first.job.id, 'repair-2').error, /已有修复任务/)
  assert.equal(store.createRepair(first.job.id).errorStatus, 409)
  assert.equal(store.listAll().filter(row => row.botId === 'local-repair').length, 1)
  // 并发：同一任务只能被领取一次，旧 token 无法回填。
  const run = store.startRepair(created.id)
  assert.equal(store.startRepair(created.id).errorStatus, 409)
  assert.equal(store.finishRepair(created.id, 'wrong-token', mockRunRepairs(created.packet, temp)).errorStatus, 409)
  assert.equal(store.finishRepair(created.id, run.runToken).errorStatus, 400)
})

test('materials changed during a repair fail the task and block the re-check', t => {
  const { store, create } = fixture(t)
  const first = completedQuality(store, create)
  const repair = store.createRepair(first.job.id, 'repair-1').handoff
  const run = store.startRepair(repair.id)
  const failed = store.finishRepair(repair.id, run.runToken, undefined, '修复期间素材已变更，请重新发起').handoff
  assert.equal(failed.status, 'failed')
  assert.equal(failed.result, '修复期间素材已变更，请重新发起')
  assert.equal(failed.report, undefined)
  assert.equal(store.createQualityFromRepair(repair.id).errorStatus, 409)
  assert.equal(store.finishRepair(repair.id, run.runToken, mockRunRepairs(repair.packet, temp)).errorStatus, 409)
})

test('repair reports reject out-of-range assets, unknown keys and fixed items without output', t => {
  const assets = [{ role: 'cover' }, { role: 'video' }]
  const output = { path: join(temp, 'cover.png'), size: 12, mtimeMs: 1 }
  writeFileSync(output.path, 'cover')
  const base = { type: 'media-repair', version: 1, summary: '封面已修复，音轨需人工处理。',
    items: [{ assetIndex: 0, kind: 'cover-ratio', status: 'fixed', detail: '裁切到 16:9', output }] }
  assert.equal(repairReport(base, assets).error, undefined)
  assert.equal(repairReport({ ...base, items: [{ ...base.items[0], verified: true }] }, assets).error, undefined)
  // 无效输入由引擎交回空 items，仍须是合法报告。
  assert.equal(repairReport({ type: 'media-repair', version: 1, summary: '修复输入无效：素材缺少本地文件路径。', items: [] }, assets).error, undefined)
  assert.equal(repairReport({ ...base, items: [{ assetIndex: 1, kind: 'manual', status: 'manual', detail: '需人工换轨' }] }, assets).error, undefined)
  for (const changed of [
    { ...base, items: [{ ...base.items[0], assetIndex: 2 }] },
    { ...base, items: [{ ...base.items[0], assetIndex: -1 }] },
    { ...base, items: [{ ...base.items[0], assetIndex: 0.5 }] },
    { ...base, items: [{ ...base.items[0], script: 'run()' }] },
    { ...base, items: [{ ...base.items[0], kind: 'subtitle' }] },
    { ...base, items: [{ ...base.items[0], status: 'success' }] },
    { ...base, items: [{ ...base.items[0], detail: ' ' }] },
    { ...base, items: [{ ...base.items[0], detail: 'x'.repeat(601) }] },
    { ...base, items: [{ ...base.items[0], output: undefined }] },
    { ...base, items: [{ ...base.items[0], output: { ...output, path: 'relative/cover.png' } }] },
    { ...base, items: [{ ...base.items[0], output: { ...output, size: -1 } }] },
    { ...base, items: [{ ...base.items[0], output: { ...output, mtimeMs: Number.NaN } }] },
    { ...base, items: [{ ...base.items[0], output: { ...output, mode: 0o644 } }] },
    { ...base, items: [{ ...base.items[0], verified: 5 }] },
    { ...base, items: [{ ...base.items[0], verified: 'x'.repeat(601) }] },
    { ...base, items: [{ kind: 'manual', status: 'failed', detail: '修复输入无效' }] },
    { ...base, summary: '' },
    { ...base, summary: 'x'.repeat(601) },
    { ...base, version: 2 },
    { ...base, type: 'media-quality' },
    { ...base, issues: [] },
    { ...base, items: Array.from({ length: 65 }, () => base.items[0]) },
  ]) assert.equal(repairReport(changed, assets).errorStatus, 400, JSON.stringify(changed).slice(0, 120))
  assert.equal(repairReport(base, []).errorStatus, 400)
  assert.equal(repairReport({ ...base, summary: undefined }, assets).errorStatus, 400)
})

test('a finished repair is not awaiting review and cannot be accepted or rejected', t => {
  const { store, create, dir } = fixture(t)
  const first = completedQuality(store, create)
  assert.deepEqual(store.summary(), { activeCount: 0, awaitingReviewCount: 1 })
  const repair = store.createRepair(first.job.id, 'repair-1').handoff
  assert.deepEqual(store.summary(), { activeCount: 1, awaitingReviewCount: 1 })
  const run = store.startRepair(repair.id)
  const report = mockRunRepairs(repair.packet, dir)
  report.items.push({ assetIndex: 1, kind: 'audio-loudness', status: 'failed', detail: '音轨无法解码' })
  assert.equal(store.finishRepair(repair.id, run.runToken, report).handoff.status, 'done')
  // 修复完成既不计入待验收，也不允许走验收/退回。
  assert.deepEqual(store.summary(), { activeCount: 0, awaitingReviewCount: 1 })
  assert.equal(store.review(repair.id, 'accepted', '已确认').errorStatus, 409)
  assert.equal(store.review(repair.id, 'accepted', '已确认').error, '修复结果无需验收，请用修复结果重新质检。')
  assert.equal(store.review(repair.id, 'rejected', '音轨需人工重录').errorStatus, 409)
  assert.equal(store.get(repair.id).review, null)
  const recheck = store.createQualityFromRepair(repair.id, 'recheck-1').handoff
  assert.deepEqual(store.summary(), { activeCount: 1, awaitingReviewCount: 1 })
  const rerun = store.startQuality(recheck.id)
  store.finishQuality(recheck.id, rerun.runToken, cleanReport('修复后复检通过。'))
  assert.deepEqual(store.summary(), { activeCount: 0, awaitingReviewCount: 2 })
  assert.equal(store.review(recheck.id, 'accepted', '已核对修复后的封面。').handoff.review.decision, 'accepted')
  assert.deepEqual(store.summary(), { activeCount: 0, awaitingReviewCount: 1 })
})

test('local repair bot is a built-in and never shows up as an external registration', t => {
  const { store } = fixture(t)
  const bots = store.bots()
  const repair = bots.filter(bot => bot.id === 'local-repair')
  assert.equal(repair.length, 1)
  assert.equal(repair[0].name, '修复 Bot')
  assert.equal(repair[0].builtIn, true)
  assert.equal(repair[0].profile.resultType, 'media-repair')
  assert.deepEqual(Object.keys(repair[0].profile).sort(), Object.keys(store.profile('local-quality').profile).sort())
  const external = store.register('外部执行器')
  assert.equal(external.bots.filter(bot => bot.id === 'local-repair').length, 1)
  assert.deepEqual(external.bots.filter(bot => !bot.builtIn).map(bot => bot.name), ['外部执行器'])
  assert.equal(store.revoke('local-repair').errorStatus, 409)
  assert.equal(store.configure('local-repair', 0, { ...repairBotProfile, resultType: 'media-quality' }).errorStatus, 400)
  assert.equal(store.configure('local-repair', 0, repairBotProfile).error, undefined)
  assert.equal(store.profile('local-repair').profileRevision, 1)
})

// ---------------------------------------------------------------------------
// HTTP 路由：子进程加载真实 server.mjs，只把质检/修复引擎换成 mock。
// ---------------------------------------------------------------------------

const bootstrapSource = () => `import { mock } from 'node:test'
import { statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const url = name => ${JSON.stringify(new URL('..', import.meta.url).href)} + name
// The bootstrap lives in a temporary directory. Resolve Next from the same project as server.mjs.
mock.module(${JSON.stringify(import.meta.resolve('next'))}, { exports: { default: () => ({ prepare() {}, getRequestHandler() {}, close() {} }) } })
mock.module(url('scripts/prepare-release.mjs'), { exports: { ensureFrontend: app => app, frontendCache: process.env.CREATOR_DESK_WORKSPACE } })
mock.module(url('agent-models.mjs'), { exports: { agentPiAvailable: () => false, spawnBotPi: () => { throw new Error('Tests must not launch Bot Pi') }, listAgentModels: () => { throw new Error('测试不读取模型') }, spawnAgentPi: () => { throw new Error('测试不调用模型') } } })
mock.module(url('agent-runner.mjs'), { exports: {
  createAgentRunner: () => ({ activeTaskId: () => '', checkingReceipt: () => false, start() {}, stop() {}, schedule: () => { throw new Error('测试不执行发布任务') } }),
  cleanupTaskSpaces() { throw new Error('测试不执行发布任务') },
  handOffTaskSpace() { throw new Error('测试不执行发布任务') },
  readYoutubeBotAccount() { throw new Error('测试不读取频道') },
} })
for (const [name, factory] of [['sticker-sync.mjs', 'createStickerSync'], ['traffic-sync.mjs', 'createTrafficSync']]) {
  const actual = await import(url(name))
  mock.module(url(name), { exports: { [factory]: options => ({ ...actual[factory](options), start() {}, stop() {} }) } })
}
mock.module(url('media-quality.mjs'), { exports: { inspectQuality: async () => ({ type: 'media-quality', version: 1,
  summary: '修复后复检通过。', checks: [{ id: 'cover', label: '封面比例', status: 'passed', detail: '16:9' }], issues: [] }) } })
mock.module(url('media-repair.mjs'), { exports: {
  repairPlan: (packet, report) => ({ items: (report?.issues ?? []).map(item => ({ assetIndex: item.assetIndex, kind: 'cover-ratio' })) }),
  runRepairs: async (packet, report, { signal } = {}) => {
    await new Promise(resolve => setTimeout(resolve, 150))
    if (signal?.aborted) throw new Error('修复已取消')
    const index = packet.assets.findIndex(asset => asset.role === 'cover')
    if (index < 0) throw new Error('没有封面素材')
    if (process.env.DESK_REPAIR_TEST_MUTATE === '1') writeFileSync(packet.assets[index].path, 'changed-during-repair')
    const output = join(dirname(packet.assets[index].path), 'cover-16x9.png')
    writeFileSync(output, 'repaired-cover')
    const stat = statSync(output)
    return { type: 'media-repair', version: 1, summary: '已重新生成 16:9 封面。', items: [
      { assetIndex: index, kind: 'cover-ratio', status: 'fixed', detail: '裁切并缩放到 16:9',
        output: { path: output, size: stat.size, mtimeMs: stat.mtimeMs }, verified: '复测输出 1920×1080 像素' },
      { assetIndex: index, kind: 'manual', status: 'manual', detail: '字幕需人工核对' }] }
  },
} })
await import(url('server.mjs'))
`

test('repair and re-check routes repair one task at a time and stop on changed materials', { timeout: 60_000 }, async t => {
  const dir = mkdtempSync(join(temp, 'http-'))
  const database = join(dir, 'desk.sqlite')
  const bootstrap = join(dir, 'bootstrap.mjs')
  writeFileSync(bootstrap, bootstrapSource())
  const servers = []
  let diagnostics = ''
  let db
  t.after(async () => {
    for (const running of servers) {
      if (running.exitCode !== null || running.signalCode !== null) continue
      const exit = once(running, 'exit')
      running.kill()
      await exit
    }
    db?.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  async function start(mutate) {
    const child = spawn(process.execPath, ['--experimental-test-module-mocks', bootstrap], {
      cwd: repo, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DESK_REPAIR_TEST_MUTATE: mutate ? '1' : '',
        CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0',
        LOCALAPPDATA: dir, XDG_STATE_HOME: dir, CREATOR_DESK_CLOSE_SPACE: '0' },
    })
    servers.push(child)
    child.stderr.on('data', chunk => { diagnostics += chunk })
    const lines = createInterface({ input: child.stdout })
    const found = (async () => {
      for await (const line of lines) {
        const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
        if (match) return match[1]
      }
      throw new Error(`测试工作台已退出：${diagnostics}`)
    })()
    const timer = new Promise((_, reject) => setTimeout(() => reject(new Error(`测试工作台未启动：${diagnostics}`)), 30_000).unref())
    return Promise.race([found, timer])
  }
  const post = async (origin, path, body, code = 200) => {
    const res = await fetch(origin + path, { method: 'POST', signal: AbortSignal.timeout(20_000),
      headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const data = await res.json()
    assert.equal(res.status, code, `${path}: ${JSON.stringify(data)}`)
    return data
  }
  const stop = async child => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exit = once(child, 'exit')
    child.kill()
    await exit
  }

  let origin = await start(false)
  db = new DatabaseSync(database)
  db.exec('PRAGMA busy_timeout = 5000')
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec(result.error ? 'ROLLBACK' : 'COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const store = createBotHandoffs(db, transaction)
  const findings = { type: 'media-quality', version: 1, summary: '封面比例不符。',
    checks: [{ id: 'cover', label: '封面比例', status: 'failed', detail: '4:5' }],
    issues: [{ id: 'ratio', message: '封面比例不符', severity: 'error', assetIndex: 0 }] }
  const clean = { type: 'media-quality', version: 1, summary: '没有问题。',
    checks: [{ id: 'cover', label: '封面比例', status: 'passed', detail: '16:9' }], issues: [] }
  let counter = 0
  const quality = (report = findings) => {
    counter++
    const cover = join(dir, `cover-${counter}.png`)
    const video = join(dir, `cut-${counter}.mp4`)
    writeFileSync(cover, `cover-${counter}`)
    writeFileSync(video, `video-${counter}`)
    const packet = { version: 1, work: { id: 'work', title: '封面修复', series: '验证' }, assets: [
      { role: 'cover', title: '封面', path: cover, fingerprint: fingerprint(cover) },
      { role: 'video', title: '成片', path: video, fingerprint: fingerprint(video) },
    ] }
    const job = store.create({ workId: 'work', botId: 'local-quality', platform: 'youtube', instructions: '检查封面', packet }).handoff
    const run = store.startQuality(job.id)
    return { job, done: store.finishQuality(job.id, run.runToken, report).handoff }
  }

  const first = quality()
  const repaired = (await post(origin, '/api/agent/handoffs/repair', { id: first.job.id, requestId: 'http-repair-1' })).handoff
  assert.equal(repaired.status, 'done')
  assert.equal(repaired.botName, '修复 Bot')
  assert.equal(repaired.report.type, 'media-repair')
  assert.equal((await post(origin, '/api/agent/handoffs/repair', { id: first.job.id, requestId: 'http-repair-1' })).handoff.id, repaired.id)
  assert.match((await post(origin, '/api/agent/handoffs/repair', { id: first.job.id, requestId: 'http-repair-2' }, 409)).error, /已有修复任务/)
  assert.equal((await post(origin, '/api/agent/handoffs/repair', { id: quality(clean).job.id }, 409)).error, '本次质检没有需要修复的问题，请直接人工验收。')
  // 修复结果不走验收，只提示用修复结果重新质检。
  assert.equal((await post(origin, '/api/agent/handoffs/update',
    { action: 'review', id: repaired.id, decision: 'accepted', note: '已确认' }, 409)).error, '修复结果无需验收，请用修复结果重新质检。')

  const recheck = (await post(origin, '/api/agent/handoffs/quality-from-repair', { id: repaired.id })).handoff
  assert.equal(recheck.status, 'done')
  assert.equal(recheck.botId, 'local-quality')
  assert.equal(recheck.packet.assets[0].path, repaired.report.items[0].output.path)
  assert.deepEqual(recheck.packet.assets[0].fingerprint, fingerprint(recheck.packet.assets[0].path))
  assert.deepEqual(recheck.packet.assets[1], first.done.packet.assets[1])
  assert.equal(recheck.report.summary, '修复后复检通过。')

  const [left, right] = [quality(), quality()]
  const concurrent = await Promise.all([
    fetch(origin + '/api/agent/handoffs/repair', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ id: left.job.id }) }),
    fetch(origin + '/api/agent/handoffs/repair', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ id: right.job.id }) }),
  ])
  assert.deepEqual(concurrent.map(res => res.status).sort(), [200, 409])
  assert.equal((await (await fetch(origin + '/api/service')).json()).activeTasks, 0)

  await stop(servers[0])
  origin = await start(true)
  const changed = quality()
  const failed = (await post(origin, '/api/agent/handoffs/repair', { id: changed.job.id })).handoff
  assert.equal(failed.status, 'failed')
  assert.equal(failed.result, '修复期间素材已变更，请重新发起')
  assert.equal(failed.report, undefined)
  assert.equal((await post(origin, '/api/agent/handoffs/quality-from-repair', { id: failed.id }, 409)).error, '请先完成修复任务并交回修复报告。')
})
