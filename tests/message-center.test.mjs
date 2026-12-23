import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import {createMessageCenter,quiet} from '../agent/message-center.mjs'
const now='2026-12-15 12:00:00'
const task={id:'publish:one',key:'ready',at:now,category:'发布',title:'一',summary:'等待确认',platform:'wechat',pending:true,preference:'ready',batch:'work:1'}
function fixture(t) {
  const db=new DatabaseSync(':memory:');t.after(()=>db.close())
  db.exec(`CREATE TABLE sticker_reminders(id INTEGER PRIMARY KEY, work_id,title,from_status,to_status,checked_at,unread)`)
  const add=(id,from,to,unread=1)=>db.prepare('INSERT INTO sticker_reminders VALUES(?,?,?,?,?,?,?)').run(id,'album','专辑',from,to,'2026-12-15T00:00:00Z',unread)
  return {db,add,...createMessageCenter(db)}
}
const notice={...task,id:'notice',pending:false,preference:'published',summary:'发布成功'}
const clear={action:'clearRead',confirmed:true}

test('清空要求明确确认，逐条保护未读、待处理和表情业务记录',t=>{
  const m=fixture(t)
  m.add(1,'queued','approved',0)
  m.sync([task,notice],now)
  m.change({action:'read',ids:[m.snapshot().groups.find(g=>g.id===task.id).events[0].id]},now)
  const changed={...notice,key:'next'}
  m.sync([task,changed],now)
  const before=m.snapshot()
  for (const confirmed of [undefined,false,'true',1]) {
    assert.ok(m.change({action:'clearRead',confirmed},now).error)
    assert.deepEqual(m.snapshot(),before)
  }
  assert.deepEqual(m.change(clear,now),{})
  const after=m.snapshot()
  assert.equal(after.pendingCount,2)
  assert.equal(after.unreadCount,1)
  assert.deepEqual(after.groups.find(g=>g.id===notice.id).events,before.groups.find(g=>g.id===notice.id).events.filter(e=>e.unread))
  assert.equal(m.db.prepare('SELECT unread FROM sticker_reminders').get().unread,0)
  m.sync([changed],now)
  m.change(clear,now)
  assert.ok(!m.snapshot().groups.some(g=>g.id===task.id))
})

test('旧库清空后重启不重放，事件编号不复用，旧请求不能读掉新提醒',t=>{
  const m=fixture(t)
  m.add(1,'approved','listed',0)
  m.sync([notice],now)
  const ids=m.snapshot().groups.flatMap(g=>g.events.map(e=>e.id))
  m.db.exec('DROP TRIGGER message_advance; DROP TABLE message_cursors')
  const upgraded=createMessageCenter(m.db)
  upgraded.change(clear,now)
  const restarted=createMessageCenter(m.db)
  restarted.sync([notice],now)
  assert.deepEqual(restarted.snapshot().groups,[])
  m.add(2,'listed','rejected')
  const next={...notice,key:'next'}
  restarted.sync([next],now)
  restarted.sync([next],now)
  restarted.change({action:'read',ids},now)
  const s=restarted.snapshot()
  assert.equal(s.unreadCount,2)
  assert.ok(s.groups.every(g=>g.events.length===1 && g.events[0].id>Math.max(...ids)))
  assert.deepEqual(m.db.prepare('SELECT unread FROM sticker_reminders ORDER BY id').all().map(r=>r.unread),[0,1])
})

test('旧偏好默认永久，旧客户端保存保留现有期限，非法期限被拒绝',t=>{
  const m=fixture(t)
  const {retentionDays,...legacy}=m.snapshot().preferences
  assert.equal(retentionDays,0)
  m.db.prepare('UPDATE message_settings SET preferences=?').run(JSON.stringify(legacy))
  m.sync([notice],now)
  const later='2027-12-15 12:00:00'
  m.sync([notice],later)
  assert.equal(m.snapshot().groups.length,1)
  for (const days of [1,14,-1,'7',null,true,7.5]) {
    assert.ok(m.change({action:'preferences',preferences:{...legacy,retentionDays:days}},later).error)
  }
  assert.equal(m.snapshot().preferences.retentionDays,0)
  assert.equal(m.snapshot().groups.length,1)
  m.change({action:'preferences',preferences:{...legacy,retentionDays:30}},later)
  assert.deepEqual(m.snapshot().groups,[])
  assert.deepEqual(m.change({action:'preferences',preferences:{...legacy,sound:true}},later),{})
  assert.deepEqual(m.snapshot().preferences,{...legacy,sound:true,retentionDays:30})
})

for (const days of [7,30,90]) test(`${days} 天到期自动清理，保护待办、未读和桌面提醒`,t=>{
  const m=fixture(t)
  m.sync([notice,task],now)
  m.change({action:'read',ids:m.snapshot().groups.flatMap(g=>g.events.map(e=>e.id))},now)
  const preferences={...m.snapshot().preferences,desktop:true}
  m.change({action:'preferences',preferences},now)
  const items=[notice,task,{...notice,id:'new'}]
  m.sync(items,now)
  const alertId=m.snapshot().groups.find(g=>g.id==='new').alertId
  assert.ok(alertId)
  m.change({action:'preferences',preferences:{...preferences,retentionDays:days}},now)
  const date=new Date(Date.parse('2026-12-15T00:00:00Z')+days*86400000).toISOString().slice(0,10)
  m.sync(items,`${date} 12:00:00`)
  assert.equal(m.snapshot().groups.length,3)
  const later=`${date} 12:00:01`
  m.sync(items,later)
  assert.equal(m.snapshot().groups.length,2)
  assert.deepEqual(m.change({action:'claim',ids:[alertId]},later).claimed,[alertId])
  m.change({action:'read',ids:[alertId]},later)
  assert.deepEqual(m.snapshot().groups.map(g=>g.id),[task.id])
})

test('legacy changes merge into one album and read never hides a pending task or new event',t=>{
  const m=fixture(t);m.add(1,'queued','approved');m.sync([task],now)
  const {groups}=m.snapshot();assert.equal(groups.length,2)
  const ids=groups.flatMap(g=>g.events.map(e=>e.id));m.add(2,'approved','listed');m.sync([task],now)
  m.change({action:'read',ids},now)
  const s=m.snapshot();assert.equal(s.pendingCount,1);assert.equal(s.unreadCount,1)
  const album=s.groups.find(g=>g.platform==='stickers');assert.equal(album.events.length,2);assert.equal(album.at,'2026-12-15 08:00:00');assert.equal(album.pending,false)
  assert.deepEqual(m.db.prepare('select unread from sticker_reminders order by id').all().map(r=>r.unread),[0,1]);m.db.exec('UPDATE sticker_reminders SET unread=0');m.sync([task],now);assert.equal(m.snapshot().unreadCount,0)
  const restarted=createMessageCenter(m.db);restarted.sync([],now);assert.equal(restarted.snapshot().pendingCount,0);assert.equal(restarted.snapshot().groups.length,2)
})
test('bulk read only touches displayed ids including beyond 50, no bootstrap desktop replay',t=>{
  const m=fixture(t);for(let n=1;n<80;n++)m.add(n,'queued','approved');m.sync([],now)
  const album=m.snapshot().groups[0];assert.equal(album.events.length,79);assert.equal(album.alertId,undefined)
  m.change({action:'read',ids:album.events.map(e=>e.id)},now);assert.equal(m.snapshot().unreadCount,0);assert.equal(m.snapshot().pendingCount,1)
})
test('same-batch platform alerts group while preserving individual actions, once per desktop',t=>{
  const m=fixture(t);m.sync([],now);const preferences={...m.snapshot().preferences,desktop:true}
  m.change({action:'preferences',preferences},now)
  const items=[task,{...task,id:'publish:two',platform:'xhs'}];m.sync(items,now);m.sync(items,now)
  const s=m.snapshot();assert.equal(s.pendingCount,1);assert.equal(s.unreadCount,1);const g=s.groups[0];assert.equal(g.events.length,2)
  const ids=g.children.map(c=>c.alertId);assert.deepEqual(m.change({action:'claim',ids},now).claimed,ids);assert.deepEqual(m.change({action:'claim',ids},now).claimed,[]);assert.equal(m.snapshot().unreadCount,1)
  m.sync([{...task,key:'published',pending:false,preference:'published',summary:'已发布'},items[1]],now);assert.equal(m.snapshot().groups.length,2);assert.equal(m.snapshot().pendingCount,1)
})
test('Beijing quiet hours cross midnight, do not lose inbox items or emit delayed alerts',t=>{
  const m=fixture(t);m.sync([],now);const p={...m.snapshot().preferences,desktop:true,quietStart:'22:00',quietEnd:'07:00'}
  assert.ok(quiet(p,'22:00'));assert.ok(quiet(p,'01:00'));assert.equal(quiet(p,'07:00'),false)
  for(const patch of [{sound:'yes'},{quietEnd:'25:00'},{quietStart:''},{quietStart:'07:00'}])assert.ok(m.change({action:'preferences',preferences:{...p,...patch}},now).error)
  assert.deepEqual(m.change({action:'preferences',preferences:p},now),{});m.sync([task],'2026-12-15 23:00:00');assert.equal(m.snapshot().groups[0].alertId,undefined);assert.equal(m.snapshot().unreadCount,1)
  assert.ok(m.change({action:'read',ids:['1']},now).error)
})
