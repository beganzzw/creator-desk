"""Work-scoped review UI. API and event fixtures never invoke a real model/platform."""
import copy
import json
import os
import re
import unittest
from datetime import datetime, timedelta, timezone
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
                task = dict(id='capture-one', mode=body.get('mode'), workIds=body.get('workIds'),
                            platform=body.get('platform'), status='done')
                return route.fulfill(json=dict(status='done', task=task))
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

    def visit_data(self, width=1500):
        detail = self.visit(width)
        review = detail.get_by_role('button', name='AI 复盘', exact=True)
        review.click()
        expect(review).to_have_attribute('aria-expanded', 'false')
        expect(detail.get_by_role('tab', name='数据', exact=True)).to_have_attribute('aria-selected', 'true')
        return detail

    def set_history(self, *samples):
        """Replace only 作品甲's captures, oldest first. Keep 作品乙's XHS data as a scope check."""
        now = datetime.fromisoformat(self.now)
        channel = self.work['channels']['douyin']
        channel.update(publishedAt=(now - timedelta(days=1)).isoformat(), platformWorkId='7000000000000000001')
        units = {'播放次数': '次', '点赞数': '次', '评论数': '条', '收藏数': '次', '分享数': '次', '涨粉数': '人', '完播率': '%'}
        rows = []
        for index, metrics in enumerate(samples, start=1):
            captured = now - timedelta(hours=len(samples) - index)
            rows.append(dict(workId=self.work['id'], platform='douyin', account=channel['account'],
                             platformWorkId=channel['platformWorkId'], window='发布以来', capturedAt=captured.isoformat(),
                             metrics=dict(metrics), units={name: units[name] for name in metrics}))
        self.catalog['snapshots'] = rows + [s for s in self.catalog['snapshots'] if s['workId'] != self.work['id']]
        return rows

    def open_history(self, *, all_flat=False):
        self.page.locator('#detail .snapshot-history > summary').click()
        table = self.page.locator('#detail table[aria-label="采集记录对照"]')
        expect(table).to_be_visible()
        headers = ['指标', '上次', '本次'] + ([] if all_flat else ['变化'])
        expect(table.locator('thead th')).to_have_count(len(headers))
        expect(table.locator('thead th')).to_contain_text(headers)
        expect(table.locator('thead time')).to_have_count(2)
        return table

    def assert_history_rows(self, table, expected):
        rows = table.locator('tbody tr')
        expect(rows).to_have_count(len(expected))
        for name, cells in expected.items():
            row = rows.filter(has=self.page.get_by_text(name, exact=True))
            expect(row.locator('th')).to_have_text(name)
            expect(row.locator('td')).to_have_text(cells)

    def assert_no_delta(self):
        changes = self.page.locator('#detail .snapshot-changes')
        expect(changes.filter(has_text=re.compile(r'持平|(?:[+−-]|增加|减少|增长|下降)\s*\d'))).to_have_count(0)

    def assert_no_overflow(self):
        self.assertTrue(self.page.locator('#detail').evaluate('el => el.scrollWidth <= el.clientWidth + 1'))
        self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'))

    def test_six_zero_metrics_have_one_summary_and_six_unchanged_rows(self):
        zeros = {'播放次数': 0, '点赞数': 0, '评论数': 0, '收藏数': 0, '分享数': 0, '涨粉数': 0}
        self.catalog['works'] = [self.work]
        self.catalog['snapshots'] = []
        self.set_history(zeros, zeros)
        detail = self.visit_data(390)
        values = ['0次', '0次', '0条', '0次', '0次', '0人']
        expect(detail.locator('.work-snapshot .work-metrics dd')).to_have_text(values)
        changes = detail.locator('.snapshot-changes')
        expect(changes).to_be_visible()
        expect(changes).to_have_text('6 项指标与上次持平')
        for name in ('切换作品', '上一篇作品', '下一篇作品'):
            expect(detail.get_by_role('button', name=name, exact=True, disabled=False)).to_have_count(0)
        table = self.open_history(all_flat=True)
        self.assert_history_rows(table, {name: [value, value] for name, value in zip(zeros, values)})
        expect(detail.get_by_text(re.compile('持平'))).to_have_count(1)
        self.assert_no_overflow()
        self.assertEqual(self.errors, [])

    def test_history_preserves_units_estimates_missing_values_and_changed_fields(self):
        before, current = self.set_history(
            {'播放次数': 7, '点赞数': 3, '分享数': 5, '评论数': 9, '收藏数': 0, '完播率': None},
            {'播放次数': 7, '点赞数': 6, '分享数': 8, '评论数': None, '涨粉数': 0, '完播率': 12})
        before['units']['播放次数'] = '人'
        before['approximateMetrics'] = ['点赞数']
        current['approximateMetrics'] = ['分享数']
        detail = self.visit_data()
        expect(detail.locator('.work-snapshot .work-metrics dd')).to_have_text(['7次', '6次', '约 8次', '—', '0人', '12%'])
        self.assert_no_delta()
        self.assert_history_rows(self.open_history(), {
            '播放次数': ['7人', '7次', '—'], '点赞数': ['约 3次', '6次', '—'], '分享数': ['5次', '约 8次', '—'],
            '评论数': ['9条', '—', '—'], '收藏数': ['0次', '—', '—'], '涨粉数': ['—', '0人', '—'],
            '完播率': ['—', '12%', '—'],
        })
        self.assertEqual(self.errors, [])

    def test_history_rejects_each_identity_window_or_time_conflict(self):
        conflicts = [('account', '另一账号'), ('platformWorkId', '7000000000000000002'),
                     ('window', '近 7 天'), ('capturedAt', self.now)]
        for plays, (field, value) in enumerate(conflicts, start=17):
            with self.subTest(field=field):
                before, _ = self.set_history({'播放次数': plays, '点赞数': 0}, {'播放次数': plays + 10, '点赞数': 0})
                before[field] = value
                # A hash-only navigation would reuse the previous case's catalog.
                if self.page.url != 'about:blank':
                    self.page.reload()
                detail = self.visit_data()
                expect(detail.locator('.work-snapshot .work-metrics dd')).to_have_count(2)
                self.assert_no_delta()
                table = self.open_history()
                expect(table.locator('tbody tr td:last-child')).to_have_text(['—', '—'])
                cells = table.locator('tbody tr').filter(has_text='播放次数').locator('td')
                expected = [f'{plays}次', f'{plays + 10}次', '—']
                if field == 'capturedAt':
                    # Both distinct captures must survive, in either tie order.
                    self.assertCountEqual(cells.all_text_contents(), expected)
                else:
                    expect(cells).to_have_text(expected)
                self.assertEqual(self.errors, [])

    def test_history_browses_every_adjacent_pair_without_moving_latest_metrics(self):
        first, second, third, last = self.set_history(
            {'播放次数': 0, '完播率': 10}, {'播放次数': 4, '完播率': 12},
            {'播放次数': 3, '完播率': 12}, {'播放次数': 13, '完播率': 14})
        first['units']['完播率'] = '‰'
        self.catalog['snapshots'] = [third, first, last, second, copy.deepcopy(third)]
        detail = self.visit_data()
        latest = detail.locator('.work-snapshot .work-metrics dd')
        expect(latest).to_have_text(['13次', '14%'])
        table = self.open_history()
        pairs = [
            {'播放次数': ['3次', '13次', '+10次'], '完播率': ['12%', '14%', '+2 个百分点']},
            {'播放次数': ['4次', '3次', re.compile(r'^[−-]1次$')], '完播率': ['12%', '12%', '持平']},
            {'播放次数': ['0次', '4次', '+4次'], '完播率': ['10‰', '12%', '—']},
        ]
        self.assert_history_rows(table, pairs[0])
        expect(detail.get_by_role('button', name='更新一组', disabled=False)).to_have_count(0)
        for direction, index in [('更早一组', 1), ('更早一组', 2), ('更新一组', 1), ('更新一组', 0)]:
            detail.get_by_role('button', name=direction, exact=True).click()
            self.assert_history_rows(table, pairs[index])
            expect(latest).to_have_text(['13次', '14%'])
            if index == 2:
                expect(detail.get_by_role('button', name='更早一组', disabled=False)).to_have_count(0)
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])

    def test_collection_uses_only_selected_platform_even_without_a_snapshot(self):
        self.work['channels']['xhs'] = dict(self.other['channels']['xhs'])
        self.set_history({'播放次数': 17, '点赞数': None})
        detail = self.visit_data()
        metrics = detail.locator('.work-snapshot .work-metrics dd')
        expect(metrics).to_have_text(['17次', '—'])
        expect(detail.locator('table[aria-label="采集记录对照"]')).to_have_count(0)
        self.assert_no_delta()
        xhs = detail.locator('input[name="data-platform"][value="xhs"]')
        xhs.check()
        expect(xhs).to_be_checked()
        expect(detail.get_by_text('尚无数据快照', exact=True)).to_be_visible()
        expect(metrics).to_have_count(0)
        self.assertEqual(self.posts, [])
        detail.get_by_role('button', name='采集本作品数据', exact=True).click()
        expect(detail.get_by_text('本轮采集完成', exact=True)).to_be_visible()
        detail.locator('input[name="data-platform"][value="douyin"]').check()
        expect(metrics).to_have_text(['17次', '—'])
        expect(detail.get_by_text('尚无数据快照', exact=True)).to_have_count(0)
        expect(detail.get_by_text('本轮采集完成', exact=True)).to_have_count(0)
        self.assertEqual(self.posts, [('traffic-sync', dict(action='start', mode='works', platform='xhs', workIds=['one']))])
        self.assertEqual(self.errors, [])

    def test_keyboard_work_switching_keeps_data_selected_on_desktop_and_mobile(self):
        self.other['channels']['xhs']['publishedAt'] = (datetime.fromisoformat(self.now) - timedelta(days=2)).isoformat()
        one, two = self.catalog['snapshots']
        one['units'] = {'播放次数': '次', '点赞数': '次'}
        two['units'] = {'观看数': '次'}
        self.visit_data()
        detail = self.page.locator('#detail')
        current = self.page.locator('.work-switch-item[aria-current]:visible')

        def assert_work(title, values):
            expect(self.page.get_by_role('dialog', name=title, exact=True)).to_be_visible()
            expect(detail.get_by_role('tab', name='数据', exact=True)).to_have_attribute('aria-selected', 'true')
            expect(detail.get_by_role('button', name='AI 复盘', exact=True)).to_have_attribute('aria-expanded', 'false')
            expect(detail.locator('.work-snapshot .work-metrics dd')).to_have_text(values)

        expect(current).to_be_visible()
        expect(current).to_contain_text('作品甲')
        current.press('ArrowRight')
        assert_work('作品乙', ['999次'])
        expect(current).to_be_focused()
        self.page.keyboard.press('ArrowLeft')
        assert_work('作品甲', ['17次', '0次'])
        expect(current).to_be_focused()
        detail.get_by_role('tab', name='数据', exact=True).press('ArrowLeft')
        expect(detail.get_by_role('tab', name='发布', exact=True)).to_be_focused()
        assert_work('作品甲', ['17次', '0次'])
        detail.get_by_role('button', name='下一篇作品', exact=True).press('Enter')
        assert_work('作品乙', ['999次'])
        expect(current).to_contain_text('作品乙')
        detail.get_by_role('button', name='上一篇作品', exact=True).press('Space')
        assert_work('作品甲', ['17次', '0次'])
        expect(current).to_contain_text('作品甲')

        self.page.set_viewport_size(dict(width=390, height=1000))
        expect(current).to_be_hidden()
        detail.get_by_role('button', name='切换作品', exact=True).press('Enter')
        expect(current).to_be_visible()
        expect(current).to_contain_text('作品甲')
        self.assert_no_overflow()
        target = self.page.locator('.work-switch-item:visible').filter(has_text='作品乙')
        expect(target).to_be_visible()
        target.press('Enter')
        assert_work('作品乙', ['999次'])
        expect(detail.get_by_role('button', name='切换作品', exact=True)).to_be_focused()
        self.assert_no_overflow()
        self.assertEqual(self.posts, [])
        self.assertEqual(self.errors, [])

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
