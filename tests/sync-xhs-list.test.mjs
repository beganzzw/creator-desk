import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { collectXhsList, parseXhsCard, readXhsList } from '../scripts/sync-xhs-list.mjs'

const job = { account: '测试', nativeId: 'a'.repeat(24) }
const binding = { ...job, version: 1, id: 'test', platform: 'xhs', nativeType: 'xhs.user', profileId: 'bound',
  profileName: '测试环境', displayName: job.account, revision: 1, verifiedAt: '2026-01-01' }
const cardId = 'b'.repeat(24)

test('only explicit labels classify status, never title, time alone or missing metadata', () => {
  for (const [label, expected] of [['已发布','published'],['发布于 2026-01-02 09:00','published'],['定时发布于 2026-01-02 09:00','scheduled'],
    ['审核中','reviewing'],['审核未通过','failed'],['定时发布失败','failed'],['未发布','unknown'],['已删除','unknown'],['2026-01-01 09:00','unknown']]) {
    assert.equal(parseXhsCard({ title: '已发布', time: label }).status, expected)
  }
  assert.equal(parseXhsCard({ tags: ['已发布','审核中'] }).status, 'unknown')
  assert.deepEqual(parseXhsCard({ id: 'wrong', type: 'other', duration: '01:02' }), { id: null, title: null, time: null,
    timeText: null, statusText: null, contentType: null, duration: null, durationSeconds: null, status: 'unknown' })
  assert.equal(parseXhsCard({ type: 'video', duration: '1:02:03' }).durationSeconds, 3723)
  assert.equal(parseXhsCard({ type: 'video', duration: '02:65' }).durationSeconds, null)
  assert.equal(parseXhsCard({ type: 'normal' }).contentType, 'image_set')
})

// A read-only DOM double. No real user, storage, network or browser process.
function fixture({ identities = [job.nativeId, job.nativeId], wrongProfile = false, login = false, nativeCard = false, name = job.account, scroll, filter = false, notes, publishedNotes = notes } = {}) {
  const calls = []
  const node = (innerText, map = {}) => ({ innerText, getClientRects: () => [1], querySelectorAll: selector => map[selector] || [] })
  const card = node('', { '.note-card__title': [node('测试笔记')], '.note-card__time': [node('定时发布 2026-01-02 09:00:00')],
    '[class*="duration"]': [node('01:09')] })
  card.getAttribute = key => key === 'data-impression' ? JSON.stringify({ noteTarget: { value: { noteId: cardId, noteType: 'video' } } }) : null
  if (nativeCard) {
    const query=card.querySelectorAll
    card.querySelectorAll=sel=>sel.includes('play_time_wrap')?[node('00:45')]:sel.endsWith('.play')?[node('▶')]:query(sel)
    card.getAttribute=()=>JSON.stringify({noteTarget:{value:{noteId:cardId}}})
  }
  const makeCard = ({ id = cardId, time = '2026-12-29 05:02', labels = [], permission }) => {
    const item = node('', { '.note-card__title': [node('违规、已删除和已恢复正常')], '.note-card__time': [node(time)],
      '.permission_msg': permission ? [node(permission)] : [] })
    const query = item.querySelectorAll
    item.querySelectorAll = selector => selector.includes('.note-card__row--time') ? [node([...labels, time].join('\n'))] : query(selector)
    item.getAttribute = () => JSON.stringify({ noteTarget: { value: { noteId: id } } })
    return item
  }
  const cards = notes ? notes.map(makeCard) : [card], active = node(`全部笔记(${scroll ? 2 : cards.length})`)
  const published = node('已发布')
  published.closest = () => null
  published.click = () => {
    calls.push('filter')
    if (publishedNotes) cards.splice(0, cards.length, ...publishedNotes.map(makeCard))
    else cards.splice(0, 1)
    active.innerText = `已发布(${cards.length})`
  }
  card.scrollIntoView = () => {
    calls.push('scroll')
    if (scroll === 'stuck') return
    const second = node('', { '.note-card__title': [node('同一标题')], '.note-card__time': [node('2026-01-01 08:00')] })
    second.getAttribute = () => JSON.stringify({ noteTarget: { value: { noteId: scroll === 'duplicate' ? cardId : 'c'.repeat(24), noteType: 'normal' } } })
    cards.push(second)
  }
  const list=node('', { '.note-card': cards })
  Object.defineProperty(list,'scrollTop',{set:()=>card.scrollIntoView()})
  const document = node('', { '.user-info .name-box': [node(name)], '.notes-container .tab-list .tab-item--active': [active],
    '.notes-container .tab-list .tab-item': filter ? [node('发布'), published] : [],
    '.notes-container .d-tabs-pane > .content': [list] })
  const page = {
    goto: async url => { calls.push('goto'); assert.equal(url, 'https://creator.xiaohongshu.com/new/note-manager') },
    waitForTimeout: async () => {},
    waitForFunction: async () => calls.push('wait'),
    evaluate: async (fn, arg) => {
      calls.push(fn.name)
      return runInNewContext(`(${fn})(arg)`, { arg, document, URL, AbortSignal, getComputedStyle: () => ({ visibility: 'visible' }),
        location: new URL('https://creator.xiaohongshu.com/' + (login ? 'login' : 'new/note-manager')),
        fetch: async (path, opts) => {
          assert.equal(path, '/api/galaxy/user/info'); assert.equal(opts.method, 'GET')
          return { ok: true, json: async () => ({ code: 0, data: { userName: job.account, userId: identities.shift() } }) }
        } })
    }
  }
  let entry
  return { calls, profiles: async () => ['default','bound'].map(id => ({ id, name: id, isDefault: id === 'default' })),
    listTaskSpaces: async () => [entry], taskSpace: async (name, { profileId }) => {
      calls.push(profileId)
      entry = { id: 8, name, profileId: wrongProfile ? 'other' : profileId, ownership: 'agent' }
      return { spaceId: 8, page: label => { assert.equal(label, 'p1'); return page },
        finish: async options => { assert.deepEqual(options, { keep: [] }); calls.push('finish') } }
    } }
}

for (const [profileId, input] of [['default', job], ['bound', { accountBinding: binding }]]) {
  test(`reads verified ${profileId} profile and closes only its own space`, async () => {
    const runtime = fixture(), result = await collectXhsList(input, runtime)
    assert.deepEqual(runtime.calls, [profileId,'goto','identityView','wait','readView','readView','identityView','finish'])
    assert.deepEqual(result.identity, { profileId, nativeType: 'xhs.user', nativeId: job.nativeId })
    assert.equal(result.complete, true)
    assert.equal(result.rows.length, 1)
    const row = result.rows[0]
    assert.deepEqual([row.id,row.title,row.contentType,row.time,row.durationSeconds,row.status], [cardId,'测试笔记','video','2026-01-02 09:00:00',69,'scheduled'])
  })
}

test('scrolls to total and confirms only matching IDs through the published filter', async () => {
  const runtime = fixture({ scroll: 'more', filter: true })
  const { rows, complete } = await collectXhsList(job, runtime)
  assert.equal(complete, true)
  assert.equal(runtime.calls.filter(c => c === 'filter').length, 1)
  assert.deepEqual(Array.from(rows, r => r.status), ['scheduled', 'published'])
  assert.equal(rows[1].verifiedBy, '已发布')
  for (const scroll of ['stuck', 'duplicate']) assert.equal((await collectXhsList(job, fixture({ scroll }))).complete, false)
})

test('monitor 只采信卡片状态和权限，按平台 ID 合并并保留全部页独有的异常', async () => {
  const notes = [
    { permission: '仅自己可见' }, { labels: ['笔记违规', '不予推荐'] }, { labels: ['已下架'] },
    { labels: ['已删除'] }, { labels: ['定时发布'] }, { labels: ['已置顶', '原创'], time: '2026年12月28日 18:20' },
    { labels: ['笔记状态正常'] }, { labels: ['已恢复正常'] }, {}, { labels: ['审核中'] }
  ].map((note, i) => ({ ...note, id: String(i).repeat(24) }))
  const publishedNotes = notes.filter((_, i) => ![2, 3, 8, 9].includes(i)).reverse()
  const { rows, complete } = await collectXhsList({ accountBinding: binding, monitor: true }, fixture({ notes, publishedNotes, filter: true }))
  assert.equal(complete, true)
  assert.deepEqual(rows.map(r => r.id), notes.map(n => n.id))
  assert.deepEqual(rows.map(r => r.monitor), [
    { flags: ['private'], evidence: '仅自己可见', clear: false },
    { flags: ['violation', 'limited'], evidence: '笔记违规 不予推荐', clear: false },
    { flags: ['removed'], evidence: '已下架', clear: false }, { flags: ['deleted'], evidence: '已删除', clear: false }, null,
    { flags: [], evidence: '已发布', clear: false }, { flags: [], evidence: '笔记状态正常', clear: true },
    { flags: [], evidence: '已恢复正常', clear: true }, null, null
  ])
})

test('monitor 保留明确违规标签附带的原因', async () => {
  const notes = [{ id:cardId, labels:['违规：品牌推广', '限制推荐'] }]
  const { rows } = await collectXhsList({...job,monitor:true},fixture({notes}))
  assert.deepEqual(rows[0].monitor,{flags:['violation','limited'],evidence:'违规：品牌推广 限制推荐',clear:false})
})

test('monitor 不将推测、可见范围、单项恢复或未知状态判定为违规或整体正常', async () => {
  const notes = ['涉嫌违规', '仅粉丝可见', '已恢复推荐', '已恢复展示', '已恢复公开', '已解除限制', '已恢复', '推荐正常', '状态待确认', '未违规']
    .map((permission, i) => ({ id: String(i).repeat(24), permission }))
  notes.push({ id: cardId, permission: '正常' })
  const input = { ...job, monitor: true }
  const { rows } = await collectXhsList(input, fixture({ notes, filter: true }))
  assert.deepEqual(rows.map(r => r.monitor), notes.map(() => null))
  const conflict = await collectXhsList(input, fixture({ notes: [{ labels: ['状态正常'] }], publishedNotes: [{ permission: '仅自己可见' }], filter: true }))
  assert.deepEqual(conflict.rows[0].monitor, { flags: ['private'], evidence: '状态正常 仅自己可见', clear: false })
})

test('monitor 翻页核实普通笔记，拒绝账号切换，默认回执不带监控字段', async () => {
  const input = { ...job, monitor: true }
  const { rows } = await collectXhsList(input, fixture({ scroll: 'more', filter: true }))
  assert.deepEqual(rows, [{ id: cardId, monitor: null }, { id: 'c'.repeat(24), monitor: { flags: [], evidence: '已发布', clear: false } }])
  await assert.rejects(collectXhsList(input, fixture({ identities: [job.nativeId, cardId] })), /account_mismatch/)
  const receipt = await collectXhsList(job, fixture({ notes: [{}], filter: true }))
  assert.equal(receipt.rows[0].status, 'published')
  assert.equal('monitor' in receipt.rows[0], false)
})

test('reject missing and contradictory identities before launching', async () => {
  for (const input of [{ account: job.account }, { ...job, nativeId: 'bad' }, { ...job, accountBinding: {} },
    { ...job, accountBinding: { ...binding, nativeId: cardId } }, { ...job, profileId: 'other' }]) await assert.rejects(readXhsList(input), /invalid_input/)
})

test('no rows on login, profile mismatch, name mismatch or changed native ID', async () => {
  for (const [options, expected] of [[{ login: true }, /login_required/], [{ wrongProfile: true }, /task_space_profile_mismatch/],
    [{ name: 'other' }, /account_unverified/], [{ identities: [cardId] }, /account_mismatch/],
    [{ identities: [job.nativeId, cardId] }, /account_mismatch/]]) {
    const beforeRead = options.login || options.wrongProfile || options.identities?.[0] === cardId
    const runtime = fixture(options)
    await assert.rejects(collectXhsList(job, runtime), expected)
    assert.equal(runtime.calls.at(-1), 'finish')
    if (beforeRead) assert.ok(!runtime.calls.includes('readView'))
  }
})

test('native video card without noteType has player and clock', async()=>{
  const {rows}=await collectXhsList(job,fixture({nativeCard:true}))
  assert.equal(rows[0].contentType,'video');assert.equal(rows[0].durationSeconds,45)
})

test('定时发布与审核中可以同时存在，冲突或时间不明仍不确认',()=>{
  const card={tags:['审核中','定时发布'],time:'2099-12-20 06:00'}
  assert.equal(parseXhsCard(card).status,'scheduled')
  assert.equal(parseXhsCard(card).reviewStatus,'reviewing')
  const approved=parseXhsCard({...card,tags:['审核通过','定时发布','上传完成']})
  assert.deepEqual([approved.status,approved.time,approved.reviewStatus,approved.uploadStatus],['scheduled',card.time,'approved','uploaded'])
  assert.equal(parseXhsCard({tags:['审核未通过']}).reviewStatus,'failed')
  assert.equal(parseXhsCard({tags:['发布失败']}).reviewStatus,undefined)
  assert.equal(parseXhsCard({tags:['已发布']}).uploadStatus,undefined)
  const scheduled = parseXhsCard({...card,tags:[...card.tags,'提交时间：2025-01-01 16:30']})
  assert.deepEqual([scheduled.status,scheduled.time,scheduled.reviewStatus],['scheduled',card.time,'reviewing'])
  assert.equal(parseXhsCard({...card,time:''}).status,'unknown')
  assert.equal(parseXhsCard({tags:['已发布','审核未通过（详情）']}).status,'unknown')
  for(const extra of ['已发布','审核通过','审核未通过','定时发布已取消','2099-12-20 06:01']) {
    assert.equal(parseXhsCard({...card,tags:[...card.tags,extra]}).status,'unknown')
  }
})

test('手动继续核对接管扫码登录交还的空间，成功后关闭并清理旧登录页', async () => {
  const calls = [], spaces = []
  let loggedIn = false, seq = 10
  const node = (innerText, map = {}) => ({ innerText, getClientRects: () => [1], querySelectorAll: selector => map[selector] || [] })
  const card = node('', { '.note-card__title': [node('测试笔记')], '.note-card__time': [node('定时发布 2026-01-02 09:00:00')],
    '[class*="duration"]': [node('01:09')] })
  card.getAttribute = () => JSON.stringify({ noteTarget: { value: { noteId: cardId, noteType: 'video' } } })
  const document = node('', { '.user-info .name-box': [node(job.account)],
    '.notes-container .tab-list .tab-item--active': [node('全部笔记(1)')],
    '.notes-container .d-tabs-pane > .content': [node('', { '.note-card': [card] })] })
  const page = {
    goto: async () => { calls.push('goto') },
    waitForTimeout: async () => {},
    waitForFunction: async () => calls.push('wait'),
    evaluate: async (fn, arg) => {
      calls.push(fn.name)
      return runInNewContext(`(${fn})(arg)`, { arg, document, URL, AbortSignal, getComputedStyle: () => ({ visibility: 'visible' }),
        location: new URL('https://creator.xiaohongshu.com/' + (loggedIn ? 'new/note-manager' : 'login')),
        fetch: async () => ({ ok: true, json: async () => ({ code: 0, data: { userName: job.account, userId: job.nativeId } }) }) })
    }
  }
  const task = row => ({
    get spaceId() { return row.id },
    page: label => { assert.equal(label, 'p1'); return page },
    handOff: async () => { calls.push('handoff'); row.ownership = 'agentDelegatedToUser' },
    finish: async options => { assert.deepEqual(options, { keep: [] }); calls.push('finish'); spaces.splice(spaces.indexOf(row), 1) }
  })
  const runtime = {
    profiles: async () => [{ id: 'default', name: 'default', isDefault: true }],
    listTaskSpaces: async () => spaces.slice(),
    taskSpace: async (name, { profileId }) => {
      calls.push('taskSpace')
      const row = { id: ++seq, name, profileId, ownership: 'agent', createdBy: 'agent' }
      spaces.push(row)
      return task(row)
    },
    takeOverTaskSpace: async id => {
      calls.push('takeOver:' + id)
      const row = spaces.find(s => s.id === id)
      assert.equal(row.ownership, 'agentDelegatedToUser')
      row.ownership = 'agent'
      return task(row)
    }
  }
  await assert.rejects(collectXhsList({ ...job, interactive: true }, runtime), /login_required/)
  assert.equal(spaces.length, 1)
  assert.equal(spaces[0].ownership, 'agentDelegatedToUser')
  // Another handed-off login page from an earlier attempt is also closed once the check succeeds.
  spaces.push({ id: 3, name: '小红书笔记只读核对 stale', profileId: 'default', ownership: 'agentDelegatedToUser', createdBy: 'agent' })
  loggedIn = true
  calls.length = 0
  const result = await collectXhsList({ ...job, interactive: true }, runtime)
  assert.equal(result.rows.length, 1)
  assert.equal(calls.includes('taskSpace'), false)
  assert.ok(calls.includes('takeOver:' + seq))
  assert.equal(spaces.length, 0)
})
