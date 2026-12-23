import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readYoutubeList } from '../scripts/sync-youtube-list.mjs'

const nativeId = 'UC' + 'a'.repeat(22), name = '测试频道'
const published = 1704067200, future = 4102444800
const video = (n, title, fields = {}) => ({ channelId: nativeId, videoId: String(n).padStart(11, '0'), title,
  privacy: 'VIDEO_PRIVACY_PUBLIC', label: '公开', timePublishedSeconds: published, ...fields })
function element(innerText = '', children = {}, extra = {}) {
  return { innerText, querySelectorAll: key => children[key] || [], querySelector: key => children[key]?.[0],
    getClientRects: () => [1], scrollIntoView() {}, hasAttribute: () => false, getAttribute: () => null, ...extra }
}
function fixture(upload, short = [], options = {}) {
  const all = [...upload, ...short], visits = []
  let location, offset
  const page = {
    async goto(url) {
      visits.push(url)
      location = new URL(options.redirect || url)
      offset = 0
    },
    async evaluate(fn, arg) {
      const dom = { 'ytcp-navigation-drawer :is(#channel-title, #channel-name, #entity-name)': [element(name)] }
      if (arg.videoId) {
        const record = all.find(v => v.videoId === arg.videoId)
        dom['ytcp-video-metadata-editor, ytcp-video-info'] = [element('', {}, { video: record })]
        dom['a[href*="youtu"], #video-url'] = [element(`https://youtu.be/${record.videoId}?si=tracking`)]
      } else {
        const list = location.pathname.endsWith('/short') ? short : upload
        const size = options.size || 30, end = Math.min(offset + size, list.length)
        const rows = list.slice(offset, end).map(v => element('', {
          '#video-title': [element(v.title)], '.tablecell-visibility': [element(v.label)],
        }, { videoId: v.videoId,video:v.rowModel }))
        dom['ytcp-video-section-content'] = [element('', { 'ytcp-video-row': rows, '.no-content-header': [element('No content available')] })]
        dom['ytcp-table-footer :is(#navigate-after, #next-page)'] = [element('', {}, { disabled: end === list.length,
          closest: () => element(`${offset + 1}–${end} of ${list.length}`), click() { offset = end } })]
      }
      const result = runInNewContext(`(${fn})(arg)`, { arg, location, document: element('', dom), getComputedStyle: () => ({ visibility: 'visible' }) })
      return result && JSON.parse(JSON.stringify(result))
    },
  }
  const targets = all.map(v => ({ id: '', title: v.title, contentType: 'video' }))
  return { visits, run: (overrides = {}) => readYoutubeList(page, { platform: 'youtube', nativeId, name, targets, ...overrides }) }
}

test('reads paginated uploads and Shorts, only opens targeted details and emits canonical URLs', async () => {
  const a = video(1, '普通  视频'), b = video(2, '短片')
  const f = fixture([video(3, '跳过'), a], [b], { size: 1 })
  const result = await f.run({ targets: [{ title: '普通 视频', contentType: 'video' }, { id: b.videoId, title: '', contentType: 'video' }] })
  const fields = { contentType: 'video', status: 'published', time: '2024-01-01 08:00' }
  assert.deepEqual(result, { complete: true, rows: [
    { ...fields, id: a.videoId, title: a.title, url: `https://www.youtube.com/watch?v=${a.videoId}` },
    { ...fields, id: b.videoId, title: b.title, url: `https://www.youtube.com/shorts/${b.videoId}` },
  ] })
  assert.equal(f.visits.length, 4)
})

test('explicit scheduled and review evidence uses event times and never exposes links', async () => {
  const privacy = 'VIDEO_PRIVACY_PRIVATE'
  const f = fixture([video(1, '预约', { privacy, label: '定时发布', timeScheduledPublishSeconds: future }),
    video(2, '审核', { privacy, label: '审核中', timeSubmittedForReviewSeconds: published + 60 }),
    video(3, '预约二', { privacy: 'VIDEO_PRIVACY_SCHEDULED', label: 'Scheduled', timePublishedSeconds: future })])
  const { rows, complete } = await f.run()
  assert.equal(complete, true)
  assert.deepEqual(rows.map(r => [r.status, r.time, 'url' in r]), [
    ['scheduled', '2100-01-01 08:00', false], ['reviewing', '2024-01-01 08:01', false], ['scheduled', '2100-01-01 08:00', false],
  ])
})

test('单条公开预约与审核、上传分别取证，拒绝动作、状态、数量和时间冲突',async()=>{
  const entry = {action:'SCHEDULED_PUBLISHING_ACTION_SET_PUBLIC',status:'SCHEDULED_PUBLISHING_STATUS_SCHEDULED',scheduledTimeSeconds:String(future)}
  const privateVideo = {privacy:'VIDEO_PRIVACY_PRIVATE',label:'Private'}
  const scheduled = (n, entries, fields={}) => video(n,`预约${n}`,{...privateVideo,scheduledPublishingDetails:{scheduledPublishings:entries},...fields})
  const {rows}=await fixture([scheduled(1,[entry],{reviewStatus:'VIDEO_REVIEW_STATUS_IN_REVIEW',timeSubmittedSeconds:published}),
    scheduled(2,[entry],{reviewStatus:'APPROVED',uploadStatus:'UPLOADED'}),scheduled(3,[entry,entry]),
    scheduled(4,[{...entry,action:'SET_PRIVATE'}]),scheduled(5,[{...entry,status:'CANCELLED'}]),
    scheduled(6,[entry],{timeScheduledSeconds:future+60}),scheduled(7,[{...entry,scheduledTimeSeconds:published}]),
    video(8,'拒绝',{...privateVideo,reviewStatus:'VIDEO_REVIEW_STATUS_REJECTED'}),scheduled(9,[entry]),
    scheduled(10,[{...entry,scheduledTimeSeconds:future*1000}],{label:'Scheduled',timePublishedSeconds:future}),
    scheduled(11,[entry],{reviewStatus:'FAILED'})]).run()
  assert.deepEqual(rows.map(r=>[r.title,r.status,r.time,r.reviewStatus,r.uploadStatus,r.url]),[
    ['预约1','scheduled','2100-01-01 08:00','reviewing',undefined,undefined],['预约2','scheduled','2100-01-01 08:00','approved','uploaded',undefined],
    ['拒绝','failed',undefined,'failed',undefined,undefined],['预约9','scheduled','2100-01-01 08:00',undefined,undefined,undefined]])
})

test('private namesakes, drafts, future public times and creation-only evidence cannot prove publication or uniqueness', async () => {
  const f = fixture([video(1, '同名'), video(2, '唯一'), video(3, '草稿', { isDraft: true }),
    video(4, '仅创建', { timePublishedSeconds: undefined, timeCreatedSeconds: published }),
    video(5, '未来', { timePublishedSeconds: future }), video(6, '私密', { label: 'Private' }),
    video(7, '草稿标记', { label: 'Draft' })], [video(8, '同名', { privacy: 'VIDEO_PRIVACY_PRIVATE' })])
  const result = await f.run()
  assert.equal(result.complete, false)
  assert.deepEqual(result.rows.map(r => [r.title, r.complete]), [['同名', undefined], ['唯一', true]])
})

test('maps login, account change and navigation failure to the public error contract', async () => {
  await assert.rejects(fixture([], [], { redirect: 'https://accounts.google.com/login' }).run(), /^Error: login_required$/)
  await assert.rejects(fixture([video(1, '错频道', { channelId: 'UC' + 'b'.repeat(22) })]).run(), /^Error: account_mismatch$/)
  await assert.rejects(readYoutubeList({ goto() { throw Error('internal') } }, { platform: 'youtube', nativeId, name, targets: [] }), /^Error: unverified_result$/)
})

test('Shorts 缺少 ID 的草稿不打开，保留同名冲突',async()=>{
  const f=fixture([video(1,'同名'),video(2,'可核实')],[video(3,'同名',{videoId:undefined,label:'草稿'})])
  const result=await f.run()
  assert.equal(result.complete,false)
  assert.deepEqual(result.rows.map(r=>[r.title,r.complete]),[['同名',undefined],['可核实',true]])
  assert.equal(f.visits.length,4)
})

test('列表独有的预约动作可与详情核对，时间冲突时不采用',async()=>{
  const rowModel=video(1,'定时',{privacy:'VIDEO_PRIVACY_PRIVATE',draftStatus:'DRAFT_STATUS_NONE',reviewStatus:'IN_REVIEW',status:'VIDEO_STATUS_UPLOADED',scheduledPublishingDetails:{scheduledPublishings:[{action:'SCHEDULED_PUBLISHING_ACTION_SET_PUBLIC',status:'SCHEDULED_PUBLISHING_STATUS_SCHEDULED',scheduledTimeSeconds:future}]}})
  const item=video(1,'定时',{rowModel,label:'待处理',privacy:'VIDEO_PRIVACY_PRIVATE',timePublishedSeconds:'0'})
  const {rows}=await fixture([item]).run()
  assert.equal(rows[0].reviewStatus,'reviewing');assert.equal(rows[0].status,'scheduled');assert.equal(rows[0].uploadStatus,'uploaded')
  assert.deepEqual((await fixture([{...item,timeScheduledSeconds:future+60}]).run()).rows,[])
})
