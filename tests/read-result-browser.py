"""python tests/read-result-browser.py — synthetic DOM in offline about:blank only."""
from pathlib import Path
import os
import unittest
from playwright.sync_api import sync_playwright

SOURCE = (Path(__file__).resolve().parents[1] / 'chrome-extension/read-result.js').read_text('utf-8').replace('export function ', 'function ', 1)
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
          const fn = Function(source + ';return readPlatformResult')()
          window.read = Function('location','args',`return (${fn.toString()})(args)`)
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
        self.assertEqual(self.read(card,**dict(args,lookupToday=False,scheduledAt=expected['scheduledAt'])),expected)
        for bad in [video,card+card,card.replace('明天','今天'),card.replace('明天','昨天'),card.replace('取消发表','已取消'),
                    card.replace('timer__list','other'),card.replace('tempkey','other'),card.replace('mp.weixin.qq.com','wrong.test'),
                    card.replace('贴图无需开启群发通知','已发表'),card.replace('00:00','24:00')]:
            self.assertIsNone(self.read(bad,**args))
        for change in [dict(account='其他账号'),dict(lookupToday=False),dict(scheduledAt='2026-06-03T00:01'),dict(contentType='video')]:
            self.assertIsNone(self.read(card,**dict(args,**change)))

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


if __name__ == '__main__':
    unittest.main()
