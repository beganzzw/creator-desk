"""Run with python tests/manager-result-extension-browser.py. Only local fixture writes are allowed."""
import json
import os
import shutil
import tempfile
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


def verify(pw, platform, name, domain, upload, manager, work_id, html):
    native_dy = platform == 'douyin' and 'manage-v2-search' in html
    history = native_dy and 'status_value:102' in html
    posts = []
    origin = 'https://editor.invalid'
    article = upload == '/write'
    channel = 'zhihu__article' if article else platform
    source = 'source' if article else 'original'
    upload_url = ('https://column.invalid' if article else origin)+upload
    draft = dict(work=dict(id='test',title='测试'),platform=dict(id=platform,name=name,upload=upload_url),
                 materialKey='original',materials=dict(title='合成标题',body='合成正文开头，含草稿二字也不影响'),contentType='video',
                 channel=dict(status='prepared',statusLabel='已备稿'),assets=[],watchEnabled=False)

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
            if u.path == '/' and article: return self.send('<button data-launch="test" data-channel="zhihu__article" data-material-key="source">open</button>')
            if u.path == '/': return self.send(f'<button data-launch="test" data-channel="{platform}">open</button>')
            if u.path == '/api/accounts': return self.send(dict(accounts=[dict(platform=platform,account='验收账号')]))
            if u.path == '/api/publish':
                query = parse_qs(u.query)
                if query.get('scheduledAt'):
                    assert query['scheduledAt'] == [AT] and query['materialKey'] == [source]
                    return self.send(dict(draft,method='manual',channelId=channel,sourceMaterialKey=source,materialKey='bound',scheduledAt=AT))
                return self.send(draft)
            self.send_error(404)

        def do_POST(self):
            posts.append((self.path,json.loads(self.rfile.read(int(self.headers['content-length'])))))
            self.send(dict(draft,channel=dict(status='published',statusLabel='已发布'),blocked='已发布') if history else dict(status='booked'))

    with ThreadingHTTPServer(('127.0.0.1',0),Fixture) as server, tempfile.TemporaryDirectory() as tmp:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        ext = Path(tmp)/'ext'
        shutil.copytree(ROOT/'chrome-extension',ext)
        desk = f'http://127.0.0.1:{server.server_port}'
        for file in ['manifest.json','desk-api.js','workbench.js','worker.js','read-result.js','publishing-tools.js']:
            p = ext/file
            p.write_text(p.read_text('utf8').replace(domain,'editor.invalid').replace(':8789',f':{server.server_port}'),'utf8')
        p = ext/'manifest.json'
        manifest = json.loads(p.read_bytes())
        assert manifest['version'] == '1.5.5'
        manifest['host_permissions'].extend([origin+'/*','https://column.invalid/*'])
        manifest['optional_host_permissions'] = []
        p.write_text(json.dumps(manifest),'utf8')
        ctx = pw.chromium.launch_persistent_context(str(Path(tmp)/'profile'),channel='chromium',executable_path=os.getenv('MV3_BROWSER'),headless=True,
            args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
        try:
            auth_state = {'errCode': 0, 'nickname': '验收账号', 'uniqId': 'sphDemo123456'}
            def route(r):
                if r.request.url.startswith((desk+'/', 'chrome-extension://')): return r.continue_()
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
            editor.goto(upload_url)
            editor.locator('textarea').fill('手填草稿')
            panel = ctx.new_page()
            panel.on('pageerror', lambda error: print('panel',error))
            panel.goto(worker.url.replace('worker.js','panel.html'))
            expect(panel.locator('#reload-receipt-accounts')).to_be_enabled()
            editor.bring_to_front()
            def read(): panel.evaluate("document.querySelector('#read-result').click()")
            with ctx.expect_page(timeout=6000) as listing: read()
            listing.value.wait_for_url(origin+manager,timeout=5000)
            listing.value.wait_for_load_state('load')
            feedback = panel.locator('#read-feedback')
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
            if platform == 'kuaishou': expected['uploadStatus'] = 'uploaded'
            assert posts == [('/api/publish-manual',expected)], posts
            print('PASS',channel)
        finally:
            ctx.close()
            server.shutdown()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        dy = CASES[4]
        html = dy[-1].replace('2099年12月21日 00:00','2025年01月02日 18:00').replace('2099-12-21T00:00','2025-01-02T18:00').replace('status_value:140','status_value:102').replace('<div class="status-x">定时发布</div>','').replace('合成标题 合成正文','合成标题 合成正文开头，含草稿二字也不影响 #活动')
        verify(playwright,*dy[:-1],html)
        for case in CASES: verify(playwright,*case)
