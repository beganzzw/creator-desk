import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import babel from 'next/dist/compiled/babel/core.js'
import reactPreset from 'next/dist/compiled/babel/preset-react.js'

// Load the real components in memory, without starting Next or writing build output.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('.jsx') && /^\.\/\w+$/.test(specifier)) specifier += '.jsx'
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    const { code } = babel.transformSync(readFileSync(new URL(url), 'utf8'), { presets: [reactPreset], babelrc: false, configFile: false })
    return { format: 'module', source: code, shortCircuit: true }
  },
})
const { workReport, byWork, default: OverviewMetrics } = await import('../ui/OverviewMetrics.jsx')
const { default: Overview } = await import('../ui/Overview.jsx')
const { OverviewCapture, default: TrafficSync } = await import('../ui/TrafficSync.jsx')
const { CatalogContext, useDesk, splitCatalog } = await import('../ui/shared.jsx')
hooks.deregister()
const h = React.createElement
const live = { status: 'published', account: '作者' }
const work = { id: 'a', title: '作品甲', channels: { douyin: live } }
const catalog = { works: [work], platforms: [{ id: 'douyin', name: '抖音' }], states: {}, snapshots: [] }
const render = (element, value = catalog) => renderToStaticMarkup(h(CatalogContext.Provider, { value }, element))
let parseTime
function Clock() { parseTime = useDesk().parseTime; return null }
render(h(Clock))
const snap = (capturedAt, plays, likes, extra = {}) => ({ workId: 'a', platform: 'douyin', account: '作者', capturedAt, metrics: { 播放次数: plays, 点赞数: likes }, ...extra })
const report = (snapshots, extra = {}, days = 7, metric = '点赞数') => workReport({ ...catalog, snapshots, ...extra }, '2026-12-15', days, metric, parseTime)
const start = snap('2026-12-08 12:00', 10, 4)
const end = snap('2026-12-15 12:00', 25, 3)

test('北京时间按日保留末次快照，跨缺测日只算区间，不累计快照，不补零', () => {
  const { playback, engagement } = report([end, start, end, snap('2026-12-14T16:01:00Z', 23, 3), snap('2026-12-14T15:59:00Z', 25, 3), snap('2026-12-16', 500, 300)])
  assert.equal(playback.period.total, 15)
  assert.equal(engagement.period.total, -1)
  assert.deepEqual(playback.trend.map(d => d.total), [null, null, null, null, null, null, 0])
  assert.equal(engagement.trend.at(-1).total, 0)
  assert.equal(report([end]).playback.period.total, null)
  assert.equal(report([start, snap('2026-12-15', 9, null)]).playback.period.total, null)
})

test('缺指标、近似值、单位错误、冲突记录和不可比身份不产生差值', () => {
  for (const patch of [{ account: '乙' }, { window: '近7天' }, { platformWorkId: '新ID' }, { contentType: 'image_set' }, { units: { 播放次数: '人' } }, { approximateMetrics: ['播放次数'] }, { metrics: { 播放次数: null } }, { metrics: { 播放次数: '25' } }]) {
    assert.equal(report([start, { ...end, ...patch }]).playback.period.total, null, JSON.stringify(patch))
  }
  assert.equal(report([start, end, snap(end.capturedAt, 27, 3)]).playback.period.total, null)
  const missing = report([start, end, snap('2026-12-15 13:00', 30, null)])
  assert.equal(missing.engagement.period.total, null)
  assert.equal(missing.playback.period.total, 20)
})

test('累计播放回落后不拿低值当基线，不把跨日恢复量挤入单日，切换周期不丢失之前的读数', () => {
  const row = (day, plays, likes = 32) => snap(`2026-12-${day} 08:00`, plays, likes, {
    platform:'xhs', platformWorkId:'note-1', metrics:{观看数:plays, 点赞数:likes},
  })
  const xhs = {works:[{...work, channels:{xhs:live}}]}
  const snapshots = [row(15,1542), row(12,1520,33), row(13,1), row(14,1540), row('08',1500,35)]
  const copy = structuredClone(snapshots)
  const {playback,engagement} = report(snapshots,xhs)
  assert.equal(playback.period.total,42)
  assert.deepEqual(playback.trend.slice(-3).map(d=>d.total),[null,null,2])
  assert.equal(playback.trend.at(-2).rows.length,0)
  assert.equal(playback.trend.at(-2).excluded,1)
  assert.equal(playback.unallocated,40)
  assert.equal(playback.lifetime.total,1542)
  assert.equal(engagement.period.total,-3)
  assert.deepEqual(engagement.trend.slice(-3).map(d=>d.total),[-1,0,0])
  assert.equal(report(snapshots,xhs,2).playback.period.total,null)
  assert.deepEqual(report(snapshots,xhs,2).playback.trend.map(d=>d.total),[null,2])
  assert.deepEqual(snapshots,copy)
})

test('停机漏采时保持断点，增量只计一次，下一完整日恢复，零播放和未采集不同', () => {
  const shots = [start, snap('2026-12-13',20,4), end]
  const { playback } = report(shots)
  assert.equal(playback.period.total,15)
  assert.equal(playback.unallocated,15)
  assert.ok(playback.trend.every(d=>d.total===null))
  assert.equal(report([snap('2026-12-14',0,0),snap('2026-12-15',0,0)]).playback.trend.at(-1).total,0)
  const {playback: empty} = report([])
  assert.equal(empty.lifetime.total,null)
  assert.equal(empty.unallocated,null)
  assert.equal(empty.period.total,null)
})

test('新发布渠道从实际发布日起计数，延迟首采只计区间，旧作缺起点不能把累计全算进去', () => {
  const since = publishedAt => ({works:[{...work, channels:{douyin:{...live,publishedAt}}}]})
  const values = [snap('2026-12-14',20,5),end]
  const {playback,engagement} = report(values,since('2026-12-13 09:35'))
  assert.equal(playback.period.total,25)
  assert.equal(playback.period.newCount,1)
  assert.equal(playback.unallocated,20)
  assert.deepEqual(playback.trend.slice(-3).map(d=>d.total),[null,null,5])
  assert.equal(engagement.period.total,3)
  assert.equal(engagement.unallocated,5)
  assert.equal(engagement.trend.at(-1).total,-2)
  const firstDay = report([end],since('2026-12-14T16:00:00Z')).playback
  assert.equal(firstDay.period.total,25)
  assert.equal(firstDay.trend.at(-1).total,25)
  assert.equal(firstDay.unallocated,0)
  for (const time of ['2026-12-08 17:00','2026-12-01','','无日期']) {
    assert.equal(report(values,since(time)).playback.period.total,null)
  }
  assert.equal(report([end],since('2026-12-15 12:01')).playback.lifetime.total,null)
  assert.equal(report([end],since('2026-12-16')).playback.period.total,null)
})

test('同日异常、跨窗口低值及连续回落不会污染基线，最新累计沿用上次可信观察', () => {
  const old = snap('2026-11-25',120,8)
  const before = [old,snap('2026-12-08',0,2),snap('2026-12-09',1,3),snap('2026-12-14',5,4)]
  const low = report([...before,end]).playback
  assert.equal(low.period.total,null)
  assert.equal(low.lifetime.total,120)
  assert.equal(low.lifetime.stale,1)
  assert.ok(low.trend.every(d=>d.total===null))
  const good = report([snap('2026-12-08 10:00',100,1),start,snap('2026-12-15',101,2)]).playback
  assert.equal(good.period.total,null)
  const recovered = report([old,snap('2026-12-08 08:00',1,0),snap('2026-12-08 15:00',121,1),snap('2026-12-15',122,1)])
  assert.equal(recovered.playback.period.total,1)
  assert.equal(report([{...old,platformWorkId:'other'},start,end]).playback.period.total,15)
})

test('同一原生作品去重，区间和柱图同组，统计窗口或身份冲突时不从发布日起算', () => {
  const channels = {douyin:{...live,platformWorkId:'123',publishedAt:'2026-12-10'}}
  const works=[{...work,channels},{...work,id:'b',channels},{...work,id:'c'}]
  const snapshots=[end,{...end,workId:'b'},snap('2026-12-14',1,1,{workId:'c'}),{...end,workId:'c'}]
  const {playback} = report(snapshots,{works})
  assert.equal(playback.period.total,25)
  assert.equal(playback.period.rows.length,1)
  assert.equal(playback.lifetime.total,50)
  assert.equal(playback.trend.at(-1).total,null)
  assert.equal(playback.unallocated,25)
  const added={works:[{...work,channels:{douyin:{...live,publishedAt:'2026-12-11'}}}]}
  for(const patch of [{platformWorkId:'other'},{window:'累计'}]) {
    assert.equal(report([snap('2026-12-12',10,2,patch),end],added).playback.period.total,null)
  }
})

test('跨年按北京时间切日，互动的四类口径独立处理，区间内可核对的增量等于逐日和跨日之和', () => {
  const shots = [['2026-12-24 20:00',100,12],['2026-12-30 20:00',127,6],['2026-12-31 20:00',1,5],['2026-12-31T16:05:00Z',133,2]]
    .map(([date,value,net])=>snap(date,value,net,{metrics:{播放次数:value,点赞数:net,评论数:net,收藏数:net,分享数:net}}))
  for(const key of ['点赞数','评论数','收藏数','分享数']) {
    const {playback,engagement}=workReport({...catalog,snapshots:shots},'2027-01-01',8,key,parseTime)
    assert.equal(playback.period.total,33)
    assert.equal(playback.unallocated,33)
    assert.equal(engagement.period.total,-10)
    assert.equal(engagement.trend.at(-1).total,-3)
    for(const s of [playback,engagement]) assert.equal(s.trend.reduce((n,d)=>n+(d.total??0),0)+s.unallocated,s.period.total)
  }
})

test('同一作品的自媒体和专辑渠道、账号与快照分别展示，原始目录不变', () => {
  const album = { status: 'listed', account: '艺术家' }
  const platforms = ['stickers', 'wechat', 'wechat__article', 'channels'].map(id => ({ id }))
  const mixed = { id: 'both', channels: { wechat: live, wechat__article: live, stickers: album, channels: live } }
  const works = [{ id: 'album', channels: { stickers: album } }, mixed, { id: 'empty', channels: {} }]
  const rows = platforms.map(({ id }) => ({ platform: id, workId: 'both' }))
  const source = { works, platforms, snapshots: [...rows, { platform: 'stickers', workId: 'empty' }],
    accountAliases: rows, accountRegistry: rows, agentTasks: rows, followerChanges: rows, followerSnapshots: rows }
  const original = structuredClone(source)
  const { media, albums } = splitCatalog(source)
  assert.deepEqual(media.works.map(w => w.id), ['both', 'empty'])
  assert.deepEqual(albums.works.map(w => w.id), ['album', 'both'])
  assert.deepEqual(Object.keys(media.works[0].channels), ['wechat', 'wechat__article', 'channels'])
  assert.deepEqual(albums.works[1].channels, { stickers: album })
  assert.deepEqual(media.platforms, platforms.slice(1))
  assert.deepEqual(albums.platforms, platforms.slice(0, 1))
  for (const key of ['snapshots', 'accountAliases', 'accountRegistry', 'agentTasks', 'followerChanges', 'followerSnapshots']) {
    assert.deepEqual(media[key], rows.slice(1))
    assert.deepEqual(albums[key], rows.slice(0, 1))
  }
  assert.deepEqual(source, original)
})

test('30 天按完整边界排名，排除图文、阅读人数和发送，评论单独以条统计', () => {
  const works = [{ ...work, channels: { douyin: live, xhs: live, xhs__image_set: live, wechat: live, stickers: live } }]
  const snapshots = ['douyin', 'xhs', 'xhs__image_set', 'wechat', 'stickers'].flatMap(platform => ['2026-11-15', '2026-12-15'].map((date, i) => snap(date, 0, 0, {
    platform, metrics: { 播放次数: i, 观看数: i * 5, 阅读人数: i * 100, 累计发送: i * 200, 评论数: i * 3, 点赞数: i * 10 },
  })))
  const { playback, engagement } = report(snapshots, { works }, 30, '评论数')
  assert.equal(playback.trend.length, 30)
  assert.equal(playback.period.total, 6)
  assert.deepEqual(playback.period.rows.map(r => r.platform), ['xhs', 'douyin'])
  assert.equal(engagement.period.total, 6)
  assert.equal(report(snapshots, { works }).playback.period.total, null)
})

test('同一作品的视频、图文和文章分列，公众号阅读人数不计入播放或浏览次数', () => {
  const keys = ['wechat','wechat__article','wechat__image_set','xhs__image_set','douyin','stickers']
  const works = [{...work, channels:Object.fromEntries(keys.map(id=>[id,live]))}]
  const snapshots = keys.flatMap((platform,i)=>[start,end].map((s,j)=>({...s,platform,metrics:{
    阅读人数:10+j*(i+1), 观看数:20+j*6, 播放次数:30+j*7, 点赞人数:4-j, 留言条数:j, 划线人数:j,
  }})))
  const data={...catalog,works,snapshots}
  const get=(kind,people,metric='点赞人数')=>workReport(data,'2026-12-15',7,metric,parseTime,kind,people)
  assert.equal(get('video',false).playback.period.total,7)
  assert.equal(get('video',true).playback.period.total,1)
  assert.equal(get('image_set',false).playback.period.total,6)
  assert.equal(get('image_set',true).playback.period.total,3)
  const article=get('article',true)
  assert.equal(article.playback.period.total,2)
  assert.equal(article.engagement.period.total,-1)
  assert.equal(get('article',true,'留言条数').engagement.period.total,1)
  assert.deepEqual(article.details('a',article.playback.period)[0].values,[2,-1,1,null,null,1])
  assert.equal(get('article',false).playback.period.total,null)
  const html=render(h(OverviewMetrics,{catalog:data,today:'2026-12-15'}),data)
  for(const text of ['视频 2','图文 2','文章 1','累计阅读人数 11 人','累计播放 37 次']) assert.ok(html.includes(text),text)
})

test('总览保留平台复盘事件，紧凑登录与完整管理使用同一批次', () => {
  const sync = { state: { batch: { status: 'awaiting_login', entries: [{ id: 'x', status: 'awaiting_login', platform: 'douyin', mode: 'works' }] } }, update() {} }
  assert.match(render(h(OverviewCapture, { sync })), /href="#analytics\?collection=1"/)
  const management = render(h(TrafficSync, { sync, drawer: true }))
  assert.equal(management.match(/id="traffic-heading"/g)?.length, 1)
  assert.match(management, /data-expanded="true"/)
  assert.doesNotMatch(management, /(?:展开|收起)采集工具/)
  for (const label of ['登录后继续', '已结束 0 / 1 项', '采集策略', '智能采集', '全平台采集账号清单']) assert.ok(management.includes(label), label)
  const recent = { ...catalog, works: [{ ...work, channels: { douyin: { ...live, publishedAt: '2026-12-15 10:00' } } }] }
  const html = render(h(Overview, { catalog: recent, request() {}, publicationSync: { state: {} } }), recent)
  assert.match(html, /data-goto="review" data-goto-platform="douyin"/)
  for (const [href, label] of [['#analytics', '运营概况'], ['#analytics?collection=1', '数据采集']]) {
    const link = html.match(/<a\b[^>]*>[\s\S]*?<\/a>/g)?.find(a => a.includes(`href="${href}"`))
    assert.ok(link, href)
    assert.match(link, /class="[^"]*overview-action/)
    assert.match(link, /<svg [^>]*aria-hidden="true"/)
    assert.equal(link.replace(/<[^>]+>/g, '').trim(), label)
  }
  assert.doesNotMatch(html, /id="traffic-heading"/)
})

test('跨平台拆分区分缺测和零，按作品 ID 合并同名作品，展开逐项读数', () => {
  const works = [{...work,channels:{douyin:live,xhs:live,channels:live}},{...work,id:'b'}]
  const rows = [start,end,...[start,end].flatMap((s,i)=>[
    {...s,platform:'xhs',metrics:{观看数:10+i,收藏数:i}},
    {...s,workId:'b',metrics:{播放次数:0}},
  ])]
  const result = report(rows,{works})
  assert.deepEqual(result.platforms.map(p=>[p.id,p.playback.period.total]),[['douyin',15],['xhs',1],['channels',null]])
  assert.deepEqual(byWork(result.playback.period.rows).map(r=>[r.work.id,r.delta]),[['a',16],['b',0]])
  assert.deepEqual(result.details('a',result.playback.period).map(p=>p.values),[
    [15,-1,null,null,null],[1,null,null,1,null],[null,null,null,null,null],
  ])
  const data={...catalog,works,snapshots:rows}
  const html=render(h(OverviewMetrics,{catalog:data,today:'2026-12-15',sync:{cadence:[{platform:'channels',needsLogin:true}]}}),data)
  assert.match(html,/待登录/)
  assert.equal(html.match(/class="om-spark"/g).length,3)
  assert.equal(html.match(/class="om-check"/g).length,1)
  assert.doesNotMatch(html,/可比 |累计覆盖/)
  assert.match(html,/按作品/)
})

test('区间缺端点时明确显示单日榜及实际日期', () => {
  const data = { ...catalog, snapshots: [snap('2026-12-14', 23, 2), end] }
  const html = render(h(OverviewMetrics, { catalog: data, today: '2026-12-15' }), data)
  assert.match(html, /单日作品渠道榜 · 12-14 至 12-15/)
  assert.match(html, /data-work="a"/)
  assert.match(html, /本周期数据不足/)
  assert.doesNotMatch(html, /class="om-spark"/)
})
