import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { createWorkComments } from '../work-comments.mjs'
import { readComments, validateCommentJob } from '../scripts/work-comment-reader.mjs'

const videoId = '7712345678901234567', url = `https://www.douyin.com/video/${videoId}`
const selection = { workId: 'vlog-day10', platform: 'douyin' }
const account = '测试账号'
const channel = () => ({ status: 'published', account, url })
const work = (id = selection.workId, douyin = channel()) => ({ id, channels: { douyin } })
const snapshot = () => ({ ...selection, platformWorkId: videoId, account, match: 'id' })
const item = (id, replyCount = 0) => ({ id, text: `正文 ${id}`, author: '读者', isAuthor: false,
  createdAt: '2026-06-10T12:00:00+08:00', replyCount, canLoadReplies: replyCount > 0, replies: [] })
const page = (items, nextCursor = null) => ({ items, hasMore: nextCursor !== null, nextCursor, source: '抖音评论' })
function fixture(t, options = {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const data = { works: [work()], snapshots: [snapshot(), snapshot()] }
  const calls = [], pages = []
  const service = createWorkComments({ db, catalog: () => data, accountBinding: options.accountBinding, reader(input) {
    calls.push(input)
    const response = pages.shift()
    assert.ok(response, 'unexpected provider call')
    if (response instanceof Error) throw response
    return response
  } })
  const get = async () => (await service.request('GET', selection)).body
  const post = async (action, fields) => (await service.request('POST', { ...selection, action, ...fields })).body
  return { get, post, calls, pages, data, db, service }
}

const bindingSnapshot = (extra = {}) => ({ version: 1, id: 'comment-account-B', platform: 'douyin', account,
  profileId: 'profile-B', profileName: 'Profile B', nativeType: 'douyin.uid', nativeId: '7123456789012345678',
  displayName: account, verifiedAt: '2026-06-10 12:00:00', revision: 1, ...extra })

const due = (day, count, extra = {}) => ({ ...selection, account, publishedAt: '2026-06-01',
  capturedAt: `2026-06-${String(day).padStart(2, '0')} 12:00:00`, count, ...extra })
const boundFixture = t => fixture(t, { accountBinding: (_, name) => name === account ? bindingSnapshot() : null })

test('refreshDue persists Beijing day claims, defers same-day changes and ignores stale or unchanged snapshots', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-comments-due-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const calls = []
  async function refresh(input) {
    const db = new DatabaseSync(join(dir, 'desk.sqlite'))
    try {
      const service = createWorkComments({ db, catalog: () => ({ works: [work()] }), accountBinding: () => bindingSnapshot(),
        reader(job) { calls.push(job); return page([item(String(calls.length))]) } })
      return await service.refreshDue(input)
    } finally { db.close() }
  }
  assert.equal((await refresh(due(1, 0))).reason, 'zero')
  assert.equal((await refresh(due(1, 1, { capturedAt: '2026-06-01T15:59:00Z' }))).status, 'ok')
  assert.equal((await refresh(due(1, 2, { capturedAt: '2026-06-01 23:59:30.000' }))).reason, 'daily_limit')
  assert.equal((await refresh(due(2, 2, { capturedAt: '2026-06-01T16:00:00Z' }))).status, 'ok')
  assert.equal((await refresh(due(3, 2))).reason, 'unchanged')
  assert.equal((await refresh(due(2, 9))).reason, 'stale')
  assert.equal((await refresh(due(10, 0))).reason, 'zero')
  assert.equal((await refresh(due(11, 2))).status, 'ok')
  assert.equal(calls.length, 3)
  assert.ok(calls.every(job => job.accountBinding.profileId === 'profile-B' && job.cursor === null && job.commentId === null))
})

test('refreshDue requires a verified target, account and valid snapshot, old notes start with a baseline', async t => {
  const f = boundFixture(t), refresh = f.service.refreshDue
  for (const patch of [{ account: '其他账号' }, { platform: 'xhs' }, { workId: 'missing' }, { count: -1 }, { count: '1' },
    { count: null }, { count: 1.5 }, { capturedAt: '2026-02-31' }, { publishedAt: '2026-07-01' }]) {
    assert.notEqual((await refresh(due(1, 2, patch))).status, 'ok')
  }
  assert.equal((await fixture(t).service.refreshDue(due(1, 1))).status, 'manual')
  f.data.snapshots[0].accountIdentity = bindingSnapshot({ nativeId: '987' })
  assert.equal((await refresh(due(1, 1))).status, 'manual')
  const platform = 'douyin__image_set', note = url.replace('/video/', '/note/').replace(videoId, '12345')
  f.data.works[0].channels[platform] = { ...channel(), url: note }
  assert.equal((await refresh(due(12, 4, { platform }))).reason, 'baseline')
  assert.equal((await refresh(due(13, 4, { platform }))).reason, 'unchanged')
  assert.equal(f.calls.length, 0)
  f.pages.push(page([item('note')]))
  assert.equal((await refresh(due(14, 5, { platform }))).status, 'ok')
  assert.equal(f.calls[0].url, note)
  assert.equal((await f.service.request('GET', { ...selection, platform })).body.items[0].id, 'note')
  assert.equal((await f.get()).status, 'idle')
})

test('automatic first page preserves older roots, loaded replies and both manual cursor positions', async t => {
  const f = boundFixture(t)
  f.pages.push(page([item('a', 2)], 'first'), page([item('b')], 'root'), page([item('r1')], 'thread'))
  await f.post('refresh'); await f.post('more'); await f.post('replies', { commentId: 'a' })
  f.pages.push(page([item('c'), item('a')], 'different'))
  assert.equal((await f.service.refreshDue(due(2, 4))).status, 'ok')
  const cached = await f.get()
  assert.deepEqual(cached.items.map(i => i.id), ['c', 'a', 'b'])
  assert.equal(cached.items[1].replies[0].id, 'r1')
  for (const [index, response] of [page([]), Error('timeout'), page([{ id: 'broken' }])].entries()) {
    f.pages.push(response)
    assert.equal((await f.service.refreshDue(due(3 + index, 5 + index))).status, 'manual')
    assert.deepEqual(await f.get(), cached)
  }
  f.pages.push(page([item('d')]), page([item('r2')]))
  await f.post('more')
  const full = await f.post('replies', { commentId: 'a' })
  assert.deepEqual(f.calls.slice(-2).map(job => job.cursor), ['root', 'thread'])
  assert.deepEqual(full.items[1].replies.map(i => i.id), ['r1', 'r2'])
})

test('automatic login failure pauses the UID across works and services until a successful manual read', async t => {
  const f = boundFixture(t)
  f.data.works.push(work('other', { ...channel(), url: url.replace(videoId, '123') }))
  f.pages.push(Error('login_required'))
  assert.equal((await f.service.refreshDue(due(1, 2))).reason, 'login_required')
  const other = createWorkComments({ db: f.db, catalog: () => f.data, accountBinding: () => bindingSnapshot(),
    reader() { f.calls.push('other'); return page([item('other')]) } })
  const next = due(2, 3, { workId: 'other' })
  assert.equal((await other.refreshDue(next)).reason, 'login_required')
  f.pages.push(Error('请登录'), page([item('a')]))
  assert.equal((await f.post('refresh')).status, 'error')
  assert.equal((await other.refreshDue(next)).reason, 'login_required')
  assert.equal((await f.post('refresh')).status, 'ok')
  assert.equal((await other.refreshDue(next)).status, 'ok')
  assert.equal(f.calls.length, 4)
})

test('automatic reads share the busy guard and discard results after identity changes', async t => {
  const binding = bindingSnapshot(), f = fixture(t, { accountBinding: () => binding })
  const gate = Promise.withResolvers()
  f.pages.push(gate.promise)
  const pending = f.service.refreshDue(due(1, 1))
  assert.equal(f.service.active(), true)
  assert.equal((await f.service.refreshDue(due(2, 2))).reason, 'busy')
  assert.equal((await f.post('refresh')).status, 'busy')
  binding.nativeId = '123456'
  gate.resolve(page([item('wrong')]))
  assert.equal((await pending).status, 'manual')
  assert.equal((await f.get()).status, 'idle')
  assert.equal(f.service.active(), false)
})

test('a concurrent service cannot repeat the automatic claim and its manual write wins over a late result', async t => {
  const f = boundFixture(t), gate = Promise.withResolvers()
  const other = createWorkComments({ db: f.db, catalog: () => f.data, accountBinding: () => bindingSnapshot(),
    reader: () => page([item('manual')], 'next') })
  f.pages.push(gate.promise)
  const pending = f.service.refreshDue(due(1, 2))
  assert.equal((await other.refreshDue(due(1, 2))).reason, 'stale')
  assert.equal((await other.refreshDue(due(1, 3, { capturedAt: '2026-06-01 14:00' }))).reason, 'daily_limit')
  const saved = await other.request('POST', { ...selection, action: 'refresh' })
  gate.resolve(page([item('late')]))
  assert.equal((await pending).reason, 'busy')
  const view = await f.get()
  assert.deepEqual(view.items, saved.body.items)
  assert.equal(view.hasMore, true)
})

test('automatic reads leave a legacy manual cache untouched until its identity is verified manually', async t => {
  let binding = null
  const f = fixture(t, { accountBinding: () => binding })
  f.pages.push(page([item('legacy')], 'manual-cursor'))
  await f.post('refresh')
  const before = await f.get()
  binding = bindingSnapshot()
  assert.equal((await f.service.refreshDue(due(1, 2))).reason, 'identity')
  assert.equal(f.calls.length, 1)
  assert.deepEqual(await f.get(), before)
})

// The entry module runs against synthetic SDK/Page methods, without an Ego process or network.
function browserFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-comment-profile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const calls = [], results = []
  let plan, sequence = 0, metadata
  t.mock.method(console, 'log', line => {
    assert.ok(line.startsWith('WORK_COMMENT_RESULT='))
    results.push(JSON.parse(line.slice('WORK_COMMENT_RESULT='.length)))
  })
  const makePage = label => {
    let location
    return {
      async goto(url) { calls.push(['goto',label,url]); location = new URL(url) },
      async waitForSelector() {}, async waitForFunction() {},
      async close() { calls.push(['close',label]) },
      async evaluate(fn, arg) {
        calls.push(['evaluate',label,fn.name])
        if (fn.name === 'inspectPage') {
          calls.push(['publicAccount',arg.account])
          assert.equal(arg.account,plan.name ?? account)
          if (!plan.publicDOM) return { items:[item('123')],ended:true }
          const visible = {getClientRects:() => [1]}
          const owner = {...visible,innerText:plan.publicName ?? plan.name,origin:'https://www.douyin.com',pathname:'/user/MS4w_public_owner'}
          const composer = {...visible,origin:'https://www.douyin.com',pathname:plan.wrongComposer ? '/user/MS4w_someone_else' : owner.pathname}
          const detail = {querySelectorAll:() => [owner]}
          const list = {...visible,closest:() => detail,querySelectorAll:() => [],parentElement:{querySelectorAll:() => [composer]},
            children:[{...visible,innerText:'暂无评论',matches:() => false,querySelector:() => null}]}
          return structuredClone(runInNewContext(`(${fn})(arg)`,{arg,location,document:{querySelectorAll:() => [list]},
            getComputedStyle:() => ({visibility:'visible'})}))
        }
        assert.equal(fn.name,'identityView')
        const fetch = async (path, options) => {
          assert.equal(location.origin,'https://creator.douyin.com')
          assert.equal(path,'/web/api/media/user/info/')
          assert.equal(options.method,'GET')
          calls.push(['creatorUID',label])
          return { ok:true,status:200,json:async () => ({status_code:0,user:{
            uid:label === 'p2' ? plan.finalUID ?? plan.uid : plan.uid,
            sec_uid:'MS4wLjABAAAA_public_author_namespace',nickname:plan.name ?? account,
          }}) }
        }
        return structuredClone(await runInNewContext(`(${fn})(arg)`, {
          arg, location, URL, AbortSignal, fetch, document:{querySelectorAll:() => []},
        }))
      },
    }
  }
  for (const [key, value] of Object.entries({
    profiles: async () => { calls.push(['profiles']); return plan.profiles ?? [{id:'profile-B',name:'Renamed Profile B',isDefault:false}] },
    listTaskSpaces: async () => { calls.push(['listTaskSpaces']); return [{...metadata,profileId:plan.actualProfile ?? metadata.profileId}] },
    taskSpace: async (name, options) => {
      calls.push(['taskSpace',options])
      metadata = {id:77,name,profileId:options?.profileId ?? 'default',ownership:'agent'}
      return { spaceId:77,page:() => makePage('p1'),newPage:async () => {calls.push(['newPage']);return makePage('p2')},
        finish:async () => {calls.push(['finish'])} }
    },
  })) {
    const original = globalThis[key]
    globalThis[key] = value
    t.after(() => { if (original === undefined) delete globalThis[key]; else globalThis[key] = original })
  }
  return { calls, async run(binding = bindingSnapshot(), options = {}) {
    plan = {uid:bindingSnapshot().nativeId,...options}
    const file = join(dir,`input-${++sequence}.json`)
    writeFileSync(file,JSON.stringify({videoId,account:binding?.account ?? account,url,scope:'fixture',commentId:'',after:'',
      ...(binding != null && {accountBinding:binding,sourceAccount:options.sourceAccount ?? account})}),{mode:0o600})
    const worker = new URL('../scripts/work-comment-reader.mjs',import.meta.url)
    worker.searchParams.set('input',file)
    await import(worker.href)
    return results.at(-1)
  } }
}

test('receipt rename forwards verified identity, reuses the old cache and stores the binding canonical name', async t => {
  const binding = bindingSnapshot(), identity = {nativeType:binding.nativeType,nativeId:binding.nativeId,profileId:binding.profileId}
  const lookups = []
  let current = null
  const f = fixture(t,{accountBinding(platform,name,observed) {
    lookups.push({platform,name,observed})
    return current && (name===account || observed?.nativeId===binding.nativeId) ? current : null
  }})
  f.pages.push(page([item('old')],'next'))
  await f.post('refresh')
  const legacy = f.db.prepare('SELECT payload FROM work_comments').get().payload
  Object.assign(f.data.works[0].channels.douyin,{account:'新昵称 B',configuredAccount:account,accountIdentity:identity})
  current = binding
  assert.equal((await f.get()).status,'cached')
  assert.equal(f.db.prepare('SELECT payload FROM work_comments').get().payload,legacy,'GET never backfills old cache identity')
  f.pages.push({...page([item('new')]),account,observedAccount:'新昵称 B'})
  const loaded = await f.post('more')
  assert.deepEqual(loaded.items.map(i=>i.id),['old','new'])
  const job = f.calls.at(-1)
  assert.equal(job.account,account); assert.equal(job.sourceAccount,'新昵称 B'); assert.deepEqual(job.accountIdentity,identity)
  assert.equal(job.accountBinding.profileId,binding.profileId)
  assert.ok(lookups.some(call=>call.name==='新昵称 B' && call.observed?.nativeId===binding.nativeId))
  assert.equal(f.db.prepare('SELECT account FROM work_comments').get().account,account)
  const saved = JSON.parse(f.db.prepare('SELECT payload FROM work_comments').get().payload)
  assert.equal(saved.sourceAccount,'新昵称 B'); assert.equal(saved.observedAccount,'新昵称 B')
  assert.deepEqual(saved.accountIdentity,identity)
})

test('alias merge keeps cache and per-parent old cursor namespaces while canonicalizing each new job', async t => {
  const binding = bindingSnapshot({account:'Canonical B'})
  let current = null
  const f = fixture(t,{accountBinding(platform,name) {return current && [account,'Canonical B'].includes(name) ? current : null}})
  const scope = name => createHash('sha256').update(JSON.stringify([videoId,name,''])).digest('hex').slice(0,24)
  const cursor = `${scope(account)}.123`
  f.pages.push(page([item('123',1)],cursor))
  await f.post('refresh')
  current = binding
  f.pages.push(page([item('456')]))
  await f.post('replies',{commentId:'123'})
  assert.equal(f.calls.at(-1).account,'Canonical B'); assert.equal(f.calls.at(-1).sourceAccount,account)
  const stored = JSON.parse(f.db.prepare('SELECT payload FROM work_comments').get().payload)
  assert.equal(stored.page.cursor,cursor); assert.equal(stored.page.scopeAccount,account)
  f.pages.push(page([item('789')]))
  const more = await f.post('more')
  assert.deepEqual(more.items.map(i=>i.id),['123','789'])
  assert.equal(f.calls.at(-1).cursorAccount,account)
  const job = validateCommentJob(f.calls.at(-1))
  assert.equal(job.account,'Canonical B'); assert.equal(job.after,'123'); assert.equal(job.scope,scope('Canonical B'))
  assert.throws(()=>validateCommentJob({...f.calls.at(-1),cursor:`foreign.123`}),/不匹配/)
  assert.equal((await f.get()).status,'cached')
})

test('renamed public author still requires the creator current name and the exact signed-in composer profile', async t => {
  const f = browserFixture(t), binding = bindingSnapshot({account:'Canonical A'})
  const options = {name:'当前昵称 B',sourceAccount:'旧 alias',publicDOM:true}
  const read = await f.run(binding,options)
  assert.equal(read.error,undefined)
  assert.deepEqual(read.result.items,[])
  assert.equal(read.result.account,'Canonical A'); assert.equal(read.result.sourceAccount,'旧 alias'); assert.equal(read.result.observedAccount,'当前昵称 B')
  assert.match((await f.run(binding,{...options,wrongComposer:true})).error,/当前评论区身份无法匹配/)
  assert.match((await f.run(binding,{...options,publicName:'别人的作品'})).error,/当前作品作者/)
})

test('conflicting verified native identities stay unavailable even when their labels are identical', async t => {
  const binding = bindingSnapshot(), identity = {nativeType:binding.nativeType,nativeId:binding.nativeId,profileId:binding.profileId}
  const f = fixture(t,{accountBinding:() => binding})
  f.data.works[0].channels.douyin.accountIdentity = identity
  f.data.snapshots[0].accountIdentity = {...identity,nativeId:'8123456789012345678'}
  assert.equal((await f.get()).status,'unavailable')
  assert.equal((await f.post('refresh')).status,'unavailable')
  assert.equal(f.calls.length,0)
})

test('only explicit reads snapshot the current binding; cached comments never acquire a browser identity', async t => {
  let selected = null
  const lookups = []
  const f = fixture(t,{accountBinding(platform,name) {lookups.push([platform,name]);return selected}})
  assert.equal((await f.get()).status,'idle')
  assert.equal((await f.post('more')).status,'error')
  assert.deepEqual(lookups,[])
  f.pages.push(page([item('old')],'next'))
  await f.post('refresh')
  assert.equal(Object.hasOwn(f.calls[0],'accountBinding'),false)
  const saved = () => f.db.prepare('SELECT payload FROM work_comments').get().payload
  const legacyCache = saved()
  selected = bindingSnapshot()
  assert.equal((await f.get()).status,'cached')
  assert.equal(saved(),legacyCache)
  assert.equal(lookups.length,1)
  const gate = Promise.withResolvers()
  f.pages.push(gate.promise)
  const pending = f.post('more')
  const pinned = structuredClone(selected)
  selected.profileId = 'replacement-profile'; selected.nativeId = '8123456789012345678'; selected.revision++
  assert.deepEqual(f.calls[1].accountBinding,pinned)
  assert.equal(f.calls[1].cursor,'next')
  await f.get()
  assert.equal(lookups.length,2)
  gate.resolve(page([item('new')]))
  assert.equal((await pending).status,'ok')
  assert.equal(Object.hasOwn(JSON.parse(saved()),'accountBinding'),false)
  f.pages.push(page([]))
  await f.post('refresh')
  assert.deepEqual(f.calls[2].accountBinding,selected)
  assert.deepEqual(lookups,Array.from({length:3},() => ['douyin',account]))
})

test('bound comment reads use Profile B and creator UID, then recheck without navigating the public work Page', async t => {
  const f = browserFixture(t)
  const response = await f.run()
  assert.equal(response.result.items[0].id,'123')
  assert.deepEqual(f.calls.find(c=>c[0]==='taskSpace'),['taskSpace',{profileId:'profile-B'}])
  assert.deepEqual(f.calls.filter(c=>c[0]==='goto'),[
    ['goto','p1','https://creator.douyin.com/creator-micro/home'],['goto','p1',url],
    ['goto','p2','https://creator.douyin.com/creator-micro/home'],
  ])
  assert.deepEqual(f.calls.filter(c=>c[0]==='creatorUID'),[['creatorUID','p1'],['creatorUID','p2']])
  assert.deepEqual(f.calls.filter(c=>c[0]==='close'),[['close','p2']])
  assert.equal(f.calls.at(-1)[0],'finish')
  const before = f.calls.length
  assert.ok((await f.run(null)).result)
  assert.equal(f.calls.slice(before).some(c=>['profiles','listTaskSpaces','creatorUID','newPage'].includes(c[0])),false)
  assert.deepEqual(f.calls.slice(before).find(c=>c[0]==='taskSpace'),['taskSpace',undefined])
})

test('unavailable or wrong Profiles and wrong creator UIDs cannot return comments or fall back to default', async t => {
  const f = browserFixture(t)
  for (const [options,reason] of [[{profiles:[]},'profile_unavailable'],[{actualProfile:'default'},'profile_mismatch'],
    [{actualProfile:''},'profile_unverified'],[{uid:'8123456789012345678'},'account_mismatch']]) {
    const before = f.calls.length
    assert.deepEqual(await f.run(bindingSnapshot(),options),{error:reason})
    const calls = f.calls.slice(before)
    assert.equal(calls.some(c=>c[0]==='goto' && c[2]===url),false)
    if (reason==='profile_mismatch' || reason==='profile_unverified') assert.equal(calls.some(c=>c[0]==='finish'),false)
    if (reason==='profile_unavailable') assert.equal(calls.some(c=>c[0]==='taskSpace'),false)
  }
  const before = f.calls.length
  assert.deepEqual(await f.run(bindingSnapshot(),{finalUID:'8123456789012345678'}),{error:'account_mismatch'})
  assert.deepEqual(f.calls.slice(before).filter(c=>c[0]==='close'),[['close','p2']])
  await assert.rejects(readComments({videoId,account,url,accountBinding:bindingSnapshot({nativeType:'douyin.sec_uid',nativeId:'MS4w-public'})}),/invalid_job/)
})

test('verifies the current published work, native ID, URL and account before every read', async t => {
  const f = fixture(t)
  assert.deepEqual(await f.get(), { items: [], status: 'idle', message: '尚未读取评论。', hasMore: false, source: '', updatedAt: null, url })
  f.data.works[0].channels.douyin.url += '?share=local'
  assert.equal((await f.get()).url, url)
  const note = url.replace('/video/', '/note/')
  f.data.works[0].channels.douyin.url = note + '?share=local'
  assert.equal((await f.get()).url, note)
  for (const patch of [{ account: '另一账号' }, { configuredAccount: '其他' }, { status: 'prepared' }, { platformWorkId: '123' },
    { platformWorkId: Number(videoId) }, { url: `https://www.douyin.com.attacker.test/video/${videoId}` },
    { url: `https://www.douyin.com@elsewhere.example/video/${videoId}` }, { url: `https://creator.douyin.com/${videoId}` }]) {
    f.data.works = [work(selection.workId, { ...channel(), ...patch })]
    assert.equal((await f.post('refresh')).status, 'unavailable')
  }
  f.data.works = [work()]
  f.data.snapshots.push({ ...snapshot(), platformWorkId: '123' })
  assert.equal((await f.get()).status, 'unavailable')
  f.data.snapshots = [snapshot()]
  f.data.works.push(work('duplicate'))
  assert.equal((await f.get()).status, 'unavailable')
  f.data.works = [work()]
  f.data.snapshots.push({ ...snapshot(), workId: 'another' })
  assert.equal((await f.get()).status, 'unavailable')
  f.data.works = [work(selection.workId, { status: 'published', account })]
  f.data.snapshots = [snapshot(), snapshot()]
  assert.equal((await f.get()).url, url)
  f.data.snapshots[0].match = f.data.snapshots[1].match = 'exact_title'
  assert.equal((await f.post('refresh')).status, 'unavailable')
  f.data.snapshots = []
  f.data.works = [work(selection.workId, { status: 'published', url, configuredAccount: account })]
  assert.equal((await f.get()).status, 'unavailable')
  assert.equal(f.calls.length, 0)
})

test('root and reply pages use independent private cursors and deduplicate overlapping IDs', async t => {
  const f = fixture(t)
  f.pages.push(page([item('a', 3), item('a', 3)], 'root2'), page([item('r1'), item('r1')], 17),
    page([item('a', 3), item('b')]), page([item('r1'), { ...item('r2'), isAuthor: true }]))
  assert.equal((await f.post('refresh')).status, 'ok')
  await f.post('replies', { commentId: 'a' })
  const roots = await f.post('more')
  assert.equal(roots.hasMore, false)
  assert.deepEqual(roots.items.map(i => i.id), ['a', 'b'])
  assert.equal(roots.items[0].hasMoreReplies, true)
  assert.equal(roots.items[0].replies.length, 1)
  const full = await f.post('replies', { commentId: 'a' })
  assert.deepEqual(full.items[0].replies.map(r => [r.id, r.isAuthor]), [['r1', false], ['r2', true]])
  assert.equal(full.items[0].hasMoreReplies, false)
  assert.deepEqual(Object.keys(full.items[0]).sort(), [...Object.keys(item('a')), 'hasMoreReplies'].sort())
  assert.deepEqual(Object.keys(full).sort(), ['items', 'status', 'message', 'source', 'updatedAt', 'url', 'hasMore'].sort())
  assert.deepEqual(f.calls, [[null, null], ['a', null], [null, 'root2'], ['a', 17]].map(([commentId, cursor]) => ({ videoId, account, url, commentId, cursor })))
  assert.equal((await f.post('more')).status, 'error')
  for (const id of ['r1', 'foreign', 'a', 'b']) assert.equal((await f.post('replies', { commentId: id })).status, 'error')
  assert.equal(f.calls.length, 4)
  assert.deepEqual((await f.get()).items, full.items)
  f.pages.push(page([]))
  assert.equal((await f.post('refresh')).status, 'empty')
  assert.deepEqual((await f.get()).items, [])
})

test('an expand control without a visible count can load its thread once', async t => {
  const f = fixture(t)
  f.pages.push(page([{ ...item('parent'), canLoadReplies: true }]), page([item('reply')]))
  const roots = await f.post('refresh')
  assert.equal(roots.items[0].hasMoreReplies, true)
  const loaded = await f.post('replies', { commentId: 'parent' })
  assert.equal(loaded.items[0].replies[0].id, 'reply')
  assert.equal(loaded.items[0].hasMoreReplies, false)
})

test('provider errors, malformed pages and cursor loops preserve the last successful cache and retry position', async t => {
  const f = fixture(t)
  f.pages.push(page([item('a', 1)], 'next'))
  const first = await f.post('refresh')
  const row = () => f.db.prepare('SELECT payload FROM work_comments').get().payload
  const saved = row()
  for (const [action, bad] of [['refresh', Error('请登录抖音账号。')], ['more', page([item('b')], 'next')],
    ['more', page([item('b'), { id: 'broken' }])], ['replies', { ...page([]), hasMore: true }]]) {
    f.pages.push(bad)
    const view = await f.post(action, action === 'replies' ? { commentId: 'a' } : {})
    assert.equal(view.status, 'error')
    assert.equal(view.updatedAt, first.updatedAt)
    assert.equal(view.hasMore, true)
    assert.deepEqual(view.items, first.items)
    assert.equal(row(), saved)
    if (bad instanceof Error) assert.equal(view.message, bad.message)
  }
  f.pages.push(page([item('b')]))
  assert.equal((await f.post('more')).items.length, 2)
  assert.equal(f.calls.at(-1).cursor, 'next')
})

test('a concurrent read cannot advance a cursor twice or expose a cache after rebinding', async t => {
  const f = fixture(t)
  f.pages.push(page([item('a')], 'two'))
  await f.post('refresh')
  const gate = Promise.withResolvers()
  f.pages.push(gate.promise)
  const pending = f.post('more')
  assert.equal(f.service.active(), true)
  assert.equal((await f.post('refresh')).status, 'busy')
  assert.equal((await f.get()).items.length, 1)
  f.data.works[0].channels.douyin.account = '新账号'
  f.data.snapshots = []
  assert.deepEqual((await f.get()).items, [])
  gate.resolve(page([item('wrong')]))
  const changed = await pending
  assert.equal(changed.status, 'unavailable')
  assert.deepEqual(changed.items, [])
  assert.equal(f.service.active(), false)
  assert.equal((await f.get()).status, 'idle')
})

test('independent services sharing SQLite cannot overwrite a more recent successful read', async t => {
  const f = fixture(t)
  const gate = Promise.withResolvers()
  f.pages.push(gate.promise)
  const slow = f.post('refresh')
  const other = createWorkComments({ db: f.db, catalog: () => f.data, reader: () => page([item('new')]) })
  await other.request('POST', { ...selection, action: 'refresh' })
  gate.resolve(page([item('old')]))
  const stale = await slow
  assert.equal(stale.status, 'busy')
  assert.deepEqual(stale.items, (await f.get()).items)
  assert.deepEqual(stale.items.map(i => i.id), ['new'])
})

test('HTTP source checks, service stop guard and durable cache use the actual server routes', { timeout: 30_000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'work-comments-')), database = join(dir, 'desk.sqlite')
  let child, origin, db
  async function start() {
    child = fork(join(import.meta.dirname, 'fixtures/publish-watch-server.mjs'), [], {
      execArgv: ['--experimental-test-module-mocks', '--import', new URL('./fixtures/work-comments-reader.mjs', import.meta.url).href],
      env: { ...process.env, CREATOR_DESK_WORKSPACE: dir, CREATOR_DESK_DB: database, CREATOR_DESK_PORT: '0', LOCALAPPDATA: dir, XDG_STATE_HOME: dir },
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    })
    for await (const line of createInterface({ input: child.stdout })) {
      const match = /^洞察\s+(http:\/\/127\.0\.0\.1:\d+)$/.exec(line)
      if (match) { origin = match[1]; return }
    }
    throw Error('测试工作台启动失败。')
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit'); child.kill(); await exited
  }
  t.after(async () => { await stop(); db?.close(); rmSync(dir, { recursive: true, force: true }) })
  await start()
  db = new DatabaseSync(database)
  db.prepare('INSERT INTO works VALUES(?,?,?)').run(selection.workId, 'Day10', '测试')
  db.prepare('INSERT INTO plans VALUES(?,?,?)').run(selection.workId, 'douyin', JSON.stringify({ ...selection, ...channel() }))
  const endpoint = '/api/work-comments', query = endpoint + '?' + new URLSearchParams(selection)
  const post = (fields, headers, signal) => fetch(origin + endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ ...selection, action: 'refresh', ...fields }), signal })
  const get = async path => (await fetch(origin + path)).json()
  for (const foreign of ['https://example.org', 'null', 'chrome-extension://test']) {
    assert.equal((await post({}, { origin: foreign })).status, 403)
    assert.equal((await fetch(origin + query, { headers: { origin: foreign } })).status, 403)
  }
  assert.equal((await fetch(origin + query, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  const invalidHost = httpRequest(origin + query, { headers: { Host: 'untrusted.localhost' } })
  const denied = once(invalidHost, 'response'); invalidHost.end()
  const [res] = await denied; res.resume(); assert.equal(res.statusCode, 403)
  assert.equal((await post({}, { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await post({}, { 'x-desk-run': 'task' })).status, 409)
  for (const fields of [{ url }, { account }, { videoId }, { cursor: 'private' }, { action: 'delete' }, { action: 'replies' }, { platform: 'xhs' }]) {
    assert.equal((await post(fields)).status, 400)
  }
  assert.equal((await fetch(origin + query + '&workId=second')).status, 400)
  assert.equal((await get(query)).status, 'idle')
  const controller = new AbortController()
  const inProvider = once(child, 'message')
  const pending = post({}, {}, controller.signal)
  assert.deepEqual((await inProvider)[0], { videoId, account, url, cursor: null, commentId: null })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal((await get('/api/service')).activeTasks, 1)
  const token = JSON.parse(readFileSync(join(dir, 'creator-desk', `desk-${new URL(origin).port}.control.json`))).token
  assert.equal((await fetch(origin + '/api/service/stop', { method: 'POST', headers: { 'x-desk-control': token } })).status, 409)
  const busy = await post({})
  assert.equal(busy.status, 409)
  assert.equal((await busy.json()).status, 'busy')
  child.send(page([item('private-comment')], 'private-cursor'))
  while ((await get('/api/service')).activeTasks) await new Promise(resolve => setTimeout(resolve, 10))
  const saved = await get(query)
  assert.equal(saved.status, 'cached')
  assert.equal(saved.items[0].id, 'private-comment')
  assert.equal(saved.hasMore, true)
  assert.ok(!JSON.stringify(saved).includes('private-cursor'))
  assert.ok(!JSON.stringify(await get('/api/catalog')).includes('private-comment'))
  await stop(); await start()
  assert.deepEqual(await get(query), saved)
  const nextRead = once(child, 'message')
  const more = post({ action: 'more' })
  assert.equal((await nextRead)[0].cursor, 'private-cursor')
  child.send(page([item('another')]))
  assert.equal((await (await more).json()).items.length, 2)
  const conflict = { ...snapshot(), account: '冲突账号' }
  db.prepare('INSERT INTO traffic_snapshots VALUES(?,?,?,?,?)').run(selection.workId, 'douyin', conflict.account, 1, JSON.stringify(conflict))
  const blocked = await get(query)
  assert.equal(blocked.status, 'unavailable')
  assert.deepEqual(blocked.items, [])
})
