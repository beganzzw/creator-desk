import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { createTrafficSync } from '../traffic-sync.mjs'
import { intervals, surged } from '../traffic-cadence.mjs'

const day=86400000
const old='2026-01-01 08:00'
const work=(id, account, publishedAt=old, platform='douyin') => ({id,title:id,channels:{[platform]:{account,status:'published',publishedAt,platformWorkId:id}}})
function fixture(t,works,registry=[],plays=20) {
  const jobs=[],comments=[],db=new DatabaseSync(':memory:')
  const state={now:Date.parse('2026-05-01T23:59:00+08:00'),total:50,plays,works,jobs,comments}
  const services=[]
  state.open=()=>{
    const s=createTrafficSync({db,allowStartup:true,registry:()=>registry,now:()=>state.now,catalog:()=>({data:{works,snapshots:[]}}),
      refreshComments:async item=>comments.push(item),async probe(job){
        jobs.push(job)
        if(state.login) return {status:'login_required'}
        return {platform:job.platform,account:job.account,status:'ok',complete:true,rows:job.works.map(i=>({id:i.id,title:i.title,
          metrics:{[job.platform === 'xhs' ? '观看数' : '播放次数']:state.plays,评论数:2},
          units:{[job.platform === 'xhs' ? '观看数' : '播放次数']:'次',评论数:'条'}})),
          ...(job.collectFollowers && {follower:{total:state.total,account:job.account,capturedAt:new Date(state.now).toISOString(),source:'creator'}})}
      }})
    services.push(s);state.service=s;s.start()
  }
  state.tick=async(days=0)=>{state.now+=days*day;state.service.request({action:'start'},true);await setImmediate()}
  t.after(()=>{services.forEach(s=>s.stop());db.close()})
  state.open();return state
}
test('北京自然日分档与未发账号',()=>{
  assert.deepEqual([0,7,8,14,15,30,31,null].map(intervals),[[1,1],[1,1],[3,3],[3,3],[7,7],[7,7],[14,7],[null,14]])
})
test('重启只采到期项，同平台账号独立，手动立即绕过，关闭后跨重启仍关闭',async t=>{
  const f=fixture(t,[work('1','A'),work('2','B','2026-05-01 12:00')]);await setImmediate()
  assert.equal(f.service.state().strategy,'smart');assert.equal(f.jobs.length,2)
  f.service.stop();f.open();await f.tick();assert.equal(f.jobs.length,2)
  f.now+=60000;await f.tick();assert.deepEqual(f.jobs.map(j=>j.account),['A','B','B'])
  assert.equal(f.service.request({action:'settings',strategy:'wrong'}).errorStatus,400)
  f.service.request({action:'settings',strategy:'off'});f.service.stop();f.open();await f.tick(31);assert.equal(f.jobs.length,3)
  f.service.request({action:'start',mode:'works',scope:'all'});await setImmediate();assert.equal(f.jobs.length,5)
  assert.ok(f.jobs.slice(3).every(j=>j.interactive));assert.equal(f.comments.length,3)
})
test('智能启动与跨日自动采集都排除已上架表情和登记的表情账号',async t=>{
  const publishedAt='2026-05-01 12:00', album=work('album','A',publishedAt,'stickers')
  album.channels.stickers.status='listed'
  const f=fixture(t,[work('post','A',publishedAt),album],[{platform:'stickers',account:'B',canonical:'B'}])
  await setImmediate()
  const initial=f.service.state()
  assert.equal(initial.strategy,'smart')
  assert.equal(initial.batch.startup,true)
  assert.deepEqual(initial.cadence.map(c=>[c.platform,c.account]),[['douyin','A']])
  assert.deepEqual(initial.schedule.map(s=>s.workId),['post'])
  assert.deepEqual(initial.eligible.map(e=>e.workId),['post'])
  f.now+=60000
  await f.tick()
  const next=f.service.state()
  assert.equal(next.lastAutomaticBatch.id,initial.batch.id)
  assert.notEqual(next.batch.id,initial.batch.id)
  for(const batch of [next.lastAutomaticBatch,next.batch]) {
    assert.equal(batch.automatic,true)
    assert.deepEqual(batch.entries.map(e=>[e.platform,e.mode,e.workIds]),[['douyin','works',['post']]])
  }
  assert.deepEqual(f.jobs.map(j=>[j.platform,j.interactive,j.collectFollowers]),[['douyin',false,true],['douyin',false,true]])
  assert.deepEqual(f.service.stickerState().eligible.map(e=>e.workId),['album'])
  assert.equal(f.service.stickerState().task,null)
})
test('有未来登记但尚无已发作品时只采粉丝，实际到点后立即采作品并避免同日重复读粉丝',async t=>{
  const f=fixture(t,[work('1','A','2026-05-02 08:00')],[{platform:'douyin',account:'B',canonical:'B'}]);await setImmediate()
  assert.deepEqual(f.jobs.map(j=>j.mode),['followers','followers']);assert.equal(f.service.state().cadence[0].workDays,null)
  f.now+=60000;await f.tick();assert.equal(f.jobs.length,2)
  f.now+=8*3600000;await f.tick();assert.equal(f.jobs.at(-1).mode,'works');assert.equal(f.jobs.at(-1).collectFollowers,true)
  f.works.push(work('2','A','2026-05-02 08:00'));await f.tick();assert.deepEqual(f.jobs.at(-1).works.map(w=>w.workId),['2']);assert.ok(!f.jobs.at(-1).collectFollowers)
  await f.tick();assert.equal(f.jobs.length,4)
})
test('停更账号第七天只读粉丝，显著变化追加一次作品读取',async t=>{
  const f=fixture(t,[work('1','A')]);await setImmediate();await f.tick(6);assert.equal(f.jobs.length,1)
  f.total=55;await f.tick(1);assert.equal(f.jobs[1].mode,'followers');await f.tick();await f.tick()
  assert.equal(f.jobs.length,3);assert.equal(f.jobs[2].mode,'works');assert.ok(!f.jobs[2].collectFollowers)
  await f.tick(1);assert.equal(f.jobs.length,3)
})
test('停更老作品流量大增后提频三个自然日，再回落',async t=>{
  const f=fixture(t,[work('1','A')]);await setImmediate();f.plays=135;await f.tick(14)
  assert.equal(f.service.state().cadence[0].boosted,true)
  for(let i=0;i<4;i++)await f.tick(1)
  assert.equal(f.jobs.length,5);assert.equal(f.service.state().cadence[0].workDays,14)
  assert.equal(f.service.mergeSnapshots({works:f.works,snapshots:[]}).length,5)
})
test('关闭两天再启动不会补造停机日，保留跨日实际采集时刻', async t => {
  const f = fixture(t, [work('1','A','2026-05-01 12:00')])
  await setImmediate()
  f.service.stop()
  f.now += day * 3
  f.plays = 23
  f.open()
  await setImmediate()
  const data = f.service.mergeSnapshots({ works:f.works, snapshots:[] })
  assert.deepEqual(data.map(row => [row.capturedAt.slice(0,10), row.metrics.播放次数]),
    [['2026-05-04',23], ['2026-05-01',20]])
})

test('小红书低读数、连续回落和正常恢复保留原值，真实增长才提频', async t => {
  const f = fixture(t, [work('1','A',old,'xhs')], [], 1520)
  await setImmediate()
  for (const views of [1, 0, 1540]) {
    f.plays = views
    await f.tick(14)
    assert.equal(f.service.state().cadence[0].boosted, false)
  }
  const saved = f.service.mergeSnapshots({works:f.works,snapshots:[]})
  assert.deepEqual(saved.map(s => s.metrics.观看数), [1540,0,1,1520])
  f.plays = 2400
  await f.tick(14)
  assert.equal(f.service.state().cadence[0].boosted, true)
})

test('单位、账号、统计窗口、原生 ID 或近似值不同不能触发提频',()=>{
  const a={platformWorkId:'s',platform:'xhs',workId:'1',account:'a',metrics:{观看数:200},units:{观看数:'次'}}
  const b={...a,metrics:{观看数:300}};assert.ok(surged(a,b))
  for(const change of [{units:{观看数:'人'}},{account:'b'},{window:'7d'},{platformWorkId:'t'},{approximateMetrics:['观看数']},{metrics:{观看数:299}}])assert.ok(!surged(a,{...b,...change}))
})
test('粉丝专用任务登录失效暂停，手动成功恢复',async t=>{
  const f=fixture(t,[],[{platform:'douyin',account:'A',canonical:'A'}]);await setImmediate();f.login=true;await f.tick(14)
  assert.ok(f.service.state().cadence[0].needsLogin);await f.tick(15);assert.equal(f.jobs.length,2)
  f.login=false;f.service.request({action:'start',mode:'works',scope:'all'});await setImmediate();assert.equal(f.jobs.length,3);assert.ok(!f.service.state().cadence[0].needsLogin)
})
