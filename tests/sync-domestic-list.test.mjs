import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readDomesticList } from '../scripts/sync-domestic-list.mjs'

const nativeId = '1234567890123456789', name = '测试账号', title = '同名作品'
const past = Date.parse('2025-01-01T18:03:04Z') / 1000
const future = Date.parse('2090-01-01T18:03:04Z') / 1000
const status = { is_delete: false, in_reviewing: false }
const card = (id, overrides) => ({ aweme_id: String(id), author: { uid: nativeId }, item_title: title, desc: '',
  status, status_value: 102, video: { play_addr: {} }, publish_time: past, create_time: past - 500, ...overrides })
const archive = (id, overrides) => ({ bvid: `BV${String(id).padStart(10, '0')}`, mid: nativeId, title, state: 0,
  pubdate: past, ctime: past - 500, ...overrides })
function node(innerText, children = {}) {
  return { innerText, querySelectorAll: selector => children[selector] || [], getClientRects: () => [{}], closest: () => null }
}
function dom(items, filter) {
  const cards = items.map(work => ({ ...node('', {
    '[class*="creator-work-card__publish-"]': work.label ? [node(work.label)] : [],
    '[class*="status-"],[class*="statusText"],[class*="status-text"]': [node(work.badge || '')],
  }), __reactFiberMock: { memoizedProps: { work } } }))
  const list = node(cards.length ? '' : '暂无作品', { '[class*="video-card-"]': cards })
  const panel = node('', {
    'button[class*="is-active-"]': [node(`作品 (${items.length})`)],
    '[class*="manage-v2-status-select-"][role="combobox"]': [node(filter || '审核状态')],
    '[class*="list-scroll-"]': [list],
  })
  return node('', { '[class*="manage-v2-card-"]': [panel] })
}
// Execute the serialized browser functions against local fixtures, with no network or browser.
function read(platform, items, opts = {}) {
  let location
  const page = {
    async goto(url) { location = new URL(url) },
    async evaluate(fn, arg) {
      const fetch = async url => {
        if (opts.login) return { status: 401 }
        if (url === '/web/api/media/user/info/') return Response.json({ status_code: 0, user: { uid: nativeId, nickname: name } })
        if (url === 'https://api.bilibili.com/x/web-interface/nav') return Response.json({ code: 0, data: { isLogin: true, mid: nativeId, uname: name } })
        const query = new URL(url, location).searchParams, pn = Number(query.get('pn'))
        assert.equal(query.get('status'), 'is_pubing,pubed,not_pubed')
        return Response.json({ code: 0, data: { page: { count: opts.count ?? items.length, pn, ps: 50 },
          arc_audits: items.length ? items.slice((pn - 1) * 50, pn * 50).map(Archive => ({ Archive })) : null } })
      }
      return structuredClone(await runInNewContext(`(${fn})(arg)`, { location, arg, URL, fetch, AbortSignal,
        document: dom(platform === 'douyin' ? items : [], opts.filter), getComputedStyle: () => ({ visibility: 'visible' }) }))
    },
  }
  return readDomesticList(page, { platform, nativeId, name, targets: [{ id: 'local', title, contentType: 'video' }], ...opts.input })
}

test('抖音保留同名视频、图文及预约和审核，只有已发布带链接', async () => {
  const result = await read('douyin', [card(nativeId), card(2, { aweme_type: 68, video: null, publish_time: null,
    label: '2025年01月02日 02:03' }), card(3, { status: { ...status, is_scheduled: true }, status_value: null,
    schedule_time: future, publish_time: null }), card(4, { status: { ...status, in_reviewing: true }, status_value: null,
    submit_time: past, publish_time: null })])
  assert.deepEqual(result, { complete: true, rows: [
    { id: nativeId, title, contentType: 'video', time: '2025-01-02 02:03', status: 'published', url: `https://www.douyin.com/video/${nativeId}` },
    { id: '2', title, contentType: 'image_set', time: '2025-01-02 02:03', status: 'published', url: 'https://www.douyin.com/note/2' },
    { id: '3', title, contentType: 'video', time: '2090-01-02 02:03', status: 'scheduled' },
    { id: '4', title, contentType: 'video', time: '2025-01-02 02:03', status: 'reviewing', reviewStatus: 'reviewing' },
  ] })
})

test('创建时间、未来发表时间、冲突时间或状态、私密、类型不明均不补猜', async () => {
  const items = [{ publish_time: null }, { publish_time: future }, { label: '2025年01月02日 02:04' },
    { badge: '审核中' }, { status: { ...status, is_private: true } }, { video: null }, { status: {} },
    { status_value: 101 }, { publish_time: null, status_value: null, label: '2025年01月02日 02:03' }]
  const result = await read('douyin', [card(1), ...items.map((item, i) => card(i + 2, item))])
  assert.equal(result.complete, false)
  assert.deepEqual(result.rows.map(r => r.id), ['1'])
  assert.equal(result.rows[0].complete, undefined)
})

test('B站按原生状态分开取时间，跨页保留同名稿件，空列表核实总数', async () => {
  const items = Array.from({ length: 49 }, (_, i) => archive(i))
  items.push(archive(50, { state: -40, dtime: future }), archive(51, { state: -1, submit_time: past }))
  const { rows, complete } = await read('bilibili', items)
  assert.equal(complete, true)
  assert.equal(rows.length, 51)
  assert.deepEqual(rows[0], { id: 'BV0000000000', title, status: 'published', contentType: 'video', time: '2025-01-02 02:03', url: 'https://www.bilibili.com/video/BV0000000000' })
  assert.deepEqual(rows.slice(-2).map(r => [r.status, r.time, 'url' in r]), [['scheduled', '2090-01-02 02:03', false], ['reviewing', '2025-01-02 02:03', false]])
  assert.deepEqual(await read('bilibili', []), { rows: [], complete: true })
})

test('B站无发表时间、缺提交时间、非公开状态不采用创建时间或其他时间', async () => {
  assert.deepEqual(await read('bilibili', [archive(1, { pubdate: null }), archive(2, { state: -1 }),
    archive(3, { state: -40 }), archive(4, { state: -2 }), archive(5, { pubdate: future })]), { rows: [], complete: false })
})

test('拒绝失效登录、账号或作者冲突、缺失作者、筛选列表和分页缺口', async () => {
  for (const platform of ['douyin', 'bilibili']) {
    await assert.rejects(read(platform, [], { login: true }), { message: 'login_required' })
    for (const input of [{ nativeId: '42' }, { name: '其他账号' }]) await assert.rejects(read(platform, [], { input }), { message: 'account_mismatch' })
    for (const owner of ['42', undefined, Number(nativeId)]) {
      const item = platform === 'douyin' ? card(1, { author: { uid: owner } }) : archive(1, { mid: owner })
      await assert.rejects(read(platform, [item]), { message: owner === '42' ? 'account_mismatch' : 'unverified_result' })
    }
  }
  await assert.rejects(read('douyin', [card(1)], { filter: '已发布' }), { message: 'unverified_result' })
  await assert.rejects(read('bilibili', [archive(1)], { count: 2 }), { message: 'unverified_result' })
  await assert.rejects(read('douyin', [card(1), card(1, { aweme_id: 1 })]), { message: 'unverified_result' })
})

test('抖音和 B 站只采信明确审核、上传标志，拒绝发布冲突，失败无需时间',async()=>{
  const dy = {status_value:null,publish_time:null}
  for (const [platform,items] of [
    ['douyin',[card(1,{...dy,status:{...status,is_scheduled:true,in_reviewing:true},schedule_time:future,submit_time:past}),
      card(2,{...dy,badge:'定时发布 审核通过 上传完成',schedule_time:future}),card(3,{...dy,badge:'审核未通过'}),card(4,{badge:'审核未通过'})]],
    ['bilibili',[archive(1,{state:-40,state_desc:'审核中',dtime:future,submit_time:past}),
      archive(2,{state:-40,state_desc:'审核通过 上传完成',dtime:future}),archive(3,{state:-2,state_desc:'审核未通过'}),archive(4,{state_desc:'审核未通过'})]]
  ]) {
    const {rows} = await read(platform,items)
    assert.deepEqual(rows.map(r=>[r.status,r.time,r.reviewStatus,r.uploadStatus,r.url]),[
      ['scheduled','2090-01-02 02:03','reviewing',undefined,undefined],['scheduled','2090-01-02 02:03','approved','uploaded',undefined],
      ['failed',undefined,'failed',undefined,undefined]])
  }
})

test('B站实测公开时间字段 ptime，排除非公开与冲突时间',async()=>{
  const {rows}=await read('bilibili',[archive(1,{pubdate:undefined,ptime:past,no_public:0,state_desc:'开放浏览'}),archive(2,{ptime:past+7200}),archive(3,{no_public:1})])
  assert.deepEqual(rows.map(r=>r.time),['2025-01-02 02:03'])
})
test('抖音未能解析的其他作品不影响完整列表中的唯一标题',async()=>{
  const {rows,complete}=await read('douyin',[card(1),card(2,{item_title:'另一个标题',publish_time:null})])
  assert.equal(complete,false);assert.equal(rows[0].complete,true)
})

test('抖音 140 仅采信同卡定时标签、未来分钟和原生时间戳一致的预约',async()=>{
 const x={status_value:140,create_time:future-4,publish_time:null,badge:'定时发布',label:'2090年01月02日 02:03\n定时发布'}
 const {rows}=await read('douyin',[card(1,x),card(2,{...x,create_time:future}),card(3,{...x,label:'2090年01月02日 02:03'}),card(4,{...x,schedule_time:past})]);assert.deepEqual(rows.map(r=>[r.id,r.status,r.time]),[['1','scheduled','2090-01-02 02:03']])
})
