"""Run after npm test. Local synthetic browser only. No Drive or Site requests."""
from pathlib import Path
import json, shutil, subprocess, hashlib
from playwright.sync_api import sync_playwright,expect

sample=subprocess.check_output(['node','--input-type=module','-e',
    'import {roundedPacket} from "./test/synthetic-packet.mjs"; process.stdout.write(JSON.stringify(roundedPacket()))'])
packet=json.loads(sample)
digest=hashlib.sha256(sample).hexdigest()
received=[]
links=[]
def route(r):
    path=r.request.url.split('ledger.example.invalid')[-1]
    if path=='/api/personal':
        r.fulfill(json={'packet':packet,'digest':digest,'manualEvidence':True})
    elif path=='/api/personal/evidence':
        if r.request.method=='POST':
            received.append(r.request.post_data_json)
            if len(received)==1:
                r.fulfill(status=503,body='')
            else:
                links[:]=received[-1:]
                r.fulfill(json={'duplicate':len(received)>2})
        else:
            r.fulfill(json={'links':links})
    elif path in ['/','/personal.js','/evidence.js','/snapshot.mjs','/style.css','/seal.svg']:
        f='public/personal.html' if path=='/' else ('src' if path=='/snapshot.mjs' else 'public')+path
        r.fulfill(path=Path(f),content_type='text/javascript' if path.endswith('js') else None)
    else:
        r.abort()

with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=shutil.which('chromium'))
    page=browser.new_page(viewport={'width':320,'height':840},has_touch=True)
    page.set_default_timeout(4500)
    page.route('**/*',route)
    def click(name):
        page.get_by_role('button',name=name,exact=True).click()
    def enter():
        page.goto('https://ledger.example.invalid/')
        click('Ledger')
        page.locator('.record summary').nth(1).click()
        click('Attachments')
    def pick(data,mime='image/png'):
        enter()
        with page.expect_file_chooser() as fc:
            click('Choose image')
        fc.value.set_files({'name':'secret-name.png','mimeType':mime,'buffer':data})
    enter()
    def synthetic(mime):
        return bytes(page.evaluate("""async mime=>{
          const c=document.createElement('canvas')
          c.width=c.height=80
          c.getContext('2d').fillRect(0,0,60,60)
          const b=await new Promise(r=>c.toBlob(r,mime))
          return [...new Uint8Array(await b.arrayBuffer())]
        }""",mime))
    png=synthetic('image/png')
    jpg=synthetic('image/jpeg')
    for data,typ in [(png,'image/svg+xml'),(b'abc','image/png'),(png+b'X'*8388608,'image/png')]:
        pick(data,typ)
        expect(page.get_by_role('status')).to_contain_text('No image was sent')
    pick(jpg+b'private'+jpg,'image/jpeg')
    with page.expect_download() as download:
        click('Download named copy')
    clean=download.value.path().read_bytes()
    assert b'private' not in clean and hashlib.sha256(clean).hexdigest() in download.value.suggested_filename
    for result in ('Link unconfirmed','Link recorded','Already linked'):
        pick(png)
        expect(page.locator('canvas')).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.get_by_label('Restricted Drive file link').fill('https://evil.invalid/file/d/'+'F'*32+'/view')
        page.get_by_role('checkbox').check()
        before=len(received)
        click('Record private link')
        assert len(received)==before
        page.get_by_label('Restricted Drive file link').fill('https://drive.google.com/file/d/'+'F'*32+'/view?usp=sharing')
        page.get_by_role('checkbox').check()
        click('Record private link')
        expect(page.get_by_role('status')).to_contain_text(result)
    assert received[0]==received[1]==received[2]
    assert set(received[0])=={'date','kind','hash','file','row','extension','snapshot'}
    assert received[0]['row']==packet['rows'][1]['id'] and received[0]['file']=='F'*32
    enter()
    expect(page.get_by_text('Open in Drive',exact=False)).to_have_count(1)
    browser.close()
    print('PASS local image preview, clean download, invalid inputs, uncertain save, retry and link-only metadata')
