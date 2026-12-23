import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createAccountBindings, receiptIdentityProblem, validAccountBinding, validAccountIdentity } from '../account-bindings.mjs'

const identity = (id = '9007199254740993001', name = '合成账号甲') => ({ nativeType: 'douyin.uid', nativeId: id, name })
const profile = (id = 'synthetic-profile-a') => ({ id, name: id })
function fixture() {
  const db = new DatabaseSync(':memory:')
  const bindings = createAccountBindings(db, () => '2025-01-02 12:00:00')
  const save = (extra = {}) => bindings.save({ platform: 'douyin', account: '合成账号甲', profile: profile(), identity: identity(), expectedRevision: null, ...extra })
  return { db, bindings, save }
}

test('native identity rejects imprecise numeric IDs and keeps a 64-bit UID as text', () => {
  assert.equal(validAccountIdentity('douyin', identity()), true)
  assert.equal(validAccountIdentity('douyin', { nativeType: 'douyin.uid', nativeId: 9007199254740993001 }), false)
  assert.equal(validAccountIdentity('douyin', { nativeType: 'xhs.user', nativeId: '12345' }), false)
  assert.equal(validAccountIdentity('youtube', { nativeType: 'youtube.channel', nativeId: 'UC0000000000000000000000' }), true)
  assert.equal(validAccountIdentity('wechat', { nativeType: 'wechat.original', nativeId: '公众号昵称' }), false)
})

test('binding revisions preserve identity and task snapshots through rebinding and rename', () => {
  const f = fixture()
  try {
    const first = f.save().binding
    assert.equal(validAccountBinding(first, 'douyin'), true)
    const frozen = structuredClone(first)
    assert.match(f.save().error, /已在其他位置更改/)
    const changed = f.save({ expectedRevision: 1, profile: profile('synthetic-profile-b'), identity: identity(undefined, '改名后的实读昵称') }).binding
    assert.equal(changed.id, first.id)
    assert.equal(changed.revision, 2)
    assert.equal(changed.profileId, 'synthetic-profile-b')
    assert.deepEqual(first, frozen)
    assert.match(f.save({ expectedRevision: 2, identity: identity('9007199254740993002') }).error, /另一个真实账号/)
    f.bindings.rename('douyin', ['合成账号甲'], '合成统一名称')
    assert.equal(f.bindings.get(first.id).account, '合成统一名称')
    assert.deepEqual(first, frozen)
    assert.match(f.bindings.unbind('douyin', '合成统一名称', 2).error, /已在其他位置更改/)
    assert.equal(f.bindings.unbind('douyin', '合成统一名称', 3).removed, first.id)
    assert.equal(f.bindings.list().length, 0)
    assert.deepEqual(first, frozen)
  } finally { f.db.close() }
})

test('different accounts cannot share a platform Profile or merge their bindings', () => {
  const f = fixture()
  try {
    f.save()
    assert.match(f.save({ account: '合成账号乙', identity: identity('9007199254740993002', '合成账号乙') }).error, /独立环境/)
    assert.match(f.save({ account: '另一个名称', profile: profile('synthetic-profile-b') }).error, /此真实账号已绑定/)
    f.save({ account: '合成账号乙', profile: profile('synthetic-profile-b'), identity: identity('9007199254740993002', '合成账号乙') })
    assert.match(f.bindings.mergeProblem('douyin', ['合成账号甲', '合成账号乙']), /不能合并/)
    assert.equal(f.bindings.list().length, 2)
    const third = f.bindings.save({ platform: 'xhs', account: '合成小红书', profile: profile(),
      identity: { nativeType: 'xhs.user', nativeId: '000000000000000000000001', name: '合成小红书' }, expectedRevision: null })
    assert.ok(third.binding)
  } finally { f.db.close() }
})

test('new targets need an explicit current binding and respect configured destination', () => {
  const f = fixture()
  const resolve = (_platform, account) => account === '合成别名' ? '合成账号甲' : account
  try {
    assert.deepEqual(f.bindings.select('douyin', null, {}, resolve), { binding: null })
    const binding = f.save().binding
    assert.match(f.bindings.select('douyin', null, {}, resolve).error, /请选择/)
    assert.match(f.bindings.select('douyin', { id: binding.id, revision: 99 }, {}, resolve).error, /已更改/)
    assert.match(f.bindings.select('douyin', { id: binding.id, revision: 1 }, { account: '合成账号乙' }, resolve).error, /不一致/)
    assert.equal(f.bindings.select('douyin', { id: binding.id, revision: 1 }, { account: '合成别名' }, resolve).binding.nativeId, binding.nativeId)
  } finally { f.db.close() }
})

test('a receipt must identify the frozen native account and Profile despite matching nicknames', () => {
  const f = fixture()
  try {
    const binding = f.save().binding
    const observed = { nativeType: binding.nativeType, nativeId: binding.nativeId, profileId: binding.profileId }
    assert.equal(receiptIdentityProblem(binding, 'douyin', observed), '')
    assert.match(receiptIdentityProblem(binding, 'douyin', { ...observed, nativeId: '9007199254740993002' }), /不一致/)
    assert.match(receiptIdentityProblem(binding, 'douyin', { ...observed, profileId: 'synthetic-profile-b' }), /不一致/)
    assert.match(receiptIdentityProblem({ ...binding, profileId: '' }, 'douyin', observed), /不完整/)
    assert.match(receiptIdentityProblem(binding, 'douyin', { name: binding.account }), /不一致/)
  } finally { f.db.close() }
})


test('removing a login environment preserves the distinct real identities and rename routing', () => {
  const f = fixture()
  try {
    const first = f.save().binding
    const second = f.save({ account: '合成账号乙', profile: profile('synthetic-profile-b'), identity: identity('9007199254740993002', '合成账号乙') }).binding
    f.bindings.unbind('douyin', '合成账号乙', second.revision)
    assert.match(f.bindings.mergeProblem('douyin', ['合成账号甲', '合成账号乙']), /不能合并/)
    assert.equal(f.bindings.knownIdentity('douyin', '合成账号乙').nativeId, second.nativeId)
    assert.equal(f.bindings.forIdentity('douyin', { nativeType: first.nativeType, nativeId: first.nativeId }).id, first.id)
    const resolve = (_platform, account) => account
    const selected = f.bindings.select('douyin', { id: first.id, revision: first.revision }, {
      account: '已核实改名后的新昵称', accountIdentity: { nativeType: first.nativeType, nativeId: first.nativeId, profileId: first.profileId },
    }, resolve)
    assert.equal(selected.binding.id, first.id)
    assert.match(f.bindings.select('douyin', { id: first.id, revision: first.revision }, {
      account: first.account, accountIdentity: { nativeType: second.nativeType, nativeId: second.nativeId, profileId: second.profileId },
    }, resolve).error, /不一致/)
  } finally { f.db.close() }
})

import { accountEnvironments } from '../ui/account-options.mjs'
test('prefer shared environments, respect names, and exclude same-platform collisions', () => {
  const profiles = [{id:'main'}, {id:'second'}, {id:'last',isDefault:true}]
  const bindings = [
    {platform:'douyin',account:'A',profileId:'main'}, {platform:'wechat',account:'B',profileId:'main'},
    {platform:'douyin',account:'C',profileId:'second'}, {platform:'zhihu',account:'D',profileId:'last'},
  ]
  const choose = (platform, name) => accountEnvironments(profiles, bindings, platform, name)
  assert.equal(choose('xhs','E').recommended, 'main')
  assert.equal(choose('xhs','C').recommended, 'second')
  assert.deepEqual(choose('douyin','B').available.map(p => p.id), ['last'])
  bindings.push({platform:'bilibili',account:'C',profileId:'last'})
  assert.equal(choose('xhs','C').recommended, '')
  assert.equal(accountEnvironments([], bindings, 'xhs','C').recommended, '')
})
