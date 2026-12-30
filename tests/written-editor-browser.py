"""Run with python tests/written-editor-browser.py. All HTTPS responses are synthetic."""
import json
import os
from pathlib import Path
import unittest
from playwright.sync_api import sync_playwright

SCRIPT = (Path(__file__).resolve().parents[1] / 'chrome-extension/written-editor.js').read_text('utf-8')
HOSTS = dict(douyin='creator.douyin.com', xhs='creator.xiaohongshu.com', channels='channels.weixin.qq.com',
             wechat='mp.weixin.qq.com', bilibili='t.bilibili.com', kuaishou='cp.kuaishou.com',
             youtube='www.youtube.com', zhihu='www.zhihu.com')
ARTICLE = dict(wechat=HOSTS['wechat'], xhs=HOSTS['xhs'], bilibili='member.bilibili.com', zhihu='zhuanlan.zhihu.com')
AT = '2099-01-03T08:05'
HANDLERS = '''<script>
window.actions = []
for (const name of ['click','submit']) document.addEventListener(name, e => {e.preventDefault(); actions.push(name)}, true)
document.addEventListener('keydown', e => actions.push(e.key))
document.addEventListener('change', e => {
  const input = e.target
  if (input.type !== 'file') return
  const file = input.files[0]
  actions.push([file.name, input.files.length])
  const mode = document.body.dataset.test
  if (mode === 'stall') return
  setTimeout(() => {
    const article = document.querySelector('#js_content_editor')
    const sticker = document.querySelector('.image-selector')
    const list = article || sticker || document.querySelector('.image-list')
    const el = document.createElement(sticker ? 'div' : 'img')
    const url = '/cdn/' + file.name
    if (sticker) {
      el.className = 'image-selector__bottom-list-item'
      el.style.backgroundImage = `url(${url})`
    } else el.src = location.origin + url
    if (mode === 'reverse') list.prepend(el)
    else if (article) document.getSelection().getRangeAt(0).insertNode(el)
    else list.append(el)
    if (mode === 'duplicate') list.append(el.cloneNode(true))
    if (mode === 'reset') document.querySelector('[name=title]').value=''
  }, 30)
})
</script>'''


class Editor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.getenv('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def fixture(self, platform='xhs', kind='image_set', mode=None, extra='', body='正文', schedule=None):
        context = self.browser.new_context(service_workers='block', timezone_id='America/Los_Angeles', offline=True)
        self.addCleanup(context.close)
        host = (ARTICLE if kind == 'article' else HOSTS)[platform]
        path = '/publish/'
        marker = mode if mode is not None else dict(article='写长文', image_set='上传图文', video='上传视频')[kind]
        title = '' if platform in ('bilibili','youtube','zhihu','kuaishou') and kind == 'image_set' else '<input name=title>'
        text = '<div id=js_content_editor contenteditable=true></div>' if kind == 'article' else '<textarea name=body></textarea>'
        upload = '<input hidden type=file accept="image/*">'
        form = title + text + '<input name=topics><div class=image-list></div>' + upload.replace('hidden', 'style="display:none"')
        if kind == 'article':
            form = form.replace('type=file', 'type=file aria-label="插入图片"')
        if platform == 'wechat':
            path = '/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=' + ('77' if kind == 'image_set' else '10')
            marker = '' if mode is None else mode
            if kind == 'image_set':
                form = f'''<div class=image-selector><div class=js_upload_btn_container>{upload}</div></div>
                <div class=title-editor__input><div class=ProseMirror contenteditable=true><p><br></p></div></div>
                <div class=share-text__input><div class=ProseMirror contenteditable=true><p><br></p></div></div>'''
        schedule = schedule if schedule is not None else '<fieldset>定时发布 北京时间<input type=datetime-local></fieldset>'
        html = f'''<!doctype html><meta charset=utf-8><style>img,.image-selector__bottom-list-item,[contenteditable]{{display:block;width:100px;min-height:25px}}</style>
          <form><div role=tab aria-selected=true>{marker}</div>{form}{extra}{schedule}
          <button>发布</button><button>预约提交</button></form>{HANDLERS}'''
        url = 'https://' + host + path
        def intercept(route):
            if route.request.url == url and route.request.method == 'GET':
                route.fulfill(content_type='text/html', body=html)
            elif '/cdn/' in route.request.url:
                route.fulfill(content_type='image/svg+xml', body='<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
            else:
                route.abort()
        context.route('**/*', intercept)
        self.page = context.new_page()
        self.page.goto(url)
        self.cdp = context.new_cdp_session(self.page)
        frame = self.cdp.send('Page.getFrameTree')['frameTree']['frame']['id']
        self.world = self.cdp.send('Page.createIsolatedWorld', {'frameId': frame, 'worldName': 'editor-test'})['executionContextId']
        self.run_js(SCRIPT)
        draft = dict(platform=dict(id=platform), contentType=kind, channelId=platform if kind == 'video' else platform+'__'+kind,
                     materials=dict(title='标题', body=body, topics='#摄影'), scheduledAt=AT,
                     images=[dict(order=i, name=f'{i}.png') for i in [1, 2]])
        self.run_js('globalThis.d=' + json.dumps(draft))
        self.run_js('''globalThis.api=deskWrittenEditor; globalThis.files=await Promise.all(d.images.map(async img => {
          const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d'); ctx.fillStyle=img.order===1?'red':'blue'; ctx.fillRect(0,0,10,10)
          return new File([await new Promise(r=>canvas.toBlob(r))], img.name, {type:'image/png'})
        }))''')
        self.addCleanup(self.assert_safe, self.page)

    def assert_safe(self, page):
        self.assertTrue(all(isinstance(row, list) for row in page.evaluate('actions')))

    def run_js(self, code):
        result = self.cdp.send('Runtime.evaluate', dict(expression='(async()=>{'+code+'\n})()', contextId=self.world,
                                                       awaitPromise=True, returnByValue=True))
        if 'exceptionDetails' in result:
            raise RuntimeError(result['exceptionDetails']['exception']['description'])
        return result['result'].get('value')

    def test_wechat_hidden_mock_editor(self):
        self.fixture('wechat', 'image_set', extra='<div id="ueditor_0" class="mock-iframe" style="display:none"></div>')
        self.assertTrue(self.run_js('return await api.inspect(d)')['empty'])
        self.page.evaluate("document.querySelector('#ueditor_0').style.display='block'")
        with self.assertRaisesRegex(RuntimeError,'无法确认公众号'):
            self.run_js('return await api.inspect(d)')
        self.page.evaluate("document.querySelector('#ueditor_0').outerHTML='<iframe hidden id=ueditor_0></iframe>'")
        with self.assertRaisesRegex(RuntimeError,'无法确认公众号'):
            self.run_js('return await api.inspect(d)')
        self.page.evaluate("history.replaceState(null,'','/cgi-bin/home')")
        with self.assertRaisesRegex(RuntimeError,'公众号首页.*贴图'):
            self.run_js('return await api.inspect(d)')

    def test_wechat_placeholder_is_not_a_draft(self):
        self.fixture('wechat', 'image_set')
        body = self.page.locator('.share-text__input .ProseMirror')
        body.evaluate("el=>el.innerHTML='<span class=\"editor_placeholder ProseMirror-widget\" contenteditable=false>填写描述信息，让大家了解更多内容</span><img class=ProseMirror-separator><br class=ProseMirror-trailingBreak>'")
        self.assertTrue(self.run_js('return await api.inspect(d)')['empty'])
        body.evaluate("el=>el.append('实际内容')")
        self.assertFalse(self.run_js('return await api.inspect(d)')['empty'])
        body.evaluate("el=>el.textContent='填写描述信息，让大家了解更多内容'")
        self.assertFalse(self.run_js('return await api.inspect(d)')['empty'])

    def test_wechat_photo_partial_cancel_cannot_reuse_the_document(self):
        self.fixture('wechat')
        self.run_js("""document.body.dataset.test='stall';globalThis.c=new AbortController()
           globalThis.pending=api.prepare(d,files,c.signal).catch(e=>e.name)""")
        self.page.wait_for_function('actions.length===1')
        self.run_js(SCRIPT)
        self.assertTrue(self.run_js('return deskWrittenEditor.photoStarted'))
        with self.assertRaisesRegex(RuntimeError,'正在填写'):
            self.run_js('return deskWrittenEditor.prepare(d,files)')
        self.assertEqual(self.run_js('c.abort();return pending'), 'AbortError')
        self.run_js("""document.forms[0].reset()
            document.querySelectorAll('.ProseMirror').forEach(el=>el.replaceChildren())
            d.scheduledAt='';d.materialKey='different';d.materials.title='再次填写'""")
        with self.assertRaisesRegex(RuntimeError,'未重复上传'):
            self.run_js('return api.prepare(d,files)')
        self.assertEqual(self.page.evaluate('actions'), [['1.png',1]])

    def test_wechat_photo_empty_requires_no_ongoing_upload_or_stray_file(self):
        self.fixture('wechat')
        for marker in ['<progress></progress>', '<span role=progressbar>30%</span>',
                       '<span class=weui-desktop-loading>上传中</span>','<span aria-busy=true>处理中</span>']:
            self.run_js(f"""const gallery=document.querySelector('.image-selector')
              gallery.insertAdjacentHTML('beforeend',{json.dumps(marker)})""")
            self.assertFalse(self.run_js('return (await api.inspect(d)).empty'))
            self.run_js("document.querySelector('.image-selector').lastElementChild.remove()")
        self.run_js("""const other=document.createElement('input')
            other.type='file';other.hidden=true
            const dt=new DataTransfer();dt.items.add(files[0]);other.files=dt.files
            document.querySelector('.image-selector').append(other)""")
        self.assertFalse(self.run_js('return (await api.inspect(d)).empty'))
        self.assertFalse(self.run_js('return api.photoStarted'))
        self.assertEqual(self.page.evaluate('actions'), [])

    def test_wechat_ambiguous_append_stops_after_first(self):
        self.fixture('wechat', 'image_set')
        self.page.evaluate("""() => {
          const box=document.querySelector('.image-selector')
          const first=document.createElement('div');first.className='image-selector__add'
          first.append(box.firstElementChild);box.append(first)
          document.addEventListener('change',()=>{
            for(let i=0;i<2;i++){
              const plus=first.cloneNode(true);plus.className='image-selector__bottom-add'
              plus.querySelector('input').value='';box.append(plus)
            }
            first.style.display='none'
          },{once:true})
        }""")
        with self.assertRaisesRegex(RuntimeError,'贴图追加入口'):
            self.run_js('return api.prepare(d,files)')
        self.assertEqual(self.page.evaluate('actions'), [['1.png',1]])

    def test_wechat_waits_for_tile_metadata(self):
        self.fixture('wechat', 'image_set')
        self.page.evaluate("""() => {
          const box=document.querySelector('.image-selector')
          new MutationObserver(records=>{
            for(const r of records)for(const tile of r.addedNodes){
              const final=tile.style.backgroundImage
              tile.style.backgroundImage='url(undefined)'
              tile.innerHTML='<i class="weui-desktop-loading"></i>'
              setTimeout(()=>tile.style.backgroundImage=final,350)
              setTimeout(()=>tile.replaceChildren(),700)
            }
          }).observe(box,{childList:true})
          document.addEventListener('change',()=>{
            if(box.querySelector('.weui-desktop-loading')) actions.push('too early')
          })
        }""")
        self.assertEqual(self.run_js('return api.prepare(d,files)')['imageCount'],2)
        self.assertEqual(self.page.evaluate('actions'), [['1.png',1],['2.png',1]])

    def test_gallery(self):
        for platform in HOSTS:
            with self.subTest(platform=platform):
                self.fixture(platform)
                self.assertTrue(self.run_js('return api.inspect(d)')['empty'])
                self.assertEqual(self.page.evaluate('actions'), [])
                result = self.run_js('return api.prepare(d,files)')
                self.assertEqual(result['title'], '标题')
                self.assertEqual(result['topics'], '#摄影')
                self.assertEqual(result['body'], '正文\n\n#摄影' if platform == 'wechat' else '正文')
                self.assertEqual(len(set(result['orderedHashes'])), 2)
                self.assertEqual(self.run_js('return api.schedule(d)')['scheduledAt'], AT)
                self.assertEqual(self.page.locator('[type=datetime-local]').input_value(), AT)
                with self.assertRaisesRegex(RuntimeError, '禁止重复'):
                    self.run_js('return api.prepare(d,files)')
                self.assertEqual(self.page.evaluate('actions'), [['1.png',1],['2.png',1]])

    def test_article(self):
        body = '开头![图一](./插图/1.png)中间![图二](2.png)结尾'
        for platform in ARTICLE:
            with self.subTest(platform=platform):
                self.fixture(platform, 'article', body=body)
                result = self.run_js('return api.prepare(d,files)')
                self.assertEqual(result['body'], body)
                self.assertEqual(result['bodyParts'], ['开头','中间','结尾'])
                self.assertEqual(self.page.locator('#js_content_editor').evaluate('el=>Array.from(el.childNodes,n=>n.src?.split("/").pop()||n.textContent).filter(Boolean)'), ['开头','1.png','中间','2.png','结尾'])
                self.assertEqual(self.run_js('return api.schedule(d)')['scheduledAt'], AT)

    def test_article_paragraphs_and_plain_text(self):
        body = '开头\n\n![一](1.png)\n\n中间\n\n![二](2.png)\n末尾'
        self.fixture('wechat', 'article', body=body)
        self.assertEqual(self.run_js('return api.prepare(d,files)')['body'], body)
        self.fixture('zhihu', 'article', body='纯文字\n第二行')
        result = self.run_js('d.images=[];return api.prepare(d,[])')
        self.assertEqual(result['body'], '纯文字\n第二行')
        self.assertEqual(result['imageCount'], 0)
        self.assertEqual(self.page.evaluate('actions'), [])

    def test_wechat_frame(self):
        self.fixture('wechat', 'article', body='公众号正文\n第二段')
        result = self.run_js('''
          const frame=document.createElement('iframe'); frame.id='ueditor_0';
          document.querySelector('#js_content_editor').replaceWith(frame);
          frame.contentDocument.body.contentEditable='true';
          d.images=[];return api.prepare(d,[])
        ''')
        self.assertEqual(result['body'], '公众号正文\n第二段')
        self.assertEqual(self.page.frame_locator('#ueditor_0').locator('body').inner_text(), result['body'])

    def test_reject_before_write(self):
        for setup, code in [({'mode':''}, ''), ({'mode':'上传视频'}, ''), ({'extra':'<input name=title>'}, ''),
                            ({'platform':'wechat','mode':'文章'}, ''), ({'kind':'article','body':'![x](2.png)'}, ''),
                            ({'extra':'<input type=file accept="image/*">'}, ''), ({'extra':'<input type=file accept="video/*">'}, ''),
                            ({}, 'document.querySelector(".image-list").remove()'),
                            ({}, 'document.body.append(document.querySelector("[name=title]"))'),
                            ({}, 'document.body.append(document.querySelector("[type=file]"))'),
                            ({'kind':'article','body':'![一](1.png)![二](2.png)'}, 'document.querySelector("[type=file]").removeAttribute("aria-label")'),
                            ({}, 'd.images[1].sha256="bad"'), ({}, 'd.platform.id="douyin"'), ({}, 'd.channelId="xhs__article"'),
                            ({}, 'files[1]=new File([files[0]],"2.png",{type:"image/png"})')]:
            with self.subTest(setup=setup, code=code):
                self.fixture(**setup)
                with self.assertRaises(RuntimeError):
                    self.run_js(code + ';return api.prepare(d,files)')
                self.assertEqual(self.page.evaluate('actions'), [])
                self.assertFalse(self.page.evaluate('Array.from(document.querySelectorAll("input,textarea")).some(el=>el.value)'))

    def test_readback(self):
        for mode, pattern in [('reverse','顺序'),('reset','标题'),('duplicate','数量')]:
            with self.subTest(mode=mode):
                self.fixture()
                with self.assertRaisesRegex(RuntimeError, pattern):
                    self.run_js(f'document.body.dataset.test="{mode}";return api.prepare(d,files)')
                self.assertEqual(len(self.page.evaluate('actions')), 2 if mode == 'reverse' else 1)

    def test_abort_reinject_and_retry(self):
        self.fixture()
        self.run_js('''document.body.dataset.test='stall';globalThis.c=new AbortController();
           globalThis.pending=api.prepare(d,files,c.signal).catch(e=>e.name)''')
        self.page.wait_for_function('actions.length===1')
        self.run_js(SCRIPT)
        with self.assertRaisesRegex(RuntimeError, '正在填写'):
            self.run_js('return deskWrittenEditor.prepare(d,files)')
        self.assertEqual(self.run_js('c.abort();return pending'), 'AbortError')
        with self.assertRaisesRegex(RuntimeError, '已尝试'):
            self.run_js('document.forms[0].reset(); return api.prepare(d,files)')
        self.assertEqual(len(self.page.evaluate('actions')), 1)
        self.assertEqual(self.run_js('return api.schedule(d,c.signal).catch(e=>e.name)'), 'AbortError')
        self.assertEqual(self.page.locator('[type=datetime-local]').input_value(), '')

    def test_schedule(self):
        self.fixture(kind='video', schedule='<fieldset>定时发布 UTC+08:00<input type=date><input type=time></fieldset>')
        self.assertEqual(self.run_js('return api.schedule(d)')['scheduledAt'], AT)
        self.assertEqual(self.page.locator('[type=date]').input_value(), AT[:10])
        self.assertEqual(self.page.locator('[type=time]').input_value(), AT[-5:])
        for at in ['2099-02-29T12:00','2000-01-01T12:00','2099-01-01T25:00']:
            with self.assertRaisesRegex(RuntimeError, '北京时间'):
                self.run_js(f'd.scheduledAt="{at}";return api.schedule(d)')
        self.assertTrue(self.run_js('d.scheduledAt="";return api.schedule(d)')['skipped'])
        self.fixture(kind='video', schedule='<fieldset>定时发布 UTC-08:00<input type=datetime-local></fieldset>')
        with self.assertRaisesRegex(RuntimeError, '北京时间'):
            self.run_js('return api.schedule(d)')
        self.fixture(kind='video', schedule='<fieldset>定时发布 北京时间<input type=date><input type=time></fieldset>')
        self.assertEqual(self.run_js('''const c=new AbortController();document.querySelector('[type=date]').onchange=()=>c.abort();
           return api.schedule(d,c.signal).catch(e=>e.name)'''), 'AbortError')
        self.assertEqual(self.page.locator('[type=time]').input_value(), '')
        self.fixture(kind='video')
        with self.assertRaisesRegex(RuntimeError, '回读'):
            self.run_js('document.querySelector("[type=datetime-local]").onchange=e=>e.target.value="";return api.schedule(d)')

    def test_xhs_two_stage_image_set(self):
        context = self.browser.new_context(service_workers='block', timezone_id='Asia/Shanghai', offline=True)
        self.addCleanup(context.close)
        url = 'https://creator.xiaohongshu.com/publish/publish?source=official&target=image'
        html = '''<!doctype html><meta charset=utf-8><style>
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
        window.actions = []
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
          }, 50)
        }
        document.addEventListener('change', e => {
          const input = e.target
          if (input.type !== 'file') return
          const file = input.files[0]
          actions.push([file.name, input.files.length, input.multiple])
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
                <div class="swiper"><img class="preivew-image" src="https://creator.xiaohongshu.com/ignore.png" style="width:200px;height:200px"></div>
                <div role="dialog" class="feature-guide">图片可以编辑啦</div>
                <div class="edit-container">
                  <input class="d-text" type="text" placeholder="填写标题会有更多赞哦">
                  <div class="tiptap ProseMirror" contenteditable="true"><p><br class="ProseMirror-trailingBreak"></p></div>
                </div>
                <div class="file-relation-container"><input type="file" accept=".pdf,.doc,.docx" style="display:none"></div>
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
        </script>'''
        context.route('**/*', lambda r: r.fulfill(content_type='text/html', body=html) if r.request.url == url else r.abort())
        self.page = context.new_page()
        self.page.goto(url)
        self.cdp = context.new_cdp_session(self.page)
        frame = self.cdp.send('Page.getFrameTree')['frameTree']['frame']['id']
        self.world = self.cdp.send('Page.createIsolatedWorld', {'frameId': frame, 'worldName': 'xhs-staged'})['executionContextId']
        self.run_js(SCRIPT)
        draft = dict(platform=dict(id='xhs'), contentType='image_set', channelId='xhs__image_set',
                     materials=dict(title='黑白照能还原原色吗', body='第一段\n\n第二段', topics=''), scheduledAt='',
                     images=[dict(order=i, name=f'{i}.png') for i in [1, 2, 3]])
        self.run_js('globalThis.d=' + json.dumps(draft))
        self.run_js('''globalThis.api=deskWrittenEditor; globalThis.files=await Promise.all(d.images.map(async img => {
          const canvas=document.createElement('canvas'), ctx=canvas.getContext('2d');
          ctx.fillStyle=['red','green','blue'][img.order-1]; ctx.fillRect(0,0,10,10)
          return new File([await new Promise(r=>canvas.toBlob(r))], img.name, {type:'image/png'})
        }))''')
        info = self.run_js('return await api.inspect(d)')
        self.assertTrue(info['ok'] and info['empty'] and info['staged'])
        result = self.run_js('globalThis.ticks=[]; return await api.prepare(d, files, undefined, c => ticks.push(c))')
        self.assertEqual(result['imageCount'], 3)
        self.assertEqual(result['title'], '黑白照能还原原色吗')
        self.assertEqual(result['body'], '第一段\n\n第二段')
        self.assertEqual(self.run_js('return ticks'), [1, 2, 3])
        self.assertEqual(self.page.evaluate('actions'), [['1.png', 1, True], ['2.png', 1, True], ['3.png', 1, True]])
        self.assertEqual(self.page.locator('input[placeholder="填写标题会有更多赞哦"]').input_value(), '黑白照能还原原色吗')
        # Stage 2 with existing images must report non-empty and block repeat upload!
        after = self.run_js('return await api.inspect(d)')
        self.assertFalse(after['empty'])
        self.assertEqual(after['imageCount'], 3)
        with self.assertRaisesRegex(RuntimeError, '禁止重复上传'):
            self.run_js('return await api.prepare(d, files)')


if __name__ == '__main__':
    unittest.main()
