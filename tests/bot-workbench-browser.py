"""Bot workbench UI regression; every business request is intercepted with synthetic data."""
import copy
import json
import os
import unittest
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import expect, sync_playwright


class BotWorkbenchBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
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
        self.posts = []
        self.version = 1
        self.fail_feed = False
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.works = [dict(id=id, title=title, series='测试系列', episode=str(i), topic='', covers=[], documents=[], video=None, channels={})
                      for i, (id, title) in enumerate([('one', '测试作品甲'), ('two', '测试作品乙')])]
        self.publish = [dict(id='task-ready', workId='one', platform='xhs', status='awaiting_user', autoStart=True,
                             statusLabel='待确认发布结果', updatedAt='2026-12-10 09:00:00', result=dict(message='已交还平台发布页。')),
                        dict(id='task-login', workId='two', platform='xhs', status='awaiting_login', autoStart=True,
                             statusLabel='待登录', updatedAt='2026-12-10 09:01:00', result=dict(message='请在原页登录。')),
                        dict(id='task-done', workId='one', platform='xhs', status='done', autoStart=True,
                             statusLabel='已完成', updatedAt='2026-12-10 08:00:00', result={}),
                        dict(id='task-failed', workId='two', platform='xhs', status='failed', autoStart=True,
                             statusLabel='失败', updatedAt='2026-12-10 08:30:00',
                             result=dict(message='素材版本不一致，无法确认上传。', model=dict(provider='test', id='selected')))]
        self.bots = [dict(id='local-quality', name='素材质检 Bot', enabled=True, builtIn=True,
                          profile=dict(purpose='检查成片和封面。', resultType='media-quality')),
                     dict(id='bot-demo', name='文案整理 Bot', enabled=True,
                          profile=dict(purpose='整理作品文案。', resultType='text'))]
        self.handoffs = [self.handoff('handoff-quality', 'one', 'local-quality', '素材质检 Bot', 'done', report=True),
                         self.handoff('handoff-external', 'two', 'bot-demo', '文案整理 Bot', 'running'),
                         self.handoff('handoff-manual', 'two', None, '临时校对', 'manual'),
                         self.handoff('handoff-rejected', 'one', 'local-quality', '素材质检 Bot', 'done', report=True)]
        self.handoffs[-1]['review'] = dict(decision='rejected', note='已退回旧报告。', at='2026-12-10T01:00:00Z')
        self.context.route('**/api/**', self.api)

    def handoff(self, id, work, bot, name, status, report=False):
        data = dict(id=id, workId=work, botId=bot, botName=name, status=status, platform='',
                    instructions='核对本次作品。', result='', createdAt='2026-12-10T01:00:00Z', updatedAt='2026-12-10T02:00:00Z',
                    packet=dict(botProfile=dict(resultType='media-quality' if report else 'text'), assets=[]))
        if report:
            data['report'] = dict(type='media-quality', version=1, summary='机器检查完成。',
                                  checks=[dict(id='container', label='视频容器', status='passed', detail='结构完整。')], issues=[])
        return data

    def catalog(self):
        active = sum(item['status'] in ['manual', 'queued', 'running'] for item in self.handoffs)
        review = sum(item['status'] == 'done' and bool(item.get('report')) and not item.get('review') for item in self.handoffs)
        return dict(works=self.works, platforms=[dict(id='xhs', name='小红书')], snapshots=[], agentTasks=self.publish,
                    agentVersion=str(self.version), handoffSummary=dict(activeCount=active, awaitingReviewCount=review),
                    agentBots=[dict(id='pi-local', name='Pi 发布 Bot', status='ready', binding=None,
                                    profile=dict(purpose='准备多平台发布页。', resultType='text'))],
                    states=dict(prepared='已备稿', published='已发布'))

    def api(self, route):
        parsed = urlsplit(route.request.url)
        path = parsed.path.removeprefix('/api/')
        if route.request.method == 'POST':
            body = route.request.post_data_json
            self.posts.append((path, copy.deepcopy(body)))
            if path == 'agent/retry':
                source = next(item for item in self.publish if item['id'] == body['id'])
                if body.get('dispatch') is False:
                    source['result']['userReply'] = body['reply']
                    self.version += 1
                    return route.fulfill(json=dict(task=source, catalog=self.catalog()))
                created = dict(source, id='task-retried', status='queued', statusLabel='等待自动启动',
                               result=dict(source.get('result', {}), retryOf=source['id'], retryDepth=1, userReply=body['reply'], autoStart=True))
                self.publish.append(created)
                self.version += 1
                return route.fulfill(status=201, json=dict(created='task-retried', task=created, catalog=self.catalog()))
            if path in ['agent/check-receipt', 'agent/resume']:
                task = next(item for item in self.publish if item['id'] == body['id'])
                task.update(status='queued' if path == 'agent/resume' else 'awaiting_user', canResume=False, canCheckPublished=False)
                if path == 'agent/check-receipt':
                    task['receiptChecking'] = True
                    if body.get('manualPublished'):
                        task['result']['receiptRecovery'] = True
                self.version += 1
                return route.fulfill(json=dict(task=task, catalog=self.catalog()))
            task = next(item for item in self.handoffs if item['id'] == body['id'])
            if path == 'agent/handoffs/quality':
                task.update(status='done', report=self.handoff('x', 'one', None, '', 'done', report=True)['report'])
            elif body.get('action') == 'review':
                task['review'] = dict(decision=body['decision'], note=body.get('note', ''), at='2026-12-10T03:00:00Z')
            else:
                task.update(status=body['status'], result=body.get('result', ''))
            self.version += 1
            return route.fulfill(json=dict(handoff=task))
        if path == 'catalog':
            data = self.catalog()
        elif path == 'agent/handoffs':
            self.assertEqual(parse_qs(parsed.query).get('scope'), ['all'])
            if self.fail_feed:
                return route.fulfill(status=503, json=dict(error='隔离测试读取失败。'))
            data = dict(handoffs=self.handoffs)
        else:
            data = {'agent/handoff-bots': dict(bots=self.bots), 'agent/status': dict(version=str(self.version)),
                    'traffic-sync': dict(status='idle'), 'sticker-sync': dict(status='idle'),
                    'update': dict(currentVersion='test'), 'service': dict(version='test', activeTasks=0),
                    'agent/models': dict(models=[])}.get(path, {})
        route.fulfill(json=data)

    def visit(self, width=1440):
        self.page.set_viewport_size(dict(width=width, height=1000))
        self.page.goto(os.environ['DESK_TEST_URL'].rstrip('/') + '/?qa=bot-workbench#agent')
        expect(self.page.get_by_role('heading', name='Bot 工作台', exact=True)).to_be_visible()
        if not self.fail_feed:
            expect(self.page.locator('[data-bot-task="handoff-quality"]')).to_be_visible()

    def metric(self, label):
        return self.page.get_by_role('region', name='Bot 任务统计').locator('.kpi-card').filter(has_text=label).locator('.kpi-val')

    def test_unifies_bots_and_tasks_with_distinct_review_and_original_publish_controls(self):
        self.visit()
        expect(self.page.locator('#agent-badge')).to_have_text('5')
        for label, count in [('待接单', '0'), ('执行中', '1'), ('需人工处理', '3'), ('待验收', '1'), ('已结束', '3')]:
            expect(self.metric(label)).to_have_text(count)
        expect(self.page.locator('[data-bot-id="bot-demo"]')).to_contain_text('任务执行中')
        expect(self.page.locator('[data-bot-id="bot-demo"]')).not_to_contain_text('在线')
        row = self.page.locator('[data-publish-task="task-ready"]')
        row.get_by_role('button', name='立即核对', exact=True).click()
        expect(row.get_by_text('正在核对', exact=True)).to_be_visible()
        expect(self.page.locator('[data-bot-id="pi-local"]')).to_contain_text('任务执行中')
        expect(row.get_by_role('button', name='立即核对', exact=True)).to_be_disabled()
        self.assertEqual(self.posts, [('agent/check-receipt', {'id': 'task-ready'})])
        self.assertEqual(self.errors, [])

    def test_filters_by_bot_and_exposes_a_quality_report_for_explicit_acceptance(self):
        self.visit(390)
        self.page.locator('[data-bot-id="local-quality"]').get_by_role('button', name='查看任务').click()
        expect(self.page.locator('[data-publish-task]')).to_have_count(0)
        expect(self.page.locator('[data-bot-task]')).to_have_count(2)
        row = self.page.locator('[data-bot-task="handoff-quality"]')
        row.locator(':scope > summary').click()
        row.locator('details[aria-label="已通过的检查项"] > summary').click()
        expect(row.get_by_text('视频容器', exact=True)).to_be_visible()
        row.get_by_role('textbox', name='验收备注', exact=True).fill('已人工观看确认。')
        row.get_by_role('button', name='验收通过', exact=True).click()
        expect(row.locator(':scope > summary')).to_contain_text('已验收')
        expect(self.page.locator('#agent-badge')).to_have_text('4')
        self.assertEqual(self.posts[-1], ('agent/handoffs/update', dict(id='handoff-quality', action='review', decision='accepted', note='已人工观看确认。')))
        self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
        self.assertEqual(self.errors, [])

    def test_runs_quality_on_the_existing_handoff_and_waits_for_review(self):
        self.handoffs[0]['status'] = 'queued'
        self.handoffs[0].pop('report')
        self.visit()
        row = self.page.locator('[data-bot-task="handoff-quality"]')
        row.locator(':scope > summary').click()
        row.get_by_role('button', name='执行质检', exact=True).click()
        expect(row.locator(':scope > summary')).to_contain_text('待验收')
        expect(row.get_by_role('button', name='验收通过', exact=True)).to_be_visible()
        self.assertEqual(self.posts, [('agent/handoffs/quality', dict(id='handoff-quality'))])
        self.assertIsNone(self.handoffs[0].get('review'))
        self.assertEqual(self.errors, [])

    def test_manual_handoff_cancels_the_existing_record_and_pending_review_notes_survive_polling(self):
        self.page.clock.install()
        self.visit()
        quality = self.page.locator('[data-bot-task="handoff-quality"]')
        quality.locator(':scope > summary').click()
        note = quality.get_by_role('textbox', name='验收备注', exact=True)
        note.fill('保留未提交的复核记录。')
        self.handoffs[0]['result'] = '新返回的处理结果。'
        self.version += 1
        self.page.clock.fast_forward(3001)
        expect(note).to_be_focused()
        expect(note).to_have_value('保留未提交的复核记录。')
        self.page.get_by_role('heading', name='Bot 工作台', exact=True).click()
        self.page.clock.fast_forward(3001)
        expect(quality.get_by_text('新返回的处理结果。', exact=True)).to_be_visible()
        expect(note).to_have_value('保留未提交的复核记录。')
        expect(quality).to_have_attribute('open', '')
        manual = self.page.locator('[data-bot-task="handoff-manual"]')
        manual.locator(':scope > summary').click()
        manual.get_by_role('button', name='取消交接', exact=True).click()
        expect(manual.locator(':scope > summary')).to_contain_text('已取消')
        self.assertEqual(self.posts[-1], ('agent/handoffs/update', dict(id='handoff-manual', status='cancelled')))
        self.assertEqual(self.errors, [])

    def test_expired_worker_lease_refreshes_without_a_catalog_version_change(self):
        self.page.clock.install()
        self.visit()
        external = self.page.locator('[data-bot-task="handoff-external"]')
        expect(external.locator(':scope > summary')).to_contain_text('处理中')
        self.handoffs[1]['status'] = 'queued'
        self.page.clock.fast_forward(15_001)
        expect(external.locator(':scope > summary')).to_contain_text('待接单')
        expect(self.page.locator('[data-bot-id="bot-demo"]')).to_contain_text('已注册')
        self.assertEqual(self.version, 1)
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])

    def interrupted(self, stale=False):
        task = self.publish[0]
        task.update(status='failed', canResume=True, canCheckPublished=True, materialChanged=stale)
        task['result'].update(message='填表超过时限未完成，已保留原页。', taskSpaceId=12, pageLabel='p2')
        return task

    def test_interrupted_task_checks_manual_publication_on_the_original_id_without_starting_preparation(self):
        self.interrupted()
        self.visit()
        row = self.page.locator('[data-publish-task="task-ready"]')
        expect(row.get_by_text('准备中断', exact=True)).to_be_visible()
        expect(row.get_by_role('button', name='继续原页', exact=True)).to_be_visible()
        row.get_by_role('button', name='核对已发', exact=True).click()
        expect(row.get_by_text('正在核对', exact=True)).to_be_visible()
        expect(row.get_by_text('发布回执', exact=True)).to_be_visible()
        self.assertEqual(self.posts, [('agent/check-receipt', dict(id='task-ready', manualPublished=True))])
        self.assertEqual(len(self.publish), 4)
        self.assertEqual(self.errors, [])

    def test_interrupted_task_explicitly_confirms_latest_materials_when_resuming_the_original_page(self):
        self.interrupted(stale=True)
        self.visit()
        self.page.locator('[data-publish-task="task-ready"]').get_by_role('button', name='用最新素材继续原页', exact=True).click()
        self.assertEqual(self.posts, [('agent/resume', dict(id='task-ready', refreshMaterials=True))])
        self.assertEqual(len(self.publish), 4)
        self.assertEqual(self.errors, [])

    def test_interrupted_task_model_dialog_resumes_the_original_page_instead_of_starting_again(self):
        self.interrupted()
        self.visit()
        self.page.locator('[data-publish-task="task-ready"]').get_by_role('button', name='改模型', exact=True).click()
        self.page.locator('#agent-model-dialog').get_by_role('button', name='继续原页', exact=True).click()
        self.assertEqual(self.posts, [('agent/resume', dict(id='task-ready'))])
        self.assertEqual(self.errors, [])

    def test_failed_task_requires_a_reply_before_dispatch_and_can_record_it_without_retrying(self):
        self.visit()
        row = self.page.locator('[data-publish-task="task-failed"]')
        row.get_by_role('button', name='回复', exact=True).click()
        dialog = self.page.locator('#agent-retry')
        expect(dialog).to_contain_text('回复会告诉 Bot')
        dispatch = dialog.get_by_role('button', name='按回复重新准备', exact=True)
        record = dialog.get_by_role('button', name='仅记录回复', exact=True)
        expect(dispatch).to_be_disabled()
        expect(record).to_be_disabled()
        dialog.get_by_role('textbox', name='回复', exact=True).fill('已把成片换成海外版，请按新素材重新准备。')
        expect(dispatch).to_be_enabled()
        record.click()
        self.assertEqual(self.posts[-1], ('agent/retry', dict(id='task-failed', reply='已把成片换成海外版，请按新素材重新准备。', dispatch=False)))
        expect(dialog).to_have_count(0)
        self.assertEqual(self.errors, [])

    def test_failed_task_dispatch_sends_the_reply_and_keeps_the_original_record(self):
        self.visit()
        row = self.page.locator('[data-publish-task="task-failed"]')
        row.get_by_role('button', name='回复', exact=True).click()
        dialog = self.page.locator('#agent-retry')
        dialog.get_by_role('textbox', name='回复', exact=True).fill('已确认平台无草稿，可以重新上传。')
        dialog.get_by_role('button', name='按回复重新准备', exact=True).click()
        self.assertEqual(self.posts, [('agent/retry', dict(id='task-failed', reply='已确认平台无草稿，可以重新上传。'))])
        expect(dialog).to_have_count(0)
        expect(self.page.locator('[data-publish-task="task-failed"]')).to_be_visible()
        self.assertEqual(self.errors, [])

    def test_failed_global_read_keeps_original_publish_tasks_and_does_not_claim_zero_total(self):
        self.fail_feed = True
        self.visit()
        expect(self.page.get_by_text('无法读取交接任务：隔离测试读取失败。', exact=True)).to_be_visible()
        expect(self.page.locator('[data-publish-task="task-ready"]')).to_be_visible()
        expect(self.metric('待验收')).to_have_text('—')
        expect(self.page.get_by_text('当前筛选下暂无任务。', exact=True)).to_have_count(0)
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])


if __name__ == '__main__':
    unittest.main()
