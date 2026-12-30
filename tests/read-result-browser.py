"""python tests/read-result-browser.py — synthetic DOM in offline about:blank only."""
from pathlib import Path
import os
import unittest
from playwright.sync_api import sync_playwright

SOURCE = (Path(__file__).resolve().parents[1] / 'chrome-extension/read-result.js').read_text('utf-8').replace('export function ', 'function ')
XHS = 'https://creator.xiaohongshu.com'
NOTE = '0123456789abcdef01234567'
URL = 'https://www.xiaohongshu.com/explore/' + NOTE
HEAD = '<header class="account-name">合成账号</header>'
CARD = f'''<article class="note-card" data-note-id="{NOTE}" data-content-type="video">
  <a class="note-card__title" href="{URL}">合成标题</a>
  <div class="status">已发布</div>
  <div class="note-card__time">2026-06-02 08:05</div>
</article>'''
ARGS = dict(platform='xhs', origin=XHS, contentType='video', title='合成标题', accounts=['其他账号', '合成账号'],
            scheduledAt='', startedAt=1780358715000)  # 2026-06-02 08:05:15 Beijing


class Result(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        driver = sync_playwright().start()
        cls.addClassCleanup(driver.stop)
        browser = driver.chromium.launch(channel=os.getenv('CHROME_CHANNEL', 'chrome'))
        cls.addClassCleanup(browser.close)
        context = browser.new_context(offline=True, service_workers='block', timezone_id='America/Los_Angeles')
        cls.requests = []
        context.on('request', lambda req: cls.requests.append(req.url))
        cls.page = context.new_page()
        cls.page.evaluate('''source => {
          Date.now = () => Date.parse('2026-06-02T08:06:30+08:00')
          const { readPlatformResult: fn, managerRows: mr } = Function(source + ';return { readPlatformResult, managerRows }')()
          window.read = Function('location','args',`return (${fn.toString()})(args)`)
          window.projectRows = Function('location',`return (${mr.toString()})()`)
        }''', SOURCE)

    def read(self, card=CARD, head=HEAD, path='/new/note-manager', site=XHS, **kwargs):
        self.page.set_content(head + card)
        result = self.page.evaluate('''([url,args]) => {
          let clicks = 0
          document.addEventListener('click', () => clicks++, {once:true})
          const observer = new MutationObserver(() => {})
          observer.observe(document, {subtree:true, childList:true, attributes:true, characterData:true})
          const value = read(new URL(url),args)
          if (clicks || observer.takeRecords().length) throw Error('DOM side effect')
          observer.disconnect()
          return value
        }''', [site + path, {**ARGS, **kwargs}])
        self.assertEqual(self.requests, [])
        return result

    def test_account(self):
        expected = dict(status='published', account='合成账号', submittedAt='2026-06-02T08:05', scheduledAt='', url=URL, platformWorkId=NOTE)
        self.assertEqual(self.read(), expected)
        self.assertEqual(self.read(account='合成账号', accounts=[]), expected)
        self.assertEqual(self.read(account=''), expected)
        self.assertEqual(self.read(head=HEAD+'<div hidden class="account-name">其他账号</div>'), expected)
        for args in [dict(account='其他账号'), dict(accounts=[]), dict(accounts=['合成']), dict(head=''),
                     dict(head=HEAD+'<div class="account-name">其他账号</div>'), dict(head=HEAD+'<div class="account-name">未知</div>'),
                     dict(card=CARD.replace('<article','<article data-account="其他账号"'))]:
            with self.subTest(args=args):
                self.assertIsNone(self.read(**args))

    def test_platforms(self):
        for platform, host, path, css, kind, url, work in [
            ('wechat','mp.weixin.qq.com','/cgi-bin/home','.publish_hover_content','article','https://mp.weixin.qq.com/s/test-public','test-public'),
            ('channels','channels.weixin.qq.com','/platform/post/list','.post-feed-item','image_set','https://channels.weixin.qq.com/web/feed/123','123'),
            ('douyin','creator.douyin.com','/creator-micro/content/manage','.video-card-test','video','https://www.douyin.com/video/789','789'),
            ('bilibili','member.bilibili.com','/platform/upload-manager/article','.article-card','video','https://www.bilibili.com/video/BV1234567890','BV1234567890'),
            ('xhs','creator.xiaohongshu.com','/publish/success','.publish-result','video',URL,NOTE),
        ]:
            with self.subTest(platform=platform):
                site = 'https://' + host
                card = f'<div class="{css[1:]}" data-work-id="{work}" data-status="published" data-content-type="{kind}" data-submitted-at="2026-06-02T08:05:16"><a class="title" href="{url}">合成标题</a></div>'
                args = dict(platform=platform, origin=site, site=site, path=path, contentType=kind)
                self.assertEqual(self.read(card, **args), dict(status='published', account='合成账号', submittedAt='2026-06-02T08:05', scheduledAt='', url=url, platformWorkId=work))
                self.assertIsNone(self.read(card.replace(url,'https://example.invalid/video/789'), **args))

    def test_isolation(self):
        other = CARD.replace('合成标题', '不同作品').replace(NOTE, 'a'*24)
        self.assertEqual(self.read(other + CARD)['platformWorkId'], NOTE)
        self.assertIsNone(self.read(other + CARD.replace('已发布','')))
        self.assertIsNone(self.read(CARD.replace('已发布', other)))
        self.assertIsNone(self.read(CARD.replace('已发布','已发布</div><div>状态：待审核')))
        self.assertIsNone(self.read(CARD.replace('已发布','已发布</div><div class="work-id">another')))
        self.assertIsNone(self.read(CARD.replace('已发布','已发布</div><div>待发布')))
        self.assertIsNone(self.read(CARD + '<input placeholder="请输入标题">'))
        self.assertIsNone(self.read(CARD + '<div contenteditable="true"></div>'))
        self.assertIsNone(self.read(CARD.replace('已发布','已发布</div><div><time datetime="2026-06-02T08:06"></time>')))

    def test_window(self):
        for time in ['2026-06-02 08:04','2026-06-02 08:05:14','2026-06-02 08:06:31','2026-06-02 08:07','2026-02-30 08:05','今天 08:05','2026-06-02T08:05Z']:
            with self.subTest(time=time):
                for state in ['审核中','已发布']:
                    self.assertIsNone(self.read(CARD.replace('2026-06-02 08:05', time).replace('已发布',state)))
        for start in [0, None, 1780358715, 1780358800000, '1780358715000']:
            self.assertIsNone(self.read(startedAt=start))

    def test_states(self):
        card = CARD.replace(f' href="{URL}"','')
        self.assertIsNone(self.read(card))
        for state, status in [('待审核','queued'), ('审核中','queued'), ('发布失败','failed')]:
            self.assertEqual(self.read(card.replace('已发布',state))['status'], status)
        at = '2026-06-03T08:05'
        booked = card.replace('已发布','已预约').replace('2026-06-02 08:05',at)
        self.assertEqual(self.read(booked, scheduledAt=at), dict(status='booked', account='合成账号', submittedAt='', scheduledAt=at, url='', platformWorkId=NOTE))
        self.assertEqual(self.read(booked.replace('已预约','定时发布成功'), scheduledAt=at)['status'], 'booked')
        for value in ['', '2026-06-03T08:06']:
            self.assertIsNone(self.read(booked, scheduledAt=value))
        for state in ['预约发布','定时发布','待发布','预约中','已发布','草稿','待审核']:
            self.assertIsNone(self.read(booked.replace('已预约',state), scheduledAt=at))
        self.assertIsNone(self.read(card.replace('已发布','已预约'), scheduledAt='2026-06-02T08:05'))

    def test_xhs_native_booking(self):
        at = '2026-06-03T08:05'
        card = f'''<div class="note-card" data-impression='{{"noteTarget":{{"value":{{"noteId":"{NOTE}","noteType":"video"}}}}}}'>
            <span class="note-card__title">合成标题</span>
            <div class="note-card__time">定时发布 2026-06-03 08:05</div></div>'''
        expected = dict(status='booked', account='合成账号', submittedAt='', scheduledAt=at, url='', platformWorkId=NOTE)
        native = card.replace(',"noteType":"video"','').replace('<div class="note-card__time">定时发布 ',
            '<div class="note-card__cover"><div class="play">▶</div><div class="play_time_wrap"><div class="play_time">00:45</div></div></div>'
            '<div class="note-card__row--time"><div class="note-card__schedule">定时发布</div>\n<div class="note-card__time">') + '</div>'
        self.assertEqual(self.read(native),expected)
        review = native.replace('<span class="note-card__title">','<span class="note-card__tag">审核中</span><span class="note-card__title">')
        self.assertEqual(self.read(review),dict(expected,reviewing=True))
        for changed in [review.replace('审核中','审核未通过'),review.replace('审核中','已发布'),
                        review.replace('定时发布','定时发布已取消'),review.replace(NOTE,'bad'),
                        review.replace('08:05','08:05:01'),review+review,review.replace('审核中','审核中</span><span>审核失败'),
                        review.replace('定时发布',''),review.replace('2026-06-03','2026-06-01')]:
            self.assertIsNone(self.read(changed))
        self.assertIsNone(self.read(native.replace('00:45','00:99')))
        self.assertIsNone(self.read(native.replace('"noteId":','"noteType":"normal","noteId":')))
        for label in ['定时发布 ', '定时发布于 ', '定时发布：']:
            self.assertEqual(self.read(card.replace('定时发布 ',label)), expected)
        self.assertEqual(self.read(card, scheduledAt=at), expected)
        for args in [dict(account='合成'),dict(title='合成'),dict(contentType='image_set'),dict(scheduledAt='2026-06-03T08:06')]:
            self.assertIsNone(self.read(card, **args))
        for value in ['定时发布','2026-06-03 08:05','定时发布 2026-06-02 08:06','定时发布 2026-06-03 08:05:01',
                      '定时发布 2026-02-30 08:05','取消定时发布 2026-06-03 08:05','定时发布 明天 08:05']:
            self.assertIsNone(self.read(card.replace('定时发布 2026-06-03 08:05',value)))
        for extra in ['<span class="status">审核中</span>','<time>2026-06-03 08:06</time>','<span class="work-id">'+'a'*24+'</span>']:
            self.assertIsNone(self.read(card.replace('<span class="note-card__title">',extra+'<span class="note-card__title">')))
        self.assertIsNone(self.read(card+card))
        self.assertIsNone(self.read(card.replace(NOTE,'bad')))

    def test_wechat_home_manual_same_day(self):
        host='https://mp.weixin.qq.com'
        args=dict(origin=host, site=host, platform='wechat', path='/cgi-bin/home', title='测试 AI 视频', lookupToday=True)
        card = f"""<div class="publish_hover_content"><em class="weui-desktop-mass__time">今天 00:00</em>
        <span class="weui-desktop-mass__status_text">已发表</span>
        <div class="weui-desktop-mass-media weui-desktop-mass-video">
        <a class="weui-desktop-mass-appmsg__title" href="{host}/s/demo"><span>测试&nbsp;AI&nbsp;视频</span><span>视频号</span></a>
        <a href="{host}/cgi-bin/mpunderline?send_time=1780329617&appmsg_id=123&item_idx=1">0</a></div></div>"""
        self.assertEqual(self.read(card,**args),dict(status='published',account='合成账号',submittedAt='2026-06-02T00:00',scheduledAt='',url=host+'/s/demo',platformWorkId='123:1'))
        image = card.replace('mass-video','mass-img').replace('<span>视频号</span>','')
        self.assertEqual(self.read(image+card,contentType='image_set',**args)['platformWorkId'],'123:1')
        self.assertIsNone(self.read(card,**{**args,'lookupToday':False}))
        self.assertIsNone(self.read(card,account='其他账号',**args))
        for bad in [card+card,card.replace('今天','昨天'),card.replace('今天','昨天').replace('1780329617','1780243217'),card.replace('00:00','00:01'),card.replace('已发表','已撤回'),card.replace('mass-video','mass-photo'),card.replace('item_idx=1','item_idx=1&item_idx=2'),card.replace('/s/demo','/s/demo?token=test'),card.replace('mpunderline','wrong')]:
            self.assertIsNone(self.read(bad,**args))

    def test_xhs_explicit_public_pane(self):
        card = f"""<section class="notes-container"><div class="tab-list"><span class="tab-item--active">已发布</span></div>
          <div class="d-tabs-pane"><div class="content"><div class="note-card" data-impression='{{"noteTarget":{{"value":{{"noteId":"{NOTE}","noteType":"video"}}}}}}'>
          <span class="note-card__title">合成标题</span><div class="note-card__row--time"><span class="note-card__time">2026-06-02 08:01</span></div></div></div></div></section>"""
        args = dict(explain=True,lookupToday=True)
        self.assertEqual(self.read(card,**args)['url'],URL)
        self.assertIsNone(self.read(card))
        for bad in [card.replace('已发布','全部'),card.replace('08:01','08:08'),card.replace('06-02','06-01'),card.replace('08:01','08:01 审核中'),card+card]:
            self.assertNotIn('status',self.read(bad,**args) or {})

    def test_wechat_article_yesterday(self):
        host='https://mp.weixin.qq.com'
        args=dict(origin=host,site=host,platform='wechat',path='/cgi-bin/home',title='测试 AI 文章',contentType='article',explain=True,lookupToday=True,lookupHistory=True)
        card="""<div class="publish_hover_content"><em class="weui-desktop-mass__time">昨天 00:00</em>
          <span class="weui-desktop-mass__status_text">已发表</span>
          <div class="weui-desktop-mass-media weui-desktop-mass-appmsg">
          <a class="weui-desktop-mass-appmsg__title" href="/s/demo"><span>测试&nbsp;AI&nbsp;文章</span><span>原创</span></a>
          <a href="/cgi-bin/mpunderline?send_time=1780243217&appmsg_id=123&item_idx=1">0</a></div></div>""".replace('href="/', 'href="'+host+'/')
        expected=dict(status='published',historical=True,account='合成账号',submittedAt='2026-06-01T00:00',scheduledAt='',url=host+'/s/demo',platformWorkId='123:1')
        for label in ['昨天 00:00','星期一 00:00','6月1日']:
            self.assertEqual(self.read(card.replace('昨天 00:00',label),**args),expected)
        for bad in [card+card,card.replace('昨天','今天'),card.replace('00:00','00:01'),card.replace('已发表','已撤回'),card.replace('mass-appmsg"','mass-img"'),card.replace('item_idx=1','item_idx=1&item_idx=2'),card.replace('/s/demo','/s/demo?token=test')]:
            self.assertNotIn('status',self.read(bad,**args) or {})
        for change in [dict(explain=False),dict(lookupToday=False),dict(lookupHistory=False),dict(account='其他账号'),dict(scheduledAt='2026-06-01T00:00'),dict(contentType='video'),dict(title='测试 AI')]:
            self.assertNotIn('status',self.read(card,**{**args,**change}) or {})

        photo=card.replace('mass-appmsg"', 'mass-img"')
        args['contentType']='image_set'
        for sec in ['1780243217','1780243277']:
            self.assertEqual(self.read(photo.replace('1780243217',sec),**args),expected)
        for bad in [photo+photo,photo.replace('1780243217','1780243337'),photo.replace('已发表','审核中'),photo.replace('00:00','00:01')]:
            self.assertNotIn('status',self.read(bad,**args) or {})
        for change in [dict(explain=False),dict(account='其他账号'),dict(lookupHistory=False),dict(scheduledAt='2026-06-01T00:00')]:
            self.assertNotIn('status',self.read(photo,**{**args,**change}) or {})

    def test_wechat_timer_and_image_set(self):
        host='https://mp.weixin.qq.com'
        args=dict(origin=host, site=host, platform='wechat', path='/cgi-bin/home', contentType='image_set',lookupToday=True)
        card = """<ul class="weui-desktop-timer__list"><li class="publish_hover_content">
        <em class="weui-desktop-mass__time">明天 00:00</em>
        <span class="weui-desktop-mass__status">贴图无需开启群发通知</span><a class="global_link_opr">取消发表</a>
        <div class="weui-desktop-mass-media weui-desktop-mass-img">
        <a class="weui-desktop-mass-appmsg__title" href="http://mp.weixin.qq.com/s?tempkey=private#wechat_redirect"><span>合成标题</span></a></div></li></ul>"""
        video = card.replace('mass-img','mass-video').replace('贴图无需开启','已开启')
        expected=dict(status='booked',account='合成账号',submittedAt='',scheduledAt='2026-06-03T00:00',url='',platformWorkId='')
        self.assertEqual(self.read(video+card,**args),expected)
        review=card.replace('<em','<span class="weui-desktop-mass__status_text">审核中</span><em')
        self.assertEqual(self.read(review,**args),dict(expected,reviewStatus='reviewing'))
        self.assertIsNone(self.read(review.replace('审核中','审核未通过'),**args))
        self.assertEqual(self.read(card,**dict(args,lookupToday=False,scheduledAt=expected['scheduledAt'])),expected)
        for bad in [video,card+card,card.replace('明天','今天'),card.replace('明天','昨天'),card.replace('取消发表','已取消'),
                    card.replace('timer__list','other'),card.replace('tempkey','other'),card.replace('mp.weixin.qq.com','wrong.test'),
                    card.replace('贴图无需开启群发通知','已发表'),card.replace('00:00','24:00')]:
            self.assertIsNone(self.read(bad,**args))
        for change in [dict(account='其他账号'),dict(lookupToday=False),dict(scheduledAt='2026-06-03T00:01'),dict(contentType='video')]:
            self.assertIsNone(self.read(card,**dict(args,**change)))

    def test_review_and_booking(self):
        for platform, host, path, work in [
            ('douyin','creator.douyin.com','/creator-micro/content/manage','1234'),
            ('channels','channels.weixin.qq.com','/platform/post/list','export/'+'a'*30),
            ('zhihu','www.zhihu.com','/creator/manage/creation/zvideo','12345'),
            ('kuaishou','cp.kuaishou.com','/article/manage/video','3xabc'),
            ('bilibili','member.bilibili.com','/platform/upload-manager/article','BV1234567890'),
            ('wechat','mp.weixin.qq.com','/cgi-bin/home','abc')]:
            with self.subTest(platform=platform):
                args = dict(platform=platform,site='https://'+host,origin='https://'+host,path=path)
                at = '2026-06-03T08:05'
                row = f'''<div class="work-item" data-work-id="{work}" data-content-type="video" data-submitted-at="2026-06-02T08:05">
                    <span class="title">合成标题</span><span class="status">审核中</span><span class="upload-status">上传成功</span></div>'''
                booked = row.replace('data-submitted-at',f'data-scheduled-at="{at}" data-submitted-at')
                expected = dict(status='booked',reviewStatus='reviewing',uploadStatus='uploaded',account='合成账号',submittedAt='',scheduledAt=at,url='',platformWorkId=work)
                if platform == 'zhihu':
                    self.assertIsNone(self.read(booked,**dict(args,path='/creator/manage/creation/video')))
                self.assertEqual(self.read(booked,**args), expected)
                self.assertEqual(self.read(booked.replace('审核中','审核通过'),**args), dict(expected,reviewStatus='approved'))
                self.assertEqual(self.read(row,**args),dict(expected,status='queued',submittedAt='2026-06-02T08:05',scheduledAt=''))
                self.assertNotIn('uploadStatus',self.read(booked.replace('<span class="upload-status">上传成功</span>',''),**args))
                self.assertIn('账号',self.read(booked,account='其他账号',explain=True,**args)['reason'])
                self.assertIn('预约',self.read(booked,scheduledAt='2026-06-03T09:00',explain=True,**args)['reason'])
                for bad in [booked+booked,booked.replace('审核中','审核未通过'),booked.replace('审核中','审核中 · 已发布'),
                            booked.replace('审核中','审核中 · 审核通过'),booked.replace(at,at+':01'),booked.replace(at,'2026-06-01T00:00'),
                            row.replace('2026-06-02T08:05',at),booked.replace('审核中','审核中 · 已取消')]:
                    self.assertIsNone(self.read(bad,**args))

    def test_creator_table(self):
        site='https://www.zhihu.com'
        args=dict(platform='zhihu',site=site,origin=site,path='/creator/manage/creation/article',contentType='article')
        table='''<table><thead><tr><th>文章标题</th><th>文章状态</th><th>发布时间</th></tr></thead>
        <tbody><tr><td><a href="https://zhuanlan.zhihu.com/p/123">合成标题</a></td><td>已发布</td><td>2026-06-02 08:05</td></tr></tbody></table>'''
        self.assertEqual(self.read(table,**args)['platformWorkId'],'123')
        self.assertIsNone(self.read(table.replace('/p/','/draft/'),**args))
        self.assertIsNone(self.read(table,**dict(args,contentType='video')))

    def test_channels_native_scheduled_and_published(self):
        site = 'https://channels.weixin.qq.com'
        head = '<div class="finder-ui-desktop-menu__footer"><div class="account-info"><span class="name">demoCreator</span></div></div>'
        work = 'export/' + 'a' * 30
        eff_sec = int(1780445100)  # 2026-06-03T08:05+08:00
        created_sec = int(1780358700)  # 2026-06-02T08:05+08:00
        args = dict(platform='channels', site=site, origin=site, path='/platform/post/list',
                    title='测试模型要占多少硬盘', body='这是用来核对平台标题和正文的测试作品，短标题和完整说明分别保存。',
                    topics='#示例系列', account='demoCreator', accounts=['demoCreator'], lookupToday=True)
        sched_card = '''<div class="post-feed-item"><div class="center-info"><div class="post-title">这是用来核对平台标题和正文的测试作品，短标题和完整说明分别保存。包含草稿二字
#示例系列</div></div><div class="effective-time">将于2026年06月03日 08:05发表</div></div>'''
        proj_sched = [dict(id=work, type='video', title='测试模型要占多少硬盘', shortTitleConflict=False,
                           description='这是用来核对平台标题和正文的测试作品，短标题和完整说明分别保存。\n#示例系列',
                           blocked=False, effectiveTime=eff_sec, createTime=created_sec, status=1, visibleType=1)]
        self.assertEqual(self.read(sched_card, head=head, projections=proj_sched, **args),
                         dict(status='booked', platformTitle='测试模型要占多少硬盘', account='demoCreator',
                              submittedAt='', scheduledAt='2026-06-03T08:05', url='', platformWorkId=work))
        # Missing account must NEVER be bypassed
        self.assertIsNone(self.read(sched_card, head='', projections=proj_sched, **args))
        # Mismatched effectiveTime or private visibleType or shortTitleConflict must reject
        self.assertIsNone(self.read(sched_card, head=head, projections=[{**proj_sched[0], 'effectiveTime': eff_sec + 60}], **args))
        self.assertIsNone(self.read(sched_card, head=head, projections=[{**proj_sched[0], 'blocked': True, 'visibleType': 2}], **args))
        self.assertIsNone(self.read(sched_card, head=head, projections=[{**proj_sched[0], 'shortTitleConflict': True}], **args))
        # Published native card with opacity:0 hover-hidden .opr and no shortTitle (matched by full description)
        pub_card = '''<div class="post-feed-item"><div class="center-info"><div class="post-title">这是用来核对平台标题和正文的测试作品，短标题和完整说明分别保存。 #示例系列</div></div>
          <div class="posted-info"><span class="time-label">2026年06月02日 08:05</span></div>
          <div class="post-data"><div class="data-item"><i class="weui-icon-outlined-eyes-on"></i><span class="count">332</span></div></div>
          <div class="opr" style="opacity:0"><div class="action-content">分享</div><div class="action-content">评论管理</div></div></div>'''
        proj_pub = [dict(id=work, type='video', title='', shortTitleConflict=False,
                         description='这是用来核对平台标题和正文的测试作品，短标题和完整说明分别保存。 #示例系列',
                         blocked=False, effectiveTime=None, createTime=created_sec + 15, status=1, visibleType=1)]
        self.assertEqual(self.read(pub_card, head=head, projections=proj_pub, **args),
                         dict(status='published', account='demoCreator', submittedAt='2026-06-02T08:05',
                              scheduledAt='', url='', platformWorkId=work))

    def test_conflicts(self):
        for args in [dict(site=XHS+'.invalid'), dict(origin='https://invalid.test'), dict(platform='wechat'),
                     dict(path='/publish/publish'), dict(path='/new/note-manager?tab=draft'), dict(contentType='article'), dict(title='合成')]:
            self.assertIsNone(self.read(**args))
        for card in [CARD+CARD, CARD+'<textarea></textarea>', CARD.replace('已发布','草稿'), CARD.replace('已发布','未发布'),
                     CARD.replace('已发布','已发布</div><div class="status">审核中'), CARD.replace('合成标题','合成标题2'),
                     CARD.replace('已发布','已发布</div><div class="publish-time">2026-06-02 08:06'),
                     CARD.replace(NOTE,'a'*24,1), CARD.replace('video','image_set'), CARD.replace('已发布',''),
                     CARD.replace('<article','<article data-type="article"'), CARD.replace('已发布','已发布</div><div>草稿')]:
            with self.subTest(card=card):
                self.assertIsNone(self.read(card))
        for bad in [URL+'?token=secret', URL+'#edit', URL.replace('https:', 'http:'), URL.replace('www.', 'user@www.'),
                    URL.replace('.com/', '.com.invalid/'), URL.replace('explore','edit'), URL.replace(NOTE,'bad'), 'javascript:void(0)']:
            with self.subTest(link=bad):
                self.assertIsNone(self.read(CARD.replace(URL,bad)))

    def test_xhs_image_set_vue_projection(self):
        at = '2026-06-03T08:05'
        sched_ms = 1780445100000  # 2026-06-03T08:05+08:00
        img_note_id = '123456789abcdef012345678'
        vid_note_id = NOTE
        dom = f'''<div id="app">{HEAD}
          <div class="note-card" data-impression='{{"noteTarget":{{"value":{{"noteId":"{img_note_id}"}}}}}}'>
            <div class="note-card__cover"><img class="content"></div>
            <span class="note-card__tag">审核中</span>
            <span class="note-card__title">合成笔记，图文版</span>
            <div class="note-card__row--time"><span class="note-card__schedule">定时发布</span><span class="note-card__time">2026-06-03 08:05 </span></div>
          </div>
          <div class="note-card" data-impression='{{"noteTarget":{{"value":{{"noteId":"{vid_note_id}"}}}}}}'>
            <div class="note-card__cover"><div class="play">▶</div><div class="play_time_wrap"><div class="play_time">01:28</div></div></div>
            <span class="note-card__title">合成笔记，视频版</span>
            <div class="note-card__row--time"><span class="note-card__schedule">定时发布</span><span class="note-card__time">2026-06-03 08:05</span></div>
          </div></div>'''
        self.page.set_content(dom)
        def run_with_vue(img_note, content_type='image_set', title='合成笔记，图文版'):
            return self.page.evaluate('''([url, imgNote, vidId, args]) => {
              const cards = [...document.querySelectorAll('.note-card')]
              const app = document.getElementById('app')
              app.__vue_app__ = {
                _container: {
                  _vnode: {
                    children: [
                      { el: cards[0], component: { props: { note: imgNote } } },
                      { el: cards[1], component: { props: { note: {
                        id: vidId, display_title: '合成笔记，视频版',
                        type: 'video', video_info: { duration: 88 }, images_list: [{ url: 'https://img.invalid/1' }],
                        permission_code: 0, permission_msg: '', post_timing: true, schedule_post_time: imgNote.schedule_post_time,
                      } } } },
                    ],
                  },
                },
              }
              const root = app.__vue_app__._container._vnode
              root.component = {subTree: {dynamicChildren: [...root.children].reverse()}}
              root.children = [root.component.subTree, root]
              const loc = new URL(url)
              const projections = projectRows(loc)
              if (JSON.stringify(projections).includes('img.invalid')) throw Error('Image URL escaped projection')
              return read(loc, { ...args, projections })
            }''', [XHS + '/new/note-manager', img_note, vid_note_id,
                   {**ARGS, 'contentType': content_type, 'title': title, 'explain': True, 'lookupToday': True}])
        good = dict(id=img_note_id, display_title='合成笔记，图文版', type='normal',
                    images_list=[{'url': 'https://img.invalid/1'}] * 7, permission_code=0, permission_msg='',
                    post_timing=True, schedule_post_time=sched_ms)
        # A thumbnail alone is not type evidence.
        self.assertIsNone(self.read(dom, head='', title=good['display_title'], contentType='image_set'))
        self.assertEqual(run_with_vue(good),
                         dict(status='booked', reviewing=True, account='合成账号', submittedAt='',
                              scheduledAt=at, url='', platformWorkId=img_note_id))
        # Wrong contentType must strictly reject in both directions
        self.assertIn('作品类型缺失或与备稿不符', run_with_vue(good, content_type='video')['reason'])
        self.assertIn('作品类型缺失或与备稿不符', run_with_vue(good, content_type='image_set', title='合成笔记，视频版')['reason'])
        # Tampered or private / non-scheduled / empty-image Vue models must strictly reject
        for bad_patch in [
            dict(id='a' * 24),
            dict(display_title='来自另一张卡片'),
            dict(display_title=''),
            dict(type='article'),
            dict(permission_code=1),
            dict(permission_msg='仅自己可见'),
            dict(post_timing=False),
            dict(schedule_post_time=sched_ms + 60000),
            dict(images_list=[]),
            dict(video_info={'duration': 15}),
            dict(video_info={}),
        ]:
            with self.subTest(bad_patch=bad_patch):
                res = run_with_vue({**good, **bad_patch})
                self.assertNotIn('status', res or {})
        for changed in [
            dom.replace(img_note_id, 'a' * 24),
            dom.replace('data-impression=', 'data-no-id=', 1),
            dom.replace(good['display_title'], '', 1),
            dom.replace(good['display_title'], '合成笔记，视频版', 1),
            dom.replace('合成笔记，视频版', good['display_title'], 1),
            dom.replace('"noteId":', '"noteType":"video","noteId":', 1),
        ]:
            with self.subTest(changed=changed):
                self.page.set_content(changed)
                self.assertNotIn('status', run_with_vue(good) or {})
        # Same image note after release needs a verified public link or the explicit published pane.
        published = dict(good, post_timing=False, schedule_post_time=0)
        self.page.set_content('<div id="app">' + HEAD + CARD.replace(NOTE, img_note_id).replace(' data-content-type="video"', '')
                              .replace('合成标题', good['display_title']) + '</div>')
        self.assertEqual(run_with_vue(published), dict(status='published', account='合成账号',
                         submittedAt='2026-06-02T08:05', scheduledAt='', url=URL.replace(NOTE, img_note_id), platformWorkId=img_note_id))
        self.assertNotIn('status', run_with_vue(good) or {})
        self.assertEqual(self.requests, [])


if __name__ == '__main__':
    unittest.main()
