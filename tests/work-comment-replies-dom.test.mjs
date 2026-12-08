// Exercise the actual Page.evaluate callback and replay logic against a rendered,
// offline document. Chromium uses a fresh temp profile and a fixture with no subresources.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { inspectPage, readLoadedPage, selectCommentPage } from '../scripts/work-comment-reader.mjs'

const browser = [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p))

async function scenario() {
  const profile = 'https://www.douyin.com/user/synthetic'
  function row(id, text) {
    return `<article data-e2e="comment-item"><section><div class="comment-item-info-wrap"><a href="${profile}"><span data-click-from="title">合成作者</span></a><div data-e2e="video-comment-more"><span id="tooltip_${id}">...</span></div></div><div><span>${text}</span></div><div><span>今天</span></div><div><button>回复</button></div></section><div class="replyContainer"></div></article>`
  }
  const list = document.querySelector('[data-e2e="comment-list"]')
  let clicks
  function reset() {
    clicks = []
    list.innerHTML = `<div>${row('11','展开9条回复')}</div><div>${row('12','合成正文')}</div><div>暂时没有更多评论</div>`
    for (const [index, id] of ['11','12'].entries()) {
      const container = list.children[index].querySelector('.replyContainer')
      const button = document.createElement('button')
      button.innerHTML = `<span>${index === 0 ? '展开 21 条回复' : '展开更多回复'}</span>`
      const forged = list.children[index].querySelector('section > div:nth-child(2)')
      forged.addEventListener('click', () => clicks.push('正文'))
      button.onclick = () => {
        clicks.push(id)
        if (id === '12') return // Visible but stalled. Cannot confirm an empty thread.
        const offset = container.querySelectorAll('article').length
        for (let n = offset; n < (offset ? 21 : 20); n++) button.insertAdjacentHTML('beforebegin', row(100 + n, `合成回复${n}`))
        if (offset) button.remove()
        else button.innerHTML = '<span>展开更多回复</span>'
      }
      container.append(button)
    }
  }
  const job = { url: location.origin + location.pathname, account: '合成作者', scope:'thread', after:'', commentId:'' }
  const page = { evaluate: (fn,arg) => fn(arg), waitForTimeout: async () => {} }
  reset()
  const main = await readLoadedPage(page, job)
  const overview = main.items.map(i => [i.replyCount, i.replyCountExact, i.canLoadReplies, i.replies.length])
  const initialClicks = clicks.slice()
  const first = await readLoadedPage(page, { ...job, commentId:'11' })
  const firstClicks = clicks.slice()
  reset()
  const second = await readLoadedPage(page, { ...job, commentId:'11', after:first.nextCursor.split('.')[1] })
  const secondClicks = clicks.slice()
  reset()
  let stalled
  try { await readLoadedPage(page, { ...job, commentId:'12' }) } catch (e) { stalled = e.message }
  return { overview, initialClicks, firstClicks, secondClicks, stalledClicks: clicks, stalled,
    first: [first.items.length, first.nextCursor, first.hasMore], second: [second.items.map(i => i.id), second.nextCursor, second.hasMore] }
}

test('offline DOM scopes expansion, handles counted and uncounted controls, replays pagination, and rejects stalled replies', { skip: !browser && 'Set CHROME_BIN to run the rendered DOM fixture' }, async () => {
  const dir = await mkdtemp(join(tmpdir(),'creator-comment-dom-'))
  try {
    const path = join(dir,'fixture.html')
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'"><div data-e2e="video-detail"><div data-e2e="user-info"><a href="https://www.douyin.com/user/synthetic">合成作者</a></div><div><div id="comment-input-container"><a href="https://www.douyin.com/user/synthetic">我</a></div><div data-e2e="comment-list"></div></div></div><pre id="result"></pre><script>
const pageSize=20, source='offline'; ${inspectPage}\n${selectCommentPage}\n${readLoadedPage}\n(${scenario})().then(v=>result.textContent=JSON.stringify(v)).catch(e=>result.textContent=JSON.stringify({error:e.message}));</script>`
    await writeFile(path,html)
    const { stdout } = await promisify(execFile)(browser, ['--headless','--disable-gpu','--disable-background-networking','--no-first-run',
      `--user-data-dir=${join(dir,'profile')}`, '--dump-dom', pathToFileURL(path).href], {timeout:30000,maxBuffer:4*1024*1024})
    const data = JSON.parse(stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1] || '{}')
    assert.deepEqual(data, { overview: [[21,true,true,0],[0,false,true,0]], initialClicks:[],
      firstClicks:['11'], secondClicks:['11','11'], stalledClicks:['12'], stalled:'指定父评论的展开入口未返回新的可见回复，无法确认回复终点。',
      first:[20,'thread.119',true], second:[['120'],null,false] })
  } finally { await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150}) }
})
