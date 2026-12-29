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
import { runInNewContext } from 'node:vm'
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

// Run the real job entry point and Page callbacks against an in-memory profile and album table.
async function trafficFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sticker-traffic-reader-'))
  const original = globalThis.taskSpace
  t.after(() => {
    if (original === undefined) delete globalThis.taskSpace
    else globalThis.taskSpace = original
    return rm(dir, { recursive: true, force: true })
  })
  const results = []
  t.mock.method(console, 'log', line => {
    assert.ok(line.startsWith('TRAFFIC_PLATFORM_JSON='))
    results.push(JSON.parse(line.slice('TRAFFIC_PLATFORM_JSON='.length)))
  })
  const node = (innerText, children = {}) => ({ innerText, getClientRects: () => [1],
    querySelector: key => children[key]?.[0] ?? null, querySelectorAll: key => children[key] ?? [] })
  const cells = values => values.map(value => node(value))
  const actions = href => node('', { a: href ? [{ ...node('详情'), href, closest: () => null,
    getAttribute: key => key === 'href' ? href : null }] : [] })
  return async (works, rows, { artist = '画师', finalArtist = artist, footer = '1 / 1' } = {}) => {
    const table = node('', {
      'thead th,thead td': cells(['作品', '状态', '最后更新', '累计下载', '累计发送', '操作']),
      'tbody > tr': rows.map(values => ({ ...node(''), cells: [...cells(values.slice(0, 5)), actions(values[5])] })),
    })
    const box = node('', {
      '.opus_list_box_head_title': [{ childNodes: [{ nodeType: 3, textContent: '我的作品' }] }],
      '.opus_list_box_head label': [node('专辑', { 'input[type="radio"]': [{ checked: true }] })],
      '.opus_list_box_body': [node('')], '.opus_list_box_body table': [table], '.opus_list_box_foot': [node(footer)],
    })
    let document, location, checks = 0
    const page = {
      async goto(href) {
        location = new URL(href)
        if (href === origin + '/') {
          document = node('', { '.opus_list_box': [box] })
          return
        }
        assert.equal(href, origin + '/cgi-bin/mmemoticonwebnode-bin/pages/profile/account')
        const pane = node('', { ':scope > .label': [node('名称')], ':scope > .content': [node(checks++ ? finalArtist : artist)] })
        pane.parentElement = node('', { ':scope > :first-child *': [node('艺术家主页信息')] })
        document = node('', { '.pane': [pane] })
      },
      async evaluate(fn, arg) {
        return runInNewContext(`(${fn})(arg)`, { arg, document, location, getComputedStyle: () => ({ visibility: 'visible' }) })
      },
    }
    globalThis.taskSpace = async () => ({ page: () => page, async finish() {} })
    const index = results.length
    const file = join(dir, `job-${index}.json`)
    await writeFile(file, JSON.stringify({ platform: 'stickers', mode: 'works', account: '画师', interactive: false, works }), { mode: 0o600 })
    const script = new URL('../scripts/traffic-platform.mjs', import.meta.url)
    script.searchParams.set('job', file)
    await import(script.href)
    assert.equal(results.length, index + 1)
    return results[index]
  }
}

const target = { workId: 'one', title: '本地名', platformTitle: '测试专辑', url }
const listed = ['测试专辑', '已上架', '2026-01-01', '1,234', '0']
const permalink = origin + '/album/album-1/?from=share'

test('sticker traffic matches a unique listed name without copying a registered link or ID into the observation', async t => {
  const read = await trafficFixture(t)
  for (const work of [{ workId: 'one', title: '测试专辑' }, target, { ...target, url: origin },
    { ...target, url: origin + '/' }, { ...target, url: permalink, id: 'album-1' }]) {
    const result = await read([work], [listed])
    assert.deepEqual(result, { status: 'ok', platform: 'stickers', platformName: '微信表情开放平台', account: '画师', complete: true,
      rows: [{ id: null, title: '测试专辑', metrics: { 累计下载: 1234, 累计发送: 0 }, units: { 累计下载: '次', 累计发送: '次' },
        source: '微信表情开放平台 · 我的作品 · 专辑' }], skipped: [] })
  }
})

test('sticker links cannot override artist, pagination or title ambiguity checks', async t => {
  const read = await trafficFixture(t)
  assert.deepEqual(await read([target], [listed], { artist: '他人' }), { status: 'error', reason: 'account_mismatch' })
  assert.deepEqual(await read([target], [listed], { finalArtist: '他人' }), { status: 'error', reason: 'account_changed' })
  const partial = await read([target], [[...listed, url]], { footer: '1 / 2' })
  assert.equal(partial.complete, false)
  assert.deepEqual(partial.rows, [])
  assert.deepEqual(partial.skipped, [{ workId: 'one', reason: 'pagination_unverified' }])
  const duplicate = { ...target, workId: 'two', url: permalink, id: 'album-1' }
  // Even a matching settings link in one of the two detail cells cannot resolve a duplicate name.
  for (const [works, rows] of [
    [[target], [[...listed, url], listed]],
    [[target, duplicate], [listed]],
  ]) {
    const result = await read(works, rows)
    assert.deepEqual(result.rows, [])
    assert.deepEqual(result.skipped, works.map(({ workId }) => ({ workId, reason: 'ambiguous_work' })))
  }
})

test('sticker traffic rejects conflicting IDs, untrusted links and unlisted albums', async t => {
  const read = await trafficFixture(t)
  const works = [
    { ...target, url: permalink, id: 'another' },
    { ...target, workId: 'two', url: url + '&token=private' },
    { ...target, workId: 'three', url: origin + '.example/album/album-1' },
    { ...target, workId: 'four', platformTitle: '待上架' },
    { ...target, workId: 'five', url: origin + '/other' },
    { ...target, workId: 'six', url: permalink.replace('https:', 'http:') },
  ]
  const result = await read(works, [listed, ['待上架', '审核通过', '2026-01-01', '5', '6'],
    ['另一专辑', '已上架', '2026-01-01', '10', '2', url]])
  assert.deepEqual(result.rows, [])
  assert.deepEqual(result.skipped, works.map(({ workId }) => ({ workId, reason: 'work_missing' })))
})
