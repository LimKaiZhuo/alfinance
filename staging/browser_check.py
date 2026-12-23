"""Local-only staging smoke test with generated ledger entries and real browser requests."""
import shutil,threading,tempfile
from pathlib import Path
from app import server,connect,encode,write,state,ROOT
from finance import evidence,reconcile
from test_finance import FinanceTests,doc
from playwright.sync_api import sync_playwright,expect

def run():
    ready=threading.Event()
    with tempfile.TemporaryDirectory() as scratch:
        holders=[]
        def serve():
            t=FinanceTests()
            db,k=connect(scratch);t.db=db;t.key=k
            with write(db):
                t.add('fee',-2000,desc='Service fee',tags=['fee'],ref='REFERENCE1')
                t.add('waiver',500,desc='Credit',tags=['fee','refund'],ref='REFERENCE1')
                db.execute("""update sources set details=replace(details,'"account":"waiver"','"account":"fee"') where id='waiver'""")
                t.add('food',-7500)
                evidence(db,k,doc('receipt','receipt',7500,merchant='Sample Cafe',items=[dict(category='Dining',amount=6750),dict(category='Unknown',amount=750)]))
                reconcile(db)
            with server(db,k) as srv:
                holders.extend([srv,encode(state(db))]);ready.set();srv.serve_forever()
            db.close()
        thread=threading.Thread(target=serve,daemon=True);thread.start();assert ready.wait(5)
        srv,view=holders
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch(executable_path=shutil.which('chromium'))
                p=browser.new_page();p.set_default_timeout(4500)
                errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
                p.goto('http://'+srv.host+'/#'+srv.auth.decode().split()[1])
                expect(p.locator('.hero .number')).to_contain_text('82.50')
                expect(p.locator('.hero')).to_contain_text('20.00')
                expect(p.locator('.hero')).to_contain_text('5.00')
                assert '#' not in p.url
                for w in (320,390,1280):
                    p.set_viewport_size({'width':w,'height':830})
                    for t in ('Home','Holdings','Review'):
                        p.locator('nav').get_by_text(t,exact=True).click()
                        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),(t,w)
                p.get_by_text('Skip',exact=True).first.click()
                p.get_by_text('Show skipped').click()
                p.get_by_text('Expected',exact=True).first.click()
                expect(p.get_by_text('Undo / redo last',exact=True).first).to_be_attached()
                p.locator('input[accept=".json"]').set_input_files(dict(name='test.json',mimeType='application/json',buffer=b'[{"total":1,"total":2}]'))
                expect(p.locator('#notice')).to_contain_text('Unable')
                p.goto('about:blank');p.set_content((ROOT/'dashboard.html').read_text())
                p.locator('input').set_input_files(dict(name='view.afstage',mimeType='application/json',buffer=view.encode()))
                expect(p.locator('.hero .number')).to_contain_text('82.50')
                assert not errors,errors
                browser.close()
        finally:srv.shutdown();thread.join()
    print('Three views passed at 320, 390 and 1280 px. Offline viewer passed.')
if __name__=='__main__':run()
