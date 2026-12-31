"""Exercise the offline and empty states in a disposable MV3 profile with no live desk."""
import json,os,shutil,tempfile,zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
root=Path(__file__).resolve().parents[1]
out=Path(os.environ.get('DEMO_SHOT_DIR',root/'data/qa/store-demo'))
out.mkdir(exist_ok=True,parents=True)
archive=os.getenv('DESK_STORE_ZIP')
with tempfile.TemporaryDirectory(dir=os.environ.get('DESK_RUN_DIR')) as tmp, sync_playwright() as pw:
    ext=Path(tmp)/'ext'
    if archive:
        with zipfile.ZipFile(archive) as z:z.extractall(ext)
    else:shutil.copytree(root/'chrome-extension',ext)
    ctx=pw.chromium.launch_persistent_context(str(Path(tmp)/'profile'),channel='chromium',executable_path=os.getenv('MV3_BROWSER'),headless=True,args=[f'--disable-extensions-except={ext}',f'--load-extension={ext}','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND'])
    try:
        worker=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
        requests=[];errors=[];connected=False
        def intercept(route):
            req=route.request
            requests.append([req.method,req.url])
            if connected and req.url=='http://127.0.0.1:8789/api/publish-works':
                return route.fulfill(json={'platforms':[],'series':[],'works':[]})
            route.abort('connectionrefused')
        ctx.route('http://**/*',intercept);ctx.route('https://**/*',intercept)
        page=ctx.new_page();page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(worker.url.replace('worker.js','panel.html'))
        def shot(stage):
            assert page.evaluate('''()=>[document.documentElement,document.querySelector('#demo')].every(e=>e.scrollWidth<=e.clientWidth+1)'''),stage
            page.screenshot(path=out/f'{stage}-{width}.png')
        def snapshot():return page.evaluate('''async()=>[await chrome.storage.local.get(null),await chrome.storage.session.get(null),await chrome.permissions.getAll(),(await chrome.tabs.query({})).map(t=>t.id)]''')
        expect(page.locator('#offline')).to_be_visible()
        if not archive:
            expect(page.locator('#panel-nav')).to_be_hidden()
            expect(page.get_by_text('风筝发布助手',exact=True)).to_have_count(0)
        for width in [320,360,396]:
            page.set_viewport_size({'width':width,'height':680});shot('offline')
            before=snapshot();count=len(requests)
            page.locator('#try-demo').click();shot('list')
            expect(page.locator('#demo-back')).to_be_hidden()
            page.locator('.example-card').first.click();shot('work')
            if not archive:
                nav=page.get_by_role('navigation',name='演示导航')
                expect(nav.get_by_role('button',name='切换作品')).to_be_visible()
                expect(nav.get_by_role('button',name='退出演示')).to_be_visible()
                expect(page.locator('#demo-work #demo-fill')).to_be_visible()
            page.locator('#demo-platforms button').nth(1).click();page.locator('#demo-fill').click();shot('form')
            expect(page.locator('#demo-input')).to_have_value('落日把桥染成了橘色')
            page.locator('#demo-input').fill('');expect(page.locator('#demo-result')).to_be_disabled()
            page.locator('#demo-input').fill('沿河看落日');page.locator('#demo-result').click()
            expect(page.locator('#demo-post')).to_have_text('沿河看落日');expect(page.locator('#demo-detail')).to_contain_text('微信公众号');shot('receipt')
            again=page.get_by_role('button',name='重新体验')
            if not archive:
                expect(nav.get_by_role('button',name='重新体验')).to_be_visible()
                expect(page.locator('#demo-receipt button')).to_have_count(0)
            again.click();page.locator('.example-card').last.click()
            page.locator('#demo-platforms button').last.click();page.locator('#demo-fill').click()
            expect(page.locator('#demo-input')).to_have_value('清晨，穿过一片云海')
            page.locator('#demo-platforms button').first.click();expect(page.locator('#demo-form')).to_be_hidden()
            page.locator('#demo-back').click();page.locator('#demo-exit').click();expect(page.locator('#demo')).to_be_hidden()
            assert len(requests)==count and before==snapshot(),(requests,before,snapshot())
        print('PASS: offline, 320, 360 and 396 px, demo forms and receipt, no network, storage, tabs or permissions changed',flush=True)
        page.locator('#install-desk summary').click();expect(page.locator('#install-desk code').last).to_have_text('creator-desk start --no-open');shot('install')
        page.locator('#reconnect').click();expect(page.locator('#connection-status')).to_contain_text('连接失败')
        connected=True;page.locator('#reconnect').click();expect(page.locator('#offline')).to_be_hidden()
        if not archive:
            expect(page.locator('#panel-nav #picker-title')).to_be_visible()
            expect(page.locator('#open-page')).to_be_hidden()
        shot('empty')
        page.locator('#picker-list button').click();expect(page.locator('#demo')).to_be_visible();page.keyboard.press('Escape');expect(page.locator('#demo')).to_be_hidden()
        page.locator('#panel-refresh').click();expect(page.locator('#panel-refresh')).to_be_enabled()
        assert len(requests)==4 and all(x==['GET','http://127.0.0.1:8789/api/publish-works'] for x in requests),requests
        assert not errors,errors
        print('PASS: retry offline, reconnect, empty desk, escape and refresh',flush=True)
    finally:ctx.close()
