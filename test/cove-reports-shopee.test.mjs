import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDefaults, project } from '../public/cove/reports/model.js'

const ownerId = 'test'
const fact = (transactionId, role, extra = {}) => ({
  transactionId, ownerId, role, status: 'verified', sourceRefs: ['doc-' + transactionId], ...extra
})
const row = (id, amountMinor, date = '2024-04-15', currency = 'SGD') => ({
  id, ownerId, date, currency, amountMinor
})
function state(ledger, evidence, complete = true) {
  return { ownerId, currency: 'SGD', asOf: '2024-04-30', revision: 2, ledger,
    reconciliation: { shopee: evidence }, coverage: {
      shopee: { complete, currency: 'SGD', start: '2022-01-01', end: '2024-04-30' }
    } }
}
function read(input) {
  const report = buildDefaults(input).find(r => r.kind === 'shopee')
  assert.equal(report.title, 'Shopee spending')
  return project(input, report)
}
const charge = fact('charge', 'purchase', { orderId: 'a' })
const credit = fact('refund', 'refund', { purchaseId: 'charge' })

test('Shopee uses charges once, matches refund to original cohort and counts distinct orders', () => {
  const ignored = ['wallet', 'receipt', 'instalment', 'transfer', 'duplicate']
  const input = state([row('charge', -600), row('split', -100), row('another', -50), row('refund', 100),
    row('prior', -450, '2023-04-08'), row('march', -500, '2024-03-27'), row('late', 200),
    row('foreign', -50, '2024-04-15', 'USD'), ...ignored.map(id => row(id, -700))],
  [charge, fact('split', 'purchase', { orderId: 'a' }), fact('another', 'purchase', { orderId: 'b' }),
    credit, fact('prior', 'purchase'), fact('march', 'purchase'), fact('late', 'refund', { purchaseId: 'march' }),
    fact('foreign', 'purchase'), ...ignored.map(id => fact(id, id))])
  const before = structuredClone(input)
  const { purchases, current, previous, delta } = read(input)
  const stats = purchases.selected
  assert.equal(stats.orders, 2)
  assert.equal(stats.transactions, 3)
  assert.equal(stats.grossMinor, 750)
  assert.equal(stats.refundMinor, 100)
  assert.equal(stats.netMinor, 650)
  assert.equal(stats.averageMinor, 375)
  assert.equal(current.minor, 650)
  assert.equal(previous.minor, 300)
  assert.equal(delta, 350)
  assert.equal(purchases.months.length, 12)
  assert.equal(purchases.months[0].prior.netMinor, 450)
  assert.equal(purchases.rows[0].charge.refunds[0].fact.sourceRefs[0], 'doc-refund')
  assert.deepEqual(input, before)
})

test('no name inference or missing order substitution, items require reconciled evidence', () => {
  const purchase = { ...row('charge', -600), merchant: 'Shopee', category: 'Unverified' }
  const item = { category: 'Home', amountMinor: 600, sourceRefs: ['proof'] }
  const unknown = read(state([purchase], [fact('charge', 'purchase', { items: [item] })]))
  assert.equal(unknown.purchases.selected.averageMinor, null)
  assert.equal(unknown.purchases.selected.missingOrders, 1)
  assert.equal(unknown.purchases.rows[0].charge.items[0], item)
  for (const bad of [{ ...item, sourceRefs: [] }, { ...item, amountMinor: 300 }]) {
    assert.deepEqual(read(state([purchase], [{ ...charge, items: [bad] }])).purchases.rows[0].charge.items, [])
  }
  assert.ok(read({ ...state([purchase], []), reconciliation: {} }).reason)
  assert.equal(read(state([purchase], [], false)).purchases.selected.netMinor, null)
  assert.throws(() => read(state([purchase], [charge, charge])))
  assert.throws(() => read(state([purchase], [{ ...charge, ownerId: 'another' }])))
})

test('refund conflicts and over-refunds do not reduce spending', () => {
  for (const [amount, refund] of [[100, { ...credit, orderId: 'other' }], [300, credit], [100, { ...credit, purchaseId: 'bad' }]]) {
    const view = read(state([row('charge', -200), row('refund', amount)], [charge, refund]))
    assert.equal(view.purchases.selected.netMinor, 200)
    assert.equal(view.purchases.selected.complete, false)
    assert.equal(view.delta, null)
  }
})

test('invalid currencies cannot silently create complete zeroes', () => {
  assert.throws(() => read(state([row('charge', -200, '2024-04-10', 'sgd')], [charge])))
})

test('full refunds preserve zero observations and frequency with partial coverage', () => {
  const input = state([row('charge', -200), row('refund', 200)], [charge, credit], false)
  const { current, purchases } = read(input)
  assert.equal(current.minor, null)
  assert.equal(current.observed, 0)
  assert.equal(current.entries.length, 1)
  assert.equal(purchases.selected.transactions, 1)
  assert.equal(purchases.selected.netMinor, 0)
})

test('dated unresolved purchases affect only the corresponding cohorts', () => {
  const pending = fact('old', 'purchase', { status: 'unverified' })
  const input = state([row('charge', -200), row('old', -500, '2018-01-01')], [charge, pending])
  const view = read(input)
  assert.equal(view.current.minor, 200)
  assert.equal(view.purchases.months[0].prior.complete, true)
  input.ledger[1].date = '2024-03-20'
  const revised = read(input)
  assert.equal(revised.previous.minor, null)
  assert.equal(revised.current.minor, 200)
  assert.equal(revised.delta, null)
})

test('YoY clips the current partial month and compares leap-month ends', () => {
  const input = state([row('old', -200, '2023-02-27')], [fact('old', 'purchase')])
  input.asOf = '2024-02-15'
  assert.equal(read(input).purchases.months[0].prior.netMinor, 0)
  input.asOf = '2024-02-29'
  assert.equal(read(input).purchases.months[0].prior.netMinor, 200)
})

test('native reconciled postings need corroboration, preserve links and never infer an order from a payment', () => {
  const raw = [row('charge', -400), row('refund', 100), row('wallet', -400)]
  const input = state(raw, undefined)
  input.ledger = { ownerId, revision: 2, rows: raw.map(({ amountMinor, ...r }) => ({ ...r, amount: amountMinor })) }
  const purchase = { ...raw[0], description: 'Shopee', role: 'purchase', confidence: 'high', spendMinor: 300,
    refundedMinor: 100, reference: 'not-an-order-id', relatedIds: ['refund'],
    evidence: [{ ownerId, type: 'receipt', confidence: 'supported', id: 'slip' }] }
  const refund = { ...raw[1], role: 'refund', spendMinor: 0, relatedIds: ['charge'] }
  const wallet = { ...raw[2], description: 'Shopee', role: 'wallet-mirror', spendMinor: 0 }
  input.reconciliation = { ownerId, revision: 2, rows: [purchase, refund, wallet] }
  const view = read(input)
  assert.equal(view.current.minor, 300)
  assert.equal(view.purchases.selected.orders, 0)
  assert.equal(view.purchases.selected.missingOrders, 1)
  assert.equal(view.purchases.rows[0].charge.row.evidence[0].id, 'slip')
  purchase.evidence = []
  assert.equal(read(input).current.minor, null)
  input.ledger.revision = 3
  assert.throws(() => read(input))
})

test('native unknown refund can affect an earlier purchase cohort', () => {
  const r = { ...row('unlinked', 100), role: 'credit', description: 'Shopee', spendMinor: 0,
    confidence: 'review', signals: ['refund'], flags: ['unlinked-refund'] }
  const input = state([r], undefined)
  input.reconciliation = { ownerId, rows: [r] }
  assert.equal(read(input).previous.minor, null)
})

test('native null amount and transactions alias hold totals without losing the report', () => {
  const r = { ...row('held', null), role: 'unknown', description: 'Shopee', spendMinor: null,
    confidence: 'review', reasons: ['missing-posting-facts'] }
  const input = state([r], undefined)
  input.reconciliation = { ownerId, rows: [r] }
  assert.equal(read(input).current.minor, null)
  input.ledger = { ownerId, transactions: [r] }
  assert.equal(read(input).current.minor, null)
})

test('native transaction alias uses matched economic postings', () => {
  const r = { ...row('cost', -100), role: 'purchase', description: 'Shopee', spendMinor: 100,
    confidence: 'high', refundedMinor: 0, evidence: [{ id: 'proof', ownerId, type: 'receipt', confidence: 'high' }] }
  const input = state([r], undefined)
  input.reconciliation = { ownerId, rows: [r] }
  input.ledger = { ownerId, transactions: [r] }
  assert.equal(read(input).current.minor, 100)
})
