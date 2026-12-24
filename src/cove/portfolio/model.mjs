// Boundary for normalized, already authenticated revisions. Never select a
// winning revision by array order, or coerce a missing money field to zero.
export function check(ok, field) {
  if (!ok) throw new TypeError(`Invalid portfolio ${field}`)
}

export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) freeze(child)
  }
  return value
}

export function day(date) {
  check(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date, 'date')
  return Date.parse(date) / 86400000
}

export function integer(n) {
  const value = Number(n)
  if (!Number.isSafeInteger(value)) throw new RangeError('Portfolio amount out of range')
  return value
}

export function rounded(n, d) {
  const magnitude = n < 0n ? -n : n
  const result = (magnitude + d / 2n) / d
  return integer(n < 0n ? -result : result)
}

export function sum(values) {
  return integer(values.reduce((acc, value) => acc + BigInt(value), 0n))
}

// Supported ISO 4217 minor units. Locale display precision differs (e.g. IDR).
const currencies = new Map([
  ...'JPY KRW VND ISK CLP'.split(' ').map(c => [c, 1n]),
  ...'SGD USD AUD CAD CHF CNY DKK EUR GBP HKD IDR ILS INR MXN MYR NOK NZD PHP PLN SEK THB TWD ZAR'
    .split(' ').map(c => [c, 100n]),
  ...'BHD IQD JOD KWD LYD OMR TND'.split(' ').map(c => [c, 1000n]),
])
const named = s => typeof s === 'string' && s.trim().length > 0
const revision = n => Number.isSafeInteger(n) && n >= 0
const money = n => n === null || revision(n)

// The projection is a JSON snapshot. Embedded references inherit scope and
// cannot introduce mutable containers or a second owner.
function validateScope(value, ownerId) {
  if (value === null || ['number', 'boolean', 'string'].includes(typeof value)) return
  check(Array.isArray(value) || (value && Object.getPrototypeOf(value) === Object.prototype), 'record')
  check(value.ownerId === undefined || value.ownerId === ownerId, 'owner')
  for (const child of Object.values(value)) validateScope(child, ownerId)
}
const unique = (rows, key) => new Set(rows.map(key)).size === rows.length

export function normalize(input) {
  const data = {
    observations: [], flows: [], flowCoverage: [], fx: [], main: null, staleAfterDays: 7,
    ...structuredClone(input),
  }
  const { ownerId, asOf, accounts, observations, flows, flowCoverage, fx, main } = data
  check(named(ownerId) && revision(data.revision), 'owner or revision')
  validateScope(data, ownerId)
  day(asOf)
  check(currencies.has(data.currency) && revision(data.staleAfterDays), 'currency or age limit')
  check(Array.isArray(accounts) && unique(accounts, a => a.id), 'accounts')
  const ids = new Set(accounts.map(a => a.id))
  for (const a of accounts) {
    check(named(a.id) && ['IBKR', 'Tiger'].includes(a.broker), 'account')
    a.ownerId = ownerId
  }

  function provenance(row) {
    check(row.ownerId === ownerId && named(row.id) && named(row.sourceRef) &&
      revision(row.revision), 'provenance')
  }

  for (const rows of [observations, flows, flowCoverage, fx]) {
    check(Array.isArray(rows) && unique(rows, x => x.id), 'duplicate or invalid records')
    for (const row of rows) {
      provenance(row)
      check(ids.has(row.accountId), 'account reference')
      if (row.broker !== undefined) {
        check(row.broker === accounts.find(a => a.id === row.accountId).broker, 'broker')
      }
      if (rows === flowCoverage) {
        check(day(row.start) <= day(row.end), 'coverage')
      } else {
        day(row.date)
        check(currencies.has(row.currency), 'currency')
      }
    }
  }

  check(unique(observations, o => JSON.stringify([o.accountId, o.date])), 'duplicate valuation')
  for (const o of observations) {
    check(['release', 'statement'].includes(o.kind), 'observation kind')
    check(money(o.nav) && money(o.cash), 'valuation')
    if (o.positions == null) continue
    check(Array.isArray(o.positions) && unique(o.positions, p => p.instrument), 'positions')
    for (const p of o.positions) {
      check(named(p.instrument) && currencies.has(p.currency) && money(p.value), 'position')
      check(p.accountId === undefined || p.accountId === o.accountId, 'position account')
      check(p.broker === undefined || p.broker === accounts.find(a => a.id === o.accountId).broker,
        'position broker')
      check(typeof p.units === 'string' && /^\d+(\.\d+)?$/.test(p.units) &&
        /[1-9]/.test(p.units), 'units')
      if (p.date !== undefined) day(p.date)
    }
  }

  check(unique(fx, q => JSON.stringify([q.accountId, q.date, q.currency, q.to])), 'duplicate FX')
  for (const q of fx) {
    check(currencies.has(q.to) && q.to !== q.currency &&
      typeof q.rate === 'string' && /^\d{1,12}(\.\d{1,18})?$/.test(q.rate) &&
      /[1-9]/.test(q.rate), 'FX')
  }
  for (const f of flows) {
    check(['contribution', 'withdrawal', 'dividend', 'fee'].includes(f.type) &&
      money(f.amount) && f.amount !== 0, 'flow')
  }
  if (main != null) {
    provenance(main)
    day(main.effectiveFrom)
    if (main.effectiveTo != null) check(day(main.effectiveTo) >= day(main.effectiveFrom), 'expiry')
    if (main.approved === true) {
      check(Array.isArray(main.accountIds) && main.accountIds.length > 0 &&
        unique(main.accountIds, id => id) && main.accountIds.every(id => ids.has(id)), 'Main accounts')
      check(Array.isArray(main.targets) && unique(main.targets, x => x.asset) &&
        main.targets.every(x => named(x.asset) && revision(x.weightBps)) &&
        sum(main.targets.map(x => x.weightBps)) === 10000, 'Main targets')
      const target = asset => main.targets.some(t => t.asset === asset)
      check(target(main.cashAsset) && Array.isArray(main.mappings) &&
        unique(main.mappings, x => JSON.stringify([x.accountId, x.instrument])) &&
        main.mappings.every(x => main.accountIds.includes(x.accountId) &&
          named(x.instrument) && target(x.asset)), 'Main mappings')
    }
  }
  return data
}

// A direct major-unit rate belongs only to this account and day. Convert
// between ISO minor-unit scales without binary floating point.
export function converter(fx) {
  // Index a sorted history once. Each position can need two conversions.
  const history = new Map()
  const key = (account, from, to) => JSON.stringify([account, from, to])
  for (const quote of fx) {
    const pair = key(quote.accountId, quote.currency, quote.to)
    if (!history.has(pair)) history.set(pair, { first: quote.date, byDate: new Map() })
    const [whole, decimal = ''] = quote.rate.split('.')
    history.get(pair).byDate.set(quote.date, {
      quote,
      numerator: BigInt(whole + decimal) * currencies.get(quote.to),
      denominator: 10n ** BigInt(decimal.length) * currencies.get(quote.currency),
    })
  }

  return (row, value, currency, to) => {
    if (value == null) return { value: null, reason: 'missing-value', quote: null }
    if (currency === to) return { value, reason: null, quote: null }
    const quotes = history.get(key(row.accountId, currency, to))
    const rate = quotes?.byDate.get(row.date)
    if (!rate) {
      const reason = quotes && quotes.first < row.date ? 'stale-fx' : 'missing-fx'
      return { value: null, reason, quote: null }
    }
    const amount = rounded(BigInt(value) * rate.numerator, rate.denominator)
    return { value: amount, reason: null, quote: rate.quote }
  }
}
