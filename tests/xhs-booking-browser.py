"""Offline panel integration. Serve extension modules from memory and intercept every request."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

ext = Path(__file__).resolve().parents[1] / 'chrome-extension'
init = '''
const task = {origin:'https://panel.invalid',workId:'sample',platform:'xhs',tabId:7,windowId:1,startedAt:Date.now(),materialKey:'original'}
const draft = {work:{id:'sample',title:'作品'},platform:{id:'xhs',name:'小红书',upload:'https://editor.invalid/start'},
    channel:{account:'合成账号',status:'prepared'},materials:{title:'合成标题'},assets:[],watchEnabled:false,materialKey:'original'}
const result = {status:'booked',scheduledAt:'2099-12-01T10:00',submittedAt:'',url:'',account:'合成账号',platformWorkId:'0123456789abcdef01234567'}
window.calls = []
window.mode = 'conflict'
window.fetch = async (url, opts) => {
  const {pathname,searchParams} = new URL(url)
  const query = Object.fromEntries(searchParams)
  if (pathname === '/api/accounts') return Response.json({accounts:[{platform:'xhs',account:result.account}]})
  if (pathname === '/api/publish' && !query.method) return Response.json(draft)
  calls.push([pathname,opts.body ? JSON.parse(opts.body) : query])
  if (opts.body) return Response.json({status:'booked'})
  if (mode === 'conflict') return Response.json({error:'活动任务'},{status:409})
  return Response.json({...draft,method:'manual',channelId:'xhs',contentType:'video',scheduledAt:result.scheduledAt,
    sourceMaterialKey:mode === 'changed' ? 'other' : 'original',materialKey:'bound'})
}
window.setInterval = fn => { window.poll = fn }
Object.assign(window.chrome, {
  storage:{local:{get:async()=>({})},session:{get:async()=>({'publish:1':task})},onChanged:{addListener(){}}},
  windows:{getCurrent:async()=>({id:1})},permissions:{contains:async()=>true,request:async()=>true},
  tabs:{query:async()=>[{id:7,url:'https://editor.invalid/new/note-manager'}]},
  scripting:{executeScript:async ({func})=>{
    if (func.name !== 'readPlatformResult') throw Error('Unexpected editor operation')
    return [{result}]
  }}
})
'''

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel=os.getenv('CHROME_CHANNEL', 'chrome'))
    ctx = browser.new_context(offline=True, service_workers='block')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    def route(request):
        url = urlsplit(request.request.url)
        if url.hostname == 'panel.invalid' and url.path == '/icons/icon-128.png':
            return request.fulfill(path=ext / 'icons/icon-128.png', content_type='image/png')
        file = ext / Path(url.path).name
        if url.hostname == 'panel.invalid' and file.is_file():
            return request.fulfill(path=file, content_type={'.html':'text/html;charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css'}[file.suffix])
        errors.append(request.request.url)
        request.abort()
    ctx.route('**/*', route)
    page.add_init_script(init)
    page.goto('https://panel.invalid/panel.html')
    save = page.locator('#receipt button[type=submit]')
    expect(save).to_be_enabled()
    page.evaluate('poll()')
    at = page.locator('[name=scheduledAt]')
    expect(at).to_be_visible()
    expect(at).to_have_value('2099-12-01T10:00')
    expect(page.locator('[name=submittedAt]')).to_be_hidden()
    expect(page.locator('[name=url]')).to_be_hidden()
    assert page.evaluate('calls') == []
    note = page.locator('[name=reportedWorkId]')
    note.fill('a'*24)
    page.locator('#read-result').click()
    expect(page.locator('#read-feedback')).to_contain_text('保留手填内容')
    expect(note).to_have_value('a'*24)
    save.click()
    expect(page.locator('#receipt-feedback')).to_contain_text('不一致')
    assert page.evaluate('calls') == []
    note.fill('0123456789abcdef01234567')
    for mode, message in [('conflict','活动任务'), ('changed','已变化')]:
        page.evaluate('value => window.mode = value', mode)
        save.click()
        expect(page.locator('#receipt-feedback')).to_contain_text(message)
        expect(at).to_have_value('2099-12-01T10:00')
    page.evaluate("window.mode = 'ok'")
    save.click()
    expect(page.locator('#status')).to_have_text('已预约（手动登记）')
    query = dict(workId='sample', platform='xhs', method='manual', scheduledAt='2099-12-01T10:00', materialKey='original')
    body = dict(workId='sample', platform='xhs', status='booked', scheduledAt=query['scheduledAt'], materialKey='bound',
                contentType='video', account='合成账号', reportedWorkId='0123456789abcdef01234567')
    assert page.evaluate('calls') == [['/api/publish',query]]*3 + [['/api/publish-manual',body]]
    assert not errors, errors
    browser.close()
    print('PASS: offline panel prefill, edits preserved, conflicts blocked, one explicit manual save')
