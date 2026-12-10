"""DESK_TEST_URL serves an isolated frontend. API calls and the extension worker use fixtures."""
import os
import unittest
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class BusinessDialogs(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.base = os.environ['DESK_TEST_URL'].rstrip('/')
        self.context = self.browser.new_context(service_workers='block')
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.posts = []
        self.reads = 0
        self.now = datetime.now(timezone.utc).isoformat(timespec='seconds')
        self.work = dict(id='one', title='样片', series='系列', channels={'xhs': {'status': 'prepared', 'local': True}})
        self.task = dict(id='task', workId='one', platform='douyin', status='queued', autoStart=False)
        self.platforms = [dict(id='xhs', name='小红书'), dict(id='douyin', name='抖音')]
        self.catalog = dict(works=[self.work], platforms=self.platforms, snapshots=[], agentTasks=[self.task],
                            agentBots=[dict(id='pi-local', name='Pi 发布 Bot', status='ready', binding=None)],
                            states={'prepared': '已备稿', 'published': '已发布'})
        self.context.route('**/api/**', self.api)

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def api(self, route):
        endpoint = urlsplit(route.request.url).path.removeprefix('/api/')
        if route.request.method == 'POST':
            self.posts.append((endpoint, route.request.post_data_json))
            result = self.catalog if endpoint == 'plans' else dict(catalog=self.catalog, id='one')
        elif endpoint == 'catalog':
            self.reads += 1
            result = self.catalog
        else:
            result = {'agent/models': {'models': [{'provider': 'test', 'id': 'local'}]},
                      'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []},
                      'publish': {'platform': self.platforms[0]}, 'traffic-sync': {'status': 'idle'}}.get(endpoint, {})
        route.fulfill(json=result)

    def visit(self, view):
        self.page.goto(f'{self.base}/#{view}')

    def dialog(self, ident):
        dialog = self.page.get_by_role('dialog')
        expect(dialog).to_have_count(1)
        expect(dialog).to_have_attribute('id', ident)
        expect(dialog).to_have_accessible_name(dialog.locator('h2').inner_text())
        self.assertTrue(dialog.evaluate('el => el.parentElement === document.body'))
        return dialog

    def test_edit_refresh_save_and_remove_return_to_detail(self):
        self.page.clock.install()
        self.visit('distribution')
        trigger = self.page.locator('[data-work="one"]').last
        trigger.click()
        self.dialog('detail').locator('[data-edit][data-channel]').click()
        form = self.dialog('plan').locator('#plan-form')
        note = form.locator('[name=note]')
        note.fill('手填草稿')
        self.page.mouse.click(2, 2)
        before = self.reads
        self.page.clock.fast_forward(60_001)
        self.assertEqual(self.reads, before)
        self.work['title'] = '回执已刷新'
        self.work['channels']['xhs']['note'] = '后台备注'
        self.page.evaluate("document.dispatchEvent(new Event('desk:receipt-saved'))")
        expect(form.locator('[name=workId] option:checked')).to_contain_text(self.work['title'])
        expect(note).to_have_value('手填草稿')
        form.locator('[type=submit]').click()
        detail = self.dialog('detail')
        self.assertEqual(self.posts[0], ('plans', dict(workId='one', platform='xhs', status='prepared',
                                                     scheduledAt='', account='', url='', note='手填草稿')))
        detail.locator('[data-edit][data-channel]').click()
        self.dialog('plan').locator('#remove-plan').click()
        self.dialog('detail').locator('[data-close]').click()
        expect(trigger).to_be_focused()
        self.assertTrue(self.posts[1][1]['remove'])
        self.assertEqual(len(self.posts), 2)

    def test_create_enqueue_and_model_forms(self):
        self.visit('archive')
        trigger = self.page.locator('[data-create]')
        trigger.press('Enter')
        form = self.dialog('new-work').locator('#work-form')
        form.locator('[name=title]').fill('样片')
        form.locator('[name=series]').fill('系列')
        form.locator('[name=series]').press('Enter')
        self.dialog('detail').locator('[data-handoff-work=one]').click()
        handoff = self.dialog('handoff')
        handoff.get_by_role('combobox', name='接收 Bot', exact=True).click()
        self.page.get_by_role('option', name='Pi 发布 Bot', exact=True).click()
        instructions = handoff.locator('[name=instructions]')
        expect(instructions).not_to_have_attribute('required', '')
        expect(handoff.get_by_role('button', name='选择发布平台', exact=True)).to_be_enabled()
        instructions.fill('  核对字幕  ')
        for close in ('back', 'escape'):
            handoff.get_by_role('button', name='选择发布平台', exact=True).click()
            enqueue = self.dialog('agent-enqueue')
            expect(enqueue).to_have_accessible_name('交接给 Pi 发布 Bot')
            expect(enqueue.locator('[name=note]')).to_have_value('核对字幕')
            if close == 'back':
                enqueue.get_by_role('button', name='返回交接', exact=True).click()
            else:
                enqueue.press('Escape')
            handoff = self.dialog('handoff')
            expect(handoff.get_by_role('combobox', name='接收 Bot', exact=True)).to_contain_text('Pi 发布 Bot')
            expect(handoff.locator('[name=instructions]')).to_have_value('  核对字幕  ')
        handoff.get_by_role('button', name='选择发布平台', exact=True).click()
        enqueue = self.dialog('agent-enqueue')
        expect(enqueue.locator('[value=xhs]')).to_be_checked()
        enqueue.locator('[data-agent-select=none]').click()
        expect(enqueue.locator('[type=submit]')).to_be_disabled()
        enqueue.locator('[data-agent-select=all]').click()
        expect(enqueue.locator('[value=xhs]')).to_be_checked()
        expect(enqueue.locator('[value=douyin]')).to_be_disabled()
        enqueue.locator('[data-agent-select=ready]').click()
        expect(enqueue.locator('[value=xhs]')).to_be_checked()
        expect(enqueue.locator('[name=note]')).to_have_value('核对字幕')
        enqueue.locator('[name=model]').select_option(label='test / local')
        enqueue.locator('[type=submit]').click()
        detail = self.dialog('detail')
        expect(detail).to_have_attribute('data-work-id', 'one')
        detail.press('Escape')
        expect(trigger).to_be_focused()
        self.assertEqual(self.posts, [('works', {'title': '样片', 'series': '系列'}), ('agent/tasks',
            dict(workId='one', platforms=['xhs'], note='核对字幕', autoStart=True, model={'provider': 'test', 'id': 'local'}))])
        for status, action in [('queued', 'start'), ('awaiting_login', 'resume')]:
            self.task['status'] = status
            self.visit('agent')
            self.page.reload()
            trigger = self.page.locator('[data-agent-model]')
            trigger.click()
            model = self.dialog('agent-model-dialog')
            model.locator('[name=model]').select_option(label='test / local')
            model.locator('[type=submit]').click()
            expect(trigger).to_be_focused()
            self.assertEqual(self.posts[-1], ('agent/' + action, {'id': 'task', 'model': {'provider': 'test', 'id': 'local'}}))

    def test_handoff_entry_points_and_edition_context(self):
        self.platforms.append(dict(id='youtube', name='YouTube'))
        self.catalog['agentBots'][0]['binding'] = dict(account='测试频道', channelId='UC' + 'a' * 22)
        for status in ('prepared', 'published', None):
            self.work['channels'] = {item['id']: {'status': status} for item in self.platforms} if status else {}
            for view in ('overview', 'distribution', 'archive'):
                with self.subTest(status=status, view=view):
                    self.visit(view)
                    self.page.reload()
                    trigger = self.page.locator('[data-handoff-work=one]')
                    expect(trigger).to_have_count(1)
                    expect(trigger).to_have_text('交接给 Bot')
                    expect(trigger).to_be_enabled()
                    expect(self.page.locator('[data-agent-pick]')).to_have_count(0)
                    trigger.click()
                    handoff = self.dialog('handoff')
                    expect(handoff).to_have_accessible_name('交接给 Bot')
                    expect(handoff.locator('.dialog-header')).to_contain_text(self.work['title'])
                    handoff.locator('[name=instructions]').fill('更新文案')
                    expect(handoff.get_by_role('button', name='创建交接', exact=True)).to_be_enabled()
                    handoff.get_by_role('button', name='返回作品', exact=True).click()
                    expect(self.page.get_by_role('dialog')).to_have_count(0)
                    expect(trigger).to_be_focused()
        self.assertEqual(self.posts, [])

        self.page.locator('[data-work=one]').click()
        detail = self.dialog('detail')
        for edition in ('domestic', 'overseas'):
            detail.locator(f'[name=work-edition][value={edition}]').check()
            expect(detail.locator('[data-handoff-work]')).to_have_count(1)
            expect(detail.locator('[data-handoff-work]')).to_have_attribute('data-edition', edition)
            expect(detail.locator('[data-agent-pick]')).to_have_count(0)
        detail.locator('[data-handoff-work]').click()
        handoff = self.dialog('handoff')
        handoff.get_by_role('combobox', name='接收 Bot', exact=True).click()
        self.page.get_by_role('option', name='Pi 发布 Bot', exact=True).click()
        handoff.get_by_role('button', name='选择发布平台', exact=True).click()
        enqueue = self.dialog('agent-enqueue')
        expect(enqueue).to_have_accessible_name('交接给 Pi 发布 Bot')
        expect(enqueue.locator('[name=platforms]')).to_have_count(1)
        expect(enqueue.locator('[name=platforms]')).to_have_value('youtube')
        expect(enqueue.locator('[name=note]')).to_have_value('')
        expect(enqueue.locator('[type=submit]')).to_be_disabled()
        enqueue.locator('[value=youtube]').check()
        enqueue.locator('[type=submit]').click()
        detail = self.dialog('detail')
        expect(detail).to_have_attribute('data-work-id', 'one')
        expect(detail.locator('[name=work-edition][value=overseas]')).to_be_checked()
        self.assertEqual(self.posts, [('agent/tasks', dict(workId='one', platforms=['youtube'], note='',
                                                         autoStart=True, model=None))])

    def test_help_cancel_and_escape_pop_one_level(self):
        self.visit('archive')
        opener = self.page.locator('[data-work=one]')
        opener.click()
        self.dialog('detail').locator('[data-choose-publish]').click()
        publish = self.dialog('publish-target')
        publish.locator('#launch-platform').focus()
        self.page.keyboard.press('Tab')
        expect(publish.locator('.close-button')).to_be_focused()
        self.page.keyboard.press('Shift+Tab')
        expect(publish.locator('#launch-platform')).to_be_focused()
        publish.locator('#launch-platform').press('Enter')
        self.dialog('publish-help').locator('footer [data-close]').click()
        self.dialog('publish-target').press('Escape')
        self.dialog('detail').locator('.close-button').click()
        expect(opener).to_be_focused()
        self.assertEqual(self.posts, [])

    def test_actual_extension_claims_trusted_portal_click(self):
        # The shipped content script checks this exact origin. Fulfill its HTML and
        # chunks from the test server in memory, without connecting to the real desk.
        def frontend(route):
            path = urlsplit(route.request.url).path
            if route.request.method == 'GET' and (path == '/' or path.startswith('/_next/static/')):
                route.fulfill(response=self.context.request.get(self.base + path))
            else:
                route.fulfill(status=404, body='')
        self.context.route('http://localhost:8789/**', frontend)
        self.context.route('http://localhost:8789/api/**', self.api)
        script = (Path(__file__).resolve().parents[1] / 'chrome-extension/workbench.js').read_text(encoding='utf-8')
        self.page.add_init_script("""window.calls = []; window.chrome.runtime = {id:'fixture', onMessage:{addListener(){}},
          async sendMessage(msg) { calls.push(msg); return {ok:true, message:'已接管', watch:{watching:true}}; }};
        """ + script)
        self.page.goto('http://localhost:8789/?work=one#archive')
        self.dialog('detail').locator('[data-choose-publish]').click()
        publish = self.dialog('publish-target')
        publish.locator('#publish-platform').select_option('douyin')
        publish.locator('button[data-launch][data-channel=douyin]').click()
        self.dialog('detail')
        self.assertEqual(self.page.evaluate('calls'), [dict(type='startPublish', workId='one', platform='douyin')])
        self.assertEqual(self.posts, [])

    def test_review_drawer_displays_new_snapshot_during_regular_poll(self):
        self.work['channels'] = {'douyin': {'status': 'published', 'publishedAt': self.now}}
        metrics = {'播放次数': 17}
        self.catalog['snapshots'] = [dict(workId='one', platform='douyin', capturedAt=self.now, metrics=metrics)]
        self.page.clock.install()
        self.visit('review')
        trigger = self.page.get_by_role('button', name='样片 · 抖音 · 分析', exact=True)
        trigger.click()
        drawer = self.page.get_by_role('dialog', name='样片')
        tab = drawer.get_by_role('tab', name='指标')
        tab.click()
        expect(drawer.locator('dd').first).to_contain_text('17')
        metrics['播放次数'] = 83
        with self.page.expect_response(lambda response: response.url.endswith('/api/catalog')):
            self.page.clock.fast_forward(60_001)
        expect(drawer.locator('dd').first).to_contain_text('83')
        expect(tab).to_be_focused()
        self.page.keyboard.press('Escape')
        expect(trigger).to_be_focused()
        self.assertEqual(self.posts, [])


if __name__ == '__main__':
    unittest.main()
