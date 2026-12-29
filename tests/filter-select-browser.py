"""Run against an isolated Next frontend with DESK_TEST_URL and Python Playwright."""
import os
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


LONG_SERIES = ':' + '长系列' * 50


class FilterBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if urlsplit(os.environ['DESK_TEST_URL']).port == 8789:
            raise ValueError('DESK_TEST_URL must use an isolated frontend, not port 8789')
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
            dict(id='two', title='作品乙', series='乙系列', channels={'xhs': {'status': 'published'}, 'douyin': {'status': 'prepared'}}),
        ]
        self.platforms = [dict(id='xhs', name='小红书'), dict(id='douyin', name='抖音'), dict(id='stickers', name='微信表情')]

        def api(route):
            if '/api/creative-sessions?' in route.request.url:
                return route.fulfill(json={'preferences':{}, 'revision':0, 'items':[]})
            catalog = {'works': self.works, 'snapshots': [], 'states': {'prepared': '已备稿', 'published': '已发布'},
                       'platforms': self.platforms}
            route.fulfill(json={'catalog': catalog, 'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []}, 'sticker-sync': {'status': 'idle'}}.get(route.request.url.split('/api/')[-1], {}))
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

    def test_calendar_keeps_filters_and_four_main_destinations(self):
        self.visit('distribution')
        expect(self.page.locator('.nav-pills a')).to_have_text(['总览','作品','发布','数据分析'])
        self.page.get_by_role('searchbox').fill('作品乙')
        self.page.locator('[href="#calendar"]').click()
        expect(self.page.locator('.cal-g')).to_be_visible()
        expect(self.page.get_by_role('searchbox')).to_have_value('作品乙')
        self.page.go_back()
        expect(self.page.locator('.distribution-card')).to_have_count(1)
        expect(self.page.locator('.distribution-card')).to_contain_text('作品乙')

    def test_legacy_work_sections(self):
        for section, label in [('info','作品'),('records','发布'),('data','数据'),('comments','数据'),('review','数据'),('drafts','作品'),('creation','作品')]:
            self.visit('archive?work=one&tab='+section)
            expect(self.page.locator('#detail [role=tab]')).to_have_count(3)
            expect(self.page.locator('#detail [role=tab][aria-selected=true]')).to_have_text(label)
            if section in ['comments','review','drafts','creation']:
                expect(self.page.locator('#detail [aria-expanded=true][aria-controls^=work-]').first).to_be_visible()

    def test_combined_filters_clear_and_sync(self):
        self.visit('distribution')
        series = self.trigger('按系列筛选', 'series')
        platform = self.trigger('按包含平台筛选', 'platform')
        status = self.trigger('按包含状态筛选', 'status')
        results = self.page.locator('#results .distribution-card')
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

    def test_distribution_orders_both_scopes_by_series_then_episode_after_filtering(self):
        def item(key, series, episode, status, day):
            return dict(id=key, title=key, series=series, episode=episode,
                        channels={'xhs': dict(status=status, publishedAt=f'2026-12-{day:02d} 10:00')})
        self.works = [item('旧排期', '甲', '09', 'planned', 20), item('另一个系列', '乙', '01', 'prepared', 19),
                      item('新备稿', '甲', '21', 'prepared', 10), item('待审核', '甲', '10', 'review', 11),
                      item('旧归档', '甲', '02', 'published', 18), item('新归档', '甲', '12', 'published', 12)]
        self.visit('distribution')
        titles = self.page.locator('#results .work-title-btn')
        expect(titles).to_have_text(['新备稿', '待审核', '旧排期', '另一个系列'])
        self.choose(self.trigger('按系列筛选', 'series'), '甲')
        expect(titles).to_have_text(['新备稿', '待审核', '旧排期'])
        self.page.get_by_role('button', name='已归档 (2)', exact=True).click()
        expect(titles).to_have_text(['新归档', '旧归档'])
        self.page.get_by_role('button', name='进行中 (3)', exact=True).click()
        self.page.get_by_role('searchbox').fill('甲')
        expect(titles).to_have_text(['新备稿', '待审核', '旧排期'])

    def test_distribution_archives_only_when_all_platforms_are_live(self):
        self.works.append(dict(id='three', title='全部已发布', series='乙系列', channels={
            'xhs': {'status': 'published'}, 'douyin': {'status': 'published'},
        }))
        self.works.append(dict(id='four', title='尚未登记', series='乙系列', channels={}))
        self.visit('distribution')
        rows = self.page.locator('#results .distribution-card')
        expect(rows).to_have_count(3)
        expect(self.page.get_by_role('button', name='作品乙', exact=True)).to_be_visible()
        expect(self.page.get_by_role('button', name='尚未登记', exact=True)).to_be_visible()
        self.page.get_by_role('button', name='已归档 (1)', exact=True).click()
        expect(rows).to_have_count(1)
        expect(rows.first).to_contain_text('全部已发布')
        expect(rows.first.get_by_role('button', name='详情', exact=True)).to_be_visible()
        expect(rows.first.get_by_role('button', name='交接给 Bot', exact=True)).to_have_count(0)
        self.page.get_by_role('searchbox').fill('作品乙')
        expect(rows).to_have_count(0)
        self.page.get_by_role('button', name='清空筛选').click()
        expect(rows).to_have_count(1)
        self.page.get_by_role('button', name='进行中 (3)', exact=True).click()
        self.works[1]['channels']['douyin']['status'] = 'published'
        self.page.get_by_role('button', name='同步作品').click()
        expect(rows).to_have_count(2)
        self.page.get_by_role('button', name='已归档 (2)', exact=True).click()
        expect(rows).to_have_count(2)
        expect(self.page.get_by_role('button', name='作品乙', exact=True)).to_be_visible()

    def test_channel_actions_and_keyboard_menu(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.visit('distribution')
        card = self.page.locator('.distribution-card').first
        expect(card.locator('.ch-pill[data-channel=xhs]')).to_be_visible()
        more = card.locator('[data-work-menu]')
        more.press('Enter')
        drafts = self.page.get_by_role('menuitem', name='AI 草稿')
        expect(drafts).to_be_focused()
        drafts.press('ArrowDown')
        action = self.page.get_by_role('menuitem', name='交接给 Bot')
        expect(action).to_be_focused()
        action.press('Escape')
        expect(more).to_be_focused()
        self.page.set_viewport_size(dict(width=390, height=844))
        self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= innerWidth'))

    def test_touch_card_actions_remain_visible(self):
        context = self.browser.new_context(service_workers='block', has_touch=True, is_mobile=True,
                                           viewport=dict(width=390, height=844))
        self.addCleanup(context.close)
        catalog = dict(works=self.works, snapshots=[], states={'prepared': '已备稿', 'published': '已发布'},
                       platforms=self.platforms)
        context.route('**/api/**', lambda route: route.fulfill(json={'catalog': catalog}.get(
            route.request.url.split('/api/')[-1], {})))
        page = context.new_page()
        page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        actions = page.locator('.distribution-card-actions').first
        expect(actions).to_have_css('opacity', '1')
        expect(actions).to_have_css('position', 'static')
        expect(page.locator('.ch-pill[data-channel=xhs]').first).to_be_visible()
        expect(actions.locator('[data-work-menu]')).to_be_visible()
        self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth'))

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

    def test_review_range_survives_view_and_platform_changes(self):
        self.visit('analytics')
        performance = self.page.get_by_role('button', name='作品表现', exact=True)
        performance.click()
        recent = self.trigger('按发布时间筛选', 'range')
        expect(recent).to_contain_text('发布未满 7 天')
        self.choose(recent, '全部时间')
        self.page.get_by_role('button', name='作品对比', exact=True).click()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#analytics?view=compare')
        expect(recent).to_have_count(0)
        performance.click()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#analytics?view=performance')
        expect(recent).to_contain_text('全部时间')
        expect(self.page.locator('[data-review-plat="stickers"], [data-filter="stickerRange"]')).to_have_count(0)
        self.page.locator('[data-review-plat="xhs"]').click()
        expect(recent).to_contain_text('全部时间')
        self.choose(recent, '发布未满 7 天')
        self.page.locator('[data-review-plat=""]').click()
        expect(recent).to_contain_text('发布未满 7 天')


if __name__ == '__main__':
    unittest.main()
