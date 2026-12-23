import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readCreatorList } from '../scripts/sync-creator-list.mjs'

const zh = {platform:'zhihu',nativeId:'a'.repeat(32),name:'甲',targets:[{contentType:'video',title:'标题',id:'123'}]}
const ks = {...zh,platform:'kuaishou',nativeId:'12345'}
const past = '2024-02-29 08:05', future = '2099-01-01 12:00'
function node(innerText='', children={}, props={}) {
  return {innerText,dataset:{},getClientRects:()=>[{}],querySelectorAll(selector){return children[selector] || []},
    querySelector(selector){return this.querySelectorAll(selector)[0]},...props}
}
function table(records,labels=['标题','状态','发布时间','定时发布时间','提交时间','可见范围']) {
  return node('',{'thead th':labels.map(s=>node(s)),'tbody tr':records.map(({url,title='标题',id,owner,values})=>{
    const link = node(title,{}, {href:url})
    const cells = [node(title,{'a[href]':url?[link]:[]}),...values.map(s=>node(s))]
    return node('',{},{cells,dataset:{workId:id,userId:owner}})
  })})
}
const video = {url:'https://www.zhihu.com/zvideo/123/?utm=1#x',values:['已发布',past,'-','-','公开']}
const card = (data={},tag='已发布') => node('',{'.video-item__status':[node(tag)]},{__vue__:{$props:{videoInfo:{workId:'3xabc',title:'草稿与私密',userId:12345,publishTime:Date.parse('2024-02-29T00:05:00Z'),...data}}}})
function page(render) {
  let location,number
  return {async waitForTimeout(){},async goto(url){location=new URL(url);number=1}, async click(selector){assert.equal(selector,'.el-pagination .btn-next');number++},
    async evaluate(fn,arg){
      const {cards=[],list,total,more,body='',redirect,account} = render(location.pathname,number)
      const document = node('',{table:list?[list]:[],'.video-item':cards,
        '.ant-tabs-tab-active,.el-tabs__item.is-active,[role="tab"][aria-selected="true"]':total==null?[]:[node(`全部（${total}）`)],
        '.ant-pagination,.el-pagination':more==null?[]:[node()],
        '.ant-pagination-item-active,.el-pagination .number.is-active,.el-pagination .number.active':[node(String(number))],
        '.el-pagination .btn-next':more?[node('',{},{closest:()=>null})]:[],
        '.CreatorHomePersonalProfile-name,.CreatorHomePersonalProfile-userName':account?[node(account)]:[]
      },{body:node(body)})
      return structuredClone(runInNewContext(`(${fn})(arg)`,{arg,document,location:redirect?new URL(redirect):location,URL,getComputedStyle:()=>({visibility:'visible'})}))
    }}
}

test('知乎按类型分别核对完整范围，保留同名行，清理公开链接',async()=>{
  const result = await readCreatorList(page(path=>path.endsWith('/article') ? {list:table([
    {...video,url:'https://zhuanlan.zhihu.com/p/998?source=abc'},
    {id:'999',values:['审核中','-','-','2024-02-29T00:05:30Z','公开']}
  ])} : {total:2,list:table([video,{id:'124',values:['已预约','-',future,'-','公开']}])}),{...zh,targets:[...zh.targets,{contentType:'article'}]})
  assert.deepEqual(result,{complete:false,rows:[
    {id:'123',title:'标题',contentType:'video',time:past,status:'published',url:'https://www.zhihu.com/zvideo/123',complete:true},
    {id:'124',title:'标题',contentType:'video',time:future,status:'scheduled',complete:true},
    {id:'998',title:'标题',contentType:'article',time:past,status:'published',url:'https://zhuanlan.zhihu.com/p/998'},
    {id:'999',title:'标题',contentType:'article',time:past,status:'reviewing',reviewStatus:'reviewing'}]})
})

test('知乎审核和上传列只提供对应证据，预约保留原时间', async()=>{
  const list = table([{id:'125',values:['已预约','审核通过','上传成功',future]},
    {id:'126',values:['审核未通过','审核未通过','','']},
    {id:'127',values:['已预约','审核未通过','',future]}],['标题','状态','审核状态','上传状态','定时发布时间'])
  const {rows} = await readCreatorList(page(()=>({list,total:3})),zh)
  assert.deepEqual(rows.map(r=>[r.id,r.status,r.time,r.reviewStatus,r.uploadStatus]),[
    ['125','scheduled',future,'approved','uploaded'],['126','failed',undefined,'failed',undefined]])
})

test('快手定时与审核中并存，拒绝相互冲突的审核结果',async()=>{
  const cards = [card({scheduleTime:future,reviewStatusText:'审核中'},'已定时'),
    card({workId:'b',reviewStatusText:'审核通过'},'审核中'),card({workId:'c'},'已取消预约')]
  const {rows} = await readCreatorList(page(()=>({cards,total:3})),ks)
  assert.deepEqual(rows.map(r=>[r.status,r.time,r.reviewStatus]),[['scheduled',future,'reviewing'],['cancelled',undefined,undefined]])
})

test('快手 Vue 卡片按原生 ID 与时间读取，跨页才达到总数',async()=>{
  const result = await readCreatorList(page((path,n)=>{
    assert.equal(path,'/article/manage/video')
    return {total:3,more:n===1,cards:n===1?[card()]:[card({workId:'b',scheduleTime:future},'定时发布'),card({workId:'c',submitTime:1709165100},'审核中')]}
  }),ks)
  assert.deepEqual(result,{complete:true,rows:[
    {id:'3xabc',title:'草稿与私密',contentType:'video',time:past,status:'published',url:'https://www.kuaishou.com/short-video/3xabc'},
    {id:'b',title:'草稿与私密',contentType:'video',time:future,status:'scheduled'},
    {id:'c',title:'草稿与私密',contentType:'video',time:past,status:'reviewing',reviewStatus:'reviewing'}]})
})

test('私密、草稿、状态冲突、缺失送审或发布时间均不能同步',async()=>{
  const cards = [card({isPrivate:true}),card({visibility:'private'}),card({isDraft:1}),card({},'草稿'),card({},'私密'),card({statusText:'审核中'}),
    card({publishTime:null,createTime:past}),card({createTime:past},'审核中'),card({},'定时发布'),card({publishTime:future}),card({workId:9007199254740992})]
  for (const item of cards) assert.deepEqual(await readCreatorList(page(()=>({cards:[item],total:1})),ks),{rows:[],complete:false})
})

test('管理表拒绝创建时间、非法日期、链接伪造、跨类型和编号冲突',async()=>{
  const invalid = [
    ...['2023-02-29 12:00','2024-01-01','2024-01-01 24:00','昨天 12:05'].map(t=>({...video,values:['已发布',t,'-','-','公开']})),
    {...video,values:['已发布',past,'-','-','仅自己可见']},{...video,id:'124'},
    ...['https://www.zhihu.com.evil/zvideo/123','https://zhuanlan.zhihu.com/p/123','https://www.zhihu.com/zvideo/123/edit'].map(url=>({...video,url}))
  ]
  for (const list of [table([{...video,values:['已发布',past]}],['标题','状态','创建时间']),
    ...invalid.map(record=>table([record])),table([video,video])]) {
    assert.deepEqual(await readCreatorList(page(()=>({list,total:1})),zh),{rows:[],complete:false})
  }
})

test('分页停滞或仅命中本地目标时都不证明范围完整',async()=>{
  for (const more of [true,false]) {
    const result = await readCreatorList(page(()=>({list:table([video]),total:2,more})),zh)
    assert.equal(result.complete,false)
    assert.equal(result.rows.length,1)
    assert.equal(result.rows[0].complete,undefined)
  }
})

test('登录、错误路由、身份冲突和未知页面均中断',async()=>{
  for (const [input,view,error] of [[ks,{redirect:'https://id.kuaishou.com/'},'login_required'],[zh,{body:'请先登录'},'login_required'],
    [zh,{account:'乙'},'account_mismatch'],[ks,{cards:[card({userId:222})]},'account_mismatch'],[zh,{list:table([{...video,owner:'b'.repeat(32)}])},'account_mismatch'],
    [zh,{redirect:'https://www.zhihu.com/creator/manage/creation/article'},'unverified_result'],[ks,{},'unverified_result']]) {
    await assert.rejects(readCreatorList(page(()=>view),input),{message:error})
  }
})

test('知乎使用创作者导航的视频和文章管理页，明确空状态不产生回执',async()=>{
 const paths=new Set()
 const result=await readCreatorList(page(path=>{
   paths.add(path)
   return {body:path.endsWith('/zvideo')?'看来你还没拍过视频，现在拍一个吧':'看来你还没写过文章，现在写一个吧'}
 }),{...zh,targets:[]})
 assert.deepEqual([...paths],['/creator/manage/creation/zvideo','/creator/manage/creation/article'])
 assert.deepEqual(result,{complete:true,rows:[]})
})
