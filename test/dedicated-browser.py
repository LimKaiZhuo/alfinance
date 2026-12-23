"""Mount the candidate panel in the personal page locally. All URLs intercepted."""
from pathlib import Path
import hashlib,json,shutil,subprocess
from playwright.sync_api import sync_playwright,expect

raw=subprocess.check_output(['node','--input-type=module','-e',
    'import {standard} from "./test/drive-fixture.mjs";process.stdout.write(standard)'])
digest=hashlib.sha256(raw).hexdigest()
packet=json.loads(raw)
state={}
mount="""
  const {drivePanel}=await import('/drive-panel.mjs')
  const {enabled,approved}=await api('/drive')
  drivePanel({main,element,control,lock,ready:enabled,operation:'import',
    action:()=>api('/drive/import',approved,'{}'),finish:()=>start(approved)})
"""
def route(r):
    req=r.request
    path=req.url.removeprefix('https://ledger.example.invalid')
    if path=='/api/personal':
        if state.get('denied'):
            r.fulfill(status=403)
        else:
            r.fulfill(json={'ready':True,'packet':packet if state.get('saved') else None,'digest':digest})
    elif path=='/api/personal/drive':
        r.fulfill(json={'enabled':state.get('enabled',False),'approved':digest})
    elif path=='/api/personal/drive/import':
        assert req.method=='POST' and req.post_data=='{}' and req.headers['x-snapshot-digest']==digest
        state['calls']+=1
        if state.get('expired'):
            r.fulfill(json={'status':'reconnect'})
        elif state.get('failed'):
            r.fulfill(status=403,body='private error')
        else:
            state['saved']=True
            r.fulfill(json={'status':'imported'})
    elif path=='/personal.js':
        js=Path('public/personal.js').read_text().replace('  selecting=true\n  status.textContent=',mount+'  status.textContent=')
        if state.get('image'):
            js=js.replace("operation:'import'", "operation:'evidence'").replace(
                "action:()=>api('/drive/import',approved,'{}'),finish:()=>start(approved)",
                "action:async()=>({status:'linked'}),finish:()=>lock('Image linked')")
        r.fulfill(body=js,content_type='text/javascript')
    elif path in ['/','/drive-panel.mjs','/snapshot.mjs','/style.css','/seal.svg']:
        f={'/':'public/personal.html','/drive-panel.mjs':'tools/drive-panel.mjs',
           '/snapshot.mjs':'src/snapshot.mjs'}.get(path,'public'+path)
        r.fulfill(path=Path(f),content_type='text/javascript' if path.endswith('js') else None)
    else:
        r.abort()

with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which('chromium'))
    for width in [320,390,749,827]:
        page=browser.new_page(viewport={'width':width,'height':840},has_touch=True)
        page.set_default_timeout(4000)
        page.route('**/*',route)
        button=page.get_by_role('button',name='Import approved snapshot')
        state={'calls':0,'denied':True}
        page.goto('https://ledger.example.invalid/')
        expect(page.locator('#status')).to_contain_text('locked')
        expect(button).to_have_count(0)
        state['denied']=False
        page.reload()
        expect(page.get_by_text('Drive is disconnected.',exact=False)).to_be_visible()
        expect(button).to_have_count(0)
        expect(page.get_by_label('Choose prepared snapshot')).to_be_visible()
        state.update(enabled=True,expired=True)
        page.reload()
        page.get_by_role('checkbox').check()
        button.click()
        expect(page.locator('#status')).to_contain_text('reconnect only the dedicated account')
        expect(button).to_have_count(0)
        page.get_by_role('button',name='Reload ledger').click()
        expect(button).to_be_disabled()
        expect(page.get_by_label('Choose prepared snapshot')).to_be_visible()
        assert state['calls']==1
        state['expired']=False
        for failed in [True,False]:
            state.update(enabled=True,failed=failed)
            page.reload()
            expect(button).to_be_disabled()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.get_by_role('checkbox').check()
            expect(button).to_be_enabled()
            button.evaluate('(b)=>{b.click();b.click()}')
            expect(page.locator('#status')).to_contain_text('unconfirmed' if failed else 'Verified snapshot')
            assert 'private error' not in page.locator('body').inner_text()
        page.reload()
        expect(page.locator('#status')).to_contain_text('Verified snapshot')
        expect(button).to_have_count(0)
        assert state['calls']==3
        state.update(saved=False,image=True)
        page.reload()
        save=page.get_by_role('button',name='Save and link image')
        expect(save).to_be_disabled()
        page.get_by_role('checkbox').check()
        save.click()
        expect(page.locator('#status')).to_have_text('Image linked')
        assert state['calls']==3
        page.close()
    browser.close()
print('PASS owner-only panel, manual picker, disconnected, reconnect, failed, duplicate click, fresh ledger at four widths')
