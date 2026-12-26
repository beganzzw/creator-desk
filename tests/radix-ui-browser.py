"""Keyboard and focus regressions. DESK_TEST_URL serves the frontend, APIs use fixtures."""
import os
import unittest
from datetime import datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright


class RadixControls(unittest.TestCase):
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
        today = datetime.now(timezone.utc)
        catalog = {'works': [], 'snapshots': [], 'states': {'published': '已发布'}, 'platforms': [{'id': 'douyin', 'name': '抖音'}]}
        for key, days in [('recent', 1), ('older', 9)]:
            channel = {'status': 'published', 'publishedAt': (today - timedelta(days=days)).isoformat(timespec='seconds')}
            catalog['works'].append({'id': key, 'series': key, 'title': key, 'channels': {'douyin': channel}})
        self.comments = []

        def api(route):
            endpoint = route.request.url.split('/api/')[1].split('?')[0]
            if endpoint == 'work-comments':
                self.comments.append(route.request.method)
            route.fulfill(json={'catalog': catalog, 'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []}, 'traffic-sync': {'status': 'idle'}, 'work-comments': {'status': 'empty', 'items': []}}.get(endpoint, {}))

        self.context.route('**/api/**', api)
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#agent/review/data')
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#analytics?view=performance')

    def test_time_filter_keeps_the_empty_option_and_real_scope(self):
        period = self.page.get_by_role('combobox', name='按发布时间筛选')
        older = self.page.get_by_role('button', name='older · 抖音 · 分析', exact=True)
        expect(older).to_have_count(0)
        period.click()
        self.page.get_by_role('option', name='全部时间', exact=True).click()
        expect(older).to_be_visible()
        expect(period).to_be_focused()
        period.press('Enter')
        self.page.get_by_role('option', name='发布未满 7 天').click()
        expect(older).to_have_count(0)

    def test_arrow_navigation_does_not_fetch_comments_before_activation(self):
        opener = self.page.get_by_role('button', name='recent · 抖音 · 分析')
        opener.click()
        dialog = self.page.get_by_role('dialog', name='recent')
        advice = dialog.get_by_role('tab', name='调整方案')
        expect(advice).to_be_focused()
        advice.press('ArrowRight')
        dialog.get_by_role('tab', name='指标').press('ArrowRight')
        comments = dialog.get_by_role('tab', name='评论')
        expect(comments).to_be_focused()
        expect(advice).to_have_attribute('aria-selected', 'true')
        self.assertEqual(self.comments, [])
        comments.press('Enter')
        expect(comments).to_have_attribute('aria-selected', 'true')
        expect(dialog.get_by_text('已缓存正文', exact=True)).to_be_visible()
        self.page.keyboard.press('Escape')
        expect(opener).to_be_focused()

    def test_dialog_preserves_input_on_backdrop_click(self):
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        opener = self.page.locator('#new-plan')
        opener.click()
        dialog = self.page.get_by_role('dialog')
        field = dialog.locator('[name=note]')
        field.fill('测试草稿')
        self.page.mouse.click(2, 2)
        expect(field).to_have_value('测试草稿')
        self.page.keyboard.press('Escape')
        expect(dialog).to_have_count(0)
        expect(opener).to_be_focused()


if __name__ == '__main__':
    unittest.main()
