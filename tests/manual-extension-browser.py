"""Isolated MV3 smoke test. Local ephemeral server, synthetic editor, no real workspace."""
import os,hashlib,json,runpy,shutil,tempfile,threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parents[1]
handler=runpy.run_path(str(root/'tests/written-editor-browser.py'))['HANDLERS']
at='2099-12-01T10:00'
url='https://editor.invalid/cgi-bin/appmsg?t=media/appmsg_edit_v2&action=edit&isNew=1&type=77'
editor='''<meta charset=utf-8><style>.image-selector__bottom-list-item,[contenteditable]{display:block;width:100px;min-height:25px}</style>
<div class=image-selector><div class=image-selector__add><div class=js_upload_btn_container><input hidden type=file accept="image/*"></div></div></div>
<script>
document.addEventListener('change',e=>{
 if(e.target.type!=='file')return
 const first=document.querySelector('.image-selector__add')
 if(!first.style.display){
   const plus=first.cloneNode(true);plus.className='image-selector__bottom-add';first.parentNode.append(plus);first.style.display='none'
 } else if(!e.target.closest('.image-selector__bottom-add')) actions.push('wrong input')
 const input=document.querySelector('.image-selector__bottom-add input');const fresh=input.cloneNode();fresh.value='';input.replaceWith(fresh)
})
</script>
<div class=title-editor__input><div class=ProseMirror contenteditable=true><p><br></p></div></div>
<div hidden id=ueditor_0 class=mock-iframe></div>
<div class=share-text__input><div class=ProseMirror contenteditable=true><span class="editor_placeholder ProseMirror-widget" contenteditable=false>填写描述信息，让大家了解更多内容</span><img class=ProseMirror-separator><br class=ProseMirror-trailingBreak></div></div>
<fieldset>定时发布 北京时间<input type=datetime-local></fieldset><button>发布</button>'''+handler
payloads={f'/asset/{i}':bytes([i])*530000 for i in range(1,8)}
images=[dict(order=i,name=f'{i}.png',title=str(i),path=f'{i}.png',href=k,sha256=hashlib.sha256(v).hexdigest()) for i,(k,v) in enumerate(payloads.items(),1)]
draft=dict(work=dict(id='test',title='测试'),platform=dict(id='wechat',name='公众号',upload='https://editor.invalid/'),contentType='image_set',channelId='wechat__image_set',method='manual',sourceMaterialKey='source',materialKey='frozen',materials=dict(title='测试',body='第一段\n第二段'),channel=dict(account='验收账号',status='prepared',statusLabel='已备稿'),assets=images,images=images,scheduledAt=at)
channel=dict(id=draft['channelId'],basePlatform='wechat',upload=draft['platform']['upload'],name='公众号 · 图文',contentType='image_set',ready=True,configured=True,status='prepared',statusLabel='已备稿')
works=[dict(id=w,title=title,channels=[channel]) for w,title in [('next','下一件'),('another','另一件'),('separate','独立窗口')]]
posts=[]
shots=os.getenv('WECHAT_REFILL_SHOTS')
def capture(panel,label):
 if not shots:return
 Path(shots).mkdir(parents=True,exist_ok=True)
 panel.screenshot(path=str(Path(shots)/(label+'.png')))
class Fixture(BaseHTTPRequestHandler):
 def do_GET(self):
  path=urlsplit(self.path).path
  if path=='/':return self.send(f'<button data-launch="test" data-channel="wechat__image_set" data-method=manual data-schedule="{at}" data-material-key=source>open</button>'.encode(),'text/html')
  if path in payloads:return self.send(payloads[path],'image/png')
  if path=='/api/accounts':return self.send(dict(accounts=[dict(platform='wechat',account='验收账号')]))
  if path=='/api/publish-works':return self.send(dict(works=works,platforms=[channel],series=[]))
  if path=='/api/publish':
   args=parse_qs(urlsplit(self.path).query)
   work=next((w for w in works if [w['id']]==args['workId']),None)
   if work:
    assert args['method']==['manual'] and args['platform']==[channel['id']] and not args.get('scheduledAt')
    return self.send(dict(draft,work=work,scheduledAt='',materialKey='key-'+work['id'],materials=dict(draft['materials'],title=work['title'])))
   assert args['scheduledAt']==[at] and args['method']==['manual'] and args['platform']==['wechat__image_set'] and args['materialKey'][0] in ('source','frozen')
   return self.send(draft)
  self.send_error(404)
 def send(self,data,kind='application/json'):
  self.send_response(200);self.send_header('Content-Type',kind);self.end_headers();self.wfile.write(data if isinstance(data,bytes) else json.dumps(data).encode())
 def do_POST(self):
  posts.append((self.path,json.loads(self.rfile.read(int(self.headers['content-length'])))));self.send(dict(status='booked'))

with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server,tempfile.TemporaryDirectory() as tmp,sync_playwright() as pw:
 threading.Thread(target=server.serve_forever,daemon=True).start()
 ext=Path(tmp)/'ext';shutil.copytree(root/'chrome-extension',ext)
 for file in ['manifest.json','desk-api.js','workbench.js','worker.js','written-editor.js','read-result.js','extra-fields.js']:
  p=ext/file;p.write_text(p.read_text(encoding='utf8').replace('mp.weixin.qq.com','editor.invalid').replace(':8789',':'+str(server.server_port)),encoding='utf8')
 p=ext/'manifest.json';m=json.loads(p.read_bytes());m['host_permissions'].append('https://editor.invalid/*');p.write_text(json.dumps(m))
 ctx=pw.chromium.launch_persistent_context(str(Path(tmp)/'profile'),channel='chromium',executable_path=os.getenv('MV3_BROWSER'),headless=True,args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
 try:
  worker=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
  ctx.route('https://**/*',lambda r:r.fulfill(content_type='text/html',body=editor if r.request.url==url else '<a target=_blank rel=opener href="'+url+'">贴图</a>') if r.request.resource_type=='document' else r.abort())
  page=ctx.pages[0];page.goto('http://127.0.0.1:'+str(server.server_port))
  assert page.evaluate("!document.dispatchEvent(new Event('desk:manual-probe',{cancelable:true}))")
  with ctx.expect_page(timeout=8000) as opened:page.locator('button').click()
  home=opened.value
  home.goto('https://editor.invalid/start')
  with home.expect_popup(timeout=4000) as child:home.locator('a').click(timeout=4000)
  tab=child.value;tab.wait_for_load_state()
  panel=ctx.new_page();panel.set_viewport_size({'width':480,'height':870});panel.on('pageerror',lambda e: print(e));panel.goto(worker.url.replace('worker.js','panel.html'))
  try:
   expect(panel.locator('#manual-account')).to_be_visible();expect(panel.locator('#auto-fill-all')).to_be_disabled()
   panel.evaluate('''() => {window.progress=[];const step=document.querySelector('[data-step=video] span');new MutationObserver(()=>progress.push(step.textContent)).observe(step,{childList:true,subtree:true})}''')
   # The user can open a fresh type=77 editor independently of the original landing tab.
   original=tab
   tab=ctx.new_page()
   tab.goto(url)
   assert tab.evaluate('window.opener===null')
   panel.locator('#manual-account').check();tab.bring_to_front();panel.evaluate("document.querySelector('#auto-fill-all').click()")
   expect(panel.locator('#auto-fill-all')).to_be_enabled(timeout=16000)
   assert tab.evaluate('actions.length')==7
   print('PASS: openerless editor replaces stale landing tab',flush=True)
   assert not original.evaluate('actions')
   original.close()
   expect(panel.locator('[data-step=schedule]')).to_have_attribute('data-state','done',timeout=9000)
   assert '已核对 1/7 张' in panel.evaluate('window.progress'),panel.evaluate('window.progress')
   assert tab.evaluate('actions')==[[i['name'],1] for i in images] and not posts
   assert tab.locator('input[type=datetime-local]').input_value()==at
   panel.evaluate("document.querySelector('#auto-fill-all').click()")
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   assert len(tab.evaluate('actions'))==7
   # Do not replay into a sibling editor while the first one still owns these images.
   home.bring_to_front()
   with home.expect_popup(timeout=4000) as popup:home.locator('a').click(timeout=4000)
   other=popup.value;other.wait_for_url(url,timeout=4000);other.bring_to_front();other.wait_for_timeout(350)
   def fill(active):
    active.bring_to_front()
    panel.evaluate("document.querySelector('#auto-fill-all').click()")
    expect(panel.locator('#auto-fill-all')).to_be_enabled(timeout=12000)
   def completed(active):
    expect(panel.locator('[data-step=schedule]')).to_have_attribute('data-state','done',timeout=2000)
    assert active.evaluate('actions')==[[i['name'],1] for i in images]
    assert active.locator('input[type=datetime-local]').input_value()==at
    assert active.locator('.title-editor__input .ProseMirror').inner_text()=='测试'
    # The static editor retains WeChat's placeholder widget. Read the two inserted lines independently.
    body=active.locator('.share-text__input .ProseMirror')
    lines=body.evaluate("""el=>{const node=el.cloneNode(true)
      node.querySelectorAll('.editor_placeholder,.ProseMirror-separator,.ProseMirror-trailingBreak').forEach(n=>n.remove())
      return [...node.childNodes].map(n=>n.textContent).filter(Boolean)}""")
    assert lines==['第一段','第二段'],(lines,body.inner_html())
    assert not posts
   fill(other)
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   assert other.evaluate('actions')==[] and len(tab.evaluate('actions'))==7
   capture(panel,'other-open')
   # Closing the original editor must release this work for an explicitly confirmed blank one.
   tab.close()
   # A second independent tab replaces a closed editor, without re-selecting the work.
   other.close()
   tab=ctx.new_page()
   tab.goto(url)
   fill(tab)
   capture(panel,'reopened')
   completed(tab)
   # Reopening the panel alone cannot authorize an overwrite. Scheduling stays bound to this document.
   panel.reload()
   expect(panel.locator('#manual-account')).not_to_be_checked()
   panel.locator('#manual-account').check()
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   assert len(tab.evaluate('actions'))==7
   panel.evaluate("document.querySelector('#schedule-only').click()")
   expect(panel.locator('#auto-fill-all')).to_be_enabled()
   completed(tab)
   # A blank reload has a new document ID but inherits sessionStorage and keeps the same tab ID.
   tab.reload()
   assert not tab.evaluate('actions')
   panel.evaluate("document.querySelector('#schedule-only').click()")
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   assert not tab.locator('input[type=datetime-local]').input_value()
   first_hash=images[0]['sha256']
   tab.evaluate("hash=>sessionStorage.setItem('deskWrittenEditor:wechat__image_set:'+hash,'1')",first_hash)
   # A failed integrity check before the first handoff must not poison this blank document.
   payloads['/asset/1']=b'incorrect'
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('指纹不符')
   assert not tab.evaluate('actions')
   payloads['/asset/1']=bytes([1])*530000
   fill(tab)
   completed(tab)
   capture(panel,'reloaded')
   # No new work is inferred from clearing the same form after handing images to WeChat.
   tab.evaluate("""() => {
      document.querySelectorAll('.ProseMirror').forEach(el=>el.replaceChildren())
      document.querySelectorAll('.image-selector__bottom-list-item,.image-selector__bottom-add').forEach(el=>el.remove())
      document.querySelector('.image-selector__add').style.display=''
      document.querySelector('input[type=file]').value=''
   }""")
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   assert len(tab.evaluate('actions'))==7
   capture(panel,'cleared')
   tab.evaluate("document.querySelector('input[type=datetime-local]').value=''")
   panel.evaluate("document.querySelector('#schedule-only').click()")
   expect(panel.locator('#feedback')).to_contain_text('未设置定时')
   assert not tab.locator('input[type=datetime-local]').input_value()
   tab.reload()
   fill(tab)
   completed(tab)
   # Photo gallery mounting flattens paragraph breaks without changing the words.
   tab.reload()
   tab.evaluate("""() => document.addEventListener('change', e => {
      if(e.target.type==='file') document.querySelector('.share-text__input .ProseMirror').textContent='第一段 第二段'
   })""")
   fill(tab)
   expect(panel.locator('[data-step=confirm]')).to_have_attribute('data-state','ready')
   assert tab.evaluate('actions')==[[i['name'],1] for i in images]
   # A genuine change stops at one photo. Refuse a busy page, cancellation and a changed title.
   tab.reload()
   tab.evaluate("""() => document.addEventListener('change', e => {
      if(e.target.type==='file') document.querySelector('.share-text__input .ProseMirror').textContent='编辑过的正文'
   }, {once:true})""")
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('贴图正文发生变化')
   assert tab.evaluate('actions')==[['1.png',1]]
   tab.locator('.image-selector').evaluate("el=>el.setAttribute('aria-busy','true')")
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   tab.locator('.image-selector').evaluate("el=>el.removeAttribute('aria-busy')")
   title=tab.locator('.title-editor__input .ProseMirror')
   title.evaluate("el=>el.textContent='其他作品'")
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   title.evaluate("el=>el.textContent='测试'")
   prompts=[]
   def respond(dialog):
    prompts.append(dialog.message)
    if len(prompts)==1:dialog.dismiss()
    else:dialog.accept()
   tab.on('dialog',respond)
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('已取消')
   assert tab.evaluate('actions')==[['1.png',1]]
   assert tab.locator('.share-text__input .ProseMirror').inner_text()=='编辑过的正文'
   fill(tab)
   assert len(prompts)==2 and all('覆盖当前正文' in prompt and '第 2 张' in prompt for prompt in prompts),prompts
   completed(tab)
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('未重复上传')
   assert len(tab.evaluate('actions'))==7 and not posts
   tab.remove_listener('dialog',respond)
   print('PASS: flattened photo paragraphs, partial overwrite, cancellation, exact seven images and no duplicate upload',flush=True)
   # A failed second transfer is the only file selected twice.
   tab.reload()
   tab.evaluate("""() => document.addEventListener('change', e=>{
     if(e.target.type==='file' && e.target.files[0].name==='2.png' && !window.alreadyFailed){
       window.alreadyFailed=true
       document.body.dataset.test='stall'
       const error=document.createElement('div')
       error.className='upload-error'
       error.textContent='上传失败'
       document.body.append(error)
     }
   },true)""")
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('第 2 张上传失败')
   tab.evaluate("document.querySelector('.upload-error').remove();delete document.body.dataset.test")
   tab.on('dialog',respond)
   fill(tab)
   assert '第 2 张' in prompts[-1] and '覆盖当前正文' not in prompts[-1]
   expect(panel.locator('[data-step=confirm]')).to_have_attribute('data-state','ready')
   assert tab.evaluate('actions')==[[str(n)+'.png',1] for n in (1,2,2,3,4,5,6,7)]
   assert tab.locator('.image-selector__bottom-list-item').count()==7 and not posts
   # A partial page from an older extension has no isolated-world attempt state.
   tab.reload()
   tab.evaluate("""() => {
     document.querySelector('.title-editor__input .ProseMirror').textContent='测试'
     document.querySelector('.share-text__input .ProseMirror').textContent='第一段 第二段'
     const file=document.querySelector('input[type=file]'), transfer=new DataTransfer()
     transfer.items.add(new File(['sample'],'1.png',{type:'image/png'}))
     file.files=transfer.files
     file.dispatchEvent(new Event('change',{bubbles:true}))
   }""")
   tab.wait_for_selector('.image-selector__bottom-list-item')
   fill(tab)
   assert len(prompts)==4 and '第 2 张' in prompts[-1] and '覆盖当前正文' not in prompts[-1]
   expect(panel.locator('[data-step=confirm]')).to_have_attribute('data-state','ready')
   assert tab.evaluate('actions')==[[i['name'],1] for i in images] and not posts
   tab.remove_listener('dialog',respond)
   print('PASS: failed second transfer and pre-existing one-photo draft both resume at image 2',flush=True)
   # Show a synthetic result on the original child tab, without ever clicking the platform's submit button.
   tab.bring_to_front()
   tab.evaluate("history.replaceState(null,'','/cgi-bin/appmsgpublish')")
   tab.set_content(f'''<header class="account-name">验收账号</header>
     <article class="work-card" data-work-id="wx_100" data-content-type="image_set" data-scheduled-at="{at}">
     <span class="title">测试</span><span class="status">已预约</span></article>''')
   # The test loads panel.html in a background tab, unlike a visible Chrome side panel.
   panel.evaluate("Object.defineProperty(document,'hidden',{value:false})")
   expect(panel.locator('select[name=status]')).to_have_value('booked',timeout=12000)
   expect(panel.locator('input[name=reportedWorkId]')).to_have_value('wx_100')
   expect(panel.locator('input[name=submittedAt]')).to_be_hidden()
   fill(tab)
   expect(panel.locator('#feedback')).to_contain_text('已读取这件图文的平台结果')
   expect(panel.locator('input[name=reportedWorkId]')).to_have_value('wx_100')
   assert not posts
   with ctx.expect_page(timeout=6000) as account_page:
    panel.locator('#add-receipt-account').click()
   account_page.value.wait_for_url(f'http://127.0.0.1:{server.server_port}/#overview?accounts=wechat')
   account_page.value.close()
   assert not posts and tab.url.endswith('/cgi-bin/appmsgpublish')
   expect(panel.locator('input[name=reportedWorkId]')).to_have_value('wx_100')
   panel.locator('#receipt button[type=submit]').click()
   expect(panel.locator('#status')).to_have_text('已预约（手动登记）')
   assert posts==[('/api/publish-manual',dict(status='booked',reportedWorkId='wx_100',workId='test',platform='wechat__image_set',contentType='image_set',scheduledAt=at,materialKey='frozen',account='验收账号'))],posts
   print('PASS: Chrome MV3, 7 images, closed sibling and blank reload, no duplicate after clear, pre-handoff retry, Beijing schedule, one manual booking',flush=True)
   # Direct picker entry binds the editor itself. Re-selecting a closed tab must require confirmation again.
   def pick(side,active,wid,title):
    active.bring_to_front()
    if not side.locator('#picker').is_visible():side.evaluate("document.querySelector('#toggle-picker').click()")
    btn=side.locator(f'.picker-channel[data-work-id="{wid}"]')
    expect(btn).to_be_visible()
    btn.evaluate('el=>el.click()')
    expect(side.locator('#picker')).to_be_hidden()
    expect(side.locator('#title')).to_have_text(title)
    expect(side.locator('#manual-account')).not_to_be_checked()
    expect(side.locator('#auto-fill-all')).to_be_disabled()
    assert not active.evaluate('actions')
    side.locator('#manual-account').check()
    active.bring_to_front()
   direct=ctx.new_page()
   direct.goto(url)
   pick(panel,direct,'next','下一件')
   direct.evaluate("document.body.dataset.test='stall'")
   panel.evaluate("document.querySelector('#auto-fill-all').click()")
   direct.wait_for_function("actions.length===1",timeout=9000)
   # A second Chrome window cannot start the same work while the first waits for a preview.
   with ctx.expect_page(timeout=8000) as second:
    win=worker.evaluate("async ()=>(await chrome.windows.create({url:'about:blank'})).id")
   competing=second.value
   competing.goto(url)
   with ctx.expect_page(timeout=8000) as second:
    worker.evaluate("id=>chrome.tabs.create({windowId:id,url:chrome.runtime.getURL('panel.html')})",win)
   second_panel=second.value
   expect(second_panel.locator('#picker')).to_be_visible()
   pick(second_panel,competing,'next','下一件')
   second_panel.evaluate("document.querySelector('#auto-fill-all').click()")
   expect(second_panel.locator('#feedback')).to_contain_text('正在填写，未重复上传',timeout=9000)
   assert not competing.evaluate('actions') and direct.evaluate('actions')==[['1.png',1]]
   worker.evaluate("id=>chrome.windows.remove(id)",win)
   panel.evaluate("document.querySelector('#manual-account').click()")
   expect(panel.locator('#feedback')).to_contain_text('已停止自动填写')
   expect(panel.locator('#auto-fill-all')).to_be_disabled()
   panel.locator('#manual-account').check()
   assert direct.evaluate('actions')==[['1.png',1]]
   direct.close()
   replacement=ctx.new_page()
   replacement.goto(url)
   pick(panel,replacement,'next','下一件')
   expect(panel.locator('#feedback')).to_be_hidden()
   expect(panel.locator('[data-step=video] span')).to_have_text('待开始')
   # A rapid double click should cause one series of seven handoffs.
   panel.evaluate("document.querySelector('#auto-fill-all').click();document.querySelector('#auto-fill-all').click()")
   expect(panel.locator('[data-step=confirm]')).to_have_attribute('data-state','ready',timeout=9000)
   assert replacement.evaluate('actions')==[[img['name'],1] for img in images]
   assert replacement.locator('.title-editor__input .ProseMirror').inner_text()=='下一件'
   capture(panel,'reselected')
   # A history change alone cannot release the owner, even if the old editor controls disappear.
   wx_home='https://editor.invalid/cgi-bin/home'
   replacement.evaluate("""() => {
      history.replaceState(null,'','/cgi-bin/home')
      document.body.innerHTML='<a>贴图</a>'
   }""")
   with replacement.expect_popup(timeout=6000) as child:
    replacement.evaluate("url=>{window.open(url,'_blank')}",url)
   retry=child.value
   retry.wait_for_url(url)
   fill(retry)
   expect(panel.locator('#feedback')).to_contain_text('原编辑页仍打开')
   assert not retry.evaluate('actions')
   retry.close()
   # A real navigation back to the official account homepage ends the previous editor document.
   replacement.goto(wx_home)
   with replacement.expect_popup(timeout=6000) as child:replacement.locator('a').click()
   retry=child.value
   retry.wait_for_url(url)
   pick(panel,retry,'next','下一件')
   fill(retry)
   expect(panel.locator('[data-step=confirm]')).to_have_attribute('data-state','ready')
   assert retry.evaluate('actions')==[[img['name'],1] for img in images]
   assert retry.locator('.title-editor__input .ProseMirror').inner_text()=='下一件'
   capture(panel,'home-child')
   print('PASS: homepage navigation releases only the prior document, history change still blocked',flush=True)
   fresh=ctx.new_page()
   fresh.goto(url)
   pick(panel,fresh,'another','另一件')
   fill(fresh)
   expect(panel.locator('[data-step=confirm]')).to_have_attribute('data-state','ready')
   assert fresh.evaluate('actions')==retry.evaluate('actions') and len(posts)==1
   assert fresh.locator('.title-editor__input .ProseMirror').inner_text()=='另一件'
   print('PASS: two windows, cancelled after first file, same draft reselected, double click, different draft, no additional posts')
   # Real second Chrome window: pick in one tab, then independently open a new one.
   with ctx.expect_page() as popup:
    win=worker.evaluate("async ()=>(await chrome.windows.create({url:'about:blank'})).id")
   old=popup.value
   old.goto(url)
   with ctx.expect_page() as popup:
    worker.evaluate("id=>chrome.tabs.create({windowId:id,url:chrome.runtime.getURL('panel.html')})",win)
   side=popup.value
   expect(side.locator('#picker')).to_be_visible()
   pick(side,old,'separate','独立窗口')
   with ctx.expect_page() as popup:
    worker.evaluate("id=>chrome.tabs.create({windowId:id,url:'about:blank',active:true})",win)
   independent=popup.value
   independent.goto(url)
   assert independent.evaluate('window.opener===null')
   independent.evaluate("history.replaceState(null,'',location.href.replace('type=77','type=10'))")
   side.evaluate("document.querySelector('#auto-fill-all').click()")
   expect(side.locator('#feedback')).to_contain_text('无法确认公众号新建编辑器类型')
   assert not independent.evaluate('actions') and not old.evaluate('actions')
   independent.goto(url)
   independent.bring_to_front()
   side.evaluate("document.querySelector('#auto-fill-all').click()")
   expect(side.locator('[data-step=confirm]')).to_have_attribute('data-state','ready',timeout=14000)
   assert independent.evaluate('actions')==[[img['name'],1] for img in images]
   assert not old.evaluate('actions') and len(posts)==1
   old.bring_to_front()
   side.evaluate("document.querySelector('#open-page').click()")
   independent.wait_for_function("document.visibilityState==='visible'",timeout=5000)
   capture(side,'independent-window')
   print('PASS: new Chrome window, wrong type rejected, independent editor receives seven images and return button follows it',flush=True)
  except Exception:
   print(panel.locator('body').inner_text());raise
 finally:ctx.close();server.shutdown()
