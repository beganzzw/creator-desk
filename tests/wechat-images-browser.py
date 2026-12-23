"""Run against an isolated DESK_TEST_URL. All catalog, account, task and asset requests are fixtures."""
import json
import os
import re
import unittest
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class WechatImages(unittest.TestCase):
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
        self.context = self.browser.new_context(service_workers='block', viewport={'width': 1440, 'height': 1050})
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.page.set_default_timeout(6000)
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.posts = []
        self.images = [dict(order=i, width=1080, height=1440, sha256=f'{i:064x}', href=f'/asset/{i}', name=f'{i:02}.png') for i in range(1, 7)]
        self.channel = dict(status='prepared', account='测试公众号', contentType='image_set', title='图片专用标题',
                            body='第一段文字。\n\n第二段含 KV Cache 和 284。' * 3, copyText='图片专用文案',
                            assetErrors=[], images=self.images[::-1], materialKey='preview-key')
        self.work = dict(id='sample', series='测试系列', title='测试作品', episode=15, video=dict(href='/asset/base.mp4'),
                         wechatVideo=dict(title='内部旧视频', video=dict(href='/asset/old.mp4')),
                         channels=dict(wechat=self.channel, channels=dict(status='prepared', body='视频号正文'),
                                       xhs=dict(status='prepared', body='小红书正文', video=dict(href='/asset/cut.mp4'))))
        self.bindings = [dict(id='bound', revision=3, platform='wechat', account='测试公众号', profileName='测试环境')]
        self.catalog = dict(works=[self.work], snapshots=[], agentTasks=[], states=dict(prepared='已备稿'),
                            agentBots=[dict(id='pi-local', name='发布 Bot', status='ready', binding=None)],
                            platforms=[dict(id='wechat', name='微信公众号'), dict(id='channels', name='微信视频号'), dict(id='xhs', name='小红书')])
        self.context.route('**/api/**', self.api)
        self.context.route('**/asset/**', self.asset)

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def api(self, route):
        path = urlsplit(route.request.url).path
        if route.request.method == 'POST':
            self.posts.append((path, route.request.post_data_json))
            return route.fulfill(json={'catalog': self.catalog})
        route.fulfill(json={'/api/catalog': self.catalog, '/api/accounts': dict(accounts=[], bindings=self.bindings),
                            '/api/agent/bots/runtime': dict(runtimes=[]), '/api/agent/models': dict(models=[]), '/api/agent/handoffs': dict(handoffs=[]),
                            '/api/agent/handoff-bots': dict(bots=[]), '/api/traffic-sync': dict(status='idle')}.get(path, {}))

    def asset(self, route):
        name = urlsplit(route.request.url).path.split('/')[-1]
        if name.endswith('.mp4'):
            return route.fulfill(status=204)
        route.fulfill(content_type='image/svg+xml', body=f'<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440"><rect width="100%" height="100%" fill="#deebfc"/><text x="400" y="840" font-size="420">{int(name)}</text></svg>')

    def detail(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.page.goto(self.base + '/?work=sample#distribution')
        detail = self.page.locator('#detail')
        expect(detail).to_be_visible()
        return detail

    def records(self):
        detail = self.detail()
        detail.get_by_role('tab', name='发布记录', exact=True).click()
        expect(detail.locator('.detail-table')).to_be_visible()
        expect(self.page.locator('[data-launch][data-channel=wechat]')).to_have_count(0)
        return detail

    def enqueue(self):
        self.records().locator('[data-enqueue-work][data-method=manual][data-channel=wechat]').click()
        dialog = self.page.locator('#agent-enqueue')
        expect(dialog.locator('[data-launch]')).to_be_enabled()
        expect(dialog.locator('[data-launch]')).to_have_attribute('data-material-key', 'preview-key')
        dialog.get_by_role('button', name='发布 Bot', exact=True).click()
        expect(self.page.locator('#agent-plat-checks')).to_have_attribute('aria-busy', 'false')
        return self.page.locator('#agent-enqueue')

    def check_images(self, root, count=6):
        panel = root.locator('.platform-material')
        expect(panel).to_contain_text(f'纯图片 · {count} 张')
        expect(panel).to_contain_text(self.channel['title'])
        expect(panel.locator('.platform-body')).to_have_text(self.channel['body'])
        self.assertEqual(panel.locator('img').evaluate_all('nodes => nodes.map(n => n.getAttribute("src"))'),
                         [f'/asset/{i}' for i in range(1, count + 1)])
        expect(root.locator('video')).to_have_count(0)

    def capture(self, name):
        if folder := os.getenv('DESK_SCREENSHOTS'):
            Path(folder).mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(Path(folder) / f'{name}.png'))

    def test_platform_switch_and_launch(self):
        detail = self.detail()
        self.check_images(detail)
        self.capture('detail')
        with self.context.expect_page() as tab:
            detail.locator('.image-originals a').nth(2).click()
        expect(tab.value).to_have_url(self.base + '/asset/3')
        tab.value.close()
        for platform, path, text in [('xhs', 'cut', '小红书正文'), ('channels', 'base', '视频号正文')]:
            detail.locator(f'[name=material-platform][value={platform}]').check()
            expect(detail.locator('video')).to_have_attribute('src', f'/asset/{path}.mp4')
            expect(detail.locator('.platform-body')).to_have_text(text)
            expect(detail.locator('.image-originals')).to_have_count(0)
        detail.locator('[name=material-platform][value=wechat]').check()
        self.check_images(detail)
        detail.get_by_role('button', name='选择平台发布').click()
        dialog = self.page.locator('#agent-enqueue')
        self.check_images(dialog)
        dialog.get_by_role('button', name='发布 Bot', exact=True).click()
        expect(dialog.locator('.enqueue-targets')).to_have_attribute('aria-busy', 'false')
        self.check_images(dialog)
        expect(dialog.locator('[value=wechat]')).to_be_checked()
        expect(dialog.locator('[value=channels]')).not_to_be_checked()
        dialog.locator('[value=channels]').check()
        dialog.locator('.video-preview summary').click()
        expect(dialog.locator('video')).to_have_attribute('src', '/asset/base.mp4')
        dialog.locator('.video-preview summary').click()
        self.capture('enqueue')
        dialog.locator('[type=submit]').click()
        expect(dialog).to_be_hidden()
        self.assertEqual(len(self.posts), 1)
        path, data = self.posts[0]
        self.assertEqual(path, '/api/agent/tasks')
        self.assertEqual(data['platforms'], ['wechat', 'channels'])
        self.assertEqual(data['imageKeys'], {'wechat': 'preview-key'})
        self.assertEqual(data['accounts'], {'wechat': {'id': 'bound', 'revision': 3}})
        if folder := os.getenv('DESK_SCREENSHOTS'):
            (Path(folder) / 'request.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf8')

    def test_missing_binding_only_blocks_wechat(self):
        self.bindings.clear()
        dialog = self.enqueue()
        expect(dialog).to_contain_text('公众号纯图片需要绑定')
        self.submit_others(dialog)

    def test_wrong_bound_identity_does_not_block_other_platforms(self):
        self.channel['accountIdentity'] = dict(nativeType='wechat', nativeId='original')
        self.bindings[0].update(nativeType='wechat', nativeId='other')
        dialog = self.enqueue()
        expect(dialog).to_contain_text('所选目标账号与作品登记的公众号不一致')
        self.submit_others(dialog)

    def test_distribution_strip(self):
        page = self.page
        page.goto(self.base + '/#distribution')
        expect(page.locator('.image-strip')).to_have_count(0)
        page.get_by_role('button', name='预览素材').click()
        strip = page.locator('#card-material .image-strip')
        links = strip.locator('a')
        prev = page.get_by_role('button', name='上一组图片')
        next_button = page.get_by_role('button', name='下一组图片')
        expect(prev).to_be_disabled()
        expect(links).to_have_count(6)
        self.assertEqual(strip.evaluate('el => new Set([...el.children].map(c=>c.offsetTop)).size'), 1)
        next_button.click()
        expect(next_button).to_be_disabled()
        prev.click()
        expect(prev).to_be_disabled()
        box = strip.bounding_box()
        x,y = box['x']+box['width']*.85,box['y']+30
        page.mouse.move(x,y)
        page.mouse.down()
        page.mouse.move(x-box['width']*.7,y,steps=14)
        page.mouse.up()
        expect(prev).to_be_enabled()
        self.assertEqual(len(self.context.pages),1)
        links.nth(4).focus()
        page.keyboard.press('ArrowRight')
        expect(links.last).to_be_focused()
        with page.expect_popup() as popup:
            links.last.click()
        expect(popup.value).to_have_url(self.base + '/asset/6')
        popup.value.close()
        page.set_viewport_size(dict(width=320,height=810))
        self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
        self.assertEqual(self.posts, [])

    def test_eight_images_and_distribution_entry(self):
        self.channel['images'] = self.images + [dict(self.images[0], order=i, href=f'/asset/{i}', name=f'{i}.png') for i in (7, 8)]
        self.page.goto(self.base + '/#distribution')
        card = self.page.locator('.distribution-card')
        expect(card.locator('h2')).to_have_text(self.work['title'])
        pill = card.locator('.ch-pill[data-channel=wechat]')
        expect(pill).to_have_attribute('aria-label', re.compile('图文·8'))
        popover = card.locator('.ch-pill-wrap:has(.ch-pill[data-channel=wechat]) .channel-popover')
        pill.hover()
        expect(popover).to_be_visible()
        expect(popover).to_contain_text('图文·8')
        card.get_by_role('button', name='预览素材').click()
        panel = self.page.locator('#card-material .platform-material')
        expect(panel).to_contain_text('纯图片 · 8 张')
        expect(panel).not_to_contain_text(self.channel['title'])
        expect(panel.locator('.platform-body')).to_have_count(0)
        expect(panel.locator('.image-strip img')).to_have_count(8)
        self.page.keyboard.press('Escape')
        expect(card.get_by_role('button',name='预览素材')).to_be_focused()
        card.locator('.ch-pill[data-channel=wechat]').click()
        self.check_images(self.page.locator('#agent-enqueue'), 8)

    def submit_others(self, dialog):
        for mode in ('ready', 'all'):
            dialog.locator(f'[data-agent-select={mode}]').click()
            expect(dialog.locator('[value=wechat]')).to_be_disabled()
            expect(dialog.locator('[value=wechat]')).not_to_be_checked()
        dialog.locator('[type=submit]').click()
        expect(dialog).to_be_hidden()
        data = self.posts[0][1]
        self.assertNotIn('imageKeys', data)
        self.assertEqual(data['platforms'], ['channels', 'xhs'])

    def test_error_never_selected(self):
        self.channel['assetErrors'] = ['03.png 解码失败']
        detail = self.detail()
        expect(detail).to_contain_text('03.png 解码失败')
        detail.get_by_role('tab', name='发布记录', exact=True).click()
        expect(detail.locator('[data-enqueue-work][data-channel=wechat]')).to_be_disabled()
        detail.locator('[data-close]').click()
        self.page.locator('.ch-pill[data-channel=wechat]').click()
        dialog = self.page.locator('#agent-enqueue')
        expect(dialog).to_contain_text('03.png 解码失败')
        expect(dialog.locator('[data-launch]')).to_be_disabled()
        dialog.get_by_role('button', name='发布 Bot', exact=True).click()
        expect(dialog.locator('.enqueue-targets')).to_have_attribute('aria-busy', 'false')
        self.submit_others(dialog)

    def test_only_images(self):
        self.work.pop('video')
        self.work.pop('wechatVideo')
        self.work['channels'] = dict(wechat=self.channel)
        self.channel['images'] = self.images[:5]
        dialog = self.enqueue()
        self.check_images(dialog, 5)
        dialog.locator('[data-agent-select=all]').click()
        expect(dialog.locator('[value=channels]')).to_be_disabled()
        expect(dialog.locator('[value=xhs]')).to_be_disabled()
        expect(dialog.locator('[type=submit]')).to_be_enabled()

    def test_task_uses_snapshot_and_old_video_stays_video(self):
        task = dict(id='t1', workId='sample', platform='wechat', status='awaiting_user', statusLabel='待确认',
                    createdAt='2026-01-01T10:00:00Z', result=dict(contentType='image_set'),
                    details=dict(contentType='image_set', images=self.images, materials=dict(title=self.channel['title'], body=self.channel['body'])))
        self.catalog['agentTasks'] = [task]
        self.work['channels']['wechat'] = dict(self.channel, title='新版', body='新版正文', images=self.images[:5])
        for image in (True, False):
            if not image:
                task.update(result={}, details=dict(assets=[dict(role='video', href='/asset/task.mp4')], materials=dict(title='旧视频标题')))
            self.page.goto(self.base + f'/?image={image}#agent')
            self.page.locator('[data-agent-session=t1]').first.click()
            self.page.get_by_role('button', name='任务详情', exact=True).click()
            panel = self.page.locator('.agent-task-details')
            if image:
                self.check_images(panel)
                self.capture('task')
            else:
                expect(panel.locator('.image-originals')).to_have_count(0)
                expect(panel.locator('video')).to_have_attribute('src', '/asset/task.mp4')


if __name__ == '__main__':
    unittest.main()
