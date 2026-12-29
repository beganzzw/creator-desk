"""Run with DESK_TEST_URL pointing to an isolated Next frontend and Python Playwright installed.
All API responses, Chrome extension APIs and platform navigation are local test doubles.
"""
import json
import copy
import os
import unittest
from urllib.parse import urlsplit
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

EXT = Path(__file__).resolve().parents[1] / 'chrome-extension'
PLATFORM = {'id': 'xhs', 'name': '小红书', 'upload': 'https://publish.invalid/create'}
TARGET = {'workId': 'one', 'platform': 'xhs'}
WATCH = {'watching': True, 'taskId': 'task-test', 'status': 'awaiting_user', 'message': '已安排后台核对。'}
DRAFT = {'platform': PLATFORM, 'channel': {'status': 'prepared'}, 'work': {'id': 'one', 'title': '测试作品'},
         'materials': {'title': '测试标题', 'body': '测试正文'}, 'assets': [{'title': '成片', 'path': 'video.mp4', 'href': '/video'}]}
CATALOG = {'platforms': [PLATFORM], 'snapshots': [], 'states': {'prepared': '已备稿'}, 'works': [
    {'id': key, 'title': key, 'series': 'test', 'channels': {'xhs': {'status': 'prepared'}}} for key in ['one', 'two']]}


class PublishBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if urlsplit(os.environ['DESK_TEST_URL']).port == 8789:
            raise ValueError('Use an isolated preview')
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.context = self.browser.new_context(service_workers='block')
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.posts = []
        self.account_posts = []
        self.receipt_posts = []
        self.accounts = []
        self.reply = WATCH
        self.http_status = 200
        self.draft = copy.deepcopy(DRAFT)
        self.context.route('**/api/**', self.api)
        self.context.route('https://publish.invalid/**', lambda route: route.fulfill(body='test platform'))

    def api(self, route):
        path = route.request.url.split('/api/')[1].split('?')[0]
        if path == 'publish-watch':
            self.assertEqual(route.request.method, 'POST')
            self.posts.append(route.request.post_data_json)
            route.fulfill(status=self.http_status, json=self.reply)
        elif path == 'publish-receipt':
            self.receipt_posts.append(route.request.post_data_json)
            result = {**self.draft, 'channel': {**self.draft['channel'], 'status': 'published', 'statusLabel': '已发布'}}
            route.fulfill(json=result)
        elif path == 'accounts':
            if route.request.method == 'POST':
                body = route.request.post_data_json
                self.account_posts.append(body)
                if body['action'] == 'add':
                    self.accounts.append({'platform': body['platform'], 'account': body['account'], 'canonical': body['account'], 'sources': ['手动登记'], 'registered': True})
                elif body['action'] == 'merge':
                    for row in self.accounts:
                        if row['platform'] == body['platform'] and row['account'] in body['aliases']:
                            row['canonical'] = body['canonical']
                route.fulfill(json={'catalog': CATALOG, 'accounts': {'accounts': self.accounts, 'aliases': []}})
            else:
                route.fulfill(json={'accounts': self.accounts, 'aliases': []})
        else:
            payload = {'catalog': CATALOG, 'publish': self.draft, 'update': {'currentVersion': 'test'}}.get(path, {})
            route.fulfill(json=payload)

    def desk(self):
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        self.page.locator('button[data-enqueue-work="one"][data-method=manual][data-channel=xhs]').last.click()
        return self.page.locator('button[data-launch="one"][data-method=manual][data-channel=xhs]')

    def test_detail_receipt_uses_work_platform_without_local_key(self):
        def check(route):
            self.posts.append(route.request.post_data_json)
            route.fulfill(status=409,json={'error':'原任务待确认上传'})
        self.context.route('**/api/agent/check-receipt', check)
        self.page.goto(os.environ['DESK_TEST_URL'] + '/?work=one')
        self.page.locator('#detail').get_by_role('tab', name='发布', exact=True).click()
        self.page.locator('#detail [data-check-published="one"][data-channel=xhs]').click(timeout=5000)
        expect(self.page.locator('#detail')).to_contain_text('原任务待确认上传')
        self.assertEqual(self.posts,[{**TARGET,'manualPublished':True}])

    def test_follower_chart_inspection_and_history(self):
        day = self.page.evaluate("new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'})")
        sample = dict(platform='xhs', account='fixture', date=day, total=42,
                      capturedAt=day + 'T12:00:00+08:00', source='fixture')
        from datetime import date, timedelta
        yesterday = str(date.fromisoformat(day) - timedelta(days=1))
        zero = dict(sample, date=yesterday, account='another', total=0)
        self.context.route('**/api/catalog', lambda route: route.fulfill(json={**CATALOG, 'followerSnapshots': [sample, zero]}))
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#archive?view=analytics')
        chart = self.page.locator('.fan-trend')
        bars = chart.locator('.fan-bars > span')
        expect(bars).to_have_count(30)
        expect(chart.locator('.fan-missing')).to_have_text('无快照 28 天')
        expect(chart.locator('.fan-carried-key')).to_have_text('沿用上次')
        expect(chart.locator('.fan-bars > .missing')).to_have_count(28)
        expect(bars.nth(28).locator('.fan-zero')).to_be_visible()
        expect(chart.locator('.fan-retained')).to_contain_text('沿用 another 0')
        data = chart.locator('.fan-readout')
        expect(data).to_contain_text('实采 42 人')
        expect(data).to_contain_text('1/2 个账号有快照 · 沿用 1 个')
        bars.first.hover()
        expect(data).to_contain_text('无快照')
        expect(data).to_contain_text('0/2 个账号有快照')
        bars.nth(28).click()
        self.page.mouse.move(0,0)
        expect(data).to_contain_text('实采 0 人')
        chart.get_by_role('slider').press('ArrowRight')
        expect(data).to_contain_text('实采 42 人')
        button = chart.get_by_role('button',name='快照明细')
        button.click()
        history = self.page.locator('#fan-history')
        expect(history.locator('summary')).to_have_count(2)
        history.locator('summary').first.click()
        expect(history.locator('li').first).to_contain_text('fixture')
        self.page.keyboard.press('Escape')
        expect(button).to_be_focused()
        expect(chart.locator('[title], [role=tooltip]')).to_have_count(0)

    def test_series_controls_keep_actions_scoped_and_remember_selection(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots','1')")
        catalog = copy.deepcopy(CATALOG)
        def item(key, series, episode):
            return {**CATALOG['works'][0], 'id':key, 'title':'作品'+key, 'episode':episode, 'series':series}
        catalog['works'] = [item('ten','甲','10'),item('one','甲','01'),item('two','甲','2'),item('second','甲','02'),
                            item('eleven','甲','第十一期'),item('b','乙','01'),item('c','丙','01'),item('d','丁','01')]
        catalog['works'][0]['videoUpdatedAt'] = 10
        self.context.route('**/api/catalog', lambda route: route.fulfill(json=catalog))
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        hero = self.page.locator('.hero')
        def selected(key, series='甲'):
            expect(hero.locator('h1')).to_have_text('作品'+key)
            expect(hero.get_by_role('combobox',name='全部系列').locator(':scope > span').first).to_have_text(series+' - 作品'+key)
            expect(hero.locator('.hero-series-picker .hero-option')).to_be_hidden()
            expect(hero.locator('.hero-foot .btn-primary')).to_have_text('发布到 小红书')
            expect(hero.locator('.hero-foot [data-channel=xhs]')).to_have_attribute('data-enqueue-work', key)
            expect(hero.locator('[data-launch]')).to_have_count(0)
            for selector in ('[data-method=manual]', ':not([data-method])'):
                expect(hero.locator('.hero-foot [data-enqueue-work]' + selector)).to_have_attribute('data-enqueue-work', key)
            expect(hero.locator('.hero-foot [data-work][data-tab=creation]')).to_have_attribute('data-work', key)
        selected('ten')
        prev = hero.get_by_role('button',name='同系列上一件作品')
        prev.click()
        selected('two')
        prev.press('ArrowLeft')
        selected('second')
        series = hero.get_by_role('combobox', name='全部系列')
        series.click()
        expect(self.page.get_by_role('option')).to_have_count(4)
        self.page.get_by_role('option', name='乙 - 作品b').click()
        expect(series).to_be_focused()
        selected('b','乙')
        expect(hero.locator('.hero-pager')).to_have_count(0)
        series.click()
        self.page.get_by_role('option',name='甲 - 作品second').click()
        selected('second')
        prev.click()
        selected('one')
        prev.click()
        selected('eleven')
        prev.click()
        selected('ten')
        next_work = hero.get_by_role('button', name='同系列下一件作品')
        next_work.click()
        selected('eleven')
        next_work.click()
        selected('one')
        self.page.set_viewport_size({'width':390,'height':844})
        stage = hero.locator('.hero-body')
        stage.dispatch_event('touchstart',{'touches':[{'identifier':1,'clientX':260,'clientY':155}]})
        stage.dispatch_event('touchend',{'touches':[],'changedTouches':[{'identifier':1,'clientX':80,'clientY':156}]})
        selected('second')
        hero.get_by_role('combobox',name='全部系列').click()
        self.page.get_by_role('option',name='丁 - 作品d').click()
        selected('d','丁')
        self.assertTrue(hero.evaluate('c=>c.scrollWidth <= c.clientWidth+1'))
        self.assertEqual(self.posts, [])

    def test_focus_channels_share_labels_and_keep_each_action(self):
        catalog = copy.deepcopy(CATALOG)
        catalog['states'].update(published='已发布', booked='已预约（手动登记）')
        catalog['platforms'] += [
            {'id': 'xhs__image_set', 'name': '小红书 · 图文'},
            {'id': 'channels', 'name': '微信视频号'},
            {'id': 'wechat', 'name': '微信公众号'},
            {'id': 'wechat__image_set', 'name': '微信公众号 · 图文'},
        ]
        day = self.page.evaluate("new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'})")
        writes = []
        self.page.on('request', lambda r: writes.append(r.method) if r.method != 'GET' else None)
        current = dict(CATALOG['works'][0], title='刚刚做好的新作品', videoUpdatedAt=100, video={'href':'/asset/clip.mp4'}, channels={
            'xhs': {'status': 'published'}, 'channels': {'status': 'published'},
            'wechat': {'status': 'prepared'},
            'wechat__image_set': dict(status='prepared', contentType='image_set', title='测试图文',
                                      body='图文正文', materialKey='green', images=[dict(order=1, href='/asset/green')]),
            'xhs__image_set': {'status': 'booked', 'contentType': 'image_set', 'scheduledAt': day+'T23:59'},
        })
        schedule = [dict(CATALOG['works'][1], id='slot'+str(i), title='预约作品'+str(i), channels={
            'xhs': {'status': 'booked', 'scheduledAt': day+f'T{i:02}:15'}}) for i in range(15)]
        catalog['works'] = [current, *schedule]
        self.context.route('**/api/catalog', lambda route: route.fulfill(json=catalog))
        self.context.route('**/asset/**', lambda route: route.fulfill(status=204))
        self.context.route('**/api/creative-sessions?*', lambda route: route.fulfill(json={'items': [], 'preferences': {}}))
        self.page.set_viewport_size({'width': 2048, 'height': 1111})
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        hero = self.page.get_by_role('region', name='焦点作品')
        expect(hero.locator('h1')).to_have_text(current['title'])
        expect(hero.locator('.hero-foot .btn-primary')).to_have_text('选择平台发布')
        expect(hero.locator('.hero-channel-set')).to_have_count(3)
        expect(hero.locator('.hero-channel-set > span')).to_have_text(['已发布 2/5', '已备稿 2', '已预约（手动登记）'])
        expect(hero.locator('.pl')).to_have_count(5)
        for key, name in [('xhs', '小红书 · 视频'), ('channels', '视频号 · 视频'), ('wechat','公众号 · 视频'),
                          ('wechat__image_set','公众号 · 图文'), ('xhs__image_set','小红书 · 图文')]:
            link = hero.get_by_role('button', name=name)
            expect(link).to_have_attribute('data-channel', key)
            if key.startswith('wechat'):
                expect(link).to_have_attribute('data-enqueue-work', 'one')
                expect(link).to_have_attribute('data-method', 'manual')
            else:
                expect(link).to_have_attribute('data-work', 'one')
                self.assertIsNone(link.get_attribute('data-enqueue-work'))
        expect(hero.locator('[title],[role=tooltip],.tagz,.ctabs')).to_have_count(0)
        for key in ('wechat__image_set', 'wechat', 'xhs__image_set', 'xhs', 'channels'):
            button = hero.locator(f'.pl[data-channel="{key}"]')
            button.click()
            if key.startswith('wechat'):
                dialog = self.page.locator('#agent-enqueue-form')
                expect(dialog.locator('input[name=platforms]:checked')).to_have_value(key)
            else:
                dialog = self.page.locator('#detail')
                expect(dialog).to_be_visible()
            expect(dialog).to_have_attribute('data-work-id', current['id'])
            self.page.keyboard.press('Escape')
            expect(dialog).to_have_count(0)
            expect(button).to_be_focused()
        events = self.page.locator('.focus-event')
        expect(events).to_have_count(16)
        self.assertLess(hero.bounding_box()['height'], 405)
        days = self.page.locator('.focus-days')
        self.assertTrue(days.evaluate('e=>e.scrollHeight>e.clientHeight'))
        events.last.focus()
        expect(events.last).to_be_in_viewport()
        self.assertGreater(days.evaluate('e=>e.scrollTop'), 0)
        for w in (390, 360):
            self.page.set_viewport_size({'width':w, 'height':800})
            self.page.evaluate('window.scrollTo(0,0)')
            expect(hero).to_be_in_viewport()
            self.assertLess(hero.bounding_box()['y'] + hero.bounding_box()['height'], 800)
            self.assertTrue(hero.evaluate('e=>e.scrollWidth<=e.clientWidth+1'))
            self.assertTrue(days.evaluate('e=>e.scrollHeight<=e.clientHeight+1'))
        hero.get_by_role('button', name='同系列下一件作品').click()
        expect(hero.locator('.hero-foot .btn-primary')).to_have_text('继续创作')
        expect(hero.get_by_role('button', name='分发到更多平台')).to_be_visible()
        create = hero.get_by_role('button', name='继续创作')
        selected = create.get_attribute('data-work')
        self.assertEqual(selected, 'slot0')
        with self.page.expect_request('**/api/creative-sessions?workId=' + selected):
            create.click()
        detail = self.page.locator('#detail')
        expect(detail).to_have_attribute('data-work-id', selected)
        expect(detail.locator('#detail-title')).to_have_text('预约作品0')
        expect(detail.get_by_role('button', name='AI 创作', exact=True)).to_have_attribute('aria-expanded', 'true')
        expect(detail.locator('#work-sessions')).to_contain_text('暂无关联会话')
        self.page.keyboard.press('Escape')
        expect(detail).to_have_count(0)
        expect(create).to_be_focused()
        self.assertEqual(self.posts, [])
        self.assertEqual(writes, [])

    def test_overview_shows_accounts_inside_platform_cards_and_navigates(self):
        day = self.page.evaluate("new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'})")
        catalog = {
            'platforms': [PLATFORM, {'id': 'douyin', 'name': '抖音'}, {'id': 'kuaishou', 'name': '快手'}],
            'states': {'published': '已发布', 'prepared': '已备稿'},
            'works': [
                {'id': 'w1', 'title': '测试作品1', 'series': '测试系列',
                 'channels': {'xhs': {'status': 'published', 'account': '小红书测试号', 'publishedAt': day + ' 09:00'}}},
                {'id': 'w2', 'title': '测试作品2', 'series': '测试系列',
                 'channels': {'douyin': {'status': 'published', 'account': '抖音测试号', 'publishedAt': day + ' 10:00'}}},
                {'id': 'w3', 'title': '测试作品3', 'series': '测试系列',
                 'channels': {'kuaishou': {'status': 'prepared'}}},
            ],
            'snapshots': [
                {'workId': 'w1', 'platform': 'xhs', 'account': '小红书测试号', 'capturedAt': day + ' 11:00', 'metrics': {'观看数': 320}},
            ],
            'followerSnapshots': [
                {'platform': 'xhs', 'account': '小红书测试号', 'date': day, 'total': 25, 'capturedAt': day + 'T11:00:00+08:00', 'source': '后台'},
                {'platform': 'douyin', 'account': '抖音测试号', 'date': day, 'total': 0, 'capturedAt': day + 'T11:00:00+08:00', 'source': '后台'},
            ],
        }
        self.context.route('**/api/catalog', lambda route: route.fulfill(json=catalog))
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#archive?view=analytics')
        summary = self.page.get_by_role('region', name='账号概况')
        expect(summary.locator('.insight-stats dd')).to_have_text(['2', '2', '2'])
        expect(summary.get_by_role('img', name='已发渠道快照覆盖率 50%')).to_be_visible()
        expect(summary).to_contain_text('1 / 2 个已发渠道有快照')
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        grid = self.page.get_by_role('region', name='各平台与账号')
        xhs = grid.locator('[data-platform="xhs"]')
        expect(xhs).to_contain_text('小红书测试号')
        expect(xhs.locator('.pac-num')).to_contain_text('25')
        expect(xhs.locator('.pac-foot')).to_contain_text('已发 1')
        douyin = grid.locator('[data-platform="douyin"]')
        expect(douyin.locator('.pac-account')).to_have_text('抖音测试号')
        expect(douyin.locator('.pac-num')).to_have_text('0粉丝')
        kuaishou = grid.locator('[data-platform="kuaishou"]')
        expect(kuaishou).not_to_be_visible()
        xhs.locator('.pac-name').click()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#analytics?view=performance')
        expect(self.page.locator('[data-review-plat="xhs"]')).to_have_attribute('aria-pressed', 'true')
        expect(self.page.locator('#results')).to_be_visible()
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        grid.locator('[data-platform="douyin"] .work-more').click()
        self.page.get_by_role('menuitem', name='发布计划').click()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#distribution')
        expect(self.page.locator('#results .distribution-card')).to_have_count(0)
        self.page.get_by_role('button', name='已归档 (1)', exact=True).click()
        expect(self.page.locator('#results .distribution-card')).to_have_count(1)
        expect(self.page.locator('#results')).to_contain_text('测试作品2')

    def test_accounts_dialog_adds_and_merges_accounts(self):
        self.accounts = [
            {'platform': 'xhs', 'account': '示例创作者', 'canonical': '示例创作者', 'sources': ['粉丝快照'], 'registered': True},
            {'platform': 'xhs', 'account': '示例', 'canonical': '示例', 'sources': ['作品回执'], 'registered': False},
        ]
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        self.page.locator('button[aria-label="设置"]').click()
        self.page.get_by_role('menuitem', name='账号管理').click()
        dialog = self.page.get_by_role('dialog')
        expect(dialog).to_have_attribute('id', 'accounts')
        expect(dialog.locator('.accounts-group')).to_have_count(2)
        name = dialog.get_by_role('textbox', name='目标账号名称', exact=True)
        expect(name).to_be_hidden()
        dialog.get_by_role('button', name='新增账号', exact=True).click()
        name.fill('示例讲师')
        dialog.get_by_role('button', name='添加账号').click()
        expect(dialog.locator('.accounts-group')).to_have_count(3)
        self.assertEqual(self.account_posts[-1], {'action': 'add', 'platform': 'xhs', 'account': '示例讲师'})
        dialog.get_by_role('button', name='合并名称', exact=True).click()
        dialog.get_by_role('checkbox', name='示例创作者', exact=True).check()
        dialog.get_by_role('checkbox', name='示例', exact=True).check()
        dialog.get_by_role('button', name='合并所选').click()
        expect(dialog.locator('.accounts-group')).to_have_count(2)
        self.assertEqual(self.account_posts[-1]['action'], 'merge')
        self.assertEqual(self.account_posts[-1]['platform'], 'xhs')
        self.assertEqual(self.account_posts[-1]['aliases'], ['示例创作者', '示例'])
        dialog.get_by_role('button', name='关闭账号管理').click()
        expect(dialog).to_have_count(0)

    def test_legacy_bare_event_uses_successful_click(self):
        # 1.1.0 owns the document capture listener, disables the button and replies asynchronously.
        self.page.add_init_script('''document.addEventListener('click', e => {
          const button = e.target.closest('button[data-launch]'); if (!button) return;
          e.preventDefault(); button.disabled = true;
          window.finishLaunch = ok => {
            if (ok) document.dispatchEvent(new Event('desk:publish-opened'));
            document.dispatchEvent(new CustomEvent('desk:publish-feedback', {detail: ok ? '已打开' : '打开失败'}));
            button.disabled = false;
          };
        }, true)''')
        button = self.desk()
        button.click()
        self.page.evaluate('finishLaunch(false)')
        expect(self.page.locator('#agent-enqueue-error')).to_contain_text('打开失败')
        self.assertEqual(self.posts, [])
        button.click()
        self.page.keyboard.press('Escape')
        self.page.locator('button[data-enqueue-work="two"][data-method=manual]').last.click()
        self.page.locator('button[data-launch="two"]').click()
        self.assertEqual(self.posts, [])
        with self.page.expect_response(lambda r: '/api/publish-watch' in r.url and r.request.method == 'POST'):
            self.page.evaluate('finishLaunch(true)')
        expect(self.page.locator('.toast, [role=tooltip]:not(.channel-popover)')).to_have_count(0)
        self.assertEqual(self.posts, [TARGET])
        self.page.evaluate('''document.dispatchEvent(new CustomEvent('desk:publish-opened', {
          detail: {workId:'one', platform:'xhs', watch:{watching:true}}}))''')
        self.assertEqual(self.posts, [TARGET])

    def test_scheduled_launch_blocks_legacy_extension_and_video_fallback(self):
        requests = []
        self.page.on('request', lambda req: requests.append(urlsplit(req.url).path))
        self.page.add_init_script('''window.legacyClicks = 0;
          document.addEventListener('click', e => {
            if (e.target.closest('[data-launch]')) { legacyClicks++; e.preventDefault() }
          }, true)''')
        button = self.desk()
        self.page.get_by_role('button', name='定时发布').click()
        self.page.get_by_label('统一时间').fill('20:35')
        scheduled = button.get_attribute('data-schedule')
        requests.clear()
        button.click()
        help_dialog = self.page.locator('#publish-help')
        expect(help_dialog.get_by_role('alert')).to_contain_text('1.4.2')
        expect(help_dialog.locator('#publish-link')).to_have_count(0)
        self.assertEqual(self.page.evaluate('legacyClicks'), 0)
        self.assertNotIn('/api/publish', requests)
        help_dialog.press('Escape')
        expect(button).to_have_attribute('data-schedule', scheduled)
        self.assertEqual(self.posts, [])

    def test_help_requires_successful_open_and_reports_failure(self):
        self.desk().click()
        launch = self.page.locator('#publish-link')
        expect(launch).to_be_visible()
        self.assertEqual(self.posts, [])
        self.page.evaluate('window.originalOpen = window.open; window.open = () => null')
        launch.click()
        expect(self.page.locator('#publish-message')).to_contain_text('阻止')
        self.assertEqual(self.posts, [])
        self.page.evaluate('window.open = window.originalOpen')
        self.http_status, self.reply = 503, {'error': '测试服务离线'}
        with self.context.expect_page() as opened:
            launch.click()
        opened.value.wait_for_url(PLATFORM['upload'])
        self.assertIsNone(opened.value.evaluate('window.opener'))
        expect(self.page.locator('#publish-message')).to_contain_text('无法确认后台核对已登记')
        self.assertEqual(self.posts, [TARGET])

    def panel(self, selection):
        self.context.route('http://localhost:18919/ext/*', lambda route: route.fulfill(
            path=EXT / route.request.url.rsplit('/', 1)[1],
            content_type='text/javascript' if route.request.url.endswith('.mjs') else None,
            headers={'Content-Security-Policy': "script-src 'self'; object-src 'self'; connect-src 'self';"}))
        self.page.add_init_script('''
          const seed = SELECTION;
          if (!sessionStorage.getItem('publish:5')) sessionStorage.setItem('publish:5', JSON.stringify(seed));
          const storage = {
            async get(k) { return {[k]: JSON.parse(sessionStorage.getItem(k))}; },
            async set(items) { for (const [k,v] of Object.entries(items)) sessionStorage.setItem(k,JSON.stringify(v)); }
          };
          window.choose = async selection => {
            await storage.set({'publish:5': selection});
            window.changed({'publish:5': {newValue: selection}}, 'session');
          };
          window.calls = [];
          window.chrome = {windows:{getCurrent:async()=>({id:5})}, permissions:{contains:async()=>true},
            tabs:{get:async id=>({id,status:'complete'}),update:async()=>{throw Error('unexpected tab activation')}},
            storage:{local:{get:async()=>({})}, session:storage, onChanged:{addListener:fn=>window.changed=fn}},
            scripting:{executeScript:async ({target,func})=>{
              calls.push([target.tabId,func.name]);
              return [{result:func.name==='inspectCreatorPage'?{onOrigin:true,hasVideoSelected:true}:{ok:true,titleFilled:true}}];
            }}};
        '''.replace('SELECTION', json.dumps(selection)))
        self.page.goto('http://localhost:18919/ext/panel.html')
        expect(self.page.locator('#draft')).to_be_visible()

    def assert_panel_account_options(self, labels):
        expect(self.page.get_by_role('option')).to_have_count(len(labels))
        for label in labels:
            expect(self.page.get_by_role('option', name=label, exact=True)).to_be_visible()

    def choose_panel_account(self, name):
        trigger = self.page.get_by_role('combobox', name='发布账号', exact=True)
        trigger.click()
        self.page.get_by_role('option', name=name, exact=True).click()
        expect(trigger).to_be_focused()

    def test_fresh_initial_read_same_work_new_tab_and_reopen(self):
        selection = {**TARGET, 'origin': 'http://localhost:18919', 'tabId': 17, 'watch': WATCH, 'freshTab': True}
        self.panel(selection)
        expect(self.page.locator('#feedback')).to_contain_text('已有素材或文案')
        self.assertEqual(self.page.evaluate('calls'), [[17, 'inspectCreatorPage']])
        self.page.evaluate('choose', {**selection, 'tabId': 18})
        expect(self.page.locator('#draft')).to_be_visible()
        expect(self.page.locator('#feedback')).to_contain_text('已有素材或文案')
        self.assertIn([18, 'inspectCreatorPage'], self.page.evaluate('calls'))
        self.page.evaluate('choose', {**selection, 'tabId': 18, 'freshTab': False})
        self.assertEqual(self.page.evaluate('calls.length'), 2)
        # Cold restart with the original fresh flag still present: its one claim was consumed.
        self.page.evaluate('choose', {**selection, 'tabId': 18})
        self.page.reload()
        expect(self.page.locator('#watch-feedback')).to_contain_text(WATCH['message'])
        self.assertEqual(self.page.evaluate('calls.length'), 0)
        self.assertEqual(self.posts, [])

    def test_old_extension_refusal_does_not_raise_global_alert(self):
        self.desk().wait_for()
        def opened(message):
            self.page.evaluate("""message => document.dispatchEvent(new CustomEvent('desk:publish-opened', {
              detail:{workId:'one', platform:'xhs',watch:{watching:false,message}}}))""",message)
        opened('无法确认后台核对已登记。发布 Bot已停止，请先启动。')
        expect(self.page.locator('[data-launch=one]')).to_have_count(0)
        expect(self.page.get_by_role('alert').filter(has_text='无法确认后台核对已登记')).to_have_count(0)
        opened('无法确认后台核对已登记。网络错误')
        expect(self.page.get_by_role('alert').filter(has_text='无法确认后台核对已登记')).to_contain_text('网络错误')
        self.assertEqual(self.posts, [])

    def test_stopped_bot_skips_legacy_watch_and_stale_refusal(self):
        self.draft['watchEnabled'] = False
        selection = {**TARGET, 'origin': 'http://localhost:18919', 'tabId': 19}
        self.panel(selection)
        expect(self.page.locator('#receipt-heading')).to_have_text('平台结果')
        self.page.evaluate('choose', {**selection, 'watch': {'watching': False, 'message': '无法确认后台核对已登记。发布 Bot已停止，请先启动。'}})
        expect(self.page.locator('#watch-feedback')).to_be_hidden()
        self.page.get_by_text('手动登记', exact=True).click()
        expect(self.page.locator('#receipt-form')).to_be_visible()
        self.assertEqual(self.posts, [])

    def test_legacy_panel_resume_keeps_edits_and_does_not_recreate(self):
        self.accounts = [dict(platform='xhs', account='手填账号', canonical='手填账号')]
        selection = {**TARGET, 'origin': 'http://localhost:18919', 'tabId': 19}
        self.reply = {**WATCH, 'watching': False, 'message': '已有活动任务，尚未启动核对。'}
        self.panel(selection)
        status = self.page.locator('#watch-feedback')
        expect(status).to_contain_text('尚未启动核对')
        expect(status).to_have_class('error')
        self.page.get_by_text('手动登记', exact=True).click()
        account = self.page.locator('[name=account]')
        self.choose_panel_account('手填账号')
        self.page.evaluate('choose', selection)
        expect(account).to_have_value('手填账号')
        self.page.reload()
        expect(status).to_contain_text('尚未启动核对')
        self.page.clock.install()
        self.page.clock.fast_forward(600_000)
        self.assertEqual(self.posts, [TARGET])
        self.assertEqual(self.page.evaluate('calls.length'), 0)

    def test_result_prefill_reread_and_explicit_save(self):
        self.accounts = [dict(platform='xhs', account='测试账号', canonical='测试账号')]
        self.draft['work']['series']='测试系列'
        self.page.set_viewport_size(dict(width=390,height=920))
        self.panel({**TARGET,'origin':'http://localhost:18919','windowId':5,'tabId':25,'watch':WATCH,'startedAt':1796968800000})
        self.page.evaluate("""() => {
          chrome.permissions.request=async()=>true
          chrome.tabs.query=async()=>[{id:25,url:'https://publish.invalid/new/note-manager'}]
          chrome.scripting.executeScript=async({func})=>{
            calls.push(func.name)
            if(func.name!=='readPlatformResult') throw Error('unexpected script')
            return [{result:{account:'测试账号',status:'published',submittedAt:'2026-12-11T18:00',url:'https://www.xiaohongshu.com/explore/0123456789abcdef01234567',platformWorkId:'0123456789abcdef01234567'}}]
          }
        }""")
        read=self.page.locator('#read-result')
        read.click()
        expect(self.page.locator('input[name=reportedWorkId]')).to_have_value('0123456789abcdef01234567')
        expect(self.page.locator('[name=submittedAt]')).to_have_value('2026-12-11T18:00')
        expect(self.page.locator('input[name=account]')).to_have_value('测试账号')
        self.assertEqual(self.receipt_posts,[])
        self.assertEqual(self.page.evaluate('document.documentElement.scrollWidth <= innerWidth'),True)
        if os.getenv('RECEIPT_SHOTS'):
            self.page.locator('#receipt').screenshot(path=os.path.join(os.environ['RECEIPT_SHOTS'],'receipt.png'))
        self.page.locator('[name=submittedAt]').fill('2026-12-11T18:01')
        read.click()
        expect(self.page.locator('#read-feedback')).to_contain_text('保留手填')
        expect(self.page.locator('[name=submittedAt]')).to_have_value('2026-12-11T18:01')
        self.assertEqual(self.receipt_posts,[])
        self.page.get_by_role('button', name='保存回执',exact=True).click()
        self.assertEqual(len(self.receipt_posts),1)
        self.assertEqual(self.receipt_posts[0]['submittedAt'],'2026-12-11T18:01')
        self.assertNotIn('verified',self.receipt_posts[0])

    def test_supplement_never_uploads_or_persists_declaration(self):
        self.accounts=[dict(platform='xhs',account='测试账号',canonical='测试账号')]
        self.draft['work']['series']='测试系列'
        self.draft['channel']['account']='测试账号'
        self.page.set_viewport_size(dict(width=390,height=920))
        self.panel({**TARGET,'origin':'http://localhost:18919','windowId':5,'tabId':25,'watch':WATCH})
        self.page.evaluate("""() => {
          chrome.permissions.request=async()=>true
          chrome.tabs.query=async()=>[{id:25,url:'https://publish.invalid/create'}]
          chrome.storage.local.set=async value=>{window.saved=value}
          chrome.scripting.executeScript=async({func,args})=>{
            calls.push(func.name)
            if(func.name!=='fillExtraFields'||args[0].fields.collection!=='知识合集')throw Error('wrong action')
            return [{result:[{key:'collection',state:'done',text:'已补填并回读'}]}]
          }
        }""")
        self.page.locator('#preferences summary').click()
        expect(self.page.locator('#scope')).to_contain_text('测试账号')
        for field,value in [('collection','知识合集'),('category','科技'),('visibility','公开'),('shortTitle','测试'),('declaration','含有AI生成内容')]:
            self.page.locator(f'[name={field}]').fill(value)
        self.page.locator('#remember').click()
        self.assertEqual(self.page.evaluate('Object.values(saved)[0]'),dict(collection='知识合集',category='科技',visibility='公开'))
        if os.getenv('RECEIPT_SHOTS'):
            self.page.locator('#preferences').screenshot(path=os.path.join(os.environ['RECEIPT_SHOTS'],'settings.png'))
        self.page.locator('#extra-only').click()
        expect(self.page.locator('[data-step=extra]')).to_contain_text('合集 已补填并回读')
        self.assertEqual(self.page.evaluate('calls'),['fillExtraFields'])
        self.assertEqual(self.posts+self.receipt_posts,[])

    def test_panel_manual_receipt_selects_only_accounts_of_its_platform(self):
        self.accounts = [dict(platform='xhs', account='旧账号名', canonical='小红书甲'),
                         dict(platform='xhs', account='小红书甲', canonical='小红书甲'),
                         dict(platform='xhs', account='小红书乙', canonical='小红书乙'),
                         dict(platform='douyin', account='抖音账号', canonical='抖音账号')]
        self.draft['channel']['account'] = '旧账号名'
        self.panel({**TARGET, 'origin': 'http://localhost:18919', 'tabId': 25, 'watch': WATCH})
        self.page.get_by_text('手动登记', exact=True).click()
        account = self.page.locator('input[name=account]')
        trigger = self.page.get_by_role('combobox', name='发布账号', exact=True)
        expect(account).to_have_value('小红书甲')
        trigger.click()
        self.assert_panel_account_options(['未选择账号', '小红书甲', '小红书乙'])
        self.assertEqual(self.page.locator('input[name=account]:not([type=hidden])').count(), 0)
        self.page.get_by_role('option', name='小红书乙', exact=True).click()
        self.page.locator('[name=status]').select_option('published')
        self.page.locator('[name=submittedAt]').fill('2026-12-11T18:00')
        self.page.locator('[name=url]').fill('https://www.xiaohongshu.com/explore/fixture')
        self.page.get_by_role('button', name='刷新账号', exact=True).click()
        expect(trigger).to_be_enabled()
        expect(account).to_have_value('小红书乙')
        expect(self.page.locator('[name=submittedAt]')).to_have_value('2026-12-11T18:00')
        self.page.get_by_role('button', name='保存回执', exact=True).click()
        self.assertEqual(self.receipt_posts, [dict(status='published', submittedAt='2026-12-11T18:00',
                                                  url='https://www.xiaohongshu.com/explore/fixture',
                                                  account='小红书乙', workId='one', platform='xhs')])

    def test_late_account_response_cannot_overwrite_another_platform(self):
        waiting = []
        self.context.route('**/api/accounts', lambda route: waiting.append(route))
        first = {**TARGET, 'origin': 'http://localhost:18919', 'tabId': 28, 'watch': WATCH}
        self.panel(first)
        expect(self.page.get_by_role('combobox', name='发布账号', exact=True, include_hidden=True)).to_be_disabled()
        self.draft = {**self.draft, 'platform': {**PLATFORM, 'id': 'douyin', 'name': '抖音'}, 'channel': {'status': 'prepared'}}
        with self.page.expect_request('**/api/accounts'):
            self.page.evaluate('choose', {**first, 'platform': 'douyin', 'tabId': 29})
        expect(self.page.locator('#platform')).to_have_text('抖音')
        self.assertEqual(len(waiting), 2)
        waiting[1].fulfill(json={'accounts': [dict(platform='douyin', account='抖音账号', canonical='抖音账号')]})
        select = self.page.get_by_role('combobox', name='发布账号', exact=True)
        self.page.get_by_text('手动登记', exact=True).click()
        expect(select).to_be_enabled()
        select.click()
        self.assert_panel_account_options(['未选择账号', '抖音账号'])
        waiting[0].fulfill(json={'accounts': [dict(platform='xhs', account='过期的小红书账号', canonical='过期的小红书账号')]})
        self.assert_panel_account_options(['未选择账号', '抖音账号'])

    def test_panel_account_uses_system_select_keyboard_behavior(self):
        self.accounts = [dict(platform='xhs', account='小红书甲', canonical='小红书甲'),
                         dict(platform='xhs', account='小红书乙', canonical='小红书乙')]
        self.panel({**TARGET, 'origin': 'http://localhost:18919', 'tabId': 31, 'watch': WATCH})
        self.page.get_by_text('手动登记', exact=True).click()
        trigger = self.page.get_by_role('combobox', name='发布账号', exact=True)
        expect(trigger).to_be_enabled()
        trigger.focus()
        trigger.press('Space')
        option = self.page.get_by_role('option', name='未选择账号', exact=True)
        expect(option).to_be_focused()
        option.press('ArrowDown')
        chosen = self.page.get_by_role('option', name='小红书甲', exact=True)
        expect(chosen).to_be_focused()
        chosen.press('Enter')
        expect(trigger).to_be_focused()
        expect(self.page.locator('input[name=account]')).to_have_value('小红书甲')
        trigger.press('Enter')
        chosen.press('Escape')
        expect(trigger).to_be_focused()
        self.assertEqual(self.receipt_posts, [])

    def test_account_read_failure_can_retry_without_losing_receipt_fields(self):
        failing = [True]
        def accounts(route):
            if failing[0]:
                route.fulfill(status=503, json={'error': '账号读取暂时失败'})
            else:
                route.fulfill(json={'accounts': [dict(platform='xhs', account='恢复后的账号', canonical='恢复后的账号')]})
        self.context.route('**/api/accounts', accounts)
        self.panel({**TARGET, 'origin': 'http://localhost:18919', 'tabId': 30, 'watch': WATCH})
        self.page.get_by_text('手动登记', exact=True).click()
        expect(self.page.locator('#receipt-account-feedback')).to_contain_text('账号读取暂时失败')
        self.page.locator('[name=submittedAt]').fill('2026-12-11T18:00')
        expect(self.page.get_by_role('button', name='保存回执', exact=True)).to_be_disabled()
        failing[0] = False
        self.page.get_by_role('button', name='刷新账号', exact=True).click()
        account = self.page.get_by_role('combobox', name='发布账号', exact=True)
        expect(account).to_be_enabled()
        self.choose_panel_account('恢复后的账号')
        expect(self.page.get_by_role('button', name='保存回执', exact=True)).to_be_enabled()
        expect(self.page.locator('[name=submittedAt]')).to_have_value('2026-12-11T18:00')

    def test_panel_with_no_account_blocks_manual_receipt_save(self):
        self.panel({**TARGET, 'origin': 'http://localhost:18919', 'tabId': 26, 'watch': WATCH})
        self.page.get_by_text('手动登记', exact=True).click()
        expect(self.page.get_by_role('combobox', name='发布账号', exact=True)).to_be_disabled()
        expect(self.page.get_by_role('button', name='保存回执', exact=True)).to_be_disabled()
        expect(self.page.locator('#receipt-account-feedback')).to_contain_text('当前平台没有可选账号')
        self.assertEqual(self.receipt_posts, [])

    def test_cancelled_watch_is_not_recreated_on_panel_reopen(self):
        self.panel({**TARGET, 'origin': 'http://localhost:18919', 'tabId': 21})
        status = self.page.locator('#watch-feedback')
        expect(status).to_contain_text(WATCH['message'])
        # Simulate cancellation outside the panel. Another POST would create a new task.
        self.reply = {**WATCH, 'taskId': 'unexpected-replacement'}
        self.page.reload()
        expect(status).to_contain_text('上次登记')
        self.page.clock.install()
        self.page.clock.fast_forward(600_000)
        self.assertEqual(self.posts, [TARGET])
        self.assertEqual(self.page.evaluate('calls.length'), 0)

    def test_published_legacy_selection(self):
        self.draft.update(channel={'status': 'published'}, blocked='已有发布记录。')
        self.panel({**TARGET, 'origin': 'http://localhost:18919', 'tabId': 20})
        expect(self.page.locator('#receipt')).to_be_hidden()
        self.assertEqual(self.posts, [])
        self.assertEqual(self.page.evaluate('calls.length'), 0)


if __name__ == '__main__':
    unittest.main()
