"""Work-scoped review UI. API and event fixtures never invoke a real model/platform."""
import copy
import json
import os
import unittest
from datetime import datetime, timezone
from urllib.parse import urlsplit, parse_qs
from playwright.sync_api import expect, sync_playwright


class WorkReviewBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = os.environ['DESK_TEST_URL'].rstrip('/')
        if urlsplit(cls.base).port == 8789:
            raise ValueError('Use an isolated preview')
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.context = self.browser.new_context(service_workers='block', viewport=dict(width=1500, height=1000))
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        # The review deep link redirects to the archive's review form.
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.errors = []
        self.posts = []
        self.reads = []
        self.reviews = []
        self.now = datetime.now(timezone.utc).isoformat()
        self.work = dict(id='one', title='作品甲', series='系列甲', channels=dict(douyin=dict(status='published', account='甲账号', publishedAt=self.now, url='https://www.douyin.com/video/7000000000000000001')))
        self.other = dict(id='two', title='作品乙', series='系列乙', channels=dict(xhs=dict(status='published', account='乙账号', publishedAt=self.now)))
        self.packet = dict(capturedAt=self.now, work=dict(id='one', title='作品甲'), summary=dict(platformCount=1, observationCount=1), platforms=[
            dict(id='douyin', name='抖音', observations=[dict(platform='douyin', account='甲账号', capturedAt=self.now, metrics={'播放次数': 17, '点赞数': 0}, source='作品后台')])])
        self.catalog = dict(works=[self.work, self.other], platforms=[dict(id='douyin', name='抖音'), dict(id='xhs', name='小红书')],
                            snapshots=[dict(workId='one', platform='douyin', capturedAt=self.now, account='甲账号', metrics={'播放次数': 17, '点赞数': 0}),
                                       dict(workId='two', platform='xhs', capturedAt=self.now, account='乙账号', metrics={'观看数': 999})],
                            agentTasks=[], agentBots=[dict(id='pi-local', name='发布 Bot'), dict(id='local-review', name='复盘 Bot', workspace='review')],
                            states=dict(published='已发布'))
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.context.route('**/api/**', self.api)
        self.page.add_init_script("""window.EventSource = class {
          constructor(url) {
            this.readyState=1;
            const base={id:'review-fixture',workId:'one',createdAt:'2026-12-12T00:00:00Z',instructions:'重点分析互动'};
            this.timers=[setTimeout(()=>this.onmessage?.({data:JSON.stringify({review:{...base,status:'running',draft:'正在分析作品甲的互动数据'}})}),120),
              setTimeout(()=>this.onmessage?.({data:JSON.stringify({review:{...base,status:'done',report:'作品甲播放 17 次，点赞 0 次。当前样本不足，建议先验证开场互动。',usage:{totalTokens:20}}})}),800)];
          }
          close() {this.readyState=2;this.timers.forEach(clearTimeout)}
        };""")

    def api(self, route):
        parsed = urlsplit(route.request.url)
        path = parsed.path.removeprefix('/api/')
        if route.request.method == 'POST':
            body = copy.deepcopy(route.request.post_data_json)
            self.posts.append((path, body))
            if path == 'agent/work-reviews':
                task = dict(id='review-fixture', workId=body['workId'], status='running', createdAt=self.now, instructions=body.get('instructions', ''), packet=self.packet)
                self.reviews.append(task)
                return route.fulfill(json=dict(review=task))
            if path == 'traffic-sync':
                return route.fulfill(json=dict(status='done', task=dict(id='capture-one', mode='works', workIds=['one'], platform='douyin', status='done')))
            if path == 'work-comments':
                return route.fulfill(json=dict(status='ready', items=[dict(id='c1', text='只属于作品甲的评论')], hasMore=True))
            return route.fulfill(json={})
        self.reads.append((path, parse_qs(parsed.query)))
        if path == 'agent/work-reviews':
            ident = parse_qs(parsed.query).get('workId', [''])[0]
            return route.fulfill(json=dict(reviews=[task for task in self.reviews if task['workId'] == ident]))
        payload = {'catalog': self.catalog, 'agent/handoff-bots': dict(bots=[]), 'agent/handoffs': dict(handoffs=[]),
                   'agent/bots/runtime': dict(runtimes=[dict(id='local-review', status='ready', messages=[])]),
                   'traffic-sync': dict(status='idle'), 'work-comments': dict(status='idle', items=[]), 'agent/status': dict(version='fixture')}.get(path, {})
        route.fulfill(json=payload)

    def visit(self, width=1500):
        self.page.set_viewport_size(dict(width=width, height=1000))
        self.page.goto(self.base + '/#agent/review?work=one')
        expect(self.page).to_have_url(self.base + '/#archive?work=one&tab=review')
        detail = self.page.get_by_role('dialog', name='作品甲', exact=True)
        expect(detail).to_be_visible()
        expect(detail.get_by_role('tab', name='数据', exact=True)).to_have_attribute('aria-selected', 'true')
        expect(detail.get_by_role('button', name='AI 复盘', exact=True)).to_have_attribute('aria-expanded', 'true')
        expect(detail.get_by_label('复盘重点', exact=True)).to_be_visible()
        return detail

    def test_selecting_a_work_scopes_metrics_and_history(self):
        self.reviews = [dict(id='report-a', workId='one', status='done', report='甲的历史复盘', createdAt=self.now),
                        dict(id='report-b', workId='two', status='done', report='乙的历史复盘', createdAt=self.now)]
        detail = self.visit()
        expect(detail.get_by_text('甲的历史复盘', exact=True)).to_be_visible()
        expect(detail.get_by_text('乙的历史复盘', exact=True)).to_have_count(0)
        expect(detail.locator('.work-snapshot dd')).to_have_text(['17', '0'])
        detail.get_by_role('button', name='关闭作品详情').click()
        self.page.locator('[data-work-menu=two]').click()
        self.page.locator('[data-review-work=two]').click()
        other = self.page.get_by_role('dialog', name='作品乙', exact=True)
        expect(other.get_by_role('button', name='AI 复盘', exact=True)).to_have_attribute('aria-expanded', 'true')
        expect(other.get_by_text('乙的历史复盘', exact=True)).to_be_visible()
        expect(other.get_by_text('甲的历史复盘', exact=True)).to_have_count(0)
        expect(other.locator('.work-snapshot dd')).to_have_text(['999'])
        self.assertIn(('agent/work-reviews', {'workId': ['two']}), self.reads)
        self.assertEqual(self.posts, [])

    def test_start_review_streams_and_shows_the_authoritative_result(self):
        self.visit()
        self.page.get_by_label('复盘重点', exact=True).fill('重点分析互动')
        start = self.page.get_by_role('button', name='开始复盘', exact=True)
        expect(start).to_be_enabled()
        start.click()
        expect(self.page.locator('.work-review-draft')).to_contain_text('正在分析作品甲')
        self.assertEqual(self.posts[-1][0], 'agent/work-reviews')
        self.assertEqual(self.posts[-1][1]['workId'], 'one')
        self.assertEqual(self.posts[-1][1]['instructions'], '重点分析互动')
        self.assertTrue(self.posts[-1][1]['requestId'])
        expect(self.page.locator('.work-review-report')).to_contain_text('作品甲播放 17 次，点赞 0 次。')
        expect(self.page.locator('.work-review-report')).to_contain_text('本次用量 20 tokens')
        expect(self.page.get_by_role('button', name='重新复盘', exact=True)).to_be_enabled()
        self.assertEqual(self.page.locator('.work-review-draft').count(), 0)
        self.assertEqual(self.errors, [])

    def test_failure_does_not_replace_a_report_and_evidence_stays_frozen(self):
        self.catalog['snapshots'][0]['metrics']['播放次数'] = 83
        self.reviews = [dict(id='failure-a', workId='one', status='failed', report='', error='模型用量不足，未生成报告。', createdAt=self.now),
                        dict(id='report-a', workId='one', status='done', report='依据当时 17 次播放的复盘。', createdAt=self.now, packet=self.packet)]
        detail = self.visit()
        expect(self.page.locator('.work-review-report[data-status=failed] [role=alert]')).to_contain_text('模型用量不足')
        expect(self.page.locator('.work-review-report[data-status=failed] .bot-result-content')).to_have_count(0)
        review = detail.get_by_role('button', name='AI 复盘', exact=True)
        review.click()
        expect(detail.locator('.work-snapshot dd')).to_have_text(['83', '0'])
        review.click()
        self.page.get_by_text('本次分析依据', exact=True).click()
        expect(self.page.locator('.work-review-frozen dd').first).to_have_text('17')
        expect(self.page.get_by_text('依据当时 17 次播放的复盘。', exact=True)).to_be_visible()
        self.assertEqual(self.errors, [])

    def test_collection_and_comments_only_target_selected_work(self):
        detail = self.visit()
        detail.get_by_role('button', name='采集本作品数据', exact=True).click()
        expect(detail.get_by_text('本轮采集完成', exact=True)).to_be_visible()
        self.assertEqual(self.posts[-1], ('traffic-sync', dict(action='start', mode='works', platform='douyin', workIds=['one'])))
        self.assertFalse(any(path == 'work-comments' for path, _ in self.reads))
        detail.get_by_role('button', name='评论', exact=True).click()
        detail.get_by_role('button', name='刷新评论', exact=True).click()
        expect(detail.get_by_text('只属于作品甲的评论', exact=True)).to_be_visible()
        self.assertIn(('work-comments', {'workId': ['one'], 'platform': ['douyin']}), self.reads)
        self.assertEqual(self.posts[-1], ('work-comments', dict(action='refresh', platform='douyin', workId='one')))
        expect(detail.get_by_text('已缓存 1 条主评 · 0 条回复', exact=True)).to_be_visible()
        expect(detail.get_by_role('button', name='加载更多主评')).to_be_enabled()

    def test_work_detail_can_handoff_the_exact_work_to_review_bot(self):
        self.page.goto(self.base + '/#archive')
        self.page.get_by_role('button', name='作品甲', exact=True).click()
        detail = self.page.get_by_role('dialog', name='作品甲', exact=True)
        expect(detail.get_by_role('tab', name='作品', exact=True)).to_have_attribute('aria-selected', 'true')
        detail.get_by_role('tab', name='发布', exact=True).click()
        expect(detail.get_by_role('table')).to_contain_text('甲账号')
        detail.get_by_role('tab', name='数据', exact=True).click()
        detail.get_by_role('button', name='AI 复盘', exact=True).click()
        detail.get_by_role('button', name='进入复盘会话', exact=True).click()
        expect(self.page).to_have_url(self.base + '/#agent/review/chat?work=one')
        expect(detail).to_have_count(0)
        workspace = self.page.get_by_role('region', name='复盘 Bot 工作区')
        expect(workspace.get_by_role('combobox', name='会话关联作品')).to_contain_text('作品甲')
        expect(workspace.get_by_role('textbox', name='发送给 复盘 Bot')).to_be_enabled()
        self.page.reload()
        expect(workspace.get_by_role('combobox', name='会话关联作品')).to_contain_text('作品甲')
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.assertEqual(self.posts, [])

    def test_mobile_can_select_and_review_without_horizontal_overflow(self):
        detail = self.visit(390)
        expect(detail.get_by_role('button', name='开始复盘')).to_be_enabled()
        self.assertTrue(detail.evaluate('el => el.scrollWidth <= el.clientWidth + 1'))
        detail.get_by_role('button', name='进入复盘会话').click()
        expect(self.page.get_by_role('button', name='展开会话列表')).to_be_visible()
        picker = self.page.get_by_role('combobox', name='会话关联作品')
        expect(picker).to_contain_text('作品甲')
        picker.click()
        self.page.get_by_role('option', name='作品乙', exact=True).click()
        expect(picker).to_contain_text('作品乙')
        expect(self.page).to_have_url(self.base + '/#agent/review/chat?work=two')
        self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'))
        self.assertEqual(self.errors, [])


if __name__ == '__main__':
    unittest.main(verbosity=2)
