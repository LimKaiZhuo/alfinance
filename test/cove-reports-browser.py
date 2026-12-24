"""Offline Chromium journeys. Only serve modules in the two assigned folders."""
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent / 'public'
HTML = """<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<main></main><script type="module">
import { mountReports } from '/cove/reports/index.js'
import { mountLab } from '/cove/lab/index.js'
import { planRefresh } from '/cove/reports/model.js'
const row = { id: 'food', amountMinor:-1234, date: '2024-04-20', spendMinor: 1234, currency: 'SGD',
  category: 'Food', merchant: '<img src=x onerror=alert(1)>' }
const old = { ownerId: 'test', currency: 'SGD', sourceRevision: 1, revision: 1, asOf: '2024-03-31',
  ledger: [{...row, id:'past', date:'2024-03-10', spendMinor:321}],
  portfolio: { history: [] },
  coverage:{finance:{currency:'SGD', start:'2010-01-01',end:'2024-04-30',complete:true}} }
const state = { ...old, revision: 2, sourceRevision:2, asOf:'2024-04-30',
  ledger:[row,...old.ledger], reportSources:[old], reports:[...planRefresh(old)], experiments:[],
  portfolio:{history:[{date:'2024-04-12',id:'p',currency:'SGD',valueMinor:123456,gainMinor:-500}]}}
state.coverage.shopee = {...state.coverage.finance}
state.reconciliation={shopee:[{ownerId:'test',transactionId:'food',role:'purchase',orderId:'order-1',
  status:'verified',sourceRefs:['source-a'],items:[{category:'Pantry',amountMinor:1234,sourceRefs:['item-a']}]}]}
state.reports.push(...planRefresh(state))
const subscribers = new Set()
window.actions = []
window.context = {state, subscribe(fn){subscribers.add(fn);return ()=>subscribers.delete(fn)},
 async dispatch(action){
   actions.push(action)
   if(window.defer) await new Promise(resolve=>window.finish=resolve)
   if(window.rejectSave) return false
   if(action.type==='reports/save') state.reports.push(action.report)
   else if(action.type==='experiments/save') state.experiments.push(action.experiment)
   else throw new Error('Unexpected action')
   subscribers.forEach(fn=>fn(state))
   return {ok:true}
 }}
const root=document.querySelector('main')
window.reports=()=>mountReports(root,context)
window.lab=()=>mountLab(root,context)
window.stopReports=reports()
</script>"""


def serve(route):
    path = urlparse(route.request.url).path
    if path == '/':
        route.fulfill(content_type='text/html', body=HTML)
    elif path.startswith(('/cove/reports/', '/cove/lab/')) and '..' not in path:
        route.fulfill(path=ROOT / path[1:])
    else:
        route.abort()


def check(page, width):
    page.set_viewport_size(dict(width=width, height=780))
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width


def journeys(browser):
    page = browser.new_page(viewport=dict(width=320, height=780), has_touch=True)
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.route('**/*', serve)
    page.set_default_timeout(3000)
    page.goto('https://offline.test/')

    def button(name):
        return page.get_by_role('button', name=name, exact=True)

    def new(name):
        button('＋ New report').click()
        page.get_by_label('Report title').fill(name)

    button('Investments').click()
    expect(page.locator('.cr-card')).to_have_count(2)
    page.get_by_text('Investment gains').click()
    expect(page.locator('.cr-total')).to_contain_text('-SGD 5.00')
    button('‹ Reports').click()
    page.get_by_text('Portfolio value').click()
    expect(page.locator('.cr-total')).to_contain_text('SGD 1,234.56')
    button('‹ Reports').click()
    button('Finance').click()
    page.get_by_text('Where your money went').click()
    expect(page.locator('.cr-flow')).to_be_visible()
    check(page, 320)
    button('‹ Reports').click()
    page.get_by_text('Shopee spending').click()
    expect(page.locator('tbody tr')).to_have_count(12)
    expect(page.locator('.cr-orders')).to_contain_text('Gross chargesSGD 12.34')
    expect(page.get_by_text('Pantry')).to_be_visible()
    page.get_by_text('Order order-1').click()
    expect(page.get_by_text('Evidence · source-a')).to_be_visible()
    for width in (320, 390, 768, 1120):
        check(page, width)
    button('‹ Reports').click()
    page.get_by_text('Spending over time').click()
    expect(page.locator('.cr-total')).to_contain_text('SGD 12.34')
    expect(page.locator('.cr-panel').first).to_contain_text('+SGD 9.13')
    page.locator('summary').click()
    expect(page.locator('details')).to_contain_text('<img src=x onerror=alert(1)>')
    expect(page.locator('img')).to_have_count(0)
    for width in (320, 360, 390, 768, 1120):
        check(page, width)
    check(page, 320)
    for choice, days in [('1W', 7), ('1M', 30), ('3M', 90), ('6M', 182),
                         ('YTD', 121), ('1Y', 366), ('5Y', 1827)]:
        button(choice).click()
        slider = page.get_by_role('slider')
        expect(slider).to_have_attribute('aria-valuemax', str(days))
        slider.press('Home')
        slider.press('ArrowRight')
        expect(slider).to_have_attribute('aria-valuenow', '2')
        slider.press('End')
        expect(slider).to_have_attribute('aria-valuenow', str(days))
        rect = slider.bounding_box()
        page.touchscreen.tap(rect['x'] + 1, rect['y'] + 20)
        expect(slider).to_have_attribute('aria-valuenow', '1')
        check(page, 320)
    bars = page.locator('.cr-plot rect')
    spacing = float(bars.nth(1).get_attribute('x')) - float(bars.first.get_attribute('x'))
    assert float(bars.first.get_attribute('width')) <= spacing
    page.get_by_label('Report version').select_option('1')
    expect(page.locator('.cr-total')).to_contain_text('SGD 3.21')
    button('‹ Reports').click()
    new('First')
    page.evaluate('window.defer=true')
    button('Save report').click()
    button('‹ Reports').click()
    new('Second')
    page.evaluate('window.finish()')
    expect(page.get_by_label('Report title')).to_have_value('Second')
    page.evaluate('window.defer=false;window.rejectSave=true')
    button('Save report').click()
    expect(page.get_by_role('status')).to_contain_text('Unable to save')
    page.evaluate('window.rejectSave=false')
    button('Save report').click()
    expect(page.locator('h1')).to_have_text('Second')
    button('‹ Reports').click()
    expect(page.get_by_text('First')).to_be_visible()
    expect(page.get_by_text('Second')).to_be_visible()
    page.evaluate('window.stopLab=lab();stopReports();stopReports()')
    expect(page.locator('h1')).to_have_text('Strategy Lab')
    page.get_by_label('Assumed annual rate').fill('12')
    expect(page.locator('.cr-result')).to_contain_text('SGD 1,268.25')
    page.evaluate('window.defer=true')
    button('Save experiment').click()
    page.get_by_label('Monthly amount').fill('bad')
    page.evaluate('window.finish()')
    expect(button('Save experiment')).to_be_disabled()
    page.locator('.cr-card').click()
    expect(page.get_by_label('Monthly amount')).to_have_value('100.00')
    check(page, 320)
    assert page.evaluate('context.state.ledger.length===2 && context.state.experiments.length===1')
    page.evaluate('stopLab()')
    expect(page.locator('main')).to_be_empty()
    assert not errors, errors


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path='/usr/bin/chromium')
    journeys(browser)
    browser.close()
    print('PASS Reports and Lab offline journeys, narrow through desktop')
