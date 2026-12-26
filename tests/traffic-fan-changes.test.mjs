import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {setImmediate} from 'node:timers/promises'
import {dailyChanges,pairDays} from '../scripts/traffic-fan-changes.mjs'
import {createTrafficSync} from '../traffic-sync.mjs'
import {createFollowerStore} from '../follower-store.mjs'
const date='2025-02-21', capturedAt='2025-02-22T01:00:00Z', platform='bilibili', account='fixture'
const stamp=Date.parse(date+'T00:00:00+08:00')
const points=rows=>dailyChanges(platform,account,'原生日报',capturedAt,rows)
test('粉丝变化按北京时间匹配，保留净流失和真实零，不补缺测日',()=>{
 const rows=pairDays([{date:stamp,count:0},{date:stamp-86400000,count:2}],[{date_key:stamp/1000,total_inc:3}])
 assert.deepEqual(points(rows).map(r=>[r.date,r.gained,r.lost,r.net]),[[date,0,3,-3]])
 assert.deepEqual(pairDays([{date:stamp,count:1},{date:stamp,count:2}],[]),[])
 assert.deepEqual(points([{date,gained:null,lost:0},{date:'2025-03-01',gained:1,lost:0}]),[])
})
test('仅采集已登记账号的粉丝，不引入作品任务',async t=>{
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());const jobs=[]
 const s=createTrafficSync({db,catalog:()=>({data:{works:[],snapshots:[]}}),now:()=>Date.parse(capturedAt),async probe(job){jobs.push(job);return {platform,account,status:'ok',rows:[],complete:true,followerChanges:points([{date,gained:7,lost:4}])}}});t.after(()=>s.stop())
 createFollowerStore(db).save([{platform,account,date,total:32,capturedAt,source:'后台'}]);const request={action:'start',mode:'followers',platform,account}
 assert.equal(s.request({...request,account:'other'}).errorStatus,400);s.request(request);await setImmediate();assert.equal(jobs.length,1);assert.deepEqual(jobs[0].works,[]);assert.equal(s.followerChanges()[0].net,3)
})
