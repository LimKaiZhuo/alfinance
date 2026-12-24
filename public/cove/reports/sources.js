import { add, day, label, requireValid, token } from './validation.js'

// Derive only from a single authenticated projection. Never enumerate archive
// owners to find one or use the browser clock to choose a reporting month.
export function scopedState(state) {
  const ownerId = state.ownerId ?? state.ledger?.ownerId ?? state.reconciliation?.ownerId ?? state.portfolio?.ownerId
  const asOf = state.asOf ?? state.coverage?.asOf ?? state.portfolio?.asOf
  return { ...state, ownerId, asOf }
}

export function financeRows(source) {
  const { ledger, reconciliation, ownerId } = source
  requireValid((ledger?.ownerId === undefined || ledger.ownerId === ownerId) &&
    (reconciliation?.ownerId === undefined || reconciliation.ownerId === ownerId))
  const rows = ledger?.rows ?? ledger?.transactions ?? ledger
  if (!Array.isArray(reconciliation?.rows)) return rows
  if (ledger?.revision !== undefined) requireValid(ledger.revision === reconciliation.revision)
  requireValid(Array.isArray(rows) && rows.length === reconciliation.rows.length)
  const posted = new Map(rows.map(row => [row.id, row]))
  requireValid(posted.size === rows.length)
  const seen = new Set()
  for (const row of reconciliation.rows) {
    const original = posted.get(row.id)
    requireValid(original && !seen.has(row.id) && row.ownerId === ownerId &&
      (original.ownerId === undefined || original.ownerId === ownerId) &&
      original.date === row.date && original.currency === row.currency &&
      (Object.hasOwn(original, 'amountMinor') ? original.amountMinor : original.amount) === row.amountMinor)
    seen.add(row.id)
  }
  return reconciliation.rows
}

export function performanceView(portfolio, report, range) {
  requireValid(portfolio.ownerId === report.ownerId && portfolio.currency === report.currency)
  const perf = portfolio.performance[range]
  if (perf?.current?.end !== report.end || report.start) return { reason: 'Awaiting performance for this date' }
  requireValid(perf.ownerId === report.ownerId && perf.revision === portfolio.revision &&
    perf.currency === report.currency && perf.range === range)
  const metric = report.kind
  function read(period) {
    requireValid(day(period.start) && day(period.end) && period.start <= period.end)
    const points = period.series.map(p => {
      const minor = p[metric]
      requireValid(day(p.date) && p.date >= period.start && p.date <= period.end &&
        (Number.isSafeInteger(minor) || (minor === null && label(p.reason, 160))))
      return { date: p.date, minor, reason: minor === null ? p.reason : null, observationIds: p.observationIds }
    })
    const last = points.at(-1)
    requireValid(last?.date === period.end && points[0].date === period.start &&
      points.every((p, i) => !i || points[i - 1].date < p.date))
    return { points, minor: last.minor, reason: last.reason, observed: null,
      flowIds: period.flowIds, coverageIds: period.coverageIds }
  }
  const current = read(perf.current), previous = read(perf.prior)
  const delta = current.minor === null || previous.minor === null ? null : add(current.minor, -previous.minor)
  return { dates: { start: perf.current.start, end: perf.current.end,
    previousStart: perf.prior.start, previousEnd: perf.prior.end }, current, previous, delta }
}

// Native reconciliation never promises a marketplace order ID. A transaction
// reference is not an order. Require a corroborated purchase, not a name hit.
export function matchedShopee(rows) {
  const facts = []
  const byId = new Map(rows.map(row => [row.id, row]))
  for (const row of rows) {
    if (!/\bshopee/i.test(row.description) || row.role === 'refund') continue
    if (['wallet-funding', 'wallet-mirror', 'card-payment', 'funding', 'own-transfer'].includes(row.role)) continue
    if (row.role === 'credit' && (row.signals?.includes('refund') ||
        row.flags?.some(flag => flag.includes('refund')))) {
      facts.push({ ownerId: row.ownerId, transactionId: row.id, role: 'refund', status: 'unknown' })
      continue
    }
    const proof = row.evidence?.filter(e => e.ownerId === row.ownerId && token(e.id) &&
      ['supported', 'high'].includes(e.confidence) && ['receipt', 'invoice', 'email', 'wallet'].includes(e.type)) ?? []
    const sourceRefs = proof.map(e => e.id)
    const verified = /^shopee(?:\s+sg|\s+singapore)?$/i.test(row.description.trim()) &&
      row.role === 'purchase' && row.confidence === 'high' && !row.signals?.includes('instalment') &&
      row.spendMinor !== null && row.spendMinor + row.refundedMinor === -row.amountMinor && proof.length > 0
    const fact = { transactionId: row.id, ownerId: row.ownerId, role: 'purchase',
      status: verified ? 'verified' : 'unknown', sourceRefs, orderId: null,
      items: row.items?.map(item => ({ ...item, sourceRefs })) }
    facts.push(fact)
    if (!verified || !row.refundedMinor) continue
    const refunds = row.relatedIds.map(id => byId.get(id)).filter(r => r?.role === 'refund')
    if (refunds.reduce((sum, r) => add(sum, r.amountMinor), 0) !== row.refundedMinor) {
      fact.status = 'unknown'
      continue
    }
    for (const r of refunds) facts.push({ ownerId: row.ownerId, transactionId: r.id, role: 'refund',
      status: 'verified', purchaseId: row.id, sourceRefs: [r.id] })
  }
  return facts
}
