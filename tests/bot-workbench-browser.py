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
        base = os.environ.get('DESK_TEST_URL', '')
        if urlsplit(base).port == 8789:
            raise ValueError('DESK_TEST_URL must point to an isolated preview, not the production desk')
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.base = os.environ['DESK_TEST_URL'].rstrip('/')
        self.context = self.browser.new_context(service_workers='block', viewport={'width': 1440, 'height': 1000})
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.errors = []
        self.posts = []
        self.hold_paths = set()
        self.held = {}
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
                        dict(id='task-failed', workId='two', platform='xhs', status='failed', autoStart=True, botId='failed-bot',
                             statusLabel='失败', updatedAt='2026-12-10 08:30:00',
                             result=dict(message='素材版本不一致，无法确认上传。', model=dict(provider='test', id='selected')))]
        self.bots = [dict(id='local-quality', name='素材质检 Bot', enabled=True, builtIn=True,
                          profile=dict(purpose='检查成片和封面。', resultType='media-quality')),
                     dict(id='bot-demo', name='文案整理 Bot', enabled=True,
                          profile=dict(purpose='整理作品文案。', resultType='text')),
                     dict(id='manual', name='临时校对', enabled=True,
                          profile=dict(purpose='人工处理临时交接。', resultType='text')),
                     dict(id='failed-bot', name='失败任务 Bot', enabled=True,
                          profile=dict(purpose='处理失败的发布任务。', resultType='text'))]
        self.handoffs = [self.handoff('handoff-quality', 'one', 'local-quality', '素材质检 Bot', 'done', report=True),
                         self.handoff('handoff-external', 'two', 'bot-demo', '文案整理 Bot', 'running'),
                         self.handoff('handoff-manual', 'two', None, '临时校对', 'manual'),
                         self.handoff('handoff-rejected', 'one', 'local-quality', '素材质检 Bot', 'done', report=True)]
        self.handoffs[-1]['review'] = dict(decision='rejected', note='已退回旧报告。', at='2026-12-10T01:00:00Z')
        # A durable record is needed for the inline HandoffRecord to mount in the session.
        self.handoffs[2]['report'] = dict(type='text', version=1)
        self.context.route('**/api/**', self.api)

    def handoff(self, id, work, bot, name, status, report=False):
        data = dict(id=id, workId=work, botId=bot, botName=name, status=status, platform='',
                    instructions='核对本次作品。', result='', createdAt='2026-12-10T01:00:00Z', updatedAt='2026-12-10T02:00:00Z',
                    packet=dict(botProfile=dict(resultType='media-quality' if report else 'text'), assets=[]))
        if report:
            data['report'] = dict(type='media-quality', version=1, summary='机器检查完成。',
                                  checks=[dict(id='container', label='视频容器', status='passed', detail='结构完整。')], issues=[])
        return data

    def running(self):
        return {**{task['id']: 'handoff' for task in self.handoffs if task['status'] == 'running'},
                **{task['id']: 'receipt' for task in self.publish if task.get('receiptChecking')}}

    def catalog(self):
        active = sum(item['status'] in ['manual', 'queued', 'running'] for item in self.handoffs)
        review = sum(item['status'] == 'done' and bool(item.get('report')) and not item.get('review') for item in self.handoffs)
        return dict(works=self.works, platforms=[dict(id='xhs', name='小红书')], snapshots=[], agentTasks=self.publish,
                    agentVersion=str(self.version), runningSessions=self.running(), handoffSummary=dict(activeCount=active, awaitingReviewCount=review),
                    agentBots=[dict(id='pi-local', name='发布 Bot', status='ready', binding=None,
                                    profile=dict(purpose='准备多平台发布页。', resultType='text'))],
                    states=dict(prepared='已备稿', published='已发布'))

    def api(self, route):
        parsed = urlsplit(route.request.url)
        path = parsed.path.removeprefix('/api/')
        if route.request.method == 'POST':
            body = route.request.post_data_json
            self.posts.append((path, copy.deepcopy(body)))
            if path in self.hold_paths:
                self.held[path] = route
                return
            if path == 'agent/handoffs/repair':
                repaired = self.handoff('handoff-repaired', 'one', 'local-repair', '修复 Bot', 'done')
                repaired['packet']['botProfile']['resultType'] = 'media-repair'
                repaired['report'] = dict(type='media-repair', version=1, summary='已修复响度。', items=[])
                self.handoffs.insert(0, repaired)
                return route.fulfill(json=dict(handoff=repaired))
            if path == 'agent/reply':
                source = next(item for item in self.publish if item['id'] == body['id'])
                reply = body['reply']
                self.version += 1
                if reply in ('继续', '已登录，继续填写', '用最新素材继续原页', '上传了'):
                    source.update(awaitingUpload=False)
                    source.update(status='queued', statusLabel='等待自动启动', canResume=False, canCheckPublished=False)
                elif reply == '已发布，帮我核对':
                    source.update(status='awaiting_user', receiptChecking=True, canResume=False, canCheckPublished=False)
                elif reply == '已确认平台无草稿，可以重新上传。':
                    created = dict(source, id='task-retried', status='queued', statusLabel='等待自动启动',
                                   result=dict(retryOf=source['id'], retryDepth=1, userReply=reply, autoStart=True))
                    self.publish.append(created)
                    return route.fulfill(status=201, json=dict(created=created['id'], task=created, catalog=self.catalog()))
                source['result']['userReply'] = reply
                return route.fulfill(json=dict(task=source, catalog=self.catalog()))
            if path == 'agent/check-receipt':
                task = next(item for item in self.publish if item['id'] == body['id'])
                task.update(status='awaiting_user', canResume=False, canCheckPublished=False, receiptChecking=True)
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
            data = {'agent/handoff-bots': dict(bots=self.bots), 'agent/status': dict(version=str(self.version), runningSessions=self.running()),
                    'traffic-sync': dict(status='idle'), 'sticker-sync': dict(status='idle'),
                    'update': dict(currentVersion='test'), 'service': dict(version='test', activeTasks=0),
                    'agent/models': dict(models=[])}.get(path, {})
        route.fulfill(json=data)

    def visit(self, width=1440):
        self.page.set_viewport_size(dict(width=width, height=1000))
        self.page.goto(self.base + '/?qa=bot-workbench#agent')
        expect(self.page.locator('.agent-session-nav')).to_be_visible()
        expect(self.page.locator('.agent-session')).to_be_visible()
        self.open_session('task-ready')
        if not self.fail_feed:
            expect(self.session_button('handoff-quality')).to_be_visible()

    def session_button(self, id):
        return self.page.locator(f'[data-agent-session="{id}"]')

    def stream(self):
        return self.page.locator('.agent-session-stream')

    def head(self):
        return self.stream().locator('.agent-session-head')

    def assert_chat_first(self):
        expect(self.stream().locator('.agent-session-actions, .agent-reply details')).to_have_count(0)
        expect(self.page.get_by_role('button', name='任务详情', exact=True)).to_be_visible()
        expect(self.stream().locator('button').filter(has_text='继续原页')).to_have_count(0)
        for label in ('继续填写', '仅记录'):
            expect(self.stream().locator('button').filter(has_text=label)).to_have_count(0)
        expect(self.page.locator('.agent-task-details')).to_be_hidden()
        for label in ('立即核对', '手动登记回执', '取消', '核对已发', '移出'):
            expect(self.stream().get_by_role('button', name=label, exact=True)).to_have_count(0)

    def open_actions(self):
        actions = self.page.locator('.agent-task-details')
        if not actions.is_visible():
            self.page.get_by_role('button', name='任务详情', exact=True).click()
        expect(actions.locator('.sp-actions')).to_be_visible()
        return actions

    def send_reply(self, task, text):
        expected = dict(id=task['id'], reply=text, status=task['status'], updatedAt=task['updatedAt'])
        box = self.stream().locator('#agent-reply-input')
        box.fill(text)
        box.press('Enter')
        expect(box).to_have_value('')
        self.assertEqual(self.posts, [('agent/reply', expected)])
        self.assertEqual(self.errors, [])

    def report(self, id):
        return self.stream().locator(f'[data-bot-task="{id}"]')

    def open_session(self, id):
        self.session_button(id).click()
        expect(self.session_button(id)).to_have_attribute('aria-current', 'true')
        expect(self.stream()).to_be_visible()
        return self.stream()

    def filter_bot(self, name):
        picker = self.page.get_by_role('combobox', name='筛选 Bot')
        picker.click()
        self.page.get_by_role('option', name=name, exact=True).click()
        expect(picker).to_contain_text(name)

    def expect_group_counts(self, **counts):
        picker = self.page.get_by_role('combobox', name='任务状态', exact=True)
        picker.click()
        for label, count in counts.items():
            expect(self.page.get_by_role('option', name=f'{label} {count}', exact=True)).to_be_visible()
        self.page.keyboard.press('Escape')
        expect(picker).to_have_attribute('aria-expanded', 'false')

    def test_sidebar_search_status_and_bot_filters_scope_the_task_list(self):
        self.visit()
        search = self.page.get_by_role('searchbox', name='搜索任务')
        picker = self.page.get_by_role('combobox', name='任务状态')
        tasks = self.page.locator('[data-agent-session]')
        expect(tasks).to_have_count(8)
        search.fill('测试作品甲')
        expect(tasks).to_have_count(4)
        self.expect_group_counts(当前=4, 需人工处理=1, 待验收=1, 已结束=2)
        self.filter_bot('发布 Bot')
        expect(tasks).to_have_count(2)
        self.expect_group_counts(当前=2, 需人工处理=1, 已结束=1)
        picker.click()
        self.page.get_by_role('option', name='已结束 1', exact=True).click()
        expect(tasks).to_have_count(1)
        expect(self.session_button('task-done')).to_be_visible()
        search.fill('task-login')
        expect(tasks).to_have_count(0)
        self.filter_bot('素材质检 Bot')
        expect(search).to_have_value('task-login')
        search.clear()
        expect(self.session_button('handoff-rejected')).to_be_visible()
        expect(self.session_button('handoff-quality')).to_have_count(0)
        picker.click()
        self.page.get_by_role('option', name='当前 2', exact=True).click()
        expect(self.session_button('handoff-quality')).to_be_visible()
        expect(self.session_button('task-done')).to_have_count(0)
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])

    def test_unifies_bots_and_tasks_with_distinct_review_and_original_publish_controls(self):
        self.visit()
        expect(self.page.locator('#agent-badge')).to_have_text('1')
        self.expect_group_counts(当前=8, 待接单=0, 执行中=1, 需人工处理=3, 待验收=1, 已结束=3)
        self.open_session('handoff-quality')
        self.expect_group_counts(当前=8, 待验收=1)
        self.open_session('handoff-external')
        expect(self.session_button('handoff-external')).to_contain_text('测试作品乙')
        self.open_session('handoff-manual')
        expect(self.session_button('handoff-manual')).to_contain_text('临时校对')
        self.open_session('task-failed')
        self.expect_group_counts(当前=8, 需人工处理=3, 已结束=3)
        self.open_session('task-ready')

        # A publish session exposes only publish controls; the review form lives in the handoff report.
        expect(self.stream()).to_contain_text('待确认发布结果')
        expect(self.stream()).to_contain_text('已交还平台发布页。')
        self.assert_chat_first()
        actions = self.open_actions()
        for label in ('立即核对', '手动登记回执', '取消'):
            expect(actions.get_by_role('button', name=label, exact=True)).to_be_enabled()
        expect(self.stream().get_by_role('button', name='验收通过', exact=True)).to_have_count(0)
        self.open_session('handoff-quality')
        expect(self.report('handoff-quality')).to_contain_text('素材质检报告')
        expect(self.report('handoff-quality').get_by_role('textbox', name='验收备注', exact=True)).to_be_visible()
        expect(self.head().get_by_role('button', name='立即核对', exact=True)).to_have_count(0)

        self.open_session('task-ready')
        check = self.open_actions().get_by_role('button', name='立即核对', exact=True)
        check.click()
        checking = self.open_actions().get_by_role('button', name='正在核对', exact=True)
        expect(checking).to_be_visible()
        expect(checking).to_be_disabled()
        expect(self.session_button('task-ready')).to_contain_text('测试作品甲')
        expect(self.session_button('task-ready')).to_contain_text('正在核对')
        self.expect_group_counts(执行中=2, 需人工处理=2)
        self.assertEqual(self.posts, [('agent/check-receipt', {'id': 'task-ready', 'manualPublished': False})])
        self.assertEqual(self.errors, [])

    def test_quality_session_exposes_a_report_for_explicit_acceptance(self):
        self.visit()
        self.open_session('handoff-quality')
        expect(self.head().locator('strong')).to_have_text('测试作品甲')
        expect(self.head().get_by_role('button', name='立即核对', exact=True)).to_have_count(0)
        report = self.report('handoff-quality')
        expect(report).to_be_visible()
        expect(report).to_contain_text('机器检查完成。')
        report.locator('details[aria-label="已通过的检查项"] > summary').click()
        expect(report.get_by_text('视频容器', exact=True)).to_be_visible()
        expect(report.get_by_text('结构完整。', exact=True)).to_be_visible()
        report.get_by_role('textbox', name='验收备注', exact=True).fill('已人工观看确认。')
        report.get_by_role('button', name='验收通过', exact=True).click()
        expect(self.stream()).to_contain_text('验收通过：已人工观看确认。')
        expect(self.session_button('handoff-quality')).to_contain_text('已验收')
        expect(self.page.locator('#agent-badge')).to_have_text('1')
        self.expect_group_counts(待验收=0, 已结束=4)
        self.assertEqual(self.posts[-1], ('agent/handoffs/update', dict(id='handoff-quality', action='review', decision='accepted', note='已人工观看确认。')))
        # The accepted report still has to be usable on a narrow screen.
        self.page.set_viewport_size(dict(width=390, height=1000))
        expect(self.stream()).to_be_visible()
        expect(self.page.locator('#agent-reply-input')).to_be_visible()
        self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
        self.assertEqual(self.errors, [])

    def test_runs_quality_on_the_existing_handoff_and_waits_for_review(self):
        self.handoffs[0]['status'] = 'queued'
        # Keep an invalid report so the inline record still mounts; execution replaces it.
        self.handoffs[0]['report'] = {}
        self.visit()
        self.open_session('handoff-quality')
        report = self.report('handoff-quality')
        expect(report.get_by_role('button', name='执行质检', exact=True)).to_be_enabled()
        report.get_by_role('button', name='执行质检', exact=True).click()
        expect(report).to_contain_text('素材质检报告')
        expect(report.get_by_role('button', name='验收通过', exact=True)).to_be_visible()
        expect(report.get_by_role('button', name='执行质检', exact=True)).to_have_count(0)
        expect(self.session_button('handoff-quality')).to_contain_text('待验收')
        self.assertEqual(self.posts, [('agent/handoffs/quality', dict(id='handoff-quality'))])
        self.assertIsNone(self.handoffs[0].get('review'))
        self.assertEqual(self.errors, [])

    def test_quality_pending_allows_repair_and_publication_with_independent_task_state_and_focus(self):
        quality_path = 'agent/handoffs/quality'
        repair_path = 'agent/handoffs/repair'
        publish_path = 'agent/check-receipt'
        self.hold_paths = {quality_path, repair_path, publish_path}
        self.handoffs[0].update(status='queued', report={})
        source = self.handoffs[-1]
        source['report']['issues'] = [dict(id='loudness', severity='error', message='整体响度过低。')]
        self.bots.append(dict(id='local-repair', name='修复 Bot', enabled=True,
                              profile=dict(purpose='修复素材。', resultType='media-repair')))
        existing = self.handoff('handoff-existing-repair', 'one', 'local-repair', '修复 Bot', 'done')
        existing['packet']['botProfile']['resultType'] = 'media-repair'
        existing['report'] = dict(type='media-repair', version=1, summary='旧修复结果。', items=[])
        self.handoffs.append(existing)
        self.visit()
        self.open_session('handoff-quality')
        self.report('handoff-quality').get_by_role('button', name='执行质检', exact=True).click()
        busy_quality = self.report('handoff-quality').get_by_role('button', name='执行质检中…', exact=True)
        expect(busy_quality).to_be_disabled()
        busy_quality.click(force=True)
        # A pending POST has no server confirmation of a running quality worker yet.
        expect(self.session_button('handoff-quality')).to_contain_text('等待更新')
        expect(self.session_button('handoff-quality').locator('.sp-spinner')).to_have_count(0)

        # Repair belongs to local-repair even though its source is a quality report.
        self.session_button('handoff-rejected').click()
        source_report = self.report('handoff-rejected')
        expect(source_report.locator('.handoff-record')).not_to_have_attribute('aria-busy', 'true')
        repair = source_report.get_by_role('button', name='交给修复 Bot', exact=True)
        expect(repair).to_be_enabled()
        repair.click()
        busy_repair = source_report.get_by_role('button', name='正在交给修复 Bot…', exact=True)
        expect(busy_repair).to_be_disabled()
        busy_repair.click(force=True)
        # A pending POST has no server confirmation of a running quality worker yet.
        expect(self.session_button('handoff-quality')).to_contain_text('等待更新')
        expect(self.session_button('handoff-quality').locator('.sp-spinner')).to_have_count(0)
        self.open_session('handoff-existing-repair')
        old_repair = self.report('handoff-existing-repair')
        expect(old_repair.locator('.handoff-record')).not_to_have_attribute('aria-busy', 'true')
        expect(old_repair.get_by_role('button', name='用修复结果重新质检', exact=True)).to_be_enabled()
        expect(old_repair.get_by_role('button', name='正在重新质检…', exact=True)).to_have_count(0)
        # A second local-quality action is rejected while that Bot owns the pending write.
        old_repair.get_by_role('button', name='用修复结果重新质检', exact=True).click()
        self.assertEqual([path for path, _ in self.posts], [quality_path, repair_path])

        self.open_session('task-ready')
        check = self.open_actions().get_by_role('button', name='立即核对', exact=True)
        expect(check).to_be_enabled()
        check.click()
        expect(check).to_be_disabled()
        check.click(force=True)
        self.assertEqual([path for path, _ in self.posts], [quality_path, repair_path, publish_path])
        self.assertEqual(set(self.held), self.hold_paths)
        self.assertEqual(self.posts[0][1], dict(id='handoff-quality'))
        self.assertEqual(self.posts[1][1]['id'], 'handoff-rejected')
        self.assertEqual(self.posts[2][1], dict(id='task-ready', manualPublished=False))

        # Completing an unrelated request must preserve the open dialog, form DOM and focus.
        self.page.get_by_role('button', name='管理 Bot', exact=True).click()
        dialog = self.page.get_by_role('dialog', name='管理 Bot', exact=True)
        name = dialog.locator('.accounts-add input')
        name.fill('未提交的新 Bot')
        name.evaluate("el => { el.dataset.scopedWriteFocus = 'kept' }")
        self.handoffs[0].update(status='done', report=self.handoff('x', 'one', None, '', 'done', report=True)['report'])
        with self.page.expect_response(lambda response: response.url.endswith('/' + quality_path)):
            self.held.pop(quality_path).fulfill(json=dict(handoff=self.handoffs[0]))
        expect(self.session_button('handoff-quality')).to_contain_text('待验收')
        expect(self.session_button('task-ready')).to_have_attribute('aria-current', 'true')
        expect(dialog).to_be_visible()
        expect(name).to_be_focused()
        expect(name).to_have_value('未提交的新 Bot')
        expect(name).to_have_attribute('data-scoped-write-focus', 'kept')
        dialog.get_by_role('button', name='关闭 Bot 管理', exact=True).click()
        expect(check).to_be_disabled()

        self.open_session('handoff-quality')
        expect(self.session_button('handoff-quality')).to_contain_text('待验收')
        self.session_button('handoff-rejected').click()
        expect(busy_repair).to_be_disabled()
        expect(source_report.locator('.handoff-record')).not_to_have_attribute('aria-busy', 'true')
        self.open_session('task-ready')
        self.open_actions()
        reply = self.page.locator('#agent-reply-input')
        reply.fill('保留当前输入和焦点。')
        repaired = self.handoff('handoff-repaired', 'one', 'local-repair', '修复 Bot', 'done')
        repaired['packet']['botProfile']['resultType'] = 'media-repair'
        repaired['report'] = dict(type='media-repair', version=1, summary='已修复响度。', items=[])
        self.handoffs.append(repaired)
        with self.page.expect_response(lambda response: response.url.endswith('/' + repair_path)) as response:
            self.held.pop(repair_path).fulfill(json=dict(handoff=repaired))
        self.assertEqual(response.value.json()['handoff']['id'], repaired['id'])
        self.page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))')
        current = self.page.locator('[data-agent-session][aria-current=true]')
        with self.subTest(stage='后台修复完成后保留发布会话和输入焦点'):
            expect(current).to_have_attribute('data-agent-session', 'task-ready')
            expect(reply).to_be_focused()
            expect(reply).to_have_value('保留当前输入和焦点。')
        # Keep checking the original draft and pending receipt even after an unexpected switch.
        if current.get_attribute('data-agent-session') != 'task-ready':
            self.open_session('task-ready')
            self.open_actions()
            reply.focus()
        expect(reply).to_have_value('保留当前输入和焦点。')
        expect(check).to_be_disabled()
        self.publish[0]['receiptChecking'] = True
        self.version += 1
        self.held.pop(publish_path).fulfill(json=dict(task=self.publish[0], catalog=self.catalog()))
        expect(self.page.locator('.agent-task-details').get_by_role('button', name='正在核对', exact=True)).to_be_disabled()
        expect(reply).to_be_focused()
        expect(reply).to_have_value('保留当前输入和焦点。')
        self.open_session('handoff-repaired')
        expect(self.session_button('handoff-repaired')).to_be_visible()
        self.assertEqual(len(self.posts), 3)
        self.assertEqual(self.errors, [])

    def test_manual_handoff_cancels_the_existing_record_and_pending_review_notes_survive_polling(self):
        self.page.clock.install()
        self.visit()
        self.open_session('handoff-quality')
        quality = self.report('handoff-quality')
        note = quality.get_by_role('textbox', name='验收备注', exact=True)
        expect(note).to_be_visible()
        note.fill('保留未提交的复核记录。')
        expect(note).to_be_focused()
        # A catalog version bump makes the worker feed reload. The updated report must not
        # remount the pending review form or discard what the user typed into it.
        self.handoffs[0]['report']['summary'] = '新返回的处理结果。'
        self.version += 1
        self.page.clock.fast_forward(3001)
        expect(note).to_be_focused()
        expect(note).to_have_value('保留未提交的复核记录。')
        # Polling is idle while a form has focus; the refresh lands only after blur.
        expect(quality).not_to_contain_text('新返回的处理结果。')
        self.page.locator('.agent-session-head strong').click()
        expect(note).not_to_be_focused()
        self.page.clock.fast_forward(3001)
        expect(quality).to_contain_text('新返回的处理结果。')
        expect(note).to_have_value('保留未提交的复核记录。')
        expect(self.session_button('handoff-quality')).to_contain_text('待验收')

        self.open_session('handoff-manual')
        manual = self.report('handoff-manual')
        expect(manual.get_by_role('button', name='取消交接', exact=True)).to_be_enabled()
        manual.get_by_role('button', name='取消交接', exact=True).click()
        expect(self.session_button('handoff-manual')).to_contain_text('已取消')
        expect(manual.get_by_role('button', name='取消交接', exact=True)).to_have_count(0)
        self.assertEqual(self.posts, [('agent/handoffs/update', dict(id='handoff-manual', status='cancelled'))])
        self.assertEqual(self.errors, [])

    def test_expired_worker_lease_refreshes_without_a_catalog_version_change(self):
        self.page.clock.install()
        self.visit()
        self.open_session('handoff-external')
        expect(self.session_button('handoff-external')).to_contain_text('处理中')
        expect(self.session_button('handoff-external')).to_contain_text('测试作品乙')
        self.expect_group_counts(执行中=1, 待接单=0)
        expect(self.page.locator('.sp-running .sp-spinner')).to_have_count(1)
        expect(self.session_button('handoff-external').locator('.sp-spinner')).to_be_visible()
        self.handoffs[1]['status'] = 'queued'
        self.page.locator('.agent-session-head strong').click()
        self.page.clock.fast_forward(15_001)
        expect(self.session_button('handoff-external')).to_contain_text('待接单')
        self.expect_group_counts(执行中=0, 待接单=1)
        expect(self.page.locator('#agent-badge')).to_be_hidden()
        expect(self.page.locator('.sp-spinner')).to_have_count(0)
        expect(self.session_button('handoff-external')).to_contain_text('文案整理 Bot')
        expect(self.page.get_by_role('combobox', name='筛选 Bot')).to_contain_text('全部 Bot')
        expect(self.stream()).to_contain_text('交接给 文案整理 Bot')
        self.assertEqual(self.version, 1)
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])

    def interrupted(self, stale=False):
        task = self.publish[0]
        task.update(status='failed', canResume=True, canCheckPublished=True, materialChanged=stale)
        task['result'].update(message='填表超过时限未完成，已保留原页。', taskSpaceId=12, pageLabel='p2',
                              model=dict(provider='test', id='selected'))
        return task

    def test_interrupted_task_checks_manual_publication_on_the_original_id_without_starting_preparation(self):
        self.interrupted()
        self.visit()
        self.open_session('task-ready')
        expect(self.stream()).to_contain_text('填表超过时限未完成，已保留原页。')
        self.assert_chat_first()
        actions = self.open_actions()
        expect(self.stream().locator('[data-agent-model]')).to_be_enabled()
        for label in ('移出',):
            expect(actions.get_by_role('button', name=label, exact=True)).to_be_enabled()
        check = actions.get_by_role('button', name='核对已发', exact=True)
        expect(check).to_be_enabled()
        check.click()
        expect(check).to_have_count(0)
        expect(actions.get_by_role('button', name='正在核对', exact=True)).to_be_disabled()
        # The receipt check keeps the original task id and moves it to the running group.
        self.expect_group_counts(执行中=2, 需人工处理=2)
        self.assertEqual(self.posts, [('agent/check-receipt', dict(id='task-ready', manualPublished=True))])
        self.assertEqual(len(self.publish), 4)
        self.assertEqual(self.errors, [])

    def test_original_upload_pause_waits_for_short_reply(self):
        task = self.interrupted()
        task.update(statusLabel='待确认上传', awaitingUpload=True, canResume=False, canCheckPublished=False)
        self.visit()
        self.open_session(task['id'])
        self.expect_group_counts(需人工处理=3, 已结束=3)
        expect(self.stream()).to_contain_text('待确认上传')
        self.send_reply(task, '上传了')
        self.expect_group_counts(待接单=1, 需人工处理=2)

    def test_typed_continue_resumes_original_task(self):
        for status in ('awaiting_login', 'failed'):
            for text in ('继续', '已登录，继续填写', '用最新素材继续原页'):
                with self.subTest(status=status, text=text):
                    self.posts.clear()
                    task = self.interrupted(stale=text.startswith('用最新素材'))
                    task.update(status=status, statusLabel='待登录' if status == 'awaiting_login' else '失败',
                                canResume=status == 'failed', canCheckPublished=status == 'failed')
                    # A hash-only navigation would retain the previous case's queued catalog.
                    self.page.goto('about:blank')
                    self.visit()
                    self.open_session(task['id'])
                    self.assert_chat_first()
                    self.send_reply(task, text)
                    self.expect_group_counts(待接单=1, 需人工处理=2)
                    expect(self.session_button(task['id'])).to_contain_text('等待自动启动')
                    self.assertEqual(len(self.publish), 4)
                    self.assertEqual(task['result']['model'], dict(provider='test', id='selected'))

    def test_typed_publication_check_updates_original_task(self):
        task = self.interrupted()
        self.visit()
        self.open_session(task['id'])
        self.assert_chat_first()
        self.send_reply(task, '已发布，帮我核对')
        self.expect_group_counts(执行中=2, 需人工处理=2)
        expect(self.open_actions().get_by_role('button', name='正在核对', exact=True)).to_be_disabled()
        self.assertEqual(len(self.publish), 4)

    def test_failed_task_question_stays_in_conversation(self):
        self.visit()
        self.open_session('task-failed')
        self.assert_chat_first()
        question = '为什么上传失败？'
        self.send_reply(self.publish[3], question)
        expect(self.stream()).to_contain_text(question)
        expect(self.session_button('task-failed')).to_contain_text('失败')
        self.assertEqual(len(self.publish), 4)

    def test_failed_task_explicit_retry_keeps_the_original_record(self):
        self.visit()
        self.open_session('task-failed')
        self.assert_chat_first()
        self.send_reply(self.publish[3], '已确认平台无草稿，可以重新上传。')
        expect(self.page.locator('#agent-retry')).to_have_count(0)
        expect(self.session_button('task-retried')).to_be_visible()
        expect(self.session_button('task-failed')).to_be_visible()
        expect(self.stream()).to_contain_text('素材版本不一致，无法确认上传。')
        self.assertEqual(self.publish[-1]['result']['userReply'], '已确认平台无草稿，可以重新上传。')
        self.assertEqual(len(self.publish), 5)
        self.assertEqual(self.errors, [])

    def test_failed_global_read_keeps_original_publish_tasks_and_does_not_claim_zero_total(self):
        self.fail_feed = True
        self.visit()
        expect(self.page.get_by_text('无法读取交接任务：隔离测试读取失败。', exact=True)).to_be_visible()
        expect(self.session_button('task-ready')).to_be_visible()
        expect(self.stream()).to_contain_text('已交还平台发布页。')
        expect(self.open_actions().get_by_role('button', name='立即核对', exact=True)).to_be_enabled()
        expect(self.page.get_by_text('当前筛选下暂无任务。', exact=True)).to_have_count(0)
        self.expect_group_counts(当前=4, 执行中=0, 需人工处理=2, 待验收=0, 已结束=2)
        self.open_session('task-failed')
        self.expect_group_counts(已结束=2)
        expect(self.stream()).to_contain_text('素材版本不一致，无法确认上传。')
        expect(self.page.locator('#agent-badge')).to_have_text('1')
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])


if __name__ == '__main__':
    unittest.main()
