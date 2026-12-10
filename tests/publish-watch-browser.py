"""Run with DESK_TEST_URL pointing to an isolated Next frontend and Python Playwright installed.
All API responses, Chrome extension APIs and platform navigation are local test doubles.
"""
import json
import os
import unittest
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
        self.accounts = []
        self.reply = WATCH
        self.http_status = 200
        self.draft = DRAFT.copy()
        self.context.route('**/api/**', self.api)
        self.context.route('https://publish.invalid/**', lambda route: route.fulfill(body='test platform'))

    def api(self, route):
        path = route.request.url.split('/api/')[1].split('?')[0]
        if path == 'publish-watch':
            self.assertEqual(route.request.method, 'POST')
            self.posts.append(route.request.post_data_json)
            route.fulfill(status=self.http_status, json=self.reply)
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
        return self.page.locator('button[data-launch="one"][data-channel="xhs"]').last

    def test_follower_chart_has_no_date_picker_or_interaction_hint(self):
        day = self.page.evaluate("new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'})")
        sample = dict(platform='xhs', account='fixture', date=day, total=42,
                      capturedAt=day + 'T12:00:00+08:00', source='fixture')
        self.context.route('**/api/catalog', lambda route: route.fulfill(json={**CATALOG, 'followerSnapshots': [sample]}))
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        chart = self.page.locator('.fan-trend')
        bars = chart.locator('.fan-bars > span')
        expect(bars).to_have_count(30)
        before = chart.inner_text()
        self.assertNotIn('查看日期', before)
        self.assertNotIn('缺记录', before)
        bars.last.hover()
        bars.last.click()
        self.assertEqual(chart.inner_text(), before)
        expect(chart.locator('button, select, [tabindex], [title], [role=tooltip], .fan-data')).to_have_count(0)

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
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        summary = self.page.get_by_role('region', name='账号概况')
        expect(summary).to_contain_text('2 个账号 · 2 个平台')
        expect(summary).to_contain_text('1 / 2 个已发渠道有快照')
        grid = self.page.get_by_role('region', name='各平台与账号')
        xhs = grid.locator('[data-platform="xhs"]')
        expect(xhs).to_contain_text('小红书测试号')
        expect(xhs.locator('.pac-num')).to_contain_text('25')
        expect(xhs.locator('.pac-foot')).to_contain_text('已发 1')
        douyin = grid.locator('[data-platform="douyin"]')
        expect(douyin.locator('.pac-account')).to_have_text('抖音测试号')
        expect(douyin.locator('.pac-num')).to_contain_text('0')
        kuaishou = grid.locator('[data-platform="kuaishou"]')
        expect(kuaishou.locator('.pac-account')).to_have_text('未登记')
        expect(kuaishou.locator('.pac-pending')).to_have_text('待发 1')
        xhs.get_by_role('button', name='复盘').click()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#review')
        expect(self.page.locator('[data-review-plat="xhs"]')).to_have_attribute('aria-pressed', 'true')
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        grid.locator('[data-platform="douyin"]').get_by_role('button', name='作品').click()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#distribution')
        expect(self.page.locator('#results tbody tr')).to_have_count(1)
        expect(self.page.locator('#results')).to_contain_text('测试作品2')

    def test_accounts_dialog_adds_and_merges_accounts(self):
        self.accounts = [
            {'platform': 'xhs', 'account': '示例创作者', 'canonical': '示例创作者', 'sources': ['粉丝快照'], 'registered': True},
            {'platform': 'xhs', 'account': '示例', 'canonical': '示例', 'sources': ['作品回执'], 'registered': False},
        ]
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        self.page.get_by_role('button', name='管理小红书账号').click()
        dialog = self.page.get_by_role('dialog')
        expect(dialog).to_have_attribute('id', 'accounts')
        expect(dialog.locator('.accounts-group')).to_have_count(2)
        dialog.get_by_role('textbox', name='账号名称').fill('示例讲师')
        dialog.get_by_role('button', name='添加账号').click()
        self.assertEqual(self.account_posts[-1], {'action': 'add', 'platform': 'xhs', 'account': '示例讲师'})
        expect(dialog.locator('.accounts-group')).to_have_count(3)
        dialog.locator('.account-choice input[type=checkbox]').nth(0).check()
        dialog.locator('.account-choice input[type=checkbox]').nth(1).check()
        dialog.get_by_role('button', name='合并所选').click()
        self.assertEqual(self.account_posts[-1]['action'], 'merge')
        self.assertEqual(self.account_posts[-1]['platform'], 'xhs')
        self.assertEqual(len(self.account_posts[-1]['aliases']), 2)
        expect(dialog.locator('.accounts-group')).to_have_count(2)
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
        self.assertEqual(self.posts, [])
        button.click()
        self.page.locator('button[data-launch="two"]').last.click()
        self.assertEqual(self.posts, [])
        with self.page.expect_response(lambda r: '/api/publish-watch' in r.url and r.request.method == 'POST'):
            self.page.evaluate('finishLaunch(true)')
        expect(self.page.locator('.toast, [role=tooltip]')).to_have_count(0)
        self.assertEqual(self.posts, [TARGET])
        self.page.evaluate('''document.dispatchEvent(new CustomEvent('desk:publish-opened', {
          detail: {workId:'one', platform:'xhs', watch:{watching:true}}}))''')
        self.assertEqual(self.posts, [TARGET])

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
            path=EXT / route.request.url.rsplit('/', 1)[1]))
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

    def test_fresh_initial_read_same_work_new_tab_and_reopen(self):
        selection = {**TARGET, 'origin': 'http://localhost:18919', 'tabId': 17, 'watch': WATCH, 'freshTab': True}
        self.panel(selection)
        expect(self.page.locator('#upload')).to_have_text('成片已传')
        expect(self.page.locator('#upload')).to_be_disabled()
        self.assertEqual(self.page.evaluate('calls'), [[17, 'inspectCreatorPage'], [17, 'fillCreatorPage']])
        self.page.evaluate('choose', {**selection, 'tabId': 18})
        self.page.wait_for_function("calls.some(([tab, fn]) => tab === 18 && fn === 'fillCreatorPage')")
        expect(self.page.locator('#upload')).to_be_disabled()
        self.page.evaluate('choose', {**selection, 'tabId': 18, 'freshTab': False})
        self.assertEqual(self.page.evaluate('calls.length'), 4)
        # Cold restart with the original fresh flag still present: its one claim was consumed.
        self.page.evaluate('choose', {**selection, 'tabId': 18})
        self.page.reload()
        expect(self.page.locator('#watch-feedback')).to_contain_text(WATCH['message'])
        self.assertEqual(self.page.evaluate('calls.length'), 0)
        self.assertEqual(self.posts, [])

    def test_legacy_panel_resume_keeps_edits_and_does_not_recreate(self):
        selection = {**TARGET, 'origin': 'http://localhost:18919', 'tabId': 19}
        self.reply = {**WATCH, 'watching': False, 'message': '已有活动任务，尚未启动核对。'}
        self.panel(selection)
        status = self.page.locator('#watch-feedback')
        expect(status).to_contain_text('尚未启动核对')
        expect(status).to_have_class('error')
        self.page.get_by_text('手动补录（可选）').click()
        account = self.page.locator('[name=account]')
        account.fill('手填账号')
        self.page.evaluate('choose', selection)
        expect(account).to_have_value('手填账号')
        self.page.reload()
        expect(status).to_contain_text('尚未启动核对')
        self.page.clock.install()
        self.page.clock.fast_forward(600_000)
        self.assertEqual(self.posts, [TARGET])
        self.assertEqual(self.page.evaluate('calls.length'), 0)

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
