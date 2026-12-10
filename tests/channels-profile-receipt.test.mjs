import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
const text = '合成视频号独有正文用于精确识别，本条仅用于隔离测试，不涉及真实账号和作品。'
const binding = { version: 1, platform: 'channels', nativeType: 'channels.finder', nativeId: 'synthetic-finder-a', profileId: 'synthetic-profile-b' }
function run({ bound = true, nativeId = binding.nativeId, actualProfile = binding.profileId, protocol = 1, missing = false } = {}) {
  const task = { id: 'task-aabbcc', platform: 'channels', status: 'awaiting_user', updatedAt: '2025-01-02 12:00:00',
    details: { materials: { body: text }, channel: { account: '合成原昵称' } },
    result: bound ? { accountProtocol: protocol, ...(missing ? {} : { accountBinding: binding }) } : { expectedAccount: '合成原昵称' } }
  const module = new URL('../skills/creator-desk-agent/scripts/channels_receipt.mjs', import.meta.url)
  module.search = new URLSearchParams({ task: task.id, desk: 'http://127.0.0.1:1' }).toString()
  const script = `const calls={opened:[],navigations:0,closed:0}; let current;
    globalThis.fetch=async()=>({ok:true,json:async()=>({task:${JSON.stringify(task)}})});
    globalThis.profiles=async()=>[{id:${JSON.stringify(binding.profileId)}}];
    globalThis.listTaskSpaces=async()=>[{id:902,profileId:${JSON.stringify(actualProfile)}}];
    const page={goto:async url=>{calls.navigations++;current=url},url:async()=>current,
      evaluate:async()=>({nativeId:${JSON.stringify(nativeId)},name:${JSON.stringify(bound ? '合成改名后的昵称' : '合成原昵称')}}),
      snapshot:async()=>${JSON.stringify('    text ' + text + '\n      text 2025年01月02日 12:01\n      text 置顶 评论管理')}};
    globalThis.taskSpace=async(name,options)=>{calls.opened.push({name,options});return{spaceId:902,page:()=>page,finish:async()=>{calls.closed++}}};
    try{await import(${JSON.stringify(module.href)})}catch(e){console.log('FAIL='+e.message)}
    console.log('CALLS='+JSON.stringify(calls));`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 5000 })
  assert.equal(child.status, 0, child.stderr)
  const lines = child.stdout.trim().split(/\r?\n/)
  const calls = JSON.parse(lines.find(line => line.startsWith('CALLS=')).slice(6))
  const raw = lines.find(line => line.startsWith('{'))
  return { calls, result: raw ? JSON.parse(raw) : null, failure: lines.find(line => line.startsWith('FAIL=')) }
}

test('bound Channels helper opens the exact Profile and emits the observed finder identity, allowing nickname change', () => {
  const observed = run()
  assert.equal(observed.failure, undefined)
  assert.equal(observed.calls.opened[0].options.profileId, binding.profileId)
  assert.equal(observed.calls.closed, 1)
  assert.equal(observed.result.matchingRecords.length, 1)
  assert.equal(observed.result.account, '合成改名后的昵称')
  assert.deepEqual(observed.result.accountIdentity, { nativeType: binding.nativeType, nativeId: binding.nativeId, profileId: binding.profileId })
})
test('wrong Profile metadata or finder identity cannot return a receipt', () => {
  const wrongProfile = run({ actualProfile: 'synthetic-profile-a' })
  assert.match(wrongProfile.failure, /登录环境不符/)
  assert.equal(wrongProfile.calls.navigations, 0)
  const wrongIdentity = run({ nativeId: 'synthetic-finder-b' })
  assert.match(wrongIdentity.failure, /原生账号身份与任务不符/)
  assert.equal(wrongIdentity.result, null)
})
test('missing or unknown protocol never opens a default space; legacy tasks retain their protocol', () => {
  for (const fields of [{ missing: true }, { protocol: 2 }]) {
    const observed = run(fields)
    assert.match(observed.failure, /记录不完整/)
    assert.equal(observed.calls.opened.length, 0)
  }
  const legacy = run({ bound: false })
  assert.equal(legacy.failure, undefined)
  assert.equal(legacy.calls.opened[0].options, undefined)
  assert.equal(legacy.result.accountIdentity, undefined)
})
