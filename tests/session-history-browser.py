"""Exercise the full history lifecycle against a disposable desk only."""
import os, sqlite3, uuid, json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

base = os.environ['DESK_TEST_URL']
assert base == 'http://127.0.0.1:8798'
path = Path(os.environ['DESK_TEST_DB']).resolve(strict=True)
assert path.name.startswith('preview-') and path.is_relative_to(Path(os.environ['TEMP']).resolve())
control = json.loads((Path(os.environ['LOCALAPPDATA'])/'creator-desk/desk-8798.control.json').read_text(encoding='utf-8-sig'))
assert Path(control['database']).resolve() == path
id = 'task-'+uuid.uuid4().hex
stamp = '2026-12-10 09:00:00'
value = json.dumps({'autoStart': True, 'receipt': {'status':'published','account':'隔离测试','submittedAt':stamp}})
with sqlite3.connect(path) as db:
    db.execute('INSERT INTO works VALUES(?,?,?)',(id,id,'测试'))
    db.execute('INSERT INTO agent_tasks VALUES(?,?,?,?,?,?,?,?,?)',(id,id,'douyin','prepare','done','',value,stamp,stamp))
    failed='task-'+uuid.uuid4().hex
    db.execute('INSERT INTO works VALUES(?,?,?)',(failed,failed,'测试'))
    db.execute('INSERT INTO agent_tasks VALUES(?,?,?,?,?,?,?,?,?)',(failed,failed,'youtube','prepare','failed','','{}',stamp,stamp))
with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='chrome')
    page = browser.new_page(service_workers='block', viewport={'width':1450,'height':920})
    page.set_default_timeout(6000)
    errors = []
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.goto(base+'/#agent')
    row = page.locator(f'[data-agent-session="{id}"]')
    expect(page.locator('.sp-tidy')).to_be_visible()
    expect(row).to_have_count(0)
    page.locator('.sp-tidy button').first.click()
    expect(row).to_be_visible()
    page.locator('.sp-tidy').get_by_text('多选').click()
    page.locator('.sp-pick').filter(has_text=id).locator('input').check()
    page.locator('.sp-tidy').get_by_text('恢复').click()
    expect(row).to_have_count(0)
    page.locator('.sp-tidy button').first.click()
    row.click(button='right')
    page.get_by_role('menuitem',name='归档',exact=True).click()
    expect(row).to_have_count(0)
    page.reload()
    page.get_by_role('combobox',name='任务状态').click()
    page.get_by_role('option',name='已归档').click()
    row.press('Shift+F10')
    page.get_by_role('menuitem',name='取消归档').click()
    expect(row).to_have_count(0)
    page.reload()
    row.locator('..').get_by_role('button',name='会话操作').click()
    page.get_by_role('menuitem',name='删除').click()
    page.get_by_role('dialog').get_by_role('button',name='取消',exact=True).click()
    expect(row).to_be_visible()
    row.click(button='right')
    page.get_by_role('menuitem',name='删除').click()
    page.get_by_role('button',name='确认删除').click()
    expect(row).to_have_count(0)
    page.reload()
    expect(page.get_by_role('combobox',name='任务状态')).to_be_visible()
    expect(row).to_have_count(0)
    page.get_by_role('button',name='保留期限',exact=True).click()
    page.get_by_role('combobox',name='归档会话保留期限').click()
    page.get_by_role('option',name='30 天').click()
    page.get_by_role('button',name='保存并清理').click()
    expect(page.locator('#sp-clean')).to_have_count(0)
    failed_row=page.locator(f'[data-agent-session="{failed}"]')
    failed_row.click()
    page.get_by_role('button',name='任务详情',exact=True).click()
    page.get_by_role('button',name='忽略此任务').click()
    page.locator('#failure-action').get_by_text('取消',exact=True).click()
    page.get_by_role('button',name='标记已处理',exact=True).click()
    page.locator('#failure-action').get_by_text('确认标记已处理',exact=True).click()
    expect(failed_row).to_have_count(0)
    page.reload()
    page.locator('.sp-tidy button').first.click()
    expect(failed_row).to_contain_text('已处理')
    messages=page.request.get(base+'/api/messages').json()['groups']
    item=next(item for item in messages if item['id']=='publish:'+failed)
    assert not item['pending'] and not item['unread']
    assert not errors,errors
    browser.close()
with sqlite3.connect(path) as db:
    assert db.execute('SELECT status,result_json FROM agent_tasks WHERE id=?',(failed,)).fetchone()==('failed','{}')
    assert db.execute('SELECT status,result_json FROM agent_tasks WHERE id=?',(id,)).fetchone()==('done',value)
    assert db.execute('SELECT state FROM agent_session_history WHERE id=?',(id,)).fetchone()==('deleted',)
print('PASS: archive, reload, keyboard restore, cancel, delete, receipt retained')
