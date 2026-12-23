"""Run against an isolated Next frontend via DESK_TEST_URL. All API calls use fixtures."""
import os
import unittest
from datetime import datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright


class ReviewEditions(unittest.TestCase):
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
        now = datetime.now(timezone.utc).replace(microsecond=0)

        def at(days):
            return (now - timedelta(days=days)).isoformat()

        def channel(days):
            return {'status': 'published', 'publishedAt': at(days)}

        def work(key, episode, channels):
            return dict(id=key, title=key, series='同一系列', episode=episode, channels=channels)

        def snap(key, platform, days, metrics):
            return dict(workId=key, platform=platform, capturedAt=at(days), metrics=metrics)

        works = [work('双版本作品', '01', {'xhs': channel(3), 'youtube': channel(2), 'douyin': channel(1)}),
                 work('错峰发布', '02', {'xhs': channel(8), 'youtube': channel(1)})]
        latest = snap('双版本作品', 'youtube', 0, {'观看次数': 222})
        snapshots = [latest, dict(latest), snap('双版本作品', 'youtube', 1, {'观看次数': 200}),
                     snap('双版本作品', 'xhs', 2, {'观看数': 111}), snap('错峰发布', 'xhs', 1, {'观看数': 333}),
                     {'platform': 'youtube', 'capturedAt': at(0), 'metrics': {'账号合计': 99999}}]
        original = dict(snap('错峰发布', 'xhs', 2, {'观看数': 71, '收藏数': 1}),
                        source={'title': '作品列表', 'href': 'https://example.test/list'}, window='发布以来')
        reordered = dict(reversed(list(original.items())))
        reordered['metrics'] = {'收藏数': 1, '观看数': 71}
        snapshots.extend([original, reordered, {**original, 'source': '详情面板'}, {**original, 'window': '最近一天'},
                          {**original, 'metricGroups': [{'source': '互动面板', 'metrics': {'收藏数': 2}}]},
                          {**original, 'metrics': {'观看数': 72, '收藏数': 1}}])
        platforms = [dict(id=key, name=name) for key, name in [('youtube', 'YouTube'), ('douyin', '抖音'), ('xhs', '小红书')]]
        catalog = dict(works=works, snapshots=snapshots, states={'published': '已发布'}, platforms=platforms)
        traffic = {'status': 'idle', 'accounts': [{'account': '盘点账号', 'platform': 'xhs', 'items': [],
                                                'complete': True, 'metrics': {'账号总观看': 88888}, 'capturedAt': at(0)}]}
        self.posts = []

        def api(route):
            key = route.request.url.split('/api/')[1].split('?')[0]
            if route.request.method == 'POST':
                self.posts.append((key, route.request.post_data_json))
            route.fulfill(json={'catalog': catalog, 'traffic-sync': traffic, 'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []}}.get(key, {}))

        context.route('**/api/**', api)
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#review')
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#archive?view=analytics')
        expect(self.page.get_by_role('button', name='数据分析', exact=True)).to_have_attribute('aria-pressed', 'true')
        self.results = self.page.locator('#results')
        self.history = self.page.locator('.review-history')

    def choose(self, label, value):
        trigger = self.page.get_by_role('combobox', name=label)
        trigger.click()
        self.page.get_by_role('option', name=value, exact=True).click()
        expect(trigger).to_be_focused()

    def stats(self, works, records, sampled, pending):
        expect(self.page.locator('[aria-label="当前筛选的复盘统计"] .kpi-val')).to_have_text(
            [str(n) for n in (works, records, sampled, pending)])

    def test_edition_scope_across_results_advice_history_and_time(self):
        self.stats(2, 4, 2, 2)
        first = self.results.locator('article').filter(has=self.page.get_by_role('button', name='双版本作品', exact=True))
        expect(first).to_have_count(1)
        expect(first.locator('h4')).to_have_text(['国内版', '海外版'])
        expect(first.locator('ul').nth(0).locator('li')).to_have_count(2)
        expect(first.locator('ul').nth(1).locator('li')).to_have_count(1)
        self.history.get_by_text('快照历史（3）').click()
        expect(self.history.locator('article')).to_have_count(1)
        expect(self.history.locator('article h4')).to_have_text(['国内版', '海外版'])
        self.results.get_by_role('button', name='复盘建议').click()
        self.choose('按版本筛选', '海外版')
        self.stats(2, 2, 1, 1)
        expect(self.results.locator('.review-work h4')).to_have_text(['海外版', '海外版'])
        expect(self.results.locator('#review-summary strong')).to_have_text(['双版本作品 · 海外版 · YouTube', '错峰发布 · 海外版 · YouTube'])
        expect(self.history.locator(':scope > summary')).to_have_text('快照历史（2）')
        expect(self.history).to_contain_text('YouTube 观看 222（1/2 件有数值）')
        expect(self.history).not_to_contain_text('小红书')
        self.history.get_by_text('YouTube · 以往采集（1）').click()
        expect(self.history.locator('.review-plat-block')).to_have_count(2)
        expect(self.history).to_contain_text('较上次 +22')
        expect(self.history).not_to_contain_text('账号合计')
        self.page.locator('[data-review-plat="youtube"]').click()
        expect(self.results.locator('tbody tr')).to_have_count(2)
        expect(self.results).to_contain_text('海外版 · 最近一次采集')
        self.choose('按版本筛选', '国内版')
        expect(self.page.locator('[data-review-plat=""]')).to_have_attribute('aria-pressed', 'true')
        self.stats(1, 2, 1, 1)
        expect(self.history.locator(':scope > summary')).to_have_text('快照历史（1）')
        expect(self.results).not_to_contain_text('错峰发布')
        expect(self.history).not_to_contain_text('YouTube')
        self.choose('按发布时间筛选', '全部时间')
        self.stats(2, 3, 2, 1)
        expect(self.history).to_contain_text('小红书观看 444（2/2 件有数值）')
        self.page.locator('[data-review-plat="douyin"]').click()
        self.stats(1, 1, 0, 1)
        expect(self.history.locator(':scope > summary')).to_have_text('快照历史（0）')
        expect(self.results.locator('tbody')).to_contain_text('待采集')
        self.choose('按版本筛选', '全部版本')
        expect(self.page.locator('[data-review-plat="douyin"]')).to_have_attribute('aria-pressed', 'true')
        self.page.locator('[data-review-plat=""]').click()
        self.stats(2, 5, 3, 2)
        expect(self.history.locator(':scope > summary')).to_have_text('快照历史（9）')

    def test_same_instant_preserves_distinct_observations(self):
        self.choose('按发布时间筛选', '全部时间')
        self.history.get_by_text('快照历史（9）').click()
        card = self.history.locator('article').filter(has=self.page.get_by_role('heading', name='错峰发布'))
        expect(card).to_have_count(1)
        card.get_by_text('小红书 · 以往采集（5）').click()
        entries = card.locator('.traffic-history > .review-plat-block')
        expect(entries).to_have_count(5)
        expect(entries.filter(has_text='详情面板')).to_have_count(1)
        expect(entries.filter(has_text='最近一天')).to_have_count(1)
        expect(entries.filter(has_text='互动面板')).to_have_count(1)
        expect(entries.filter(has_text='72')).to_have_count(1)
        self.choose('按版本筛选', '国内版')
        expect(self.history.locator(':scope > summary')).to_have_text('快照历史（7）')
        expect(card.locator('.review-plat-block')).to_have_count(6)
        self.choose('按版本筛选', '海外版')
        expect(self.history.locator(':scope > summary')).to_have_text('快照历史（2）')
        expect(card).to_have_count(0)

    def test_collection_keeps_its_own_account_scope(self):
        self.choose('按版本筛选', '海外版')
        self.stats(2, 2, 1, 1)
        expect(self.results).not_to_contain_text('账号总观看')
        expect(self.page.locator('.review-tools')).to_have_count(0)
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview?collection=1')
        tools = self.page.locator('.review-tools')
        expect(tools.get_by_role('button', name='收起采集工具')).to_be_visible()
        tools.get_by_text('账号清单', exact=True).click()
        tools.get_by_text('账号盘点记录（1 个账号）').click()
        tools.get_by_text('盘点账号 · 0 件作品（未登记 0 件）').click()
        expect(tools.get_by_text('账号总观看 88,888')).to_be_visible()
        self.assertEqual(self.posts, [])
        tools.get_by_role('button', name='全平台采集账号清单').click()
        expect(tools.get_by_role('button', name='全平台采集账号清单')).to_be_enabled()
        self.assertEqual(self.posts, [('traffic-sync', {'action': 'start', 'scope': 'all', 'mode': 'account'})])


if __name__ == '__main__':
    unittest.main()
