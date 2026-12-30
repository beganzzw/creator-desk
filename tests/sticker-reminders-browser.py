"""Run with DESK_TEST_URL pointed at an isolated frontend. All API requests use fixtures."""
import os
import re
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class StickerReminders(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = os.environ['DESK_TEST_URL'].rstrip('/')
        if urlsplit(cls.base).port == 8789:
            raise ValueError('DESK_TEST_URL must use an isolated frontend, not port 8789')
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
        self.main = self.page.locator('#main')
        self.sticker_link = self.page.locator('.top-right .top-actions a[aria-label="微信表情"]')
        self.posts = []
        self.writes = []
        self.publication = {'platforms': [{'id': 'xhs', 'name': '小红书'}]}
        self.sync_actions = []
        self.sticker_traffic = dict(status='idle', batch=None, task=None, version='0')
        self.sticker_reply = None
        self.snapshots = []
        self.states = {'queued': '待审核', 'approved': '审核通过 · 待上架', 'listed': '已上架'}
        self.works = [{'id': 'work-1', 'series': '专辑', 'title': '测试专辑1', 'channels': {'stickers': {'status': 'listed'}}}]
        self.reads = 0
        self.reject = False
        self.preferences = {'desktop': False, 'sound': False, 'quietStart': '', 'quietEnd': '',
                            'attention': True, 'failure': True, 'ready': True, 'published': True, 'collection': False}
        self.groups = [self.group(1)]
        self.badge = self.page.locator('#reminders-btn .nav-badge')
        self.dialog = self.page.locator('#reminders')
        self.context.route('**/api/**', self.api)

    @staticmethod
    def group(key, *, pending=False):
        at = f'2026-06-01 12:00:{key:02d}'
        summary = '审核通过，等待上架' if pending else '专辑已上架'
        return {'id': f'stickers:{key}', 'title': f'测试专辑{key}', 'category': '待处理' if pending else '已发布',
                'platform': 'stickers', 'pending': pending, 'unread': True, 'at': at, 'summary': summary,
                'action': '查看作品', 'target': {'kind': 'work', 'workId': f'work-{key}'},
                'events': [{'id': key, 'text': summary, 'at': at, 'unread': True}]}

    def messages(self, route):
        if route.request.method == 'GET':
            self.reads += 1
        elif route.request.method == 'POST':
            body = route.request.post_data_json
            self.posts.append(body)
            if self.reject:
                route.fulfill(status=503, json={'error': '模拟读取失败'})
                return
            if body['action'] == 'read':
                for group in self.groups:
                    for event in group['events']:
                        if event['id'] in body['ids']:
                            event['unread'] = False
                    group['unread'] = any(event['unread'] for event in group['events'])
            elif body['action'] == 'clearRead' and body.get('confirmed') is True:
                for group in self.groups:
                    if not group['pending']:
                        group['events'] = [event for event in group['events'] if event['unread']]
                self.groups = [group for group in self.groups if group['events']]
            elif body['action'] == 'claim':
                claimed = [g.pop('alertId') for g in self.groups if g.get('alertId') in body['ids']]
                return route.fulfill(json={'claimed':claimed})
            elif body['action'] == 'preferences':
                self.preferences.update(body['preferences'])
            else:
                route.fulfill(status=400, json={'error': '未知消息操作'})
                return
        else:
            route.fulfill(status=405, json={})
            return
        route.fulfill(json={'groups': self.groups, 'unreadCount': sum(g['unread'] for g in self.groups),
                            'pendingCount': sum(g['pending'] for g in self.groups), 'preferences': self.preferences})

    def api(self, route):
        endpoint = route.request.url.split('/api/')[1].split('?')[0]
        if route.request.method != 'GET':
            self.writes.append(endpoint)
        if endpoint == 'messages':
            return self.messages(route)
        if endpoint in ('publication-sync', 'sticker-sync', 'traffic-sync', 'sticker-traffic') and route.request.method == 'POST':
            self.sync_actions.append((endpoint, route.request.post_data_json))
        if endpoint == 'sticker-traffic':
            if route.request.method == 'POST' and self.sticker_reply is not None:
                self.sticker_traffic = self.sticker_reply
            eligible = [dict(workId=w['id'], title=w['title'], platform='stickers', account=c.get('account'),
                             publishedAt=c.get('publishedAt')) for w in self.works
                        if (c := w['channels'].get('stickers')) and c['status'] == 'listed']
            return route.fulfill(json=dict(self.sticker_traffic, eligible=eligible, accounts=[]))
        if endpoint == 'traffic-sync':
            return route.fulfill(json=dict(status='idle', batch=None, task=None, eligible=[], accounts=[]))
        if endpoint == 'accounts':
            return route.fulfill(json={'accounts': [], 'aliases': []})
        if endpoint == 'publication-sync':
            return route.fulfill(json=self.publication)
        if endpoint == 'sticker-sync':
            route.fulfill(json={'status': 'done', 'mode': 'manual', 'message': '', 'lastCheckedAt': '2026-06-01T04:00:00.000Z',
                                'report': {'checked': 2, 'changed': 0, 'skipped': 0}, 'changes': []})
            return
        state = {'states': self.states, 'snapshots': self.snapshots, 'works': self.works,
                 'platforms': [{'id': 'xhs', 'name': '小红书'}, {'id': 'stickers', 'name': '微信表情开放平台'}]}
        route.fulfill(json=state if endpoint == 'catalog' else {})

    def mixed_catalog(self):
        self.states.update(published='已发布')
        self.works[0]['channels']['stickers'].update(account='表情甲', publishedAt='2026-05-01')
        self.works.extend([
            dict(id='work-2', title='测试专辑2', series='专辑', channels={
                'stickers': dict(status='listed', account='表情乙', publishedAt='2026-05-02')}),
            dict(id='work-3', title='测试专辑3', series='专辑', channels={
                'stickers': dict(status='approved', account='表情甲')}),
            dict(id='video', title='普通作品', series='视频系列', channels={
                'xhs': dict(status='published', account='视频甲', publishedAt='2026-04-01 12:00')}),
        ])
        self.snapshots = [
            dict(workId='work-1', platform='stickers', capturedAt='2026-06-03', metrics={'累计下载': 127, '累计发送': 684}),
            dict(workId='work-2', platform='stickers', capturedAt='2026-06-02', metrics={'累计下载': 93, '累计发送': 0}),
            dict(workId='work-1', platform='stickers', capturedAt='2026-06-01', metrics={'累计下载': 42, '累计发送': 153}),
            dict(workId='video', platform='xhs', capturedAt='2026-05-01', metrics={'观看数': 321}),
            # An old snapshot alone must not add a sticker column to an ordinary work.
            dict(workId='video', platform='stickers', capturedAt='2026-04-01', metrics={'累计下载': 451, '累计发送': 752}),
        ]

    def expect_stickers(self):
        expect(self.page).to_have_url(self.base + '/#stickers')
        expect(self.main.get_by_role('heading', name='微信表情', exact=True)).to_be_visible()
        expect(self.main.locator('[data-album="work-1"]')).to_be_visible()

    def expect_no_stickers(self):
        # The top-right link remains available on all of these pages.
        expect(self.main).not_to_contain_text(re.compile('微信表情|专辑|表情甲|表情乙|待上架|去上架|累计下载|累计发送|表情包下载|表情包发送'))
        expect(self.main.locator('[data-album], [data-platform=stickers], [data-review-plat=stickers], '
                                 '[data-channel=stickers], [data-platform-column=stickers], .sticker-sync-control')).to_have_count(0)

    def expect_album_metrics(self, row, metrics):
        # Tables can share column labels. Cards display the labels beside their values.
        headers = self.main.get_by_role('columnheader').all_inner_texts()
        for label, value in metrics.items():
            amount = rf'(?<!\d){value}(?!\d)'
            column = next((i for i, text in enumerate(headers) if label in text), None)
            if column is not None:
                expect(row.locator(':scope > *').nth(column)).to_contain_text(re.compile(amount))
            else:
                pair = rf'{label}\s*[:：]?\s*{amount}|{amount}\s*次?\s*{label}'
                expect(row).to_contain_text(re.compile(pair), use_inner_text=True)

    def open_album(self, work):
        row = self.main.locator(f'[data-album="{work["id"]}"]')
        label = '查看专辑 · ' + work['title']
        button = row.get_by_role('button', name=label, exact=True)
        expect(button).to_have_attribute('aria-label', label)
        button.click()
        dialog = self.page.get_by_role('dialog', name=work['title'], exact=True)
        expect(dialog).to_have_attribute('data-work-id', work['id'])
        return dialog

    def open_center(self):
        self.page.locator('#reminders-btn').click()
        expect(self.page.get_by_role('dialog', name='消息中心')).to_have_attribute('id', 'reminders')
        preferences = self.dialog.get_by_role('button', name='偏好设置', exact=True)
        expect(preferences).to_be_enabled()
        expect(preferences.locator('svg')).to_be_visible()

    def close_center(self):
        self.dialog.get_by_role('button', name='关闭消息中心').click()
        expect(self.dialog).to_have_count(0)

    def test_reminder_is_visible_across_views_and_reads_only_displayed_ids(self):
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        expect(self.badge).to_have_text('1')
        self.open_center()
        expect(self.dialog).to_contain_text('测试专辑1')
        self.assertEqual(self.writes, [])
        # A second change arrives on the server before the user reads the first.
        self.groups.insert(0, self.group(2))
        read_all = self.dialog.get_by_role('button', name='全部已读')
        read_all.click()
        expect(self.dialog).to_contain_text('测试专辑2')
        expect(self.badge).to_have_text('1')
        self.assertEqual(self.posts, [{'action': 'read', 'ids': [1]}])
        self.reject = True
        read_all.click()
        expect(self.dialog).to_contain_text('模拟读取失败')
        expect(self.badge).to_have_text('1')
        expect(self.dialog.locator('[data-message-read="2"]')).to_be_visible()
        self.reject = False
        read_all.click()
        expect(read_all).to_be_disabled()
        expect(self.dialog).to_contain_text('历史消息 · 2 组')
        expect(self.dialog).not_to_contain_text('模拟读取失败')
        expect(self.badge).to_have_count(0)
        self.assertEqual(self.posts[1:], [{'action': 'read', 'ids': [2]}] * 2)
        self.close_center()
        self.page.locator('a[data-view=distribution]').click()
        details = self.main.get_by_role('button', name='核对详情')
        details.click()
        expect(details).to_have_attribute('aria-expanded', 'true')
        self.expect_no_stickers()
        self.page.reload()
        details.click()
        expect(self.main.get_by_role('combobox', name='同步平台')).to_be_visible()
        self.expect_no_stickers()
        self.sticker_link.click()
        self.expect_stickers()
        self.open_center()
        expect(self.dialog).to_contain_text('历史消息 · 2 组')
        expect(read_all).to_be_disabled()
        expect(self.dialog.locator('[data-message-read], [data-message-read-group]')).to_have_count(0)
        expect(self.badge).to_have_count(0)
        self.assertEqual(self.writes, ['messages'] * 3)

    def test_title_conflict_requires_confirmation(self):
        suggestion=dict(token='fixture',platformTitle='平台修改后的标题',account='测试',noteId='b'*24,status='booked',at='2026-06-02 08:00',publishedAt='2026-06-01 09:00')
        last=dict(at='2026-06-01T04:00:00.000Z',checked=1,changed=0,suggestions=[suggestion])
        self.publication=dict(platforms=[dict(id='xhs',name='小红书',pending=0,last=last)])
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        box=self.page.locator('.publication-candidate')
        expect(box).to_contain_text('平台修改后的标题')
        for width in (1440,390,320):
            self.page.set_viewport_size(dict(width=width,height=844))
            self.assertTrue(box.evaluate('e=>e.scrollWidth<=e.clientWidth+1'))
        box.get_by_text('关联笔记并更正本地登记').click()
        box.get_by_text('取消').click()
        self.assertEqual(self.sync_actions,[])
        box.get_by_text('关联笔记并更正本地登记').click()
        with self.page.expect_response('**/api/publication-sync'):
            box.get_by_text('确认改为预约').click()
        self.assertEqual(self.sync_actions,[('publication-sync',dict(platform='xhs',confirmBooking='fixture'))])

    def test_publication_platform_results_and_independent_sticker_action(self):
        last = {'at': '2026-06-01T04:00:00.000Z', 'checked': 5, 'changed': 1,
                'issues': ['账号未登录'], 'loginRequired': True}
        self.publication = {'last': last, 'platforms': [
            {'id': 'xhs', 'name': '小红书', 'pending': 0, 'last': last},
            {'id': 'wechat', 'name': '微信公众号', 'pending': 3, 'last': None},
            {'id': 'channels', 'name': '视频号', 'pending': 2, 'last': dict(last, issues=[])}]}
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        sync = self.page.locator('.publication-sync')
        rows = sync.locator('.publication-sync-platform')
        expect(rows).to_have_count(2)
        expect(sync).to_contain_text('待核对 5 条')
        sync.get_by_role('button',name='核对详情').click()
        expect(rows).to_have_count(3)
        expect(rows.filter(has_text='小红书')).to_contain_text('待核对 0 条')
        expect(rows.filter(has_text='微信公众号')).to_contain_text('暂无同步记录')
        expect(rows.filter(has_text='视频号')).to_contain_text('待登录')
        expect(sync.get_by_text('账号未登录', exact=True)).to_have_count(1)
        expect(sync.get_by_text('核对 5 条 · 变更 1 条', exact=True)).to_have_count(2)
        select = sync.get_by_role('combobox', name='同步平台')
        expect(select).to_contain_text('全部作品平台')
        start = sync.get_by_role('button', name='立即同步', exact=True)
        start.click()
        select.click()
        self.page.get_by_role('option', name='微信公众号').click()
        start = sync.get_by_role('button',name='同步微信公众号',exact=True)
        self.publication.update(running=True, current='wechat')
        start.click()
        expect(rows.filter(has_text='微信公众号')).to_contain_text('核对中')
        expect(sync.get_by_text('核对中', exact=True)).to_have_count(1)
        expect(start).to_be_disabled()
        expect(select).to_contain_text('微信公众号')
        self.page.set_viewport_size({'width': 360, 'height': 800})
        self.assertTrue(sync.evaluate('el => el.scrollWidth <= el.clientWidth'))
        self.expect_no_stickers()
        self.sticker_link.click()
        self.expect_stickers()
        expect(sync).to_have_count(0)
        with self.page.expect_response(lambda r: r.url.endswith('/api/sticker-sync') and r.request.method == 'POST'):
            self.main.get_by_role('button', name='微信表情核对', exact=True).click()
        self.assertEqual(self.sync_actions, [('publication-sync', {'platform': 'all'}),
                                             ('publication-sync', {'platform': 'wechat'}),
                                             ('sticker-sync', {'action': 'start'})])

    def test_publication_title_and_retry_fit_without_nested_scroll(self):
        issue = '登记的短标题 · 未匹配'
        work = dict(workId='w1', title='作品列表里的完整标题', platformTitle='登记的短标题',
                    platform='wechat__image_set', issue=issue, message='未匹配')
        last = dict(issues=[issue, '另一条记录未匹配'], workIssues=[work], checked=2, changed=0)
        self.publication = dict(platforms=[dict(id='wechat', name='微信公众号', pending=2, last=last)])
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        results = self.page.locator('.publication-sync-result')
        expect(results.get_by_role('button', name=work['title'])).to_have_attribute('data-work', 'w1')
        expect(results).to_contain_text(work['platformTitle'])
        for width in (1440, 390, 320):
            self.page.set_viewport_size(dict(width=width, height=800))
            expect(results.get_by_role('button', name='重新核对')).to_be_visible()
            self.assertTrue(results.evaluate('e => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1'))

    def test_login_required_offers_continue_check(self):
        last = {'at': '2026-06-01T04:00:00.000Z', 'checked': 1, 'changed': 0,
                'issues': ['示例创作者 · 小红书登录已失效，请在绑定的浏览器环境登录'], 'loginRequired': True,
                'loginAccounts': ['示例创作者']}
        self.publication = {'platforms': [{'id': 'xhs', 'name': '小红书', 'pending': 1, 'last': last}]}
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        sync = self.page.locator('.publication-sync')
        card = sync.locator('.publication-sync-platform')
        expect(card).to_contain_text('登录已失效')
        button = card.get_by_role('button', name='已登录，继续核对', exact=True)
        expect(button.locator('svg')).to_be_visible()
        for width in (1440, 320):
            self.page.set_viewport_size(dict(width=width, height=800))
            for action in (button, sync.get_by_role('button', name='立即同步'), sync.get_by_role('button', name='核对详情')):
                expect(action.locator('svg')).to_be_visible()
                self.assertTrue(action.evaluate('e => e.offsetWidth === e.offsetHeight && e.offsetWidth >= (innerWidth <= 640 ? 44 : 32)'))
        self.publication.update(running=True, current='xhs')
        with self.page.expect_response(lambda r: r.url.endswith('/api/publication-sync') and r.request.method == 'POST'):
            button.click()
        expect(button).to_have_count(0)
        expect(sync).not_to_contain_text('登录已失效')
        self.publication.update(running=False, current=None)
        expect(button).to_be_enabled(timeout=8000)
        self.assertEqual(self.sync_actions, [('publication-sync', {'platform': 'xhs'})])

    def test_channel_progress_and_registration(self):
        self.states.update(pending='待准备', prepared='已备稿', booked='已预约', published='已发布')
        self.publication = dict(platforms=[dict(id='xhs', name='小红书', pending=0, last=None)])
        at = '2026-06-08 12:30'
        observation = dict(status='failed', observedAt='2026-06-07T04:10:00Z', previousScheduledAt=at)
        failed = dict(status='pending', scheduledAt=at, reviewStatus='failed', uploadStatus='uploaded',
                      publicationStatus='unpublished', publicationSync=observation, note='历史备注')
        channels = [failed, dict(status='pending', publicationSync=observation),
                    dict(status='pending', publicationStatus='cancelled', publicationSync=dict(observation, status='cancelled')),
                    dict(status='pending', publicationStatus='unpublished'), dict(status='published', publishedAt=at),
                    dict(status='booked', scheduledAt='2099-06-08 12:30', uploadStatus='uploaded',
                         reviewStatus='reviewing', publicationStatus='booked')]
        self.works = [dict(id=f'w{i}', series='专辑', title=f'渠道作品{i}', channels=dict(xhs=c)) for i, c in enumerate(channels)]
        page = self.page
        page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        card = lambda i: page.locator(f'.distribution-card[aria-label="渠道作品{i}"]')
        page.get_by_role('button', name='核对详情').click()
        rows = page.locator('.publication-channel')
        for i, label in enumerate(['审核失败', '发布失败', '已取消预约']):
            for target in (card(i), rows.filter(has_text=f'渠道作品{i}')):
                expect(target).to_contain_text(label)
                expect(target).to_contain_text('原预约 ' + at)
                expect(target).to_contain_text('核对 2026-06-07 12:10')
                for excluded in ('已预约', '实际公开', '审核通过', '仅计划'):
                    expect(target).not_to_contain_text(excluded)
                if i:
                    expect(target).not_to_contain_text('审核失败')
        expect(card(3).locator('.channel-states')).to_have_count(0)
        pill5 = card(5).locator('.ch-pill')
        pop5 = card(5).locator('.channel-popover')
        expect(pop5).to_be_hidden()
        pill5.hover()
        expect(pop5).to_be_visible()
        for label in ('已上传', '审核中', '已预约'):
            expect(pop5).to_contain_text(label)
        expect(card(5).locator('.channel-times')).to_have_text('预约 2099-06-08 12:30')
        pill5.click()
        expect(page.locator('#detail .detail-table')).to_contain_text('审核中')
        page.get_by_role('button', name='关闭作品详情').click()
        page.set_viewport_size(dict(width=375, height=780))
        card(0).get_by_role('button', name='详情', exact=True).click()
        page.get_by_role('tab', name='发布').click()
        detail = page.locator('#detail .detail-table')
        expect(detail.locator('.channel-error')).to_have_text('审核失败')
        for text in ('历史备注', '原预约 ' + at, '已上传'):
            expect(detail).to_contain_text(text)
        expect(detail).not_to_contain_text('实际公开')
        detail.get_by_role('button', name='登记', exact=True).click()
        plan = page.get_by_role('dialog', name='登记计划与回执')
        expect(plan.locator('[name=platform]')).to_have_value('xhs')
        expect(plan.locator('[name=status]')).to_have_value('pending')
        expect(plan.locator('[name=status] option[value=approved]')).to_have_count(0)
        plan.get_by_role('button', name='取消', exact=True).click()
        expect(detail).to_be_visible()
        # A refreshed registration supersedes old moderation evidence.
        failed.update(status='published', publicationStatus='published', publishedAt='2026-06-09 14:00')
        page.reload()
        page.get_by_role('button', name='核对详情').click()
        updated = rows.filter(has_text='渠道作品0')
        expect(updated).to_contain_text('实际公开 2026-06-09 14:00')
        expect(updated).not_to_contain_text('审核失败')
        page.get_by_role('button', name='已归档 (2)').click()
        expect(card(4)).to_contain_text('已发布')
        expect(card(4)).not_to_contain_text('审核通过')
        expect(card(4)).not_to_contain_text('已上传')

    def test_eight_publication_platforms_fit_and_dispatch_independently(self):
        targets = [('xhs','小红书'),('wechat','微信公众号'),('channels','微信视频号'),('douyin','抖音'),
                   ('bilibili','B站'),('youtube','YouTube'),('zhihu','知乎'),('kuaishou','快手')]
        self.publication = {'platforms':[{'id':key,'name':name,'pending':0,'last':None} for key,name in targets]}
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        sync = self.page.locator('.publication-sync')
        expect(sync.get_by_role('button',name='立即同步')).to_be_enabled()
        expect(sync.locator('.publication-sync-platform')).to_have_count(0)
        details=sync.get_by_role('button',name='核对详情')
        details.click()
        expect(sync.get_by_text('无待核对记录',exact=True)).to_have_count(8)
        for width in (1440,390,320):
            self.page.set_viewport_size({'width':width,'height':844})
            self.assertTrue(sync.evaluate('el => el.scrollWidth <= el.clientWidth'))
        for key,name in targets[3:]:
            sync.get_by_role('combobox',name='同步平台').click()
            self.page.get_by_role('option',name=name,exact=True).click()
            with self.page.expect_response('**/api/publication-sync'):
                sync.get_by_role('button',name='同步'+name,exact=True).click()
            self.assertEqual(self.sync_actions[-1],('publication-sync',{'platform':key}))

        details.click()
        expect(sync.get_by_role('button',name='立即同步')).to_be_enabled()
        expect(sync.locator('.publication-sync-platform')).to_have_count(0)

    def test_legacy_publication_summary_and_automatic_setting(self):
        self.publication['last'] = {'at': '2026-06-01T04:00:00.000Z', 'checked': 2, 'changed': 0, 'issues': ['读取失败']}
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#distribution')
        sync = self.page.locator('.publication-sync')
        expect(sync).to_contain_text('核对 2 条 · 变更 0 条')
        expect(sync).to_contain_text('读取失败')
        expect(sync).not_to_contain_text('待核对')
        self.publication['automatic'] = True
        sync.get_by_role('button',name='核对详情').click()
        switch = sync.get_by_role('switch')
        switch.click()
        expect(switch).to_be_checked()
        self.assertEqual(self.sync_actions, [('publication-sync', {'automatic': True})])

    def test_read_pending_group_stays_actionable_and_history_expands(self):
        self.works[0]['channels']['stickers']['status'] = 'approved'
        pending = self.group(1, pending=True)
        pending['events'].append({'id': 11, 'text': '已提交审核', 'at': '2026-06-01 11:00:00', 'unread': True})
        notice = self.group(2)
        notice['events'].append({'id': 22, 'text': '审核完成', 'at': '2026-06-01 10:00:00', 'unread': True})
        self.groups = [pending, notice]
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        expect(self.badge).to_have_text('2')
        self.open_center()
        todo = self.dialog.locator('[data-message-group="stickers:1"]')
        history = self.dialog.locator('[data-message-group="stickers:2"]')
        expect(todo.locator('.mc-toggle')).to_have_attribute('aria-expanded','false')
        expect(todo.locator('[data-message-event]')).to_have_count(0)
        self.assertLess(todo.bounding_box()['height'], 108)
        todo.locator('.mc-toggle').click()
        todo.locator('[data-message-read="11"]').click()
        expect(todo.locator('[data-message-event="11"]')).to_have_attribute('data-unread', 'false')
        expect(self.badge).to_have_text('2')
        todo.locator('[data-message-read="1"]').click()
        expect(self.badge).to_have_text('1')
        expect(self.dialog).to_contain_text('1 未读 · 1 待处理')
        self.dialog.get_by_role('button', name='待处理', exact=True).click()
        expect(history).to_have_count(0)
        expect(todo).to_have_attribute('data-unread', 'false')
        expect(todo.locator('[data-message-open]')).to_be_enabled()
        expect(todo.get_by_role('link', name='去上架')).to_be_visible()
        self.dialog.get_by_role('button', name='通知', exact=True).click()
        expect(todo).to_have_count(0)
        history.get_by_role('button', name='本组已读').click()
        expect(self.badge).to_have_count(0)
        expect(self.dialog).to_contain_text('历史消息 · 1 组')
        expect(history).to_have_count(0)
        self.dialog.locator('[data-message-history]').click()
        toggle = history.locator('[aria-expanded]')
        expect(toggle).to_have_attribute('aria-expanded', 'false')
        expect(history.locator('[data-message-event]')).to_have_count(0)
        toggle.click()
        expect(history.locator('[data-message-event] p')).to_have_text(['专辑已上架', '审核完成'])
        expect(history.locator('[data-message-event="22"] time')).to_have_attribute('datetime', '2026-06-01T10:00:00+08:00')
        toggle.click()
        expect(history.locator('[data-message-event]')).to_have_count(0)
        self.close_center()
        self.open_center()
        expect(self.dialog).to_contain_text('0 未读 · 1 待处理')
        expect(todo.locator('[data-message-open]')).to_be_visible()
        todo.locator('.mc-toggle').click()
        expect(todo.locator('[data-message-event="1"]')).to_be_visible()
        self.assertEqual(self.posts[:2], [{'action': 'read', 'ids': [11]}, {'action': 'read', 'ids': [1]}])
        self.assertEqual(len(self.posts), 3)
        self.assertEqual(self.posts[2]['action'], 'read')
        self.assertCountEqual(self.posts[2]['ids'], [2, 22])

    def test_clear_requires_confirmation_and_preserves_pending(self):
        self.groups = [self.group(1, pending=True), self.group(2)]
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        self.open_center()
        self.dialog.locator('[data-message-read-all]').click()
        clear = self.dialog.locator('[data-message-clear-read]')
        self.page.once('dialog', lambda dialog: dialog.dismiss())
        clear.click()
        self.assertEqual(len(self.posts), 1)
        self.page.once('dialog', lambda dialog: dialog.accept())
        clear.click()
        expect(clear).to_have_count(0)
        expect(self.dialog.locator('[data-message-group="stickers:1"]')).to_be_visible()
        self.assertEqual(self.posts[-1], {'action': 'clearRead', 'confirmed': True})

    def test_preferences_persist_after_reload(self):
        saved = {**self.preferences, 'retentionDays': 30, 'sound': True, 'published': False, 'collection': True,
                 'quietStart': '22:30', 'quietEnd': '07:15'}
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        self.open_center()
        settings = self.dialog.get_by_role('button', name='偏好设置')
        settings.click()
        sound = self.dialog.get_by_role('checkbox', name='提示音')
        published = self.dialog.get_by_role('checkbox', name='发布成功')
        collection = self.dialog.get_by_role('checkbox', name='数据采集')
        start = self.dialog.locator('[name=quietStart]')
        end = self.dialog.locator('[name=quietEnd]')
        retention = self.dialog.get_by_role('combobox', name='已读消息保留期')
        expect(retention).to_contain_text('永久')
        retention.click()
        self.page.get_by_role('option', name='30 天').click()
        sound.check()
        published.uncheck()
        collection.check()
        start.fill(saved['quietStart'])
        end.fill(saved['quietEnd'])
        self.assertEqual(self.writes, [])
        self.dialog.get_by_role('button', name='保存设置').click()
        expect(settings).to_be_visible()
        self.assertEqual(self.posts, [{'action': 'preferences', 'preferences': saved}])
        self.page.reload()
        expect(self.badge).to_have_text('1')
        self.open_center()
        settings.click()
        expect(retention).to_contain_text('30 天')
        expect(sound).to_be_checked()
        expect(published).not_to_be_checked()
        expect(collection).to_be_checked()
        expect(start).to_have_value('22:30')
        expect(end).to_have_value('07:15')
        self.assertEqual(self.writes, ['messages'])

    def test_authorized_desktop_notification_opens_original_work(self):
        self.page.add_init_script("""window.testAlerts=[]; window.Notification=class {
          static permission='granted'; constructor(title,options){ this.title=title;this.options=options;testAlerts.push(this); document.body.dataset.alertCount=String(testAlerts.length) } close(){}
        }""")
        self.groups[0]['alertId']=1
        self.preferences['desktop']=True
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        expect(self.page.locator('body')).to_have_attribute('data-alert-count', '1')
        self.assertTrue(self.page.evaluate('testAlerts[0].options.silent'))
        self.page.evaluate('testAlerts[0].onclick()')
        expect(self.page.locator('#detail')).to_contain_text('测试专辑1')
        self.assertEqual(self.posts,[{'action':'claim','ids':[1]},{'action':'read','ids':[1]}])

    def test_mobile_messages_and_settings_fit_viewport(self):
        self.page.set_viewport_size({'width': 360, 'height': 740})
        self.groups[0]['title'] = '测试专辑' * 12
        self.groups[0]['events'][0]['text'] = '事件编号 ' + 'A' * 96
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#overview')
        self.open_center()
        expect(self.dialog.locator('[data-message-read="1"]')).to_be_visible()
        toggle = self.dialog.locator('.mc-toggle')
        self.assert_no_horizontal_overflow()
        toggle.click()
        expect(self.dialog.locator('[data-message-event="1"]')).to_be_visible()
        self.assert_no_horizontal_overflow()
        self.dialog.get_by_role('button', name='偏好设置').click()
        expect(self.dialog.get_by_role('button', name='保存设置')).to_be_visible()
        self.assert_no_horizontal_overflow()

    def assert_no_horizontal_overflow(self):
        overflow = self.dialog.evaluate('''async dialog => {
            await Promise.all(dialog.getAnimations().map(animation => animation.finished))
            const nodes = [document.documentElement, dialog, ...dialog.querySelectorAll(
                '.mc-tools, .mc-list, .mc-group, .mc-timeline, .mc-settings, fieldset, .mc-times, button, input')]
            return nodes.filter(el => {
                const rect = el.getBoundingClientRect()
                return rect.left < -1 || rect.right > innerWidth + 1 ||
                    (!el.matches('input') && el.scrollWidth > el.clientWidth + 1)
            }).map(el => [el.tagName, el.className, el.clientWidth, el.scrollWidth])
        }''')
        self.assertEqual(overflow, [])

    def test_listing_link_and_status_stay_scoped_to_approved_stickers(self):
        center = 'https://sticker.weixin.qq.com/'
        detail = center + 'cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid=stiker_A01b'
        self.works[0]['channels']['stickers'] = {'status': 'approved', 'stickerSync': {'manageUrl': detail}}
        self.works.append({'id': 'work-2', 'series': '专辑', 'title': '测试专辑2', 'channels': {'stickers': {'status': 'listed'}}})
        self.groups = [self.group(key, pending=True) for key in [1, 2]]
        self.context.route(center + '**', lambda route: route.fulfill(content_type='text/plain; charset=utf-8', body='管理页'))
        self.page.goto(self.base + '/#stickers')
        self.expect_stickers()
        self.open_center()
        expect(self.dialog.locator('[data-message-group]')).to_have_count(2)
        expect(self.dialog.get_by_role('link', name='去上架')).to_have_count(1)
        approved = self.dialog.locator('[data-message-item="stickers:1"]')
        expect(approved.get_by_role('link', name='去上架')).to_have_attribute('href', detail)
        self.close_center()
        row = self.main.locator('[data-album="work-1"]')
        expect(row).to_contain_text('待上架')
        expect(row.locator('[data-launch],[data-agent-pick]')).to_have_count(0)
        listed = self.main.locator('[data-album="work-2"]')
        expect(listed).to_contain_text('已上架')
        expect(listed.get_by_role('link', name='去上架')).to_have_count(0)
        link = row.get_by_role('link', name='去上架')
        expect(link).to_have_attribute('href', detail)
        with self.page.expect_popup() as opened:
            link.click()
        expect(opened.value).to_have_url(detail)
        expect(opened.value.locator('body')).to_have_text('管理页')
        opened.value.close()
        dialog = self.open_album(self.works[0])
        dialog.get_by_role('tab', name='上架', exact=True).click()
        expect(dialog.locator('.st-chip')).to_contain_text(self.states['approved'])
        expect(dialog.get_by_role('link', name='去上架')).to_have_attribute('href', detail)
        dialog.get_by_role('button', name='登记', exact=True).click()
        plan = self.page.get_by_role('dialog', name='登记计划与回执')
        expect(plan.locator('[name=platform]')).to_have_value('stickers')
        expect(plan.locator('[name=status]')).to_have_value('approved')
        plan.get_by_role('button', name='取消', exact=True).click()
        dialog.get_by_role('button', name='关闭作品详情').click()
        expect(dialog).to_have_count(0)
        self.assertEqual(self.writes, [])

    def test_toolbar_opens_albums_with_latest_metrics_and_matching_work_data(self):
        self.mixed_catalog()
        self.page.goto(self.base + '/#overview')
        nav = self.page.get_by_role('navigation', name='工作台导航').get_by_role('link')
        expect(nav).to_have_text(['总览', '作品', '发布', '数据分析'])
        self.assertEqual(nav.evaluate_all('links => links.map(a => a.hash)'), ['#overview', '#archive', '#distribution', '#analytics'])
        expect(self.sticker_link).to_have_attribute('href', '#stickers')
        self.sticker_link.click()
        self.expect_stickers()
        expect(self.main.locator('[data-album]')).to_have_count(3)
        expect(self.main).not_to_contain_text('普通作品')
        expect(self.main).not_to_contain_text('观看数')
        for work, downloads, sends in [(self.works[0], 127, 684), (self.works[1], 93, 0)]:
            row = self.main.locator(f'[data-album="{work["id"]}"]')
            expect(row).to_contain_text(work['title'])
            metrics = {'累计下载': downloads, '累计发送': sends}
            self.expect_album_metrics(row, metrics)
            dialog = self.open_album(work)
            tab = dialog.get_by_role('tab', name='数据', exact=True)
            tab.click()
            expect(tab).to_have_attribute('aria-selected', 'true')
            for label, value in metrics.items():
                metric = dialog.locator('.work-metrics > div').filter(has_text=label)
                expect(metric.locator('dd')).to_have_text(str(value))
            dialog.get_by_role('button', name='关闭作品详情').click()
            expect(dialog).to_have_count(0)
            self.expect_stickers()
        self.assertEqual(self.writes, [])

    def test_overview_archive_and_distribution_keep_only_ordinary_works(self):
        self.mixed_catalog()
        self.page.goto(self.base + '/#overview')
        expect(self.main.get_by_role('region', name='焦点作品')).to_contain_text('普通作品')
        expect(self.main.locator('[data-platform=xhs]')).to_be_visible()
        self.expect_no_stickers()
        self.page.locator('nav a[data-view=archive]').click()
        cards = self.main.locator('#results .archive-card')
        expect(cards).to_have_count(1)
        expect(cards).to_contain_text('普通作品')
        self.expect_no_stickers()
        self.main.get_by_role('button', name='列表', exact=True).click()
        expect(cards).to_have_count(1)
        self.expect_no_stickers()
        self.page.locator('nav a[data-view=distribution]').click()
        scope = self.main.get_by_role('group', name='发布计划范围')
        expect(scope.get_by_role('button', name='已归档 (1)', exact=True)).to_be_visible()
        for label in ['待上架', '待发布', '待审核']:
            expect(scope.get_by_role('button', name=label)).to_have_count(0)
        scope.get_by_role('button', name='全部 (1)', exact=True).click()
        expect(self.main.locator('.distribution-card')).to_contain_text('普通作品')
        self.expect_no_stickers()
        status = self.main.get_by_role('combobox', name='按包含状态筛选')
        status.click()
        expect(self.page.get_by_role('option', name='全部状态', exact=True)).to_be_visible()
        expect(self.page.get_by_role('option', name='待上架')).to_have_count(0)
        self.page.keyboard.press('Escape')
        self.main.get_by_role('combobox', name='按包含平台筛选').click()
        xhs = self.page.get_by_role('option', name='小红书')
        expect(xhs).to_be_visible()
        expect(self.page.get_by_role('option', name='微信表情')).to_have_count(0)
        xhs.click()
        expect(status).to_contain_text('全部状态')
        status.click()
        expect(self.page.get_by_role('option', name='已发布', exact=True)).to_be_visible()
        expect(self.page.get_by_role('option', name=self.states['approved'])).to_have_count(0)
        self.assertEqual(self.writes, [])

    def test_analytics_coverage_history_and_comparison_exclude_albums(self):
        self.mixed_catalog()
        self.page.goto(self.base + '/#analytics')
        summary = self.main.get_by_role('region', name='账号概况')
        expect(summary).to_contain_text('1 / 1 个已发渠道有快照')
        self.expect_no_stickers()
        self.main.get_by_role('button', name='作品表现', exact=True).click()
        # The default seven-day range would hide older albums even without isolation.
        self.main.get_by_role('combobox', name='按发布时间筛选').click()
        self.page.get_by_role('option', name='全部时间', exact=True).click()
        expect(self.main.locator('#results')).to_contain_text('普通作品')
        history = self.main.locator('.review-history')
        expect(history.locator(':scope > summary')).to_have_text('快照历史（1）')
        history.locator(':scope > summary').click()
        expect(history).to_contain_text('小红书观看 321')
        self.expect_no_stickers()
        self.main.get_by_role('button', name='作品对比', exact=True).click()
        gallery = self.main.get_by_role('group', name='选择对比作品')
        expect(gallery.get_by_role('checkbox')).to_have_count(1)
        gallery.get_by_label('对比 普通作品', exact=True).click()
        expect(self.main.locator('.cmp-table')).to_contain_text('观看数')
        expect(self.main.locator('.cmp-table')).to_contain_text('321')
        self.expect_no_stickers()
        self.main.get_by_role('combobox', name='对比内容类型').click()
        expect(self.page.get_by_role('option', name='视频', exact=True)).to_be_visible()
        expect(self.page.get_by_role('option', name='表情专辑')).to_have_count(0)
        self.page.keyboard.press('Escape')
        self.main.get_by_role('button', name='粉丝分析', exact=True).click()
        self.main.get_by_role('combobox', name='粉丝平台').click()
        expect(self.page.get_by_role('option', name='小红书')).to_be_visible()
        expect(self.page.get_by_role('option', name='微信表情')).to_have_count(0)
        self.assertEqual(self.writes, [])

    @staticmethod
    def traffic_state(status, *, single=False):
        login = dict(taskSpaceId=42, pageLabel='p1', platform='stickers', account='表情乙') if status == 'awaiting_login' else None
        task = dict(id='solo' if single else 'task-2', platform='stickers', account='表情乙', mode='works', workIds=['work-2'],
                    status=status, login=login, message='login_required' if login else '')
        done = dict(id='task-1', platform='stickers', account='表情甲', mode='works', workIds=['work-1'], status='done')
        batch = None if single else dict(id='batch-7', status=status, automatic=False, entries=[done, task])
        return dict(status=status, batch=batch, task=task, login=login, message=task['message'], version=status)

    def test_legacy_album_link_snapshots_and_single_work_read_stay_in_album_library(self):
        self.mixed_catalog()
        self.page.goto(self.base + '/#archive?work=work-1&tab=data')
        dialog = self.page.locator('#detail')
        expect(dialog).to_have_attribute('data-work-id', 'work-1')
        expect(self.page).to_have_url(re.compile(r'/#stickers\?work=work-1&tab=data'))
        history = dialog.locator('.snapshot-history')
        history.locator('summary').click()
        expect(history).to_contain_text('127')
        expect(history).to_contain_text('42')
        expect(dialog).not_to_contain_text('普通作品')
        self.sticker_reply = self.traffic_state('done', single=True)
        with self.page.expect_response(lambda r: r.url.endswith('/api/sticker-traffic') and r.request.method == 'POST'):
            dialog.get_by_role('button', name='采集本作品数据').click()
        self.assertEqual(self.sync_actions, [('sticker-traffic', {
            'action': 'start', 'mode': 'works', 'platform': 'stickers', 'workIds': ['work-1']})])
        dialog.get_by_role('button', name='关闭作品详情').click()
        self.expect_stickers()
        self.main.get_by_role('button', name='新建专辑').click()
        expect(self.page.get_by_role('dialog', name='新建专辑').get_by_label('专辑名称')).to_be_visible()
        self.page.keyboard.press('Escape')
        self.assertEqual(self.writes, ['sticker-traffic'])

    def test_sticker_traffic_starts_all_and_resumes_the_waiting_batch_entry(self):
        self.mixed_catalog()
        self.sticker_reply = self.traffic_state('awaiting_login')
        self.page.goto(self.base + '/#stickers')
        start = self.main.get_by_role('button', name='采集作品数据', exact=True)
        expect(start).to_be_enabled()
        self.assertEqual(self.writes, [])
        start.click()
        resume = self.main.get_by_role('button', name='登录后继续')
        expect(resume).to_be_enabled()
        expect(self.main.get_by_role('button', name='取消此项')).to_be_enabled()
        expect(self.main.get_by_role('button', name='微信表情核对', exact=True)).to_be_enabled()
        self.sticker_reply = self.traffic_state('done')
        resume.click()
        expect(resume).to_have_count(0)
        expect(start).to_be_enabled()
        self.assertEqual(self.sync_actions, [
            ('sticker-traffic', {'action': 'start', 'scope': 'all', 'mode': 'works'}),
            ('sticker-traffic', {'action': 'resume', 'taskId': 'task-2'}),
        ])
        self.assertEqual(self.writes, ['sticker-traffic'] * 2)

    def test_sticker_traffic_cancels_existing_single_task_without_restarting(self):
        self.mixed_catalog()
        self.sticker_traffic = self.traffic_state('awaiting_login', single=True)
        self.sticker_reply = self.traffic_state('cancelled', single=True)
        self.page.goto(self.base + '/#stickers')
        cancel = self.main.get_by_role('button', name='取消此项')
        expect(cancel).to_be_enabled()
        self.assertEqual(self.writes, [])
        cancel.click()
        expect(cancel).to_have_count(0)
        expect(self.main.get_by_role('button', name='登录后继续')).to_have_count(0)
        expect(self.main.get_by_role('button', name='采集作品数据', exact=True)).to_be_enabled()
        self.assertEqual(self.sync_actions, [('sticker-traffic', {'action': 'cancel', 'taskId': 'solo'})])
        self.assertEqual(self.writes, ['sticker-traffic'])

    def test_message_actions_route_sticker_checks_and_traffic_by_platform(self):
        entries = [('stickers', 'stickers', '查看表情'), ('traffic', 'stickers', '查看采集'), ('traffic', 'xhs', '查看采集')]
        self.groups = []
        for key, (kind, platform, action) in enumerate(entries, 1):
            group = self.group(key, pending=True)
            group.update(id=f'notice-{key}', platform=platform, action=action, target={'kind': kind},
                         title='微信表情核对' if kind == 'stickers' else '采集需要登录', summary='待登录')
            group['events'][0]['text'] = group['summary']
            self.groups.append(group)
        self.page.goto(self.base + '/#overview')
        for group in self.groups:
            self.open_center()
            item = self.dialog.locator(f'[data-message-group="{group["id"]}"]')
            item.get_by_role('button', name=group['action'], exact=True).click()
            expect(self.dialog).to_have_count(0)
            if group['platform'] == 'stickers':
                self.expect_stickers()
                self.page.locator('nav a[data-view=overview]').click()
                expect(self.page).to_have_url(self.base + '/#overview')
            else:
                expect(self.page).to_have_url(self.base + '/#analytics?collection=1')
                expect(self.page.get_by_role('dialog', name='采集工具')).to_be_visible()
        self.assertEqual(self.posts, [{'action': 'read', 'ids': [key]} for key in (1, 2, 3)])
        self.assertEqual(self.writes, ['messages'] * 3)

    def test_unverified_management_urls_use_the_official_center(self):
        center = 'https://sticker.weixin.qq.com/'
        path = 'cgi-bin/mmemoticonwebnode-bin/pages/stickerPage/setting?stikerid='
        urls = [None, 'https://sticker.weixin.qq.com.example/' + path + 'stiker_123',
                center + path.replace('setting', 'detail') + 'stiker_123', center + path + '123',
                center + path + 'stiker_123&stikerid=stiker_456', center + path + 'stiker_12-3',
                center + path + 'stiker_123#submit', 'https://user@sticker.weixin.qq.com/' + path + 'stiker_123']
        self.works = [{'id': str(i), 'series': '专辑', 'title': f'专辑{i}', 'channels': {'stickers': {
            'status': 'approved', 'url': center + path + 'stiker_999', 'stickerSync': {'manageUrl': url}}}}
                      for i, url in enumerate(urls)]
        self.groups = [self.group(i + 1, pending=True) for i in range(len(urls))]
        for group, work in zip(self.groups, self.works):
            group['target']['workId'] = work['id']
            group['title'] = work['title']
        self.page.goto(self.base + '/#stickers')
        links = self.main.locator('[data-album]').get_by_role('link', name='去上架')
        expect(links).to_have_count(len(urls))
        self.assertEqual(links.evaluate_all('(a) => a.map(el => el.href)'), [center] * len(urls))
        self.open_center()
        message_links = self.dialog.get_by_role('link', name='去上架')
        expect(message_links).to_have_count(len(urls))
        self.assertEqual(message_links.evaluate_all('(a) => a.map(el => el.href)'), [center] * len(urls))

    def test_background_change_updates_visible_navigation_without_starting_sync(self):
        self.groups.clear()
        self.page.clock.install()
        self.page.goto(os.environ['DESK_TEST_URL'] + '/#archive')
        expect(self.page.locator('nav a[data-view=archive]')).to_have_attribute('aria-current', 'page')
        expect(self.page.locator('[data-create]')).to_be_enabled()
        self.open_center()
        expect(self.dialog).to_contain_text('暂无消息')
        self.close_center()
        expect(self.badge).to_have_count(0)
        initial_reads = self.reads
        self.assertGreaterEqual(initial_reads, 1)
        self.groups.append(self.group(3))
        self.page.clock.fast_forward(30_001)
        expect(self.badge).to_have_text('1')
        self.assertGreater(self.reads, initial_reads)
        self.assertEqual(self.writes, [])


if __name__ == '__main__':
    unittest.main()
