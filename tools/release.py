"""Pure release reconciliation. No filenames, SQL, network, keys or owner identifiers."""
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


def reconcile(releases, cutoff):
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
            require(trade == exact(r['nav_cash']), 'cash-conversion')
            totals.append(dict(broker=broker, date=date, currency=base, count=len(names),
                               groups=groups, stock=r['stock'], navCash=r['nav_cash'],
                               nav=r['nav'], released=True))
    return positions, totals
