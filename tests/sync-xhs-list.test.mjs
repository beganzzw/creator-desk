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
function fixture({ identities = [job.nativeId, job.nativeId], wrongProfile = false, login = false, nativeCard = false, name = job.account, scroll, filter = false } = {}) {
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
  const cards = [card], active = node(scroll ? '全部笔记(2)' : '全部笔记(1)')
  const published = node('已发布')
  published.closest = () => null
  published.click = () => { calls.push('filter'); active.innerText = '已发布(1)'; cards.splice(0, 1) }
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
