import test from 'node:test'
import assert from 'node:assert/strict'
import { readComments, selectCommentPage } from '../scripts/work-comment-reader.mjs'

const videoId = '9100000000000000001'
const account = '合成账号'
const job = { scope: 'work', commentId: '', after: '' }
const row = id => ({ id: String(id), text: '正文', author: '读者', isAuthor: false, createdAt: null,
  replyCount: 0, replies: [], canLoadReplies: false })
const rows = Array.from({ length: 21 }, (_, i) => row(9200000000000000001n + BigInt(i)))

test('rejects mismatched targets, imprecise IDs and foreign cursors before opening a browser', async () => {
  for (const input of [{ videoId: Number(videoId) }, { account: '' }, { commentId: 42 },
    { url: 'https://www.douyin.com/video/9100000000000000002' }, { url: `https://example.com/video/${videoId}` },
    { url: `https://attacker@www.douyin.com/video/${videoId}` }, { cursor: 'other.1' }]) {
    await assert.rejects(readComments({ videoId, account, ...input }), /ID|账号|不匹配/)
  }
})

test('pages use native IDs as anchors, preserve 64-bit precision and require an observed next row', () => {
  const first = selectCommentPage({ items: rows, ended: true }, job)
  assert.deepEqual(first.items, rows.slice(0,20))
  assert.equal(first.nextCursor, `work.${rows[19].id}`)
  assert.equal(first.hasMore, true)
  const last = selectCommentPage({ items: [row('123'), ...rows], ended: true }, { ...job, after: rows[19].id })
  assert.deepEqual(last.items, [rows[20]])
  assert.equal(last.hasMore, false)
  assert.equal(last.nextCursor, null)
  assert.throws(() => selectCommentPage({ items: [], ended: true }, { ...job, after: rows[19].id }), /上一页/)
})

test('distinguishes a verified empty list, an unfinished read and an observed partial page', () => {
  assert.equal(selectCommentPage({ items: [], ended: false }, job), null)
  assert.throws(() => selectCommentPage({ items: [], ended: false }, job, true), /无法确认/)
  assert.deepEqual(selectCommentPage({ items: [], ended: true }, job).items, [])
  const partial = selectCommentPage({ items: [rows[0]], ended: false }, job, true)
  assert.match(partial.source, /当前已加载部分/)
  assert.equal(partial.hasMore, false)
})

test('reply pages come only from the requested parent and preserve already visible reply counts', () => {
  const parent = { ...row('1'), replies: rows, replyCount: rows.length }
  const state = { items: [parent, row('2')], ended: true }
  const first = selectCommentPage(state, job).items[0]
  assert.equal(first.canLoadReplies, true)
  assert.equal(first.replyCount, 21)
  assert.deepEqual(first.replies, [])
  const fullPreview = { ...parent, replies: rows.slice(0,20), canLoadReplies: true }
  assert.deepEqual(selectCommentPage({ items: [fullPreview], ended: true }, job).items[0].replies, [])
  assert.deepEqual(selectCommentPage(state, { ...job, commentId: '1' }).items, rows.slice(0,20))
  assert.deepEqual(selectCommentPage(state, { ...job, commentId: '1', after: rows[19].id }).items, rows.slice(20))
  assert.deepEqual(selectCommentPage(state, { ...job, commentId: '2' }).items, [])
  assert.throws(() => selectCommentPage(state, { ...job, commentId: '3' }), /父评论/)
})
