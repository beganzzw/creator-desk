"""Repair-Bot handoff UI regression; every /api/** request is fulfilled with fixtures.

Run against an isolated frontend: DESK_TEST_URL=http://127.0.0.1:<port> python tests/bot-repair-browser.py -v
No production database, platform page or real file is touched.
"""
import copy
import os
import re
import unittest
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

REPAIR_OUTPUT = r'D:\媒体\预览\成片-响度修复.mp4'
UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')


class BotRepairBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = os.environ['DESK_TEST_URL'].rstrip('/')
        if urlsplit(cls.base).port == 8789:
            raise ValueError('DESK_TEST_URL must use an isolated frontend, not port 8789')
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.context = self.browser.new_context(service_workers='block', viewport={'width': 1440, 'height': 1000})
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.posts = []
        self.held = []
        self.hold_repair = False
        self.repair_failure = ''
        self.works = [
            dict(id='one', title='修复流程样片', series='隔离测试', episode='1', topic='', covers=[], documents=[],
                 video=None, channels={}),
        ]
        self.bots = [
            dict(id='local-quality', name='素材质检 Bot', enabled=True, builtIn=True,
                 profile=dict(purpose='检查成片和封面。', resultType='media-quality')),
            dict(id='local-repair', name='修复 Bot', enabled=True, builtIn=True,
                 profile=dict(purpose='修复质检发现的问题。', resultType='media-repair')),
        ]
        self.handoffs = [
            self.quality('handoff-quality', issues=[dict(id='loudness', severity='error', message='整体响度过低。')],
                         failed=['audio-loudness']),
            self.quality('handoff-clean', issues=[], failed=[]),
            self.repair('handoff-existing-repair'),
        ]
        self.context.route('**/api/**', self.api)

    def quality(self, ident, issues, failed):
        checks = [dict(id='container', label='视频容器', status='passed', detail='结构完整。')]
        checks += [dict(id=key, label=f'检查 {key}', status='failed', detail='未达到交付标准。') for key in failed]
        return dict(id=ident, workId='one', botId='local-quality', botName='素材质检 Bot', status='done', platform='',
                    instructions='核对本次作品。', result='', createdAt='2026-12-10T01:00:00Z',
                    updatedAt='2026-12-10T02:00:00Z', packet=dict(botProfile=dict(resultType='media-quality'), assets=[]),
                    report=dict(type='media-quality', version=1, summary='机器检查完成。', checks=checks, issues=issues))

    def repair(self, ident):
        assets = [dict(role='video', title='成片'), dict(role='cover', title='封面')]
        return dict(id=ident, workId='one', botId='local-repair', botName='修复 Bot', status='done', platform='',
                    instructions='修复质检发现的问题。', result='', createdAt='2026-12-10T03:00:00Z',
                    updatedAt='2026-12-10T03:05:00Z', packet=dict(botProfile=dict(resultType='media-repair'), assets=assets),
                    report=dict(type='media-repair', version=1, summary='修复 2 项，1 项需人工处理。', items=[
                        dict(assetIndex=0, kind='audio-loudness', status='fixed', detail='将整体响度提升到 -14 LUFS。',
                             output=dict(path=REPAIR_OUTPUT, size=1024, mtimeMs=1760000000000), verified=True),
                        dict(assetIndex=1, kind='cover-ratio', status='manual', detail='封面标题会被裁切，需人工重新排版。'),
                        dict(assetIndex=0, kind='cover-ratio', status='failed', detail='封面文件被其他程序占用，无法写入输出。'),
                    ]))

    def catalog(self):
        return dict(works=self.works, platforms=[dict(id='xhs', name='小红书')], snapshots=[], agentTasks=[],
                    agentVersion='1', states=dict(prepared='已备稿', published='已发布'),
                    handoffSummary=dict(activeCount=0, awaitingReviewCount=0),
                    agentBots=[dict(id='pi-local', name='发布 Bot', status='ready', binding=None,
                                    profile=dict(purpose='准备多平台发布页。', resultType='text'))])

    def stored(self, ident):
        return next(item for item in self.handoffs if item['id'] == ident)

    def api(self, route):
        parsed = urlsplit(route.request.url)
        path = parsed.path.removeprefix('/api/')
        if route.request.method == 'POST':
            body = route.request.post_data_json or {}
            self.posts.append((path, copy.deepcopy(body)))
            if path == 'agent/handoffs/repair':
                if self.repair_failure:
                    return route.fulfill(status=409, json=dict(error=self.repair_failure))
                if self.hold_repair:
                    self.held.append(route)
                    return
                return route.fulfill(json=dict(handoff=self.apply_repair(body['id'])))
            if path == 'agent/handoffs/quality-from-repair':
                return route.fulfill(json=dict(handoff=self.apply_recheck(body['id'])))
            return route.fulfill(json={})
        if path == 'catalog':
            return route.fulfill(json=self.catalog())
        if path == 'agent/handoffs':
            query = parse_qs(parsed.query)
            if query.get('workId'):
                self.assertEqual(query['workId'], ['one'])
                return route.fulfill(json=dict(handoffs=self.handoffs))
            return route.fulfill(json=dict(handoffs=self.handoffs))
        data = {'agent/handoff-bots': dict(bots=self.bots), 'agent/status': dict(version='1'),
                'traffic-sync': dict(status='idle'), 'sticker-sync': dict(status='idle'),
                'update': dict(currentVersion='test'), 'agent/models': dict(models=[])}.get(path, {})
        route.fulfill(json=data)

    def apply_repair(self, ident):
        self.assertIn(ident, [item['id'] for item in self.handoffs])
        handoff = self.repair('handoff-repair-1')
        self.handoffs.insert(0, handoff)
        return handoff

    def apply_recheck(self, ident):
        repaired = self.stored(ident)
        self.assertEqual(repaired['botId'], 'local-repair')
        handoff = dict(id='handoff-recheck-1', workId='one', botId='local-quality', botName='素材质检 Bot',
                       status='queued', platform='', instructions='复核修复结果。', result='',
                       createdAt='2026-12-10T04:00:00Z', updatedAt='2026-12-10T04:00:00Z',
                       packet=dict(botProfile=dict(resultType='media-quality'),
                                   assets=repaired['packet']['assets'], previousHandoffId=ident))
        self.handoffs.insert(0, handoff)
        return handoff

    def open_handoffs(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.page.goto(self.base + '/?qa=bot-repair#archive')
        self.page.locator('[data-work-menu=one]').click()
        self.page.locator('[data-handoff-work=one]').click()
        dialog = self.page.get_by_role('dialog')
        expect(dialog).to_have_attribute('id', 'handoff')
        expect(dialog.locator('[data-handoff-id="handoff-quality"]')).to_be_visible()
        return dialog

    def record(self, dialog, ident):
        return dialog.locator(f'[data-handoff-id="{ident}"]')

    def assert_no_hints(self):
        dialog = self.page.get_by_role('dialog')
        expect(dialog.locator('[role="tooltip"], .tooltip, [data-tooltip]')).to_have_count(0)
        expect(dialog.locator('[role="status"]')).to_have_count(0)
        expect(self.page.get_by_text(re.compile(r'成功|已交给修复|修复完成，|操作完成'))).to_have_count(0)

    def assert_post(self, index, path, ident):
        posted, body = self.posts[index]
        self.assertEqual(posted, path)
        self.assertEqual(body['id'], ident)
        self.assertRegex(body['requestId'], UUID)

    def test_quality_findings_offer_repair_and_clean_reports_do_not(self):
        dialog = self.open_handoffs()
        expect(self.record(dialog, 'handoff-quality').get_by_role('button', name='交给修复 Bot', exact=True)).to_be_visible()
        expect(self.record(dialog, 'handoff-clean').get_by_role('button', name='交给修复 Bot', exact=True)).to_have_count(0)
        expect(self.record(dialog, 'handoff-existing-repair').get_by_role('button', name='用修复结果重新质检', exact=True)).to_be_visible()
        self.assert_no_hints()
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])

    def test_repair_posts_the_quality_handoff_and_shows_output_text_plus_manual_reason(self):
        dialog = self.open_handoffs()
        self.record(dialog, 'handoff-quality').get_by_role('button', name='交给修复 Bot', exact=True).click()
        self.assertEqual(len(self.posts), 1)
        self.assert_post(0, 'agent/handoffs/repair', 'handoff-quality')

        repaired = self.record(dialog, 'handoff-repair-1')
        report = repaired.get_by_role('region', name='素材修复报告', exact=True)
        expect(report).to_be_visible()
        for count in ['已修复 1', '需人工处理 1', '失败 1']:
            expect(report.locator('[aria-label="修复结果统计"]').get_by_text(count, exact=True)).to_be_visible()
        expect(report.get_by_text('素材 1 · 成片', exact=True)).to_have_count(2)
        expect(report.get_by_text('素材 2 · 封面', exact=True)).to_have_count(1)
        expect(report.get_by_text('成片-响度修复.mp4', exact=True)).to_be_visible()
        expect(report.get_by_text(REPAIR_OUTPUT, exact=True)).to_be_visible()
        expect(report.get_by_text('人工处理原因：封面标题会被裁切，需人工重新排版。', exact=True)).to_be_visible()
        expect(report.get_by_text('失败原因：封面文件被其他程序占用，无法写入输出。', exact=True)).to_be_visible()
        expect(report.get_by_text('已验证', exact=True)).to_be_visible()
        # Repaired files are not packet assets: no preview element may be fabricated.
        expect(report.locator('img, video, audio, iframe, source')).to_have_count(0)
        expect(repaired.get_by_role('button', name='用修复结果重新质检', exact=True)).to_be_visible()
        self.assert_no_hints()
        self.assertEqual(self.errors, [])

    def test_repeat_clicks_send_one_repair_request_and_busy_state_blocks_the_button(self):
        self.hold_repair = True
        dialog = self.open_handoffs()
        button = self.record(dialog, 'handoff-quality').get_by_role('button', name='交给修复 Bot', exact=True)
        button.click()
        busy = self.record(dialog, 'handoff-quality').get_by_role('button', name='正在交给修复 Bot…', exact=True)
        expect(busy).to_be_disabled()
        busy.click(force=True)
        self.page.keyboard.press('Enter')
        self.assertEqual(len(self.held), 1)
        self.assertEqual(len(self.posts), 1)
        self.assert_post(0, 'agent/handoffs/repair', 'handoff-quality')
        self.held.pop().fulfill(json=dict(handoff=self.repair('handoff-repair-1')))
        expect(self.record(dialog, 'handoff-repair-1')).to_be_visible()
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.errors, [])

    def test_requality_posts_the_repair_handoff_and_inserts_the_new_quality_handoff_first(self):
        dialog = self.open_handoffs()
        self.record(dialog, 'handoff-existing-repair').get_by_role('button', name='用修复结果重新质检', exact=True).click()
        self.assertEqual(len(self.posts), 1)
        self.assert_post(0, 'agent/handoffs/quality-from-repair', 'handoff-existing-repair')
        expect(dialog.locator('[data-handoff-id="handoff-recheck-1"]')).to_be_visible()
        expect(dialog.locator('.handoff-record').first).to_have_attribute('data-handoff-id', 'handoff-recheck-1')
        expect(dialog.locator('[data-handoff-id="handoff-recheck-1"]')).to_contain_text('素材质检')
        self.assert_no_hints()
        self.assertEqual(self.errors, [])

    def test_repair_failure_shows_the_real_error_and_can_be_retried(self):
        self.repair_failure = '修复未完成：封面文件由其他程序占用。'
        dialog = self.open_handoffs()
        quality = self.record(dialog, 'handoff-quality')
        quality.get_by_role('button', name='交给修复 Bot', exact=True).click()
        expect(quality.get_by_role('alert')).to_have_text('修复未完成：封面文件由其他程序占用。')
        expect(quality.get_by_role('button', name='交给修复 Bot', exact=True)).to_be_enabled()
        expect(dialog.locator('[data-handoff-id="handoff-repair-1"]')).to_have_count(0)
        self.assert_no_hints()

        self.repair_failure = ''
        quality.get_by_role('button', name='交给修复 Bot', exact=True).click()
        expect(dialog.locator('[data-handoff-id="handoff-repair-1"]')).to_be_visible()
        self.assertEqual([path for path, _ in self.posts], ['agent/handoffs/repair', 'agent/handoffs/repair'])
        self.assertEqual(self.errors, [])

    def test_390px_has_no_horizontal_overflow_and_actions_work_from_the_keyboard(self):
        self.page.set_viewport_size(dict(width=390, height=844))
        dialog = self.open_handoffs()
        metrics = dialog.evaluate('''el => ({client: el.clientWidth, scroll: el.scrollWidth,
          nested: [...el.querySelectorAll('.handoff-repair, .handoff-repair-item, .handoff-repair-output')]
            .filter(node => node.scrollWidth > node.clientWidth + 1)
            .map(node => node.className)})''')
        self.assertLessEqual(metrics['scroll'], metrics['client'], str(metrics))
        self.assertEqual(metrics['nested'], [], str(metrics))
        self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))

        button = self.record(dialog, 'handoff-existing-repair').get_by_role('button', name='用修复结果重新质检', exact=True)
        button.focus()
        expect(button).to_be_focused()
        self.page.keyboard.press('Enter')
        expect(dialog.locator('[data-handoff-id="handoff-recheck-1"]')).to_be_visible()
        self.assertEqual(len(self.posts), 1)
        self.assert_post(0, 'agent/handoffs/quality-from-repair', 'handoff-existing-repair')
        self.assertEqual(self.errors, [])

    def select_session(self, task_id):
        session = self.page.locator(f'[data-agent-session="{task_id}"]')
        expect(session).to_be_visible()
        session.click()
        expect(session).to_have_attribute('aria-current', 'true')

    def test_bot_workbench_repairs_from_the_queue_and_opens_the_returned_handoffs(self):
        self.page.goto(self.base + '/?qa=bot-repair#agent')
        expect(self.page.locator('.agent-session-nav')).to_be_visible()
        self.select_session('handoff-quality')
        source = self.page.locator('[data-agent-session="handoff-quality"]')
        expect(source).to_contain_text('素材质检 Bot')
        task = self.page.locator('.agent-session-stream [data-bot-task="handoff-quality"]')
        expect(task).to_be_visible()
        expect(task).to_contain_text('整体响度过低。')
        task.get_by_role('button', name='交给修复 Bot', exact=True).click()
        self.assertEqual([path for path, _ in self.posts], ['agent/handoffs/repair'])
        self.assert_post(0, 'agent/handoffs/repair', 'handoff-quality')

        repaired_id = self.handoffs[0]['id']
        self.assertEqual(repaired_id, 'handoff-repair-1')
        previous = self.page.locator(f'[data-agent-session="{repaired_id}"]')
        expect(previous).to_contain_text('修复 Bot')
        expect(previous).to_have_attribute('aria-current', 'true')
        expect(source).to_be_visible()
        expect(source).not_to_have_attribute('aria-current', 'true')
        repaired = self.page.locator(f'.agent-session-stream [data-bot-task="{repaired_id}"]')
        expect(repaired).to_be_visible()
        expect(repaired).not_to_have_attribute('open', '')
        report = repaired.get_by_role('region', name='素材修复报告', exact=True)
        expect(report).to_be_visible()
        expect(report).to_contain_text('将整体响度提升到 -14 LUFS。')
        repaired.get_by_role('button', name='用修复结果重新质检', exact=True).click()
        self.assertEqual([path for path, _ in self.posts],
                         ['agent/handoffs/repair', 'agent/handoffs/quality-from-repair'])
        self.assert_post(1, 'agent/handoffs/quality-from-repair', repaired_id)

        recheck_id = self.handoffs[0]['id']
        self.assertEqual(recheck_id, 'handoff-recheck-1')
        recheck = self.page.locator(f'[data-agent-session="{recheck_id}"]')
        expect(recheck).to_contain_text('素材质检 Bot')
        expect(recheck).to_have_attribute('aria-current', 'true')
        expect(recheck).to_contain_text('待接单')
        expect(source).not_to_have_attribute('aria-current', 'true')
        expect(previous).to_be_visible()
        expect(previous).not_to_have_attribute('aria-current', 'true')
        expect(self.page.locator('.agent-session-stream')).to_contain_text('交接给 素材质检 Bot · 复核修复结果。')
        expect(self.page.locator('[role="tooltip"]')).to_have_count(0)
        self.assertEqual(self.errors, [])


if __name__ == '__main__':
    unittest.main()
