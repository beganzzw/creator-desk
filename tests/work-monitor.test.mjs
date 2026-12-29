import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createWorkMonitor} from '../work-monitor.mjs'
import {createMessageCenter} from '../agent/message-center.mjs'

const nativeId='1'.repeat(24), id='2'.repeat(24), account='讲师'
const identity={nativeId,nativeType:'xhs.user',profileId:'profile'}
const note={workId:'w',platform:'xhs',account,platformWorkId:id,status:'published',publishedAt:'2026-12-29 11:00',verified:true}
const flagged={flags:['limited','violation'],clear:false,evidence:'违规 限制推荐'}
const clear={flags:[],clear:true,evidence:'状态正常'}
function fixture(t) {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`CREATE TABLE plans(payload TEXT);CREATE TABLE traffic_account_ids(platform,account,native_id);
    CREATE TABLE traffic_login_blocks(platform,account);CREATE TABLE traffic_bindings(platform,work,account,payload);`)
  const add=p=>db.prepare('INSERT INTO plans VALUES(?)').run(JSON.stringify(p))
  add(note)
  const data={time:Date.parse('2026-12-29T04:00:00Z'),db,add,identity,calls:[],rows:[{id,monitor:flagged}],bound:identity,legacy:[]}
  const setup=()=>createWorkMonitor({db,plans:db.prepare('SELECT * FROM plans'),titles:()=>new Map(),legacy:()=>data.legacy,binding:()=>data.bound,
    busy:()=>false,clock:()=>data.time,read:async job=>{data.calls.push(job); await data.wait; return {account,identity:data.identity,rows:data.rows}}})
  return Object.assign(data,{setup,m:setup()})
}
test('monitor changes, messages, no duplicate alerts and immutable receipts',async t=>{
  const f=fixture(t), {db,m}=f
  db.exec('CREATE TABLE sticker_reminders(id INTEGER, work_id, from_status,to_status,at,unread)')
  const center=createMessageCenter(db)
  const sync=()=>{const now='2026-12-29 12:00:00';center.sync(m.notices(now),now)}
  sync()
  await m.run();sync()
  assert.deepEqual(m.state().items[0].flags,['violation','limited'])
  assert.equal(m.notices()[0].pending,true)
  f.time+=60000;await m.run();sync()
  assert.equal(db.prepare('SELECT COUNT(*) n FROM message_events').get().n,1)
  f.rows=[]; await m.run();sync()
  assert.match(m.state().items[0].error,/未找到/)
  assert.equal(m.notices()[0].pending,true)
  f.rows=[{id,monitor:{flags:[],clear:false,evidence:'已发布'}}];await m.run();sync()
  assert.equal(m.notices()[0].pending,true)
  f.rows=[{id,monitor:clear}];await m.run();sync()
  assert.equal(m.notices()[0].pending,false)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM message_events').get().n,2)
  assert.equal(f.setup().state().items[0].history.length,2)
  assert.deepEqual(JSON.parse(db.prepare('SELECT payload FROM plans').get().payload),note)
})
test('only bound published works, including legacy traffic IDs, no title fallback',async t=>{
  const f=fixture(t), {m,db}=f
  f.add({...note,workId:'scheduled',status:'booked'})
  f.legacy.push({workId:'old',account,status:'published'})
  f.add({...note,workId:'missing',platformWorkId:''})
  db.prepare('INSERT INTO traffic_bindings VALUES(?,?,?,?)').run('xhs','old',account,JSON.stringify({id:'3'.repeat(24)}))
  f.rows.push({id:'3'.repeat(24),monitor:clear})
  await m.run()
  assert.equal(f.calls.length,1)
  const items=m.state().items
  assert.equal(items.length,3)
  assert.ok(items.find(t=>t.workId==='old').observedAt)
  assert.match(items.find(t=>t.workId==='missing').error,/笔记编号/)
  f.add({...note,workId:'duplicate'})
  assert.match(m.state().items.find(t=>t.workId==='w').error,/多件作品/)
})
test('automatic cadence, opt-in persistence, account mismatch and concurrent changes',async t=>{
  const f=fixture(t), {m}=f
  assert.equal(await m.run(true),false)
  m.request({enabled:true})
  assert.equal(f.setup().state().enabled,true)
  f.identity={...identity,profileId:'other'}
  await m.run(true);assert.match(m.state().items[0].error,/账号/)
  assert.equal(await m.run(true),false)
  f.identity=identity; f.time+=3600000
  await m.run(true); assert.equal(f.calls.length,2)
  assert.equal(f.calls[1].interactive,false)
  f.time+=3600000;assert.equal(await m.run(true),false)
  f.rows=[{id,monitor:clear}]
  let unlock; f.wait=new Promise(r=>{unlock=r})
  const pending=m.run(); assert.equal(await m.run(),false)
  f.bound={...identity,revision:2};unlock();await pending
  assert.equal(m.state().items[0].history.length,1)
  assert.match(m.state().error,/未能核实/)
})
