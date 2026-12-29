"""Run with DESK_TEST_URL pointing at the isolated frontend. All API and asset requests use fixtures."""
import os
import unittest
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class ReviewPlatforms(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def at(self, days):
        return (self.now - timedelta(days=days)).isoformat()

    def channel(self, days, **fields):
        return {'status': 'published', 'publishedAt': self.at(days), **fields}

    def snap(self, work, platform, days, metrics, **fields):
        return dict(workId=work, platform=platform, capturedAt=self.at(days), metrics=metrics, **fields)

    def setUp(self):
        context = self.browser.new_context(service_workers='block')
        self.addCleanup(context.close)
        self.page = context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.works = [
            dict(id='alpha', title='多平台作品', series='同一系列', episode='01',
                 channels={'xhs': self.channel(3), 'youtube': self.channel(2), 'douyin': self.channel(1)}),
            dict(id='beta', title='错峰发布', series='同一系列', episode='02',
                 channels={'xhs': self.channel(8), 'youtube': self.channel(1)}),
        ]
        latest = self.snap('alpha', 'youtube', 0, {'观看次数': 222}, account='视频账号')
        self.snapshots = [
            latest, dict(latest), self.snap('alpha', 'youtube', 1, {'观看次数': 200}, account='视频账号'),
            self.snap('alpha', 'xhs', 2, {'观看数': 111}), self.snap('beta', 'xhs', 1, {'观看数': 333}),
            self.snap('alpha', 'xhs', 0, {'观看数': 99999}, contentType='image_set'),
            {'platform': 'youtube', 'capturedAt': self.at(0), 'metrics': {'账号合计': 99999}},
        ]
        self.platforms = [dict(id=key, name=name) for key, name in
                          [('youtube', 'YouTube'), ('douyin', '抖音'), ('xhs', '小红书'), ('bilibili', 'B站')]]
        for kind, label in [('image_set', '图文'), ('article', '文章')]:
            self.platforms.append(dict(id=f'xhs__{kind}', basePlatform='xhs', contentType=kind, name=f'小红书 · {label}'))
        catalog = dict(works=self.works, snapshots=self.snapshots, platforms=self.platforms,
                       states={'published': '已发布', 'listed': '已上架', 'approved': '待上架'})
        traffic = {'status': 'idle', 'accounts': [dict(account='盘点账号', platform='xhs', items=[], complete=True,
                                                      metrics={'账号总观看': 88888}, capturedAt=self.at(0))]}
        fixtures = {'catalog': catalog, 'traffic-sync': traffic, 'messages': {'groups': []},
                    'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []}, 'sticker-sync': {'status': 'idle'}}
        self.posts = []

        def api(route):
            key = urlsplit(route.request.url).path.removeprefix('/api/')
            if route.request.method == 'POST':
                self.posts.append((key, route.request.post_data_json))
            route.fulfill(json=fixtures.get(key, {}))

        context.route('**/api/**', api)
        context.route('**/asset/**', lambda route: route.fulfill(content_type='image/svg+xml',
                      body='<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>'))
        self.results = self.page.locator('#results')
        self.advice = self.results.locator('#review-summary')
        self.history = self.page.locator('.review-history')
        self.history_count = self.history.locator(':scope > summary')
        self.pills = self.page.get_by_role('group', name='按平台筛选作品')
        self.search = self.page.get_by_role('searchbox', name='搜索作品')

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def open_review(self):
        url = os.environ['DESK_TEST_URL'].rstrip('/')
        self.page.goto(url + '/#review')
        expect(self.page).to_have_url(url + '/#analytics?view=performance')
        expect(self.page.get_by_role('link', name='数据分析', exact=True)).to_have_attribute('aria-current', 'page')
        expect(self.page.get_by_role('button', name='作品表现', exact=True)).to_have_attribute('aria-pressed', 'true')
        expect(self.pills.get_by_role('button', name='全部平台')).to_have_attribute('aria-pressed', 'true')

    def platform(self, name):
        button = self.pills.get_by_role('button', name=name, exact=True)
        button.click()
        expect(button).to_have_attribute('aria-pressed', 'true')
        expect(self.pills.locator('[aria-pressed="true"]')).to_have_count(1)

    def choose(self, label, value):
        trigger = self.page.get_by_role('combobox', name=label, exact=True)
        trigger.click()
        self.page.get_by_role('option', name=value, exact=True).click()
        expect(trigger).to_be_focused()
        expect(trigger).to_contain_text(value)

    def scope(self, works, records, sampled, pending, snapshots):
        expect(self.page.locator('[aria-label="当前筛选的复盘统计"] .kpi-val')).to_have_text(
            [str(n) for n in (works, records, sampled, pending)])
        expect(self.history_count).to_have_text(f'快照历史（{snapshots}）')

    def test_work_groups_and_platform_matrix_share_advice_and_history(self):
        self.open_review()
        self.scope(2, 4, 2, 2, 3)
        expect(self.pills.get_by_role('button')).to_have_text(['全部平台', 'YouTube', '抖音', '小红书', 'B站'])
        expect(self.page.locator('.filters').get_by_role('combobox')).to_have_count(2)
        expect(self.results.locator('.review-work')).to_have_count(2)
        first = self.results.locator('.review-work').filter(has=self.page.locator('[data-work="alpha"]'))
        expect(first.locator(':scope > ul')).to_have_count(1)
        expect(first.locator('h4')).to_have_count(0)
        expect(first.locator('.review-site-row .plat-cell')).to_have_text(['抖音', 'YouTube', '小红书'])
        expect(first.locator('.review-measure')).to_have_text(['待采集', '222 观看次数', '111 观看数'])
        self.history_count.click()
        expect(self.history.locator('article')).to_have_count(1)
        expect(self.history.locator('article h4')).to_have_count(0)
        expect(self.history.locator('.review-work-top')).to_contain_text('2 个平台 · 3 次采集')
        expect(self.history).not_to_contain_text('账号合计')
        self.results.get_by_role('button', name='复盘建议').click()
        self.platform('YouTube')
        self.scope(2, 2, 1, 1, 2)
        expect(self.results.get_by_role('table', name='YouTube作品指标').locator('tbody tr')).to_have_count(2)
        expect(self.results.locator('.note')).to_have_text('最近一次采集')
        expect(self.advice.locator('strong')).to_have_text(['多平台作品 · YouTube', '错峰发布 · YouTube'])
        expect(self.history).to_contain_text('YouTube 观看 222（1/2 件有数值）')
        expect(self.history).not_to_contain_text('小红书')
        self.history.get_by_text('YouTube · 以往采集（1）').click()
        expect(self.history.locator('.review-plat-block')).to_have_count(2)
        expect(self.history).to_contain_text('较上次 +22')
        opener = self.advice.get_by_role('button', name='多平台作品 · YouTube · 完整方案')
        opener.click()
        dialog = self.page.get_by_role('dialog', name='多平台作品')
        expect(dialog.locator('.plat-cell')).to_have_text('YouTube')
        expect(dialog.locator('header small')).to_contain_text('账号 视频账号')
        expect(dialog.locator('.review-plan')).to_contain_text('观看次数 222')
        dialog.get_by_role('tab', name='指标', exact=True).click()
        expect(dialog.locator('.review-values dd').first).to_have_text('222')
        self.page.keyboard.press('Escape')
        expect(opener).to_be_focused()
        self.platform('小红书')
        self.scope(1, 1, 1, 0, 1)
        expect(self.advice.locator('strong')).to_have_text(['多平台作品 · 小红书'])
        expect(self.results).not_to_contain_text('错峰发布')
        expect(self.history).not_to_contain_text('YouTube')
        self.choose('按发布时间筛选', '发布未满 30 天')
        self.scope(2, 2, 2, 0, 2)
        expect(self.history).to_contain_text('小红书观看 444（2/2 件有数值）')
        self.platform('全部平台')
        self.scope(2, 5, 3, 2, 4)
        expect(self.results.locator('.review-work')).to_have_count(2)
        self.assertEqual(self.posts, [])

    def test_search_coverage_and_empty_scopes(self):
        self.open_review()
        self.history_count.click()
        self.search.fill('错峰')
        self.scope(1, 1, 0, 1, 0)
        expect(self.results.locator('.review-measure')).to_have_text('待采集')
        expect(self.history).to_contain_text('当前范围暂无归档快照。')
        self.choose('按采集状态筛选', '已采集')
        self.scope(0, 0, 0, 0, 0)
        expect(self.results.locator('.empty-state')).to_be_visible()
        expect(self.results.get_by_role('button', name='复盘建议')).to_have_count(0)
        self.choose('按发布时间筛选', '全部时间')
        self.scope(1, 1, 1, 0, 1)
        expect(self.history.locator('article h3')).to_have_text('错峰发布')
        self.search.fill('第1期')
        self.scope(1, 2, 2, 0, 3)
        expect(self.results.locator('[data-work]')).to_have_text('多平台作品')
        self.search.clear()
        self.choose('按采集状态筛选', '待采集')
        self.scope(2, 2, 0, 2, 0)
        self.platform('抖音')
        self.scope(1, 1, 0, 1, 0)
        expect(self.results.locator('tbody')).to_contain_text('待采集')
        self.choose('按采集状态筛选', '全部采集状态')
        self.platform('B站')
        self.scope(0, 0, 0, 0, 0)
        expect(self.results.locator('.empty-state')).to_have_text('B站 · 全部时间暂无作品记录。')
        expect(self.history.locator('article')).to_have_count(0)
        self.platform('全部平台')
        self.scope(2, 5, 3, 2, 4)

    def test_one_platform_keeps_each_content_type_separate(self):
        self.works[0]['channels'].update(xhs__image_set=self.channel(4, contentType='image_set'),
                                         xhs__article=self.channel(5, contentType='article'))
        self.snapshots.extend([self.snap('alpha', 'xhs__image_set', 0, {'观看数': 55}, contentType='image_set'),
                               self.snap('alpha', 'xhs__image_set', 1, {'观看数': 45}, contentType='image_set')])
        self.open_review()
        self.scope(2, 6, 3, 3, 5)
        expect(self.pills.get_by_role('button')).to_have_text(['全部平台', 'YouTube', '抖音', '小红书', 'B站'])
        expect(self.page.locator('.filters').get_by_role('combobox')).to_have_count(3)
        self.platform('小红书')
        self.scope(1, 3, 2, 1, 3)
        rows = self.results.locator('tbody tr')
        expect(rows).to_have_count(3)
        expect(rows.locator('td:first-child')).to_contain_text(['视频 · 发布', '图文 · 发布', '文章 · 发布'])
        expect(rows.locator('td:nth-child(2)')).to_have_text(['111', '55', '—'])
        self.history_count.click()
        expect(self.history.locator('.review-work-top')).to_contain_text('1 个平台 · 3 次采集')
        expect(self.history).to_contain_text('小红书观看 111（1/1 件有数值）')
        expect(self.history).to_contain_text('小红书 · 图文 观看数 55（1/1 件有数值）')
        expect(self.history.locator('dd small')).to_have_text('较上次 +10')
        self.results.get_by_role('button', name='复盘建议').click()
        self.choose('按内容类型筛选', '图文')
        self.scope(1, 1, 1, 0, 2)
        expect(rows.locator('[data-work]')).to_have_attribute('data-channel', 'xhs__image_set')
        expect(self.advice.locator('strong')).to_have_text('多平台作品 · 小红书 · 图文')
        rows.get_by_role('button', name='多平台作品 · 小红书 · 图文 · 分析').click()
        dialog = self.page.get_by_role('dialog', name='多平台作品')
        expect(dialog.locator('.review-plan')).to_contain_text('观看数 55')
        dialog.get_by_role('button', name='关闭').click()
        self.choose('按内容类型筛选', '文章')
        self.scope(1, 1, 0, 1, 0)
        expect(self.advice.locator('strong')).to_have_text('多平台作品 · 小红书 · 文章')
        expect(self.history).to_contain_text('当前范围暂无归档快照。')
        self.platform('YouTube')
        self.scope(2, 2, 1, 1, 2)
        expect(self.page.get_by_role('combobox', name='按内容类型筛选')).to_have_count(0)
        self.platform('全部平台')
        self.choose('按内容类型筛选', '视频')
        self.scope(2, 4, 2, 2, 3)
        self.choose('按内容类型筛选', '全部内容类型')
        self.scope(2, 6, 3, 3, 5)

    def test_platform_assets_follow_the_selected_work_channel(self):
        work = self.works[0]
        work['cover'] = {'href': '/asset/shared.png'}
        work['video'] = {'href': '/asset/shared.mp4'}
        work['channels']['youtube']['cover'] = {'href': '/asset/old.png'}
        work['platformMaterials'] = {
            'youtube': {'paths': {'cover': 'youtube.png', 'video': 'youtube.mp4'},
                        'cover': {'href': '/asset/youtube.png'}, 'video': {'href': '/asset/youtube.mp4'}},
            'douyin': {'paths': {'cover': 'missing.png'}, 'cover': None},
        }
        self.open_review()
        expect(self.results.locator('.review-work img.mini-cover')).to_have_attribute('src', '/asset/shared.png')
        expect(self.results.locator('[data-work="alpha"][data-channel]')).to_have_count(0)
        self.platform('YouTube')
        expect(self.results.locator('img.mini-cover')).to_have_attribute('src', '/asset/youtube.png')
        self.history_count.click()
        expect(self.history.locator('img.mini-cover')).to_have_attribute('src', '/asset/youtube.png')
        expect(self.history.get_by_role('button', name='作品详情')).to_have_attribute('data-channel', 'youtube')
        self.results.get_by_role('button', name='多平台作品', exact=True).click()
        detail = self.page.get_by_role('dialog', name='多平台作品')
        expect(detail.locator('input[name="material-platform"][value="youtube"]')).to_be_checked()
        expect(detail.get_by_role('link', name='youtube.mp4', exact=True)).to_have_attribute('href', '/asset/youtube.mp4')
        detail.get_by_role('button', name='关闭作品详情').click()
        self.platform('小红书')
        expect(self.results.locator('img.mini-cover')).to_have_attribute('src', '/asset/shared.png')
        self.platform('抖音')
        expect(self.results.locator('.mini-cover.placeholder')).to_have_count(1)
        expect(self.results.locator('img.mini-cover')).to_have_count(0)

    def test_same_instant_preserves_distinct_observations(self):
        original = self.snap('beta', 'xhs', 2, {'观看数': 71, '收藏数': 1},
                             source={'title': '作品列表', 'href': 'https://example.test/list'}, window='发布以来')
        reordered = dict(reversed(list(original.items())))
        reordered['metrics'] = {'收藏数': 1, '观看数': 71}
        self.snapshots.extend([original, reordered, {**original, 'source': '详情面板'}, {**original, 'window': '最近一天'},
                               {**original, 'metricGroups': [{'source': '互动面板', 'metrics': {'收藏数': 2}}]},
                               {**original, 'metrics': {'观看数': 72, '收藏数': 1}}])
        self.open_review()
        self.choose('按发布时间筛选', '全部时间')
        self.scope(2, 5, 3, 2, 9)
        self.history_count.click()
        card = self.history.locator('article').filter(has=self.page.get_by_role('heading', name='错峰发布'))
        card.get_by_text('小红书 · 以往采集（5）').click()
        entries = card.locator('.traffic-history > .review-plat-block')
        expect(entries).to_have_count(5)
        for text in ('详情面板', '最近一天', '互动面板'):
            expect(entries.filter(has_text=text)).to_have_count(1)
        expect(entries.get_by_text('72', exact=True)).to_have_count(1)
        self.platform('小红书')
        self.scope(2, 2, 2, 0, 7)
        expect(card.locator('.review-plat-block')).to_have_count(6)
        self.platform('YouTube')
        self.scope(2, 2, 1, 1, 2)
        expect(card).to_have_count(0)

    def test_account_collection_has_its_own_scope(self):
        self.open_review()
        self.platform('YouTube')
        self.scope(2, 2, 1, 1, 2)
        expect(self.results).not_to_contain_text('账号总观看')
        expect(self.page.locator('.review-tools')).to_have_count(0)
        self.page.get_by_role('button', name='采集工具', exact=True).click()
        tools = self.page.get_by_role('dialog', name='采集工具')
        tools.get_by_text('账号清单', exact=True).click()
        expect(tools.get_by_text('账号盘点记录（1 个账号）')).to_be_visible()
        tools.get_by_text('盘点账号 · 0 件作品（未登记 0 件）').click()
        expect(tools.get_by_text('账号总观看 88,888')).to_be_visible()
        self.assertEqual(self.posts, [])
        start = tools.get_by_role('button', name='全平台采集账号清单')
        start.click()
        expect(tools.get_by_role('tab', name='采集进度')).to_be_focused()
        expect(tools.get_by_role('tab', name='采集进度')).to_have_attribute('aria-selected', 'true')
        tools.get_by_role('tab', name='账号清单').click()
        expect(start).to_be_enabled()
        expect(tools.get_by_text('账号总观看 88,888')).to_be_visible()
        self.assertEqual(self.posts, [('traffic-sync', {'action': 'start', 'scope': 'all', 'mode': 'account'})])
        tools.get_by_role('button', name='关闭采集工具').click()
        expect(self.pills.get_by_role('button', name='YouTube')).to_have_attribute('aria-pressed', 'true')
        self.scope(2, 2, 1, 1, 2)


if __name__ == '__main__':
    unittest.main()
