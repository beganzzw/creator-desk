"""DESK_TEST_URL must point to an isolated local preview. All APIs are mocked."""
import os
import unittest
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import expect, sync_playwright


class CreativeDraftsBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = os.environ['DESK_TEST_URL'].rstrip('/')
        url = urlsplit(cls.base)
        if url.hostname not in ('localhost', '127.0.0.1', '::1') or not url.port or url.port == 8789:
            raise ValueError('Use an isolated local preview')
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        context = self.browser.new_context(service_workers='block')
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.reads, self.posts, self.errors = [], [], []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.page.add_init_script('window.EventSource = class { close() {} }')
        self.conflict = False
        self.items = [dict(id=f'v{v}', workId='one', kind='copy', platform='xhs', version=v,
                           title='首段', content=f'开头\n第{v}稿\n结尾', author='文案 Bot',
                           createdAt='2026-01-01T00:00:00Z', adopted=v == 1, adoptedId='v1', revision=7)
                      for v in (2, 1)]
        for kind in ('material', 'plan', 'review', 'script'):
            self.items.append(dict(self.items[1], id=kind, kind=kind, platform='', adopted=False,
                                   adoptedId=None, content=f'{kind} 原文'))
        self.items[2]['materials'] = [dict(platform='xhs', materialKey='照片组', assets=[dict(role='cover', label='窗外.jpg')])]
        self.items[3]['plans'] = [dict(platform='xhs', action='publish', scheduledAt='2026-01-02T12:00:00Z'),
                                  dict(platform='douyin', action='skip')]
        context.route('**/api/**', self.api)
        self.page.goto(self.base + '/#archive?work=one&tab=info')
        self.detail = self.page.get_by_role('dialog', name='作品甲', exact=True)
        expect(self.detail).to_be_visible()
        self.assertEqual(self.reads, [])

    def api(self, route):
        req = route.request
        url = urlsplit(req.url)
        path = url.path
        if req.method != 'GET':
            self.posts.append((req.method, path, url.query, req.headers.get('x-desk-decision'), req.post_data_json))
        if path == '/api/creative-drafts' and url.query == 'summary=1':
            return route.fulfill(json=dict(items=[dict(self.items[0],adoptedVersion=1), self.items[-1]]))
        if path == '/api/creative-drafts':
            if req.method == 'GET':
                self.reads.append(parse_qs(url.query))
            elif self.conflict:
                self.items[0]['content'] = '冲突后的原文'
                self.items[0]['revision'] = 10
                return route.fulfill(status=409, json=dict(error='版本已变更'))
            else:
                body = req.post_data_json
                chosen = body['id'] if body['action'] == 'adopt' else None
                for item in self.items[:2]:
                    item.update(adopted=item['id'] == chosen, adoptedId=chosen, revision=item['revision'] + 1)
            return route.fulfill(json=dict(items=self.items))
        catalog = dict(works=[dict(id='one', title='作品甲', series='系列甲', channels={})],
                       platforms=[dict(id='xhs', name='小红书'), dict(id='douyin', name='抖音')],
                       snapshots=[], agentTasks=[], agentBots=[], states={})
        route.fulfill(json={'/api/catalog': catalog, '/api/agent/handoff-bots': dict(bots=[]),
                            '/api/agent/handoffs': dict(handoffs=[]), '/api/agent/bots/runtime': dict(runtimes=[]),
                            '/api/agent/status': dict(version='fixture')}.get(path, {}))

    def open_drafts(self):
        toggle = self.detail.get_by_role('button', name='AI 草稿', exact=True)
        toggle.click()
        expect(toggle).to_have_attribute('aria-expanded', 'true')
        expect(self.detail.get_by_label('原文', exact=True)).to_contain_text('第2稿')
        self.assertEqual(self.reads, [dict(workId=['one'])])

    def choose(self, label, option):
        self.detail.get_by_role('combobox', name=label).click()
        self.page.get_by_role('option', name=option, exact=True).click()

    def test_board_and_optional_bot_actions(self):
        p = self.page
        expect(self.detail.get_by_text('交接给 Bot')).to_have_count(0)
        self.detail.press('Escape')
        p.get_by_role('button', name='设置', exact=True).click()
        p.get_by_role('menuitem', name='高级功能', exact=True).click()
        p.get_by_role('link', name='全部创作稿').click()
        board = p.locator('.draft-board')
        expect(board.locator('li')).to_have_count(2)
        expect(board.get_by_role('link', name='任务与会话')).to_have_attribute('href', '#agent')
        board.get_by_role('combobox', name='采用状态').click(); p.get_by_role('option', name='已采用', exact=True).click()
        expect(board.locator('li')).to_have_count(1)
        for version in [1, 2]:
            board.get_by_role('button', name=('已采用 V1' if version == 1 else '最新 V2')).click()
            expect(self.detail.get_by_label('原文', exact=True)).to_contain_text(f'第{version}稿')
            self.detail.press('Escape')
        board.get_by_role('combobox', name='稿件类型').click(); p.get_by_role('option', name='脚本', exact=True).click()
        expect(board.get_by_text('暂无匹配的草稿')).to_be_visible()
        board.get_by_role('checkbox', name='显示 Bot 操作').check()
        p.goto(self.base + '/#archive?work=one&tab=info')
        p.reload()
        expect(self.detail.get_by_text('交接给 Bot')).to_be_visible()
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])

    def test_decisions(self):
        self.open_drafts()
        self.detail.get_by_text('变更 · V1 → V2').click()
        expect(self.detail.locator('.draft-before pre')).to_have_text('第1稿')
        expect(self.detail.locator('.draft-after pre')).to_have_text('第2稿')
        button = self.detail.get_by_role('button', name='采用 V2', exact=True)
        button.evaluate('el => el.click()')
        expect(button).to_be_enabled()
        self.assertEqual(self.posts, [])
        button.click()
        self.detail.get_by_role('button', name='撤销采用 V2').click()
        expect(self.detail.get_by_text('创作交接：未采用')).to_be_visible()
        self.choose('草稿版本', 'V1')
        expect(self.detail.get_by_label('原文', exact=True)).to_contain_text('第1稿')
        self.assertEqual(len(self.posts), 2)
        self.detail.get_by_role('button', name='采用 V1', exact=True).click()
        expect(self.detail.get_by_text('创作交接：已采用 V1')).to_be_visible()
        self.assertEqual(self.posts, [('POST', '/api/creative-drafts', '', '1',
                                      dict(workId='one', action=action, id=key, revision=rev))
                                     for action, key, rev in [('adopt', 'v2', 7), ('undo', 'v2', 8), ('adopt', 'v1', 9)]])
        self.assertEqual(self.errors, [])

    def test_conflict_refresh_without_retry(self):
        self.conflict = True
        self.open_drafts()
        self.detail.get_by_role('button', name='采用 V2', exact=True).click()
        expect(self.detail.get_by_label('原文', exact=True)).to_have_text('冲突后的原文')
        expect(self.detail.get_by_text('版本已变更')).to_be_visible()
        self.assertEqual(self.reads, [dict(workId=['one'])] * 2)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.errors, [])

    def test_mobile_read_only(self):
        self.page.set_viewport_size(dict(width=390, height=844))
        self.open_drafts()
        for kind, text in [('素材', '窗外.jpg'), ('计划', '计划跳过'), ('复盘', 'review 原文'), ('脚本', 'script 原文')]:
            self.choose('草稿类型与平台', kind + ' · 通用')
            expect(self.detail.get_by_text(text)).to_be_visible()
            self.assertTrue(self.detail.evaluate('el => el.scrollWidth <= el.clientWidth + 1'))
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])


if __name__ == '__main__':
    unittest.main()
