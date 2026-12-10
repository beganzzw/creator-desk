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
        route.fulfill(json={'catalog': CATALOG, 'traffic-sync': self.state}.get(path, {}))

    def desk(self, current=None, **extra):
        self.state = {'batch': current, 'status': current['status'] if current else 'idle', 'version': 'shown', **extra}
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#review')
        return self.page.locator('.review-tools')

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
        tools.get_by_role('button', name='展开采集工具').click()
        tools.locator('.traffic-results .traffic-result-entry > summary').click()
        expect(tools.get_by_text('最近失败 · 读取超时。')).to_be_visible()
        expect(tools.get_by_text('已尝试 2 次 · 自动补采 1 次')).to_be_visible()
        self.assertEqual(self.posts, [])

    def test_login_and_read_only_history(self):
        login = entry('login', '甲', 'awaiting_login', message='账号需要登录', login={'taskSpaceId': 42, 'pageLabel': 'p1'})
        previous = batch('history', 'failed', [entry('old', '历史账号', 'failed', message='browser_timeout', attempts=3,
                                                    autoRetries=2, lastFailure='browser_disconnected')])
        tools = self.desk(batch('current', 'awaiting_login', [login]), lastAutomaticBatch=previous)
        expect(tools.get_by_text('登录窗口 42 p1')).to_be_visible()
        resume = tools.get_by_role('button', name='登录后继续 · 微信视频号 · 甲 · 已发作品')
        expect(resume).to_be_enabled()
        tools.get_by_role('button', name='展开采集工具').click()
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
