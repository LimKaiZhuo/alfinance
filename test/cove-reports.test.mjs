import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateReport, buildDefaults, planRefresh } from '../src/cove/reports/index.mjs'
import { period, project } from '../public/cove/reports/model.js'
import { simulate } from '../public/cove/lab/index.js'

const state = { ownerId: 'test', revision: 1, sourceRevision: 1, asOf: '2024-04-30', currency: 'SGD',
  coverage: { finance: { complete: true, start: '2024-01-01', end: '2024-04-30', currency: 'SGD' } } }
const [spend, categories, value, gain] = buildDefaults(state)
const saved = { ...spend, cadence: 'adhoc', id: 'sample', title: 'Example' }
const entry = { id: 'txn-a', ownerId: 'test', date: '2024-04-05', currency: 'SGD', category: 'Food',
  spendMinor: 500, sourceRefs: ['source-a'] }
const pending = { ...entry, id: 'txn-b', spendMinor: null, category: 'Bills', reason: 'Review' }

test('allowlisted report schema rejects untrusted or out-of-budget definitions', () => {
  const report = validateReport(saved, 'test')
  assert.ok(Object.isFrozen(report))
  assert.deepEqual(report, saved)
  for (const input of [null, [], { ...saved, __proto__: {} }, Object.create(saved),
    { ...saved, get title() { assert.fail() } }, { ...saved, [Symbol('hidden')]: 1 }]) {
    assert.throws(() => validateReport(input), TypeError)
  }
  for (const change of [
    { ownerId: 'another' }, { html: 'text' }, { title: '<svg>' }, { title: 'x'.repeat(97) },
    { category: null }, { script: 'text' }, { revision: -1 }, { version: 1.1 },
    { range: '10Y' }, { kind: 'constructor' }, { scope: 'investments' }, { cadence: 'monthly' },
    { end: '2024-02-30' }, { start: '2024-05-01' }, { start: '2000-01-01' }, { currency: 'ZZZ' }
  ]) assert.throws(() => validateReport({ ...saved, ...change }, 'test'), TypeError)
})

test('monthly plans are immutable, deterministic and isolated from saved definitions', () => {
  const reports = Object.freeze([...planRefresh(state), saved])
  assert.equal(reports.length, 8)
  assert.deepEqual(planRefresh({ ...state, reports, revision: 2 }), [])
  const advanced = { ...state, reports, revision: 3, sourceRevision: 2 }
  const corrected = planRefresh(advanced)
  assert.equal(corrected.length, 7)
  assert.ok(corrected.every(r => r.version === 2 && r.revision === 2 && r.cadence === 'monthly'))
  const next = planRefresh({ ...advanced, reports: [...corrected, ...reports] }, '2024-05-31')
  assert.ok(next.every(r => r.version === 3 && r.end === '2024-05-31'))
  assert.deepEqual(planRefresh({ ...advanced, reports: [...reports, ...corrected, ...next] }, '2024-05-31'), [])
  assert.deepEqual(planRefresh({ ...advanced, reports }, '2024-03-31'), [])
  assert.throws(() => planRefresh({ ...state, reports: [...reports, saved] }))
  assert.throws(() => planRefresh({ ...state, reports: Array(4097).fill(saved) }))
  assert.throws(() => planRefresh({ ...state, reports, ownerId: 'another' }))
})

test('general revision changes alone do not cause a refresh loop', () => {
  const input = { ...state, sourceRevision: undefined }
  const reports = planRefresh(input)
  assert.deepEqual(planRefresh({ ...input, revision: 2, reports }), [])
})

test('calendar ranges include month ends, leap day and prior comparable periods', () => {
  for (const [range, start] of Object.entries({
    '1W': '2024-03-25', '1M': '2024-03-01', '3M': '2024-01-01',
    '6M': '2023-10-01', YTD: '2024-01-01', '1Y': '2023-04-01', '5Y': '2019-04-01'
  })) assert.equal(period('2024-03-31', range).start, start)
  assert.deepEqual(period('2024-03-31', '1M'), { start: '2024-03-01', end: '2024-03-31',
    previousStart: '2024-02-01', previousEnd: '2024-02-29' })
  assert.equal(period('2024-02-29', 'YTD').previousEnd, '2023-02-28')
})

test('pending items never hide known sums or appear in unrelated categories', () => {
  const input = { ...state, ledger: [entry, pending] }
  const { current, delta } = project(input, spend)
  assert.equal(current.minor, null)
  assert.equal(current.reason, 'Review')
  assert.equal(current.observed, 500)
  assert.equal(delta, null)
  const food = project(input, { ...saved, category: 'Food' })
  assert.equal(food.current.minor, 500)
  assert.equal(food.current.entries.length, 1)
  assert.equal(food.current.entries[0].row, entry)
})

test('totals reconcile splits, credits, coverage and currencies without mutation', () => {
  const split = { ...entry, items: [{ category: 'Food', amountMinor: 300 }, { category: 'Bills', amountMinor: 200 }] }
  const input = { ...state, ledger: { rows: [split, { ...entry, id: 'rebate', spendMinor: -50 },
    { ...entry, id: 'other', currency: 'USD' }, { ...entry, id: 'prior', date: '2024-03-28' }] } }
  const before = structuredClone(input)
  const { current, previous, delta } = project(input, categories)
  assert.equal(current.minor, 450)
  assert.equal(previous.minor, 500)
  assert.equal(delta, -50)
  assert.equal(current.entries[0].row.sourceRefs[0], 'source-a')
  assert.equal(project(input, { ...saved, category: 'Food' }).current.minor, 250)
  assert.deepEqual(input, before)
  assert.equal(project({ ...input, coverage: {} }, spend).current.minor, null)
  assert.throws(() => project({ ...state, ledger: [{ ...split, spendMinor: 501 }] }, spend))
})

test('owner, duplicate source IDs, money and source revision checks fail closed', () => {
  const archived = { ...state, ledger: [entry] }
  const input = { ...state, revision: 3, sourceRevision: 2, ledger: [], reportSources: [archived] }
  assert.equal(project(input, saved).current.minor, 500)
  assert.ok(project({ ...input, reportSources: [] }, saved).reason)
  assert.throws(() => project({ ...input, ownerId: undefined }, saved))
  assert.throws(() => project({ ...input, ownerId: 'another' }, saved))
  for (const changed of [{ id: 'other', ownerId: 'another' }, { spendMinor: 1.25, id: 'other' },
    { id: 'other', spendMinor: Number.MAX_SAFE_INTEGER }, { date: '2024-03-05' }]) {
    assert.throws(() => project({ ...state, ledger: [entry, { ...entry, ...changed }] }, spend))
  }
})

test('investment value and reported gain are distinct, missing gain is never inferred', () => {
  const observation = { date: '2024-04-11', id: 'p1', currency: 'SGD', gainMinor: null,
    reason: 'No basis', valueMinor: 20000 }
  const input = { ...state, portfolio: { history: [observation,
    { ...observation, id: 'prior', date: '2024-03-15', valueMinor: 10000, gainMinor: 400 }] } }
  assert.equal(project(input, value).delta, 10000)
  assert.equal(project(input, gain).current.reason, 'No basis')
  assert.equal(project(input, gain).delta, null)
})

test('lab uses integer minor units, signed rates and bounded month-end contributions', () => {
  const scenario = { monthlyMinor: 12000, annualBps: 1200, months: 2, currency: 'SGD' }
  assert.deepEqual(simulate(scenario), { currency: 'SGD', depositsMinor: 24000, valueMinor: 24120, changeMinor: 120 })
  assert.equal(simulate({ ...scenario, annualBps: -1200 }).changeMinor, -120)
  assert.equal(simulate({ ...scenario, annualBps: 0 }).changeMinor, 0)
  for (const change of [{ months: -1 }, { months: 241 }, { annualBps: 1.5 }, { monthlyMinor: 0 }, { currency: 'BAD' }])
    assert.throws(() => simulate({ ...scenario, ...change }))
})

test('native performance views use range-specific cash-flow adjusted gains and closing marks', async () => {
  const { performanceViews } = await import('../src/cove/reports/index.mjs')
  const portfolio = { ownerId: state.ownerId, currency: state.currency, revision: 8, asOf: state.asOf }
  function period(start, end, opening, closing, gain) {
    return { start, end, flowIds: ['flow'], coverageIds: ['coverage'], series: [
      { date: start, gain: 0, value: opening, observationIds: ['opening'] },
      { date: end, gain, value: closing, observationIds: ['closing'] }
    ] }
  }
  const views = performanceViews(portfolio, (p, { range, asOf }) => ({
    ...p, range, current: period('2024-03-31', asOf, 200, 350, 50),
    prior: period('2024-02-29', '2024-03-31', 100, 200, 100)
  }))
  assert.equal(Object.keys(views).length, 7)
  const input = { ...state, portfolio: { ...portfolio, performance: views } }
  assert.equal(project(input, gain).current.minor, 50)
  assert.equal(project(input, gain).delta, -50)
  assert.equal(project(input, value).current.minor, 350)
  assert.equal(project(input, value).delta, 150)
  assert.deepEqual(project(input, value).current.points[1].observationIds, ['closing'])
  assert.throws(() => project({ ...state, portfolio: { ...input.portfolio, revision: 9 } }, value))
})

test('January opening week compares to the previous seven dates across year end',()=>{
 const week={start:'2026-01-01',end:'2026-01-07',previousStart:'2025-12-25',previousEnd:'2025-12-31'}
 assert.deepEqual(period(week.end,'1W'),week)
 assert.deepEqual(period(week.end,'1W',week.start),week)
 assert.equal(period(week.end,'1M',week.start).previousStart,'2025-12-01')
})
test('Full admitted label widths render on historical postings and receipt splits',()=>{
 const category='A'.repeat(80)
 const ledger=[{...entry,category},{...entry,id:'txn-b',items:[{amountMinor:500,category}]}]
 assert.equal(project({...state,ledger},{...saved,category}).current.minor,1000)
})
