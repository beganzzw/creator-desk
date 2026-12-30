import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { collectWechatList, readWechatList } from '../scripts/sync-wechat-list.mjs'

const wx = { platform: 'wechat', account: '测试别名', nativeId: 'gh_demo' }
const ch = { platform: 'channels', account: '测试视频号', nativeId: 'demo_finder' }
const binding = { ...wx, version: 1, nativeType: 'wechat.original', id: 'b', profileId: 'bound', profileName: '绑定环境',
  displayName: '合成昵称', revision: 1, verifiedAt: '2026-01-01' }
const host = 'https://mp.weixin.qq.com'
const now = Date.parse('2026-12-18T12:00:00+08:00')
const seconds = now / 1000 - 43200

// Selector maps run the serialized page functions in a fresh VM, including inspectAccount.
function node(innerText = '', map = {}, props = {}) {
  return { innerText, getClientRects: () => [1], closest: () => null, matches: () => false,
    querySelectorAll: sel => map[sel] || [], querySelector: sel => map[sel]?.[0] || null,
    getAttribute: () => null, ...props }
}
function fixture(job, cards, { tab = `视频 (${cards.length})`, login, secondId, secondName, lost, wrongProfile } = {}) {
  const calls = [], isWx = job.platform === 'wechat'
  let entry, location, visits = 0
  const page = {
    goto: async url => {
      calls.push(url)
      if (!url.endsWith('/list')) visits++
      location = new URL(isWx ? `${host}/cgi-bin/home` : url)
      if (login === 'home' || (login === 'list' && url.endsWith('/list'))) location.pathname = '/login'
    },
    waitForFunction: async () => {}, waitForTimeout: async () => {},
    evaluate: async (fn, arg) => {
      calls.push(fn.name)
      const id = visits > 1 && secondId || job.nativeId, name = visits > 1 && secondName || '合成昵称'
      const finder = node('', { '.finder-uniq-id-wrap': [node(`视频号 ID：${id}`)] })
      const root = node('', { '.weui-desktop-tab__nav_current': [node(tab)], '.post-list-body .post-feed-item': cards })
      const document = node('', {
        '.mp_account_box .acount_box-nickname': [node(name)], '.publish_hover_content': cards,
        '.finder-info-container h2.finder-nickname': [node(name, {}, { closest: () => finder })],
        'wujie-app': [node('', {}, { shadowRoot: root })]
      })
      const window = { wx: { data: { nick_name: name, user_name: id } } }
      const value = await runInNewContext(`(${fn})(arg)`, { arg, document, window, location, URL,
        getComputedStyle: () => ({ visibility: 'visible' }), Date: class extends Date { static now() { return now } } })
      if (lost && fn.name === 'readView') entry.ownership = 'user'
      return structuredClone(value)
    }
  }
  return { calls, profiles: async () => ['default','bound'].map(id => ({ id, name: id, isDefault: id === 'default' })),
    listTaskSpaces: async () => [entry], taskSpace: async (name, { profileId }) => {
      entry = { id: 1, profileId: wrongProfile ? 'other' : profileId, name, ownership: 'agent' }
      return { spaceId: 1, page: label => { assert.equal(label, 'p1'); return page },
        handOff: async () => { calls.push('handoff'); entry.ownership = 'user' },
        finish: async options => { assert.deepEqual(options, { keep: [] }); calls.push('finish') } }
    } }
}
function media(type, idx, { timer, query = '', href, conflict, missing, sendTime = seconds } = {}) {
  const title = node('测试 作品\n视频号', { ':scope > span:first-child': [node('测试 作品')] },
    { href: href ?? (timer ? 'http://mp.weixin.qq.com/s?tempkey=secret#wechat_redirect' : `${host}/s/demo${idx}`) })
  const data = node('', {}, { href: `${host}/cgi-bin/mpunderline?send_time=${sendTime}&appmsg_id=123&item_idx=${idx}&token=secret${query}` })
  return node('', { 'a.weui-desktop-mass-appmsg__title': [title], 'a[href*="send_time="]': timer || missing ? [] : [data] },
    { parentElement: node(), matches: sel => type !== 'other' && sel === '.weui-desktop-mass-appmsg' || sel.split(',').includes(`.weui-desktop-mass-${type}`), dataset: conflict ? { contentType: 'article' } : {} })
}
function group(items, { timer, clock = '今天 00:00', notice = '已开启群发通知', status = '已发表' } = {}) {
  return node('', { '.weui-desktop-mass-media': items, '.weui-desktop-mass__time': [node(clock)],
    '.weui-desktop-mass__status_text': timer && status === '已发表' ? [] : [node(status)], '.weui-desktop-mass__status': [node(notice)],
    'a.global_link_opr': timer ? [node('取消发表')] : [] }, { closest: sel => timer && sel === '.weui-desktop-timer__list' ? {} : null })
}
function video(i, { time = '2026年12月18日 00:00', actions = '置顶 分享 评论管理 修改描述和封面 可见权限 删除',
  metric = true, state, attrs = {}, warning = '', count = '0', postedAt = time, title, body = `合成正文 ${i}\n#测试 #视频` } = {}) {
  const clock = node(time), caption = node(body)
  return node(`${body}\n${time}\n${state || ''}\n${warning}\n${actions}`, {
    '.center-info .post-title, .post-description': [caption], '.center-info .post-title': [caption],
    '.post-short-title, .short-title, .shortTitle': title ? [node(title)] : [],
    '.time-label,.post-time': [clock], '.posted-info .time-label': [node(postedAt)],
    '.post-status, .status-label, .feed-status': state ? [node(state)] : [], '.opr, .opr *': [node(actions)],
    '.post-data .data-item': [node('', { '.count': [node(count)], '.weui-icon-outlined-eyes-on': metric ? [node()] : [] })]
  }, { getAttribute: key => attrs[key] ?? null })
}
const scan = (job, cards, options) => collectWechatList(job, fixture(job, cards, options))

test('公众号同组分别读取原生 ID、类型和标题，复核绑定身份并清理空间', async () => {
  const runtime = fixture(wx, [group(['video','img','appmsg'].map((type,i) => media(type,i+1)))])
  const result = await collectWechatList({ platform: 'wechat', accountBinding: binding }, runtime)
  assert.deepEqual(result, { identity: { nativeType: 'wechat.original', nativeId: wx.nativeId, profileId: 'bound' },
    account: wx.account, complete: false, rows: ['video','image_set','article'].map((contentType,i) => ({
      id: `123:${i+1}`, contentType, title: '测试 作品', time: '2026-12-18 00:00', status: 'published', url: `${host}/s/demo${i+1}` })) })
  assert.deepEqual(runtime.calls, [host+'/', 'identityView', 'readView', host+'/', 'identityView', 'finish'])
})

test('公众号贴图统计时间可晚一分钟，按卡片分钟返回，拒绝反向、超差和非贴图偏移', async () => {
  const card = (idx, clock, sent, type = 'img') => group([media(type, idx, {
    sendTime: Date.parse(`2026-12-17T${sent}+08:00`) / 1000
  })], { clock: `昨天 ${clock}` })
  const { rows } = await scan(wx, [
    card(1, '16:36', '16:37:11'), card(2, '18:05', '18:06:04'),
    card(3, '16:36', '16:38:00'), card(4, '16:36', '16:35:59'),
    card(5, '16:36', '16:37:11', 'video'), card(6, '16:36', '16:37:11', 'appmsg'),
    group([media('img', 7, { sendTime: now / 1000 + 1 })], { clock: '今天 11:59' })
  ])
  assert.deepEqual(rows.map(r => [r.id, r.contentType, r.time, r.status]), [
    ['123:1', 'image_set', '2026-12-17 16:36', 'published'],
    ['123:2', 'image_set', '2026-12-17 18:05', 'published']
  ])
})

test('公众号定时只读预览证据，跨北京日期，无 ID 和私密链接', async () => {
  const timer = true, clock = '明天 00:00'
  const cards = ['img','video','appmsg'].map(type => group([media(type,1,{timer})], { timer, clock,
    notice: type === 'img' ? '贴图无需开启群发通知' : '已关闭群发通知' }))
  const { rows } = await scan(wx, [...cards, group([media('img',1,{timer})], {timer,clock}),
    group([media('video',1,{timer})], {timer}), group([media('video',1,{timer, href: host+'/s/demo'})], {timer,clock})])
  assert.deepEqual(rows, ['image_set','video','article'].map(contentType => ({
    id: '', contentType, title: '测试 作品', time: '2026-12-19 00:00', status: 'scheduled' })))
})

test('公众号拒绝混用同组证据、歧义参数、未证实类型、异常状态和冲突时钟', async () => {
  const valid = media('video',1)
  const { rows } = await scan(wx, [group([valid], { clock: '昨天 00:00' }), group([valid], { status: '审核中' }),
    group([media('other',2),media('img',3,{missing:true}),media('video',4,{conflict:true}),media('img',5,{query:'&item_idx=1'}),
      media('appmsg',6,{href:host+'/s/demo?token=secret'}),media('video',0),media('video',7,{query:'&send_time=1'})])])
  assert.deepEqual(rows, [])
})

test('视频号 Wujie 视频 (19) 仅返回无 ID 管理观察，保留换行、话题与空短标题', async () => {
  const runtime = fixture(ch, Array.from({length:19}, (_,i) => video(i)))
  const result = await collectWechatList(ch, runtime)
  assert.equal(result.complete, true)
  assert.equal(result.rows.length, 19)
  assert.deepEqual(result.rows[0], { id:'', contentType:'video', body:'合成正文 0\n#测试 #视频', title:'',
    time:'2026-12-18 00:00', status:'published', managementProof:true })
  assert.deepEqual(result.identity, { nativeType:'channels.finder', nativeId:ch.nativeId, profileId:'default' })
  const home = 'https://channels.weixin.qq.com/platform'
  assert.deepEqual(runtime.calls, [home,'identityView',home+'/post/list','readView',home,'identityView','finish'])
})

test('管理观察要求同卡操作、播放指标、完整时间和无异常，部分与重复列表不完整', async () => {
  const invalid = [{ actions:'分享' },{ actions:'评论管理' },{ metric:false },{ count:'--' },{ warning:'已下架' },
    { warning:'审核中' },{ state:'未知' },{ attrs:{'data-type':'image_set'} },{ time:'2026年12月18日' },
    { time:'2026-02-30 00:00' },{ time:'2026-12-18 24:00' },{ time:'2026-12-18 12:01' },
    { postedAt:'2026年12月18日' },{ postedAt:'2026-12-18 00:05' },{ attrs:{'data-time':'2026-12-18 00:01'} },{state:'已发布',metric:false}]
  const view = await scan(ch, invalid.map((opts,i) => video(i,opts)))
  assert.deepEqual(view.rows, [])
  assert.equal(view.complete, false)
  assert.equal((await scan(ch,[video(0)],{tab:'视频 (19)'})).complete, false)
  assert.equal((await scan(ch,[video(0),video(0)])).complete, false)
  await assert.rejects(scan(ch,[video(0)],{tab:'草稿 (1)'}), /unverified_result/)
})

test('公众号审核中只读明确送审时间，预览地址不外传', async()=>{
  const item = media('video',1,{timer:true})
  const { rows } = await scan(wx,['送审时间：2026-12-18 10:00','今天 00:00','提交于 2026-12-19 00:00'].map(clock =>
    group([item],{clock,status:'审核中'})))
  assert.deepEqual(rows,[{id:'',contentType:'video',title:'测试 作品',status:'reviewing',reviewStatus:'reviewing',time:'2026-12-18 10:00'}])
})

test('定时审核并存，失败无时间，上传证据与审核结果独立', async()=>{
  const preview = media('video',1,{timer:true})
  const wxRows = (await scan(wx,[group([preview],{timer:true,clock:'明天 09:00',status:'审核中'}),
    group([preview],{clock:'',status:'审核未通过'}),group([preview],{timer:true,clock:'明天 09:00',status:'审核未通过'})])).rows
  const channelRows = (await scan(ch,[video(1,{state:'已定时',time:'2026-12-19 09:00',attrs:{'data-review-status':'审核中','data-submitted-at':'2026-12-18 00:00'}}),
    video(2,{state:'审核未通过',time:''}),video(3,{state:'已定时',time:'2026-12-19 09:00',attrs:{'data-review-status':'审核通过','data-upload-status':'已上传'}}),
    video(4,{state:'已发布',attrs:{'data-review-status':'审核未通过'}})])).rows
  const expected = [['scheduled','2026-12-19 09:00','reviewing',undefined,undefined],['failed',undefined,'failed',undefined,undefined]]
  const fields = r => [r.status,r.time,r.reviewStatus,r.uploadStatus,r.url]
  assert.deepEqual(wxRows.map(fields),expected)
  assert.deepEqual(channelRows.map(fields),[...expected,['scheduled','2026-12-19 09:00','approved','uploaded',undefined]])
})

test('视频号显式状态和原生 ID 独立取证，拒绝冲突 ID、重复 ID 和错误预约时间', async () => {
  const attrs = { 'data-feed-id':'9876543210987654321' }
  const { rows } = await scan(ch, [video(0,{state:'已发布',title:'短标题',attrs,metric:false}),
    video(1,{state:'审核中'}),video(2,{state:'已定时',time:'2026-12-19 09:00'}),video(3,{state:'已定时'}),
    video(4,{attrs:{...attrs,'data-object-id':'2'}}),video(5,{attrs:{'data-feed-id':'9'}}),video(6,{attrs:{'data-feed-id':'9'}})])
  assert.deepEqual(rows.map(r => [r.id,r.title,r.status,r.time]), [['9876543210987654321','短标题','published','2026-12-18 00:00'],
    ['','','reviewing','2026-12-18 00:00'],['','','scheduled','2026-12-19 09:00']])
  assert.ok(rows.every(r => !r.managementProof))
})

test('前后账号、昵称和空间控制权校验，交接后不清理用户空间', async () => {
  for (const job of [wx,ch]) for (const opts of [{secondId:job.nativeId+'2'},{secondName:'变化'}]) {
    await assert.rejects(scan(job, [job === wx ? group([]) : video(1)], opts), /account_mismatch/)
  }
  for (const login of ['home','list']) {
    const runtime = fixture(ch, [], {login})
    await assert.rejects(collectWechatList({...ch,interactive:true},runtime), /login_required/)
    assert.equal(runtime.calls.at(-1),'handoff')
  }
  const runtime = fixture(ch,[video(1)],{lost:true})
  await assert.rejects(collectWechatList(ch,runtime), /browser_control_required/)
  assert.equal(runtime.calls.at(-1),'readView')
  await assert.rejects(scan(ch,[],{wrongProfile:true}), /task_space_profile_mismatch/)
})

test('无效参数在启动 Ego 前拒绝', async () => {
  for (const input of [null, {}, {...wx,nativeId:'bad'}, {...ch,nativeId:'a b'}, {...wx,platform:'xhs'},
    {...wx,accountBinding:binding,account:'其他'}, {...ch,accountBinding:binding}, {...ch,profileId:'other'}]) {
    await assert.rejects(readWechatList(input), /invalid_input/)
  }
})

test('视频号同卡原生编号必须和已发管理操作、时间及状态同时吻合',async()=>{
  const card=video(1),post={objectId:'export/'+'a'.repeat(50),status:1,mediaType:4,createTime:seconds+39}
  card.__vue__={$props:{post}}
  assert.equal((await scan(ch,[card])).rows[0].id,post.objectId)
  for(const patch of [{status:0},{mediaType:2},{createTime:seconds+60},{objectId:'draft/3'},{visibleType:2}]){
    card.__vue__.$props.post={...post,...patch}
    assert.equal((await scan(ch,[card])).rows.length,0)
  }
})

test('视频号原生定时卡读取短标题、effective-time 与 objectId，冲突或私密拒收', async () => {
  const eff = Date.parse('2026-12-21T18:00:00+08:00') / 1000
  const oid = 'export/' + 'b'.repeat(50)
  const makeScheduled = ({ effText = '将于2026年12月21日 18:00发表', postPatch = {} } = {}) => {
    const body = '我把苹果单价遮住，只给一个小模型看三张购物小票。\n\n#AI知识大赏 #模型训练'
    const caption = node(body)
    const card = node(`${body}\n${effText}\n修改并重新发表\n删除`, {
      '.center-info .post-title, .post-description': [caption],
      '.center-info .post-title': [caption],
      '.effective-time': effText ? [node(effText)] : [],
      '.opr, .opr *': [node('修改并重新发表 删除')],
      '.post-data .data-item': [],
    })
    card.__vue__ = { $props: { post: {
      objectId: oid, status: 1, visibleType: 1, mediaType: 4, effectiveTime: eff, createTime: seconds,
      desc: { shortTitle: [{ shortTitle: '三张小票能教会AI什么' }], description: body }, ...postPatch,
    } } }
    return card
  }
  const ok = await scan(ch, [makeScheduled()])
  assert.deepEqual(ok.rows, [{ id: oid, contentType: 'video', title: '三张小票能教会AI什么',
    body: '我把苹果单价遮住，只给一个小模型看三张购物小票。\n\n#AI知识大赏 #模型训练',
    time: '2026-12-21 18:00', status: 'scheduled' }])
  for (const bad of [
    makeScheduled({ postPatch: { effectiveTime: eff + 60 } }),
    makeScheduled({ postPatch: { effectiveTime: seconds } }),
    makeScheduled({ postPatch: { visibleType: 2 } }),
    makeScheduled({ postPatch: { status: 0 } }),
    makeScheduled({ effText: '' }),
    makeScheduled({ effText: '将于2026年12月21日 18:01发表' }),
  ]) {
    assert.deepEqual((await scan(ch, [bad])).rows, [])
  }
})

test('视频号扫码登录交还空间后，手动继续核对接管原空间并清理旧登录页', async () => {
  const calls = [], spaces = []
  let loggedIn = false, seq = 10, location
  const cards = [video(0)]
  const page = {
    goto: async url => {
      calls.push(url)
      location = new URL(url)
      if (!loggedIn) location.pathname = '/login'
    },
    waitForFunction: async () => {}, waitForTimeout: async () => {},
    evaluate: async (fn, arg) => {
      calls.push(fn.name)
      const finder = node('', { '.finder-uniq-id-wrap': [node(`视频号 ID：${ch.nativeId}`)] })
      const root = node('', { '.weui-desktop-tab__nav_current': [node('视频 (1)')], '.post-list-body .post-feed-item': cards })
      const document = node('', {
        '.finder-info-container h2.finder-nickname': [node('合成昵称', {}, { closest: () => finder })],
        'wujie-app': [node('', {}, { shadowRoot: root })]
      })
      const value = await runInNewContext(`(${fn})(arg)`, { arg, document, window: {}, location, URL,
        getComputedStyle: () => ({ visibility: 'visible' }), Date: class extends Date { static now() { return now } } })
      return structuredClone(value)
    }
  }
  const task = row => ({
    get spaceId() { return row.id },
    page: label => { assert.equal(label, 'p1'); return page },
    handOff: async () => { calls.push('handoff'); row.ownership = 'agentDelegatedToUser' },
    finish: async options => { assert.deepEqual(options, { keep: [] }); calls.push('finish'); spaces.splice(spaces.indexOf(row), 1) }
  })
  const runtime = {
    profiles: async () => [{ id: 'default', name: 'default', isDefault: true }, { id: 'bound', name: 'bound', isDefault: false }],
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
  await assert.rejects(collectWechatList({ ...ch, interactive: true }, runtime), /login_required/)
  assert.equal(spaces.length, 1)
  assert.equal(spaces[0].ownership, 'agentDelegatedToUser')
  spaces.push({ id: 3, name: 'channels 作品只读核对 stale', profileId: 'default', ownership: 'agentDelegatedToUser', createdBy: 'agent' })
  loggedIn = true
  calls.length = 0
  const result = await collectWechatList({ ...ch, interactive: true }, runtime)
  assert.equal(result.rows.length, 1)
  assert.equal(calls.includes('taskSpace'), false)
  assert.ok(calls.includes('takeOver:' + seq))
  assert.equal(spaces.length, 0)
})
test('视频号仅在 Wujie 挂载中断时检查控制权并原页重读',async()=>{
 const {readWechatPage}=await import('../scripts/sync-wechat-list.mjs')
 let checks=0,reads=0
 const page={goto:async()=>{},waitForTimeout:async()=>{},evaluate:async()=>{
   if(!reads++)throw Error('LogicError: 此报错可以忽略，iframe主动中断主应用代码在子应用运行')
   return {rows:[]}
 }}
 const run=()=>readWechatPage(page,ch,async()=>{checks++})
 assert.deepEqual(await run(),{rows:[]});assert.equal(checks,2);assert.equal(reads,2)
 page.evaluate=async()=>{throw Error('account_mismatch')};await assert.rejects(run(),/account_mismatch/)
})
