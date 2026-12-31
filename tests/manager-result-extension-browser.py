"""Run with python tests/manager-result-extension-browser.py. Only local fixture writes are allowed."""
import json
from datetime import datetime, timedelta, timezone
import os
import shutil
import tempfile
import time
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
AT = '2099-12-21T00:00'
CASES = [
    ('zhihu','知乎','www.zhihu.com','/upload-video','/creator/manage/creation/zvideo','12345', '''
        <header class="CreatorHomePersonalProfile-name">验收账号</header><table>
        <thead><tr><th>视频标题</th><th>视频状态</th><th>预约时间</th></tr></thead>
        <tbody><tr data-work-id="12345"><td>合成标题</td><td>审核中</td><td>2099-12-21 00:00</td></tr></tbody></table>'''),
    ('zhihu','知乎','www.zhihu.com','/write','/creator/manage/creation/article','67890', '''
        <header class="CreatorHomePersonalProfile-name">验收账号</header><table>
        <thead><tr><th>文章标题</th><th>审核状态</th><th>定时发布时间</th></tr></thead>
        <tbody><tr><td><a href="https://zhuanlan.zhihu.com/p/67890">合成标题</a></td><td>审核中</td><td>2099-12-21 00:00</td></tr></tbody></table>'''),
    ('kuaishou','快手','cp.kuaishou.com','/article/publish/video','/article/manage/video','3xabc', '''
        <header><span class="user-nickname">验收账号</span></header>
        <div class="video-item"><span class="video-item__status">审核中</span><span class="upload-status">上传完成</span></div>
        <script>document.querySelector('.video-item').__vue__={videoInfo:{workId:'3xabc',title:'合成标题',scheduleTime:Date.parse('2099-12-21T00:00+08:00')}}</script>'''),
    ('douyin','抖音','creator.douyin.com','/creator-micro/content/upload','/creator-micro/content/manage','789', '''
        <header class="account-name">验收账号</header><div class="video-card-test">合成标题</div>
        <script>document.querySelector('.video-card-test').__reactFiberMock={memoizedProps:{work:{aweme_id:'789',desc:'合成标题',video:{play_addr:{}},status:{in_reviewing:1,is_scheduled:1},schedule_time:Date.parse('2099-12-21T00:00+08:00')/1000}}}</script>'''),
    ('douyin','抖音','creator.douyin.com','/creator-micro/content/upload','/creator-micro/content/manage','7123456789012345691', """
        <div class="manage-v2-search-input-abc"><input type="text" placeholder="搜索作品标题、正文"></div>
        <div class="video-card-x"><div class="creator-work-card__title-x">合成标题 合成正文</div><div class="creator-work-card__publish-x"><div>2099年12月21日 00:00</div><div class="status-x">定时发布</div></div></div>
        <script>document.querySelector('.video-card-x').__reactFiberMock={memoizedProps:{work:{aweme_id:'7123456789012345691',author:{uid:'12345'},item_title:'合成标题',desc:'合成标题 合成正文',video:{play_addr:{}},status:{in_reviewing:false,is_delete:false},status_value:140,create_time:Date.parse('2099-12-21T00:00+08:00')/1000}}}</script>"""),
    ('channels','视频号','channels.weixin.qq.com','/platform/post/create','/platform/post/list','export/'+'a'*24, '''
        <div class="post-feed-item"><div class="post-title">合成正文开头，含草稿二字也不影响</div>
        <div class="effective-time">将于2099年12月21日 00:00发表</div>
        <span class="post-status">审核中</span></div>
        <script>document.querySelector('.post-feed-item').__vue__={$props:{post:{objectId:'export/'+'a'.repeat(24),status:1,visibleType:1,mediaType:4,effectiveTime:Date.parse('2099-12-21T00:00+08:00')/1000,createTime:Math.floor(Date.now()/1000),desc:{shortTitle:[{shortTitle:'合成标题'}],description:'合成正文开头，含草稿二字也不影响'}}}}</script>''')]


def open_editor_url(tab, target_url):
    try:
        tab.wait_for_load_state('domcontentloaded', timeout=5000)
    except Exception:
        pass
    if tab.url == target_url:
        tab.wait_for_load_state('load', timeout=8000)
        return
    for attempt in range(2):
        try:
            tab.goto(target_url, wait_until='load')
            return
        except Exception as err:
            if attempt == 0 and 'chrome-error://chromewebdata/' in str(err):
                tab.wait_for_timeout(150)
                continue
            raise


def verify(pw, platform, name, domain, upload, manager, work_id, html, *, test_upload=False, test_review=False):
    native_dy = platform == 'douyin' and 'manage-v2-search' in html
    history = native_dy and 'status_value:102' in html
    posts = []
    origin = 'https://editor.invalid'
    wx = platform == 'wechat'
    timer = wx and 'weui-desktop-timer__list' in html
    scheduled = (datetime.now(timezone(timedelta(hours=8))) + timedelta(days=1)).strftime('%Y-%m-%dT18:32') if timer else AT
    article = wx or upload == '/write'
    channel = platform+'__article' if article else platform
    source = 'source' if article else 'original'
    upload_url = ('https://column.invalid' if article and not wx else origin)+upload
    draft = dict(work=dict(id='test',title='测试'),platform=dict(id=platform,name=name,upload=upload_url),
                 materialKey='original',materials=dict(title='合成标题',body='合成正文开头，含草稿二字也不影响'),contentType='video',
                 channel=dict(status='prepared',statusLabel='已备稿'),assets=[],watchEnabled=False)

    xhs = platform == 'xhs'
    if xhs:
        draft['originalTitle'] = draft['materials']['title'] = '长标题测试' * 5
    if test_upload:
        draft['assets'] = [dict(path='test.mp4', href='/asset/movie', title='成片')]
    if article:
        draft.update(method='manual',channelId=channel,contentType='article',sourceMaterialKey=source,images=[],scheduledAt='')

    class Fixture(BaseHTTPRequestHandler):
        def log_message(self,*args): pass

        def send(self, data):
            self.send_response(200)
            self.send_header('Content-Type','text/html' if isinstance(data,str) else 'application/json')
            self.end_headers()
            self.wfile.write((data if isinstance(data,str) else json.dumps(data)).encode())

        def do_GET(self):
            u = urlsplit(self.path)
            if test_upload and u.path == '/asset/movie':
                self.send_response(200)
                self.send_header('Content-Type','video/mp4')
                self.end_headers()
                return self.wfile.write(bytes(1100000))
            if u.path == '/' and article: return self.send(f'<button data-launch="test" data-channel="{channel}" data-material-key="source">open</button>')
            if u.path == '/': return self.send(f'<button data-launch="test" data-channel="{platform}">open</button>')
            if u.path == '/api/accounts': return self.send(dict(accounts=[dict(platform=platform,account='验收账号')]))
            if u.path == '/api/publish':
                query = parse_qs(u.query)
                if query.get('scheduledAt'):
                    assert query['scheduledAt'] == [scheduled] and query['materialKey'] == [source]
                    return self.send(dict(draft,method='manual',channelId=channel,sourceMaterialKey=source,materialKey='bound',scheduledAt=scheduled))
                return self.send(draft)
            self.send_error(404)

        def do_POST(self):
            posts.append((self.path,json.loads(self.rfile.read(int(self.headers['content-length'])))))
            if self.path=='/api/publish-title' and xhs:
                body=posts[-1][1]
                assert body['materialKey']==draft['materialKey'] and body['platform']=='xhs'
                draft['materials']['title']=body['title'] or draft['originalTitle']
                draft['materialKey']='new-key' if body['title'] else 'original'
                return self.send(dict(ok=True))
            self.send(dict(draft,channel=dict(status='published',statusLabel='已发布'),blocked='已发布') if history else dict(status=posts[-1][1]['status'] if wx else 'booked'))

    with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server, tempfile.TemporaryDirectory() as tmp:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        ext = Path(tmp)/'ext'
        shutil.copytree(ROOT/'chrome-extension',ext)
        desk = f'http://127.0.0.1:{server.server_port}'
        for file in ['manifest.json','desk-api.js','workbench.js','worker.js','creator-page.js','read-result.js','publishing-tools.js']:
            p = ext/file
            p.write_text(p.read_text('utf8').replace(domain,'editor.invalid').replace(':8789',f':{server.server_port}'),'utf8')
        p = ext/'manifest.json'
        manifest = json.loads(p.read_bytes())
        assert manifest['version'] == '1.5.30'
        manifest['host_permissions'].extend([origin+'/*','https://column.invalid/*'])
        manifest['optional_host_permissions'] = []
        p.write_text(json.dumps(manifest),'utf8')
        ctx = pw.chromium.launch_persistent_context(str(Path(tmp)/'profile'),channel='chromium',executable_path=os.getenv('MV3_BROWSER'),headless=True,
            args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
        try:
            auth_state = {'errCode': 0, 'nickname': '验收账号', 'uniqId': 'sphDemo123456'}
            created = int(time.time())
            video = dict(type='video',video_id='78901',status='success')
            item = dict(id='12345',url_token='12345',created_time=created,content=[dict(type='text',title='合成标题'),video])
            listing_data = dict(paging=dict(is_end=True,totals=1),data=[dict(type='pin',status=[],data=item)])
            pin = dict(id='12345',type='pin',author=dict(id='a'*32),created=created,view_permission='all',is_deleted=False,state='normal',regulate_info=dict(is_regulating=False),content=[dict(type='text',own_text='合成标题'),video.copy()])
            def route(r):
                if r.request.url.startswith((desk+'/', 'chrome-extension://')): return r.continue_()
                if test_review and r.request.url==origin+'/api/v4/creators/creations/v2/zvideo?limit=10&offset=0&sort_type=created':
                    return r.fulfill(content_type='application/json',body=json.dumps(listing_data))
                if test_review and r.request.url==origin+'/api/v4/pins/12345':
                    return r.fulfill(content_type='application/json',body=json.dumps(pin))
                if test_review and r.request.url == origin+'/api/v4/me':
                    return r.fulfill(content_type='application/json',body=json.dumps(dict(id='a'*32,name='验收账号')))
                if native_dy and r.request.url == origin+'/web/api/media/user/info/' and r.request.method=='GET':
                    return r.fulfill(content_type='application/json',body=json.dumps(dict(status_code=0,user=dict(uid=auth_state.get('uid','12345'),nickname='验收账号'))))
                if platform == 'channels' and r.request.method == 'POST' and r.request.url == origin + '/cgi-bin/mmfinderassistant-bin/auth/auth_data':
                    return r.fulfill(status=201, content_type='application/json', body=json.dumps({
                        'errCode': auth_state['errCode'],
                        'data': {'finderUser': {'nickname': auth_state['nickname'], 'uniqId': auth_state['uniqId']}},
                    }))
                if r.request.method == 'GET' and r.request.resource_type == 'document' and r.request.url in [upload_url,origin+manager]:
                    return r.fulfill(content_type='text/html',body='<meta charset=utf-8>'+(html if r.request.url.endswith(manager) else '<textarea>原始草稿</textarea>'))
                return r.abort()
            ctx.route('**/*',route)
            worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
            page = ctx.pages[0]
            page.goto(desk)
            with ctx.expect_page() as opened: page.locator('button').click()
            editor = opened.value
            open_editor_url(editor, upload_url)
            if test_upload:
                editor.set_content("""<main>拖放要上传的视频文件<p>单次最多上传 20 个视频</p><button>上传视频</button></main>
                  <script>window.drops=[];document.addEventListener('drop',e=>{e.preventDefault();drops.push(e.dataTransfer.files[0].size);
                  document.body.innerHTML='<input placeholder="视频标题"><textarea placeholder="视频简介"></textarea>'})</script>""")
            else: editor.locator('textarea').fill('手填草稿')
            panel = ctx.new_page()
            panel.on('pageerror', lambda error: print('panel',error))
            panel.goto(worker.url.replace('worker.js','panel.html'))
            expect(panel.locator('#reload-receipt-accounts')).to_be_enabled(timeout=10000)
            expect(panel.locator('[name=account]')).to_have_value('验收账号', timeout=10000)
            editor.bring_to_front()
            if test_upload:
                expect(panel.locator('#auto-fill-all')).to_be_disabled()
                panel.locator('#manual-account').check()
                editor.bring_to_front()
                panel.evaluate("document.querySelector('#auto-fill-all').click()")
                try:
                    expect(editor.locator('textarea')).to_have_value(draft['materials']['body'],timeout=10000)
                except AssertionError:
                    print(panel.locator('body').inner_text());raise
                assert editor.evaluate('drops')==[1100000] and not posts
                print('PASS Zhihu MV3 upload panel');return
            def read(): panel.evaluate("document.querySelector('#read-result').click()")
            if xhs:
                panel.set_viewport_size(dict(width=380,height=900))
                field=panel.locator('#publish-title')
                expect(field).to_have_value(draft['originalTitle'])
                expect(panel.locator('#auto-fill-all')).to_be_disabled()
                assert panel.evaluate('document.documentElement.scrollWidth<=innerWidth')
                field.fill('短'*20);expect(panel.locator('#save-title')).to_be_enabled()
                field.fill('短'*21);expect(panel.locator('#save-title')).to_be_disabled()
                field.fill('第一次短标题');panel.locator('#save-title').click()
                expect(panel.locator('#reset-title')).to_be_enabled()
                panel.locator('#reset-title').click()
                expect(field).to_have_value(draft['originalTitle'])
                expect(field).to_be_enabled(timeout=10000)
                expect(panel.locator('[name=account]')).to_have_value('验收账号', timeout=10000)
                expect(panel.locator('#reload-receipt-accounts')).to_be_enabled(timeout=10000)
                assert [entry[1]['title'] for entry in posts]==['第一次短标题','']
                posts.clear();editor.bring_to_front()
            if wx:
                editor.goto(origin+manager)
                if timer:
                    panel.evaluate("document.querySelector('#feedback').textContent='无法确认公众号新建编辑器类型'")
                    read()
                    expect(panel.locator('[name=scheduledAt]')).to_have_value(scheduled)
                    expect(panel.locator('#feedback')).to_have_text('')
                    assert not posts
                    panel.locator('#receipt-form button[type=submit]').click()
                    expect(panel.locator('#status')).to_contain_text('已预约')
                    assert posts == [('/api/publish-manual',dict(status='booked',account='验收账号',scheduledAt=scheduled,
                        platform=channel,workId='test',contentType='article',materialKey='bound'))], posts
                    print('PASS WeChat article booking');return
                read()
                expect(panel.locator('#read-feedback')).to_contain_text('历史作品 · 已发布 2025-01-02 18:00')
                expect(panel.locator('[name=reportedWorkId]')).to_have_value('123:1')
                expect(panel.locator('[name=url]')).to_have_value(origin+'/s/demo')
                assert not posts
                panel.locator('#receipt-form button[type=submit]').click()
                expect(panel.locator('#status')).to_contain_text('已发布')
                expect(panel.locator('#work-time')).to_have_text('01/02 18:00')
                assert len(posts)==1 and posts[0][0]=='/api/publish-manual'
                result=posts[0][1]
                assert result['status']=='published' and result['platform']=='wechat__article' and result['contentType']=='article' and result['reportedWorkId']=='123:1' and result['submittedAt']=='2025-01-02T18:00'
                print('PASS WeChat article history');return
            expect(panel.locator('#read-result')).to_be_enabled(timeout=10000)
            try:
                with ctx.expect_page(timeout=10000) as listing: read()
            except Exception:
                print('read-result debug:', platform, panel.locator('#read-feedback').inner_text(), panel.locator('#feedback').inner_text(), panel.locator('[name=account]').input_value())
                raise
            listing.value.wait_for_url(origin+manager,timeout=10000)
            listing.value.wait_for_load_state('load')
            feedback = panel.locator('#read-feedback')
            if xhs:
                expect(feedback).to_contain_text('未找到',timeout=12000)
                match=panel.locator('#match-title');expect(match).to_be_visible()
                match.fill('短'*21);listing.value.bring_to_front();read();expect(feedback).to_contain_text('超过 20 字')
                match.fill('实际短标题');listing.value.bring_to_front();read()
                expect(feedback).to_contain_text('实际短标题 · 审核中 · 定时发布',timeout=10000)
                match.fill('改过的标题');expect(panel.locator('[name=reportedWorkId]')).to_have_value('')
                expect(panel.locator('#receipt-form button[type=submit]')).to_be_disabled()
                match.fill('实际短标题');listing.value.bring_to_front();read()
            if test_review:
                expect(feedback).to_contain_text('审核中 · 已提交',timeout=9000)
                expect(panel.locator('[name=status]')).to_have_value('queued')
                expect(panel.locator('[name=reportedWorkId]')).to_have_value('12345')
                expect(panel.locator('[name=url]')).to_have_value('')
                assert not posts
                listing.value.locator('.badge').evaluate('n=>n.remove()')
                read();expect(feedback).to_contain_text('已发布',timeout=9000)
                expect(panel.locator('[name=status]')).to_have_value('published')
                expect(panel.locator('[name=url]')).to_have_value(origin+'/pin/12345')
                assert panel.locator('[name=submittedAt]').input_value() == time.strftime('%Y-%m-%dT%H:%M',time.gmtime(created+28800))
                for obj,key,bad,why in [(pin['author'],'id','b'*32,'账号'),(item,'created_time',None,'准确提交时间'),(item['content'][0],'title','','未提供可核对'),(item['content'][0],'title','其他视频','标题与备稿不一致'),(item,'id',12345,'作品 ID'),(pin,'view_permission','self','公开状态'),(pin['content'][1],'video_id','77777','详情与管理列表不一致'),(listing_data['paging'],'is_end',False,'列表不完整')]:
                    old=obj[key];obj[key]=bad
                    read();expect(feedback).to_contain_text(why,timeout=10000)
                    obj[key]=old
                listing_data['data'].append(listing_data['data'][0]);listing_data['paging']['totals']=2
                listing.value.evaluate("document.body.append(document.querySelector('article').cloneNode(true))")
                read();expect(feedback).to_contain_text('多条同名',timeout=10000)
                assert not posts
                print('PASS Zhihu pin review, public receipt and 9 conflicts');return
            if history:
                expect(feedback).to_contain_text('历史作品 · 已发布 2025-01-02 18:00',timeout=9000)
                expect(panel.locator('[name=reportedWorkId]')).to_have_value(work_id)
                expect(panel.locator('[name=submittedAt]')).to_have_value('2025-01-02T18:00')
                expect(panel.locator('[name=url]')).to_have_value('https://www.douyin.com/video/'+work_id)
                assert not posts
                listing.value.bring_to_front()
                def change(suffix):
                    listing.value.evaluate("suffix=>{const card=document.querySelector('.video-card-x');card.__reactFiberMock.memoizedProps.work.desc=card.firstElementChild.innerText='合成标题 合成正文开头，含草稿二字也不影响'+suffix}",suffix)
                change(' 多出正文');read();expect(feedback).to_contain_text('历史作品正文')
                change(' #平台活动');read();expect(feedback).to_contain_text('历史作品 · 已发布')
                listing.value.evaluate("document.body.append(document.querySelector('.video-card-x').cloneNode(true));document.querySelectorAll('.video-card-x')[1].__reactFiberMock=document.querySelector('.video-card-x').__reactFiberMock")
                read();expect(feedback).to_contain_text('多条同名')
                listing.value.evaluate("document.querySelectorAll('.video-card-x')[1].remove()")
                read();expect(feedback).to_contain_text('历史作品 · 已发布')
                assert not posts
                panel.locator('#receipt-form button[type=submit]').click()
                expect(panel.locator('#status')).to_contain_text('已发布')
                assert len(posts)==1 and posts[0][0]=='/api/publish-receipt' and posts[0][1]['reportedWorkId']==work_id and posts[0][1]['submittedAt']=='2025-01-02T18:00',posts
                print('PASS douyin historical');return
            expect(feedback).to_contain_text(('' if native_dy else '审核中 · ')+'定时发布 2099-12-21 00:00',timeout=9000)
            expect(panel.locator('[name=scheduledAt]')).to_have_value(AT)
            identity = panel.locator('[name=reportedWorkId]')
            expect(identity).to_have_value(work_id)
            assert editor.url == upload_url and not posts
            expect(editor.locator('textarea')).to_have_value('手填草稿')
            if native_dy:
                listing.value.bring_to_front()
                auth_state['uid']='12346';read();expect(feedback).to_contain_text('与作品作者不一致')
                auth_state['uid']='12345';listing.value.evaluate('document.body.append(document.createElement("textarea"))');read();expect(feedback).to_contain_text('仍在编辑')
                listing.value.evaluate('document.querySelector("textarea").remove()');read();expect(feedback).to_contain_text('定时发布 2099-12-21 00:00')
            if platform == 'channels':
                # Verify real auth_data mismatch & failure reject cleanly (never bypass!)
                listing.value.bring_to_front()
                auth_state['nickname'] = '其他视频号'
                read()
                expect(feedback).to_contain_text('账号与工作台账号不一致')
                auth_state['errCode'] = 300334
                read()
                expect(feedback).to_contain_text('无法核实视频号登录账号')
                auth_state.update(errCode=0, nickname='验收账号')
                read()
                expect(feedback).to_contain_text('审核中 · 定时发布 2099-12-21 00:00')
            if platform == 'zhihu' and not article:
                identity.fill('999')
                listing.value.bring_to_front()
                read()
                expect(feedback).to_contain_text('已保留手填内容')
                expect(identity).to_have_value('999')
                identity.fill(work_id)
            assert not posts
            panel.locator('#receipt-form button[type=submit]').click()
            expect(panel.locator('#status')).to_have_text('已预约（手动登记）')
            expected = dict(status='booked',account='验收账号',reportedWorkId=work_id,scheduledAt=AT,platform=channel,workId='test',contentType=draft['contentType'],materialKey='bound')
            if not native_dy and (platform != 'zhihu' or article): expected['reviewStatus'] = 'reviewing'
            if xhs: expected['platformTitle']='实际短标题'
            if platform == 'kuaishou': expected['uploadStatus'] = 'uploaded'
            assert posts == [('/api/publish-manual',expected)], posts
            print('PASS',channel)
        finally:
            ctx.close()
            server.shutdown()


def verify_copy_editor(pw):
    posts = []
    origin = 'https://editor.invalid'
    sources = [
        dict(id='douyin', platform='douyin', label='抖音文案', title='抖音原题', body='抖音原正文', topics='#抖音', dedicated=False),
        dict(id='bilibili', platform='bilibili', label='B站文案', title='B站原题', body='B站原正文', topics='#B站', dedicated=False),
    ]
    state = dict(
        work=dict(id='test', title='作品标题'),
        platform=dict(id='xhs', name='小红书', upload=origin + '/publish/publish'),
        materialKey='k-dy', contentType='video', watchEnabled=False,
        originalTitle='抖音原题', originalBody='抖音原正文', originalTopics='#抖音',
        copySource=dict(mode='reused', platform='douyin', label='抖音文案'),
        copySources=sources, reusedFrom='douyin', adapted=False,
        materials=dict(title='抖音原题', body='抖音原正文', topics='#抖音'),
        channel=dict(status='prepared', statusLabel='已备稿'), assets=[],
    )

    class Fixture(BaseHTTPRequestHandler):
        def log_message(self, *args): pass
        def send(self, data):
            self.send_response(200)
            self.send_header('Content-Type', 'text/html' if isinstance(data, str) else 'application/json')
            self.end_headers()
            self.wfile.write((data if isinstance(data, str) else json.dumps(data)).encode())
        def do_GET(self):
            u = urlsplit(self.path)
            if u.path == '/': return self.send('<button data-launch="test" data-channel="xhs">open</button>')
            if u.path == '/api/accounts': return self.send(dict(accounts=[dict(platform='xhs', account='验收账号')]))
            if u.path == '/api/publish': return self.send(state)
            self.send_error(404)
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers['content-length'])))
            posts.append((self.path, body))
            assert self.path == '/api/publish-copy' and body['materialKey'] == state['materialKey']
            if body.get('sourcePlatform') == 'bilibili':
                state.update(materialKey='k-bili', reusedFrom='bilibili', adapted=False,
                             copySource=dict(mode='reused', platform='bilibili', label='B站文案'),
                             materials=dict(title='B站原题', body='B站原正文', topics='#B站'))
            elif 'body' in body:
                state.update(materialKey='k-edited', adapted=True,
                             materials=dict(state['materials'], body=body['body'], topics=body.get('topics', '')))
            elif body.get('reset'):
                state.update(materialKey='k-dy', reusedFrom='douyin', adapted=False,
                             copySource=dict(mode='reused', platform='douyin', label='抖音文案'),
                             materials=dict(title='抖音原题', body='抖音原正文', topics='#抖音'))
            self.send(dict(ok=True, draft=state))

    with ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server, tempfile.TemporaryDirectory() as tmp:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        ext = Path(tmp) / 'ext'
        shutil.copytree(ROOT / 'chrome-extension', ext)
        for file in ['manifest.json', 'desk-api.js', 'workbench.js', 'worker.js']:
            p = ext / file
            p.write_text(p.read_text('utf8').replace('creator.xiaohongshu.com', 'editor.invalid').replace(':8789', f':{server.server_port}'), 'utf8')
        p = ext / 'manifest.json'
        m = json.loads(p.read_bytes())
        m['host_permissions'].append(origin + '/*')
        m['optional_host_permissions'] = []
        p.write_text(json.dumps(m), 'utf8')
        ctx = pw.chromium.launch_persistent_context(str(Path(tmp) / 'profile'), channel='chromium', executable_path=os.getenv('MV3_BROWSER'), headless=True,
            args=[f'--disable-extensions-except={ext}', f'--load-extension={ext}', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
        try:
            worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
            ctx.route('https://**/*', lambda r: r.fulfill(content_type='text/html', body='<body>editor</body>'))
            page = ctx.pages[0]
            page.goto(f'http://127.0.0.1:{server.server_port}')
            with ctx.expect_page(timeout=8000):
                page.locator('button').click()
            panel = ctx.new_page()
            panel.goto(worker.url.replace('worker.js', 'panel.html'))
            expect(panel.locator('#copy-source-bar')).to_be_visible()
            expect(panel.locator('#copy-source-badge')).to_have_text('复用自 · 抖音文案')
            expect(panel.locator('#copy-fields')).to_contain_text('抖音原正文')
            panel.locator('#copy-source').select_option('bilibili')
            expect(panel.locator('#copy-source-badge')).to_have_text('复用自 · B站文案')
            expect(panel.locator('#copy-fields')).to_contain_text('B站原正文')
            panel.set_viewport_size({'width': 320, 'height': 600})
            panel.get_by_role('button', name='编辑正文', exact=True).click()
            expect(panel.locator('#copy-editor')).to_be_visible()
            panel.locator('#publish-body').fill('小红书微调正文')
            panel.locator('#publish-topics').fill('#小红书改标签')
            expect(panel.locator('#auto-fill-all')).to_be_disabled()
            panel.locator('#save-copy').click()
            expect(panel.locator('#copy-editor')).to_be_hidden()
            expect(panel.locator('#copy-source-badge')).to_contain_text('已微调')
            expect(panel.locator('#copy-fields')).to_contain_text('小红书微调正文')
            expect(panel.locator('#auto-fill-all')).to_be_enabled()
            expect(panel.get_by_role('button', name='恢复原稿')).to_be_visible()
            assert panel.evaluate("document.documentElement.scrollWidth <= innerWidth")
            panel.locator('#reset-copy').click()
            expect(panel.locator('#copy-source-badge')).to_have_text('复用自 · 抖音文案')
            assert len(posts) == 3, posts
            print('PASS copy source switch & editor in extension panel')
        finally:
            ctx.close()
            server.shutdown()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        verify(playwright,'xhs','小红书','creator.xiaohongshu.com','/publish/publish','/new/note-manager','1234567890abcdef12345678',"""
            <header class="account-name">验收账号</header>
            <div class="note-card" data-impression='{"noteTarget":{"value":{"noteId":"1234567890abcdef12345678","noteType":"video"}}}'>
            <span class="note-card__tag">审核中</span><span class="note-card__title">实际短标题</span>
            <div class="note-card__row--time"><div class="note-card__schedule">定时发布</div><div class="note-card__time">2099-12-21 00:00</div></div></div>""")
        verify(playwright,'wechat','公众号','mp.weixin.qq.com','/write','/cgi-bin/home','',"""
            <div class="weui-desktop-person_info"><span class="weui-desktop_name">验收账号</span></div>
            <ul class="weui-desktop-timer__list"><li class="publish_hover_content">
            <em class="weui-desktop-mass__time">明天 18:32</em><span class="weui-desktop-mass__status">已开启群发通知</span>
            <a class="global_link_opr">取消发表</a><div class="weui-desktop-mass-media weui-desktop-mass-appmsg">
            <a class="weui-desktop-mass-appmsg__title" href="/s?tempkey=private"><span>合成标题</span></a></div></li></ul>""")
        verify(playwright,'wechat','公众号','mp.weixin.qq.com','/write','/cgi-bin/home','123:1',"""
            <div class="weui-desktop-person_info"><span class="weui-desktop_name">验收账号</span></div>
            <div class="publish_hover_content"><em class="weui-desktop-mass__time">2025-01-02 18:00</em>
            <span class="weui-desktop-mass__status_text">已发表</span>
            <div class="weui-desktop-mass-media weui-desktop-mass-appmsg">
            <a class="weui-desktop-mass-appmsg__title" href="/s/demo"><span>合成标题</span><span>原创</span></a>
            <a href="/cgi-bin/mpunderline?send_time=1735812000&appmsg_id=123&item_idx=1">0</a></div></div>""")
        verify(playwright,*next(c for c in CASES if c[3]=='/upload-video'),test_upload=True)
        case = next(c for c in CASES if c[3]=='/upload-video')
        verify(playwright,*case[:-1],"""<header class="CreatorHomePersonalProfile-name">验收账号</header>
          <article class="CreationManage-CreationCard"><div class="badge">审核中</div><a href="/pin/12345">发布于刚刚</a><div>00:51</div><button>编辑</button><button>更多</button></article>""",test_review=True)
        dy = CASES[4]
        html = dy[-1].replace('2099年12月21日 00:00','2025年01月02日 18:00').replace('2099-12-21T00:00','2025-01-02T18:00').replace('status_value:140','status_value:102').replace('<div class="status-x">定时发布</div>','').replace('合成标题 合成正文','合成标题 合成正文开头，含草稿二字也不影响 #活动')
        verify(playwright,*dy[:-1],html)
        for case in CASES: verify(playwright,*case)
        verify_copy_editor(playwright)
