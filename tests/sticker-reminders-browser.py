"""Run with DESK_TEST_URL pointed at the frontend. All sync operations use fixtures."""
import os
import unittest

from playwright.sync_api import expect, sync_playwright


class StickerReminders(unittest.TestCase):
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
        self.writes = []
        self.snapshots = []
        self.states = {'queued': '待审核', 'approved': '审核通过 · 待上架', 'listed': '已上架'}
        self.works = [{'id': 'work-1', 'series': '专辑', 'title': '测试专辑1', 'channels': {'stickers': {'status': 'listed'}}}]
        self.reads = 0
        self.reject = False
        self.items = [self.change(1)]
        self.context.route('**/api/**', self.api)

    @staticmethod
    def change(key):
        return {'id': key, 'workId': f'work-{key}', 'title': f'测试专辑{key}', 'from': 'queued', 'to': 'listed', 'checkedAt': '2026-06-01T04:00:00.000Z'}

    def api(self, route):
        endpoint = route.request.url.split('/api/')[1].split('?')[0]
        if route.request.method != 'GET':
            self.writes.append(endpoint)
        if endpoint == 'sticker-sync':
            if route.request.method == 'POST':
                body = route.request.post_data_json
                self.posts.append(body)
                if self.reject:
                    route.fulfill(status=503, json={'error': '模拟读取失败'})
                    return
                if body['action'] == 'acknowledge':
                    self.items = [item for item in self.items if item['id'] not in body['ids']]
            else:
                self.reads += 1
            route.fulfill(json={'status': 'done', 'mode': 'manual', 'message': '', 'lastCheckedAt': '2026-06-01T04:00:00.000Z',
                                'report': {'checked': 2, 'changed': 0, 'skipped': 0}, 'changes': [],
                                'reminders': {'unreadCount': len(self.items), 'items': self.items}})
            return
        state = {'states': self.states, 'snapshots': self.snapshots, 'works': self.works,
                 'platforms': [{'id': 'xhs', 'name': '小红书'}, {'id': 'stickers', 'name': '微信表情开放平台'}]}
        route.fulfill(json=state if endpoint == 'catalog' else {})

    def test_reminder_is_visible_across_views_and_acknowledges_only_displayed_ids(self):
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        trigger = self.page.locator('#reminders-btn')
        badge = trigger.locator('.nav-badge')
        expect(badge).to_have_text('1')
        trigger.click()
        dialog = self.page.get_by_role('dialog')
        expect(dialog).to_have_attribute('id', 'reminders')
        expect(dialog).to_contain_text('测试专辑1')
        self.assertEqual(self.posts, [])
        # A second verified change arrives on the server before the user acknowledges the first.
        self.items.insert(0, self.change(2))
        dialog.get_by_role('button', name='标记已读').click()
        expect(dialog).to_contain_text('测试专辑2')
        expect(badge).to_have_text('1')
        self.assertEqual(self.posts, [{'action': 'acknowledge', 'ids': [1]}])
        self.reject = True
        dialog.get_by_role('button', name='标记已读').click()
        expect(dialog).to_contain_text('模拟读取失败')
        expect(badge).to_have_text('1')
        self.reject = False
        dialog.get_by_role('button', name='标记已读').click()
        expect(badge).to_have_count(0)
        dialog.get_by_role('button', name='关闭页面提醒').click()
        expect(dialog).to_have_count(0)
        self.page.locator('a[data-view=distribution]').click()
        expect(self.page.locator('.sticker-sync')).to_have_count(0)
        expect(self.page.locator('.page-head-actions').get_by_role('button', name='同步平台状态')).to_be_visible()
        self.page.reload()
        expect(self.page.locator('.page-head-actions').get_by_role('button', name='同步平台状态')).to_be_visible()
        trigger.click()
        expect(self.page.get_by_role('dialog').get_by_role('button', name='标记已读')).to_have_count(0)

    def test_listing_link_and_status_stay_scoped_to_approved_stickers(self):
        center = 'https://sticker.weixin.qq.com/'
        detail = center + 'cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid=stiker_A01b'
        self.works[0]['channels']['stickers'] = {'status': 'approved', 'stickerSync': {'manageUrl': detail}}
        self.works.append({'id': 'work-2', 'series': '专辑', 'title': '测试专辑2', 'channels': {'stickers': {'status': 'listed'}}})
        self.items = [{**self.change(key), 'to': 'approved'} for key in [1, 2]]
        self.context.route(center + '**', lambda route: route.fulfill(body='管理页'))
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        for label, count in [('待发布作品', '0'), ('待审核作品', '0'), ('待上架作品', '1'), ('已发布作品', '1')]:
            expect(self.page.locator('.kpi-card').filter(has_text=label).locator('.kpi-val')).to_have_text(count)
        self.page.locator('#reminders-btn').click()
        reminders = self.page.locator('#reminders .sticker-sync-unread')
        expect(reminders.get_by_role('link', name='去上架')).to_have_count(1)
        expect(reminders.get_by_role('link', name='去上架')).to_have_attribute('href', detail)
        self.page.locator('#reminders').get_by_role('button', name='关闭页面提醒').click()
        status = self.page.get_by_role('combobox', name='按包含状态筛选')
        status.click()
        self.page.get_by_role('option', name=self.states['approved']).click()
        row = self.page.locator('#results tbody tr')
        expect(row).to_have_count(1)
        expect(row.locator('[data-launch],[data-agent-pick]')).to_have_count(0)
        with self.page.expect_popup() as opened:
            row.get_by_role('link', name='去上架').click()
        expect(opened.value).to_have_url(detail)
        opened.value.close()
        row.get_by_role('button', name='详情', exact=True).click()
        dialog = self.page.get_by_role('dialog')
        expect(dialog.locator('.st-chip')).to_contain_text(self.states['approved'])
        expect(dialog.get_by_role('link', name='去上架')).to_have_attribute('href', detail)
        dialog.get_by_role('button', name='登记', exact=True).click()
        expect(dialog.locator('[name=status]')).to_have_value('approved')
        dialog.locator('[name=platform]').select_option('xhs')
        expect(dialog.locator('[name=status] option[value=approved]')).to_have_count(0)
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.get_by_role('button', name='关闭作品详情').click()
        expect(dialog).to_have_count(0)
        self.page.get_by_role('combobox', name='按包含平台筛选').click()
        self.page.get_by_role('option', name='小红书').click()
        expect(status).to_contain_text('全部状态')
        status.click()
        expect(self.page.get_by_role('option', name=self.states['approved'])).to_have_count(0)
        self.assertEqual(self.writes, [])

    def test_approved_album_on_overview_and_review(self):
        self.works[0]['channels']['stickers']['status'] = 'approved'
        self.snapshots = [{'platform': 'stickers', 'workId': 'work-1', 'capturedAt': '2026-06-01',
                           'metrics': {'累计发送': 0}, 'metricGroups': [{}]}]
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        hero = self.page.get_by_role('region', name='焦点作品')
        expect(hero.get_by_role('link', name='去上架')).to_be_visible()
        expect(hero.locator('.tagz')).to_have_text('待上架')
        strip = self.page.locator('[data-platform=stickers]')
        expect(strip.locator('.pac-foot')).to_contain_text('已上架 0')
        expect(strip.locator('.pac-pending')).to_have_text('待上架 1')
        self.page.locator('nav [data-view=review]').click()
        self.page.locator('[data-review-plat=stickers]').click()
        expect(self.page.locator('#results')).to_contain_text('暂无作品记录')

    def test_unverified_management_urls_use_the_official_center(self):
        center = 'https://sticker.weixin.qq.com/'
        path = 'cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid='
        urls = [None, 'https://sticker.weixin.qq.com.example/' + path + 'stiker_123',
                center + path.replace('setting', 'detail') + 'stiker_123', center + path + '123',
                center + path + 'stiker_123&stikerid=stiker_456', center + path + 'stiker_12-3',
                center + path + 'stiker_123#submit', 'https://user@sticker.weixin.qq.com/' + path + 'stiker_123']
        self.works = [{'id': str(i), 'series': '专辑', 'title': f'专辑{i}', 'channels': {'stickers': {
            'status': 'approved', 'url': center + path + 'stiker_999', 'stickerSync': {'manageUrl': url}}}}
                      for i, url in enumerate(urls)]
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#archive')
        links = self.page.locator('.archive-card').get_by_role('link', name='去上架')
        expect(links).to_have_count(len(urls))
        self.assertEqual(links.evaluate_all('(a) => a.map(el => el.href)'), [center] * len(urls))

    def test_background_change_updates_visible_navigation_without_starting_sync(self):
        self.items.clear()
        self.page.clock.install()
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#archive')
        expect(self.page.locator('nav a[data-view=archive]')).to_have_attribute('aria-current', 'page')
        self.page.wait_for_function("document.getElementById('new-plan').disabled === false")
        self.items.append(self.change(3))
        self.page.clock.fast_forward(30_001)
        expect(self.page.locator('#reminders-btn .nav-badge')).to_have_text('1')
        self.assertGreaterEqual(self.reads, 2)
        self.assertEqual(self.posts, [])


if __name__ == '__main__':
    unittest.main()
