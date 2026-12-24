import { matchedShopee } from './sources.js'
import { add, currencies, day, iso, label, requireValid, token } from './validation.js'

const refs = list => Array.isArray(list) && list.length > 0 && list.length <= 32 && list.every(token)
const monthStart = (date, offset) => iso(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - offset, 1))
const monthEnd = (date, offset) => iso(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - offset + 1, 0))

// Only reconciled economic purchases may contribute. Funding and supporting
// evidence are never treated as charges. Refunds reduce the original cohort.
export function shopee(source, ledger, report, dates) {
  const evidence = source.reconciliation?.shopee ??
    (source.reconciliation?.rows ? matchedShopee(ledger) : undefined)
  if (!Array.isArray(evidence)) return { reason: 'Awaiting verified Shopee reconciliation' }
  const indexed = new Map(), seen = new Set(), charges = new Map(), refunds = []
  const { ownerId, currency, end } = report
  for (const row of ledger) {
    requireValid(row && token(row.id) && !indexed.has(row.id) && day(row.date) && currencies.has(row.currency) &&
      (row.ownerId === undefined || row.ownerId === ownerId))
    indexed.set(row.id, row)
  }
  const unresolved = []
  function flag(fact, row) {
    // A refund with no reliable target may affect any earlier cohort.
    const date = fact.role === 'refund' ? indexed.get(fact.purchaseId)?.date : row?.date
    unresolved.push(date)
  }
  for (const fact of evidence) {
    requireValid(fact && fact.ownerId === ownerId && token(fact.transactionId) && !seen.has(fact.transactionId))
    seen.add(fact.transactionId)
    const row = indexed.get(fact.transactionId)
    if (!row) { flag(fact, row); continue }
    if (row.date > end || row.currency !== currency) continue
    if (fact.status !== 'verified' || !refs(fact.sourceRefs)) { flag(fact, row); continue }
    if (['wallet', 'receipt', 'instalment', 'transfer', 'duplicate'].includes(fact.role)) continue
    if (!Number.isSafeInteger(row.amountMinor)) { flag(fact, row); continue }
    if (row.role && (row.role !== fact.role || row.confidence === 'review' || row.spendMinor === null)) {
      flag(fact, row)
      continue
    }
    if (fact.role === 'refund' && row.amountMinor > 0) {
      refunds.push({ row, fact })
    } else if (fact.role === 'purchase' && row.amountMinor < 0) {
      const orderId = token(fact.orderId) ? fact.orderId : null
      const grossMinor = -row.amountMinor
      const items = fact.items
      const verifiedItems = Array.isArray(items) && items.length > 0 && items.length <= 150 &&
        items.every(i => i && label(i.category, 80) && refs(i.sourceRefs) &&
          Number.isSafeInteger(i.amountMinor) && i.amountMinor > 0) &&
        items.reduce((sum, i) => add(sum, i.amountMinor), 0) === grossMinor
      charges.set(row.id, { row, fact, grossMinor, orderId, refunds: [], refundMinor: 0,
        items: verifiedItems ? items : [] })
    } else flag(fact, row)
  }
  for (const refund of refunds) {
    const charge = charges.get(refund.fact.purchaseId)
    if (!charge || refund.row.date < charge.row.date ||
        (charge.orderId && refund.fact.orderId != null && refund.fact.orderId !== charge.orderId)) {
      flag(refund.fact, refund.row)
      continue
    }
    charge.refunds.push(refund)
    charge.refundMinor = add(charge.refundMinor, refund.row.amountMinor)
  }
  const rows = []
  for (const charge of charges.values()) {
    if (charge.refundMinor > charge.grossMinor) {
      for (const refund of charge.refunds) flag(refund.fact, refund.row)
      charge.refunds = []
      charge.refundMinor = 0
    }
    rows.push({ id: charge.row.id, ownerId, date: charge.row.date, currency, category: 'Shopee',
      spendMinor: charge.grossMinor - charge.refundMinor, charge })
  }
  const span = source.coverage?.shopee
  const unknownCount = (start, finish) => unresolved.filter(date => !date || (date >= start && date <= finish)).length
  function coverage(start, finish) {
    return { ...span, complete: span?.complete === true && span.currency === currency &&
      day(span.start) && day(span.end) && span.start <= start && span.end >= end && !unknownCount(start, finish) }
  }
  function summary(start, finish) {
    const selected = rows.filter(r => r.date >= start && r.date <= finish)
    const orders = new Set()
    let grossMinor = 0, refundMinor = 0, missingOrders = 0
    for (const { charge } of selected) {
      grossMinor = add(grossMinor, charge.grossMinor)
      refundMinor = add(refundMinor, charge.refundMinor)
      if (charge.orderId) orders.add(charge.orderId)
      else missingOrders++
    }
    const { complete } = coverage(start, finish)
    const available = complete || selected.length > 0
    const netMinor = available ? grossMinor - refundMinor : null
    const averageMinor = missingOrders || !orders.size ? null : Math.round(grossMinor / orders.size)
    return { start, end: finish, complete, netMinor, grossMinor: available ? grossMinor : null,
      refundMinor: available ? refundMinor : null, transactions: available ? selected.length : null,
      orders: available ? orders.size : null, missingOrders, averageMinor,
      reason: complete ? null : 'Partial coverage', averageReason: averageMinor !== null ? null :
        missingOrders ? 'Missing order IDs' : 'No verified orders' }
  }
  const anchor = new Date(end)
  const months = Array.from({ length: 12 }, (_, i) => {
    const start = monthStart(anchor, i)
    const finish = i ? monthEnd(anchor, i) : end
    const priorEnd = finish === monthEnd(anchor, i) ? monthEnd(anchor, i + 12) :
      monthStart(anchor, i + 12).slice(0, 8) + finish.slice(-2)
    return { current: summary(start, finish), prior: summary(monthStart(anchor, i + 12), priorEnd) }
  })
  return { rows, coverage, months, unknown: unknownCount(dates.start, dates.end), selected: summary(dates.start, dates.end) }
}
