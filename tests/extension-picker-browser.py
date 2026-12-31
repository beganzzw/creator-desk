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
            'materials': {'title': '黑白照上色真能还原原色？', 'body': '第一段正文。', 'topics': '#AI知识大赏', 'sourceText': '备稿原文\n第二行'},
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
                {'title': '02.png', 'href': '/asset/cover2.png', 'path': 'assets/02.png', 'role': 'image'},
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
      const nav = document.querySelector('#panel-nav')
      if (!nav || !nav.offsetHeight || nav.getBoundingClientRect().top !== 0 ||
          nav.offsetHeight > 60 || document.querySelector('.brand, .brand-mark') ||
          nav.textContent.includes('风筝发布助手')) problems.push('missing or duplicate header')
      let right = 0
      for (const el of nav.querySelectorAll('button, a, h1')) {
        const rect = el.getBoundingClientRect()
        if (!rect.width) continue
        if (rect.left < right || rect.right > nav.clientWidth || rect.top < 0 || rect.bottom > nav.offsetHeight)
          problems.push('overlapping or clipped navigation: ' + el.id)
        if (el.scrollWidth > el.clientWidth + 1 || (el.matches('button,a') && rect.height < 32))
          problems.push('truncated text or undersized button: ' + el.id)
        right = rect.right
      }
      for (const el of document.querySelectorAll('.desk-icon')) {
        const rect = el.getBoundingClientRect()
        if (!rect.width) continue
        const size = matchMedia('(pointer: coarse)').matches ? 44 : 32
        if (!el.getAttribute('aria-label') || el.type !== 'button' || !el.querySelector('svg[aria-hidden=true] path') ||
            rect.height !== size || rect.width < size || rect.right > innerWidth || rect.left < 0 ||
            el.scrollWidth > el.clientWidth + 1) problems.push('invalid icon: ' + el.outerHTML.slice(0,160))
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
        assert manifest['version'] == '1.5.30', manifest['version']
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
            def kind(key):
                return panel.locator(f'#picker-kinds [data-kind="{key}"]')
            def selected(key):
                expect(kind(key)).to_have_attribute('aria-pressed', 'true')
            expect(panel.get_by_role('combobox',name='平台',exact=True)).to_have_value('xhs')
            expect(panel.get_by_role('combobox',name='系列',exact=True)).to_have_value('')
            selected('video')
            expect(panel.locator('#picker-scope-all')).to_have_attribute('aria-pressed', 'true')
            card_ids = lambda: panel.locator('.picker-card').evaluate_all("els=>els.map(c=>c.querySelector('[data-work-id]').dataset.workId)")
            assert card_ids() == ['w-ready','w-essay','w-legacy','w-new-img','w-booked'],card_ids()
            assert panel.locator('.group-head').all_text_contents() == ['待发布3','已预约2']
            expect(panel.locator('[data-work-id="w-new-img"] time')).to_have_text('12/30 06:00')
            panel.locator('#picker-scope-pending').click()
            assert card_ids() == ['w-ready','w-essay','w-legacy']
            expect(panel.locator('#picker-count')).to_have_text('3 件')
            # A thumbnail is an independent button. It cannot adopt a tab or open a draft.
            cover = panel.locator('.picker-thumb').first
            before = len(ctx.pages)
            reads = sum(path=='/api/publish' for _,path,_ in requests_log)
            cover.click()
            viewer = panel.get_by_role('dialog', name='图片预览')
            expect(viewer).to_be_visible()
            expect(viewer.locator('img')).to_be_visible()
            expect(panel.locator('#image-next')).to_be_hidden()
            expect(panel.locator('#image-previous')).to_be_hidden()
            panel.keyboard.press('Escape')
            expect(viewer).to_be_hidden()
            expect(cover).to_be_focused()
            assert not posts and len(ctx.pages)==before
            assert reads==sum(path=='/api/publish' for _,path,_ in requests_log)
            expect(panel.locator('#picker')).to_be_visible()
            nav = panel.get_by_role('navigation', name='页面导航')
            expect(nav.locator('#picker-title')).to_be_visible()
            expect(nav.get_by_role('link', name='返回工作台')).to_have_attribute('href', desk + '/#distribution')
            expect(nav.locator('#toggle-picker')).to_be_hidden()
            expect(nav.locator('#open-page')).to_be_hidden()
            for width in (320, 360, 396, 420):
                check_panel_layout(panel, 'picker', width, 900 if width == 420 else 800)
            touch = ctx.new_cdp_session(panel)
            try:
                touch.send('Emulation.setTouchEmulationEnabled', {'enabled':True, 'maxTouchPoints':1})
                panel.wait_for_function("matchMedia('(pointer:coarse)').matches")
                check_panel_layout(panel, 'touch-picker', 320, 505)
                for selector in ('#picker-platform', '#picker-series', '#picker-kinds [data-kind=video]',
                                 '#picker-scope-all', '#picker-scope-pending', '#find-work', '.picker-thumb'):
                    box = panel.locator(selector).first.bounding_box()
                    assert min(box['width'], box['height']) >= 44, (selector, box)
            finally:
                touch.send('Emulation.setTouchEmulationEnabled', {'enabled':False})
                touch.detach()
            panel.set_viewport_size({'width': 360, 'height': 800})

            # Detection filters the current type, even when another type is ready.
            creator.goto(CHANNELS_VIDEO)
            creator.bring_to_front()
            expect(panel.locator('#picker-platform')).to_have_value('channels')
            selected('video')
            ordered = [f'ep-{ep}' for ep in range(28, 20, -1)]
            assert card_ids() == ordered[:4], card_ids()
            expect(panel.locator('[data-channel-id="channels__image_set"]')).to_have_count(0)
            check_panel_layout(panel, 'channels-video', 360, 800)
            creator.goto(CHANNELS_IMAGE)
            selected('image_set')
            assert card_ids() == ordered, card_ids()
            expect(panel.locator('[data-channel-id="channels__image_set"]')).to_have_count(8)
            creator.goto(UPLOAD_VIDEO)
            expect(panel.locator('#picker-platform')).to_have_value('xhs')
            selected('video')
            assert not posts
            panel.locator('#picker-scope-all').click()
            expect(panel.locator('.picker-card')).to_have_count(5)
            check_panel_layout(panel, 'picker-all', 360, 800)
            panel.locator('#picker-series').select_option('AI 知识大赏')
            assert card_ids() == ['w-ready','w-legacy','w-new-img','w-booked'],card_ids()
            panel.locator('[data-state="booked"] .group-head').click()
            expect(panel.locator('#list-booked')).to_be_hidden()
            panel.locator('[data-state="booked"] .group-head').click()
            expect(panel.locator('#list-booked')).to_be_visible()
            panel.locator('#picker-series').select_option('')
            panel.locator('#find-work').click()
            panel.locator('#picker-search').fill('27')
            expect(panel.locator('.picker-card')).to_have_count(1)
            expect(panel.locator('.picker-card')).to_contain_text('已预约作品标题')
            refresh = panel.get_by_role('button',name='刷新发布助手',exact=True)
            with panel.expect_response('**/api/publish-works'):
                refresh.click()
            expect(refresh).to_be_enabled()
            expect(panel.locator('#picker-search')).to_have_value('27')
            expect(panel.locator('.picker-card')).to_have_count(1)
            panel.locator('#picker-search').press('Escape')
            expect(panel.locator('#search-bar')).to_be_hidden()
            panel.locator('#picker-platform').select_option('douyin')
            panel.locator('#picker-series').select_option('连续选稿')
            assert card_ids() == ordered, card_ids()
            panel.locator('#picker-platform').select_option('all')
            panel.locator('#picker-series').select_option('随笔')
            expect(panel.locator('.picker-card')).to_have_count(1)
            expect(panel.locator('.picker-card')).to_contain_text('明天不用来了')
            expect(panel.locator('#picker-count')).to_have_text('1 件')
            panel.locator('.picker-expand').click()
            expect(panel.locator('.picker-targets .picker-channel')).to_have_count(2)
            assert panel.locator('.picker-targets button').evaluate_all(
                "els=>els.map(e=>e.dataset.channelId).sort()") == ['douyin','xhs']
            panel.locator('#picker-series').select_option('')
            panel.locator('#picker-platform').select_option('xhs')
            panel.locator('#picker-scope-pending').click()

            # A stale index must not open a different type, platform or work.
            original = drafts[('w-ready','xhs','')]
            for patch in ({'contentType':'article'}, {'platform':{'id':'douyin'}}, {'work':{'id':'other'}}):
                drafts[('w-ready','xhs','')] = {**original, **patch}
                with panel.expect_response('**/api/publish?*'):
                    panel.locator('[data-work-id="w-ready"][data-channel-id="xhs"]').click()
                expect(panel.locator('#picker-error')).to_contain_text('作品、平台或类型已变化')
                expect(panel.locator('#picker')).to_be_visible()
                expect(panel.locator('#draft')).to_be_hidden()
                assert not posts
            drafts[('w-ready','xhs','')] = original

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
            expect(nav.locator('#picker-title')).to_be_hidden()
            expect(panel.locator('#work-kind')).to_have_text('视频')
            expect(panel.locator('#status')).to_have_text('待发布')
            expect(nav.get_by_role('button', name='切回发布页')).to_be_visible()
            expect(nav.get_by_role('button', name='切换作品')).to_be_visible()
            expect(panel.locator('#page-actions #auto-fill-all')).to_be_visible()
            expect(panel.locator('#receipt #read-result')).to_be_visible()
            for width in (320, 360, 396):
                check_panel_layout(panel, 'draft', width, 800)
            check_panel_layout(panel, 'refresh', 320, 800)
            # Capture only the panel's write requests. Keep the system clipboard untouched.
            panel.evaluate("""() => {
              window.writes = []
              navigator.clipboard.writeText = async text => {
                if (window.rejectWrite) throw new Error('denied')
                window.writes.push(text)
              }
            }""")
            def check_copy(label, expected):
                button = panel.get_by_role('button', name=label, exact=True)
                before = panel.evaluate('writes.length')
                expect(button).to_have_text('')
                expect(button.locator('.sheets')).to_be_visible()
                button.click()
                expect(button.locator('.tick')).to_be_visible()
                expect(button.locator('.sheets')).to_be_hidden()
                expect(panel.locator('#clipboard-status')).to_contain_text('已复制')
                assert panel.evaluate('writes.slice(-1)') == [expected]
                assert panel.evaluate('writes.length') == before + 1
                return button

            item = drafts[('w-ready','xhs','')]
            original_title = item['materials']['title']
            expect(panel.locator('#save-title')).to_be_hidden()
            check_copy('复制标题', original_title)
            body_copy = check_copy('复制正文', item['materials']['body'])
            check_copy('复制话题', item['materials']['topics'])
            expect(body_copy.locator('.tick')).to_be_hidden()
            source = check_copy('复制原文', item['materials']['sourceText'])
            expect(source.locator('.sheets')).to_be_visible(timeout=3500)
            panel.evaluate('window.rejectWrite = true')
            source.click()
            expect(panel.locator('#clipboard-error')).to_contain_text('无法写入剪贴板')
            expect(source.locator('.tick')).to_be_hidden()
            assert panel.evaluate('writes.length') == 4
            panel.evaluate('window.rejectWrite = false')
            panel.locator('#publish-title').fill('  尚未保存  ')
            expect(panel.locator('#save-title')).to_be_enabled()
            check_copy('复制标题', '尚未保存')
            expect(panel.locator('#clipboard-error')).to_be_hidden()
            panel.locator('#cancel-title').click()
            expect(panel.locator('#copy-title .tick')).to_be_hidden()
            expect(panel.locator('#publish-title')).to_have_value(original_title)
            expect(panel.locator('#save-title')).to_be_hidden()
            panel.evaluate('scrollTo(0,0)')
            print('PASS: copy icons, correct values, timer, retry and cancel, no writes to desk',flush=True)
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

            # Returning from the picker preserves the editor, even when entered at the bottom of a short panel.
            panel.set_viewport_size({'width':320, 'height':505})
            edit = panel.locator('#copy-preview-block').get_by_role('button',name='编辑正文',exact=True)
            expect(edit.locator('.pencil')).to_be_visible()
            edit.click()
            collapse = panel.get_by_role('button',name='收起编辑',exact=True)
            expect(collapse.locator('.collapse')).to_be_visible()
            expect(panel.locator('#copy-fields')).to_be_hidden()
            panel.locator('#publish-body').fill('正在编辑的正文')
            panel.locator('#publish-topics').fill('#未保存')
            collapse.click()
            expect(panel.locator('#auto-fill-all')).to_be_disabled()
            resume = panel.get_by_role('button',name='继续编辑',exact=True)
            expect(resume.locator('span')).to_be_visible()
            expect(panel.locator('#copy-fields')).to_contain_text('正在编辑的正文')
            check_panel_layout(panel, 'resume', 320, 505)
            check_copy('复制正文', '正在编辑的正文')
            check_copy('复制话题', '#未保存')
            resume.click()
            expect(panel.locator('#publish-body')).to_have_value('正在编辑的正文')
            offset = panel.evaluate('() => {scrollTo(0,document.body.scrollHeight); return scrollY}')
            assert offset > 100
            check_panel_layout(panel, 'copy-editor', 320, 505)
            # Click directly where a user sees the sticky button, without auto-scrolling.
            back = nav.locator('#toggle-picker').bounding_box()
            panel.mouse.click(back['x'] + back['width']/2, back['y'] + back['height']/2)
            expect(nav.get_by_role('button', name='返回当前')).to_be_visible()
            expect(nav.locator('#open-page')).to_be_hidden()
            expect(panel.locator('#find-work')).to_be_in_viewport()
            kind('image_set').click()
            panel.locator('.picker-thumb').first.click()
            expect(viewer).to_be_visible()
            panel.keyboard.press('Escape')
            expect(viewer).to_be_hidden()
            expect(panel.locator('#picker')).to_be_visible()
            selected('image_set')
            check_panel_layout(panel, 'switch', 320, 505)
            panel.once('dialog', dismiss_refresh)
            panel.locator('[data-work-id="w-ready"][data-channel-id="xhs__image_set"]').click()
            assert '切换' in dialogs[-1] and not posts
            nav.locator('#toggle-picker').click()
            expect(panel.locator('#publish-body')).to_have_value('正在编辑的正文')
            restored = panel.evaluate('scrollY')
            assert abs(restored - offset) <= 1, (offset, restored)
            panel.locator('#cancel-copy').click()
            expect(panel.locator('#copy-fields')).to_contain_text(item['materials']['body'])
            check_copy('复制话题', item['materials']['topics'])
            assert not posts
            panel.set_viewport_size({'width':320,'height':800})
            print('PASS: compact page navigation, draft scroll, kept unsaved copy on cancelled switch',flush=True)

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
            expect(nav.locator('#open-page')).to_be_hidden()
            panel.keyboard.press('Escape')
            expect(nav.locator('#open-page')).to_be_visible()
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
            expect(nav.locator('#open-page')).to_be_hidden()
            check_panel_layout(panel, 'booked-draft', 360, 800)
            expect(panel.locator('#edit-copy')).to_be_hidden()
            check_copy('复制标题', '已预约作品标题')
            creator.bring_to_front()
            panel.evaluate("document.querySelector('#read-result').click()")
            expect(panel.locator('[name=scheduledAt]')).to_have_value('2099-12-28T18:00', timeout=8000)
            expect(panel.locator('[name=reportedWorkId]')).to_have_value('0123456789abcdef01234567')
            expect(panel.locator('[name=account]')).to_have_value('验收账号')

            # 4. Pick an image set. Unconfigured options remain accessible under All.
            creator.goto(UPLOAD_IMAGE)
            panel.locator('#toggle-picker').click()
            expect(panel.locator('#picker')).to_be_visible()
            creator.bring_to_front()
            selected('image_set')
            panel.locator('#picker-scope-all').click()
            assert card_ids() == ['w-ready','w-new-img'],card_ids()
            expect(panel.locator('#list-inactive [data-work-id="w-new-img"]')).to_be_visible()
            panel.locator('#picker-scope-pending').click()
            assert card_ids() == ['w-ready'], card_ids()
            panel.evaluate("document.querySelector('[data-work-id=\"w-ready\"][data-channel-id=\"xhs__image_set\"]').click()")
            expect(panel.locator('#draft')).to_be_visible(timeout=10000)
            expect(panel.locator('#platform')).to_have_text('小红书')
            expect(panel.locator('#work-kind')).to_have_text('图文')
            expect(panel.locator('#work-series')).to_have_text('AI 知识大赏 · 第 28 期')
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
            panel.locator('#inspector-tab-assets').click()
            expect(panel.locator('#inspector-panel-assets .asset')).to_have_count(2)
            check_panel_layout(panel, 'assets', 320, 800)
            panel.locator('.asset img').nth(1).click()
            expect(viewer).to_be_visible()
            expect(viewer.locator('img')).to_be_visible()
            expect(panel.locator('#image-position')).to_have_text('2 / 2')
            expect(panel.locator('#image-title')).to_have_text('02.png')
            panel.keyboard.press('ArrowLeft')
            expect(panel.locator('#image-title')).to_have_text('01.png')
            expect(panel.locator('#image-previous')).to_be_disabled()
            panel.locator('#image-next').click()
            expect(panel.locator('#image-next')).to_be_disabled()
            # Reaching the last image disables the focused button. Arrows still navigate.
            panel.keyboard.press('ArrowLeft')
            expect(panel.locator('#image-position')).to_have_text('1 / 2')
            expect(viewer.locator('img')).to_be_visible()
            expect(panel.locator('#image-larger')).to_be_enabled()
            panel.keyboard.press('=')
            expect(panel.locator('#image-reset')).to_have_text('150%')
            panel.keyboard.press('ArrowRight')
            expect(panel.locator('#image-position')).to_have_text('2 / 2')
            expect(viewer.locator('img')).to_be_visible()
            expect(panel.locator('#image-reset')).to_have_text('100%')
            panel.locator('#image-close').click()
            expect(viewer).to_be_hidden()
            expect(panel.locator('#inspector-panel-assets')).to_be_visible()
            assert all(path=='/api/publish-title' for path,_ in posts)
            check_copy('复制路径 · 01.png', '01.png')
            check_copy('复制路径 · 02.png', 'assets/02.png')
            panel.locator('#inspector-tab-copy').click()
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
            account_row = panel.get_by_role('group', name='发布账号')
            expect(account_row.get_by_role('combobox', name='发布账号')).to_be_visible()
            for name in ('刷新账号','新增账号'):
                control = account_row.get_by_role('button',name=name,exact=True)
                expect(control).to_be_enabled()
                expect(control).to_have_attribute('type','button')
            save = panel.locator('#receipt-form > button[type=submit]')
            expect(save).to_be_enabled()
            for width in (320, 396, 360):
                check_panel_layout(panel, 'image-result', width, 800)
                row = account_row.bounding_box()
                button = save.bounding_box()
                assert button['y'] >= row['y'] + row['height'] and abs(button['width'] - row['width']) < 1
            if QA_DIR:
                panel.locator('#receipt').screenshot(path=str(QA_DIR / 'image-receipt.png'))
            # Only a user save may submit the observed image booking to the isolated desk.
            panel.locator('#receipt button[type=submit]').click()
            expect(panel.locator('#status')).to_have_text('已预约（手动登记）')
            expect(panel.locator('#work-time')).to_have_text('12/28 18:20')
            expect(nav.locator('#open-page')).to_be_hidden()
            expect(nav.locator('#toggle-picker')).to_be_enabled()
            expect(panel.locator('#edit-copy')).to_be_hidden()
            expect(panel.locator('#copy-editor')).to_be_hidden()
            check_panel_layout(panel, 'saved', 320, 800)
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
            kind('video').click()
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
            kind('image_set').click()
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
