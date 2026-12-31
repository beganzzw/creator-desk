"""Run against an isolated browserfixture frontend: DESK_TEST_URL=... python tests/account-profile-browser.py -v.

Every /api/ request is fulfilled in memory. No platform pages or production writes.
"""
import copy
import os
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class AccountProfiles(unittest.TestCase):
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
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.posts = []
        self.profile_reads = 0
        self.accounts_reads = 0
        self.profile_failure = None
        self.accounts_failure = None
        self.binding_failure = None
        self.hold_binding = False
        self.login_status = 'awaiting_login'
        self.checked_at = '2026-12-10T09:31:00+08:00'
        self.hold_profiles = False
        self.pending_bindings = []
        self.pending_profiles = []
        self.platforms = [dict(id='xhs', name='小红书'), dict(id='douyin', name='抖音')]
        self.profiles = [dict(id='ego-one', name='创作环境甲', isDefault=True),
                         dict(id='ego-two', name='创作环境乙', isDefault=False)]
        self.work = dict(id='one', title='样片', series='系列', channels={'xhs': {'status': 'prepared'}})
        self.catalog = dict(works=[self.work], platforms=self.platforms, snapshots=[], agentTasks=[],
                            agentBots=[dict(id='pi-local', name='发布 Bot', status='ready')],
                            states={'prepared': '已备稿', 'published': '已发布'})
        self.bindings = [self.binding('甲账号', 'binding-a', 'ego-one', 3),
                         self.binding('乙账号', 'binding-b', 'ego-two', 8)]
        self.rows = [dict(platform='xhs', account=account, canonical=canonical, sources=['登记'], registered=True)
                     for account, canonical in [('甲账号', '甲账号'), ('甲旧名', '甲账号'),
                                                ('乙账号', '乙账号'), ('未绑定账号', '未绑定账号')]]
        self.aliases = [dict(platform='xhs', account='甲旧名', canonical='甲账号')]
        self.context.route('**/api/**', self.api)

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def binding(self, account, ident, profile, revision, platform='xhs'):
        return dict(id=ident, platform=platform, account=account, profileId=profile,
                    profileName='创作环境甲' if profile == 'ego-one' else '创作环境乙',
                    nativeType='userId', nativeId='native-' + ident, displayName=account + '实读名',
                    verifiedAt='2026-12-10T08:30:00+08:00', revision=revision)

    def accounts(self):
        rows = copy.deepcopy(self.rows)
        for row in rows:
            row['binding'] = next((binding for binding in self.bindings
                                   if binding['platform'] == row['platform'] and binding['account'] == row['canonical']), None)
        return dict(accounts=rows, aliases=self.aliases, bindings=self.bindings, supportedPlatforms=['xhs', 'douyin'])

    def finish_binding(self, route):
        if self.binding_failure:
            return route.fulfill(status=409, json={'error': self.binding_failure})
        body = route.request.post_data_json
        action = body.get('action')
        if action == 'login' or (action == 'connect' and self.login_status == 'awaiting_login'):
            return route.fulfill(json=dict(status='awaiting_login', loginId='session-42',
                                           taskSpaceId='space', pageLabel='平台登录页'))
        result = dict(status=self.login_status, checkedAt=self.checked_at, displayName='当前实读名')
        if action == 'check' or (action in ('connect', 'complete', 'verify') and self.login_status != 'verified'):
            return route.fulfill(json=result)
        old = next((binding for binding in self.bindings
                    if binding['platform'] == body['platform'] and binding['account'] == body['account']), None)
        if old:
            self.bindings.remove(old)
        binding = None
        if body.get('action') != 'unbind':
            binding = self.binding(body['account'], old['id'] if old else 'binding-new', body['profileId'],
                                   old['revision'] + 1 if old else 1, body['platform'])
            self.bindings.append(binding)
        if action in ('complete', 'verify'):
            binding.update(profileName=next(p['name'] for p in self.profiles if p['id'] == body['profileId']),
                           displayName=result['displayName'], verifiedAt=self.checked_at)
        route.fulfill(json=dict(binding=binding, accounts=self.accounts(), catalog=self.catalog,
                                **(result if action in ('connect', 'complete', 'verify') else {})))

    def api(self, route):
        endpoint = urlsplit(route.request.url).path.removeprefix('/api/')
        if route.request.method == 'POST':
            body = route.request.post_data_json
            self.posts.append((endpoint, body))
            if endpoint == 'browser/profile-preferences':
                profile = next(item for item in self.profiles if item['id'] == body['id'])
                self.assertEqual(body['revision'], profile.get('revision', 0))
                self.assertEqual(body['name'], profile['name'])
                profile['revision'] = body['revision'] + 1
                if body['action'] == 'rename':
                    profile['alias'] = body['alias']
                elif body['action'] == 'prefer':
                    for item in self.profiles:
                        item['preferred'] = item == profile
                else:
                    profile['archived'] = body['action'] == 'archive'
                return route.fulfill(json=dict(profiles=self.profiles))
            if endpoint == 'browser/profiles':
                profile = dict(id='independent-123', name='创作环境甲', isDefault=False)
                self.profiles.append(profile)
                return route.fulfill(json=dict(profile=profile, profiles=self.profiles))
            if endpoint == 'accounts/binding':
                if self.hold_binding:
                    self.pending_bindings.append(route)
                    return
                return self.finish_binding(route)
            if endpoint == 'accounts':
                if body['action'] == 'add':
                    name=body['account'].strip()
                    self.rows.append(dict(platform=body['platform'],account=name,canonical=name,sources=['手动登记']))
                    return route.fulfill(json=dict(canonical=name,accounts=self.accounts(),catalog=self.catalog))
                if body['action'] == 'merge':
                    for row in self.rows:
                        if row['platform'] == body['platform'] and row['account'] in body['aliases']:
                            row['canonical'] = body['canonical']
                elif body['action'] == 'reset':
                    for row in self.rows:
                        if row['platform'] == body['platform'] and row['account'] == body['account']:
                            row['canonical'] = row['account']
                return route.fulfill(json=dict(accounts=self.accounts(), catalog=self.catalog))
            return route.fulfill(json=dict(catalog=self.catalog))
        if endpoint == 'accounts':
            self.accounts_reads += 1
            if self.accounts_failure:
                return route.fulfill(status=503, json={'error': self.accounts_failure})
            return route.fulfill(json=self.accounts())
        if endpoint == 'browser/profiles':
            self.profile_reads += 1
            if self.hold_profiles:
                self.pending_profiles.append(route)
                return
            if self.profile_failure:
                # The contract also allows an error in a successful HTTP response.
                return route.fulfill(json={'profiles': [], 'error': self.profile_failure})
            return route.fulfill(json={'profiles': self.profiles})
        result = {'catalog': self.catalog, 'agent/models': {'models': [{'provider': 'test', 'id': 'local'}]},
                  'agent/handoff-bots': {'bots': []}, 'agent/handoffs': {'handoffs': []},
                  'traffic-sync': {'status': 'idle'}}.get(endpoint, {})
        route.fulfill(json=result)

    def dialog(self, ident):
        dialog = self.page.get_by_role('dialog')
        expect(dialog).to_have_count(1)
        expect(dialog).to_have_attribute('id', ident)
        expect(dialog).to_have_accessible_name(dialog.locator('h2').inner_text())
        return dialog

    def open_accounts(self):
        self.page.goto(self.base + '/#overview')
        self.page.locator('button[aria-label=设置]').click()
        self.page.get_by_role('menuitem',name='账号管理').click()
        return self.dialog('accounts')

    def open_enqueue(self):
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.page.goto(self.base + '/#archive')
        self.page.locator('[data-work-menu=one]').click()
        self.page.locator('[data-handoff-work=one]').click()
        handoff = self.dialog('handoff')
        self.choose(handoff.get_by_role('combobox', name='接收 Bot', exact=True), '发布 Bot')
        handoff.locator('[name=instructions]').fill('原始交接要求')
        handoff.get_by_role('button', name='选择发布平台', exact=True).click()
        dialog = self.dialog('agent-enqueue')
        expect(dialog.locator('.enqueue-targets')).to_have_attribute('aria-busy', 'false')
        return dialog

    def group(self, name):
        return self.page.get_by_role('region', name='目标账号 ' + name, exact=True)

    def more_action(self, group, name):
        group.get_by_role('button', name='更多操作').click()
        self.page.get_by_role('menuitem', name=name, exact=True).click()

    def create_environment(self, group):
        group.get_by_role('combobox').click()
        self.page.get_by_role('option', name='+ 新建空白环境', exact=True).click()

    def assert_no_available_environment(self, trigger):
        expect(trigger).to_contain_text('无可用登录环境')
        trigger.click()
        options = self.page.get_by_role('option')
        expect(options).to_have_count(2)
        expect(options).to_have_text(['+ 新建空白环境', '管理全部环境…'])
        self.page.keyboard.press('Escape')
        expect(trigger).to_be_focused()

    def choose(self, trigger, name):
        trigger.click()
        self.page.get_by_role('option', name=name, exact=True).click()
        expect(trigger).to_be_focused()

    def choose_target(self, platform, account, profile, display=None):
        trigger = self.page.get_by_role('combobox', name=platform + '目标账号', exact=True)
        self.choose(trigger, f'{account} · 登录环境 {profile} · {display or account + "实读名"}')
        return trigger

    def test_environment_actions_from_picker_and_return(self):
        self.profiles.append(dict(id='idle', name='新环境'))
        dialog = self.open_accounts()
        self.group('甲账号').get_by_role('combobox').click()
        self.page.get_by_role('option',name='管理全部环境…').click()
        idle = dialog.get_by_role('region', name='环境 idle')
        idle.get_by_text('工作台重命名').click()
        idle.get_by_label('工作台环境名称').fill('备用环境')
        idle.get_by_text('保存名称').click()
        expect(idle).to_contain_text('备用环境')
        idle.get_by_text('归档闲置环境').click()
        dialog.get_by_text('已归档环境', exact=False).click()
        idle.get_by_text('恢复环境').click()
        idle.get_by_text('设为新增首选').click()
        expect(idle.get_by_text('新增首选',exact=True)).to_be_visible()
        self.page.keyboard.press('Escape')
        expect(self.group('未绑定账号').get_by_role('combobox')).to_contain_text('备用环境')
        self.assertEqual([b['action'] for _,b in self.posts], ['rename','archive','restore','prefer'])

    def test_connect_opens_login_then_verifies(self):
        self.profiles.append(dict(id='idle', name='新环境'))
        self.work['channels']['xhs']['account']='甲账号'
        self.page.goto(self.base + '/#overview')
        self.page.locator('.pac[data-platform=xhs] .work-more').click()
        self.page.locator('[data-manage-accounts=xhs]').click()
        group = self.group('未绑定账号')
        group.get_by_role('button', name='绑定此环境',exact=True).click()
        expect(group.get_by_role('button',name='立即核对')).to_be_enabled()
        self.login_status='verified'
        group.get_by_role('button',name='立即核对').click()
        expect(group.locator('.st-chip')).to_contain_text('已绑定')
        self.assertEqual([b['action'] for _,b in self.posts],['connect','complete'])
        self.assertEqual(self.posts[-1][1]['loginId'],'session-42')

    def test_manage_environments_and_migrate(self):
        self.bindings = self.bindings[:1]
        dialog = self.open_accounts()
        self.login_status = 'verified'
        dialog.get_by_role('button', name='管理环境').click()
        main = dialog.get_by_role('region', name='环境 ego-one', exact=True)
        expect(main).to_contain_text('小红书 · 甲账号')
        expect(main.get_by_text('归档闲置环境')).to_have_count(0)
        expect(dialog.get_by_role('region', name='环境 ego-two').get_by_text('归档闲置环境')).to_be_visible()
        main.get_by_text('迁移账号').click()
        group = self.group('甲账号')
        expect(group.get_by_role('combobox')).to_contain_text('创作环境乙')
        self.assertEqual(self.posts, [])
        group.get_by_role('button', name='迁移到此环境').click()
        expect(group.locator('.account-native-data')).to_contain_text('创作环境乙')
        self.assertEqual(self.posts, [('accounts/binding', dict(action='connect', platform='xhs', account='甲账号', profileId='ego-two', expectedRevision=3))])

    def test_reuse_account_and_profile_across_platforms(self):
        self.page.set_viewport_size({'width':390, 'height':844})
        self.page.goto(self.base + '/#overview?accounts=douyin')
        dialog = self.dialog('accounts')
        chip = dialog.get_by_role('group', name='复用账号名').get_by_role('button', name='乙账号', exact=True)
        chip.click()
        expect(dialog.get_by_label('目标账号名称')).to_have_value('乙账号')
        chip.click()
        expect(dialog.get_by_label('目标账号名称')).to_have_value('')
        chip.click()
        expect(dialog.get_by_label('目标账号名称')).to_have_value('乙账号')
        dialog.get_by_role('button', name='添加账号', exact=True).click()
        group = self.group('乙账号')
        expect(group.get_by_role('combobox')).to_contain_text('创作环境乙')
        expect(group.locator('.account-profile-id')).to_contain_text('小红书 · 乙账号')
        expect(group.locator('.st-chip')).to_contain_text('未绑定')
        self.assertEqual(self.posts, [('accounts', dict(action='add', platform='douyin', account='乙账号'))])
        self.login_status = 'verified'
        group.get_by_role('button', name='绑定此环境', exact=True).click()
        expect(group.locator('.st-chip')).to_contain_text('已绑定')
        self.assertEqual(self.posts[-1], ('accounts/binding', dict(action='connect', platform='douyin', account='乙账号', profileId='ego-two', expectedRevision=None)))
        self.assert_no_horizontal_overflow(dialog)

    def test_add_account_in_empty_platform_and_preserve_plan(self):
        self.page.goto(self.base + '/#overview?accounts=douyin')
        dialog=self.dialog('accounts')
        expect(dialog.locator('[data-account-platform=douyin][aria-current=page]')).to_contain_text('抖音')
        dialog.get_by_label('目标账号名称').fill('新账号')
        dialog.get_by_role('button',name='添加账号',exact=True).click()
        expect(dialog.locator('.accounts-group').first).to_contain_text('新账号')
        dialog.locator('.close-button').click()
        for route in ['overview','distribution']:
            self.page.goto(self.base + '/#'+route)
            self.page.locator('[data-add-account]').click()
            dialog = self.dialog('accounts')
            expect(dialog.get_by_label('目标账号名称')).to_be_visible()
            dialog.locator('.close-button').click()
        self.page.locator('[data-work-menu=one]').click()
        self.page.locator('[data-edit=one]').click()
        plan=self.dialog('plan')
        plan.locator('[name=note]').fill('保留备注')
        plan.get_by_role('button',name='新增账号').click()
        plan.get_by_label('新账号名称').fill('小红书新账号')
        plan.get_by_label('新账号名称').press('Enter')
        expect(plan.locator('[name=account]')).to_have_value('小红书新账号')
        expect(plan.locator('[name=note]')).to_have_value('保留备注')
        self.assertEqual(self.posts,[('accounts',dict(action='add',platform='douyin',account='新账号')),('accounts',dict(action='add',platform='xhs',account='小红书新账号'))])

    def test_reopen_selects_only_unique_matching_environment_without_binding(self):
        dialog = self.open_accounts()
        group = self.group('未绑定账号')
        self.create_environment(group)
        expect(group.get_by_role('combobox')).to_contain_text('independent-123')
        dialog.press('Escape')
        expect(dialog).to_have_count(0)
        self.profiles[-1]['name'] = '风筝 xhs 未绑定账号'
        self.profiles.append(dict(id='other', name='风筝 xhs 甲账号', isDefault=False))
        dialog = self.open_accounts()
        expect(group).to_contain_text('independent-123')
        expect(group.get_by_role('button', name='绑定此环境')).to_be_enabled()
        group.get_by_role('button', name='更多操作').click()
        expect(self.page.get_by_role('menuitem', name='登录并绑定')).to_be_enabled()
        self.page.keyboard.press('Escape')
        expect(group).to_contain_text('尚未核验')
        expect(self.group('甲账号').get_by_role('combobox')).to_contain_text('创作环境甲')
        dialog.press('Escape')
        self.profiles.append(dict(id='duplicate', name='风筝 xhs 未绑定账号', isDefault=False))
        self.open_accounts()
        expect(group.get_by_role('combobox')).to_be_enabled()
        expect(group.get_by_role('combobox')).to_contain_text('未选择登录环境')
        expect(group.get_by_role('button', name='绑定此环境')).to_be_disabled()
        group.get_by_role('button', name='更多操作').click()
        expect(self.page.get_by_role('menuitem', name='登录并绑定')).to_be_disabled()
        self.page.keyboard.press('Escape')
        self.assertEqual(self.posts, [('browser/profiles', dict(platform='xhs', account='未绑定账号'))])

    def test_create_login_poll_and_complete(self):
        self.page.clock.install()
        self.page.set_viewport_size({'width': 390, 'height': 844})
        dialog = self.open_accounts()
        group = self.group('未绑定账号')
        self.create_environment(group)
        expect(group.get_by_role('combobox')).to_contain_text('independent-123')
        expect(self.group('甲账号').get_by_role('combobox')).to_contain_text('ego-one')
        target = dict(platform='xhs', account='未绑定账号')
        self.assertEqual(self.posts, [('browser/profiles', target)])
        self.more_action(group, '登录并绑定')
        expect(group).to_contain_text('平台登录页')
        self.assert_no_horizontal_overflow(dialog)
        expect(self.group('甲账号').get_by_role('button', name='更多操作 甲账号')).to_be_disabled()
        self.page.clock.fast_forward(5000)
        self.assertEqual(len(self.posts), 2)
        self.page.clock.fast_forward(3000)
        expect(group.locator('.account-login-result time')).to_have_attribute('datetime', self.checked_at)
        self.login_status = 'verified'
        self.page.clock.fast_forward(8000)
        expect(group.locator('.account-native-data')).to_contain_text('当前实读名')
        group.get_by_role('button', name='更多操作').click()
        expect(self.page.get_by_role('menuitem', name='重新登录')).to_be_enabled()
        self.page.keyboard.press('Escape')
        self.page.clock.fast_forward(16000)
        body = dict(**target, profileId='independent-123', expectedRevision=None)
        complete = ('accounts/binding', dict(**body, action='complete', loginId='session-42'))
        self.assertEqual(self.posts[1:], [('accounts/binding', dict(**body, action='login')), complete, complete])

    def test_check_is_read_only_and_manual_complete_stops_on_error(self):
        self.page.clock.install()
        self.open_accounts()
        group = self.group('甲账号')
        for status, label in [('awaiting_login', '等待登录'), ('mismatch', '账号不一致'),
                              ('unverified', '未核验'), ('verified', '已核验')]:
            self.login_status = status
            self.more_action(group, '检测登录')
            expect(group.locator('.account-login-result')).to_contain_text(label)
            self.page.clock.fast_forward(12000)
            expect(group.locator('.account-binding-data').first).to_contain_text('甲账号实读名')
        body = dict(platform='xhs', account='甲账号', profileId='ego-one', expectedRevision=3)
        self.assertEqual(self.posts, [('accounts/binding', dict(**body, action='check'))] * 4)
        self.more_action(group, '重新登录')
        expect(group.get_by_role('button', name='立即核对')).to_be_enabled()
        self.binding_failure = '登录会话已失效'
        group.get_by_role('button', name='立即核对').click()
        expect(group.get_by_role('alert')).to_have_text(self.binding_failure)
        self.page.clock.fast_forward(16000)
        self.assertEqual(len(self.posts), 6)
        self.assertEqual(self.posts[-1][1], dict(**body, action='complete', loginId='session-42'))

    def test_stop_aborts_inflight_and_does_not_overlap(self):
        self.page.clock.install()
        self.page.add_init_script('''
            window.aborts = 0
            const originalFetch = window.fetch
            window.fetch = (url, opts) => {
              if (opts?.body && JSON.parse(opts.body).action === 'complete')
                opts.signal.addEventListener('abort', () => window.aborts++)
              return originalFetch(url, opts)
            }
        ''')
        dialog = self.open_accounts()
        group = self.group('甲账号')
        for count, button in enumerate(['停止等待', '关闭账号管理'], start=1):
            self.hold_binding = False
            self.more_action(group, '重新登录')
            expect(group.get_by_role('button', name='立即核对')).to_be_enabled()
            self.hold_binding = True
            group.get_by_role('button', name='立即核对').click()
            expect(group.get_by_role('button', name='立即核对')).to_be_disabled()
            self.page.clock.fast_forward(24000)
            dialog.get_by_role('button', name=button, exact=True).click()
            self.assertEqual(self.page.evaluate('window.aborts'), count)
            self.assertEqual(len(self.pending_bindings), count)
        expect(dialog).to_have_count(0)
        self.page.clock.fast_forward(16000)
        self.assertEqual(len(self.posts), 4)
        # The page has already cancelled both fetches. Release the intercepted routes before closing Playwright.
        for route in self.pending_bindings:
            route.abort('aborted')

    def test_wait_expires_or_ends_on_context_change(self):
        self.bindings = self.bindings[:1]  # ego-two is free for a legitimate switch
        self.page.clock.install()
        dialog = self.open_accounts()
        group = self.group('甲账号')
        for change in ['timeout', 'profile', 'platform']:
            self.more_action(group, '登录并迁移' if change == 'platform' else '重新登录')
            expect(group.get_by_role('button', name='停止等待')).to_be_visible()
            if change == 'timeout':
                self.page.clock.fast_forward(300001)
                expect(group).to_contain_text('等待已超时')
            elif change == 'profile':
                self.choose(group.get_by_role('combobox'), '创作环境乙')
            else:
                dialog.locator('[data-account-platform=douyin]').click()
                expect(dialog.locator('[data-account-platform=douyin]')).to_have_attribute('aria-current', 'page')
            self.page.clock.fast_forward(16000)
            expect(dialog.get_by_role('button', name='停止等待')).to_have_count(0)
        self.assertEqual([body['action'] for _, body in self.posts], ['login'] * 3)

    def test_profile_failure_retry_excludes_occupied_profile(self):
        self.profile_failure = '登录环境读取失败'
        self.profiles = self.profiles[:1]
        dialog = self.open_accounts()
        expect(dialog.get_by_role('alert').filter(has_text='登录环境读取失败')).to_be_visible()
        group = self.group('未绑定账号')
        expect(group.get_by_role('button', name='绑定此环境', exact=True)).to_be_disabled()
        expect(group.get_by_role('combobox')).to_be_disabled()
        self.profile_failure = None
        dialog.get_by_role('button', name='重试读取登录环境', exact=True).click()
        trigger = group.get_by_role('combobox', name='未绑定账号的登录环境', exact=True)
        self.assert_no_available_environment(trigger)
        expect(group.get_by_role('button', name='绑定此环境', exact=True)).to_be_disabled()
        self.assertEqual(self.posts, [])
        self.assertEqual(self.profile_reads, 2)

    def test_empty_profiles_do_not_invent_default(self):
        self.profiles = []
        dialog = self.open_accounts()
        trigger = self.group('未绑定账号').get_by_role('combobox', name='未绑定账号的登录环境', exact=True)
        self.assert_no_available_environment(trigger)
        expect(self.group('未绑定账号').get_by_role('button', name='绑定此环境', exact=True)).to_be_disabled()
        expect(dialog.locator('[placeholder], [title]')).to_have_count(0)
        self.assertEqual(self.posts, [])

    def test_verify_refreshes_bound_identity(self):
        self.login_status = 'verified'
        self.open_accounts()
        group = self.group('甲账号')
        group.get_by_role('button', name='核对登录', exact=True).click()
        expect(group.locator('.account-native-data')).to_contain_text('当前实读名')
        expect(group.locator('.acc-verified-meta time')).to_have_attribute('datetime', self.checked_at)
        self.assertEqual(self.posts, [('accounts/binding', dict(action='verify', platform='xhs',
                          account='甲账号', profileId='ego-one', expectedRevision=3))])

    def test_reverify_and_unbind_use_revision_and_server_identity(self):
        self.bindings = self.bindings[:1]  # ego-two is free for a legitimate switch
        self.open_accounts()
        group = self.group('甲账号')
        expect(group.locator('li')).to_have_count(2)
        expect(group.locator('details')).not_to_have_attribute('open', '')
        group.get_by_text('账号资料', exact=True).click()
        expect(group.locator('details')).to_contain_text('native-binding-a')
        expect(group.locator('details dt')).to_have_text(['登录环境', '实读账号', '平台账号 ID'])
        expect(group.locator('details')).not_to_contain_text('userId')
        self.choose(group.get_by_role('combobox', name='甲账号的登录环境', exact=True), '创作环境乙')
        self.login_status = 'verified'
        group.get_by_role('button', name='迁移到此环境', exact=True).click()
        expect(group.locator('.account-native-data')).to_contain_text('创作环境乙')
        expect(group.locator('.acc-verified-meta time')).to_have_attribute('datetime', '2026-12-10T08:30:00+08:00')
        self.more_action(group, '解除绑定')
        confirm = group.get_by_role('button', name='确认解除绑定', exact=True)
        expect(confirm).to_be_visible()
        self.assertEqual(len(self.posts), 1)
        confirm.click()
        expect(group.get_by_role('button', name='绑定此环境', exact=True)).to_be_visible()
        expect(group).to_contain_text('尚未核验')
        self.assertEqual(self.posts, [
            ('accounts/binding', dict(action='connect', platform='xhs', account='甲账号', profileId='ego-two', expectedRevision=3)),
            ('accounts/binding', dict(action='unbind', platform='xhs', account='甲账号', expectedRevision=4)),
        ])

    def test_binding_failure_preserves_binding_choice_and_locks_context(self):
        self.bindings = self.bindings[:1]  # ego-two is free for a legitimate switch
        self.hold_binding = True
        self.binding_failure = '实际登录账号与目标账号不一致'
        dialog = self.open_accounts()
        group = self.group('甲账号')
        profile = group.get_by_role('combobox', name='甲账号的登录环境', exact=True)
        self.choose(profile, '创作环境乙')
        dialog.get_by_role('button', name='合并名称', exact=True).click()
        group.get_by_role('checkbox', name='甲旧名', exact=True).check()
        dialog.get_by_role('button', name='新增账号', exact=True).click()
        dialog.locator('.accounts-add input').fill('保留输入')
        group.get_by_role('button', name='迁移到此环境', exact=True).click()
        expect(dialog.locator('[data-account-platform=douyin]')).to_be_disabled()
        expect(dialog.get_by_role('combobox', name='统一为', exact=True)).to_be_disabled()
        expect(group.get_by_role('checkbox', name='甲旧名', exact=True)).to_be_disabled()
        expect(profile).to_be_disabled()
        expect(dialog.locator('.accounts-add input')).to_be_disabled()
        dialog.press('Escape')
        expect(dialog).to_be_visible()
        dialog.get_by_role('button', name='关闭账号管理', exact=True).click()
        expect(dialog).to_be_visible()
        dialog.get_by_role('button', name='关闭', exact=True).click()
        expect(dialog).to_be_visible()
        self.assertEqual(len(self.pending_bindings), 1)
        self.finish_binding(self.pending_bindings.pop())
        expect(dialog.get_by_role('alert').filter(has_text=self.binding_failure)).to_be_visible()
        expect(group.locator('.account-binding-data').first).to_contain_text('创作环境甲')
        expect(profile).to_contain_text('创作环境乙')
        expect(group.get_by_role('checkbox', name='甲旧名', exact=True)).to_be_checked()
        expect(dialog.locator('.accounts-add input')).to_have_value('保留输入')
        self.assertNotIn('nativeId', self.posts[0][1])

    def test_late_profile_read_does_not_change_platform_or_input(self):
        self.hold_profiles = True
        dialog = self.open_accounts()
        expect(self.group('甲账号')).to_be_visible()
        dialog.locator('[data-account-platform=douyin]').click()
        dialog.get_by_role('button', name='新增账号', exact=True).click()
        dialog.locator('.accounts-add input').fill('抖音草稿账号')
        self.assertEqual(len(self.pending_profiles), 1)
        self.assertNotIn('#distribution', self.page.url)
        self.pending_profiles.pop().fulfill(json={'profiles': self.profiles})
        expect(dialog.locator('[data-account-platform=douyin][aria-current=page]')).to_contain_text('抖音')
        expect(dialog.locator('.accounts-add input')).to_have_value('抖音草稿账号')
        expect(dialog.get_by_text('这个平台还没有账号记录。', exact=True)).to_be_visible()

    def test_alias_merge_and_reset_remain_available(self):
        dialog = self.open_accounts()
        dialog.get_by_role('button', name='合并名称', exact=True).click()
        self.group('甲账号').get_by_role('checkbox', name='甲账号', exact=True).check()
        self.group('未绑定账号').get_by_role('checkbox', name='未绑定账号', exact=True).check()
        dialog.get_by_role('button', name='合并所选', exact=True).click()
        expect(self.group('甲账号').locator('li')).to_have_count(3)
        self.group('甲账号').locator('li').filter(has_text='未绑定账号').get_by_role('button', name='恢复默认', exact=True).click()
        expect(self.group('未绑定账号')).to_be_visible()
        self.assertEqual(self.posts, [
            ('accounts', dict(action='merge', platform='xhs', aliases=['甲账号', '未绑定账号'], canonical='甲账号')),
            ('accounts', dict(action='reset', platform='xhs', account='未绑定账号')),
        ])

    def test_multiple_targets_require_selection_and_send_binding_id_revision(self):
        dialog = self.open_enqueue()
        trigger = dialog.get_by_role('combobox', name='小红书目标账号', exact=True)
        expect(trigger).to_contain_text('未选择目标账号')
        expect(dialog.get_by_text('请选择目标账号。', exact=True)).to_be_visible()
        expect(dialog.locator('[type=submit]')).to_be_disabled()
        trigger.click()
        expect(self.page.get_by_role('option')).to_have_count(3)
        expect(self.page.get_by_role('option', name='未绑定账号', exact=True)).to_have_count(0)
        self.page.get_by_role('option', name='乙账号 · 登录环境 创作环境乙 · 乙账号实读名', exact=True).click()
        dialog.locator('[name=note]').fill('核对封面')
        dialog.locator('[type=submit]').click()
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.assertEqual(self.posts, [('agent/tasks', dict(workId='one', platforms=['xhs'], note='核对封面',
                          autoStart=True, model=None, accounts={'xhs': {'id': 'binding-b', 'revision': 8}}))])

    def test_configured_alias_and_unique_binding_defaults_are_per_platform(self):
        self.work['channels']['xhs']['configuredAccount'] = '甲旧名'
        self.work['channels']['douyin'] = {'status': 'prepared'}
        self.bindings.append(self.binding('抖音账号', 'binding-d', 'ego-two', 5, platform='douyin'))
        dialog = self.open_enqueue()
        expect(dialog.get_by_role('combobox', name='小红书目标账号', exact=True)).to_contain_text('甲账号 · 登录环境 创作环境甲')
        expect(dialog.get_by_role('combobox', name='抖音目标账号', exact=True)).to_contain_text('抖音账号 · 登录环境 创作环境乙')
        dialog.locator('[type=submit]').click()
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.assertEqual(self.posts[0][1]['accounts'], {'xhs': {'id': 'binding-a', 'revision': 3},
                                                       'douyin': {'id': 'binding-d', 'revision': 5}})

    def test_unbound_target_management_returns_all_enqueue_and_handoff_context(self):
        self.work['channels']['xhs']['account'] = '未绑定账号'
        dialog = self.open_enqueue()
        expect(dialog.get_by_text('目标账号未绑定登录环境。', exact=True)).to_be_visible()
        expect(dialog.locator('[type=submit]')).to_be_disabled()
        dialog.locator('[value=douyin]').check()
        dialog.locator('[name=note]').fill('保留交接草稿')
        dialog.locator('[name=model]').select_option(label='test / local')
        dialog.get_by_role('region', name='小红书目标账号', exact=True).get_by_role('button', name='账号管理', exact=True).click()
        accounts = self.dialog('accounts')
        self.assertEqual(self.accounts_reads, 2)
        accounts.get_by_role('button', name='返回交接', exact=True).click()
        dialog = self.dialog('agent-enqueue')
        expect(dialog.locator('[name=note]')).to_have_value('保留交接草稿')
        expect(dialog.locator('[name=model]')).to_have_value('{"provider":"test","id":"local"}')
        expect(dialog.locator('[value=xhs]')).to_be_checked()
        expect(dialog.locator('[value=douyin]')).to_be_checked()
        expect(dialog.get_by_role('region', name='小红书目标账号', exact=True)).to_contain_text('未绑定账号')
        dialog.press('Escape')
        handoff = self.dialog('handoff')
        expect(handoff.locator('[name=instructions]')).to_have_value('原始交接要求')
        self.assertEqual(self.posts, [])

    def test_reread_requires_reselection_after_revision_change(self):
        dialog = self.open_enqueue()
        self.choose_target('小红书', '甲账号', '创作环境甲')
        self.bindings[0]['revision'] = 4
        self.bindings[0]['profileName'] = '更新后的环境'
        dialog.get_by_role('button', name='重新读取账号', exact=True).click()
        expect(dialog.get_by_text('目标账号绑定已变化，请重新选择目标账号。', exact=True)).to_be_visible()
        expect(dialog.locator('[type=submit]')).to_be_disabled()
        expect(dialog.get_by_role('combobox', name='小红书目标账号', exact=True)).to_contain_text('未选择目标账号')
        region = dialog.get_by_role('region', name='小红书目标账号', exact=True)
        expect(region.locator('dd')).to_have_text(['甲账号', '未绑定'])
        expect(region.locator('details')).to_have_count(0)
        self.choose_target('小红书', '甲账号', '更新后的环境')
        expect(dialog.locator('[type=submit]')).to_be_enabled()
        dialog.locator('[type=submit]').click()
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.assertEqual(self.posts[0][1]['accounts'], {'xhs': {'id': 'binding-a', 'revision': 4}})

    def test_removed_binding_never_switches_target_or_falls_back_to_legacy(self):
        dialog = self.open_enqueue()
        self.choose_target('小红书', '乙账号', '创作环境乙')
        self.bindings = []
        dialog.get_by_role('button', name='重新读取账号', exact=True).click()
        expect(dialog.get_by_text('目标账号绑定已变化，请重新选择目标账号。', exact=True)).to_be_visible()
        expect(dialog.locator('[type=submit]')).to_be_disabled()
        expect(dialog.get_by_role('region', name='小红书目标账号', exact=True)).to_contain_text('乙账号')
        self.assertEqual(self.posts, [])

    def test_accounts_read_failure_retries_without_losing_note(self):
        self.accounts_failure = '目标账号暂时无法读取'
        dialog = self.open_enqueue()
        expect(dialog.get_by_role('alert').filter(has_text=self.accounts_failure)).to_be_visible()
        expect(dialog.locator('[type=submit]')).to_be_disabled()
        dialog.locator('[name=note]').fill('读取失败仍保留草稿')
        self.accounts_failure = None
        dialog.get_by_role('button', name='重新读取账号', exact=True).click()
        expect(dialog.get_by_role('combobox', name='小红书目标账号', exact=True)).to_be_enabled()
        expect(dialog.locator('[name=note]')).to_have_value('读取失败仍保留草稿')

    def test_no_bindings_uses_legacy_without_identity_payload(self):
        self.bindings = []
        self.rows = []
        dialog = self.open_enqueue()
        expect(dialog.get_by_role('combobox', name='小红书目标账号', exact=True)).to_contain_text('沿用作品原账号')
        expect(dialog.locator('[type=submit]')).to_be_enabled()
        dialog.locator('[type=submit]').click()
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.assertNotIn('accounts', self.posts[0][1])
        self.assertEqual(self.posts[0][1]['platforms'], ['xhs'])

    def test_unbound_accounts_only_allow_work_original_without_destination_payload(self):
        self.bindings = [self.binding('抖音账号', 'binding-d', 'ego-two', 5, platform='douyin')]
        self.work['channels']['xhs'].update(account='甲旧名', configuredAccount='甲账号')
        dialog = self.open_enqueue()
        region = dialog.get_by_role('region', name='小红书目标账号', exact=True)
        trigger = region.get_by_role('combobox', name='小红书目标账号', exact=True)
        expect(trigger).to_contain_text('沿用作品原账号')
        expect(region.locator('dd')).to_have_text(['甲旧名、甲账号', '未绑定'])
        expect(region.locator('.form-error')).to_have_count(0)
        expect(region.get_by_role('alert')).to_have_count(0)
        expect(region.get_by_role('button', name='账号管理', exact=True)).to_be_enabled()
        trigger.press('Enter')
        expect(self.page.get_by_role('option')).to_have_count(1)
        legacy = self.page.get_by_role('option', name='沿用作品原账号', exact=True)
        expect(legacy).to_be_focused()
        legacy.press('ArrowDown')
        expect(legacy).to_be_focused()
        expect(self.page.get_by_role('option', name='乙账号', exact=True)).to_have_count(0)
        expect(self.page.get_by_role('option', name='未绑定账号', exact=True)).to_have_count(0)
        legacy.press('Enter')
        expect(trigger).to_be_focused()
        dialog.locator('[type=submit]').click()
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.assertEqual(self.posts, [('agent/tasks', dict(workId='one', platforms=['xhs'],
                          note='原始交接要求', autoStart=True, model=None))])

    def test_unbound_plan_requires_explicit_bound_target_and_preserves_choice_on_return(self):
        self.work['channels']['xhs']['account'] = '未绑定账号'
        dialog = self.open_enqueue()
        region = dialog.get_by_role('region', name='小红书目标账号', exact=True)
        expect(region.get_by_role('alert')).to_have_text('目标账号未绑定登录环境。')
        expect(region.locator('dd')).to_have_text(['未绑定账号', '未绑定'])
        expect(dialog.locator('[type=submit]')).to_be_disabled()
        trigger = dialog.get_by_role('combobox', name='小红书目标账号', exact=True)
        trigger.click()
        expect(self.page.get_by_role('option', name='沿用作品原账号', exact=True)).to_have_count(0)
        expect(self.page.get_by_role('option', name='未绑定账号', exact=True)).to_have_count(0)
        self.page.get_by_role('option', name='乙账号 · 登录环境 创作环境乙 · 乙账号实读名', exact=True).click()
        region.get_by_text('账号资料', exact=True).click()
        expect(region.locator('details dt')).to_contain_text(['实读账号', '平台账号 ID', '核验时间'])
        expect(region.locator('details')).not_to_contain_text('userId')
        region.get_by_role('button', name='账号管理', exact=True).click()
        self.dialog('accounts').get_by_role('button', name='返回交接', exact=True).click()
        dialog = self.dialog('agent-enqueue')
        expect(dialog.locator('.enqueue-targets')).to_have_attribute('aria-busy', 'false')
        expect(dialog.get_by_role('combobox', name='小红书目标账号', exact=True)).to_contain_text('乙账号 · 登录环境 创作环境乙')
        expect(dialog.locator('[value=xhs]')).to_be_checked()
        dialog.locator('[type=submit]').click()
        expect(self.page.get_by_role('dialog')).to_have_count(0)
        self.assertEqual(self.posts, [('agent/tasks', dict(workId='one', platforms=['xhs'],
                          note='原始交接要求', autoStart=True, model=None,
                          accounts={'xhs': {'id': 'binding-b', 'revision': 8}}))])

    def assert_no_horizontal_overflow(self, dialog):
        self.assertTrue(dialog.evaluate('el => el.scrollWidth <= el.clientWidth'), 'dialog overflows horizontally')
        self.assertTrue(self.page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'page overflows horizontally')
        box = dialog.bounding_box()
        self.assertGreaterEqual(box['x'], 0)
        self.assertLessEqual(box['x'] + box['width'], 390)

    def test_390px_accounts_and_enqueue_have_no_horizontal_overflow(self):
        # The later #archive navigation only changes the hash.
        self.page.add_init_script("localStorage.setItem('creatorDesk:advancedBots', '1')")
        self.page.set_viewport_size({'width': 390, 'height': 844})
        self.profiles[1]['name'] = '长登录环境' * 24
        self.bindings[1]['profileName'] = self.profiles[1]['name']
        self.bindings[1]['nativeId'] = 'native' * 70
        dialog = self.open_accounts()
        group = self.group('乙账号')
        group.get_by_text('账号资料', exact=True).click()
        self.assert_no_horizontal_overflow(dialog)
        trigger = group.get_by_role('combobox', name='乙账号的登录环境', exact=True)
        trigger.click()
        box = self.page.get_by_role('listbox').bounding_box()
        self.assertGreaterEqual(box['x'], 0)
        self.assertLessEqual(box['x'] + box['width'], 390)
        self.page.keyboard.press('Escape')
        expect(trigger).to_be_focused()
        dialog.press('Escape')
        dialog = self.open_enqueue()
        self.choose_target('小红书', '乙账号', self.profiles[1]['name'])
        dialog.get_by_text('账号资料', exact=True).click()
        self.assert_no_horizontal_overflow(dialog)
        expect(dialog.locator('[placeholder], [title]')).to_have_count(0)
        self.assertEqual(self.posts, [])


if __name__ == '__main__':
    unittest.main()
