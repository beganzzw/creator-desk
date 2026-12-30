"""Isolated MV3 test for side-panel work browsing, platform auto-detection, switching, and tab adoption.
Local ephemeral HTTP server + synthetic creator pages only; zero live workspace or network writes."""
import base64, hashlib, json, os, shutil, tempfile, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
QA_DIR = Path(os.getenv('PICKER_SHOT_DIR', '')) if os.getenv('PICKER_SHOT_DIR') else None

# Two distinct tiny PNGs for synthetic cover & 2-image set asset.
PNG_BYTES = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
)
PNG_SHA = hashlib.sha256(PNG_BYTES).hexdigest()
PNG2_BYTES = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
)
PNG2_SHA = hashlib.sha256(PNG2_BYTES).hexdigest()

ORIGIN = 'https://editor.invalid'
UPLOAD_VIDEO = f'{ORIGIN}/publish/publish?source=official&target=video'
UPLOAD_IMAGE = f'{ORIGIN}/publish/publish?source=official&target=image'
MANAGER_URL = f'{ORIGIN}/new/note-manager'
CHANNELS = 'https://channels.invalid'
CHANNELS_VIDEO = CHANNELS + '/platform/post/create'
CHANNELS_IMAGE = CHANNELS + '/platform/post/finderNewLifeCreate'

VIDEO_EDITOR_HTML = """<!doctype html><meta charset=utf-8>
<div class="publish-form">
  <input id="title-in" placeholder="填写标题会有更多赞哦" value="">
  <div id="post-textarea" contenteditable="true"></div>
</div>"""

IMAGE_EDITOR_HTML = """<!doctype html><meta charset=utf-8><style>
  .img-container,.format-img,img.preview,.tiptap{display:block}
  img.preview{width:80px;height:80px}
  .tiptap{min-height:40px}
</style>
<div id="web" class="publish-vue-container">
  <div class="creator-tab">上传视频</div>
  <div class="creator-tab active">上传图文</div>
  <div class="creator-tab">写长文</div>
  <div class="upload-container"><div class="upload-content"><div class="upload-wrapper"><div class="drag-over">
    <input class="upload-input" type="file" accept=".jpg,.jpeg,.png,.webp" multiple style="display:none">
    上传图片，或写文字生成图片
  </div></div></div></div>
</div>
<script>
let count = 0
function addTile(file) {
  count++
  document.querySelector('.img-list .top .status').textContent = count + '/18'
  const box = document.createElement('div')
  box.className = 'img-container'
  box.setAttribute('aria-busy', 'true')
  const wrap = document.createElement('div')
  wrap.className = 'format-img'
  const img = document.createElement('img')
  img.className = 'img preview'
  img.src = URL.createObjectURL(file)
  wrap.append(img)
  box.append(wrap)
  document.querySelector('.img-list .img-preview-area .flex-list').append(box)
  setTimeout(() => {
    box.setAttribute('aria-busy', 'false')
    const ctrl = document.createElement('div')
    ctrl.className = 'image-editor-control'
    ctrl.innerHTML = '<button type="button" class="edit-btn">编辑</button>'
    box.append(ctrl)
  }, 40)
}
document.addEventListener('change', e => {
  const input = e.target
  if (input.type !== 'file') return
  const file = input.files[0]
  if (input.classList.contains('upload-input')) {
    document.getElementById('web').innerHTML = `
      <div class="publish-page">
        <div class="img-list">
          <div class="top">
            <div class="status">0/18</div>
            <input type="file" accept=".jpg,.jpeg,.png,.webp" multiple style="display:none">
            <input type="file" accept=".jpg,.jpeg,.png,.webp" style="display:none">
          </div>
          <div class="img-upload-area"><div class="img-preview-area"><div class="flex-list"></div></div></div>
        </div>
        <div class="edit-container">
          <input class="d-text" type="text" placeholder="填写标题会有更多赞哦">
          <div class="tiptap ProseMirror" contenteditable="true"><p><br class="ProseMirror-trailingBreak"></p></div>
        </div>
      </div>`
    const body = document.querySelector('.tiptap.ProseMirror')
    body.addEventListener('paste', ev => {
      ev.preventDefault()
      const text = ev.clipboardData.getData('text/plain')
      body.innerHTML = text.split('\\n').map(line => '<p>' + (line || '<br class="ProseMirror-trailingBreak">') + '</p>').join('')
    })
    addTile(file)
  } else if (input.multiple) {
    addTile(file)
  }
})
</script>"""

MANAGER_HTML = """<!doctype html><meta charset=utf-8>
<div id="app">
<header class="account-name">验收账号</header>
<div class="note-card" data-impression='{"noteTarget":{"value":{"noteId":"0123456789abcdef01234567"}}}'>
  <div class="note-card__cover"><div class="play">▶</div><div class="play_time_wrap"><div class="play_time">01:29</div></div></div>
  <span class="note-card__tag">审核中</span>
  <span class="note-card__title">已预约作品标题</span>
  <div class="note-card__row--time">
    <div class="note-card__schedule">定时发布</div>
    <div class="note-card__time">2099-12-28 18:00</div>
  </div>
</div>
<div class="note-card" data-impression='{"noteTarget":{"value":{"noteId":"123456789abcdef012345678"}}}'>
  <div class="note-card__cover"><img class="content"></div>
  <span class="note-card__tag">审核中</span>
  <span class="note-card__title">黑白照图文标题</span>
  <div class="note-card__row--time">
    <span class="note-card__schedule">定时发布</span>
    <span class="note-card__time">2099-12-28 18:20 </span>
  </div>
</div>
</div>
<script>
const cards = [...document.querySelectorAll('.note-card')]
document.getElementById('app').__vue_app__ = {
  _container: {
    _vnode: {
      children: [
        { el: cards[0], component: { props: { note: {
          id: '0123456789abcdef01234567', display_title: '已预约作品标题', type: 'video',
          video_info: { duration: 89 }, images_list: [{ url: 'https://img.invalid/v' }],
          permission_code: 0, permission_msg: '', post_timing: true,
          schedule_post_time: Date.parse('2099-12-28T18:00:00+08:00'),
        } } } },
        { el: cards[1], component: { props: { note: {
          id: '123456789abcdef012345678', display_title: '黑白照图文标题', type: 'normal',
          images_list: [{ url: 'https://img.invalid/1' }, { url: 'https://img.invalid/2' }],
          permission_code: 0, permission_msg: '', post_timing: true,
          schedule_post_time: Date.parse('2099-12-28T18:20:00+08:00'),
        } } } },
      ],
    },
  },
}
</script>"""

PLATFORMS = [
    {'id': 'xhs', 'name': '小红书', 'basePlatform': 'xhs', 'contentType': 'video', 'color': '#c63356', 'upload': UPLOAD_VIDEO},
    {'id': 'xhs__image_set', 'name': '小红书 · 图文', 'basePlatform': 'xhs', 'contentType': 'image_set', 'color': '#c63356', 'upload': UPLOAD_IMAGE},
    {'id': 'douyin', 'name': '抖音', 'basePlatform': 'douyin', 'contentType': 'video', 'color': '#22233b', 'upload': 'https://dy.invalid/creator-micro/content/upload'},
]

# Mixed channel support matters here. A site with only one channel would bypass URL inference.
PLATFORMS.extend([
    dict(id='channels', name='视频号', basePlatform='channels', contentType='video', upload=CHANNELS_VIDEO),
    dict(id='channels__image_set', name='视频号 · 图文', basePlatform='channels', contentType='image_set', upload=CHANNELS + '/'),
])

def episode_fixture(ep):
    video_ready = ep >= 25
    return dict(id=f'ep-{ep}', title=f'连续选稿 {ep}', series='连续选稿', episode=str(ep), episodeNumber=ep,
                materialUpdatedAt=ep, activityAt=999 if ep == 21 else ep, channels=[
                    dict(id='channels', basePlatform='channels', contentType='video', ready=video_ready,
                         status='prepared' if video_ready else 'booked', statusLabel='已备稿' if video_ready else '已预约'),
                    dict(id='channels__image_set', basePlatform='channels', contentType='image_set', ready=True,
                         status='prepared', statusLabel='已备稿'),
                    dict(id='douyin', basePlatform='douyin', contentType='video', ready=True,
                         status='prepared', statusLabel='已备稿'),
                ])

WORKS_INDEX = {
    'platforms': PLATFORMS,
    'series': ['AI 知识大赏', '随笔', '连续选稿'],
    'works': [
        *[episode_fixture(ep) for ep in (28, 27, 26, 21, 24, 23, 25, 22)],
        {
            'id': 'w-new-img',
            'title': '最新图文作品（视频已预约）',
            'series': 'AI 知识大赏',
            'episode': '29',
            'episodeNumber': 29,
            'topic': '图文复用',
            'deliveryStage': '',
            'videoUpdatedAt': 1767000000000,
            'activityAt': 1767000000000,
            'coverHref': '/asset/cover.png',
            'channels': [
                {
                    'id': 'xhs', 'basePlatform': 'xhs', 'contentType': 'video',
                    'status': 'booked', 'statusLabel': '已预约', 'account': '验收账号',
                    'scheduledAt': '2099-12-30T06:00', 'publishedAt': '', 'blocked': True, 'materialError': '',
                    'ready': False, 'hasOwnCopy': True, 'configured': True, 'hasActiveTask': False,
                },
                {
                    'id': 'xhs__image_set', 'basePlatform': 'xhs', 'contentType': 'image_set',
                    'status': 'pending', 'statusLabel': '待准备', 'account': '',
                    'scheduledAt': '', 'publishedAt': '', 'blocked': False, 'materialError': '',
                    'ready': True, 'hasOwnCopy': False, 'configured': False, 'hasActiveTask': False,
                },
            ],
        },
        {
            'id': 'w-booked',
            'title': '已预约作品标题',
            'series': 'AI 知识大赏',
            'episode': '27',
            'episodeNumber': 27,
            'topic': '预约测试',
            'deliveryStage': '',
            'videoUpdatedAt': 1766800000000,
            'materialUpdatedAt': 1766950000000,
            'activityAt': 1766950000000,
            'coverHref': '/asset/cover.png',
            'channels': [
                {
                    'id': 'xhs', 'basePlatform': 'xhs', 'contentType': 'video',
                    'status': 'booked', 'statusLabel': '已预约（手动登记）', 'account': '验收账号',
                    'scheduledAt': '2099-12-28T18:00', 'publishedAt': '', 'blocked': True, 'materialError': '',
                    'ready': False, 'hasOwnCopy': True, 'configured': True, 'hasActiveTask': False,
                },
            ],
        },
        {
            'id': 'w-ready',
            'title': '黑白照上了色，能当原色看吗？',
            'series': 'AI 知识大赏',
            'episode': '28',
            'episodeNumber': 28,
            'topic': '上色原理',
            'deliveryStage': '',
            'videoUpdatedAt': 1766900000000,
            'activityAt': 1766900000000,
            'coverHref': '/asset/cover.png',
            'channels': [
                {
                    'id': 'xhs', 'basePlatform': 'xhs', 'contentType': 'video',
                    'status': 'prepared', 'statusLabel': '已备稿', 'account': '验收账号',
                    'scheduledAt': '', 'publishedAt': '', 'blocked': False, 'materialError': '',
                    'ready': True, 'hasOwnCopy': True, 'configured': True, 'hasActiveTask': False,
                },
                {
                    'id': 'xhs__image_set', 'basePlatform': 'xhs', 'contentType': 'image_set',
                    'status': 'prepared', 'statusLabel': '已备稿', 'account': '验收账号',
                    'scheduledAt': '', 'publishedAt': '', 'blocked': False, 'materialError': '',
                    'ready': True, 'hasOwnCopy': True, 'configured': True, 'hasActiveTask': False,
                },
                {
                    'id': 'douyin', 'basePlatform': 'douyin', 'contentType': 'video',
                    'status': 'pending', 'statusLabel': '待准备', 'account': '',
                    'scheduledAt': '', 'publishedAt': '', 'blocked': False, 'materialError': '',
                    'ready': True, 'hasOwnCopy': False, 'configured': False, 'hasActiveTask': False,
                },
            ],
        },
        {
            'id': 'w-essay',
            'title': '明天不用来了',
            'series': '随笔',
            'episode': '',
            'episodeNumber': -1,
            'topic': '',
            'deliveryStage': '',
            'videoUpdatedAt': 1766700000000,
            'activityAt': 1766700000000,
            'coverHref': '',
            'channels': [
                {
                    'id': 'xhs', 'basePlatform': 'xhs', 'contentType': 'video',
                    'status': 'prepared', 'statusLabel': '已备稿', 'account': '验收账号',
                    'scheduledAt': '', 'publishedAt': '', 'blocked': False, 'materialError': '',
                    'ready': True, 'hasOwnCopy': True, 'configured': True, 'hasActiveTask': False,
                },
                {
                    'id': 'douyin', 'basePlatform': 'douyin', 'contentType': 'video',
                    'status': 'prepared', 'statusLabel': '已备稿', 'account': '抖音号',
                    'scheduledAt': '', 'publishedAt': '', 'blocked': False, 'materialError': '',
                    'ready': True, 'hasOwnCopy': True, 'configured': True, 'hasActiveTask': False,
                },
            ],
        },
        {
            'id': 'w-legacy',
            'title': '旧备稿不应插队到最前',
            'series': 'AI 知识大赏',
            'episode': '03',
            'episodeNumber': 3,
            'topic': '旧稿回归',
            'deliveryStage': '',
            'videoUpdatedAt': 1764500000000,
            'materialUpdatedAt': 1764500000000,
            'activityAt': 4102444800000,  # A legacy timestamp contains a future booking on another platform.
            'coverHref': '',
            'channels': [
                {
                    'id': 'xhs', 'basePlatform': 'xhs', 'contentType': 'video',
                    'status': 'prepared', 'statusLabel': '已备稿', 'account': '验收账号',
                    'scheduledAt': '', 'publishedAt': '', 'blocked': False, 'materialError': '',
                    'ready': True, 'hasOwnCopy': True, 'configured': True, 'hasActiveTask': False,
                },
            ],
        },
    ],
}

def make_drafts():
    return {
        ('w-ready', 'xhs', ''): {
            'work': {'id': 'w-ready', 'title': '黑白照上了色，能当原色看吗？', 'series': 'AI 知识大赏'},
            'platform': {'id': 'xhs', 'name': '小红书', 'upload': UPLOAD_VIDEO},
            'channel': {'status': 'prepared', 'statusLabel': '已备稿', 'account': '验收账号'},
            'materialKey': 'key-ready-v1',
            'originalTitle': '黑白照上色真能还原原色？',
            'materials': {'title': '黑白照上色真能还原原色？', 'body': '第一段正文。', 'topics': '#AI知识大赏'},
            'copySource': {'mode': 'dedicated', 'platform': 'xhs', 'label': '本平台专属文案'},
            'copySources': [{'id': 'xhs', 'platform': 'xhs', 'label': '小红书文案', 'title': '黑白照上色真能还原原色？', 'body': '第一段正文。', 'topics': '#AI知识大赏', 'dedicated': True}],
            'adapted': False,
            'assets': [],
            'watchEnabled': True,
        },
        ('w-ready', 'xhs__image_set', 'manual'): {
            'method': 'manual',
            'channelId': 'xhs__image_set',
            'contentType': 'image_set',
            'scheduledAt': '',
            'work': {'id': 'w-ready', 'title': '黑白照上了色，能当原色看吗？', 'series': 'AI 知识大赏'},
            'platform': {'id': 'xhs', 'name': '小红书 · 图文', 'upload': UPLOAD_IMAGE},
            'channel': {'status': 'prepared', 'statusLabel': '已备稿', 'account': '验收账号'},
            'materialKey': 'key-img-manual-v1',
            'sourceMaterialKey': 'key-img-src-v1',
            'originalTitle': '黑白照图文标题',
            'materials': {'title': '黑白照图文标题', 'body': '图文正文内容。', 'topics': ''},
            'images': [
                {'name': '01.png', 'order': 1, 'href': '/asset/cover.png', 'sha256': PNG_SHA},
                {'name': '02.png', 'order': 2, 'href': '/asset/cover2.png', 'sha256': PNG2_SHA},
            ],
            'assets': [
                {'title': '01.png', 'href': '/asset/cover.png', 'path': '01.png', 'role': 'image'},
                {'title': '02.png', 'href': '/asset/cover2.png', 'path': '02.png', 'role': 'image'},
            ],
            'watchEnabled': False,
        },
        ('w-booked', 'xhs', ''): {
            'work': {'id': 'w-booked', 'title': '已预约作品标题', 'series': 'AI 知识大赏'},
            'platform': {'id': 'xhs', 'name': '小红书', 'upload': UPLOAD_VIDEO},
            'channel': {'status': 'booked', 'statusLabel': '已预约（手动登记）', 'account': '验收账号', 'scheduledAt': '2099-12-28T18:00'},
            'materialKey': 'key-booked-v1',
            'originalTitle': '已预约作品标题',
            'materials': {'title': '已预约作品标题', 'body': '预约正文内容。', 'topics': '#预约'},
            'blocked': '已手动登记平台预约，请先核对平台状态。',
            'assets': [],
            'watchEnabled': False,
        },
    }

def check_panel_layout(page, label, width, height):
    page.set_viewport_size({'width': width, 'height': height})
    page.wait_for_timeout(120)
    issues = page.evaluate("""() => {
      const problems = []
      if (document.documentElement.scrollWidth > window.innerWidth + 1) {
        problems.push(`horizontal overflow: ${document.documentElement.scrollWidth} > ${window.innerWidth}`)
      }
      for (const el of document.querySelectorAll('[title]')) {
        problems.push(`forbidden title tooltip on ${el.tagName}#${el.id}`)
      }
      for (const el of document.querySelectorAll('#picker [placeholder]')) {
        problems.push(`forbidden placeholder on ${el.tagName}#${el.id}`)
      }
      return problems
    }""")
    assert not issues, f'layout issues at {label} ({width}x{height}): {issues}'
    if QA_DIR:
        QA_DIR.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(QA_DIR / f'{label}-{width}.png'), full_page=False)

def run():
    drafts = make_drafts()
    requests_log = []
    posts = []

    class Fixture(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send_json(self, data, status=200):
            body = json.dumps(data, ensure_ascii=False).encode('utf8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin', '*'))
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin', '*'))
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.end_headers()

        def do_GET(self):
            parsed = urlsplit(self.path)
            requests_log.append(('GET', parsed.path, parsed.query))
            if parsed.path == '/':
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.end_headers()
                self.wfile.write(b'<!doctype html><meta charset=utf-8><h1>Workbench</h1>')
                return
            if parsed.path in ('/asset/cover.png', '/asset/cover2.png'):
                self.send_response(200)
                self.send_header('Content-Type', 'image/png')
                self.end_headers()
                self.wfile.write(PNG_BYTES if parsed.path.endswith('cover.png') else PNG2_BYTES)
                return
            if parsed.path == '/api/publish-works':
                return self.send_json(WORKS_INDEX)
            if parsed.path == '/api/accounts':
                return self.send_json({'accounts': [{'platform': 'xhs', 'account': '验收账号'}]})
            if parsed.path == '/api/publish':
                qs = parse_qs(parsed.query)
                wid = qs.get('workId', [''])[0]
                plat = qs.get('platform', [''])[0]
                method = qs.get('method', [''])[0]
                item = drafts.get((wid, plat, method))
                if not item:
                    return self.send_json({'error': 'not found'}, 404)
                if plat == 'xhs__image_set' and 'scheduledAt' in qs:
                    assert qs['scheduledAt'] == ['2099-12-28T18:20'] and qs['materialKey'] == [item['sourceMaterialKey']]
                    return self.send_json({**item, 'scheduledAt': qs['scheduledAt'][0], 'materialKey': 'key-img-booked'})
                return self.send_json(item)
            self.send_error(404)

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers['content-length'])))
            posts.append((self.path, body))
            if self.path == '/api/publish-title':
                d = drafts[('w-ready', 'xhs', '')]
                assert body['materialKey'] == d['materialKey']
                d['materials']['title'] = body['title'] or d['originalTitle']
                d['materialKey'] = 'key-ready-v2' if body['title'] else 'key-ready-v1'
                return self.send_json({'ok': True})
            if self.path == '/api/publish-manual':
                return self.send_json({'status': 'booked'})
            return self.send_json({'error': f'unexpected POST {self.path}'}, 500)

    with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server, tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        ext = Path(tmp) / 'ext'
        shutil.copytree(ROOT / 'chrome-extension', ext)
        desk = f'http://127.0.0.1:{server.server_port}'
        for name in ['manifest.json', 'desk-api.js', 'workbench.js', 'worker.js', 'creator-page.js', 'read-result.js', 'publishing-tools.js', 'written-editor.js', 'extra-fields.js']:
            p = ext / name
            p.write_text(
                p.read_text(encoding='utf8')
                 .replace('creator.xiaohongshu.com', 'editor.invalid')
                 .replace(':8789', f':{server.server_port}'),
                encoding='utf8',
            )
        mp = ext / 'manifest.json'
        manifest = json.loads(mp.read_bytes())
        assert manifest['version'] == '1.5.26', manifest['version']
        manifest['host_permissions'].extend([ORIGIN + '/*', CHANNELS + '/*'])
        manifest['optional_host_permissions'] = []
        mp.write_text(json.dumps(manifest), encoding='utf8')

        ctx = pw.chromium.launch_persistent_context(
            str(Path(tmp) / 'profile'),
            channel='chromium',
            executable_path=os.getenv('MV3_BROWSER'),
            headless=True,
            args=[
                f'--disable-extensions-except={ext}',
                f'--load-extension={ext}',
                '--no-proxy-server',
                '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
            ],
        )
        try:
            def handle_route(route):
                url = route.request.url
                if url.startswith((desk + '/', 'chrome-extension://')):
                    return route.continue_()
                if route.request.resource_type == 'document':
                    if url in (CHANNELS_VIDEO, CHANNELS_IMAGE):
                        return route.fulfill(content_type='text/html', body='<main>Creator</main>')
                    if url == UPLOAD_VIDEO:
                        return route.fulfill(content_type='text/html; charset=utf-8', body=VIDEO_EDITOR_HTML)
                    if url == UPLOAD_IMAGE:
                        return route.fulfill(content_type='text/html; charset=utf-8', body=IMAGE_EDITOR_HTML)
                    if url == MANAGER_URL:
                        return route.fulfill(content_type='text/html; charset=utf-8', body=MANAGER_HTML)
                return route.abort()

            ctx.route('**/*', handle_route)
            worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')

            # 1. Open creator page FIRST (no workbench click!)
            creator = ctx.pages[0]
            creator.goto(UPLOAD_VIDEO)

            # Open side panel page and inspect picker auto-open + active-tab detection
            panel = ctx.new_page()
            panel.set_viewport_size({'width': 360, 'height': 800})
            panel.goto(worker.url.replace('worker.js', 'panel.html'))
            expect(panel.locator('#picker')).to_be_visible()
            # Ensure auto-start is checked in local storage BEFORE picking
            panel.evaluate("chrome.storage.local.set({ 'creatorDesk:autoStart': true })")

            # Bring creator tab active so chrome.tabs.onActivated triggers platform auto-detection
            creator.bring_to_front()
            expect(panel.locator('#picker-detected')).to_contain_text('当前页 · 小红书·视频')
            expect(panel.locator('#picker-platform')).to_have_value('xhs')
            expect(panel.locator('#picker-scope-pending')).to_have_attribute('aria-pressed', 'true')
            # Under XHS video tab + 待发布: video-ready works sorted newest-first, legacy never hijacks top,
            # and image-only work follows below video-ready works; booked-only work is hidden.
            card_ids = lambda: panel.evaluate("[...document.querySelectorAll('.picker-card')].map(c => c.querySelector('[data-work-id]')?.dataset.workId)")
            expect(panel.locator('.picker-card')).to_have_count(4)
            assert card_ids() == ['w-ready', 'w-essay', 'w-legacy', 'w-new-img'], card_ids()
            check_panel_layout(panel, 'picker', 360, 800)
            check_panel_layout(panel, 'picker', 420, 900)
            panel.set_viewport_size({'width': 360, 'height': 800})

            # Same-tab navigation must update type priority. The other platform's ready video
            # must not qualify a booked Channels video. Image-only candidates remain selectable.
            creator.goto(CHANNELS_VIDEO)
            expect(panel.locator('#picker-platform')).to_have_value('channels')
            expect(panel.locator('#picker-detected')).to_contain_text('视频号·视频')
            ordered = [f'ep-{ep}' for ep in range(28, 20, -1)]
            assert card_ids() == ordered, card_ids()
            first = lambda: panel.locator('.picker-card .picker-channel:first-child').evaluate_all(
                'items => items.map(item => item.dataset.channelId)')
            assert first() == ['channels'] * 4 + ['channels__image_set'] * 4, first()
            check_panel_layout(panel, 'channels-video', 360, 800)
            creator.goto(CHANNELS_IMAGE)
            expect(panel.locator('#picker-detected')).to_contain_text('视频号·图文')
            assert card_ids() == ordered and first() == ['channels__image_set'] * 8, first()
            creator.goto(UPLOAD_VIDEO)
            expect(panel.locator('#picker-platform')).to_have_value('xhs')
            expect(panel.locator('#picker-detected')).to_contain_text('小红书·视频')
            assert not posts

            # All includes bookings, with episode 28 before 27 even when 27 was edited later.
            panel.locator('#picker-scope-all').click()
            expect(panel.locator('.picker-card')).to_have_count(5)
            assert card_ids() == ['w-new-img', 'w-ready', 'w-booked', 'w-essay', 'w-legacy'], card_ids()
            check_panel_layout(panel, 'picker-all', 360, 800)
            panel.locator('#picker-series').select_option('AI 知识大赏')
            expect(panel.locator('.picker-card')).to_have_count(4)
            assert card_ids() == ['w-new-img', 'w-ready', 'w-booked', 'w-legacy'], card_ids()
            panel.locator('#picker-series').select_option('')
            panel.locator('#picker-search').fill('27')
            expect(panel.locator('.picker-card')).to_have_count(1)
            expect(panel.locator('.picker-card')).to_contain_text('已预约作品标题')
            refresh = panel.get_by_role('button',name='刷新发布助手',exact=True)
            with panel.expect_response('**/api/publish-works'):
                refresh.click()
            expect(refresh).to_be_enabled()
            expect(panel.locator('#picker-search')).to_have_value('27')
            expect(panel.locator('.picker-card')).to_have_count(1)
            panel.locator('#picker-search').fill('')
            panel.locator('#picker-platform').select_option('douyin')
            panel.locator('#picker-series').select_option('连续选稿')
            assert card_ids() == ordered, card_ids()
            panel.locator('#picker-platform').select_option('all')
            panel.locator('#picker-series').select_option('随笔')
            expect(panel.locator('.picker-card')).to_have_count(1)
            expect(panel.locator('.picker-card')).to_contain_text('明天不用来了')
            panel.locator('#picker-series').select_option('')
            panel.locator('#picker-platform').select_option('xhs')
            panel.locator('#picker-scope-pending').click()

            # 2. Pick pending XHS video work while creator tab is active -> binds directly to creator tab, NO duplicate tab, NO auto-start!
            tabs_before = len(ctx.pages)
            creator.bring_to_front()
            panel.evaluate("document.querySelector('[data-work-id=\"w-ready\"][data-channel-id=\"xhs\"]').click()")
            expect(panel.locator('#draft')).to_be_visible()
            expect(panel.locator('#picker')).to_be_hidden()
            expect(panel.locator('#title')).to_have_text('黑白照上了色，能当原色看吗？')
            expect(panel.locator('#open-page')).to_have_text('切回发布页')
            expect(panel.locator('#receipt-heading')).to_have_text('平台结果')
            panel.wait_for_timeout(400)
            assert len(ctx.pages) == tabs_before, f'unexpected duplicate tab opened: {len(ctx.pages)} vs {tabs_before}'
            # Verify auto-start did NOT touch the editor!
            assert creator.locator('#title-in').input_value() == ''
            assert creator.locator('#post-textarea').inner_text().strip() == ''
            # Verify NO /api/publish-watch was called
            assert not any(path == '/api/publish-watch' for path, _ in posts)
            check_panel_layout(panel, 'draft', 360, 800)
            check_panel_layout(panel, 'refresh', 320, 800)
            item = drafts[('w-ready','xhs','')]
            original_title = item['materials']['title']
            item['materials']['title'] = '更新后的标题'
            item['materialKey'] = 'new-material'
            refresh.click()
            expect(panel.locator('#publish-title')).to_have_value('更新后的标题')
            panel.locator('#publish-title').fill('未保存的标题')
            dialogs = []
            def dismiss_refresh(dialog):
                dialogs.append(dialog.message)
                dialog.dismiss()
            panel.once('dialog',dismiss_refresh)
            refresh.click()
            expect(refresh).to_be_enabled()
            assert dialogs and '未保存' in dialogs[-1],dialogs
            expect(panel.locator('#publish-title')).to_have_value('未保存的标题')
            panel.locator('#publish-title').fill('更新后的标题')
            item['materials']['title'] = original_title
            item['materialKey'] = 'key-ready-v1'
            refresh.click()
            expect(panel.locator('#publish-title')).to_have_value(original_title)
            assert not posts and creator.locator('#title-in').input_value()==''
            print('PASS: refresh filters, fresh title, cancel unsaved edits, no writes',flush=True)

            # Edit & save title on panel-picked work; verify inspector copy/assets tab switch & inline title copy
            expect(panel.locator('#copy-title')).to_be_visible()
            expect(panel.locator('#inspector-tab-copy')).to_have_attribute('aria-selected', 'true')
            panel.locator('#inspector-tab-assets').click()
            expect(panel.locator('#inspector-panel-assets')).to_be_visible()
            expect(panel.locator('#inspector-panel-copy')).to_be_hidden()
            panel.locator('#inspector-tab-copy').click()
            expect(panel.locator('#inspector-panel-copy')).to_be_visible()
            panel.locator('#publish-title').fill('黑白照能还原原色吗')
            panel.locator('#save-title').click()
            expect(panel.locator('#reset-title')).to_be_visible()
            expect(panel.locator('#save-title')).to_be_disabled()
            assert any(path == '/api/publish-title' for path, _ in posts)

            # Manual click「仅填文案」fills the bound creator tab cleanly
            creator.bring_to_front()
            panel.evaluate("document.querySelector('#autofill').click()")
            expect(panel.locator('#feedback')).to_contain_text('文案已填入并回读一致')
            assert creator.locator('#title-in').input_value() == '黑白照能还原原色吗'
            assert '第一段正文' in creator.locator('#post-textarea').inner_text()

            # 3. Switch work via「切换作品」-> Escape returns -> switch to booked work -> read platform result
            panel.locator('#toggle-picker').click()
            expect(panel.locator('#picker')).to_be_visible()
            expect(panel.locator('#toggle-picker')).to_have_text('返回当前')
            panel.keyboard.press('Escape')
            expect(panel.locator('#picker')).to_be_hidden()
            expect(panel.locator('#draft')).to_be_visible()

            panel.locator('#toggle-picker').click()
            expect(panel.locator('#picker')).to_be_visible()
            panel.locator('#picker-scope-all').click()
            creator.goto(MANAGER_URL)
            creator.bring_to_front()
            panel.evaluate("document.querySelector('[data-work-id=\"w-booked\"][data-channel-id=\"xhs\"]').click()")
            expect(panel.locator('#draft')).to_be_visible(timeout=10000)
            expect(panel.locator('#title')).to_have_text('已预约作品标题')
            expect(panel.locator('#auto-box')).to_be_hidden()
            expect(panel.locator('#receipt')).to_be_visible()
            expect(panel.locator('#feedback')).to_contain_text('已手动登记平台预约')
            expect(panel.locator('#reload-receipt-accounts')).to_be_enabled()
            check_panel_layout(panel, 'booked-draft', 360, 800)
            creator.bring_to_front()
            panel.evaluate("document.querySelector('#read-result').click()")
            expect(panel.locator('[name=scheduledAt]')).to_have_value('2099-12-28T18:00', timeout=8000)
            expect(panel.locator('[name=reportedWorkId]')).to_have_value('0123456789abcdef01234567')
            expect(panel.locator('[name=account]')).to_have_value('验收账号')

            # 4. Pick written image_set channel -> verify image-ready works sort first (unconfigured new work beats old configured video!),
            # then load in manual mode and run full two-stage XHS upload & copy fill!
            creator.goto(UPLOAD_IMAGE)
            panel.locator('#toggle-picker').click()
            expect(panel.locator('#picker')).to_be_visible()
            panel.locator('#picker-scope-pending').click()
            creator.bring_to_front()
            expect(panel.locator('#picker-detected')).to_contain_text('当前页 · 小红书·图文')
            assert card_ids() == ['w-new-img', 'w-ready', 'w-essay', 'w-legacy'], card_ids()
            panel.evaluate("document.querySelector('[data-work-id=\"w-ready\"][data-channel-id=\"xhs__image_set\"]').click()")
            expect(panel.locator('#draft')).to_be_visible(timeout=10000)
            expect(panel.locator('#platform')).to_have_text('小红书 · 图文')
            expect(panel.locator('#manual-account-label')).to_be_visible()
            expect(panel.locator('#auto-fill-all')).to_be_disabled()
            panel.locator('#manual-account').check()
            expect(panel.locator('#auto-fill-all')).to_be_enabled()
            creator.bring_to_front()
            panel.evaluate("document.querySelector('#auto-fill-all').click()")
            expect(panel.locator('[data-step=video]')).to_have_attribute('data-state', 'done', timeout=10000)
            expect(panel.locator('[data-step=video]')).to_contain_text('2 张已核对')
            expect(panel.locator('[data-step=copy]')).to_have_attribute('data-state', 'done')
            expect(panel.locator('[data-step=confirm]')).to_have_attribute('data-state', 'ready')
            check_panel_layout(panel, 'image-draft', 360, 800)
            assert creator.locator('.img-list .top .status').inner_text().strip() == '2/18'
            assert creator.locator('input[placeholder="填写标题会有更多赞哦"]').input_value() == '黑白照图文标题'
            assert creator.locator('.tiptap.ProseMirror').inner_text().strip() == '图文正文内容。'

            # 4b. Read XHS image_set booked result from /new/note-manager (data-impression lacks noteType, Vue 3 provides type='normal')
            creator.goto(MANAGER_URL)
            creator.bring_to_front()
            panel.evaluate("document.querySelector('#read-result').click()")
            expect(panel.locator('select[name=status]')).to_have_value('booked', timeout=8000)
            expect(panel.locator('[name=scheduledAt]')).to_have_value('2099-12-28T18:20')
            expect(panel.locator('[name=reportedWorkId]')).to_have_value('123456789abcdef012345678')
            expect(panel.locator('[name=account]')).to_have_value('验收账号')
            expect(panel.locator('#read-feedback')).to_contain_text('审核中 · 定时发布 2099-12-28 18:20')
            assert all(path == '/api/publish-title' for path, _ in posts), posts
            check_panel_layout(panel, 'image-result', 360, 800)
            if QA_DIR:
                panel.locator('#receipt').screenshot(path=str(QA_DIR / 'image-receipt.png'))
            # Only a user save may submit the observed image booking to the isolated desk.
            panel.locator('#receipt button[type=submit]').click()
            expect(panel.locator('#status')).to_have_text('已预约（手动登记）')
            assert [(path, body) for path, body in posts if path != '/api/publish-title'] == [
                ('/api/publish-manual', dict(workId='w-ready', platform='xhs__image_set', contentType='image_set',
                 status='booked', scheduledAt='2099-12-28T18:20', reviewStatus='reviewing', account='验收账号',
                 reportedWorkId='123456789abcdef012345678', materialKey='key-img-booked'))], posts

            # 5. Pick from a non-creator tab -> tabId is null -> button says「打开发布页」, then click adopts or opens
            workbench = ctx.new_page()
            workbench.goto(desk + '/')
            panel.locator('#toggle-picker').click()
            expect(panel.locator('#picker')).to_be_visible()
            panel.locator('#picker-platform').select_option('xhs')
            panel.locator('#picker-scope-pending').click()
            workbench.bring_to_front()
            panel.evaluate("document.querySelector('[data-work-id=\"w-ready\"][data-channel-id=\"xhs\"]').click()")
            expect(panel.locator('#draft')).to_be_visible(timeout=10000)
            expect(panel.locator('#open-page')).to_have_text('打开发布页')

            # 5a. Simulate late adoption when user switches to already-open creator tab and clicks「仅填文案」
            creator.goto(UPLOAD_VIDEO)
            creator.bring_to_front()
            tabs_before_adopt = len(ctx.pages)
            panel.evaluate("document.querySelector('#autofill').click()")
            expect(panel.locator('#feedback')).to_contain_text('文案已填入并回读一致')
            expect(panel.locator('#open-page')).to_have_text('切回发布页')
            assert len(ctx.pages) == tabs_before_adopt, 'late adopt should reuse active creator tab without opening a duplicate'
            assert creator.locator('#title-in').input_value() == '黑白照能还原原色吗'

            # 5b. Pick again from non-creator tab and click「打开发布页」-> opens upload tab and updates button
            workbench.bring_to_front()
            panel.locator('#toggle-picker').click()
            panel.evaluate("document.querySelector('[data-work-id=\"w-ready\"][data-channel-id=\"xhs__image_set\"]').click()")
            expect(panel.locator('#draft')).to_be_visible(timeout=10000)
            expect(panel.locator('#open-page')).to_have_text('打开发布页')
            with ctx.expect_page(timeout=8000) as opened:
                panel.evaluate("document.querySelector('#open-page').click()")
            opened_page = opened.value
            expect(opened_page).to_have_url(UPLOAD_IMAGE, timeout=8000)
            expect(panel.locator('#open-page')).to_have_text('切回发布页')

            print('PASS: MV3 extension work picker, auto-detect, no auto-start, title edit, video and image bookings, explicit image receipt save, manual written mode, and tab adoption verified')
            manifest['version']='99.0.1'
            mp.write_text(json.dumps(manifest),encoding='utf8')
            panel.once('dialog',dismiss_refresh)
            refresh.click()
            expect(refresh).to_be_enabled()
            assert '99.0.1' in dialogs[-1],dialogs
            print('PASS: local extension update detected and cancelled',flush=True)
            opened_page.evaluate("window.keptEditor = 'unchanged'")
            # Match the unpacked installation's developer mode in this temporary profile only.
            management=ctx.new_page()
            management.goto('chrome://extensions/')
            toggle=management.locator('#devMode')
            if not toggle.evaluate('e=>e.checked'): toggle.click()
            management.close()
            panel_url=panel.url
            def accept_update(dialog):
                dialogs.append(dialog.message)
                dialog.accept()
            panel.once('dialog',accept_update)
            previous_count=len(dialogs)
            refresh.click()
            opened_page.wait_for_timeout(1500)
            assert len(dialogs)==previous_count+1 and '99.0.1' in dialogs[-1],dialogs
            reopened=ctx.new_page()
            for attempt in range(12):
                try:
                    reopened.goto(panel_url,timeout=3000)
                    break
                except Exception:
                    reopened.wait_for_timeout(1000)
            else:
                raise AssertionError('updated panel unavailable')
            version=reopened.evaluate('chrome.runtime.getManifest().version')
            assert version=='99.0.1',version
            assert opened_page.evaluate('window.keptEditor')=='unchanged'
            print('PASS: refreshed extension runs the new version without reloading the creator tab',flush=True)
        finally:
            ctx.close()
            server.shutdown()

if __name__ == '__main__':
    run()
