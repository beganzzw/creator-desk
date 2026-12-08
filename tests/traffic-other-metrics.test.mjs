import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readOther } from '../scripts/traffic-other.mjs'

function node(innerText = '', selectors = {}) {
  return { innerText, textContent: innerText, ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: 'visible' }) } },
    getClientRects: () => [1], querySelectorAll: s => selectors[s] ?? [], querySelector: s => selectors[s]?.[0] ?? null }
}
const channel = 'UC' + 'x'.repeat(22)
const id = 'abcdefghijk'
const origin = 'https://studio.youtube.com'
function youtubeList(likes, path) {
  const link = { ...node('Fixture film'), href: `${origin}/video/${id}/edit` }
  const row = node('', { '#video-title': [link], 'a[href]': [link], '.tablecell-views': [node('1,234')], '.tablecell-comments': [node('0')],
    '.tablecell-likes': likes == null ? [] : [node(likes)] })
  const section = node('', { 'ytcp-video-row': path.endsWith('/upload') ? [row] : [], '.no-content-header': [node('No content available')] })
  const pager = { ...node(), hasAttribute: s => s === 'disabled' }
  return node('', { 'ytcp-video-section-content': [section], 'ytcp-table-footer #navigate-after,ytcp-table-footer #next-page': [pager] })
}
function pageFor(platform, listDocument) {
  let location
  return {
    async goto(url) { location = new URL(url) },
    async evaluate(fn, arg) {
      if (fn.name === 'readIdentity') return { name: 'fixture', key: platform === 'youtube' ? channel : 'fixture' }
      if (!fn.name && platform === 'wechat') return 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish'
      assert.equal(fn.name, 'readList')
      return structuredClone(runInNewContext(`(${fn})(arg)`, { arg, document: listDocument(location.pathname), location, URL }))
    },
  }
}

test('YouTube count, rating percentage and likes count are independent on the Studio row', async () => {
  for (const [cell, likeCount, ratio] of [['95.5%\n17 likes',17,95.5], ['0%\n0 个赞',0,0], ['100%',null,100],
    ['12 likes',12,null], ['—',null,null], ['101%\n1.2K likes',null,null], ['82%\n31%\n4 likes',4,null], [null,null,undefined]]) {
    const page = pageFor('youtube', path => youtubeList(cell, path))
    const reply = await readOther(page, { platform: 'youtube', account: 'fixture', works: [{id}] })
    assert.equal(reply.complete, true)
    const [r] = reply.rows
    assert.equal(r.id, id); assert.equal(r.metrics.观看次数, 1234); assert.equal(r.metrics.评论数, 0)
    assert.equal(r.metrics.点赞数, likeCount); assert.equal(r.metrics.点赞比, ratio)
  }
})

test('MP publication tooltips keep per-person metrics, comment entries and missing values distinct', async () => {
  const items = [['阅读人数','7'],['分享人数','0'],['点赞人数','—'],['留言条数','2'],['阅读次数','18'],['分享次数','12'],['推荐人数','4'],['推荐人数','5']]
    .map(([label,value]) => node('', { '.weui-desktop-tooltip': [node(label)], '.weui-desktop-mass-media__data__inner': [node(value)] }))
  const title = { ...node('消息'), href: 'https://mp.weixin.qq.com/s/fixture' }
  const row = { ...node('', { 'a.weui-desktop-mass-appmsg__title': [title], '.weui-desktop-mass-media__data-list .weui-desktop-tooltip__wrp': items }),
    parentElement: { closest: () => null }, matches: () => false }
  const card = node('', { '.weui-desktop-mass-media': [row], '.weui-desktop-mass__status_text': [node('已发表')] })
  const page = pageFor('wechat', () => node('', { '.publish_hover_content': [card] }))
  const reply = await readOther(page, { platform: 'wechat', account: 'fixture', works: [] })
  assert.deepEqual(reply.rows[0].metrics, { 阅读人数: 7, 分享人数: 0, 点赞人数: null, 留言条数: 2, 推荐人数: null })
})
