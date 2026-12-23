"""Local release checks. Only the authenticated reader may supply a precision exception."""
from decimal import Decimal, localcontext
import re

from tools.kz_adapter import day, exact, require


def unique(rows, code):
    require(isinstance(rows, (list, tuple, set, frozenset)), code)
    values = set(rows)
    require(len(values) == 1, code)
    return next(iter(values))


def supported(currency):
    require(currency in ('SGD', 'USD', 'HKD', 'GBP', 'EUR'), 'currency')


def _product(value):
    require(isinstance(value, str) and re.fullmatch(
        r"-?(?:0|[1-9][0-9]{0,10})(?:\.[0-9]{1,24})?", value), 'source-precision')
    return Decimal(value)


def _published_difference(db, r, stock, trade, groups):
    # This is the same transaction in which the KZ reader checked the active
    # publication. A packet flag, a detached tolerance or a draft cannot qualify.
    rev = r.get('revision')
    require(r['broker'] == 'IBKR' and db is not None and db.in_transaction and
            db.execute('PRAGMA query_only').fetchone()[0] == 1 and rev and
            rev in getattr(db, '_authenticated_revisions', ()), 'verified-reader')
    rows = db.execute("""
      SELECT DISTINCT c.expected_value,c.actual_value,c.delta_value,c.tolerance_value,
                      c.tolerance_scale,n.stock_value,n.cash,n.total_nav
      FROM investment_active_ledger_revisions a
      JOIN investment_ledger_revisions r ON r.id=a.ledger_revision_id
        AND r.brokerage_account_id=a.brokerage_account_id
      JOIN brokerage_accounts b ON b.id=a.brokerage_account_id
      JOIN investment_revision_reconciliations c ON c.ledger_revision_id=r.id
      JOIN investment_batch_sources s ON s.batch_id=r.batch_id
      JOIN nav_snapshots n ON n.source_file_id=s.source_file_id
        AND n.brokerage_account_id=b.id AND n.report_date=r.through_date
        AND n.base_currency=b.base_currency
      WHERE r.id=? AND r.state='finalized' AND b.is_active=1 AND b.broker='ibkr'
        AND r.through_date=? AND b.base_currency=? AND c.as_of_date=r.through_date
        AND c.reconciliation_type='nav_reconciliation' AND c.state='passed'
        AND c.tolerance_kind='source_precision'
    """, (rev, r['date'], r['currency'])).fetchall()
    require(len(rows) == 1, 'published-control')
    expected, actual, delta, tolerance, scale, observed_stock, cash, total = rows[0]
    require(type(scale) is int and 2 <= scale <= 12, 'published-scale')
    unit = Decimal(1).scaleb(-scale)
    require(exact(tolerance) == unit and exact(total) % unit == 0, 'published-unit')
    require(stock == exact(observed_stock) and exact(cash) == exact(r['nav_cash']) >= 0 and
            exact(total) == exact(expected) == exact(r['nav']), 'published-components')
    # Re-read the original release rather than trusting totals alone. Both
    # exact and inexact paths bind each cash currency and rate to this batch.
    native = db.execute("""
        SELECT DISTINCT c.currency, c.ending_settled_cash, c.ending_trade_cash
        FROM investment_ledger_revisions r
        JOIN investment_batch_sources s ON s.batch_id=r.batch_id
        JOIN cash_balance_snapshots c ON c.source_file_id=s.source_file_id
          AND c.brokerage_account_id=r.brokerage_account_id
          AND c.period_to_date=r.through_date
        WHERE r.id=?
    """, (rev,))
    require({(c,exact(s),exact(t)) for c,s,t in native} ==
            {(g['currency'],exact(g['settled']),exact(g['trade'])) for g in groups}, 'batch-cash')
    rates = {}
    for cur, value in db.execute("""
        SELECT f.from_currency, f.rate FROM investment_ledger_revisions r
        JOIN investment_batch_sources s ON s.batch_id=r.batch_id
        JOIN investment_fx_rates f ON f.source_file_id=s.source_file_id
          AND f.brokerage_account_id=r.brokerage_account_id AND f.report_date=r.through_date
        WHERE r.id=? AND f.to_currency=?
    """, (rev, r['currency'])):
        if cur in r['cash']:
            rates.setdefault(cur, set()).add(exact(value))
    foreign = False
    for g in groups:
        cur = g['currency']
        if cur != r['currency']:
            require(rates.get(cur) == {exact(g['rate'])}, 'batch-rate')
            foreign |= exact(g['trade']) > 0 and exact(g['rate']) != 1
    diff = trade - exact(cash)
    # KZ checks the separate cash precision when publishing. The total scale
    # is only a NAV bound. We additionally exclude a half-cent tie or larger.
    require(stock + trade == _product(actual) and
            diff == _product(delta) == _product(actual) - exact(expected) and
            abs(diff) <= unit and abs(diff) < Decimal('0.005'), 'source-difference')
    if not diff:
        return None
    require(foreign, 'unexplained-cash')
    return dict(scale=scale, calculated=actual, difference=delta)


def reconcile(releases, cutoff, *, publication_db=None):
    """Compare authenticated read-model outputs against independent batch observations.

    Private inputs are keyed by local account and instrument only on the source
    machine. Caller verifies publication, scope and aliases before calling.
    Reject the entire release set on any missing or incompatible observation.
    """
    require(isinstance(releases, (list, tuple)) and releases, 'missing-release')
    positions, totals, brokers = [], [], set()
    with localcontext() as ctx:
        ctx.prec = 64
        for r in releases:
            broker, date, base = r['broker'], r['date'], r['currency']
            require(broker in ('IBKR', 'Tiger') and broker not in brokers, 'broker')
            brokers.add(broker)
            require(day(date) <= day(cutoff) and r['attested'] is True and
                    r['current'] is True and r['reconciled'] is True, 'publication')
            supported(base)
            require(all(d == date for d in (r['point_date'], r['nav_date'])), 'nav-date')
            require(base == r['point_currency'] == r['nav_currency'], 'nav-currency')
            require(exact(r['point']) == exact(r['nav']), 'nav-point')
            require(all(exact(r[k]) == 0 for k in ('options','dividend','interest','other')),
                    'unsupported-component')
            require(exact(r['stock']) + exact(r['nav_cash']) == exact(r['nav']), 'nav-total')
            require(set(r['holdings']) == set(r['observations']) == set(r['aliases']), 'coverage')
            require(set(r['settled']) == set(r['cash']), 'cash-coverage')
            amounts, names = {}, set()
            for key, h in sorted(r['holdings'].items(), key=lambda item: r['aliases'][item[0]]):
                alias = r['aliases'][key]
                require(re.fullmatch(r'S[0-9]{3}', alias) and alias not in names, 'alias')
                names.add(alias)
                observed = unique(r['observations'][key], 'position-conflict')
                stamp, currency, quantity, value = observed
                supported(currency)
                require(h['date'] == stamp == date and h['currency'] == currency and
                        exact(quantity) == exact(h['quantity']) == exact(h['replayed']) > 0 and
                        exact(value) == exact(h['value']) >= 0, 'position')
                count, amount = amounts.get(currency, (0, Decimal(0)))
                amounts[currency] = count + 1, amount + exact(value)
                positions.append(dict(broker=broker, date=date, currency=currency,
                                      instrument=alias, units=quantity, value=value))
            groups, stock, trade = [], Decimal(0), Decimal(0)
            if date in r['rates'].get(base, {}):
                require(exact(unique(r['rates'][base][date], 'base-rate')) == 1, 'base-rate')
            for currency in sorted(set(amounts) | set(r['cash'])):
                supported(currency)
                count, amount = amounts.get(currency, (0, Decimal(0)))
                require(currency in r['cash'], 'cash-missing')
                stamp, settled, trading = unique(r['cash'][currency], 'cash-conflict')
                require(stamp == date and exact(settled) == exact(r['settled'][currency]) >= 0
                        and exact(trading) >= 0, 'cash')
                if currency == base:
                    rate = '1'
                else:
                    rate = unique(r['rates'].get(currency, {}).get(date, ()), 'dated-fx')
                require(exact(rate) > 0, 'fx-sign')
                stock += amount * exact(rate)
                trade += exact(trading) * exact(rate)
                native = format(amount, 'f')
                exact(native)
                groups.append(dict(currency=currency, count=count, value=native,
                                   settled=settled, trade=trading, rate=rate, rateDate=date))
            require(groups and stock == exact(r['stock']), 'stock-conversion')
            extra = {}
            if publication_db is not None or 'revision' in r:
                require(len(releases) == 1, 'release-scope')
                proof = _published_difference(publication_db, r, stock, trade, groups)
                if proof:
                    extra['reconciliation'] = proof
            else:
                require(trade == exact(r['nav_cash']), 'cash-conversion')
            totals.append(dict(broker=broker, date=date, currency=base, count=len(names),
                               groups=groups, stock=r['stock'], navCash=r['nav_cash'],
                               nav=r['nav'], released=True, **extra))
    return positions, totals
