"""Candidate full export mounted in the existing personal UI. Local responses only."""
import json,hashlib,shutil,subprocess
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

raw=subprocess.check_output(['node','--input-type=module','-e',
    'import {standard} from "./test/drive-fixture.mjs";process.stdout.write(standard)'])
digest=hashlib.sha256(raw).hexdigest()
fake=b'{"fixture":"browser-only"}'
state={}
def route(r):
    path=r.request.url.removeprefix('https://ledger.example.invalid')
    if path=='/api/personal':
        r.fulfill(json={'packet':json.loads(raw),'digest':digest})
    elif path=='/api/personal/archive':
        assert r.request.method=='POST' and not r.request.post_data
        assert r.request.headers['x-archive-confirm']=='download'
        state['calls']+=1
        r.fulfill(body=fake,headers={'content-type':'application/octet-stream',
            'x-archive-sha256':hashlib.sha256(fake).hexdigest() if state['ok'] else 'mismatch'})
    elif path=='/personal.js':
        js=Path('public/personal.js').read_text()
        js="import {backupPanel} from './backup-panel.mjs'\n"+js.replace(
            "element(card,'h2','Import and recovery')",
            "backupPanel({element,control,card,health:'reconnect',lock})")
        r.fulfill(body=js,content_type='text/javascript')
    elif path in ['/','/backup-panel.mjs','/snapshot.mjs','/style.css','/seal.svg']:
        f={'/':'public/personal.html','/backup-panel.mjs':'tools/backup-panel.mjs',
           '/snapshot.mjs':'src/snapshot.mjs'}.get(path,'public'+path)
        r.fulfill(path=Path(f),content_type='text/javascript' if path.endswith('js') else None)
    else:
        r.abort()
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which('chromium'))
    for width in [320,390,749,827]:
        page=browser.new_page(viewport={'width':width,'height':840},has_touch=True)
        page.set_default_timeout(5000)
        page.route('**/*',route)
        state.update(ok=False,calls=0)
        for ok in [False,True]:
            state['ok']=ok
            page.goto('https://ledger.example.invalid/')
            page.get_by_role('button',name='Backup',exact=True).click()
            expect(page.get_by_text('Backup paused.',exact=False)).to_be_visible()
            expect(page.get_by_role('button',name='Download backup',exact=True)).to_be_visible()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            action=page.get_by_role('button',name='Download database history')
            if not ok:
                action.click()
                expect(page.locator('#status')).to_contain_text('unavailable')
            else:
                with page.expect_download() as job:
                    action.click()
                assert job.value.suggested_filename.endswith('.afdb')
                assert job.value.path().read_bytes()==fake
                job.value.delete()
        assert state['calls']==2
        page.close()
    browser.close()
print('PASS candidate recovery panel in the personal bookmark, corrupt file blocked, manual fallback at four widths')
