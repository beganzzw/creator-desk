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
        if urlsplit(os.environ['DESK_TEST_URL']).port == 8789:
            raise ValueError('Use an isolated preview')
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
                            agentBots=[dict(id='pi-local', name='发布 Bot', status='ready', binding=None)],
                            states={'prepared': '已备稿', 'published': '已发布'})
        self.context.route('**/api/**', self.api)

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def api(self, route):
        endpoint = urlsplit(route.request.url).path.removeprefix('/api/')
        if route.request.method == 'POST':
            self.posts.append((endpoint, route.request.post_data_json))
            if endpoint == 'agent/task-model':
                self.task['result']['model'] = route.request.post_data_json['model']
            result = self.catalog if endpoint == 'plans' else dict(catalog=self.catalog, id='one')
        elif endpoint == 'catalog':
            self.reads += 1
            result = self.catalog
        else:
            result = {'agent/models': {'models': [{'provider': 'test', 'id': 'local'}]},
                      'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []},
                      'accounts': {'accounts': [dict(platform='xhs', account='小红书账号'), dict(platform='douyin', account='抖音账号')]},
                      'creative-drafts': {'items': []}, 'publish': {'platform': self.platforms[0]}, 'traffic-sync': {'status': 'idle'}}.get(endpoint, {})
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

    def records(self):
        detail = self.dialog('detail')
        detail.get_by_role('tab', name='发布', exact=True).click()
        return detail

    def test_default_direct_to_chrome_without_bot_picker(self):
        self.visit('overview')
        expect(self.page.get_by_role('button', name='交给发布 Bot')).to_have_count(0)
        self.page.get_by_role('button', name='查看档案', exact=True).click()
        self.dialog('detail').get_by_role('button', name='AI 草稿', exact=True).click()
        expect(self.dialog('detail').get_by_role('tab', name='作品', exact=True)).to_have_attribute('aria-selected', 'true')
        self.dialog('detail').get_by_role('button', name='选择平台发布').click()
        dialog = self.dialog('agent-enqueue')
        expect(dialog.get_by_role('group', name='发布方式')).to_have_count(0)
        expect(dialog.locator('[data-method=manual][data-launch]')).to_be_visible()
        self.assertEqual(self.posts, [])

    def test_takeover_and_manual_booking(self):
        self.catalog['states'].update(planned='已排期', booked='已预约（手动登记）')
        self.task.update(platform='xhs', status='awaiting_login', updatedAt='now', result=dict(waitReason='upload', expectedAccount='小红书账号',schedule=dict(at='2099-12-16T08:00',state='requested')))
        self.visit('distribution')
        self.page.locator('[data-work="one"]').last.click()
        self.records().locator('[data-edit][data-channel=xhs]').click()
        form=self.dialog('plan').locator('#plan-form')
        expect(form.locator('[name=scheduledAt]')).to_have_value('2099-12-16T08:00')
        form.locator('[name=status]').select_option('published')
        form.locator('[name=publishedAt]').fill('2099-12-17T09:00')
        form.get_by_text('改为登记预约').click()
        expect(form.locator('[name=status]')).to_have_value('booked')
        expect(form.locator('[name=scheduledAt]')).to_have_value('2099-12-17T09:00')
        form.locator('[type=submit]').click()
        self.assertFalse(self.posts)
        form.locator('[name=takeover]').check()
        if os.environ.get('TAKEOVER_SHOT'): self.page.locator('#plan').screenshot(path=os.environ['TAKEOVER_SHOT'])
        form.locator('[type=submit]').click()
        self.dialog('detail')
        data=self.posts[0][1]
        self.assertEqual(data['takeover'],dict(id='task',status='awaiting_login',updatedAt='now',at='2099-12-16T08:00',state='requested'))
        self.assertEqual(data['account'],'小红书账号')
        self.assertNotIn('publishedAt',data)

    def test_moderated_booking_keeps_both_observations(self):
        self.catalog['states']['booked']='已预约'
        self.visit('distribution')
        self.page.locator('[data-work="one"]').last.click()
        self.records().locator('[data-edit][data-channel]').click()
        form = self.dialog('plan').locator('#plan-form')
        form.locator('[name=status]').select_option('booked')
        form.locator('[name=scheduledAt]').fill('2099-12-16T08:00')
        form.locator('[name=uploadStatus]').select_option('uploaded')
        form.locator('[name=reviewStatus]').select_option('reviewing')
        form.locator('[type=submit]').click()
        self.records()
        self.assertEqual([self.posts[0][1][k] for k in ['status','uploadStatus','reviewStatus','scheduledAt']],
                         ['booked','uploaded','reviewing','2099-12-16T08:00'])

    def test_edit_refresh_save_and_remove_return_to_detail(self):
        self.page.clock.install()
        self.visit('distribution')
        trigger = self.page.locator('[data-work="one"]').last
        trigger.click()
        self.records().locator('[data-edit][data-channel]').click()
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
        detail = self.records()
        self.assertEqual(self.posts[0], ('plans', dict(workId='one', platform='xhs', status='prepared',
                                                     scheduledAt='', account='', platformTitle='', url='', note='手填草稿')))
        detail.locator('[data-edit][data-channel]').click()
        self.dialog('plan').locator('#remove-plan').click()
        self.dialog('detail').locator('[data-close]').click()
        expect(trigger).to_be_focused()
        self.assertTrue(self.posts[1][1]['remove'])
        self.assertEqual(len(self.posts), 2)

    def test_manual_receipt_limits_account_choices_to_selected_platform(self):
        self.visit('distribution')
        self.page.locator('[data-work="one"]').last.click()
        self.records().locator('[data-edit][data-channel]').click()
        form = self.dialog('plan').locator('#plan-form')
        account = form.get_by_role('combobox', name='平台账号', exact=True)
        account.click()
        expect(self.page.get_by_role('option', name='小红书账号', exact=True)).to_have_count(1)
        expect(self.page.get_by_role('option', name='抖音账号', exact=True)).to_have_count(0)
        self.page.get_by_role('option', name='小红书账号', exact=True).click()
        form.locator('select[name=platform]').select_option('douyin')
        expect(form.locator('input[name=account]')).to_have_value('')
        account.click()
        expect(self.page.get_by_role('option', name='小红书账号', exact=True)).to_have_count(0)
        self.page.get_by_role('option', name='抖音账号', exact=True).click()
        form.locator('select[name=status]').select_option('published')
        form.locator('input[name=publishedAt]').fill('2026-12-11T18:00')
        form.locator('[type=submit]').click()
        self.dialog('detail')
        self.assertEqual(self.posts[-1][1]['account'], '抖音账号')
        self.assertEqual(self.posts[-1][1]['platform'], 'douyin')

    def test_create_enqueue_and_model_forms(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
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
        self.page.get_by_role('option', name='发布 Bot', exact=True).click()
        instructions = handoff.locator('[name=instructions]')
        expect(instructions).not_to_have_attribute('required', '')
        expect(handoff.get_by_role('button', name='选择发布平台', exact=True)).to_be_enabled()
        instructions.fill('  核对字幕  ')
        for close in ('back', 'escape'):
            handoff.get_by_role('button', name='选择发布平台', exact=True).click()
            enqueue = self.dialog('agent-enqueue')
            expect(enqueue).to_have_accessible_name('交接给 发布 Bot')
            expect(enqueue.locator('[name=note]')).to_have_value('核对字幕')
            if close == 'back':
                enqueue.get_by_role('button', name='返回交接', exact=True).click()
            else:
                enqueue.press('Escape')
            handoff = self.dialog('handoff')
            expect(handoff.get_by_role('combobox', name='接收 Bot', exact=True)).to_contain_text('发布 Bot')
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
        for status in ('queued', 'awaiting_login'):
            self.task.update(status=status, canResume=status == 'awaiting_login', result={}, botId='pi-local', updatedAt=self.now)
            before = len(self.posts)
            self.visit('agent')
            self.page.reload()
            session = self.page.locator('[data-agent-session="task"]')
            session.click()
            expect(session).to_have_attribute('aria-current', 'true')
            trigger = self.page.locator('.task-composer [data-agent-model="task"]')
            expect(trigger).to_be_enabled()
            trigger.click()
            self.page.get_by_role('option', name='local · test', exact=True).click()
            expect(trigger).to_be_enabled()
            expect(trigger).to_contain_text('local · test')
            expect(self.page.get_by_role('dialog')).to_have_count(0)
            self.assertEqual(self.posts[before:], [('agent/task-model', dict(id='task', status=status, updatedAt=self.now,
                                                                           previous=None, model=dict(provider='test', id='local')))])

    def test_schedule_per_platform_and_reset_without_early_dispatch(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.catalog['agentTasks'] = []
        self.work['channels']['douyin'] = {'status': 'prepared'}
        self.visit('overview')
        self.page.get_by_role('button', name='交给发布 Bot').click()
        dialog = self.dialog('agent-enqueue')
        expect(dialog.get_by_role('button', name='发布 Bot', exact=True)).to_have_attribute('aria-pressed', 'true')
        expect(dialog.locator('.ps-edit')).to_have_count(0)
        expect(dialog.get_by_role('button', name='立即发布', exact=True)).to_have_attribute('aria-pressed', 'true')
        dialog.get_by_role('button', name='定时发布', exact=True).click()
        day = dialog.get_by_label('统一日期').input_value()
        dialog.get_by_label('统一时间').fill('18:30')
        def override():
            dialog.get_by_role('button', name='抖音发布时间').click()
            editor = self.page.locator('#schedule-editor')
            editor.get_by_label('平台时间').fill('20:05')
            editor.get_by_role('button', name='保存时间').click()
            expect(editor).to_have_count(0)
        override()
        expect(dialog.locator('.ps-slot')).to_have_count(2)
        dialog.get_by_role('button', name='全部跟随统一时间').click()
        expect(dialog.locator('.ps-slot')).to_have_count(1)
        override()
        dialog.get_by_label('统一时间').fill('19:15')
        dialog.get_by_role('button', name='手动发布（Chrome 插件）').click()
        expect(dialog.locator('input[name=platforms]:checked')).to_have_count(1)
        dialog.locator('input[value=douyin]').check()
        expect(dialog.locator('[data-launch]')).to_have_attribute('data-schedule', day + 'T19:15')
        dialog.get_by_role('button', name='发布 Bot', exact=True).click()
        expect(dialog.locator('.ps-slot')).to_have_count(2)
        self.assertEqual(self.posts, [])
        dialog.locator('#agent-enqueue-submit').click()
        expect(dialog).to_have_count(0)
        self.assertEqual(len(self.posts), 1)
        self.assertEqual(self.posts[0][1]['schedules'], {'xhs': day+'T19:15', 'douyin': day+'T20:05'})

    def test_overview_enqueues_selected_work_only_after_submit(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.visit('overview')
        self.page.get_by_role('button', name='交给发布 Bot').click()
        dialog = self.dialog('agent-enqueue')
        dialog.locator('[name=note]').fill('保留定时设置')
        self.assertEqual(self.posts, [])
        dialog.locator('#agent-enqueue-submit').click()
        expect(dialog).to_have_count(0)
        self.assertEqual(self.posts, [('agent/tasks', dict(workId='one', platforms=['xhs'], autoStart=True, model=None, note='保留定时设置'))])

    def test_handoff_includes_all_platforms_and_restores_preview(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.platforms.append(dict(id='youtube', name='YouTube'))
        self.catalog['agentBots'][0]['binding'] = dict(account='测试频道', channelId='UC' + 'a' * 22)
        for status in ('prepared', 'published', None):
            self.work['channels'] = {item['id']: {'status': status} for item in self.platforms} if status else {}
            for view in ('overview', 'distribution', 'archive'):
                with self.subTest(status=status, view=view):
                    self.visit(view)
                    self.page.reload()
                    if view == 'overview':
                        trigger = self.page.get_by_role('button', name='交给发布 Bot', exact=True)
                        trigger.click()
                        enqueue = self.dialog('agent-enqueue')
                        expect(enqueue).to_have_accessible_name('交给发布 Bot')
                        expect(enqueue.locator('#agent-enqueue-form')).to_have_attribute('data-work-id', 'one')
                        expect(enqueue.locator('[name=note]')).to_have_value('')
                        expect(enqueue.get_by_role('combobox', name='接收 Bot')).to_have_count(0)
                        expect(self.page.locator('#handoff')).to_have_count(0)
                        if status == 'published':
                            expect(enqueue.locator('[type=submit]')).to_be_disabled()
                        elif status == 'prepared':
                            expect(enqueue.locator('[value=xhs]')).to_be_checked()
                            expect(enqueue.locator('[value=douyin]')).to_be_disabled()
                        enqueue.get_by_role('button', name='取消', exact=True).click()
                        expect(trigger).to_be_focused()
                        continue
                    trigger = self.page.locator('[data-handoff-work=one]')
                    if status == 'published' and view == 'distribution':
                        expect(trigger).to_have_count(0)
                        self.page.get_by_role('button', name='已归档 (1)', exact=True).click()
                        self.page.locator('[data-work-menu=one]').click()
                        expect(self.page.get_by_role('menu')).to_be_visible()
                        expect(trigger).to_have_count(0)
                        continue
                    more = self.page.locator('[data-work-menu=one]')
                    more.click()
                    expect(trigger).to_have_count(1)
                    expect(trigger).to_have_accessible_name('交接给 Bot')
                    self.assertIsNone(trigger.get_attribute('title'))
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
                    expect(more).to_be_focused()
        self.assertEqual(self.posts, [])

        self.page.locator('.archive-card .work-title-btn[data-work=one]').click()
        detail = self.dialog('detail')
        detail.locator('[name=material-platform][value=youtube]').check()
        expect(detail.locator('[data-handoff-work]')).to_have_count(1)
        expect(detail.locator('[data-agent-pick]')).to_have_count(0)
        detail.locator('[data-handoff-work]').click()
        handoff = self.dialog('handoff')
        handoff.get_by_role('combobox', name='接收 Bot', exact=True).click()
        self.page.get_by_role('option', name='发布 Bot', exact=True).click()
        handoff.get_by_role('button', name='选择发布平台', exact=True).click()
        enqueue = self.dialog('agent-enqueue')
        expect(enqueue).to_have_accessible_name('交接给 发布 Bot')
        expect(enqueue.locator('[name=platforms]')).to_have_count(3)
        expect(enqueue.locator('[value=xhs]')).to_be_enabled()
        expect(enqueue.locator('[value=douyin]')).to_be_disabled()
        expect(enqueue.locator('[name=note]')).to_have_value('')
        expect(enqueue.locator('[type=submit]')).to_be_disabled()
        enqueue.locator('[value=youtube]').check()
        enqueue.locator('[type=submit]').click()
        detail = self.dialog('detail')
        expect(detail).to_have_attribute('data-work-id', 'one')
        expect(detail.locator('[name=material-platform][value=youtube]')).to_be_checked()
        self.assertEqual(self.posts, [('agent/tasks', dict(workId='one', platforms=['youtube'], note='',
                                                         autoStart=True, model=None))])

    def test_platform_materials_preview_reset_and_conflict(self):
        self.work['video'] = dict(href='/asset/base', title='通用成片')
        self.work['cover'] = dict(href='/asset/shared', title='封面')
        self.work['channels']['xhs'].update(video=dict(href='/asset/cut', title='专剪'))
        paths = dict(video='文件/视频.mp4', cover='文件/图片.png', copy='文件/文案.md')
        self.work['platformMaterials'] = dict(xhs=dict(paths=paths,
            video=dict(href='/asset/selected'), cover=dict(href='/asset/cover'),
            copy=dict(href='/asset/copy'), copyText='标题：选定的标题\n正文：选定的文案'))
        self.context.route('**/asset/**', lambda r: r.fulfill(status=204))
        self.visit('archive')
        self.page.locator('.archive-card .work-title-btn[data-work=one]').click()
        detail = self.dialog('detail')
        expect(detail.get_by_role('group', name='作品版本')).to_have_count(0)
        for site,video,cover in [('xhs','selected','cover'),('douyin','base','shared'),('xhs','selected','cover')]:
            detail.locator(f'[name=material-platform][value={site}]').check()
            expect(detail.locator('.material-files')).to_have_count(1)
            expect(detail.locator('video')).to_have_attribute('src', '/asset/'+video)
            expect(detail.locator('video')).to_have_attribute('poster', '/asset/'+cover)
        expect(detail.locator('.platform-body')).to_have_text('选定的文案')

        def save(route):
            body = route.request.post_data_json
            self.posts.append(('work-materials',body))
            files = self.work['platformMaterials']['xhs']
            if len(self.posts) == 1:
                files['paths'] = dict(paths, cover='已更换.png')
                return route.fulfill(status=409,json={'error':'素材已更新'})
            files.update(paths=body['paths'],video=None)
            route.fulfill(json=self.catalog)
        self.context.route('**/api/work-materials', save)
        detail.get_by_role('button', name='设置素材路径').click()
        form = self.dialog('material-paths')
        expect(form.get_by_role('button',name='保存素材路径')).to_be_disabled()
        form.get_by_role('button', name='成片恢复默认').click()
        form.get_by_role('button', name='保存素材路径').click()
        expect(form.get_by_role('button', name='保存素材路径')).to_be_disabled()
        form.get_by_role('button', name='放弃草稿，载入最新路径').click()
        expect(form.locator('[name=cover]')).to_have_value('已更换.png')
        form.get_by_role('button', name='成片恢复默认').click()
        form.get_by_role('button', name='保存素材路径').click()
        expect(self.dialog('detail').locator('video')).to_have_attribute('src','/asset/cut')
        self.assertEqual(self.posts, [('work-materials',dict(workId='one',platform='xhs',
            paths=dict(old,video=''),expectedPaths=old)) for old in (paths,dict(paths,cover='已更换.png'))])

    def test_help_cancel_and_escape_pop_one_level(self):
        self.visit('archive')
        opener = self.page.locator('.archive-card .work-title-btn[data-work=one]')
        opener.click()
        self.dialog('detail').get_by_role('button', name='选择平台发布').click()
        publish = self.dialog('agent-enqueue')
        publish.locator('[data-launch]').focus()
        self.page.keyboard.press('Tab')
        expect(publish.locator('.close-button')).to_be_focused()
        self.page.keyboard.press('Shift+Tab')
        expect(publish.locator('[data-launch]')).to_be_focused()
        publish.locator('[data-launch]').press('Enter')
        self.dialog('publish-help').locator('footer [data-close]').click()
        self.dialog('agent-enqueue').press('Escape')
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
        for timed in (False, True):
            self.page.goto(f'http://localhost:8789/?work=one&timed={int(timed)}#archive')
            self.dialog('detail').get_by_role('button', name='选择平台发布').click()
            publish = self.dialog('agent-enqueue')
            publish.locator('input[value=douyin]').check()
            expected = dict(type='startPublish', workId='one', platform='douyin')
            if timed:
                publish.get_by_role('button', name='定时发布').click()
                day = publish.get_by_label('统一日期').input_value()
                publish.get_by_label('统一时间').fill('18:35')
                expected.update(method='manual', scheduledAt=day + 'T18:35', materialKey='')
            self.assertEqual(self.page.evaluate("calls.filter(msg=>msg.type!=='checkLocalVersion')"), [])
            publish.locator('button[data-launch][data-channel=douyin]').click()
            self.dialog('detail')
            self.assertEqual(self.page.evaluate("calls.filter(msg=>msg.type!=='checkLocalVersion')"), [expected])
            self.assertEqual(self.posts, [])

    def test_review_drawer_displays_new_snapshot_during_regular_poll(self):
        self.work['channels'] = {'douyin': {'status': 'published', 'publishedAt': self.now}}
        metrics = {'播放次数': 17}
        self.catalog['snapshots'] = [dict(workId='one', platform='douyin', capturedAt=self.now, metrics=metrics)]
        self.page.clock.install()
        self.visit('analytics?view=performance')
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
