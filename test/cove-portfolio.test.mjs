import assert from 'node:assert/strict'
import { test } from 'node:test'
import { performance, projectPortfolio } from '../src/cove/portfolio/index.mjs'

// Generated contract data. No broker exports, legacy packets or identity maps.
const ownerId = 'test-owner'
const proof = id => ({ id, ownerId, sourceRef: 'synthetic/' + id, revision: 1 })
const accounts = [{ id: 'a', broker: 'IBKR' }, { id: 'b', broker: 'Tiger' }]
const scope = { ownerId, revision: 4, asOf: '2032-03-31', currency: 'SGD', accounts }
function snapshot(accountId, date, nav, positions = [], cash = nav) {
  return {
    ...proof(accountId + date), accountId, date, nav, cash, positions,
    currency: 'SGD', kind: accountId === 'a' ? 'release' : 'statement',
  }
}
const position = (instrument, value, currency = 'SGD') => ({
  instrument, value, currency, units: '0.00000100',
})
const fx = (accountId, date, currency, to, rate) => ({
  ...proof([accountId, date, currency, to].join('-')), accountId, date, currency, to, rate,
})
const coverage = (accountId, start, end) => ({
  ...proof(accountId + start), accountId, start, end,
})
const flow = (id, date, type, amount, currency = 'SGD', accountId = 'a') => ({
  ...proof(id), accountId, date, type, amount, currency,
})
const run = data => performance(projectPortfolio(data), { range: '1W' })

function sample() {
  const { asOf } = scope
  return {
    ...scope,
    observations: [
      snapshot('a', asOf, 700, [position('x', 500, 'USD')], 100),
      snapshot('b', asOf, 300, [position('x', 200)], 100),
    ],
    fx: [fx('a', asOf, 'USD', 'SGD', '1.200')],
    main: {
      ...proof('strategy'), approved: true, effectiveFrom: '2032-01-01',
      accountIds: ['a', 'b'], cashAsset: 'cash',
      targets: [{ asset: 'one', weightBps: 5000 }, { asset: 'two', weightBps: 2500 },
        { asset: 'cash', weightBps: 2500 }],
      mappings: [{ accountId: 'a', instrument: 'x', asset: 'one' },
        { accountId: 'b', instrument: 'x', asset: 'two' }],
    },
  }
}

test('dated holdings, scoped Main mappings, cash, provenance and immutable revisions', () => {
  const data = sample()
  const p = projectPortfolio(data)
  assert.equal(p.total, 1000)
  assert.equal(p.reason, null)
  assert.deepEqual(p.allocation.rows, [
    { asset: 'one', value: 600, actualBps: 6000, targetBps: 5000, driftBps: 1000 },
    { asset: 'two', value: 200, actualBps: 2000, targetBps: 2500, driftBps: -500 },
    { asset: 'cash', value: 200, actualBps: 2000, targetBps: 2500, driftBps: -500 },
  ])
  const [first, second] = p.coverage
  assert.equal(second.latest.observation.kind, 'statement')
  assert.deepEqual(first.latest.observation, data.observations[0])
  assert.equal(first.latest.holdings[0].position.units, '0.00000100')
  assert.deepEqual(first.latest.holdings[0].brokerFX, data.fx[0])
  assert.throws(() => { first.latest.observation.nav = 0 }, TypeError)
  data.observations[0].positions.pop()
  assert.equal(first.latest.observation.positions.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(p)), p)
})

test('Main needs approved, effective, complete scope, never inferred by instrument name', () => {
  for (const [patch, reason] of [
    [{ approved: false }, 'missing-approved-main'],
    [{ effectiveFrom: '2032-04-01' }, 'inactive-main'],
    [{ effectiveTo: '2032-03-30' }, 'inactive-main'],
    [{ mappings: [] }, 'unmapped-instrument'],
  ]) {
    const data = sample()
    Object.assign(data.main, patch)
    const { allocation } = projectPortfolio(data)
    assert.equal(allocation.rows, null)
    assert.equal(allocation.reason, reason)
  }
  const data = sample()
  data.main.accountIds.pop()
  data.main.mappings.pop()
  data.observations.pop()
  const p = projectPortfolio(data)
  assert.equal(p.total, null)
  assert.equal(p.allocation.total, 700)
  assert.equal(p.allocation.rows[0].actualBps, 8571)
})

test('missing, stale, asynchronous, future and superseding observations never backfill', () => {
  const data = sample()
  data.observations[1] = snapshot('b', '2032-03-24', 300)
  data.observations.push(snapshot('b', '2032-04-01', 999))
  let p = projectPortfolio(data)
  assert.equal(p.total, null)
  assert.equal(p.reason, 'missing-as-of')
  assert.equal(p.coverage[1].stale, false)
  assert.equal(p.coverage[1].latest.value, 300)
  assert.equal(p.valuations.length, 2)
  data.observations[1].date = '2032-03-23'
  p = projectPortfolio(data)
  assert.equal(p.reason, 'stale-observation')
  assert.equal(p.coverage[1].ageDays, 8)
  data.observations.push(snapshot('b', scope.asOf, null))
  assert.equal(projectPortfolio(data).reason, 'missing-value')
  assert.equal(projectPortfolio(scope).reason, 'missing-observation')
  assert.equal(projectPortfolio({ ...scope, accounts: [] }).reason, 'missing-accounts')
})

test('invalid and missing marks and FX stay unavailable without inverse or cross-account rates', () => {
  for (const [update, reason] of [
    [d => { d.fx = [fx('b', scope.asOf, 'USD', 'SGD', '1.2')] }, 'missing-fx'],
    [d => { d.fx = [fx('a', scope.asOf, 'SGD', 'USD', '1.2')] }, 'missing-fx'],
    [d => { d.fx[0].date = '2032-03-30' }, 'stale-fx'],
    [d => { d.observations[0].nav += 1 }, 'nav-mismatch'],
    [d => { d.observations[0].positions = null }, 'missing-holdings'],
    [d => { d.observations[0].positions[0].date = '2032-03-30' }, 'valuation-date-mismatch'],
    [d => { d.observations[0].positions[0].value = null }, 'missing-value'],
  ]) {
    const data = sample()
    update(data)
    const p = projectPortfolio(data)
    assert.equal(p.total, null)
    assert.equal(p.reason, reason)
    assert.equal(p.allocation.reason, reason)
    assert.equal(p.coverage[0].latest.observation.nav, data.observations[0].nav)
  }
})

test('ISO scales, direct reporting quote, half-up rounding and a visible reporting gap', () => {
  const data = sample()
  data.observations[0] = { ...snapshot('a', scope.asOf, 2, [position('x', 1, 'JPY')], 1), currency: 'JPY' }
  data.fx = [fx('a', scope.asOf, 'JPY', 'SGD', '0.015')]
  const p = projectPortfolio(data)
  const a = p.coverage[0].latest
  assert.deepEqual(a.fx, data.fx[0])
  assert.equal(a.value, 3)
  assert.equal(a.cash, 2)
  assert.equal(a.holdings[0].value, 2)
  assert.equal(p.total, 303)
  assert.equal(p.allocation.reason, 'rounding-difference')
})

function week() {
  return {
    ...scope,
    observations: [['2032-03-17', 9000], ['2032-03-24', 10000], ['2032-03-31', 12200]]
      .flatMap(([date, nav]) => [snapshot('a', date, nav - 100), snapshot('b', date, 100)]).reverse(),
    flows: [
      flow('out', '2032-03-31', 'withdrawal', 400),
      flow('income', '2032-03-28', 'dividend', 180, 'SGD', 'b'),
      flow('cost', '2032-03-29', 'fee', 30),
      flow('in', '2032-03-26', 'contribution', 1600, 'USD'),
      flow('prior', '2032-03-24', 'contribution', 1000),
    ],
    fx: [fx('a', '2032-03-26', 'USD', 'SGD', '1.25')],
    flowCoverage: accounts.map(a => coverage(a.id, '2032-03-18', '2032-03-31')),
  }
}

test('end-of-day Modified Dietz, independent reconciliation and prior deltas', () => {
  const p = projectPortfolio(week())
  const { current, prior, comparison } = performance(p, { range: '1W' })
  assert.deepEqual(current.flows, {
    contributions: 2000, withdrawals: 400, dividends: 180, fees: 30, netExternal: 1600,
  })
  assert.deepEqual(current.flowIds, ['in', 'income', 'cost', 'out'])
  assert.equal(p.transactions[1].quote.sourceRef, p.fx[0].sourceRef)
  assert.equal(current.gain, 600)
  assert.equal(current.residualChange, 450)
  // 600 / (10,000 + 2,000 * 5/7 - 400 * 0/7)
  assert.equal(current.returnBps, 525)
  assert.equal(prior.gain, 0)
  assert.equal(prior.returnBps, 0)
  assert.deepEqual(comparison, { gainDelta: 600, reason: null, returnDeltaBps: 525, returnReason: null })
  assert.throws(() => { current.flowIds.pop() }, TypeError)
})

test('cash coverage gaps block returns, including on days with no transactions', () => {
  const data = week()
  data.flowCoverage[1].end = '2032-03-27'
  data.flowCoverage.push(coverage('b', '2032-03-29', '2032-03-31'))
  const { current, prior, comparison } = run(data)
  assert.equal(prior.returnBps, 0)
  assert.equal(current.closing, 12200)
  assert.equal(current.flows, null)
  assert.equal(current.returnBps, null)
  assert.equal(comparison.gainDelta, null)
  assert.equal(current.reason, 'missing-flow-coverage')
  data.flowCoverage.push(coverage('b', '2032-03-28', '2032-03-28'))
  assert.equal(run(data).current.returnBps, 525)
  data.fx = []
  assert.equal(run(data).current.reason, 'missing-fx')
  data.flows = []
  data.flowCoverage = []
  assert.equal(run(data).current.gain, null)
})

test('no interpolated series, prior unavailable independently and no zero-capital return', () => {
  const data = week()
  data.observations = data.observations.filter(o => o.date !== '2032-03-17')
  data.observations.push(snapshot('a', '2032-03-25', 10000),
    snapshot('a', '2032-03-26', 12000), snapshot('b', '2032-03-26', 100))
  const { current, comparison } = run(data)
  assert.deepEqual(current.series.map(x => [x.date, x.value, x.gain]), [
    ['2032-03-24', 10000, 0], ['2032-03-25', null, null],
    ['2032-03-26', 12100, 100], ['2032-03-31', 12200, 600],
  ])
  assert.equal(comparison.returnDeltaBps, null)
  assert.equal(comparison.returnReason, 'missing-observation')
  const zero = run({ ...data, accounts: [accounts[0]], flows: [], flowCoverage: [data.flowCoverage[0]],
    observations: [snapshot('a', '2032-03-24', 0), snapshot('a', '2032-03-31', 1)] })
  assert.equal(zero.current.gain, 1)
  assert.equal(zero.current.returnBps, null)
  assert.equal(zero.current.returnReason, 'nonpositive-capital')
})

test('all seven calendar windows compare independently, with month-end clamping and leap YTD', () => {
  const windows = {
    '1W': ['2032-03-24', '2032-03-17'],
    '1M': ['2032-02-29', '2032-01-31'],
    '3M': ['2031-12-31', '2031-09-30'],
    '6M': ['2031-09-30', '2031-03-31'],
    YTD: ['2031-12-31', '2030-12-31', '2031-03-31'],
    '1Y': ['2031-03-31', '2030-03-31'],
    '5Y': ['2027-03-31', '2022-03-31'],
  }
  const dates = new Set([scope.asOf, ...Object.values(windows).flat()])
  const p = projectPortfolio({
    ...scope, observations: [...dates].map(date => snapshot('a', date, date === scope.asOf ? 110 : 100)),
    accounts: [accounts[0]], flowCoverage: [coverage('a', '2022-04-01', scope.asOf)],
  })
  for (const [range, [start, priorStart, priorEnd = start]] of Object.entries(windows)) {
    const { current, prior, comparison } = performance(p, { range })
    assert.deepEqual([current.start, current.end, prior.start, prior.end],
      [start, scope.asOf, priorStart, priorEnd], range)
    assert.equal(current.returnBps, 1000, range)
    assert.equal(comparison.returnDeltaBps, 1000, range)
    assert.equal(prior.gain, 0, range)
  }
  const leap = performance(p, { range: 'YTD', asOf: '2032-02-29' })
  assert.equal(leap.prior.end, '2031-02-28')
  assert.equal(leap.prior.reason, 'missing-observation')
  assert.throws(() => performance(p, { range: 'ALL' }), /range/)
  assert.throws(() => performance(p, { range: '1W', asOf: '2032-04-01' }), /date/)
})

test('reject foreign scopes, duplicate IDs and ambiguous valuation, flow and FX records', () => {
  for (const mutate of [
    d => { d.observations[1].ownerId = 'other' },
    d => { d.observations[0].positions[0].accountId = 'b' },
    d => { d.observations[0].positions[0].broker = 'Tiger' },
    d => { d.main.targets[0].ownerId = 'other' },
    d => { d.main.mappings[0].ownerId = 'other' },
    d => { d.main.targets[0].weightBps++ },
    d => { d.fx.push({ ...d.fx[0], id: 'new-quote' }) },
    d => { d.fx[0].rate = '0' },
    d => { d.fx[0].sourceRef = '' },
    d => { d.observations.push({ ...d.observations[0], id: 'different' }) },
    d => { d.observations[0].date = '2032-02-30' },
    d => { d.observations[0].cash = 0.5 },
    d => { d.currency = '???' },
    d => { d.flows = [flow('x', scope.asOf, 'contribution', 0)] },
    d => { d.flows = [flow('x', scope.asOf, 'fee', -1)] },
    d => { d.flows = [flow('x', scope.asOf, 'fee', 1), flow('x', scope.asOf, 'fee', 1)] },
    d => { d.flows = [flow('x', scope.asOf, 'dividend', 1, 'SGD', 'unknown')] },
  ]) {
    const data = sample()
    mutate(data)
    assert.throws(() => projectPortfolio(data), TypeError, String(mutate))
  }
})

test('mismatched position dates suppress derived broker values and FX as well as totals', () => {
  const data = sample()
  data.observations[0].positions[0].date = '2032-03-30'
  const holding = projectPortfolio(data).valuations[0].holdings[0]
  assert.equal(holding.position.value, 500)
  assert.equal(holding.reason, 'valuation-date-mismatch')
  assert.deepEqual([holding.brokerValue, holding.brokerFX, holding.value], [null, null, null])
})

test('FX uses explicit ISO minor units for IDR in both directions, independent of display settings', () => {
  for (const [currency, nav, to, rate, expected] of [
    ['IDR', 1000000, 'USD', '0.00006', 60],
    ['USD', 100, 'IDR', '16000', 1600000],
    ['KWD', 1000, 'SGD', '4.4', 440],
  ]) {
    const p = projectPortfolio({
      ...scope, currency: to, accounts: [accounts[0]],
      observations: [{ ...snapshot('a', scope.asOf, nav), currency }],
      fx: [fx('a', scope.asOf, currency, to, rate)],
    })
    assert.equal(p.total, expected)
  }
})

test('negative gain, overflow protection and unavailable flow magnitude', () => {
  const data = week()
  data.flows = [flow('x', '2032-03-31', 'contribution', 3000)]
  assert.equal(run(data).current.returnBps, -800)
  data.flows[0].amount = null
  assert.equal(run(data).current.reason, 'missing-value')
  data.observations = accounts.map(a => snapshot(a.id, scope.asOf, Number.MAX_SAFE_INTEGER))
  assert.throws(() => projectPortfolio(data), RangeError)
})

test('dated FX remains attached to converted components when the source NAV is missing', () => {
  for (const cash of [100, null]) {
    const data = sample()
    data.observations[0] = {
      ...snapshot('a', scope.asOf, null, [position('x', 100, 'USD')], cash), currency: 'USD',
    }
    const p = projectPortfolio(data)
    const a = p.coverage[0].latest
    assert.equal(a.value, null)
    assert.equal(a.reason, 'missing-value')
    assert.equal(a.holdings[0].value, 120)
    assert.deepEqual(a.fx, data.fx[0])
    assert.equal(a.cash, cash === null ? null : 120)
  }
})
