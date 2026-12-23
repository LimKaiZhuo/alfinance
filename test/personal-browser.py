"""Exercise the actual personal UI with fictional, in-process responses only."""
from pathlib import Path
import json
import shutil
import subprocess
from playwright.sync_api import sync_playwright, expect

sample = subprocess.check_output(['node', '--input-type=module', '-e',
    'import {roundedPacket} from "./test/synthetic-packet.mjs"; process.stdout.write(JSON.stringify(roundedPacket()))'])
calls = []
stored = {}
files = {'/':'public/personal.html','/personal.html':'public/personal.html','/personal.js':'public/personal.js',
         '/snapshot.mjs':'src/snapshot.mjs','/seal.svg':'public/seal.svg','/style.css':'public/style.css'}
def route(r):
    req = r.request
    path = req.url.split('pilot.example.invalid')[-1]
    if path in files:
        typ = 'text/javascript' if path.endswith('js') else None
        r.fulfill(path=Path(files[path]),content_type=typ)
        return
    calls.append((path,req.post_data))
    if path == '/api/personal':
        r.fulfill(json=stored or {'ready':True,'packet':None})
    elif path == '/api/personal/check':
        r.fulfill(json={'approved':True})
    elif path == '/api/personal/import':
        stored.update(packet=json.loads(req.post_data),digest=req.headers['x-snapshot-digest'])
        r.fulfill(json={'duplicate':False})
    elif path == '/api/personal/undo':
        stored.clear()
        r.fulfill(json={'undone':True})
    else:
        r.abort()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which('chromium'))
    page=browser.new_page(viewport={'width':360,'height':800},has_touch=True)
    page.set_default_timeout(3500)
    page.route('**/*',route)
    page.goto('https://pilot.example.invalid/')
    picker=page.locator('input')
    expect(picker).to_be_visible()
    assert picker.bounding_box()['height']>=44
    page.evaluate("""() => {
      const input=document.querySelector('input')
      Object.defineProperty(document,'hidden',{value:true,configurable:true})
      document.dispatchEvent(new Event('visibilitychange'))
      if(!input.isConnected) throw Error('Picker disconnected')
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
    }""")
    assert len(calls)==1
    def choose(data):
        picker.set_input_files({'name':'private.afjson','mimeType':'application/json','buffer':data})
    choose(sample[:-1]+b',"memo":"synthetic"}')
    expect(page.get_by_role('status')).to_contain_text('rejected')
    assert len(calls)==1
    page.reload()
    choose(sample)
    expect(page.get_by_role('status')).to_contain_text('Local preview')
    assert calls[-1]==('/api/personal/check',None)
    page.get_by_role('button',name='Import verified snapshot').click()
    expect(page.get_by_role('status')).to_contain_text('Verified snapshot')
    assert [b for _,b in calls if b]==[sample.decode()]
    page.close()
    page=browser.new_page(viewport={'width':360,'height':800},has_touch=True)
    page.set_default_timeout(3500)
    page.route('**/*',route)
    page.goto('https://pilot.example.invalid/')
    expect(page.get_by_role('status')).to_contain_text('Verified snapshot · As of 2026-01-03')
    for label in ['Statement coverage · 2026-01-01 to 2026-01-03','Published holdings as of 2026-01-02',
                  "Tiger unavailable · No finalized release in this snapshot."]:
        expect(page.get_by_text(label,exact=True)).to_be_visible()
    page.get_by_text('2 entries',exact=True).click()
    for label in ['Other · R01 · 11111111','Unclassified · R02 · 22222222']:
        expect(page.get_by_text(label)).to_be_visible()
    for width in (360,800,1280):
        page.set_viewport_size({'width':width,'height':860})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    def click(name):
        page.get_by_role('button',name=name,exact=True).click()
    click('Ledger')
    page.get_by_label('Category').select_option('Other')
    expect(page.locator('.record')).to_have_count(1)
    page.get_by_label('Review code').select_option('R02')
    expect(page.get_by_text('No entries match these filters.')).to_be_visible()
    click('Review')
    page.locator('.record summary').nth(1).click()
    click('Mark checked')
    expect(page.get_by_text('2 entries · 1 checked this session')).to_be_visible()
    expect(page.locator('.record summary').nth(0)).not_to_contain_text('✓')
    expect(page.locator('.record summary').nth(1)).to_contain_text('✓')
    click('Undo check')
    expect(page.get_by_text('2 entries · 0 checked this session')).to_be_visible()
    click('Holdings')
    for label in ['SGD balances','1 USD = 1.35 SGD · 2026-01-02','NAV · SGD']:
        expect(page.get_by_text(label,exact=True)).to_be_visible()
    expect(page.locator('section > .spread').filter(has=page.get_by_text('NAV · SGD',exact=True))).to_contain_text('8.75')
    assert page.get_by_text('USD balances',exact=True).count()==1
    page.get_by_text('Source rounding · SGD',exact=True).click()
    for label in ['8.75135','0.00135']:
        expect(page.get_by_text(label,exact=True)).to_be_visible()
    expect(page.locator('section')).to_have_count(1)
    for width in (320,380,749,827,1280):
        page.set_viewport_size({'width':width,'height':860})
        for section in ['Ledger','Review','Holdings','Backup','Home']:
            click(section)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width,section)
    click('Backup')
    before=len(calls)
    with page.expect_download() as download:
        click('Download backup')
    assert download.value.suggested_filename.startswith('Alfinance-')
    assert download.value.suggested_filename.endswith('.afjson')
    assert download.value.path().read_bytes()==sample
    assert calls[before:]==[('/api/personal',None)]
    expect(page.get_by_text('Download requested.',exact=False)).to_be_visible()
    saved=stored.copy()
    stored.clear()
    click('Download backup')
    expect(page.get_by_role('status')).to_contain_text('Backup unavailable')
    stored.update(saved)
    click('Reload ledger')
    expect(page.get_by_role('status')).to_contain_text('Verified snapshot')
    for data, result in [(sample,'Restored copy matches'),(sample+b' ','Copy unavailable')]:
        click('Backup')
        before=len(calls)
        click('Check restored copy')
        page.get_by_label('Restored copy').set_input_files(
            {'name':'restored.afjson','mimeType':'application/json','buffer':data})
        expect(page.get_by_role('status')).to_contain_text(result)
        assert before==len(calls)
        click('Reload ledger')
        expect(page.get_by_role('status')).to_contain_text('Verified snapshot')
    click('Backup')
    page.get_by_role('button',name='Review rollback').click()
    page.get_by_role('button',name='Confirm rollback').click()
    expect(page.locator('input')).to_be_visible()
    assert not stored
    stored.update(ready=False,packet=None)
    page.reload()
    expect(page.get_by_role('status')).to_contain_text('No approved snapshot')
    assert page.locator('section').count()==0
    browser.close()
    print('PASS picker, no transmission of rejected file, preflight, approval, import, reload, widths, rollback')
