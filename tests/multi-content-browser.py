"""DESK_TEST_URL must point to an isolated build. No live API or asset access."""
import os
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class MultiContent(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = os.environ['DESK_TEST_URL'].rstrip('/')
        url = urlsplit(cls.base)
        if url.hostname not in ('127.0.0.1', 'localhost') or url.port == 8789:
            raise ValueError('Use an isolated frontend')
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.getenv('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.context = self.browser.new_context(service_workers='block', viewport=dict(width=1360, height=960))
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.errors, self.posts = [], []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.page.set_default_timeout(6000)
        platforms = [dict(id='xhs', name='小红书'), dict(id='wechat', name='微信公众号')]
        for item in platforms[:]:
            for kind, label in [('image_set', '图文'), ('article', '文章')]:
                platforms.append(dict(id=item['id'] + '__' + kind, name=item['name'] + ' · ' + label,
                                      basePlatform=item['id'], contentType=kind))
        self.channels = dict(xhs=dict(status='prepared', body='视频专用正文'), wechat=dict(status='prepared'),
                             xhs__image_set=dict(status='prepared', contentType='image_set', materialKey='red',
                                                 title='小红书图组', body='小红书图组正文',
                                                 images=[dict(order=i, href=f'/asset/red{i}') for i in (2, 1)]),
                             wechat__image_set=dict(status='prepared', contentType='image_set', materialKey='green',
                                                    title='公众号图组', body='公众号图组正文', images=[dict(order=1, href='/asset/green')]),
                             wechat__article=dict(status='prepared', contentType='article', materialKey='text',
                                                  title='公众号文章标题', body='独立长文正文', images=[]))
        self.work = dict(id='mixed', title='多类型作品', series='测试', episode=15, channels=self.channels, video=dict(href='/asset/video.mp4'))
        other = dict(id='other', title='只有视频', series='测试', episode=13, channels=dict(wechat=dict(status='prepared')))
        self.catalog = dict(works=[self.work, other], platforms=platforms, agentTasks=[], snapshots=[],
                            states=dict(prepared='已备稿', planned='计划', published='已发布'))
        self.bindings = [dict(platform=p, account=p + '账号', id=p + '-id', revision=3, profileName=p + '环境') for p in ('wechat', 'xhs')]
        self.context.route('**/api/**', self.api)
        self.context.route('**/asset/**', lambda route: route.fulfill(status=204))

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def api(self, route):
        path = urlsplit(route.request.url).path
        if route.request.method == 'POST':
            self.posts.append((path, route.request.post_data_json))
            return route.fulfill(json=self.catalog if path == '/api/plans' else dict(catalog=self.catalog))
        accounts = [dict(platform=b['platform'], account=b['account'], canonical=b['account'], binding=b) for b in self.bindings]
        route.fulfill(json={'/api/catalog': self.catalog, '/api/accounts': dict(accounts=accounts, aliases=[], bindings=self.bindings),
                            '/api/agent/models': dict(models=[dict(provider='test', id='local')]),
                            '/api/agent/bots/runtime': dict(runtimes=[]), '/api/agent/handoffs': dict(handoffs=[]),
                            '/api/agent/handoff-bots': dict(bots=[]), '/api/traffic-sync': dict(status='idle')}.get(path, {}))

    def detail(self):
        self.page.goto(self.base + f'/?work=mixed&episode={self.work["episode"]}#distribution')
        detail = self.page.locator('#detail')
        expect(detail).to_be_visible()
        return detail

    def records(self):
        detail = self.detail()
        detail.get_by_role('tab', name='发布', exact=True).click()
        return detail

    def enqueue(self, key):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.records().locator(f'[data-enqueue-work][data-method=manual][data-channel="{key}"]').click()
        self.page.get_by_role('button', name='发布 Bot', exact=True).click()
        expect(self.page.locator('#agent-plat-checks')).to_have_attribute('aria-busy', 'false')
        return self.page.locator('#agent-enqueue')

    def test_preview_and_publish_picker(self):
        self.channels['wechat__article'].update(
            body='## 独立长文正文\n\n![前图](./插图/前图.png)\n\n![后图](后图.png)\n\n'
                 '<img src="/asset/raw">\n\n![](https://example.invalid/前图.png)\n\n![](../后图.png)',
            images=[dict(order=1, name='后图.png', href='/asset/inline2'),
                    dict(order=2, name='前图.png', href='/asset/inline1')])
        detail = self.records()
        expect(detail.locator('[data-enqueue-work][data-method=manual][data-channel=wechat]')).to_have_count(1)
        expect(detail.locator('[data-launch]')).to_have_count(0)
        detail.get_by_role('tab', name='作品', exact=True).click()
        for key, body in [('wechat__image_set', '公众号图组正文'), ('xhs__image_set', '小红书图组正文'),
                          ('xhs', '视频专用正文'), ('wechat__article', '独立长文正文')]:
            detail.locator(f'[name=material-platform][value={key}]').check()
            expect(detail.locator('.platform-body')).to_have_text(body)
            expect(detail.locator('video')).to_have_count(int(key == 'xhs'))
            if key == 'xhs__image_set':
                expect(detail.locator('.image-originals img').first).to_have_attribute('src', '/asset/red1')
        expect(detail.locator('.article-material h2')).to_have_text('独立长文正文')
        expect(detail.locator('.article-material .image-strip')).to_have_count(0)
        expect(detail.locator('.article-material img')).to_have_count(2)
        expect(detail.locator('.article-material img').first).to_have_attribute('src', '/asset/inline1')
        expect(detail.locator('.article-material img').last).to_have_attribute('src', '/asset/inline2')
        detail.get_by_role('button', name='选择平台发布').click()
        dialog = self.page.locator('#agent-enqueue')
        expect(dialog.locator('input:checked')).to_have_value('wechat__article')
        expect(dialog.locator('input[value=xhs__article]')).to_have_count(1)
        expect(dialog.locator('.article-material h2')).to_have_text('独立长文正文')
        expect(dialog.locator('[data-launch]')).to_have_attribute('data-material-key', 'text')
        dialog.locator('input[value=xhs__article]').check()
        expect(dialog.locator('.copy-badge')).to_contain_text('复用自')
        expect(dialog.locator('.article-material h2')).to_have_text('独立长文正文')
        expect(dialog.locator('[data-launch]')).to_have_attribute('data-material-key', 'text')

    def test_manual_single_channel_preview_schedule_and_missing_extension(self):
        self.bindings.clear()
        self.catalog['extensionDirectory'] = 'fixture-extension'
        self.records().locator('[data-method=manual][data-channel=wechat__article]').click()
        dialog = self.page.locator('#agent-enqueue')
        launch = dialog.locator('button[type=button][data-launch=mixed][data-method=manual]')
        expect(launch).to_be_enabled()
        expect(launch).to_have_attribute('data-schedule', '')
        expect(dialog.locator('[name=note],[name=model],[data-agent-select],[type=submit],.ps-account')).to_have_count(0)
        dialog.locator('input[value=xhs__image_set]').check()
        expect(dialog.locator('input:checked')).to_have_count(1)
        expect(dialog.locator('.platform-body')).to_have_text('小红书图组正文')
        expect(launch).to_have_attribute('data-channel', 'xhs__image_set')
        expect(launch).to_have_attribute('data-material-key', 'red')
        dialog.locator('input[value=xhs]').check()
        expect(dialog.locator('video')).to_have_attribute('src', '/asset/video.mp4')
        expect(launch).to_have_attribute('data-material-key', '')
        dialog.get_by_role('button', name='定时发布').click()
        date = dialog.get_by_label('统一日期').input_value()
        dialog.get_by_label('统一时间').fill('')
        expect(launch).to_be_disabled()
        dialog.get_by_label('统一时间').fill('21:15')
        expect(launch).to_have_attribute('data-schedule', date + 'T21:15')
        dialog.get_by_role('button', name='立即发布').click()
        expect(launch).to_have_attribute('data-schedule', '')
        dialog.locator('input[value=wechat__article]').check()
        expect(launch).to_be_enabled()
        launch.click()
        help_dialog = self.page.locator('#publish-help')
        expect(help_dialog.get_by_role('alert')).to_contain_text('1.4.2')
        expect(help_dialog).to_contain_text('fixture-extension')
        expect(help_dialog.locator('#publish-link')).to_have_count(0)
        self.assertEqual(self.posts, [])

    def test_manual_article_extension_handshake_and_failure(self):
        self.page.add_init_script('''window.launchCalls = [];
          document.addEventListener('desk:manual-probe', e => e.preventDefault());
          document.addEventListener('click', e => {
            const button = e.target.closest('button[data-launch]');
            if (!button || !e.isTrusted) return;
            e.preventDefault();
            launchCalls.push({...button.dataset});
            document.dispatchEvent(new CustomEvent('desk:publish-feedback', {detail:'文章素材已变化'}));
          }, true)''')
        self.records().locator('[data-method=manual][data-channel=wechat__article]').click()
        dialog = self.page.locator('#agent-enqueue')
        dialog.get_by_role('button', name='定时发布').click()
        date = dialog.get_by_label('统一日期').input_value()
        dialog.get_by_label('统一时间').fill('18:20')
        dialog.locator('form').evaluate('form => form.requestSubmit()')
        self.assertEqual(self.page.evaluate('launchCalls'), [])
        dialog.locator('[data-launch]').click()
        expect(dialog.locator('#agent-enqueue-error')).to_contain_text('文章素材已变化')
        self.assertEqual(self.page.evaluate('launchCalls'), [dict(method='manual', launch='mixed',
                         channel='wechat__article', schedule=date + 'T18:20', materialKey='text')])
        self.assertEqual(self.posts, [])

    def test_dispatch_independent_schedule_model_and_bindings(self):
        dialog = self.enqueue('wechat__article')
        dialog.locator('[data-agent-select=ready]').click()
        expect(dialog.locator('input[name=platforms]:checked')).to_have_count(5)
        expect(dialog.locator('#agent-pick-summary')).to_have_text('2 个平台 · 5 项')
        for kind in ('视频', '图文', '文章'):
            label = '公众号 · ' + kind
            expect(dialog.locator('#agent-plat-checks').get_by_text(label, exact=True)).to_have_count(1)
            expect(dialog.locator('.ps-timeline')).to_contain_text(label)
        expect(dialog.locator('.lg.wechat')).to_have_count(3)
        dialog.locator('[name=model]').select_option(label='test / local')
        dialog.get_by_role('button', name='定时发布', exact=True).click()
        dialog.locator('.ps-row:has([value=wechat__article]) .ps-edit').click()
        editor = self.page.locator('#schedule-editor')
        editor.get_by_label('平台时间').fill('21:15')
        editor.get_by_role('button', name='保存时间').click()
        dialog.locator('.ps-row:has([value=wechat__article])').get_by_role('button', name='账号管理').click()
        accounts = self.page.locator('#accounts')
        platforms = accounts.get_by_role('navigation', name='平台').get_by_role('button')
        expect(platforms).to_have_count(2)
        expect(accounts.locator('[data-account-platform=wechat][aria-current=page]')).to_contain_text('微信公众号')
        expect(accounts.locator('[data-account-platform=xhs]')).to_contain_text('小红书')
        accounts.locator('.dialog-header [data-close]').click()
        expect(dialog.locator('input[name=platforms]:checked')).to_have_count(5)
        dialog.locator('#agent-enqueue-submit').click()
        expect(dialog).to_be_hidden()
        path, data = self.posts[-1]
        self.assertEqual(path, '/api/agent/tasks')
        self.assertCountEqual(data['platforms'], self.channels)
        self.assertEqual(data['model'], dict(provider='test', id='local'))
        self.assertEqual(data['imageKeys'], dict(xhs__image_set='red', wechat__image_set='green', wechat__article='text'))
        self.assertEqual(data['accounts'], {key: dict(id=key.split('__')[0] + '-id', revision=3) for key in self.channels})
        self.assertEqual(set(data['schedules']), set(self.channels))
        for key, stamp in data['schedules'].items():
            self.assertEqual(stamp[-5:], '21:15' if key == 'wechat__article' else '19:30')

    def test_manual_record_and_work_change(self):
        self.records().locator('[data-edit][data-channel=wechat__article]').click()
        form = self.page.locator('#plan-form')
        platform = form.locator('select[name=platform]')
        expect(platform).to_have_value('wechat__article')
        form.locator('[name=workId]').select_option('other')
        expect(platform.locator('option[value*="__"]')).to_have_count(0)
        expect(platform).to_have_value('wechat')
        form.locator('[name=workId]').select_option('mixed')
        platform.select_option('xhs__image_set')
        form.get_by_role('combobox', name='平台账号', exact=True).click()
        expect(self.page.get_by_role('option', name='wechat账号')).to_have_count(0)
        self.page.get_by_role('option', name='xhs账号').click()
        form.locator('[name=status]').select_option('published')
        form.locator('[name=publishedAt]').fill('2025-01-02T10:00')
        form.locator('[type=submit]').click()
        expect(form).to_be_hidden()
        path, data = self.posts[-1]
        self.assertEqual((path, data['platform'], data['account']), ('/api/plans', 'xhs__image_set', 'xhs账号'))

    def test_native_image_only_episodes(self):
        for episode, count in [(13, 8), (15, 6)]:
            with self.subTest(episode=episode):
                draft = dict(self.channels['wechat__image_set'], images=[dict(order=i, href=f'/asset/{episode}-{i}')
                                                                         for i in range(1, count + 1)])
                self.work.update(episode=episode, channels=dict(wechat__image_set=draft), video=None)
                dialog = self.enqueue('wechat__image_set')
                expect(dialog.locator('.image-originals img')).to_have_count(count)
                expect(dialog.locator('[name=platforms][value=wechat]')).to_have_count(0)
                expect(dialog.locator('[name=platforms][value=wechat__article]')).to_have_count(0)
                expect(dialog.locator('[name=platforms][value=xhs__image_set]')).to_have_count(1)
                dialog.locator('#agent-enqueue-submit').click()
                expect(dialog).to_be_hidden()
                data = self.posts[-1][1]
                self.assertEqual(data['platforms'], ['wechat__image_set'])
                self.assertEqual(data['imageKeys'], {'wechat__image_set': 'green'})

    def test_receipt_check_keeps_original_task_channel(self):
        self.catalog['agentTasks'] = [dict(id='article-task', workId='mixed', platform='wechat__article',
                                           status='awaiting_user', statusLabel='待确认', createdAt='2026-01-01T10:00:00Z',
                                           result=dict(contentType='article'))]
        detail = self.records()
        expect(detail.locator('[data-check-published][data-channel=wechat__image_set]')).to_have_count(0)
        with self.page.expect_request('**/api/agent/check-receipt') as sent:
            detail.locator('[data-check-published][data-channel=wechat__article]').click()
        self.assertEqual(sent.value.post_data_json, dict(workId='mixed', platform='wechat__article', manualPublished=True))

    def test_mobile_filter_and_incomplete_materials(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.page.set_viewport_size(dict(width=360, height=800))
        self.channels['wechat__article']['materialKey'] = ''
        self.channels['xhs__image_set']['images'] = None
        self.page.goto(self.base + '/#distribution')
        self.page.locator('[data-filter=platform]').click()
        expect(self.page.get_by_role('option', name='小红书 · 文章')).to_have_count(0)
        self.page.get_by_role('option', name='微信公众号 · 图文').click()
        card = self.page.locator('.distribution-card')
        expect(card).to_have_count(1)
        expect(card.locator('.image-strip')).to_have_count(0)
        card.get_by_role('button', name='预览素材').click()
        expect(self.page.locator('#card-material .image-strip img')).to_have_attribute('src', '/asset/green')
        expect(self.page.locator('#card-material .article-material')).to_have_count(0)
        self.page.keyboard.press('Escape')
        card.locator('.ch-pill[data-channel=wechat__image_set]').click()
        dialog = self.page.locator('#agent-enqueue')
        expect(dialog.locator('[value=wechat__image_set]')).to_be_checked()
        for key in ('xhs__image_set', 'wechat__article'):
            expect(dialog.locator(f'[value={key}]')).to_be_disabled()
        self.assertTrue(dialog.evaluate('el => el.scrollWidth <= el.clientWidth + 1'))
        dialog.get_by_role('button', name='发布 Bot', exact=True).click()
        expect(dialog.locator('.enqueue-targets')).to_have_attribute('aria-busy', 'false')
        dialog.locator('[data-agent-select=all]').click()
        for key in ('xhs__image_set', 'wechat__article'):
            expect(dialog.locator(f'[value={key}]')).to_be_disabled()
            expect(dialog.locator(f'[value={key}]')).not_to_be_checked()
        self.assertTrue(dialog.evaluate('el => el.scrollWidth <= el.clientWidth + 1'))
        self.assertEqual(self.posts, [])


if __name__ == '__main__':
    unittest.main()
