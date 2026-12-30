"""Isolated MV3 smoke test. Local ephemeral server, synthetic editor, no real workspace."""
import os,json,shutil,tempfile,threading
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parents[1]
from datetime import datetime,timezone,timedelta
now=datetime.now(timezone(timedelta(hours=8)))
midnight=now.replace(hour=0,minute=0,second=0,microsecond=0)
url='https://editor.invalid/cgi-bin/home'
editor=f"""<meta charset=utf-8><header class="acount_box-nickname">验收账号</header>
<div class="publish_hover_content"><em class="weui-desktop-mass__time">今天 00:00</em>
<span class="weui-desktop-mass__status_text">已发表</span>
<div class="weui-desktop-mass-media weui-desktop-mass-video">
<a class="weui-desktop-mass-appmsg__title" href="/s/demo"><span>测试&nbsp;AI&nbsp;视频</span><span>视频号</span></a>
<a href="/cgi-bin/mpunderline?send_time={int(midnight.timestamp())}&appmsg_id=123&item_idx=1">0</a></div></div>"""
draft=dict(work=dict(id='test',title='测试'),platform=dict(id='wechat',name='公众号',upload=url),materialKey='original',materials=dict(title='测试 AI 视频',body='第一段'),channel=dict(status='prepared',statusLabel='已备稿'),assets=[],watchEnabled=False)
posts=[]
class Fixture(BaseHTTPRequestHandler):
 def do_GET(self):
  path=urlsplit(self.path).path
  if path=='/' and draft.get('contentType')=='image_set':return self.send(b'<button data-launch="test" data-channel="wechat__image_set" data-material-key="source">open</button>','text/html')
  if path=='/':return self.send(b'<button data-launch="test" data-channel="wechat">open</button>','text/html')
  if path=='/api/accounts':return self.send(dict(accounts=[dict(platform='wechat',account='验收账号')]))
  if path=='/api/publish':
   at=parse_qs(urlsplit(self.path).query).get('scheduledAt',[''])[0]
   if at:return self.send(dict(draft,scheduledAt=at,materialKey='timed'))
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
  # Match the user's unpacked installation in this disposable profile only.
  setup=ctx.new_page();setup.goto('chrome://extensions')
  setup.evaluate('chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true})');setup.close()
  worker=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
  ctx.route('https://**/*',lambda r:r.fulfill(content_type='text/html',body=editor if r.request.url==url else '<a target=_blank rel=opener href="'+url+'">贴图</a>') if r.request.resource_type=='document' else r.abort())
  page=ctx.pages[0];page.goto('http://127.0.0.1:'+str(server.server_port))
  assert page.evaluate("!document.dispatchEvent(new Event('desk:manual-probe',{cancelable:true}))")
  # Simulate a local update while the side panel is open. No navigation or lost workbench state.
  page.evaluate('window.keepMe = 42')
  guard=ctx.new_page();guard.goto(worker.url.replace('worker.js','panel.html'))
  old=m['version'];m['version']='99.0.1';(ext/'manifest.json').write_text(json.dumps(m))
  page.bring_to_front();page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
  page.wait_for_timeout(800)
  assert guard.evaluate('chrome.runtime.getManifest().version')==old
  guard.close();page.bring_to_front();page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
  page.wait_for_timeout(1800)
  probe=ctx.new_page();probe.goto(worker.url.replace('worker.js','panel.html'))
  assert probe.evaluate('chrome.runtime.getManifest().version')==m['version']
  probe.close();page.bring_to_front()
  assert page.evaluate("window.keepMe===42 && !document.dispatchEvent(new Event('desk:manual-probe',{cancelable:true}))")
  print('PASS: idle reload and existing workbench bridge')
  with ctx.expect_page(timeout=8000) as opened:page.locator('button').click()
  home=opened.value
  home.goto(draft['platform']['upload'])
  home.evaluate("window.draftMarker='untouched'")
  panel=ctx.new_page();panel.goto(worker.url.replace('worker.js','panel.html'))
  expect(panel.locator('#reload-receipt-accounts')).to_be_enabled()
  home.bring_to_front()
  panel.evaluate("document.querySelector('#read-result').click()")
  try:
   expect(panel.locator('[name=submittedAt]')).to_have_value(midnight.strftime('%Y-%m-%dT00:00'))
   expect(panel.locator('[name=reportedWorkId]')).to_have_value('123:1')
   expect(panel.locator('[name=account]')).to_have_value('验收账号')
   expect(panel.locator('[name=url]')).to_have_value('https://editor.invalid/s/demo')
   expect(panel.locator('[name=status]')).to_have_value('published')
   assert home.evaluate('window.draftMarker')=='untouched' and not posts
  except Exception:
   print(panel.locator('#read-feedback').inner_text());raise
  panel.close();page.bring_to_front()
  m['version']='99.0.2';(ext/'manifest.json').write_text(json.dumps(m))
  page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");page.wait_for_timeout(800)
  assert ctx.service_workers[0].evaluate('chrome.runtime.getManifest().version')=='99.0.1'
  m['version']='99.0.1';(ext/'manifest.json').write_text(json.dumps(m))
  home.close()
  draft.update(method='manual',channelId='wechat__image_set',contentType='image_set',sourceMaterialKey='source',images=[],scheduledAt='')
  editor=f"""<meta charset=utf-8><header class="acount_box-nickname">验收账号</header>
  <ul class="weui-desktop-timer__list"><li class="publish_hover_content"><em class="weui-desktop-mass__time">明天 00:00</em>
  <span class="weui-desktop-mass__status">贴图无需开启群发通知</span><a class="global_link_opr">取消发表</a>
  <div class="weui-desktop-mass-media weui-desktop-mass-img"><a class="weui-desktop-mass-appmsg__title" href="http://editor.invalid/s?tempkey=private#wechat_redirect"><span>测试 AI 视频</span></a></div></li></ul>"""
  page.reload()
  with ctx.expect_page(timeout=8000) as opened:page.locator('button').click()
  home=opened.value;home.goto(url)
  panel=ctx.new_page();panel.goto(worker.url.replace('worker.js','panel.html'))
  expect(panel.locator('#reload-receipt-accounts')).to_be_enabled();home.bring_to_front()
  panel.evaluate("document.querySelector('#read-result').click()")
  at=(midnight+timedelta(days=1)).strftime('%Y-%m-%dT00:00')
  expect(panel.locator('[name=scheduledAt]')).to_have_value(at)
  expect(panel.locator('[name=status]')).to_have_value('booked')
  assert not posts
  panel.locator('#receipt-form [type=submit]').click()
  expect(panel.locator('#status')).to_contain_text('已预约')
  assert posts==[('/api/publish-manual',dict(account='验收账号',status='booked',workId='test',platform='wechat__image_set',contentType='image_set',scheduledAt=at,materialKey='timed'))],posts
  panel.close();home.close()
  yesterday=midnight-timedelta(days=1)
  editor=f"""<meta charset=utf-8><header class="acount_box-nickname">验收账号</header>
  <div class="publish_hover_content"><em class="weui-desktop-mass__time">昨天 10:04</em>
  <span class="weui-desktop-mass__status_text">已发表</span>
  <div class="weui-desktop-mass-media weui-desktop-mass-img">
  <a class="weui-desktop-mass-appmsg__title" href="/s/photo"><span>测试 AI 视频</span></a>
  <a href="/cgi-bin/mpunderline?send_time={int(yesterday.replace(hour=10,minute=5).timestamp())}&appmsg_id=987&item_idx=1">0</a></div></div>"""
  page.bring_to_front()
  with ctx.expect_page(timeout=8000) as opened:page.locator('button').click()
  original=opened.value
  panel=ctx.new_page();panel.goto(worker.url.replace('worker.js','panel.html'))
  expect(panel.locator('#reload-receipt-accounts')).to_be_enabled()
  independent=ctx.new_page();independent.goto(url);independent.bring_to_front()
  assert independent.evaluate("window.opener===null")
  panel.evaluate("document.querySelector('#read-result').click()")
  expect(panel.locator('[name=reportedWorkId]')).to_have_value('987:1')
  expect(panel.locator('[name=submittedAt]')).to_have_value(yesterday.strftime('%Y-%m-%dT10:04'))
  assert len(posts)==1
  panel.locator('#receipt-form [type=submit]').click()
  for _ in range(50):
   if len(posts)>1:break
   panel.wait_for_timeout(100)
  assert len(posts)==2 and posts[-1][1]['status']=='published' and posts[-1][1]['reportedWorkId']=='987:1',posts
  print('PASS: independent WeChat home, yesterday photo, card minute, explicit save only')
 finally:ctx.close();server.shutdown()
print('PASS: MV3 WeChat same-day video, publication, ID and account prefilled; image timer saved only on confirmation to fixture')
