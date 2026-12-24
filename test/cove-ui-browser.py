"""Headless synthetic UI contract checks. Run with python3 test/cove-ui-browser.py."""
from pathlib import Path
from shutil import which
from playwright.sync_api import sync_playwright, expect

base = Path(__file__).resolve().parents[1] / 'public' / 'cove'
origin = 'https://cove.invalid/'
script = """
import {mountShell} from '/shell/index.js'
const entry = {bank:'Bank A',date:'2026-03-19',currency:'SGD',revision:3,amountMinor:-1250,
  category:'Split',evidence:['receipt'],flags:['Check receipt'],label:'<em>Store</em>',sourceRefs:['source-a']}
const rows = Array.from({length:26},(_,i)=>({...entry,id:'test-'+i,label:i?'Shop '+i:entry.label}))
rows.push({...entry,id:'credit',label:'Refund',amountMinor:800,reason:'Matched postings',evidence:[],flags:[]},
  {...entry,id:'previous',date:'2026-02-02',label:'Older'}, {...entry,id:'other',currency:'EUR'})
window.model = {revision:3, ledger:{rows,categories:['Dining','Other']},reconciliation:{unmatched:[{type:'Invoice'}]},
  coverage:{gaps:[{bank:'Bank A',reason:'Check statement'}]},
  portfolio:{brokers:[{broker:'Test broker',currency:'SGD',nav:'42.90',cash:'0.90',date:'2026-03-31',
    positions:[{instrument:'ABC',units:'4',value:'42.00'}]}],missingStatements:['Broker B'],
    history:[{date:'2026-01-01',currency:'SGD',gainMinor:0,valueMinor:400},
      {date:'2026-03-25',currency:'SGD',gainMinor:-300,valueMinor:900},
      {date:'2026-03-31',currency:'SGD',gainMinor:100,valueMinor:1600}]}}
window.actions=[]
window.shell=mountShell(document.getElementById('app'),{state:model,
  dispatch:action=>actions.push(action),subscribe:fn=>{window.notify=fn;return ()=>window.off=true},
  mountReports:node=>{node.textContent='Reports mounted';return ()=>window.unmounted=true},
  mountLab:node=>node.textContent='Lab mounted'})
"""
def route(request):
    url = request.request.url
    assert url.startswith(origin), url
    if url == origin:
        request.fulfill(content_type='text/html', body='<meta charset="utf-8"><div id="app"></div>'
                        '<script type="module">'+script+'</script>')
    else:
        path = (base / url[len(origin):]).resolve()
        assert path.is_relative_to(base) and path.is_file(), path
        request.fulfill(path=path)

def journey(page, width):
    errors = []
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.set_default_timeout(2200)
    page.route('**/*',route)
    page.goto(origin)
    def fit():
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    def nav(title):
        page.get_by_role('navigation').get_by_text(title,exact=True).click()
        fit()
    def press(text):
        page.get_by_role('button',name=text,exact=True).click()
    dialog = page.get_by_role('dialog')
    fit()
    page.get_by_text('Coverage gaps',exact=True).click()
    expect(page.get_by_text('Bank A · Check statement')).to_be_in_viewport()
    nav('Home')
    page.get_by_text('Statement exceptions').click()
    expect(dialog).to_be_visible()
    page.keyboard.press('Escape')
    nav('Money')
    expect(page.locator('.cv-amount')).to_contain_text('325.00')
    if width in (320,850):
        assert page.locator('.cv-flow path').first.evaluate('e=>getComputedStyle(e).animationName') == 'none'
    page.locator('.cv-key button').first.focus()
    page.keyboard.press('Enter')
    expect(dialog).to_be_visible()
    dialog.get_by_text('<em>Store</em>').click()
    expect(dialog.locator('em')).to_have_count(0)
    expect(dialog).to_contain_text('source-a')
    save = dialog.get_by_role('button',name='Save category')
    expect(save).to_be_disabled()
    dialog.get_by_label('Category').select_option('Other')
    save.click()
    assert page.evaluate('actions') == [dict(action='categorise',rid='test-0',revision=3,category='Other',remember=False)]
    expect(dialog).not_to_be_visible()
    press('In')
    expect(page.locator('.cv-key')).to_contain_text('Matched postings')
    page.get_by_label('Currency',exact=True).select_option('EUR')
    expect(page.locator('.cv-amount')).to_contain_text('EUR')
    page.get_by_label('Statement month').select_option('2026-02')
    expect(page.locator('.cv-entries')).to_contain_text('Older')
    nav('Invest')
    page.get_by_text('Test broker').click()
    expect(dialog).to_contain_text('SGD 42.90')
    press('Close')
    for period in ['1M','3M','6M','1Y','5Y','YTD','1W']:
        press(period)
        fit()
    plot = page.get_by_role('slider')
    plot.focus()
    page.keyboard.press('Home')
    expect(plot).to_have_attribute('aria-valuenow','1')
    page.keyboard.press('ArrowRight')
    expect(plot).to_have_attribute('aria-valuenow','2')
    plot.tap(position=dict(x=2,y=60))
    expect(plot).to_have_attribute('aria-valuenow','1')
    press('Value')
    expect(page.locator('.cv-amount')).to_contain_text('16.00')
    nav('Reports')
    expect(page.locator('.cv-main')).to_have_text('Reports mounted')
    nav('Lab')
    assert page.evaluate('window.unmounted')
    expect(page.locator('.cv-main')).to_have_text('Lab mounted')
    nav('Home')
    page.get_by_text('Statement exceptions').click()
    page.evaluate('''() => {
      const {rows}=model.ledger
      const ledger={ownerId:'demo',revision:4,rows}
      const matched=rows.map(r=>({...r,ownerId:'demo',role:'purchase',spendMinor:400,
        outstandingMinor:850,evidence:[{role:'primary',type:'tabby',sourceRef:'source-b',revision:2},
          {role:'supporting',type:'receipt'}]}))
      notify({...model,ledger,reconciliation:{...ledger,rows:matched}})
    }''')
    expect(dialog).not_to_be_visible()
    expect(page.locator('.cv-key')).to_contain_text('tabby')
    page.locator('.cv-entries button').first.click()
    expect(dialog).to_contain_text('source-b')
    expect(dialog).to_contain_text('supporting')
    expect(dialog).to_contain_text('SGD 4.00')
    expect(dialog).to_contain_text('SGD 8.50')
    page.evaluate('''notify({ledger:{ownerId:'demo',rows:model.ledger.rows},
      portfolio:{ownerId:'other',brokers:model.portfolio.brokers}})''')
    expect(page.get_by_role('status')).to_contain_text('Owner mismatch')
    nav('Invest')
    expect(page.locator('body')).not_to_contain_text('Test broker')
    page.evaluate('notify(null)')
    expect(dialog).not_to_be_visible()
    expect(page.locator('body')).not_to_contain_text('Store')
    assert page.evaluate('shell.destroy();window.off')
    assert not errors,errors

if __name__ == '__main__':
    with sync_playwright() as driver:
        browser = driver.chromium.launch(executable_path=which('chromium'))
        for width in [320,360,390,768,850,1280]:
            page = browser.new_page(viewport=dict(width=width,height=740),has_touch=True,
                                    reduced_motion='reduce' if width in [320,850] else 'no-preference')
            journey(page,width)
            page.close()
            print('PASS',width)
        browser.close()
