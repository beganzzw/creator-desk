"""Run against an isolated Next frontend with DESK_TEST_URL and Python Playwright.
All API requests use local fixtures, including traffic reads and writes.
"""
import os
import unittest
from playwright.sync_api import expect, sync_playwright


PLATFORMS = [{'id': 'channels', 'name': '微信视频号'}, {'id': 'wechat', 'name': '微信公众号'}]
CATALOG = {'platforms': PLATFORMS, 'snapshots': [], 'works': [], 'states': {}}


def entry(key, account, status, **fields):
    return dict(id=key, platform='channels', mode='works', account=account, status=status, **fields)


def batch(key, status, entries):
    return dict(id=key, status=status, entries=entries, automatic=False)


class TrafficBrowser(unittest.TestCase):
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
        self.response_status = 200
        self.state = {}
        self.context.route('**/api/**', self.api)

    def api(self, route):
        path = route.request.url.split('/api/')[1].split('?')[0]
        if path == 'traffic-sync' and route.request.method == 'POST':
            self.posts.append(route.request.post_data_json)
            route.fulfill(status=self.response_status, json=self.reply)
            return
        route.fulfill(json={'catalog': CATALOG, 'traffic-sync': self.state, 'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []}}.get(path, {}))

    def desk(self, current=None, **extra):
        self.state = {'batch': current, 'status': current['status'] if current else 'idle', 'version': 'shown', **extra}
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#analytics?collection=1')
        return self.drawer()

    def drawer(self):
        tools = self.page.get_by_role('dialog', name='采集工具')
        expect(tools.get_by_role('button', name='关闭采集工具')).to_be_visible()
        return tools

    def test_agenda_groups_beijing_days_and_keeps_plan_distinct_from_booking(self):
        from datetime import date, timedelta
        today = date.fromisoformat(self.page.evaluate("new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})"))
        def work(title, offset, stamp, status):
            at = str(today + timedelta(days=offset)) + 'T' + stamp
            return {'id':title, 'title':title, 'series':'测试', 'channels':{'channels':dict(status=status, scheduledAt=at)}}
        works = [work('明日',1,'00:00','booked'), work('今日',0,'23:59','planned'), work('后日',2,'00:00','planned')]
        self.context.route('**/api/catalog', lambda r:r.fulfill(json={**CATALOG,'works':works}))
        drafts = [{'id': 'pending', 'workId': '今日'}, {'id': 'chosen', 'workId': '明日', 'adoptedId': 'chosen'}]
        self.context.route('**/api/creative-drafts?summary=1', lambda r: r.fulfill(json={'items': drafts}))
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        events = self.page.locator('.focus-event')
        expect(events).to_have_count(2)
        expect(events.first).to_contain_text('仅计划')
        expect(events.last).to_contain_text('已预约')
        pending = self.page.get_by_role('region', name='待处理')
        expect(pending).to_contain_text('暂无待处理事项')
        expect(self.page.locator('.audience-card,.overview-metrics,.traffic-sync,.strip')).to_have_count(0)
        pending.get_by_role('link', name='AI 草稿').click()
        rows = self.page.locator('.draft-list li')
        expect(rows).to_have_count(2)
        self.page.get_by_role('combobox', name='采用状态').click()
        self.page.get_by_role('option', name='未采用', exact=True).click()
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text('今日')
        self.assertEqual(self.posts, [])

    def test_analytics_collects_once_and_shows_progress_without_navigation(self):
        self.state = {'status': 'idle'}
        self.reply = {'status': 'running', 'batch': batch('active', 'running', [entry('a', '甲', 'running')])}
        self.page.set_viewport_size({'width': 390, 'height': 850})
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#analytics')
        card = self.page.get_by_role('region', name='账号概况')
        expect(card).to_be_visible()
        self.assertTrue(card.evaluate('(e) => e.scrollWidth <= e.clientWidth + 1'))
        trigger = self.page.get_by_role('button', name='采集工具', exact=True)
        expect(trigger).to_have_attribute('aria-expanded', 'false')
        trigger.click()
        tools = self.drawer()
        button = tools.get_by_role('button', name='立即全量采集')
        expect(button).to_be_enabled()
        self.assertEqual(self.posts, [])
        button.click()
        expect(tools.get_by_role('button', name='采集中 0/1')).to_be_disabled()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#analytics?collection=1')
        tools.get_by_role('button', name='关闭采集工具').click()
        expect(trigger).to_have_attribute('aria-expanded', 'false')
        expect(self.page.get_by_role('status').filter(has_text='采集中')).to_be_visible()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#analytics')
        trigger.click()
        expect(tools.get_by_role('button', name='采集中 0/1')).to_be_disabled()
        self.assertEqual(self.posts, [{'action': 'start', 'scope': 'all', 'mode': 'works'}])

    def test_strategy_defaults_and_manual_full_capture_when_off(self):
        tools = self.desk()
        strategy = tools.get_by_role('combobox', name='采集策略')
        expect(strategy).to_be_enabled()
        expect(strategy).to_contain_text('智能采集')
        expect(tools.get_by_role('switch')).to_have_count(0)
        tools.get_by_role('button', name='关闭采集工具').click()
        expect(strategy).not_to_be_visible()
        self.page.get_by_role('button', name='采集工具', exact=True).click()
        for value, label in [('full', '全量采集'), ('smart', '智能采集'), ('off', '关闭自动采集')]:
            self.reply = {'status': 'idle', 'strategy': value}
            strategy.click()
            self.page.get_by_role('option', name=label, exact=True).click()
            expect(strategy).to_contain_text(label)
        self.assertEqual(self.posts, [{'action': 'settings', 'strategy': s} for s in ('full', 'smart', 'off')])
        self.reply = {'status':'running', 'batch':batch('active','running',[entry('a','甲','running')])}
        tools.get_by_role('button', name='立即全量采集').click()
        expect(tools.get_by_role('button', name='采集中 0/1')).to_be_disabled()
        self.assertEqual(self.posts[-1], {'action':'start', 'scope':'all', 'mode':'works'})

    def test_smart_cadence_uses_beijing_wall_time_and_ignores_old_schedule(self):
        self.page.set_viewport_size({'width': 390, 'height': 850})
        rows = [dict(platform='channels', account='甲', workDays=1, followerDays=3, boosted=True,
                     nextWorkAt='2026-12-10 00:05:00', nextFollowerAt='2026-12-12T23:59:00'),
                dict(platform='wechat', account='乙', workDays=None, followerDays=7, needsLogin=True,
                     nextWorkAt=None, nextFollowerAt=None)]
        tools = self.desk(strategy='smart', cadence=rows, autoTrack=True, schedule=[{'nextAt': '1999-01-01 10:00'}])
        table = tools.get_by_role('table', name='智能采集计划（北京时间）')
        first = table.get_by_role('row').filter(has_text='甲')
        for text in ['微信视频号', '已提频', '2026-12-10 00:05', '每天', '2026-12-12 23:59', '每 3 天']:
            expect(first).to_contain_text(text)
        second = table.get_by_role('row').filter(has_text='乙')
        expect(second).to_contain_text('待登录')
        expect(second.get_by_role('cell').nth(1)).to_have_text('—')
        expect(second.get_by_role('cell').last).to_have_text('每 7 天')
        self.assertTrue(table.evaluate('e => e.scrollWidth <= e.parentElement.clientWidth + 1'))
        expect(tools).not_to_contain_text('1999-01-01')
        for value, label in [('full', '全量采集'), ('off', '关闭自动采集')]:
            self.reply = {**self.state, 'strategy': value}
            tools.get_by_role('combobox', name='采集策略').click()
            self.page.get_by_role('option', name=label, exact=True).click()
            expect(tools.get_by_role('combobox')).to_contain_text(label)
            expect(table).to_have_count(0)
            expect(tools).not_to_contain_text('1999-01-01')

    def test_single_and_bulk_retries_keep_the_original_batch_and_account(self):
        first = entry('A', '甲', 'failed', message='browser_timeout', attempts=2, autoRetries=1, canRetry=True)
        second = entry('B', '乙', 'failed', message='permission_denied')
        skipped = {**entry('skip', '', 'skipped', message='此账号或平台没有已发布或已上架的作品。'), 'platform': 'wechat'}
        done = entry('ok', '丙', 'done', report={'skipped': [{'workId': 'one', 'reason': 'work_missing'}]})
        current = batch('original', 'partial', [first, second, skipped, done])
        tools = self.desk(current)
        expect(tools.locator('.traffic-status strong')).to_have_text('手动采集 · 2 项待重试')
        expect(tools.locator('.traffic-status')).not_to_contain_text('失败 2')
        expect(tools.get_by_text('失败 · 浏览器读取超时')).to_be_visible()
        expect(tools.get_by_text('失败 · 当前账号没有读取权限')).to_be_visible()
        tools.get_by_role('button', name='关闭采集工具').click()
        expect(self.page.locator('.traffic-results')).not_to_be_visible()
        self.page.get_by_role('button', name='采集工具', exact=True).click()
        folded = tools.locator('.traffic-folded')
        expect(folded).not_to_have_attribute('open', '')
        folded.locator(':scope > summary').click()
        expect(folded.get_by_text('无已发或已上架作品', exact=True)).to_be_visible()
        done_row = tools.locator('.traffic-results .traffic-result-entry').filter(has_text='丙')
        done_row.locator(':scope > summary').click()
        expect(done_row.get_by_text('后台清单中未找到', exact=True)).to_be_visible()
        buttons = tools.get_by_role('button', name='重试')
        expect(buttons).to_have_count(3)
        self.reply = {'status': 'running', 'batch': batch('original', 'running', [{**first, 'canRetry': False}, {**second, 'status': 'running'}, skipped, done])}
        tools.get_by_role('button', name='重试 · 微信视频号 · 乙 · 已发作品').click()
        expect(tools.get_by_role('button', name='重试')).to_have_count(0)
        expect(tools.locator('.traffic-status strong')).to_have_text('手动采集 · 采集中')
        self.assertEqual(self.posts, [{'action': 'retry', 'batchId': 'original', 'taskId': 'B', 'version': 'shown'}])
        self.page.reload()
        tools.get_by_role('button', name='重试全部失败项（2）').click()
        expect(tools.get_by_role('button', name='重试')).to_have_count(0)
        self.assertEqual(self.posts[-1], {'action': 'retry', 'batchId': 'original', 'version': 'shown'})

    def test_cancelled_partial_and_successful_retry_show_final_outcomes(self):
        recovered = entry('recovered', '甲', 'done', attempts=2, autoRetries=1,
                          lastFailure={'reason': 'browser_timeout', 'message': '读取超时。', 'at': '2026-06-01 10:39'})
        tools = self.desk(batch('current', 'partial', [recovered, entry('stop', '乙', 'cancelled')]))
        expect(tools.locator('.traffic-status strong')).to_have_text('手动采集 · 已结束，1 项已取消')
        expect(tools.locator('.traffic-status')).not_to_contain_text('已取消 1')
        expect(tools.get_by_role('button', name='重试')).to_have_count(0)
        tools.locator('.traffic-results .traffic-result-entry > summary').click()
        expect(tools.get_by_text('最近失败 · 读取超时。')).to_be_visible()
        expect(tools.get_by_text('已尝试 2 次 · 自动补采 1 次')).to_be_visible()
        self.assertEqual(self.posts, [])

    def test_login_and_read_only_history(self):
        login = entry('login', '甲', 'awaiting_login', message='账号需要登录', login={'taskSpaceId': 42, 'pageLabel': 'p1'})
        previous = batch('history', 'failed', [entry('old', '历史账号', 'failed', message='browser_timeout', attempts=3,
                                                    autoRetries=2, lastFailure='browser_disconnected')])
        current = batch('current', 'awaiting_login', [login])
        self.state = dict(batch=current, status='awaiting_login', lastAutomaticBatch=previous, version='shown')
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        self.page.get_by_role('region', name='待处理').get_by_role('link', name='处理登录').click()
        expect(self.page).to_have_url(os.environ['DESK_TEST_URL'] + '/#analytics?collection=1')
        tools = self.drawer()
        expect(tools.get_by_text('登录窗口 42 p1')).to_be_visible()
        resume = tools.get_by_role('button', name='登录后继续 · 微信视频号 · 甲 · 已发作品')
        expect(resume).to_be_enabled()
        tools.get_by_text('上次自动采集 · 1 项失败').click()
        history = tools.locator('.traffic-batch-history')
        history.locator('.traffic-entry-details > summary').click()
        expect(history.get_by_text('已尝试 3 次 · 自动补采 2 次')).to_be_visible()
        expect(history.get_by_text('失败 · 浏览器连接中断', exact=True)).to_be_visible()
        expect(history.locator('button')).to_have_count(0)
        self.reply = {'status': 'running', 'batch': batch('current', 'running', [{**login, 'status': 'running'}])}
        resume.click()
        expect(resume).to_have_count(0)
        self.assertEqual(self.posts, [{'action': 'resume', 'taskId': 'login'}])

    def test_parked_batch_and_rejected_stale_write(self):
        failed = entry('failure', '甲', 'failed', message='creator_read_failed')
        held = batch('parked', 'awaiting_login', [entry('hold', '乙', 'awaiting_login', message='请登录')])
        tools = self.desk(batch('old', 'running', [failed, entry('active', '丙', 'running')]), waitingBatch=held)
        expect(tools.get_by_text('待登录 · 请登录')).to_be_visible()
        expect(tools.get_by_role('button', name='登录后继续')).to_have_count(0)
        retry = tools.get_by_role('button', name='重试 · 微信视频号 · 甲 · 已发作品')
        expect(retry).to_be_disabled()
        self.desk(batch('old', 'failed', [failed]))
        self.page.reload()
        expect(retry).to_be_enabled()
        self.response_status = 409
        self.reply = {'error': '批次已变化'}
        self.state = {'status': 'done', 'batch': batch('new', 'done', [entry('new-task', '乙', 'done')])}
        retry.click()
        expect(tools.get_by_role('alert')).to_contain_text('批次已变化')
        expect(retry).to_have_count(0)
        self.assertEqual(self.posts, [{'action': 'retry', 'batchId': 'old', 'taskId': 'failure', 'version': 'shown'}])

    def test_progress_reports_ended_tasks_separately_and_preserves_zero_partial_and_missing_results(self):
        zero = entry('zero', '零值账号', 'done', report={'observed': 0, 'matched': 0, 'snapshots': 0, 'complete': False})
        failed = entry('failed', '失败账号', 'failed', message='browser_timeout')
        active = entry('active', '读取账号', 'running')
        tools = self.desk(batch('progress', 'running', [zero, failed, active]))
        progress = tools.get_by_role('progressbar')
        expect(progress).to_have_attribute('value', '2')
        expect(progress).to_have_attribute('max', '3')
        expect(tools.get_by_text('成功 1 项', exact=True)).to_be_visible()
        row = tools.locator('.traffic-results .traffic-result-entry')
        expect(row).to_contain_text('读取 0')
        expect(row).to_contain_text('匹配 0')
        expect(row).to_contain_text('快照 0')
        expect(row).to_contain_text('部分列表')
        expect(row).not_to_have_attribute('open', '')
        self.assertEqual(self.posts, [])


if __name__ == '__main__':
    unittest.main()
