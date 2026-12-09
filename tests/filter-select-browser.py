"""Run against an isolated Next frontend with DESK_TEST_URL and Python Playwright."""
import os
import unittest

from playwright.sync_api import expect, sync_playwright


LONG_SERIES = ':' + '长系列' * 50


class FilterBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        context = self.browser.new_context(service_workers='block')
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.works = [
            dict(id='one', title='作品甲', series=LONG_SERIES, channels={'xhs': {'status': 'prepared'}}),
            dict(id='two', title='作品乙', series='乙系列', channels={'xhs': {'status': 'published'}, 'stickers': {'status': 'prepared'}}),
        ]
        def api(route):
            catalog = {'works': self.works, 'snapshots': [], 'states': {'prepared': '已备稿', 'published': '已发布'},
                       'platforms': [{'id': 'xhs', 'name': '小红书'}, {'id': 'stickers', 'name': '微信表情'}]}
            route.fulfill(json={'catalog': catalog, 'sticker-sync': {'status': 'idle'}}.get(route.request.url.split('/api/')[-1], {}))
        context.route('**/api/**', api)

    def visit(self, view):
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#' + view)

    def trigger(self, label, key):
        trigger = self.page.get_by_role('combobox', name=label, exact=True)
        expect(trigger).to_have_attribute('data-filter', key)
        return trigger

    def choose(self, trigger, text):
        trigger.click()
        self.page.get_by_role('option', name=text, exact=True).click()
        expect(trigger).to_be_focused()
        expect(trigger).to_contain_text(text)

    def test_combined_filters_clear_and_sync(self):
        self.visit('distribution')
        series = self.trigger('按系列筛选', 'series')
        platform = self.trigger('按包含平台筛选', 'platform')
        status = self.trigger('按包含状态筛选', 'status')
        results = self.page.locator('#results tbody tr')
        self.page.get_by_role('searchbox').fill('作品')
        self.choose(platform, '小红书')
        self.choose(status, '已备稿')
        expect(results).to_have_count(1)
        expect(results).to_contain_text(['作品甲'])
        self.choose(series, '乙系列')
        expect(results).to_have_count(0)
        self.choose(status, '全部状态')
        expect(results).to_contain_text(['作品乙'])
        self.works[1]['title'] = '作品乙已更新'
        self.page.get_by_role('button', name='同步作品').click()
        expect(results).to_contain_text(['作品乙已更新'])
        expect(status).to_be_focused()
        self.page.get_by_role('button', name='清空筛选').click()
        expect(results).to_have_count(2)
        expect(self.page.get_by_role('searchbox')).to_have_value('')
        expect(series).to_contain_text('全部系列')
        expect(platform).to_contain_text('全部平台')

    def test_narrow_keyboard_navigation_and_cancel(self):
        self.page.set_viewport_size({'width': 320, 'height': 600})
        self.visit('distribution')
        series = self.trigger('按系列筛选', 'series')
        self.page.get_by_role('searchbox').press('Tab')
        expect(series).to_be_focused()
        series.press('Space')
        first = self.page.get_by_role('option', name='全部系列')
        expect(first).to_be_focused()
        first.press('ArrowDown')
        long_option = self.page.get_by_role('option', name=LONG_SERIES)
        expect(long_option).to_be_focused()
        box = self.page.get_by_role('listbox').bounding_box()
        self.assertGreaterEqual(box['x'], 0)
        self.assertLessEqual(box['x'] + box['width'], 320)
        long_option.press('Enter')
        expect(series).to_be_focused()
        expect(series).to_contain_text(LONG_SERIES)
        self.assertLessEqual(series.bounding_box()['width'], 320)
        series.press('ArrowDown')
        long_option.press('Home')
        expect(first).to_be_focused()
        first.press('Escape')
        expect(series).to_be_focused()
        expect(series).to_contain_text(LONG_SERIES)
        series.press('Tab')
        expect(self.trigger('按包含平台筛选', 'platform')).to_be_focused()
        self.page.reload()
        expect(series).to_contain_text('全部系列')

    def test_focus_refresh_pauses_on_trigger_and_open_options(self):
        self.page.add_init_script('''
          window.catalogReads = 0
          const fetch = window.fetch
          window.fetch = (...args) => {
            if (args[0] === '/api/catalog') window.catalogReads++
            return fetch(...args)
          }
        ''')
        self.visit('distribution')
        series = self.trigger('按系列筛选', 'series')
        series.focus()
        reads = self.page.evaluate('window.catalogReads')
        refresh_on_focus = "window.dispatchEvent(new Event('focus')); window.catalogReads"
        self.assertEqual(self.page.evaluate(refresh_on_focus), reads)
        series.press('Enter')
        first = self.page.get_by_role('option', name='全部系列')
        expect(first).to_be_focused()
        self.assertEqual(self.page.evaluate(refresh_on_focus), reads)
        first.press('Escape')
        expect(series).to_be_focused()
        self.page.get_by_role('button', name='同步作品').focus()
        self.assertEqual(self.page.evaluate(refresh_on_focus), reads + 1)

    def test_review_ranges_remember_their_own_empty_value(self):
        self.visit('review')
        recent = self.trigger('按发布时间筛选', 'range')
        expect(recent).to_contain_text('发布未满 7 天')
        self.choose(recent, '全部时间')
        self.page.locator('[data-review-plat="stickers"]').click()
        sticker = self.trigger('按发布时间筛选', 'stickerRange')
        expect(sticker).to_contain_text('全部时间')
        self.choose(sticker, '上架未满 7 天')
        self.page.locator('[data-review-plat=""]').click()
        expect(recent).to_contain_text('全部时间')
        self.choose(recent, '发布未满 7 天')
        self.page.locator('[data-review-plat="stickers"]').click()
        expect(sticker).to_contain_text('上架未满 7 天')


if __name__ == '__main__':
    unittest.main()
