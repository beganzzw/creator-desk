import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createTrafficSync } from '../traffic-sync.mjs'

const hour = 3_600_000
const startTime = Date.parse('2026-06-01T08:00:00+08:00')
function work(id, platform, extra = {}) {
  return { id, title: id, channels: { [platform]: { status: 'published', account: 'fixture', publishedAt: '2026-06-01 08:00', ...extra } } }
}
function album(id, extra = {}) {
  return work(id, 'stickers', { status: 'listed', ...extra })
}
function albumRow(title, downloads = 56) {
  return { title, metrics: { 累计下载: downloads, 累计发送: 0 } }
}
const allWorks = { action: 'start', scope: 'all', mode: 'works' }
function assertMediaOnly(state) {
  for (const field of ['eligible', 'cadence', 'schedule', 'accounts']) {
    assert.ok(!state[field].some(item => item.platform === 'stickers'), field)
  }
  for (const field of ['task', 'waitingTask', 'login']) assert.notEqual(state[field]?.platform, 'stickers', field)
  for (const field of ['batch', 'waitingBatch', 'lastAutomaticBatch']) {
    for (const entry of state[field]?.entries ?? []) assert.notEqual(entry.platform, 'stickers', field)
  }
}
function row(id, title, extra = {}) {
  return { id, title, metrics: { 观看数: 12, 收藏数: null }, units: { 观看数: '次', 收藏数: '次' }, ...extra }
}
function fixture(t, works, savedState, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-traffic-test-'))
  const data = { works, snapshots: [] }, connections = [], jobs = []
  const supplementalJobs = []
  const pending = new Map()
  let time = startTime
  function connect(allowStartup = options.allowStartup) {
    const db = new DatabaseSync(join(dir, 'test.sqlite'))
    const service = createTrafficSync({ db, allowStartup, now: () => time, catalog: () => ({ data }), accountBinding: options.accountBinding,
      registry: options.registry, refreshComments: options.refreshComments, probe(job) {
      if (job.mode === 'followers' && !options.holdFollowers) {
        supplementalJobs.push(job)
        return Promise.resolve({ status: 'ok', platform: job.platform, account: job.account, rows: [], complete: true,
          follower: { account: job.account, total: 0, capturedAt: new Date(time).toISOString(), source: 'fixture account dashboard' } })
      }
      jobs.push(job)
      return new Promise(resolve => pending.set(job, resolve))
    } })
    connections.push({ db, service })
    return service
  }
  t.after(() => {
    for (const { db, service } of connections) { service.stop(); db.close() }
    rmSync(dir, { recursive: true, force: true })
  })
  const service = connect()
  if (savedState) connections[0].db.prepare('INSERT INTO traffic_state(id, payload) VALUES(1, ?)').run(JSON.stringify(savedState))
  async function reply(value, job = jobs.at(-1)) {
    assert.ok(pending.has(job), 'a reader must be waiting for this reply')
    pending.get(job)(value)
    pending.delete(job)
    await setImmediate()
  }
  return { service, connect, db: connections[0].db, jobs, supplementalJobs, data, reply, advance(hours) { time += hours * hour },
    start(platform, body = {}) { return service.request({ action: 'start', mode: 'works', platform, account: 'fixture', ...body }) },
    startAll(mode) { return service.request({ action: 'start', scope: 'all', mode }) },
    tick() { service.request({ action: 'start' }, true) },
    async ok(rows, extra = {}) {
      const { platform, account } = jobs.at(-1)
      await reply({ status: 'ok', platform, account, rows, complete: true, ...extra })
    },
  }
}

const boundAccount = (extra = {}) => ({ version: 1, id: 'binding-fixture', platform: 'xhs', account: 'fixture',
  profileId: 'profile-fixture', profileName: 'Fixture Profile', nativeType: 'xhs.user', nativeId: 'a'.repeat(24),
  displayName: '旧昵称', verifiedAt: '2026-06-01 08:00:00', revision: 1, ...extra })

// Only in-memory Page/SDK fixtures are installed. No Ego process or network request runs.
function readerFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'traffic-bound-reader-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const calls = [], results = [], spaces = new Map()
  let plan, sequence = 0
  t.mock.method(console, 'log', line => {
    assert.ok(line.startsWith('TRAFFIC_PLATFORM_JSON='))
    results.push(JSON.parse(line.slice('TRAFFIC_PLATFORM_JSON='.length)))
  })
  function page(label) {
    let location
    return { label,
      async goto(url) { calls.push(['goto',label,url]); location = new URL(url) },
      async close() { calls.push(['close',label]); if (plan.closeError) throw plan.closeError },
      async evaluate(fn, arg) {
        calls.push(['evaluate',label,fn.name])
        if (fn.name === 'identityView' && plan.identityError) return { error: plan.identityError }
        if (fn.name === 'creatorList') return plan.listError ? { error: plan.listError } : {
          items: plan.items ?? [], total: (plan.items ?? []).length, kind: 'scroll', ended: true,
        }
        const nativeId = label === 'p2' ? plan.finalId ?? plan.nativeId : fn.name === 'readApi' ? plan.readerId ?? plan.nativeId : plan.nativeId
        const fetch = async path => {
          assert.ok(!String(path).startsWith('http') || String(path).startsWith('https://api.bilibili.com/'))
          const user = { userId: nativeId, userName: plan.name, uid: nativeId, nickname: plan.name, follower_count: 0 }
          const data = String(path).endsWith('overall_new') ? { thirty: { fans_count: 0, fans_list: [] } } : user
          return { ok: true, status: 200, json: async () => ({ code: 0, status_code: 0, user, data }) }
        }
        return structuredClone(await runInNewContext(`(${fn})(arg)`, {
          arg, location, URL, AbortSignal, fetch, document: { querySelectorAll: () => [], body: { innerText: '' } },
        }))
      },
    }
  }
  function install(key, value) {
    const original = globalThis[key]
    globalThis[key] = value
    t.after(() => { if (original === undefined) delete globalThis[key]; else globalThis[key] = original })
  }
  install('profiles', async () => {
    calls.push(['profiles'])
    if (plan.profilesError) throw plan.profilesError
    return plan.profiles ?? [{ id: 'profile-fixture', name: 'Renamed Profile', isDefault: false }]
  })
  install('listTaskSpaces', async () => {
    calls.push(['listTaskSpaces'])
    if (plan.spacesError) throw plan.spacesError
    if (plan.spacesMissing) return []
    return [...spaces.values()].map(s => ({ id: s.spaceId, name: s.name, ownership: s.ownership,
      profileId: plan.actualProfileId ?? s.profileId }))
  })
  install('taskSpace', async (name, options) => {
    calls.push(['taskSpace',name,options])
    const p1 = page('p1')
    const space = { spaceId: spaces.size + 10, name, profileId: options?.profileId ?? 'default', ownership: 'agent',
      page(label) { assert.equal(label,'p1'); return p1 },
      async pages() { return plan.pageMissing ? [] : [p1] },
      async newPage() { calls.push(['newPage',space.spaceId]); return page('p2') },
      async handOff() { calls.push(['handOff',space.spaceId]); space.ownership = 'agentDelegatedToUser' },
      async finish(options) { calls.push(['finish',space.spaceId,options]) },
    }
    spaces.set(space.spaceId,space)
    return space
  })
  install('takeOverTaskSpace', async id => {
    calls.push(['takeOverTaskSpace',id])
    const space = spaces.get(id)
    space.ownership = 'agent'
    if (plan.takeoverProfileId) space.profileId = plan.takeoverProfileId
    return space
  })
  return { calls, spaces, async run(job = {}, options = {}) {
    plan = { name: '实际新昵称', nativeId: 'a'.repeat(24), ...options }
    const file = join(dir, `job-${++sequence}.json`)
    writeFileSync(file, JSON.stringify({ platform: 'xhs', mode: 'account', account: 'fixture', interactive: false,
      works: [], accountBinding: boundAccount(), ...job }), { mode: 0o600 })
    const script = new URL('../scripts/traffic-platform.mjs', import.meta.url)
    script.searchParams.set('job',file)
    await import(script.href)
    return results.at(-1)
  } }
}

test('verified receipt rename resolves by native identity and preserves canonical refs and historical observations', async t => {
  const binding = boundAccount({account:'A'}), identity = {nativeType:binding.nativeType,nativeId:binding.nativeId,profileId:binding.profileId}
  let current = null
  const lookups = []
  const post = work('renamed','xhs',{account:'A',platformWorkId:'native'})
  const f = fixture(t,[post],undefined,{accountBinding(platform,name,observed) {
    lookups.push({platform,name,observed})
    return current && (name==='A' || observed?.nativeId===binding.nativeId) ? current : null
  }})
  f.start('xhs',{account:'A'})
  await f.ok([row('native','renamed')],{accountId:binding.nativeId})
  f.advance(1)
  Object.assign(post.channels.xhs,{account:'新昵称 B',configuredAccount:'A',accountIdentity:identity})
  current = binding
  assert.equal(f.service.mergeSnapshots(f.data).length,1,'renaming a verified receipt does not hide the old local snapshot before a new read')
  const started = f.start('xhs',{account:'新昵称 B'})
  assert.equal(started.task.account,'A'); assert.equal(started.task.sourceAccount,'新昵称 B')
  assert.equal(f.jobs.at(-1).accountBinding.profileId,binding.profileId)
  assert.ok(lookups.some(call=>call.name==='新昵称 B' && JSON.stringify(call.observed)===JSON.stringify(identity)))
  const ref = JSON.parse(f.db.prepare('SELECT payload FROM traffic_state').get().payload).task.targets[0]
  assert.equal(ref.account,'A'); assert.equal(ref.sourceAccount,'新昵称 B'); assert.deepEqual(ref.accountIdentity,identity)
  await f.ok([row('native','renamed',{metrics:{观看数:0,收藏数:null},metricGroups:[{
    source:'详情',window:'累计',metrics:{完播率:0},units:{完播率:'%'},
  }]})],{accountId:binding.nativeId,observedAccount:'新昵称 B'})
  const state = f.service.state(), snapshots = f.service.mergeSnapshots(f.data)
  assert.equal(state.task.report.matched,1); assert.equal(snapshots.length,2)
  assert.deepEqual(snapshots.map(s=>s.account),['A','A'])
  assert.equal(snapshots[0].sourceAccount,'新昵称 B'); assert.equal(snapshots[0].observedAccount,'新昵称 B')
  assert.deepEqual(snapshots[0].units,{观看数:'次',收藏数:'次'})
  assert.deepEqual(snapshots[0].metricGroups[0].metrics,{完播率:0})
})

test('alias A merged into B plans canonical tasks, matches old refs, retains skips and archives both account histories', async t => {
  const binding = boundAccount({account:'B'})
  let merged = false
  const f = fixture(t,[work('old','xhs',{account:'A',platformWorkId:'native'}),work('skipped','xhs',{account:'A',platformWorkId:'missing'})],undefined,{
    accountBinding(platform,name) {return merged && ['A','B'].includes(name) ? binding : null},
  })
  f.start('xhs',{account:'A',workIds:['old']})
  await f.ok([row('native','old')],{accountId:binding.nativeId})
  f.data.works.push(work('inferred','xhs',{account:'',platformWorkId:'discovered'}))
  merged = true; f.advance(1)
  const {batch} = f.startAll('works')
  const active = batch.entries.filter(e=>e.status==='running' || e.status==='queued')
  assert.deepEqual(active.map(e=>[e.account,e.sourceAccount]),[['B','A']])
  assert.equal(f.jobs.at(-1).account,'B'); assert.equal(f.jobs.at(-1).accountBinding.account,'B')
  await f.ok([row('native','old',{metrics:{观看数:0,收藏数:null}}),row('discovered','inferred')],{
    accountId:binding.nativeId,skipped:[{workId:'skipped',reason:'work_not_found'}],
  })
  assert.equal(f.service.state().task.report.matched,2)
  assert.deepEqual(f.service.state().task.report.skipped,[{workId:'skipped',reason:'work_not_found'}])
  assert.deepEqual(f.service.mergeSnapshots(f.data).map(s=>s.account),['B','B','A'])
  assert.equal(f.service.state().schedule.find(s=>s.workId==='old').lastAttemptAt,'2026-06-01 09:00:00.000')
  f.advance(1)
  const scan = f.start('xhs',{mode:'account',account:'A'})
  assert.equal(scan.task.account,'B')
  await f.ok([row('native','old')],{accountId:binding.nativeId})
  assert.equal(f.service.state().accounts.find(a=>a.account==='B').items[0].workId,'old')
})

test('verified identity cannot turn another real configured account into an alias', async t => {
  const owner = boundAccount({account:'Canonical A'}), other = boundAccount({account:'Other C',nativeId:'b'.repeat(24),profileId:'profile-other'})
  const identity = {nativeType:owner.nativeType,nativeId:owner.nativeId,profileId:owner.profileId}
  const f = fixture(t,[work('post','xhs',{account:'新昵称 B',configuredAccount:'Other C',accountIdentity:identity})],undefined,{
    accountBinding(platform,name,observed) {return observed?.nativeId===owner.nativeId || name==='Canonical A' ? owner : name==='Other C' ? other : null},
  })
  assert.equal(f.start('xhs',{account:'新昵称 B'}).errorStatus,400)
  assert.equal(f.jobs.length,0)
})

test('new tasks freeze bindings before queued work, retry, login resume and restart', async t => {
  const original = boundAccount(), snapshot = structuredClone(original), lookups = []
  let current = original
  const f = fixture(t, [work('A','xhs',{ account: 'A' }), work('B','xhs',{ account: 'B' })], undefined, {
    accountBinding(platform, account) { lookups.push([platform,account]); return { ...current, platform, account } },
  })
  const { batch } = f.startAll('works')
  const boundEntries = batch.entries.filter(e => ['A','B'].includes(e.account))
  assert.deepEqual(boundEntries.map(e => e.accountBinding.profileId), ['profile-fixture','profile-fixture'])
  const lookupsAtCreation = structuredClone(lookups)
  current.profileId = 'replacement-profile'; current.revision = 2
  await f.reply({ status: 'error', reason: 'browser_timeout' })
  assert.equal(f.jobs[1].accountBinding.profileId,snapshot.profileId)
  await f.reply({ status: 'error', reason: 'profile_unavailable' })
  assert.equal(f.jobs[2].accountBinding.profileId,snapshot.profileId, 'queued entry was already pinned')
  await f.reply({ status: 'awaiting_login', taskSpaceId: 88, pageLabel: 'p1' })
  const svc = f.connect(), waiting = svc.state().batch.entries.find(e => e.status === 'awaiting_login')
  current = null
  svc.request({ action: 'resume', taskId: waiting.id })
  assert.equal(f.jobs.at(-1).taskSpaceId,88)
  assert.deepEqual(f.jobs.at(-1).accountBinding,{ ...snapshot, account: 'B' })
  await f.reply({ status: 'error', reason: 'account_mismatch' })
  svc.request({ action: 'retry', batchId: batch.id, taskId: boundEntries[0].id })
  assert.deepEqual(f.jobs.at(-1).accountBinding,{ ...snapshot, account: 'A' })
  assert.deepEqual(lookups,lookupsAtCreation)
  await f.reply({ status: 'ok', platform: 'xhs', account: 'A', accountId: snapshot.nativeId,
    observedAccount: '改名后的真实账号', rows: [], complete: true })
  assert.equal(svc.state().batch.entries.find(e => e.account === 'A').observedAccount,'改名后的真实账号')
})

test('persisted legacy tasks never acquire a newly available binding on resume, lease replay or retry', async t => {
  let lookups = 0, available = null
  const f = fixture(t,[work('post','xhs')],undefined,{ accountBinding() { lookups++; return available } })
  const { batch, task } = f.startAll('works')
  await f.reply({ status: 'awaiting_login', taskSpaceId: 42, pageLabel: 'p1' })
  const saved = JSON.parse(f.db.prepare('SELECT payload FROM traffic_state WHERE id=1').get().payload)
  for (const entry of saved.batch.entries) delete entry.accountBinding
  f.db.prepare('UPDATE traffic_state SET payload=?').run(JSON.stringify(saved))
  available = boundAccount({ profileId:'newly-bound-profile' })
  const before = lookups
  const svc = f.connect()
  svc.request({ action: 'resume', taskId: task.id })
  assert.equal(Object.hasOwn(f.jobs.at(-1),'accountBinding'),false)
  f.advance(1)
  const restarted = f.connect()
  restarted.start()
  assert.deepEqual([f.jobs.at(-1).taskSpaceId, f.jobs.at(-1).pageLabel], [42,'p1'])
  assert.equal(Object.hasOwn(f.jobs.at(-1),'accountBinding'),false)
  await f.reply({ status: 'error', reason: 'browser_error' })
  restarted.request({ action: 'retry', batchId: batch.id, taskId: task.id })
  assert.equal(Object.hasOwn(f.jobs.at(-1),'accountBinding'),false)
  assert.equal(lookups,before)
  await f.ok([])
  // Retire the superseded claim before fixture teardown.
  await f.reply({ status: 'error', reason: 'browser_error' },f.jobs[1])
})

test('bound tasks reject a different native ID before any work or follower data is stored', async t => {
  const binding = boundAccount()
  const f = fixture(t,[work('post','xhs',{ platformWorkId: 'native' })],undefined,{ accountBinding: () => binding })
  for (const accountId of [undefined,'b'.repeat(24)]) {
    f.start('xhs')
    await f.ok([row('native','post',{ metrics: { 观看数: 0 } })],{ accountId })
    assert.equal(f.service.state().task.lastFailure.reason,'account_mismatch')
    assert.equal(f.service.state().task.attempts,1)
    assert.deepEqual(f.service.mergeSnapshots(f.data),[])
  }
  for (const reason of ['profile_unavailable','profile_mismatch','profile_unverified','space_unavailable','account_mismatch']) {
    f.start('xhs')
    await f.reply({ status: 'error',reason,platform:'xhs',account:'fixture',
      follower:{account:'fixture',accountId:binding.nativeId,total:0,source:'fixture',capturedAt:new Date(startTime).toISOString()} })
    assert.equal(f.service.state().task.lastFailure.reason,reason)
    assert.equal(f.service.state().task.attempts,1)
    assert.deepEqual(f.service.followerSnapshots(),[])
  }
  f.start('xhs')
  await f.ok([row('native','post',{metrics:{观看数:0,收藏数:null}})],{accountId:binding.nativeId})
  assert.deepEqual(f.service.mergeSnapshots(f.data)[0].metrics,{观看数:0,收藏数:null})
})

test('bound reader routes the exact Profile, accepts a renamed native identity and verifies on a temporary Page', async t => {
  const f = readerFixture(t)
  const r = await f.run({ collectFollowers: true, sourceAccount:'原 alias' },{ items: [{ id:'c'.repeat(24),title:'一条笔记',values:['0','—','0','0','0'] }] })
  assert.equal(r.sourceAccount,'原 alias')
  assert.equal(r.status,'ok'); assert.equal(r.account,'fixture'); assert.equal(r.observedAccount,'实际新昵称')
  assert.equal(r.accountId,boundAccount().nativeId)
  assert.deepEqual(r.accountBinding,boundAccount())
  assert.deepEqual(f.calls.find(c => c[0] === 'taskSpace')[2],{profileId:'profile-fixture'})
  assert.deepEqual(r.rows[0].metrics,{观看数:0,评论数:null,点赞数:0,收藏数:0,分享数:0})
  assert.equal(r.follower.account,'fixture'); assert.equal(r.follower.observedAccount,'实际新昵称'); assert.equal(r.follower.total,0)
  assert.deepEqual(f.calls.filter(c => c[0] === 'evaluate' && c[2] === 'identityView').map(c=>c[1]),['p1','p2'])
  assert.equal(f.calls.filter(c=>c[0]==='newPage').length,1)
  assert.deepEqual(f.calls.filter(c=>c[0]==='close'),[['close','p2']])
  assert.equal(f.calls.at(-1)[0],'finish')
  const empty = await f.run()
  assert.deepEqual([empty.status,empty.complete,empty.rows.length],['ok',true,0])
  const followers = await f.run({mode:'followers'})
  assert.equal(followers.follower.total,0)
  assert.deepEqual(followers.rows,[])
  const works = await f.run({mode:'works',works:[{workId:'missing',id:'c'.repeat(24),title:'一条笔记'}]})
  assert.equal(works.status,'ok'); assert.equal(works.complete,true)
  assert.deepEqual(works.skipped,[{workId:'missing',reason:'work_not_found'}])
})

test('bound reader refuses unavailable or mismatched Profiles before touching any Page', async t => {
  const f = readerFixture(t)
  for (const [options,reason] of [[{profiles:[]},'profile_unavailable'],[{profilesError:Error('private path')},'profile_unavailable'],
    [{actualProfileId:'default'},'profile_mismatch'],[{actualProfileId:''},'profile_unverified'],
    [{spacesMissing:true},'space_unavailable'],[{spacesError:Error('private path')},'profile_unverified']]) {
    const before = f.calls.length
    assert.deepEqual(await f.run({},options),{status:'error',reason})
    const calls = f.calls.slice(before)
    assert.equal(calls.some(c=>['goto','evaluate','newPage','finish','takeOverTaskSpace'].includes(c[0])),false)
    if (reason==='profile_unavailable') assert.equal(calls.some(c=>c[0]==='taskSpace'),false)
  }
})

test('bound reader checks native type and ID before collection and rejects switches afterwards', async t => {
  const f = readerFixture(t)
  for (const [job,options] of [[{}, {nativeId:'b'.repeat(24)}],[{accountBinding:boundAccount({nativeType:'douyin.uid'})},{}]]) {
    const before = f.calls.length
    assert.deepEqual(await f.run(job,options),{status:'error',reason:'account_mismatch'})
    assert.equal(f.calls.slice(before).some(c=>c[2]==='creatorList'),false)
  }
  for (const options of [{readerId:'b'.repeat(24)},{finalId:'b'.repeat(24)}]) {
    const before = f.calls.length
    assert.deepEqual(await f.run({collectFollowers:true},options),{status:'error',reason:'account_mismatch'})
    if (options.finalId) assert.deepEqual(f.calls.slice(before).filter(c=>c[0]==='close'),[['close','p2']])
  }
  const partial = await f.run({collectFollowers:true},{listError:'list_unverified'})
  assert.equal(partial.reason,'list_unverified'); assert.equal(partial.follower.total,0)
  assert.equal(partial.follower.account,'fixture'); assert.equal(partial.accountId,boundAccount().nativeId)
  assert.deepEqual(await f.run({collectFollowers:true},{listError:'list_unverified',finalId:'b'.repeat(24)}),{status:'error',reason:'account_mismatch'})
  assert.deepEqual(await f.run({}, { finalId:'b'.repeat(24),closeError:Error('Timeout closing private identity Page') }),
    {status:'error',reason:'account_mismatch'},'identity mismatch keeps its business reason if auxiliary cleanup also fails')
})

test('bound reader resumes the original delegated space, rechecks its Profile and keeps login/cancel handoff semantics', async t => {
  const f = readerFixture(t)
  const waiting = await f.run({interactive:true},{identityError:'login_required'})
  assert.deepEqual(waiting,{status:'awaiting_login',taskSpaceId:10,pageLabel:'p1'})
  assert.equal(f.calls.some(c=>c[0]==='finish'),false)
  const job = {interactive:true,taskSpaceId:10,pageLabel:'p1'}
  let before = f.calls.length
  assert.deepEqual(await f.run(job,{actualProfileId:'another'}),{status:'error',reason:'profile_mismatch'})
  assert.equal(f.calls.slice(before).some(c=>['takeOverTaskSpace','taskSpace','goto','finish'].includes(c[0])),false)
  before = f.calls.length
  assert.equal((await f.run(job)).status,'ok')
  assert.deepEqual(f.calls.slice(before).filter(c=>c[0]==='takeOverTaskSpace'),[['takeOverTaskSpace',10]])
  assert.equal(f.calls.slice(before).some(c=>c[0]==='taskSpace'),false)
  // A Profile change between metadata inspection and takeover is also rejected.
  const second = await f.run({interactive:true},{identityError:'login_required'})
  before = f.calls.length
  assert.deepEqual(await f.run({interactive:true,taskSpaceId:second.taskSpaceId,pageLabel:'p1'},
    {takeoverProfileId:'another'}),{status:'error',reason:'profile_mismatch'})
  assert.equal(f.calls.slice(before).some(c=>['goto','finish'].includes(c[0])),false)
})

test('unbound reader never calls Profile APIs or creates an identity Page', async t => {
  const f = readerFixture(t)
  const r = await f.run({accountBinding:null},{name:'fixture'})
  assert.equal(r.status,'ok')
  assert.equal(f.calls.some(c=>['profiles','listTaskSpaces','newPage'].includes(c[0])),false)
  assert.equal(f.calls.find(c=>c[0]==='taskSpace')[2],undefined)
})

test('account partial pages and failed identity checks preserve the latest full inventory and original metrics', async t => {
  const f = fixture(t, [work('registered', 'xhs', { platformWorkId: 'native' })])
  const scan = () => f.start('xhs', { mode: 'account' })
  const saved = () => f.service.state().accounts[0]
  scan()
  await f.ok([row('native', '平台标题', { approximateMetrics: ['观看数'] }), row('outside', '平台独有')], { accountId: 'A' })
  assert.deepEqual(saved().items.map(i => i.workId), ['registered', null])
  assert.equal(saved().history[0].workCount, 2)
  assert.deepEqual(saved().metrics, { 作品合计观看数: 24 })
  assert.deepEqual(saved().history[0].metrics, saved().metrics)
  assert.deepEqual(saved().history[0].units, { 作品合计观看数: '次' })
  assert.deepEqual(saved().history[0].approximateMetrics, ['作品合计观看数'])
  f.advance(1)
  scan()
  await f.ok([row('outside', '平台独有')], { accountId: 'A', complete: false })
  assert.equal(saved().items.length, 2)
  assert.equal(saved().partial.items.length, 1)
  assert.equal(saved().partial.metrics, undefined)
  assert.deepEqual(saved().metrics, { 作品合计观看数: 24 })
  for (const identity of [{ account: 'different' }, { accountId: 'B' }, {}]) {
    scan()
    await f.ok([], identity)
    assert.equal(f.service.state().status, 'failed')
    assert.equal(saved().items.length, 2)
  }
  const [snap] = f.service.mergeSnapshots(f.data)
  assert.deepEqual(snap.metrics, { 观看数: 12, 收藏数: null })
  assert.equal(snap.units['观看数'], '次')
  assert.equal(snap.capturedAt, '2026-06-01 08:00:00.000')
  scan()
  await f.ok([row('1', 'a'), row('2', 'b', { units: { 观看数: '人' } })], { accountId: 'A' })
  assert.equal(saved().metrics, undefined)
  scan()
  await f.ok([], { accountId: 'A' })
  assert.equal(saved().history[0].metrics, undefined)
  scan()
  await f.ok([row('1', 'a')], { accountId: 'A', metrics: { 账号观看人数: 8 }, units: { 账号观看人数: '人' } })
  assert.deepEqual(saved().history[0].metrics, { 账号观看人数: 8 })
})

test('daily changes backfill independent series, keep native net and never roll back on replay', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const point = { platform: 'xhs', account: 'fixture', date: '2026-03-01', source: 'chart', capturedAt: '2026-05-31T16:00:00.000Z' }
  const sync = async (followerChanges, extra = {}) => {
    f.start('xhs')
    await f.ok([], { accountId: 'A', followerChanges, ...extra })
    return f.service.state().task.report
  }
  const current = { ...point, date: '2026-06-01', gained: 0, lost: 3, net: null }
  assert.equal((await sync([{ ...point, gained: 6 }, current])).followerChanges, 2)
  assert.deepEqual(f.service.followerChanges(), [current, { ...point, gained: 6, lost: null, net: null }])
  assert.deepEqual(f.service.followerSnapshots(), [])
  const newer = { ...point, source: 'correction', capturedAt: '2026-06-01T00:05:00+08:00', gained: 2, lost: null }
  assert.equal((await sync([newer, { ...point, gained: 9, net: -8 }])).followerChanges, 1)
  assert.equal((await sync([{ ...newer, gained: 12 }, { ...point, gained: 7 }])).followerChanges, 0)
  await sync([{ ...point, capturedAt: '2026-05-31T15:00:00Z', lost: 0, net: 55 }])
  const expected = [current, { ...newer, capturedAt: '2026-05-31T16:05:00.000Z', lost: 0, net: -8 }]
  assert.deepEqual(f.connect().followerChanges(), expected)
  const follower = { account: 'fixture', accountId: 'A', total: 15, capturedAt: point.capturedAt, source: 'total' }
  await sync([{ ...point, gained: 1, date: '2026-02-30' }, { ...point, gained: 1, date: '2026-06-02' },
    { ...point, lost: 5, account: 'other' }, { ...point, lost: 5, platform: 'douyin' },
    { ...point, date: '2026-04-01', gained: -2, lost: '0', net: 1.5 },
    { ...point, date: '2026-04-02', gained: 1, capturedAt: '2026-05-31' }], { follower })
  assert.deepEqual(f.service.followerChanges(), expected)
  assert.deepEqual(f.service.followerSnapshots().map(p => p.total), [15])
  await sync([{ ...point, date: '2026-04-03', net: 0 }], { follower: { ...follower, total: -1 } })
  assert.equal(f.service.followerChanges()[1].net, 0)
  assert.deepEqual(f.service.followerSnapshots().map(p => p.total), [15])
})

test('changes survive work list failures but reject changed identities and foreign rows', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const point = { platform: 'xhs', account: 'fixture', date: '2026-06-01', source: 'chart', capturedAt: new Date(startTime).toISOString(), gained: 1 }
  const failure = { status: 'error', reason: 'list_unverified', platform: 'xhs', account: 'fixture', accountId: 'A' }
  f.start('xhs')
  await f.reply({ ...failure, followerChanges: [point] })
  const other = { ...point, date: '2026-05-31' }
  for (const extra of [{ accountId: 'B' }, { reason: 'account_changed' }, { account: 'other' }]) {
    f.start('xhs')
    await f.reply({ ...failure, ...extra, followerChanges: [other] })
  }
  f.start('xhs')
  await f.ok([], { accountId: 'A', followerChanges: [{ ...other, account: 'other' }, { ...other, platform: 'douyin' }] })
  assert.deepEqual(f.service.followerChanges(), [{ ...point, lost: null, net: null }])
})

test('verified account observations survive work-only failures and reject identity mismatches independently', async t => {
  const f = fixture(t, [work('post', 'xhs', { platformWorkId: 'id' })])
  const follower = { account: 'fixture', accountId: 'A', capturedAt: new Date(startTime).toISOString(), source: 'account surface', total: 0 }
  f.start('xhs')
  await f.reply({ status: 'error', reason: 'list_unverified', platform: 'xhs', account: 'fixture', follower })
  assert.equal(f.service.state().status, 'failed')
  assert.equal(f.service.followerSnapshots()[0].total, 0)
  f.start('xhs')
  await f.ok([row('id', 'post')], { accountId: 'A', follower: { ...follower, accountId: 'B', total: 100 } })
  assert.equal(f.service.state().task.report.followerError, 'account_mismatch')
  assert.equal(f.service.state().task.report.snapshots, 1)
  f.start('xhs')
  await f.ok([row('id', 'post', { metrics: { 作品涨粉: 100 } })], { accountId: 'A', followerError: 'followers_unavailable' })
  assert.deepEqual(f.service.followerSnapshots().map(p => p.total), [0])
})

test('account sweeps and new posts share due time fairly, persist cadence and suspend unattended login', async t => {
  const f = fixture(t, [work('post', 'xhs', { platformWorkId: 'native' })])
  const state = () => f.service.state()
  f.tick()
  assert.equal(f.jobs.length, 0)
  f.start('xhs', { mode: 'account' })
  await f.ok([row('native', 'post')])
  f.start('douyin', { mode: 'account' })
  await f.ok([], { complete: false })
  assert.equal(state().accounts.find(a => a.platform === 'douyin').schedule, null)
  f.service.request({ action: 'settings', autoTrack: true })
  f.tick()
  assert.equal(f.jobs.at(-1).interactive, false)
  await f.ok([row('native', 'post')])
  assert.equal(state().schedule[0].nextAt, '2026-06-01 14:00:00.000')
  f.advance(73)
  const before = f.jobs.length
  f.tick()
  for (let i = 0; i < 2; i++) {
    assert.equal(f.jobs.length, before + i + 1, 'one tick starts both due reads')
    assert.equal(f.jobs.at(-1).interactive, false)
    await f.ok([row('native', 'post')])
  }
  assert.deepEqual(f.jobs.slice(before).map(job => job.mode), ['account', 'works'])
  assert.equal(f.connect().state().schedule[0].nextAt, '2026-06-05 09:00:00.000')
  assert.equal(state().accounts.find(a => a.platform === 'xhs').history.length, 2)
  const count = f.jobs.length
  f.tick()
  assert.equal(f.jobs.length, count)
  f.advance(24)
  f.tick()
  await f.reply({ status: 'login_required' })
  f.advance(24)
  f.tick()
  assert.equal(f.jobs.length, count + 1)
  assert.equal(state().schedule[0].needsLogin, true)
  assert.equal(state().accounts.find(a => a.platform === 'xhs').schedule.nextAt, null)
  f.advance(30 * 24)
  assert.equal(state().schedule.length, 0)
})

test('each platform switches cadence at 72h and stops at its own 168h deadline', async t => {
  const post = work('video', 'douyin', { platformWorkId: 'dy' })
  post.channels.xhs = { ...post.channels.douyin, platformWorkId: 'xh', publishedAt: '2026-06-07 08:00' }
  const f = fixture(t, [post])
  f.service.request({ action: 'settings', autoTrack: true })
  const scheduleFor = platform => f.service.state().schedule.find(entry => entry.platform === platform)
  assert.equal(scheduleFor('xhs'), undefined)
  for (const hours of [0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66, 72, 96, 120, 144]) {
    assert.equal(Date.parse(scheduleFor('douyin').nextAt.replace(' ', 'T') + '+08:00'), startTime + hours * hour)
    const before = f.jobs.length
    f.tick()
    const duePlatforms = hours === 144 ? ['douyin', 'xhs'] : ['douyin']
    for (let i = 0; i < duePlatforms.length; i++) {
      assert.equal(f.jobs.length, before + i + 1)
      const platform = f.jobs.at(-1).platform
      await f.ok([row(post.channels[platform].platformWorkId, 'video')])
    }
    assert.deepEqual(f.jobs.slice(before).map(job => job.platform).sort(), duePlatforms)
    if (hours < 144) f.advance(hours < 72 ? 6 : 24)
  }
  assert.equal(scheduleFor('douyin').nextAt, null)
  f.advance(24)
  assert.equal(scheduleFor('douyin'), undefined)
  assert.ok(scheduleFor('xhs'))
  f.tick()
  assert.equal(f.jobs.at(-1).platform, 'xhs')
  await f.ok([row('xh', 'video')])
  f.advance(6 * 24)
  assert.deepEqual(f.service.state().schedule, [])
  const history = f.service.mergeSnapshots(f.data).filter(s => s.platform === 'douyin')
  assert.equal(history.length, 16)
  assert.equal(history[0].capturedAt, '2026-06-07 08:00:00.000')
})

test('legacy tracking skips listed albums throughout the former 30-day window', async t => {
  const f = fixture(t, [album('album')])
  f.service.request({ action: 'settings', autoTrack: true })
  for (const hours of [0, 29 * 24, 24]) {
    f.advance(hours)
    f.tick()
    assert.deepEqual(f.service.state().schedule, [])
    assert.equal(f.service.state().batch, null)
  }
  f.service.request({ action: 'start', platform: 'stickers', mode: 'works', workIds: ['album'] }, true)
  assert.deepEqual(f.jobs, [])
  assert.deepEqual(f.supplementalJobs, [])
  assert.equal(f.service.stickerState().task, null)
  const started = f.start('stickers')
  assert.deepEqual(started, f.service.stickerState())
  assert.deepEqual(started.task.workIds, ['album'])
  await f.ok([albumRow('album')])
  assert.equal(f.service.stickerState().task.report.snapshots, 1)
  assertMediaOnly(f.service.state())
})

test('targeted album reads and legacy single-platform requests return sticker state and preserve both snapshot histories', async t => {
  const paired = work('paired', 'xhs', { platformWorkId: 'native' })
  paired.channels.stickers = album('paired').channels.stickers
  const f = fixture(t, [paired, album('second'), album('pending', { status: 'approved' }),
    album('future', { publishedAt: '2026-06-02 08:00' })])
  const { service } = f
  f.data.snapshots = ['xhs', 'stickers'].map(platform => ({ workId: 'paired', platform, account: 'fixture',
    capturedAt: '2026-06-01 08:00', metrics: platform === 'stickers' ? { 累计下载: 7 } : { 观看数: 3 } }))
  f.advance(1)
  assert.deepEqual(service.state().eligible.map(e => [e.platform, e.workId]), [['xhs', 'paired']])
  assert.deepEqual(service.stickerState().eligible.map(e => [e.platform, e.workId]).sort(), [['stickers', 'paired'], ['stickers', 'second']])
  f.start('xhs')
  await f.ok([row('native', 'paired')])
  const media = service.state().task
  const request = { action: 'start', mode: 'works', platform: 'stickers', workIds: ['paired'] }
  const selected = service.stickerRequest({ action: 'start', mode: 'works', workIds: ['paired'] })
  assert.deepEqual(selected, service.stickerState())
  assert.deepEqual(selected.task.workIds, ['paired'])
  assert.deepEqual(f.jobs.at(-1).works.map(w => w.workId), ['paired'])
  await f.ok([albumRow('paired'), albumRow('second')])
  assert.equal(service.stickerState().task.report.snapshots, 1)
  const compatible = service.request({ ...request, account: 'fixture', workIds: ['second'] })
  assert.deepEqual(compatible, service.stickerState())
  assert.deepEqual(compatible.task.workIds, ['second'])
  assert.deepEqual(f.jobs.at(-1).works.map(w => w.workId), ['second'])
  await f.ok([albumRow('paired', 99), albumRow('second', 0)])
  assert.deepEqual(service.state().task, media)
  assertMediaOnly(service.state())
  const snapshots = f.connect().mergeSnapshots(f.data)
  const history = (platform, id, metric) => snapshots.filter(s => s.platform === platform && s.workId === id).map(s => s.metrics[metric])
  assert.equal(snapshots.length, 5)
  assert.deepEqual(history('stickers', 'paired', '累计下载'), [56, 7])
  assert.deepEqual(history('stickers', 'second', '累计下载'), [0])
  assert.deepEqual(history('xhs', 'paired', '观看数'), [12, 3])
})

test('full album collection groups only listed works by account without followers or inventories', async t => {
  const f = fixture(t, [work('post', 'xhs'), work('draft', 'douyin', { status: 'prepared' }),
    album('one', { account: 'A' }), album('two', { account: 'B' }), album('three', { account: 'B' }),
    album('pending', { account: 'A', status: 'review' })])
  const { service } = f
  service.request({ action: 'settings', strategy: 'off' })
  const { batch } = service.stickerRequest(allWorks)
  assert.equal(batch.automatic, false)
  assert.deepEqual(batch.entries.map(e => [e.platform, e.mode, e.account, e.workIds.toSorted()]).sort(), [
    ['stickers', 'works', 'A', ['one']], ['stickers', 'works', 'B', ['three', 'two']],
  ])
  for (const index of [0, 1]) {
    assert.equal(f.jobs.length, index + 1)
    const job = f.jobs[index]
    assert.deepEqual([job.platform, job.mode, job.interactive], ['stickers', 'works', true])
    assert.ok(!job.collectFollowers)
    assert.deepEqual(job.works.map(w => w.workId).sort(), job.account === 'A' ? ['one'] : ['three', 'two'])
    await f.ok(job.works.map(w => albumRow(w.title)))
  }
  const finished = service.stickerState()
  assert.equal(finished.batch.status, 'done')
  for (const entry of finished.batch.entries) assert.equal(entry.report.snapshots, entry.workIds.length)
  assert.deepEqual(service.mergeSnapshots(f.data).map(s => s.workId).sort(), ['one', 'three', 'two'])
  assert.deepEqual(f.supplementalJobs, [])
  assert.deepEqual(service.followerSnapshots(), [])
  assert.deepEqual(finished.accounts, [])
  assert.deepEqual(finished.cadence, [])
  assert.deepEqual(finished.schedule, [])
  assert.deepEqual(service.state().accounts, [])
  assert.equal(service.state().strategy, 'off')
  assert.equal(service.state().task, null)
  assert.equal(service.state().batch, null)
})

test('album failure and retry ignore unsolicited follower data and preserve the independent media failure', async t => {
  const f = fixture(t, [work('post', 'xhs'), album('album')])
  const { service } = f
  const point = { platform: 'stickers', account: 'fixture', source: 'fixture', capturedAt: new Date(startTime).toISOString() }
  const extra = { follower: { ...point, total: 12 }, followerChanges: [{ ...point, date: '2026-06-01', gained: 2 }] }
  service.stickerRequest(allWorks)
  await f.reply({ status: 'error', reason: 'list_unverified', platform: 'stickers', account: 'fixture', ...extra })
  const failed = service.stickerState()
  assert.equal(failed.task.lastFailure.reason, 'list_unverified')
  assert.equal(failed.task.canRetry, true)
  const retry = { action: 'retry', batchId: failed.batch.id, version: failed.version }
  assert.equal(service.request(retry).errorStatus, 409)
  const media = f.startAll('works')
  assert.equal(f.connect().stickerRequest(allWorks).errorStatus, 409)
  await f.reply({ status: 'error', reason: 'permission_denied' })
  assert.equal(service.stickerRequest({ action: 'retry', batchId: media.batch.id }).errorStatus, 409)
  assert.deepEqual(service.stickerState(), failed)
  const mediaFailure = service.state().batch
  assert.equal(service.stickerRequest(retry).task.id, failed.task.id)
  await f.ok([albumRow('album')], extra)
  assert.equal(service.stickerState().task.report.snapshots, 1)
  assert.deepEqual(service.state().batch, mediaFailure)
  assert.equal(service.state().task.lastFailure.reason, 'permission_denied')
  assert.deepEqual(f.jobs.map(j => j.platform), ['stickers', 'xhs', 'stickers'])
  assert.deepEqual(service.followerSnapshots(), [])
  assert.deepEqual(service.followerChanges(), [])
})

test('invalid album selections, account scans, follower reads and settings leave both modules unchanged', t => {
  const f = fixture(t, [work('post', 'xhs'), album('album')])
  const { service } = f
  const media = service.state(), stickers = service.stickerState()
  const single = { action: 'start', mode: 'works', platform: 'stickers', workIds: ['album'] }
  for (const body of [
    { action: 'settings', strategy: 'off' }, { action: 'settings', autoTrack: true }, { action: 'settings', startupSync: false },
    { ...allWorks, mode: 'account' }, { ...allWorks, mode: 'followers' }, { ...allWorks, workIds: ['album'] },
    { ...single, platform: 'xhs', workIds: ['post'] }, { ...single, workIds: ['album', 'post'] }, { ...single, workIds: [] },
    { ...single, scope: 'unknown' }, { action: 'retry' },
  ]) assert.equal(service.stickerRequest(body).errorStatus, 400, JSON.stringify(body))
  for (const mode of ['account', 'followers']) {
    const body = { action: 'start', platform: 'stickers', account: 'fixture', mode }
    assert.equal(service.request(body).errorStatus, 400)
    assert.equal(service.stickerRequest(body).errorStatus, 400)
  }
  assert.equal(service.request({ ...allWorks, mode: 'account', accounts: [{ platform: 'stickers', account: 'fixture' }] }).errorStatus, 400)
  assert.equal(service.request({ ...single, scope: 'all' }).errorStatus, 400)
  assert.deepEqual(service.state(), media)
  assert.deepEqual(service.stickerState(), stickers)
  assert.deepEqual(f.jobs, [])
  assert.deepEqual(f.supplementalJobs, [])
})

test('automatic account completion at expiry keeps old rows and totals while manual sweeps and backfills can add snapshots', async t => {
  const f = fixture(t, [work('old', 'xhs', { platformWorkId: '1' }),
    work('recent', 'xhs', { platformWorkId: '2', publishedAt: '2026-06-07 08:00' })])
  const rows = [row('1', 'old'), row('2', 'recent'), row('3', 'unregistered')]
  f.start('xhs', { mode: 'account' })
  await f.ok([rows[0]])
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(167)
  f.tick()
  assert.equal(f.jobs.at(-1).mode, 'works')
  await f.ok(rows)
  assert.equal(f.jobs.at(-1).mode, 'account')
  f.advance(1)
  await f.ok(rows, { capturedAt: '2026-06-08 07:59:59.999' })
  const state = f.service.state(), account = state.accounts[0]
  const accountEntry = state.batch.entries.find(e => e.mode === 'account')
  assert.equal(accountEntry.report.matched, 2)
  assert.equal(accountEntry.report.snapshots, 1)
  assert.deepEqual(account.items.map(i => i.workId), ['old', 'recent', null])
  assert.equal(account.history[0].metrics['作品合计观看数'], 36)
  assert.equal(account.schedule.nextAt, '2026-06-09 07:00:00.000')
  const oldSnapshots = () => f.service.mergeSnapshots(f.data).filter(s => s.workId === 'old')
  assert.deepEqual(oldSnapshots().map(s => s.capturedAt), ['2026-06-08 07:00:00.000', '2026-06-01 08:00:00.000'])
  f.advance(24)
  f.tick()
  assert.deepEqual(f.jobs.at(-1).works.map(i => i.workId), ['recent'])
  await f.ok([rows[1]])
  assert.equal(f.jobs.at(-1).mode, 'account')
  await f.ok(rows)
  assert.equal(oldSnapshots().length, 2)
  f.advance(1)
  f.start('xhs', { mode: 'account' })
  await f.ok(rows)
  assert.equal(oldSnapshots().length, 3)
  f.advance(1)
  f.start('xhs', { workIds: ['old'] })
  await f.ok([rows[0]])
  assert.equal(oldSnapshots().length, 4)
})

test('automatic work read that finishes at the 168h boundary adds no final snapshot', async t => {
  const f = fixture(t, [work('video', 'xhs', { platformWorkId: 'id' })])
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(167)
  f.tick()
  f.advance(1)
  await f.ok([row('id', 'video')], { capturedAt: '2026-06-08 07:59:59.999' })
  const entry = f.service.state().batch.entries.find(e => e.platform === 'xhs')
  assert.equal(entry.report.matched, 1)
  assert.equal(entry.report.snapshots, 0)
  f.tick()
  assert.equal(f.jobs.length, 1)
  assert.deepEqual(f.service.mergeSnapshots(f.data), [])
})

test('WeChat identifies an article by its full query tuple or short link, keeping both namespaces distinct', async t => {
  const url = 'https://mp.weixin.qq.com/s?__biz=Fixture&mid=123&idx=2'
  const f = fixture(t, [work('article', 'wechat', { url })])
  async function check(remote, title, complete, expected) {
    f.start('wechat')
    assert.equal(f.jobs.at(-1).works[0].id, undefined)
    await f.ok([row(null, title, { url: remote })], { complete })
    assert.equal(f.service.state().task.report.matched, expected)
  }
  await check('https://mp.weixin.qq.com/s?idx=2&mid=123&__biz=Fixture&scene=1', 'renamed', false, 1)
  await check(url.replace('idx=2', 'idx=3'), 'article', true, 0)
  await check('https://mp.weixin.qq.com/s/short', 'article', true, 1)
  await check('https://mp.weixin.qq.com/s/another', 'article', true, 0)
})

test('all works group by platform and account and keep the same native ID isolated across accounts', async t => {
  const shared = work('shared', 'douyin', { account: 'A', platformWorkId: 'native' })
  shared.channels.xhs = { ...shared.channels.douyin }
  const f = fixture(t, [shared, work('other', 'xhs', { account: 'B', platformWorkId: 'native' }),
    work('extra', 'xhs', { account: 'A', platformWorkId: 'extra-id' }), work('unknown', 'xhs', { account: '' }),
    work('draft', 'douyin', { status: 'prepared' }), album('album')])
  const expected = { 'douyin/A': ['shared'], 'xhs/A': ['extra', 'shared'], 'xhs/B': ['other'] }
  const key = ({ platform, account }) => `${platform}/${account}`
  const started = f.startAll('works')
  assertMediaOnly(started)
  const { batch } = started
  assert.ok(batch?.id)
  assert.equal(batch.automatic, false)
  assert.equal(batch.status, 'running')
  assert.ok(batch.entries.some(e => e.mode === 'followers' && e.account === 'fixture' && !e.workIds.length))
  const entries = batch.entries.filter(e => e.status !== 'skipped' && e.mode === 'works')
  assert.deepEqual(entries.map(key).sort(), Object.keys(expected))
  assert.deepEqual(entries.map(e => e.status).sort(), ['queued', 'queued', 'running'])
  assert.ok(batch.entries.some(e => e.platform === 'xhs' && e.status === 'skipped' && e.workIds.includes('unknown')))
  assert.ok(batch.entries.some(e => e.platform === 'wechat' && e.status === 'skipped' && !e.workIds.length))
  assert.equal(new Set(entries.map(e => e.id)).size, 3)
  for (let i = 0; i < entries.length; i++) {
    assert.equal(f.jobs.length, i + 1)
    const job = f.jobs[i]
    assert.equal(job.mode, 'works')
    assert.equal(job.interactive, true)
    assert.deepEqual(job.works.map(w => w.workId).sort(), expected[key(job)])
    await f.ok(job.works.map(w => row(w.id, w.title)))
  }
  const finished = f.service.state().batch
  assert.equal(finished.id, batch.id)
  assert.equal(finished.status, 'done')
  for (const entry of entries) {
    const result = finished.entries.find(e => e.id === entry.id)
    assert.equal(result.status, 'done')
    assert.equal(result.report.snapshots, expected[key(entry)].length)
  }
  assert.deepEqual(f.service.mergeSnapshots(f.data).map(s => `${key(s)}/${s.workId}`).sort(),
    ['douyin/A/shared', 'xhs/A/extra', 'xhs/A/shared', 'xhs/B/other'])
})

test('all accounts include prior inventories without registered works and refresh each enrolled account daily', async t => {
  const f = fixture(t, [work('one', 'xhs', { account: 'A' }), work('two', 'xhs', { account: 'B' }),
    work('article', 'wechat', { account: 'C' }), album('album')])
  f.start('douyin', { mode: 'account', account: 'A' })
  await f.ok([row('old', 'prior inventory')])
  const { batch } = f.service.request({ action: 'start', scope: 'all', mode: 'account',
    accounts: [{ platform: 'bilibili', account: 'first scan' }, { platform: 'xhs', account: 'A' }] })
  const expected = ['bilibili/first scan', 'douyin/A', 'xhs/A', 'xhs/B']
  const keys = entries => entries.map(e => `${e.platform}/${e.account}`).sort()
  assert.deepEqual(keys(batch.entries.filter(e => e.status !== 'skipped' && e.mode === 'account')), expected)
  assert.deepEqual(keys(batch.entries.filter(e => e.mode === 'followers')), ['wechat/C'])
  assertMediaOnly(f.service.state())
  async function completeInventories(offset, interactive) {
    for (let i = 0; i < expected.length; i++) {
      assert.equal(f.jobs.length, offset + i + 1)
      const job = f.jobs.at(-1)
      assert.equal(job.mode, 'account')
      assert.equal(job.interactive, interactive)
      await f.ok([row('outside', `${job.platform}/${job.account}`)])
    }
    assert.deepEqual(keys(f.jobs.slice(offset)), expected)
  }
  await completeInventories(1, true)
  for (const entry of f.service.state().accounts) {
    assert.equal(entry.items[0].title, `${entry.platform}/${entry.account}`)
    assert.equal(entry.items[0].workId, null)
    assert.equal(entry.schedule.nextAt, '2026-06-02 08:00:00.000')
  }
  // Registered works have aged out. Account inventories remain due without any eligible work.
  f.advance(8 * 24)
  f.service.request({ action: 'settings', autoTrack: true })
  const before = f.jobs.length
  f.tick()
  assert.equal(f.service.state().batch.automatic, true)
  await completeInventories(before, false)
  assertMediaOnly(f.service.state())
  for (const account of f.service.state().accounts) {
    assert.deepEqual(account.history.map(day => day.date), ['2026-06-09', '2026-06-01'])
    assert.equal(account.schedule.nextAt, '2026-06-10 08:00:00.000')
  }
  f.advance(23)
  f.tick()
  assert.deepEqual(keys(f.service.state().accounts), expected)
  assert.equal(f.jobs.length, before + expected.length)
})

test('one unattended tick isolates a login failure and reads only works inside their platform windows', async t => {
  const fresh = (id, account) => work(id, 'xhs', { account, platformWorkId: id, publishedAt: '2026-06-09 08:00' })
  const f = fixture(t, [fresh('first', 'A'), fresh('second', 'B'), work('expired', 'douyin'),
    work('future', 'xhs', { account: 'B', publishedAt: '2026-06-09 09:00' }),
    album('album', { platformWorkId: 'album' })])
  f.advance(8 * 24)
  f.service.request({ action: 'settings', autoTrack: true })
  f.tick()
  const seen = []
  for (let i = 0; i < 2; i++) {
    assert.equal(f.jobs.length, i + 1)
    const job = f.jobs[i]
    assert.equal(job.interactive, false)
    assert.equal(job.works.length, 1)
    const id = job.works[0].workId
    seen.push(id)
    if (id === 'first') await f.reply({ status: 'login_required' })
    else await f.ok([row(id, id)])
  }
  assert.deepEqual(seen.sort(), ['first', 'second'])
  const state = f.service.state()
  assertMediaOnly(state)
  assert.equal(state.batch.status, 'partial')
  assert.equal(state.batch.entries.find(e => e.account === 'A').status, 'failed')
  assert.deepEqual(f.service.mergeSnapshots(f.data).map(s => s.workId), ['second'])
  assert.equal(state.schedule.find(e => e.workId === 'first').needsLogin, true)
  assert.equal(state.schedule.find(e => e.workId === 'second').needsLogin, false)
  f.advance(6)
  f.tick()
  const next = f.jobs[2]
  assert.equal(next.account, 'B')
  assert.deepEqual(next.works.map(w => w.workId).sort(), ['future', 'second'])
  await f.ok(next.works.map(w => row(w.id, w.title)))
  assert.equal(f.jobs.length, 3)
})

test('paused and failed entries allow later reads, and reopening resumes only the selected login page', async t => {
  const f = fixture(t, ['A', 'B', 'C', 'D'].map(account => work(account, 'xhs', { account, platformWorkId: 'same' })))
  const { batch } = f.startAll('works')
  const entryFor = job => batch.entries.find(e => e.platform === job.platform && e.account === job.account)
  const paused = []
  for (const taskSpaceId of [7, 19]) {
    const entry = entryFor(f.jobs.at(-1))
    paused.push(entry)
    await f.reply({ status: 'awaiting_login', taskSpaceId, pageLabel: 'p1' })
    const waiting = f.service.state().batch.entries.find(e => e.id === entry.id)
    assert.equal(waiting.status, 'awaiting_login')
    assert.deepEqual(waiting.login, { platform: entry.platform, account: entry.account, taskSpaceId, pageLabel: 'p1' })
  }
  const failed = entryFor(f.jobs.at(-1))
  await f.reply({ status: 'failed', reason: 'fixture failure' })
  assert.equal(f.jobs.length, 4)
  const completed = entryFor(f.jobs.at(-1))
  await f.ok([row('same', completed.account)])
  const saved = f.service.state().batch
  assert.equal(saved.status, 'awaiting_login')
  assert.equal(saved.entries.find(e => e.id === failed.id).status, 'failed')
  assert.equal(saved.entries.find(e => e.id === completed.id).report.snapshots, 1)

  f.service.stop()
  const reopened = f.connect()
  assert.deepEqual(reopened.state().batch, saved)
  const act = (action, taskId) => reopened.request({ action, taskId })
  for (const stale of [batch.id, failed.id, completed.id]) {
    assert.equal(act('resume', stale).errorStatus, 409)
    assert.equal(act('cancel', stale).errorStatus, 409)
  }
  const [first, second] = paused
  act('resume', second.id)
  assert.equal(f.jobs.length, 5)
  const resumed = f.jobs.at(-1)
  assert.equal(resumed.account, second.account)
  assert.equal(resumed.taskSpaceId, 19)
  assert.equal(resumed.pageLabel, 'p1')
  await f.ok([row('same', second.account)])
  assert.equal(reopened.state().batch.entries.find(e => e.id === first.id).status, 'awaiting_login')
  act('cancel', first.id)
  const final = reopened.state().batch
  assert.equal(final.id, batch.id)
  assert.equal(final.status, 'partial')
  for (const [entry, status] of [[first, 'cancelled'], [second, 'done'], [completed, 'done'], [failed, 'failed']]) {
    assert.equal(final.entries.find(e => e.id === entry.id).status, status)
  }
  assert.deepEqual(reopened.mergeSnapshots(f.data).map(s => s.workId).sort(), [second.account, completed.account].sort())
  assert.equal(f.jobs.length, 5)
})

test('full startup refreshes old and undated works and same-day followers once per service, independently of scheduled tracking', async t => {
  const f = fixture(t, [work('old', 'xhs', { publishedAt: '2025-01-01' }), work('undated', 'xhs', { publishedAt: null }),
    work('draft', 'douyin', { status: 'draft', account: 'other' }), album('album')], undefined, { allowStartup: true })
  const { service } = f
  assert.equal(service.state().startupSync, true)
  service.request({action:'settings',strategy:'full'})
  service.start()
  service.start()
  const { batch, autoTrack } = service.state()
  assertMediaOnly(service.state())
  assert.equal(autoTrack, false)
  assert.equal(batch.startup, true)
  assert.equal(batch.automatic, true)
  assert.equal(batch.entries.length, 2)
  assert.deepEqual(f.jobs[0].works.map(w => w.workId), ['old', 'undated'])
  await f.ok([row('1', 'old'), row('2', 'undated')])
  assert.deepEqual(service.mergeSnapshots(f.data).map(s => s.workId).sort(), ['old', 'undated'])
  assert.equal(service.state().batch.status, 'done')
  service.start()
  assert.equal(f.jobs.length, 1)
  service.stop()
  service.start()
  assert.equal(f.jobs.length, 1)
  f.advance(1)
  const next = f.connect()
  next.start()
  await f.ok([row('1', 'old'), row('2', 'undated')])
  assert.notEqual(next.state().batch.id, batch.id)
  assert.equal(next.mergeSnapshots(f.data).length, 4)
  assert.equal(f.jobs.length, 2)
  assert.deepEqual(f.supplementalJobs.map(j => j.account), ['other', 'other'])
  for (const job of [...f.jobs, ...f.supplementalJobs]) {
    assert.equal(job.interactive, false)
    assert.equal(job.collectFollowers, true)
  }
  next.request({ action: 'settings', autoTrack: true })
  next.request({ action: 'start', startup: true, mode: 'works' }, true)
  assert.equal(f.jobs.length, 2)
  assert.equal(f.supplementalJobs.length, 2)
})

test('startup logs a catalog failure once and leaves the scheduler and database usable', async t => {
  const db = new DatabaseSync(':memory:')
  const log = t.mock.method(console, 'error', () => {})
  t.mock.timers.enable({ apis: ['setInterval'] })
  let reads = 0, jobs = 0
  const service = createTrafficSync({ db, allowStartup: true, now: () => startTime,
    catalog() {
      if (++reads === 1) throw Error('catalog unavailable')
      return { data: { works: [work('a', 'xhs')] } }
    },
    async probe(job) {
      jobs++
      return { status: 'ok', platform: job.platform, account: job.account, complete: true, rows: [] }
    } })
  t.after(() => { service.stop(); db.close() })
  assert.doesNotThrow(() => service.start())
  service.start()
  assert.equal(reads, 1)
  assert.deepEqual(log.mock.calls.map(c => c.arguments), [['流量启动同步失败', 'catalog unavailable']])
  assert.equal(service.request({ action: 'settings', autoTrack: true }).batch, null)
  t.mock.timers.tick(60_000)
  await setImmediate()
  assert.equal(jobs, 1)
  assert.equal(service.state().batch.startup, undefined)
  assert.equal(service.state().status, 'done')
})

test('startup requires host opt-in and independently persisted settings, including legacy state', t => {
  const f = fixture(t, [work('a', 'xhs')], { status: 'idle', autoTrack: true, version: 'legacy' })
  const s = f.service
  s.start()
  assert.equal(s.state().startupSync, true)
  assert.equal(s.state().version, 'legacy')
  assert.equal(s.request({ action: 'settings', startupSync: false }).autoTrack, true)
  assert.equal(s.request({ action: 'settings', autoTrack: false }).startupSync, false)
  assert.equal(s.request({ action: 'settings', startupSync: true, autoTrack: 1 }).errorStatus, 400)
  assert.equal(s.request({ action: 'settings', startupSync: 'true' }).errorStatus, 400)
  s.stop()
  const next = f.connect(true)
  next.start()
  assert.equal(next.state().startupSync, false)
  next.request({ action: 'settings', startupSync: true, autoTrack: false })
  next.start()
  next.request({ action: 'start', startup: true, automatic: true }, true)
  assert.equal(f.jobs.length, 0)
  const manual = next.request({ action: 'start', mode: 'works', scope: 'all', startup: true, automatic: true })
  assert.equal(manual.batch.startup, undefined)
  assert.equal(manual.batch.automatic, false)
  assert.equal(f.jobs[0].interactive, true)
})

test('startup preserves waiting login and skips blocked, conflicting and unknown accounts without an empty batch', async t => {
  const f = fixture(t, [work('a', 'xhs'), work('b', 'douyin', { account: 'A', configuredAccount: 'B' }),
    work('c', 'youtube', { account: '' })], undefined, { allowStartup: true })
  const { task } = f.start('xhs')
  await f.reply({ status: 'awaiting_login', taskSpaceId: 7, pageLabel: 'p1' })
  f.data.works.push(work('extra', 'wechat'))
  const waiting = f.service.state()
  f.service.start()
  assert.deepEqual(f.service.state(), waiting)
  f.data.works.pop()
  f.service.request({ action: 'cancel', taskId: task.id })
  f.service.stop()
  const next = f.connect(), previous = next.state()
  next.start()
  assert.deepEqual(next.state(), previous)
  assert.equal(f.jobs.length, 1)
  assert.equal(f.supplementalJobs.length, 0)
})

test('interrupted startup resumes the original batch and frozen binding without a duplicate round', async t => {
  const binding = boundAccount()
  const f = fixture(t, ['A', 'B'].map(account => work(account, 'xhs', { account })), undefined,
    { allowStartup: true, accountBinding: (_, name) => name === 'B' ? binding : null })
  f.service.start()
  const id = f.service.state().batch.id
  binding.profileId = 'changed'
  f.service.stop()
  await f.ok([row('1', 'A')])
  assert.equal(f.jobs.length, 1)
  const next = f.connect()
  next.start()
  assert.equal(f.jobs[1].accountBinding.profileId, 'profile-fixture')
  await f.reply({ status: 'awaiting_login', taskSpaceId: 7, pageLabel: 'p1' })
  assert.equal(next.state().batch.id, id)
  assert.equal(next.state().status, 'partial')
  assert.equal(next.state().login, null)
  assert.equal(f.jobs.length, 2)
})

test('restart reclaims the interrupted entry after its lease and rejects a late reply from the old reader', async t => {
  const f = fixture(t, ['A', 'B', 'C'].map(account => work(account, 'xhs', { account, platformWorkId: account })))
  const { batch } = f.startAll('works')
  const first = f.jobs[0]
  await f.ok([row(first.account, first.account)])
  const interrupted = f.jobs[1]
  const entryId = f.service.state().batch.entries.find(e => e.status === 'running').id
  f.service.stop()
  const reopened = f.connect()
  reopened.start()
  assert.equal(f.jobs.length, 2, 'a live lease prevents a second reader')
  f.advance(1)
  const recovered = f.connect()
  recovered.start()
  assert.equal(f.jobs.length, 3)
  assert.deepEqual(f.jobs[2], interrupted)
  assert.equal(recovered.state().batch.entries.find(e => e.status === 'running').id, entryId)
  await f.reply({ status: 'ok', platform: 'xhs', account: interrupted.account, complete: true,
    rows: [row(interrupted.account, interrupted.account, { metrics: { 观看数: 99 } })] }, interrupted)
  assert.equal(f.jobs.length, 3)
  assert.equal(recovered.state().batch.entries.find(e => e.id === entryId).status, 'running')
  assert.deepEqual(recovered.mergeSnapshots(f.data).map(s => s.workId), [first.account])
  await f.ok([row(interrupted.account, interrupted.account)])
  const last = f.jobs[3]
  await f.ok([row(last.account, last.account)])
  assert.equal(f.jobs.length, 4)
  assert.equal(recovered.state().batch.id, batch.id)
  assert.equal(recovered.state().batch.status, 'done')
  assert.deepEqual(recovered.mergeSnapshots(f.data).map(s => [s.workId, s.metrics.观看数]).sort(), [['A', 12], ['B', 12], ['C', 12]])
})

test('a waiting manual batch survives an automatic round for another account', async t => {
  const f = fixture(t, [work('A', 'xhs', { account: 'A', platformWorkId: 'A' }),
    work('B', 'xhs', { account: 'B', platformWorkId: 'B' }), album('album')])
  const { batch } = f.startAll('works')
  const paused = batch.entries.find(e => e.status === 'running')
  await f.reply({ status: 'awaiting_login', taskSpaceId: 32, pageLabel: 'p1' })
  const other = f.jobs[1].account
  await f.ok([row(other, other)])
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(6)
  f.tick()
  assert.equal(f.jobs.length, 3)
  assert.equal(f.jobs[2].account, other)
  assert.equal(f.jobs[2].interactive, false)
  assert.equal(f.service.state().waitingBatch.id, batch.id)
  assertMediaOnly(f.service.state())
  const beforeRetry = f.service.state().version
  assert.equal(f.service.request({ action: 'retry', batchId: batch.id }).errorStatus, 409)
  assert.equal(f.service.state().version, beforeRetry)
  await f.ok([row(other, other)])
  const restored = f.service.state()
  assert.equal(restored.batch.id, batch.id)
  assert.equal(restored.batch.status, 'awaiting_login')
  assert.equal(restored.lastAutomaticBatch.status, 'done')
  assertMediaOnly(restored)
  f.service.request({ action: 'resume', taskId: paused.id })
  assert.equal(f.jobs[3].account, paused.account)
  assert.equal(f.jobs[3].taskSpaceId, 32)
  await f.ok([row(paused.account, paused.account)])
  assert.equal(f.service.state().batch.status, 'done')
})

test('an album login survives media startup and manual batches while platform reads remain mutually exclusive', async t => {
  const f = fixture(t, [work('post', 'xhs'), album('album')])
  const { service } = f, other = f.connect(true)
  const { task, batch } = service.stickerRequest(allWorks)
  assert.equal(other.active(), true)
  assert.equal(other.request(allWorks).errorStatus, 409)
  assert.equal(f.jobs.length, 1)
  await f.reply({ status: 'awaiting_login', taskSpaceId: 73, pageLabel: 'p1' })
  const waiting = other.stickerState().task
  assert.equal(other.active(), false)
  assert.equal(waiting.id, task.id)
  assert.equal(waiting.status, 'awaiting_login')
  assert.equal(other.state().task, null)
  other.start()
  assert.equal(other.state().batch.startup, true)
  assertMediaOnly(other.state())
  assert.equal(service.stickerRequest({ action: 'resume', taskId: task.id }).errorStatus, 409)
  assert.deepEqual(f.jobs.map(j => j.platform), ['stickers', 'xhs'])
  await f.ok([row('native', 'post')])
  const manual = service.request({ ...allWorks, platform: 'stickers' })
  assertMediaOnly(manual)
  assert.equal(manual.batch.automatic, false)
  assert.deepEqual(other.stickerState().task, waiting)
  await f.ok([row('native', 'post')])
  const media = other.state().batch
  const resumed = other.stickerRequest({ action: 'resume', taskId: task.id })
  assert.equal(resumed.batch.id, batch.id)
  assert.equal(resumed.task.id, task.id)
  assert.deepEqual(f.jobs.at(-1), { ...f.jobs[0], taskSpaceId: 73, pageLabel: 'p1', keepOnRetry: true })
  await f.ok([albumRow('album')])
  assert.equal(service.stickerState().status, 'done')
  assert.deepEqual(service.state().batch, media)
  assert.deepEqual(f.jobs.map(j => j.platform), ['stickers', 'xhs', 'xhs', 'stickers'])
})

test('restart reclaims the same album task only after lease expiry and discards the stale reader', async t => {
  const f = fixture(t, [album('album'), work('post', 'xhs')])
  const { batch, task } = f.service.stickerRequest(allWorks)
  const interrupted = f.jobs[0]
  f.service.stop()
  const live = f.connect()
  live.start()
  assert.equal(live.request(allWorks).errorStatus, 409)
  assert.equal(f.jobs.length, 1)
  live.stop()
  f.advance(1)
  const recovered = f.connect()
  recovered.start()
  assert.deepEqual(f.jobs, [interrupted, interrupted])
  assert.equal(recovered.stickerState().batch.id, batch.id)
  assert.equal(recovered.stickerState().task.id, task.id)
  await f.reply({ status: 'ok', platform: 'stickers', account: 'fixture', complete: true, rows: [albumRow('album', 99)] }, interrupted)
  assert.equal(recovered.stickerState().status, 'running')
  assert.deepEqual(recovered.mergeSnapshots(f.data), [])
  await f.ok([albumRow('album')])
  assert.equal(recovered.stickerState().status, 'done')
  assert.equal(recovered.state().task, null)
  assert.deepEqual(recovered.mergeSnapshots(f.data).map(s => s.metrics.累计下载), [56])
})

// Generate frozen targets with the existing fixture. Kuaishou has no follower reads
// and the same material and publication time give the same legacy target revision.
// Copy only the batch into the old envelope so the fixture exercises migration.
async function legacyMixedBatch(t, postReply, albumReply) {
  const post = work('post', 'xhs')
  const seed = fixture(t, [post, work('album', 'kuaishou')], undefined, {
    accountBinding: platform => platform === 'xhs' ? boundAccount() : null,
  })
  seed.startAll('works')
  for (let i = 0; i < 2; i++) await seed.reply(seed.jobs.at(-1).platform === 'xhs' ? postReply : albumReply)
  seed.service.stop()
  const { batch } = JSON.parse(seed.db.prepare('SELECT payload FROM traffic_state WHERE id=1').get().payload)
  const media = batch.entries.find(e => e.platform === 'xhs')
  const sticker = batch.entries.find(e => e.platform === 'kuaishou')
  sticker.platform = 'stickers'
  if (sticker.login) sticker.login.platform = 'stickers'
  batch.entries = [media, sticker]
  const legacy = { version: 'legacy', autoTrack: false, status: batch.status, batch, task: null, login: null, message: '' }
  return { works: [post, album('album')], legacy, media, sticker }
}

const loginReply = taskSpaceId => ({ status: 'awaiting_login', taskSpaceId, pageLabel: 'p1' })

test('the album login page survives a transient retry, and cancelling releases its reminder', async t => {
  const f = fixture(t, [album('album')])
  const { task } = f.service.stickerRequest(allWorks)
  await f.reply(loginReply(17))
  assert.equal(f.service.noticeState().stickerTraffic.schedule.length, 1)
  f.service.stickerRequest({ action: 'resume', taskId: task.id })
  assert.equal(f.jobs[1].keepOnRetry, true)
  await f.reply({ status: 'error', reason: 'browser_timeout' })
  assert.deepEqual([f.jobs[2].taskSpaceId, f.jobs[2].pageLabel, f.jobs[2].keepOnRetry], [17, 'p1', undefined])
  await f.reply(loginReply(17))
  assert.equal(f.service.stickerState().task.id, task.id)
  f.service.stickerRequest({ action: 'cancel', taskId: task.id })
  assert.deepEqual(f.connect().noticeState().stickerTraffic.schedule, [])
})

test('the reader returns a resumed page to the user before the one permitted transient retry', async t => {
  const f = readerFixture(t)
  const login = await f.run({ interactive: true }, { identityError: 'login_required' })
  const job = { interactive: true, taskSpaceId: login.taskSpaceId, pageLabel: 'p1' }
  const offset = f.calls.length
  const result = await f.run({ ...job, keepOnRetry: true }, { listError: 'browser_timeout' })
  assert.deepEqual(result, { status: 'error', reason: 'browser_timeout' })
  assert.equal(f.spaces.get(login.taskSpaceId).ownership, 'agentDelegatedToUser')
  assert.equal(f.calls.slice(offset).some(c => ['finish','taskSpace'].includes(c[0])), false)
  assert.equal((await f.run(job)).status, 'ok')
  assert.equal(f.calls.slice(offset).filter(c => c[0] === 'finish').length, 1)
  assert.equal(f.spaces.size, 1)
})

test('a follower-only pin prevents a same-name foreign work or inventory read', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const follower = { account: 'fixture', accountId: 'original', total: 3, capturedAt: new Date(startTime).toISOString(), source: 'creator' }
  f.start('xhs')
  await f.reply({ status: 'error', platform: 'xhs', account: 'fixture', reason: 'list_unverified', follower })
  for (const mode of ['works','account']) {
    f.start('xhs', { mode })
    await f.ok([row('abc','post')], { accountId: 'other' })
    assert.equal(f.service.state().task.lastFailure.reason, 'account_mismatch')
  }
  assert.deepEqual(f.service.mergeSnapshots(f.data), [])
  assert.deepEqual(f.service.state().accounts, [])
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM traffic_account_ids').get().n, 0)
  f.start('xhs')
  await f.ok([row('abc','post')], { accountId: 'original' })
  assert.equal(f.service.mergeSnapshots(f.data).length, 1)
})

test('the original full startup runs once after the interrupted album lease settles', async t => {
  const f = fixture(t, [album('a'), work('post','xhs')])
  f.service.request({ action: 'settings', strategy: 'full' })
  f.service.stickerRequest(allWorks)
  f.service.stop()
  f.advance(1)
  const recovered = f.connect(true)
  recovered.start()
  assert.deepEqual(f.jobs.map(j => j.platform), ['stickers','stickers'])
  await f.ok([albumRow('a')])
  assert.equal(recovered.state().batch.startup, true)
  assert.equal(f.jobs.at(-1).interactive, false)
  await f.ok([row('n','post')])
  await f.reply({ status: 'error', reason: 'browser_error' }, f.jobs[0])
  assert.deepEqual(f.jobs.map(j => j.platform), ['stickers','stickers','xhs'])
  assert.equal(recovered.stickerState().status, 'done')
  assert.equal(recovered.state().status, 'done')
})

test('manual retry of a legacy automatic album keeps snapshots beyond its former tracking window', async t => {
  const error = { status: 'error', reason: 'permission_denied' }
  const { works, legacy, sticker } = await legacyMixedBatch(t, error, error)
  legacy.batch.automatic = true
  sticker.automatic = true
  const f = fixture(t, works, legacy)
  f.advance(31 * 24)
  const state = f.service.stickerRequest({ action: 'retry', batchId: legacy.batch.id, taskId: sticker.id })
  assert.equal(state.status, 'running')
  assert.equal(f.jobs[0].interactive, true)
  await f.ok([albumRow('album')])
  assert.equal(f.service.stickerState().task.report.snapshots, 1)
  assert.equal(f.service.mergeSnapshots(f.data)[0].workId, 'album')
})

test('another connection cannot collect albums while an automatic comment read is active', async t => {
  const gate = Promise.withResolvers()
  let commentReads = 0
  const f = fixture(t, [work('post', 'douyin'),album('a')], undefined, {
    refreshComments() { commentReads++; return gate.promise },
  })
  f.service.request({ action: 'settings', strategy: 'smart' })
  f.tick()
  await f.ok([row('native', 'post', { metrics: { 评论数: 4 }, units: { 评论数: '条' } })])
  const peer = f.connect()
  assert.equal(commentReads, 1)
  assert.equal(peer.stickerState().busyElsewhere, true)
  assert.equal(peer.stickerRequest(allWorks).errorStatus, 409)
  gate.resolve()
  await setImmediate()
  assert.equal(peer.state().status, 'done')
  assert.equal(peer.stickerRequest(allWorks).status, 'running')
  await f.ok([albumRow('a')])
  assert.equal(peer.stickerState().status, 'done')
})

test('a crashed comment refresh never replays the committed work reader or overwrites a newer batch', async t => {
  const gate = Promise.withResolvers()
  const f = fixture(t, [work('post','douyin'), album('a')], undefined, { refreshComments: () => gate.promise })
  f.service.request({ action: 'settings', strategy: 'smart' })
  f.tick()
  await f.ok([row('native', 'post', { metrics: { 评论数: 2 }, units: { 评论数: '条' } })])
  assert.equal(f.service.state().status, 'running')
  f.service.stop()
  f.advance(1)
  const peer = f.connect()
  peer.start()
  assert.equal(peer.state().status, 'done')
  assert.equal(peer.state().task.report.snapshots, 1)
  assert.equal(f.jobs.length, 1)
  const current = peer.stickerRequest(allWorks)
  gate.resolve()
  await setImmediate()
  assert.deepEqual(peer.stickerState().task, current.task)
  await f.ok([albumRow('a')])
  assert.deepEqual(peer.mergeSnapshots(f.data).map(s => s.workId), ['a','post'])
})

test('a manual follower login pauses unattended work reads for the same account', async t => {
  const f = fixture(t, [work('post','xhs')], undefined, {
    registry: () => [{ platform: 'xhs', account: 'fixture', canonical: 'fixture' }], holdFollowers: true,
  })
  f.service.request({ action: 'settings', strategy: 'smart' })
  f.start('xhs',{ mode:'followers' })
  await f.reply(loginReply(21))
  assert.equal(f.service.state().cadence[0].needsLogin,true)
  f.advance(48)
  f.tick()
  assert.deepEqual(f.jobs.map(j => j.mode), ['followers'])
  assert.equal(f.service.state().login.taskSpaceId, 21)
})

test('manual success clears a verified merged login alias and keeps unrelated blocks', async t => {
  const f = fixture(t, [work('post','xhs', { account:'B' })], undefined, {
    registry: () => ['A','B'].map(account => ({ platform:'xhs',account,canonical:'B' })),
    accountBinding: (platform, name) => platform === 'xhs' && ['A','B'].includes(name) ? boundAccount({account:'B'}) : null,
  })
  f.db.exec("INSERT INTO traffic_login_blocks VALUES ('xhs','A'), ('douyin','A'), ('xhs','C')")
  assert.equal(f.service.state().cadence[0].needsLogin,true)
  f.start('xhs', { account:'B' })
  await f.ok([row('n','post')], {accountId: boundAccount().nativeId})
  assert.equal(f.service.state().cadence[0].needsLogin,false)
  assert.deepEqual(f.service.noticeState().schedule.map(s => s.platform + '/' + s.account).sort(), ['douyin/A','xhs/C'])
})

test('legacy parked logins and automatic history are separated before the next write', async t => {
  const { works, legacy, media, sticker } = await legacyMixedBatch(t, loginReply(21), loginReply(22))
  const lastAutomaticBatch = { id: 'previous', mode: 'all', automatic: true, status: 'partial',
    entries: [media, sticker].map(({ platform, account, targets }) => ({ id: `previous-${platform}`, batchId: 'previous',
      platform, account, targets, mode: 'works', automatic: true, status: platform === 'xhs' ? 'done' : 'failed' })) }
  const batch = { id: 'current', mode: 'all', automatic: true, status: 'running', entries: [
    { id: 'due', batchId: 'current', mode: 'followers', platform: 'douyin', account: 'other', automatic: true, status: 'queued', targets: [] },
  ] }
  const f = fixture(t, works, { status: 'running', autoTrack: true, version: 'previous', batch, waiting: legacy, lastAutomaticBatch })
  const service = f.connect(), state = service.state(), albums = service.stickerState()
  assertMediaOnly(state)
  assert.deepEqual(state.waitingBatch.entries.map(e => e.id), [media.id])
  assert.equal(state.waitingTask.id, media.id)
  assert.equal(albums.task.id, sticker.id)
  assert.deepEqual(albums.login, sticker.login)
  assert.deepEqual(state.lastAutomaticBatch.entries.map(e => e.platform), ['xhs'])
  assert.equal(state.lastAutomaticBatch.status, 'done')
  assert.deepEqual(albums.lastAutomaticBatch.entries.map(e => e.platform), ['stickers'])
  assert.equal(albums.lastAutomaticBatch.status, 'failed')
  service.start()
  await setImmediate()
  assert.deepEqual(f.supplementalJobs.map(j => j.platform), ['douyin'])
  assert.deepEqual(f.jobs, [])
  assert.equal(service.state().lastAutomaticBatch.id, batch.id)
  assert.equal(service.state().task.id, media.id)
  assert.equal(service.stickerState().task.id, sticker.id)
})

test('legacy mixed login tasks keep their original IDs, pages and frozen bindings across restart and cancellation', async t => {
  const { works, legacy, media, sticker } = await legacyMixedBatch(t, loginReply(31), loginReply(32))
  sticker.accountBinding = boundAccount({ platform: 'stickers', id: 'album-binding', profileId: 'album-profile',
    nativeType: 'fixture.album', nativeId: 'album-owner' })
  const f = fixture(t, works, legacy, { accountBinding: () => boundAccount({ profileId: 'replacement' }) })
  const service = f.connect()
  service.start()
  assert.deepEqual(f.jobs, [])
  assertMediaOnly(service.state())
  for (const [state, original] of [[service.state(), media], [service.stickerState(), sticker]]) {
    assert.equal(state.status, 'awaiting_login')
    assert.equal(state.batch.id, legacy.batch.id)
    assert.deepEqual(state.batch.entries.map(e => e.id), [original.id])
    assert.equal(state.task.id, original.id)
    assert.deepEqual(state.login, original.login)
    assert.deepEqual(state.task.accountBinding, original.accountBinding)
  }
  for (const action of ['resume', 'cancel']) {
    assert.equal(service.request({ action, taskId: sticker.id }).errorStatus, 409)
    assert.equal(service.stickerRequest({ action, taskId: media.id }).errorStatus, 409)
  }
  assert.equal(service.request({ action: 'resume', taskId: media.id }).task.id, media.id)
  assert.deepEqual(f.jobs[0].accountBinding, media.accountBinding)
  assert.equal(f.jobs[0].taskSpaceId, 31)
  await f.ok([row('native', 'post')], { accountId: media.accountBinding.nativeId })
  assert.equal(service.state().batch.status, 'done')
  service.stop()
  const reopened = f.connect()
  assert.equal(reopened.stickerRequest({ action: 'resume', taskId: sticker.id }).task.id, sticker.id)
  const job = f.jobs[1]
  assert.deepEqual([job.platform, job.taskSpaceId, job.pageLabel, job.works.map(w => w.workId)], ['stickers', 32, 'p1', ['album']])
  assert.deepEqual(job.accountBinding, sticker.accountBinding)
  await f.reply(loginReply(32))
  const cancelled = reopened.stickerRequest({ action: 'cancel', taskId: sticker.id })
  assert.equal(cancelled.task.status, 'cancelled')
  assert.equal(cancelled.login, null)
  assert.equal(reopened.state().task.id, media.id)
  assert.equal(reopened.state().status, 'done')
  assert.deepEqual(reopened.mergeSnapshots(f.data).map(s => s.workId), ['post'])
  assert.equal(f.jobs.length, 2)
})

test('legacy failures sharing a batch ID retry only within their own module', async t => {
  const { works, legacy, media, sticker } = await legacyMixedBatch(t,
    { status: 'error', reason: 'permission_denied' }, { status: 'error', reason: 'list_unverified' })
  const f = fixture(t, works, legacy)
  const service = f.connect(), retry = { action: 'retry', batchId: legacy.batch.id }
  assert.equal(service.state().task.canRetry, true)
  assert.equal(service.stickerState().task.canRetry, true)
  assert.equal(service.request({ ...retry, taskId: sticker.id }).errorStatus, 409)
  assert.equal(service.stickerRequest({ ...retry, taskId: media.id }).errorStatus, 409)
  assert.equal(service.request(retry).task.id, media.id)
  assert.equal(f.connect().stickerRequest(retry).errorStatus, 409)
  await f.ok([row('native', 'post')], { accountId: media.accountBinding.nativeId })
  assert.deepEqual(f.jobs.map(j => j.platform), ['xhs'])
  assert.equal(service.state().status, 'done')
  const previous = service.stickerState()
  assert.equal(previous.task.lastFailure.reason, 'list_unverified')
  assert.equal(previous.task.attempts, 1)
  const started = service.stickerRequest({ ...retry, taskId: sticker.id, version: previous.version })
  assert.equal(started.task.id, sticker.id)
  assert.equal(started.task.attempts, 2)
  assert.deepEqual(f.jobs.at(-1).works.map(w => w.workId), ['album'])
  await f.ok([albumRow('album')])
  assert.equal(service.stickerState().status, 'done')
  assert.equal(service.stickerRequest(retry).errorStatus, 409)
  assert.equal(service.state().task.id, media.id)
  assert.deepEqual(f.jobs.map(j => j.platform), ['xhs', 'stickers'])
  assert.deepEqual(service.mergeSnapshots(f.data).map(s => s.workId).sort(), ['album', 'post'])
})

test('a pre-batch single-account login checkpoint resumes with its original page and task ID', async t => {
  const login = { platform: 'xhs', account: 'legacy', taskSpaceId: 42, pageLabel: 'p1' }
  const startedAt = '2026-06-01 08:00:00.000'
  const f = fixture(t, [], { status: 'awaiting_login', login, message: '等待登录', version: 'previous', autoTrack: false,
    task: { id: 'old-task', mode: 'account', platform: 'xhs', account: 'legacy', targets: [], automatic: false,
      report: null, startedAt, updatedAt: startedAt } })
  const reopened = f.connect()
  reopened.start()
  assert.equal(f.jobs.length, 0)
  assert.equal(reopened.state().batch, null)
  assert.deepEqual(reopened.state().login, login)
  const state = reopened.request({ action: 'resume', taskId: 'old-task' })
  assert.equal(state.task.id, 'old-task')
  assert.deepEqual(f.jobs, [{ ...login, mode: 'account', works: [], interactive: true, collectFollowers: true, keepOnRetry: true }])
  await f.ok([row('outside', '旧账号作品')])
  assert.equal(reopened.state().status, 'done')
  assert.equal(reopened.state().accounts[0].account, 'legacy')
  assert.equal(reopened.state().accounts[0].items[0].id, 'outside')
})

test('competing clients cannot replace an active or waiting task, and stale catalog bindings cannot commit', async t => {
  const post = work('post', 'douyin', { account: '', platformWorkId: 'native' })
  const f = fixture(t, [post]), other = f.connect()
  assert.equal(f.start('douyin', { account: '' }).errorStatus, 400)
  const { task, batch } = f.start('douyin')
  assert.equal(batch, null)
  assert.deepEqual(task.workIds, ['post'])
  const start = { action: 'start', mode: 'works', platform: 'douyin', account: 'fixture' }
  assert.equal(other.active(), true)
  assert.equal(other.request(start).errorStatus, 409)
  await f.reply({ status: 'awaiting_login', taskSpaceId: 7, pageLabel: 'p1' })
  assert.equal(other.active(), false)
  assert.equal(other.request(start).errorStatus, 409)
  assert.equal(other.request({ action: 'resume', taskId: 'stale' }).errorStatus, 409)
  other.request({ action: 'resume', taskId: task.id })
  assert.equal(f.jobs.at(-1).taskSpaceId, 7)
  assert.equal(f.jobs.at(-1).pageLabel, 'p1')
  post.channels.douyin.account = 'changed'
  await f.ok([row('native', 'post')])
  assert.equal(other.state().task.report.matched, 0)
  assert.deepEqual(other.mergeSnapshots(f.data), [])
})

test('a persisted pre-retry partial batch retries only its original six Channels works', async t => {
  const works = Array.from({ length: 6 }, (_, n) => work(`video-${n}`, 'channels', { platformWorkId: String(n) }))
  works.push(work('other', 'douyin', { platformWorkId: 'other' }))
  const f = fixture(t, works)
  // A previous observation exists at the same timestamp as the retry result.
  f.start('channels', { workIds: ['video-0'] })
  await f.ok([row('0', 'video-0')])
  const { batch } = f.startAll('works')
  for (let n = 0; n < 2; n++) {
    if (f.jobs.at(-1).platform === 'channels') await f.reply({ status: 'error', reason: 'browser_error' })
    else await f.ok([row('other', 'other')])
  }
  f.service.stop()
  const legacy = JSON.parse(f.db.prepare('SELECT payload FROM traffic_state').get().payload)
  const failed = legacy.batch.entries.find(e => e.status === 'failed')
  failed.message = 'browser_error'
  for (const e of legacy.batch.entries) {
    for (const key of ['attempts', 'autoRetries', 'lastFailure', 'retryUsed', 'manualRetry']) delete e[key]
  }
  f.db.prepare('UPDATE traffic_state SET payload=?').run(JSON.stringify(legacy))
  works.push(work('new-arrival', 'channels'))
  const svc = f.connect(), before = svc.state(), retry = { action: 'retry', batchId: batch.id }
  assert.equal(before.batch.status, 'partial')
  const previous = before.batch.entries.find(e => e.id === failed.id)
  assert.deepEqual([previous.attempts, previous.autoRetries, previous.lastFailure.reason, previous.canRetry], [1, 0, 'browser_error', true])
  for (const platform of ['kuaishou', 'zhihu']) {
    const skipped = before.batch.entries.find(e => e.platform === platform)
    assert.deepEqual([skipped.status, skipped.workIds, skipped.attempts], ['skipped', [], 0])
    assert.equal(svc.request({ ...retry, taskId: skipped.id }).errorStatus, 409)
  }
  const count = f.jobs.length
  const started = svc.request({ ...retry, version: before.version })
  assert.deepEqual([started.task.id, started.task.attempts], [failed.id, 2])
  const job = f.jobs.at(-1)
  assert.deepEqual([job.mode, job.platform, job.account, job.works.map(w => w.workId)], ['works', 'channels', 'fixture', previous.workIds])
  assert.equal(f.connect().request(retry).errorStatus, 409)
  await f.ok(job.works.map(w => row(w.id, w.title)))
  const after = svc.state().batch, result = after.entries.find(e => e.id === failed.id)
  assert.equal(after.id, batch.id)
  assert.equal(after.status, 'done')
  assert.deepEqual(result.lastFailure, previous.lastFailure)
  assert.deepEqual([result.attempts, result.autoRetries, result.report.snapshots, result.canRetry], [2, 0, 5, false])
  assert.deepEqual(after.entries.filter(e => e.id !== failed.id), before.batch.entries.filter(e => e.id !== failed.id))
  assert.equal(svc.mergeSnapshots(f.data).length, 7)
  assert.equal(svc.request(retry).errorStatus, 409)
  assert.equal(f.jobs.length, count + 1)
})

test('retry accepts only current failed IDs, leaves login/cancelled entries alone, and fences replays by version', async t => {
  const f = fixture(t, ['A', 'B', 'C', 'D'].map(account => work(account, 'xhs', { account })))
  const { batch } = f.startAll('works'), retry = { action: 'retry', batchId: batch.id }
  const [a, b, c, d] = batch.entries.filter(e => e.platform === 'xhs')
  for (const taskSpaceId of [10, 11]) await f.reply({ status: 'awaiting_login', taskSpaceId, pageLabel: 'p1' })
  for (const reason of ['permission_denied', 'account_mismatch']) await f.reply({ status: 'error', reason })
  f.service.request({ action: 'cancel', taskId: b.id })
  const before = f.service.state()
  for (const bad of [{ action: 'retry' }, { ...retry, taskId: '' }, { ...retry, taskId: null }]) assert.equal(f.service.request(bad).errorStatus, 400)
  for (const bad of [{ ...retry, batchId: 'old' }, { ...retry, taskId: 'other' }, { ...retry, taskId: a.id }, { ...retry, taskId: b.id }]) assert.equal(f.service.request(bad).errorStatus, 409)
  assert.equal(f.service.state().version, before.version)
  const one = { ...retry, taskId: d.id, version: before.version }
  f.service.request(one)
  assert.equal(f.jobs.at(-1).account, d.account)
  await f.reply({ status: 'error', reason: 'list_unverified' })
  assert.equal(f.service.request(one).errorStatus, 409)
  f.service.request(retry)
  assert.equal(f.jobs.at(-1).account, c.account)
  await f.ok([])
  assert.equal(f.jobs.at(-1).account, d.account)
  await f.ok([])
  const after = f.service.state().batch
  assert.equal(after.status, 'awaiting_login')
  for (const e of [a, b]) assert.deepEqual(after.entries.find(i => i.id === e.id), before.batch.entries.find(i => i.id === e.id))
  assert.equal(f.jobs.length, 7)
})

test('queued automatic retry survives restart once, and explicit retry renews its budget', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const { batch, task } = f.startAll('works'), retry = { action: 'retry', batchId: batch.id, taskId: task.id }
  f.service.stop()
  await f.reply({ status: 'error', reason: 'browser_context_lost' })
  assert.equal(f.jobs.length, 1)
  const svc = f.connect()
  svc.start()
  assert.deepEqual(f.jobs[1], f.jobs[0])
  assert.equal(svc.state().task.attempts, 2)
  await f.reply({ status: 'error', reason: 'browser_disconnected' })
  let entry = svc.state().task
  assert.deepEqual([entry.status, entry.autoRetries, entry.lastFailure.reason, f.jobs.length], ['failed', 1, 'browser_disconnected', 2])
  f.connect().start()
  svc.request(retry)
  await f.reply({ status: 'error', reason: 'browser_timeout' })
  await f.ok([])
  entry = svc.state().task
  assert.deepEqual([entry.status, entry.attempts, entry.autoRetries, entry.lastFailure.reason], ['done', 4, 2, 'browser_timeout'])
  assert.equal(f.jobs.length, 4)
})

test('a second expired lease exhausts the retry budget and late readers cannot commit', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const { batch } = f.startAll('works')
  f.advance(1)
  const restarted = f.connect()
  assert.equal(restarted.request({ action: 'retry', batchId: 'old' }).errorStatus, 409)
  assert.equal(f.jobs.length, 1)
  restarted.start()
  assert.equal(f.jobs.length, 2)
  f.advance(1)
  const current = f.connect()
  current.start()
  const entry = current.state().task
  assert.deepEqual([entry.status, entry.attempts, entry.autoRetries, entry.lastFailure.reason], ['failed', 2, 1, 'lease_expired'])
  for (const job of f.jobs) await f.reply({ status: 'ok', platform: 'xhs', account: 'fixture', complete: true, rows: [row('n', 'post')] }, job)
  assert.deepEqual(current.state().task, entry)
  assert.equal(current.state().batch.id, batch.id)
  assert.deepEqual(current.mergeSnapshots(f.data), [])
})

test('a parked batch rejects retry until restored, and a standalone task rejects any batch identity', async t => {
  const f = fixture(t, ['A', 'B'].map(account => work(account, 'xhs', { account })))
  const { batch } = f.startAll('works'), retry = { action: 'retry', batchId: batch.id }
  await f.reply({ status: 'awaiting_login', taskSpaceId: 3, pageLabel: 'p1' })
  await f.reply({ status: 'error', reason: 'browser_error' })
  const original = f.service.state().batch
  f.service.request({ action: 'settings', autoTrack: true })
  f.advance(6)
  f.tick()
  const auto = f.service.state().batch
  assert.equal(f.service.state().waitingBatch.entries.some(e => e.canRetry), false)
  assert.equal(f.connect().request(retry).errorStatus, 409)
  await f.ok([])
  assert.deepEqual(f.service.state().batch, original)
  assert.equal(f.service.request({ action: 'retry', batchId: auto.id }).errorStatus, 409)
  f.service.request(retry)
  await f.ok([])
  f.service.request({ action: 'cancel', taskId: original.entries.find(e => e.status === 'awaiting_login').id })
  const single = f.start('xhs', { account: 'B' })
  await f.reply({ status: 'error', reason: 'browser_error' })
  for (const batchId of [batch.id, single.task.id]) assert.equal(f.service.request({ action: 'retry', batchId }).errorStatus, 409)
  assert.equal(f.service.state().task.canRetry, false)
  assert.equal(f.jobs.length, 5)
})

test('manual retry of an automatic login failure can resume the delegated page in the same batch', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  f.service.request({ action: 'settings', autoTrack: true })
  f.tick()
  await f.reply({ status: 'login_required' })
  const { batch, task } = f.service.state()
  assert.equal(task.autoRetries, 0)
  const retry = { action: 'retry', batchId: batch.id, taskId: task.id }
  f.service.request(retry)
  assert.deepEqual(f.jobs[1], { ...f.jobs[0], interactive: true })
  await f.reply({ status: 'awaiting_login', taskSpaceId: 77, pageLabel: 'p1' })
  assert.equal(f.service.request(retry).errorStatus, 409)
  f.service.request({ action: 'resume', taskId: task.id })
  assert.equal(f.jobs[2].taskSpaceId, 77)
  await f.ok([])
  assert.equal(f.service.state().batch.id, batch.id)
  assert.equal(f.service.state().status, 'done')
  assert.equal(f.service.state().schedule[0].needsLogin, false)
})

test('a standalone reader retries transient failure once and stops on an unverifiable reply', async t => {
  const f = fixture(t, [work('post', 'xhs')])
  const { task } = f.start('xhs')
  await f.reply({ status: 'error', reason: 'browser_timeout' })
  assert.deepEqual(f.jobs[1], f.jobs[0])
  await f.ok([], { capturedAt: 'invalid' })
  const done = f.service.state()
  assert.equal(done.batch, null)
  assert.deepEqual([done.task.id, done.task.attempts, done.task.autoRetries, done.task.canRetry, done.status], [task.id, 2, 1, false, 'failed'])
  assert.equal(done.task.lastFailure.reason, 'unverified_result')
  assert.equal(f.jobs.length, 2)
  for (const reply of [{ status: 'unrecognized', reason: 'browser_timeout' },
    { status: 'error', reason: 'browser_timeout', account: 'wrong' }, { status: 'error', reason: 'list_unverified' },
    { status: 'error', reason: 'permission_denied' }, { status: 'error', reason: 'account_unverified' }]) {
    f.start('xhs')
    await f.reply(reply)
    const entry = f.service.state().task
    assert.deepEqual([entry.status, entry.attempts, entry.autoRetries], ['failed', 1, 0])
  }
})

test('changed catalog revisions prevent retry from collecting a different work', async t => {
  const post = work('post', 'xhs'), f = fixture(t, [post])
  const { batch } = f.startAll('works')
  await f.reply({ status: 'error', reason: 'browser_error' })
  post.channels.xhs.platformWorkId = 'replacement'
  const state = f.service.request({ action: 'retry', batchId: batch.id })
  const entry = state.batch.entries.find(e => e.platform === 'xhs')
  assert.deepEqual([entry.status, entry.attempts, entry.workIds], ['skipped', 1, ['post']])
  assert.equal(f.jobs.length, 1)
})

test('reader protocol redacts browser diagnostics, retaining the primary cause even if cleanup fails', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'traffic-reader-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const results = []
  t.mock.method(console, 'log', line => results.push(JSON.parse(line.slice('TRAFFIC_PLATFORM_JSON='.length))))
  let failure
  const page = { goto: async () => { throw failure } }
  const original = globalThis.taskSpace
  globalThis.taskSpace = async () => ({ page: () => page, finish: async () => { throw Error('Timeout in cleanup with private path') } })
  t.after(() => { if (original === undefined) delete globalThis.taskSpace; else globalThis.taskSpace = original })
  for (const [platform, cause, reason] of [
    ['channels', Error('Execution context was destroyed while reading https://private.invalid/?token=secret'), 'browser_context_lost'],
    ['xhs', Object.assign(Error('socket at private path'), { code: 'ECONNRESET' }), 'browser_disconnected'],
    ['xhs', Error('permission denied in private account'), 'permission_denied'],
    ['channels', Error('private opaque exception'), 'browser_error'],
  ]) {
    failure = cause
    const file = join(dir, `job-${results.length}.json`)
    writeFileSync(file, JSON.stringify({ platform, mode: 'works', account: 'fixture', works: [{ workId: 'w', title: 'w' }], interactive: false }), { mode: 0o600 })
    const script = new URL('../scripts/traffic-platform.mjs', import.meta.url)
    script.searchParams.set('job', file)
    await import(script.href)
    assert.deepEqual(results.at(-1), { status: 'error', reason })
  }
})

test('first collection imports only supplied 30-day history, preserves live totals and ignores conflicting days', async t => {
  const f = fixture(t, [work('post','xhs',{platformWorkId:'id'})])
  const follower = { account:'fixture', accountId:'A', capturedAt:new Date(startTime).toISOString(), source:'fans', total:20,
    history:[{date:'2026-05-01',total:888},{date:'2026-05-02',total:0},{date:'2026-05-31',total:17},
      {date:'2026-05-04',total:1},{date:'2026-05-04',total:2},{date:'2026-06-01',total:111},{date:'2026-06-02',total:200}] }
  f.start('xhs')
  await f.ok([row('id','post')],{accountId:'A',follower})
  assert.deepEqual(f.service.followerSnapshots().map(p=>[p.date,p.total]),[['2026-06-01',20],['2026-05-31',17],['2026-05-02',0]])
  f.advance(24);f.start('xhs')
  await f.ok([row('id','post')],{accountId:'A',follower:{...follower,total:21,capturedAt:new Date(startTime+24*hour).toISOString()}})
  assert.deepEqual(f.service.followerSnapshots().map(p=>p.total),[21,20,17,0])
})
test('改平台标题后保留已关联的笔记 ID，复盘不串到旧标题的另一篇笔记',async t=>{
 const post=work('原题','xhs'),f=fixture(t,[post]);f.start('xhs',{mode:'account'})
 await f.ok([row('first','原题')],{accountId:'A'});assert.equal(f.service.state().accounts[0].items[0].workId,'原题')
 post.channels.xhs.platformTitle='新标题';f.advance(1);f.start('xhs',{mode:'account'})
 await f.ok([row('first','再次改名'),row('second','新标题')],{accountId:'A'})
 assert.deepEqual(f.service.state().accounts[0].items.map(i=>i.workId),['原题',null]);assert.equal(f.service.mergeSnapshots(f.data).length,2)
})
