"""Isolated MV3 smoke test. Local ephemeral server, synthetic editor, no real workspace."""
import os,json,shutil,tempfile,threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parents[1]
url='https://editor.invalid/new/note-manager'
editor="""<meta charset=utf-8><header class="account-name">验收账号</header>
<div class="note-card" data-impression='{"noteTarget":{"value":{"noteId":"0123456789abcdef01234567"}}}'>
<div class="note-card__cover"><div class="play">▶</div><div class="play_time_wrap"><div class="play_time">01:29</div></div></div>
<span class="note-card__tag">审核中</span><span class="note-card__title">测试小票</span><div class="note-card__row--time"><div class="note-card__schedule">定时发布</div>
<div class="note-card__time">2099-12-21 00:00</div></div></div>"""
draft=dict(work=dict(id='test',title='测试'),platform=dict(id='xhs',name='小红书',upload='https://editor.invalid/publish/publish?target=video'),materialKey='original',materials=dict(title='测试小票',body='第一段'),channel=dict(status='prepared',statusLabel='已备稿'),assets=[],watchEnabled=False)
posts=[]
class Fixture(BaseHTTPRequestHandler):
 def do_GET(self):
  path=urlsplit(self.path).path
  if path=='/':return self.send(b'<button data-launch="test" data-channel="xhs">open</button>','text/html')
  if path=='/api/accounts':return self.send(dict(accounts=[dict(platform='xhs',account='验收账号')]))
  if path=='/api/publish':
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
  p=ext/file;p.write_text(p.read_text(encoding='utf8').replace('creator.xiaohongshu.com','editor.invalid').replace(':8789',':'+str(server.server_port)),encoding='utf8')
 p=ext/'manifest.json';m=json.loads(p.read_bytes());m['host_permissions'].append('https://editor.invalid/*');p.write_text(json.dumps(m))
 ctx=pw.chromium.launch_persistent_context(str(Path(tmp)/'profile'),channel='chromium',executable_path=os.getenv('MV3_BROWSER'),headless=True,args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
 try:
  worker=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
  ctx.route('https://**/*',lambda r:r.fulfill(content_type='text/html',body=editor if r.request.url==url else '<a target=_blank rel=opener href="'+url+'">贴图</a>') if r.request.resource_type=='document' else r.abort())
  page=ctx.pages[0];page.goto('http://127.0.0.1:'+str(server.server_port))
  assert page.evaluate("!document.dispatchEvent(new Event('desk:manual-probe',{cancelable:true}))")
  with ctx.expect_page(timeout=8000) as opened:page.locator('button').click()
  home=opened.value
  home.goto(draft['platform']['upload'])
  home.evaluate("window.draftMarker='untouched'")
  panel=ctx.new_page();panel.goto(worker.url.replace('worker.js','panel.html'))
  expect(panel.locator('#reload-receipt-accounts')).to_be_enabled()
  home.bring_to_front()
  with ctx.expect_page(timeout=5000) as opened_list:
   panel.evaluate("document.querySelector('#read-result').click()")
  manager=opened_list.value
  try:
   expect(panel.locator('[name=scheduledAt]')).to_have_value('2099-12-21T00:00',timeout=8000)
   expect(panel.locator('[name=reportedWorkId]')).to_have_value('0123456789abcdef01234567')
   expect(panel.locator('[name=account]')).to_have_value('验收账号')
   expect(panel.locator('#read-feedback')).to_contain_text('审核中')
   expect(panel.locator('[name=status]')).to_have_value('booked')
   assert home.evaluate('window.draftMarker')=='untouched'
   assert manager.url==url and home.url==draft['platform']['upload'] and not posts
  except Exception:
   print(panel.locator('#read-feedback').inner_text());raise
 finally:ctx.close();server.shutdown()
print('PASS: MV3 XHS explicit manager lookup, editor preserved, booking, ID and account prefilled, no writes')

