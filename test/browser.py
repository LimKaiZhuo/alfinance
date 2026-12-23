"""Run the local proof with a disposable, initially empty database."""
import os
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect

proof = Path('docs/proof')
proof.mkdir(parents=True, exist_ok=True)
Path('.local').mkdir(exist_ok=True)


def bookmark(browser,url):
    page=browser.new_page(viewport=dict(width=360,height=800),has_touch=True)
    page.set_default_timeout(4000)
    calls=[]
    page.on('request',lambda req: calls.append(req.url) if '/api/' in req.url else None)
    for path in ('','#portfolio','personal.html'):
        page.goto(url+path)
        expect(page.get_by_role('status')).to_have_text('Awaiting real-data import')
        expect(page.locator('h1')).to_have_text('Personal ledger')
        expect(page.locator('body')).not_to_contain_text('S$')
        assert page.locator('script,input').count()==0
    for width in (320,380,749,827,1280):
        page.set_viewport_size(dict(width=width,height=860))
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert not calls
    assert page.locator('a[href="/demo"]').count()==0
    page.goto(url+'demo')  # local test server only
    expect(page.locator('.brand .demo-flag')).to_have_text('Demo')
    for width in (320,360,380,749,827,900,1280):
        page.set_viewport_size(dict(width=width,height=860))
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
    expect(page.locator('nav .portfolio')).to_be_visible()
    page.locator('nav .portfolio').click()
    expect(page.locator('main')).to_contain_text('Read-only snapshot')
    page.get_by_role('link',name='Exit demo').click()
    expect(page.get_by_role('status')).to_have_text('Awaiting real-data import')
    page.reload()
    assert calls==[url+'api/state']
    expect(page.locator('main')).not_to_contain_text('S$')
    page.close()
    print('PASS empty bookmark and legacy links, no ledger requests, isolated fixture and exit')

def exercise(browser, url):
    page = browser.new_page(viewport=dict(width=380, height=872), has_touch=True)
    page.set_default_timeout(4000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('requestfailed', lambda request: errors.append(request.url))
    page.goto(url + 'demo')

    def navigate(screen):
        page.locator(f'nav a.{screen}').click()
        expect(page.locator(f'nav a.{screen}')).to_have_attribute('aria-current', 'page')

    def button(title):
        return page.get_by_role('button', name=title, exact=True)

    def capture(name):
        # Keep the status toast out of permanent visual records.
        page.screenshot(path=proof / (name + '.png'), style='#notice{display:none!important}')

    def resize(width, height):
        page.set_viewport_size(dict(width=width, height=height))
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width, page.url)

    def state():
        return page.request.get(url + 'api/state').json()

    navigate('add')
    button('Add receipt').click()
    expect(page.get_by_text('Waiting for statement')).to_be_visible()
    button('Retry receipt').click()
    expect(page.get_by_role('status')).to_contain_text('Already imported')
    assert state()['lines'] == []
    page.get_by_text('Waiting for statement').click()
    expect(page.get_by_text('This receipt has created no bank entries.')).to_be_visible()
    capture('waiting')
    navigate('add')
    button('Import statement').click()
    expect(button('Retry statement')).to_be_visible()
    button('Retry statement').click()
    expect(page.get_by_role('status')).to_contain_text('Already imported')
    before = state()
    assert len(before['audit']) == 2
    assert [l['amount'] for l in before['lines']] == [-1280, -1280, -4280]
    assert before['statements'][0]['difference'] == 0
    navigate('home')
    expect(page.locator('h1')).to_have_text('S$4,218.10')
    capture('home-folded')
    resize(1280, 960)
    capture('home')
    resize(380, 872)
    page.get_by_text('Match receipt · 2 entries').click()
    expect(button('Link receipt')).to_be_disabled()
    expect(page.locator('input:checked')).to_have_count(0)
    page.get_by_text('Row 2 · JC-1806').click()
    for width, height, name in [(380, 872, 'folded'), (749, 827, 'unfolded'),
                                (827, 749, 'rotated'), (380, 872, None)]:
        resize(width, height)
        checked = page.locator('input:checked')
        expect(checked).to_have_value(before['lines'][1]['id'])
        left = page.locator('.source').bounding_box()
        right = page.locator('.decision section').nth(1).bounding_box()
        if width < 600:
            assert right['y'] >= left['y'] + left['height']
        else:
            assert right['x'] >= left['x'] + left['width']
        submit = button('Link receipt').bounding_box()
        assert submit['y'] + submit['height'] < page.locator('nav').bounding_box()['y'], submit
        assert page.locator('.receiptPaper img').evaluate('img => img.naturalWidth') == 300
        if name:
            capture(name)
    button('Link receipt').click()
    expect(page.get_by_text('Receipt linked', exact=True).first).to_be_visible()
    page.reload()
    expect(page.get_by_text('Page 1 · Row 2 · JC-1806')).to_be_visible()
    assert state()['lines'] == before['lines']
    resize(749, 827)
    capture('linked')
    button('Undo link').click()
    expect(button('Link receipt')).to_be_disabled()
    after = state()
    assert after['lines'] == before['lines'] and after['statements'] == before['statements']
    assert [e['action'] for e in after['audit']] == ['receipt', 'statement', 'link', 'undo']
    navigate('review')
    page.get_by_text('Choose a category').click()
    page.get_by_text('Shopping').click()
    resize(380, 872)
    expect(page.locator('input:checked')).to_have_value('Shopping')
    button('Save category').click()
    expect(button('Undo decision')).to_be_visible()
    page.reload()
    expect(page.get_by_text('Shopping · This entry only')).to_be_visible()
    assert state()['lines'][2]['category'] == 'Shopping'
    category_url = page.url
    for screen in ('home', 'ledger'):
        navigate(screen)
        for width in (380, 749):
            resize(width, 872)
            expect(page.locator('.pill:visible')).to_have_text(['Dining', 'Dining', 'Shopping'])
    page.goto(category_url)
    button('Undo decision').click()
    expect(button('Save category')).to_be_disabled()
    navigate('portfolio')
    expect(page.get_by_text('S$48,600.00')).to_be_visible()
    expect(page.get_by_text('30 Jun 2026', exact=False)).to_be_visible()
    expect(page.get_by_role('button')).to_have_count(0)
    capture('portfolio')
    for screen in ('home', 'ledger', 'review', 'portfolio', 'add'):
        navigate(screen)
        for width in (320, 360, 380, 599, 600, 749, 827, 900, 1280):
            resize(width, 827)
    assert not errors, errors
    print(f'PASS Chromium {browser.version} · receipt first, retries, selection through fold and rotation,')
    print('exact link, reload, undo, category, portfolio and 45 screen-width checks')


def home_coverage(browser, url):
    page = browser.new_page(viewport=dict(width=380, height=872))
    page.goto(url + 'demo')
    state = page.request.get(url + 'api/state').json()
    picker = page.get_by_role('combobox', name='Account and statement period')
    expect(page.locator('h1')).to_have_text('S$4,218.10')
    expect(picker).to_have_count(0)

    # An independent account and period should never share Home entry lists.
    initial = state['statements'][0]
    original_ids = [line['id'] for line in state['lines']]
    state['statements'].append(dict(initial, id='alternate', account='9631',
                                    period='2026-07', opening=64000, net=-1280, closing=62720))
    state['lines'].append(dict(state['lines'][0], id='alternate-line', statementId='alternate',
                               date='2026-07-18', booked='2026-07-18', reference='JC-9988'))
    page.route('**/api/state', lambda route: route.fulfill(json=state))
    page.reload()
    expect(picker).to_have_value(initial['id'])
    expect(picker.locator('option')).to_have_text(['UOB •• 4821 · June 2026', 'UOB •• 9631 · July 2026'])

    def verify(balance, line_ids):
        expect(page.locator('h1')).to_have_text(balance)
        entries = page.locator('main a[href^="#entry/"]')
        assert entries.evaluate_all('links => links.map(link => link.hash)') == [
            '#entry/' + line_id for line_id in line_ids]
        expect(page.get_by_role('heading', name='Review · all accounts')).to_be_visible()
        expect(page.locator('main a[href^="#case/"]')).to_have_count(2)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')

    verify('S$4,218.10', original_ids)
    picker.select_option('alternate')
    verify('S$627.20', ['alternate-line'])
    page.set_viewport_size(dict(width=749, height=827))
    page.locator('nav .ledger').click()
    page.locator('nav .home').click()
    expect(picker).to_have_value('alternate')
    verify('S$627.20', ['alternate-line'])
    picker.select_option(initial['id'])
    verify('S$4,218.10', original_ids)
    page.close()
    print('PASS Home account and period selection scopes the balance and exact line IDs')


def review_regressions(browser, url):
    page = browser.new_page(viewport=dict(width=380, height=872))
    page.goto(url + 'demo')
    state = page.request.get(url + 'api/state').json()
    # Exercise an alternate statement locator without adding an import route.
    state['receipts'][0].update(merchant='Garden Delights', id='AX-900')
    state['statements'][0]['period'] = '2026-07'
    alternate = dict(state['statements'][0], id='alternate', account='9631')
    state['statements'].append(alternate)
    target = state['lines'][1]
    target.update(statementId='alternate', page=9, category=None)
    state['lines'][2].update(statementId='alternate', page=11)
    match = next(c for c in state['cases'] if c['kind'] == 'match')
    match.update(subjectId='AX-900')
    page.route('**/api/state', lambda route: route.fulfill(json=state))
    page.reload()
    expect(page.locator('.eyebrow')).to_contain_text('July 2026')
    page.locator('nav .ledger').click()
    second = page.locator('.split').nth(1)
    expect(second).to_contain_text('July 2026 · SGD')
    expect(second).to_contain_text('UOB •• 9631')
    expect(second.locator('.pill:visible')).to_have_text(['Unclassified', 'Unclassified'])
    page.locator('nav .review').click()
    page.get_by_text('Choose a category').click()
    expect(page.locator('.source')).to_contain_text('UOB •• 9631')
    page.goto(url + 'demo#case/' + match['id'])
    expect(page.locator('.receiptPaper img')).to_have_attribute('alt', 'Garden Delights receipt AX-900')
    candidate = page.locator('label').nth(1)
    for detail in ('UOB •• 9631', 'Page 9 · Row 2 · JC-1806', '18 Jun 2026', 'Unclassified'):
        expect(candidate).to_contain_text(detail)

    # Neither a dropped request nor its failed retry should silently unlock stale actions.
    held = []

    def abort_retry(route):
        held.append(route)
        if len(held) == 2:
            route.abort()

    page.route('**/api/actions', abort_retry)
    candidate.click()
    confirm = page.locator('[data-action=confirm]')
    with page.expect_request('**/api/actions'):
        confirm.click()
    expect(confirm).to_have_text('Saving…')
    expect(confirm).to_be_disabled()
    held[0].abort()
    alert = page.get_by_role('alert')
    expect(alert).to_contain_text('Save unconfirmed')
    assert held[0].request.post_data == held[1].request.post_data
    page.wait_for_timeout(4200)  # Past the old four-second toast lifetime.
    expect(alert).to_be_visible()
    expect(confirm).to_be_disabled()
    box = alert.bounding_box()
    assert box['y'] + box['height'] <= confirm.bounding_box()['y']
    page.unroute('**/api/actions')
    alert.get_by_role('button', name='Reload').click()
    expect(confirm).to_be_disabled()
    candidate.click()
    expect(confirm).to_be_enabled()

    # Another session saved while this tab still held its old draft.
    match.update(status='resolved', choice=target['id'], revision=match['revision'] + 1)
    page.route('**/api/actions', lambda route: route.fulfill(status=409, json={'error': 'Conflict'}))
    page.locator('label').first.click()
    confirm.click()
    expect(alert).to_contain_text('Conflict')
    expect(page.locator('.decision')).to_contain_text('Page 9 · Row 2 · JC-1806')
    expect(page.locator('.decision')).to_contain_text('UOB •• 9631')
    expect(page.locator('.decision')).to_contain_text('Unclassified')
    expect(page.get_by_role('button', name='Undo link')).to_be_enabled()
    page.close()
    page = browser.new_page()
    page.goto(url + 'demo#add')
    page.route('**/api/actions', lambda route: route.fulfill(status=403,json={'error':'Denied'}))
    page.locator('[data-action=receipt]').click()
    expect(page.get_by_role('alert')).to_be_visible()
    page.evaluate("location.hash='ledger'")
    expect(page.locator('main')).not_to_contain_text('Statement entries')
    expect(page.locator('nav')).to_be_empty()
    page.close()
    print('PASS Alternate locators, row status, interrupted save, persistent recovery and 409 refresh')


with TemporaryDirectory(dir='.local') as work:
    server = subprocess.Popen(['node', str(Path('server.mjs').resolve()), '--empty'],
                              cwd=work, env={**os.environ, 'PORT': '0'},
                              text=True, stdout=subprocess.PIPE)
    try:
        url = server.stdout.readline().split()[4] + '/'
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=shutil.which('chromium'))
            exercise(browser, url)
            bookmark(browser, url)
            home_coverage(browser, url)
            review_regressions(browser, url)
            browser.close()
    finally:
        server.terminate()
        server.wait(timeout=10)

