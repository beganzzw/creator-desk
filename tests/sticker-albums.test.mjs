// Exercise the reader's page callbacks in a rendered offline fixture.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { approvedDetailUrl, readAlbumView, verifiedManageUrl } from '../scripts/sticker-albums.mjs'

const browser = [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(path => path && existsSync(path))
const origin = 'https://sticker.weixin.qq.com'
const managePrefix = origin + '/cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid='
const url = managePrefix + 'stiker_A123z'

function scenario() {
  const row = document.querySelector('tbody tr')
  const anchor = row.querySelector('a')
  const name = '同名测试'
  const clicks = []
  document.onclick = event => { event.preventDefault(); clicks.push(event.target.innerText) }
  const inspect = () => readAlbumView({ origin }).albums[0]
  const open = () => readAlbumView({ origin, openDetail: name })
  const first = inspect()
  const clicked = [open()]
  row.after(row.cloneNode(true))
  clicked.push(open())
  row.nextSibling.remove()
  anchor.removeAttribute('href')
  clicked.push(open())
  anchor.href = 'javascript:alert(1)'
  clicked.push(open())
  anchor.href = '#'
  clicked.push(open())
  anchor.setAttribute('href', url.slice(origin.length))
  const direct = inspect().manageUrl
  clicked.push(open())
  row.cells[1].innerText = '审核通过待确认'
  const unknown = inspect().status
  anchor.removeAttribute('href')
  clicked.push(open())
  const capture = () => approvedDetailUrl({ name, managePrefix })
  const details = [capture()]
  const status = document.querySelector('h2 + span')
  status.style.display = 'none'
  details.push(capture())
  status.style.display = ''
  const title = document.querySelector('main h2')
  title.innerText = '另一张专辑'
  details.push(capture())
  title.innerText = name
  document.querySelector('.sticker_detail_overview_foot button').hidden = true
  details.push(capture())
  return { first: [first.status, first.manageUrl, first.canOpen], clicked, clicks, direct, unknown, details }
}

test('list and detail DOM verify the exact album, status, action and destination', { skip: !browser && 'Set CHROME_BIN for DOM tests' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sticker-album-reader-'))
  try {
    const path = join(dir, 'fixture.html')
    await writeFile(path, `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'"><base href="${origin}/">
      <div class="opus_list_box"><div class="opus_list_box_head"><h2 class="opus_list_box_head_title">我的作品</h2><label><input type="radio" checked>专辑</label></div>
      <div class="opus_list_box_body"><table><thead><tr><th>作品</th><th>状态</th><th>最后更新</th><th>操作</th></tr></thead>
      <tbody><tr><td>同名测试</td><td>审核通过</td><td>2026-01-01</td><td><a href="javascript:;">详情</a><button>上架</button></td></tr></tbody></table></div><div class="opus_list_box_foot"></div></div>
      <main><h1>表情专辑</h1><article><div><div><h2>同名测试</h2><span>审核通过</span></div></div>
      <div class="sticker_detail_overview_foot"><button>上架</button><button>撤回编辑</button></div></article><aside>审核通过<button>上架</button></aside></main>
      <pre id="result"></pre><script>{ const origin=${JSON.stringify(origin)}, managePrefix=${JSON.stringify(managePrefix)}, url=${JSON.stringify(url)};
      const location={origin, href:url}; ${readAlbumView}\n${approvedDetailUrl}\ntry {result.textContent=JSON.stringify((${scenario})())} catch(e){result.textContent=JSON.stringify({error:e.message})} }</script>`)
    const { stdout } = await promisify(execFile)(browser, ['--headless', '--disable-gpu', '--disable-background-networking', '--no-first-run',
      `--user-data-dir=${join(dir, 'profile')}`, '--dump-dom', pathToFileURL(path).href], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 })
    const value = JSON.parse(stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1] || '{}')
    assert.deepEqual(value, { first: ['approved', null, true], clicked: [true, false, true, false, false, false, false],
      clicks: ['详情', '详情'], direct: url, unknown: 'unknown', details: [url, null, null, null] })
    assert.equal(verifiedManageUrl(value.direct), url)
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }) }
})
