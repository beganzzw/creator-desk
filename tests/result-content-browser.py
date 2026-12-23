"""Run against an isolated frontend via DESK_TEST_URL; all business API calls are fixtures."""
import os
import unittest
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright


class ResultContentBrowser(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get('CHROME_CHANNEL', 'chrome'))

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def test_bot_result_renders_readable_sections_tables_and_lists_without_executing_markup(self):
        context = self.browser.new_context(service_workers='block', viewport={'width': 390, 'height': 844})
        self.addCleanup(context.close)
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        result = '''## 结论

已核对三项内容，保留一项修改。

| 平台 | 结果 |
| --- | --- |
| 小红书 | 文案已核对 |
| YouTube | 封面待确认 |

- [x] 检查音轨
- [ ] 核对封面

<script>window.botInjected = true</script>

[不安全链接](javascript:alert(1))

![外部图片](https://external.invalid/secret.png)

```text
''' + '长内容' * 120 + '\n```'
        work = {'id': 'one', 'title': '结果展示样片', 'series': '隔离测试', 'channels': {}}
        catalog = {'works': [work], 'platforms': [{'id': 'youtube', 'name': 'YouTube'}], 'states': {}, 'snapshots': [], 'agentTasks': []}
        handoff = {'id': 'handoff-one', 'workId': 'one', 'botId': None, 'botName': '文案 Bot', 'platform': '',
                   'status': 'done', 'instructions': '检查文案', 'result': result, 'packet': {'work': work, 'assets': []}}

        def api(route):
            path = urlsplit(route.request.url).path.removeprefix('/api/')
            data = {'catalog': catalog, 'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': [handoff]},
                    'traffic-sync': {'status': 'idle'}, 'sticker-sync': {'status': 'idle'}, 'update': {'currentVersion': 'test'}}.get(path, {})
            route.fulfill(json=data)

        context.route('**/api/**', api)
        page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        page.goto(os.environ['DESK_TEST_URL'].rstrip('/') + '/?work=one#archive')
        page.locator('#detail [data-handoff-work]').click()
        report = page.get_by_role('region', name='处理结果', exact=True)
        expect(report.get_by_role('heading', name='结论', exact=True)).to_be_visible()
        expect(report.get_by_role('table')).to_contain_text('封面待确认')
        expect(report.get_by_role('checkbox')).to_have_count(2)
        expect(report.get_by_role('checkbox').first).to_be_disabled()
        expect(report.get_by_role('button', name='复制结果', exact=True)).to_be_visible()
        expect(report.locator('textarea, script, iframe, img, a[href^="javascript:"]')).to_have_count(0)
        self.assertIsNone(page.evaluate('window.botInjected'))
        widths = page.locator('#handoff').evaluate('''el => ({width: el.clientWidth, scroll: el.scrollWidth,
          overflowing: [...el.querySelectorAll('*')].filter(node => node.getBoundingClientRect().width > el.clientWidth)
            .slice(0, 8).map(node => ({tag: node.tagName, cls: node.className, width: node.getBoundingClientRect().width}))})''')
        self.assertLessEqual(widths['scroll'], widths['width'], str(widths))
        self.assertEqual(errors, [])


if __name__ == '__main__':
    unittest.main()
