import { group, key, has, days, sum } from './input.mjs'
import { historicalRole } from './history.mjs'

export const movement = r => has(r, 'payment', 'cardPayment', 'wallet', 'transfer', 'paynow', 'instalment', 'funding')
export const fee = r => r.legacy
  ? r.legacy.state === 'accepted' && r.amountMinor < 0 && ['fee','interest'].includes(r.legacy.flow)
  : has(r, 'fee', 'late', 'interest')
export const complete = r => r.date && r.currency && r.amountMinor !== null

export function flag(row, code) {
  if (!row.flags.includes(code)) row.flags.push(code)
}

function relate(a, b) {
  a.relatedIds.push(b.id)
  b.relatedIds.push(a.id)
}

function assign(r, role) {
  r.role = role
  r.spendMinor = 0
  r.reasons.push(role)
}

function transferKind(a, b) {
  if (!a.accountId || !b.accountId || a.accountId === b.accountId ||
    fee(a) || fee(b) || has(a, 'refund', 'tax', 'instalment', 'waiver') ||
    has(b, 'refund', 'tax', 'instalment', 'waiver')) return
  const span = days(a.date, b.date)
  const ref = a.reference && a.reference === b.reference
  if (a.reference && b.reference && !ref) return
  if (b.amountMinor < 0) {
    // Wallet purchase mirrored by a card or bank debit. Keep the statement leg.
    if (b.kind === 'wallet' && ['deposit', 'card'].includes(a.kind) && ref && span <= 3 &&
      !has(a, 'funding', 'payment', 'cardPayment', 'transfer', 'paynow') &&
      !has(b, 'funding', 'transfer', 'payment', 'cardPayment'))
      return 'wallet-mirror'
    return
  }
  if (a.kind === 'deposit' && b.kind === 'card' && a.bank && a.bank === b.bank &&
    has(a, 'payment', 'cardPayment') && has(b, 'payment', 'cardPayment') &&
    (ref || has(a, 'cardPayment')) && span <= 4) return 'card-payment'
  if (!ref || span > 2) return
  if (b.kind === 'wallet' && has(a, 'wallet', 'funding') && has(b, 'funding')) return 'wallet-funding'
  if (a.kind === 'deposit' && b.kind === 'deposit' && has(a, 'transfer', 'paynow') &&
    has(b, 'transfer', 'paynow') && !has(a, 'payment', 'cardPayment') &&
    !has(b, 'payment', 'cardPayment')) return 'own-transfer'
}

// Test both degrees on the original graph before excluding either leg. Never
// consume the first matching amount when several postings could explain it.
function pair(rows, latest) {
  const credits = group(rows.filter(r => r.amountMinor > 0), r => key(r.currency, r.amountMinor))
  const wallets = group(rows.filter(r => r.kind === 'wallet' && r.amountMinor < 0 && r.reference),
    r => key(r.currency, r.amountMinor, r.reference))
  const edges = []
  for (const a of rows) {
    if (a.amountMinor >= 0) continue
    const positive = movement(a) ? credits.get(key(a.currency, -a.amountMinor)) : []
    const mirrors = wallets.get(key(a.currency, a.amountMinor, a.reference))
    for (const b of [...positive ?? [], ...mirrors ?? []]) {
      const role = transferKind(a, b)
      if (role) edges.push({a, b, role})
    }
  }
  const degree = group(edges.flatMap(({a, b}) => [a, b]), r => r.id)
  for (const {a, b, role} of edges) {
    const purpose = latest.get(a.id)?.purpose
    const conflict = role === 'wallet-mirror' ? purpose === 'funding' : purpose === 'purchase'
    if (conflict || degree.get(a.id).length !== 1 || degree.get(b.id).length !== 1) {
      for (const r of [a,b]) {
        flag(r, 'ambiguous-transfer')
        if (r.amountMinor < 0) r.spendMinor = null
      }
      continue
    }
    relate(a, b)
    if (role === 'wallet-mirror') a.reasons.push('wallet-purchase')
    else assign(a, role)
    assign(b, role)
  }
}

export function refunds(rows) {
  const debits = group(rows.filter(r => !r.legacy && r.role === 'purchase' && r.spendMinor !== null && r.reference && r.accountId),
    r => key(r.currency, r.reference, r.accountId))
  const candidates = []
  for (const r of rows) {
    if (r.role !== 'credit' || !has(r, 'refund', 'tax', 'waiver')) continue
    if (has(r,'cardPayment','payment','funding')) { flag(r,'unlinked-refund'); continue }
    const choices = (debits.get(key(r.currency, r.reference, r.accountId)) ?? []).filter(d =>
      d.date <= r.date && (!has(r, 'tax') || has(d, 'tax')) && (!has(r, 'waiver') || fee(d)) &&
      (!fee(r) || ['fee','late','interest'].some(t => has(d,t) && has(r,t))))
    if (choices.length !== 1) {
      flag(r, choices.length ? 'ambiguous-refund' : 'unlinked-refund')
      continue
    }
    candidates.push({debit: choices[0], credit: r})
  }
  for (const list of group(candidates, x => x.debit.id).values()) {
    const d = list[0].debit
    const total = sum(list, x => x.credit.amountMinor)
    if (total > BigInt(-d.amountMinor)) {
      for (const row of [d, ...list.map(x => x.credit)]) flag(row, 'excess-refund')
      continue
    }
    d.refundedMinor = Number(total)
    d.spendMinor -= d.refundedMinor
    d.reasons.push('refund-applied')
    for (const {credit} of list) {
      relate(d, credit)
      assign(credit, fee(d) ? 'fee-credit' : 'refund')
    }
  }
}

export function flows(rows, latest) {
  for (const r of rows) {
    Object.assign(r, {relatedIds: [], reasons: [], flags: [], refundedMinor: 0, outstandingMinor: 0,
      spendMinor: null, role: 'unknown'})
    if (!complete(r)) {
      flag(r, 'missing-posting-facts')
      continue
    }
    if (r.legacy) {
      const role = historicalRole(r, latest.get(r.id)?.purpose)
      if (role === 'purchase') {
        r.role = role
        r.spendMinor = -r.amountMinor
      } else if (['own-transfer','card-payment','cash-withdrawal','funding','historical-noncost'].includes(role)) {
        assign(r, role)
      } else {
        r.reasons.push(role)
        if (role !== 'historical-purpose-held') flag(r, role)
      }
      continue
    }
    if (r.kind === 'historical' && latest.get(r.id)?.category &&
        ['Income','Transfer','Savings','Investment'].includes(r.originalCategory)) {
      flag(r,'owner-history-conflict')
      continue
    }
    if(r.kind==='historical'&&(!r.category||/^(C\d{3}|Unknown|Unclassified)$/.test(r.category))){
      r.reasons.push('historical-purpose-held')
      continue
    }
    r.role = r.amountMinor > 0 ? 'credit' : 'purchase'
    r.spendMinor = Math.max(0, -r.amountMinor)
  }
  // A restored posting already has an authoritative flow. It must not
  // consume a statement leg through heuristic movement matching.
  const usable = rows.filter(r => !r.legacy && complete(r))
  pair(usable, latest)
  for (const r of usable) {
    if (r.role !== 'purchase' || r.flags.length || r.reasons.includes('wallet-purchase')) continue
    const purpose = latest.get(r.id)?.purpose
    if (r.kind === 'historical' && ['Income', 'Transfer', 'Savings', 'Investment'].includes(r.category))
      assign(r, 'historical-noncost')
    else if (movement(r) && (!fee(r)||purpose==='funding')) {
      if (purpose === 'funding') assign(r, 'funding')
      else if (purpose !== 'purchase') {
        r.role = 'unresolved'
        r.spendMinor = null
      } else r.reasons.push('confirmed-purchase')
    }
  }
}

// A group bill changes personal cost only once. Settlement records must also
// have a unique bank leg, a matching bill and room in the remaining balance.
export function reimburse(rows, links, proofs) {
  const bills = new Map(), pending = []
  for (const r of rows) {
    const bill = links.get(r.id)?.[0]
    if (bill?.type !== 'tabby') continue
    bills.set(bill.id, r)
    if (r.refundedMinor || r.flags.includes('excess-refund')) {
      r.spendMinor = r.outstandingMinor = null
      flag(r, 'group-refund')
    } else {
      r.spendMinor = bill.shareMinor
      r.outstandingMinor = bill.totalMinor - bill.shareMinor
      r.reasons.push('personal-share')
    }
  }
  for (const r of rows) {
    const payment = links.get(r.id)?.[0]
    if (payment?.type !== 'settlement') continue
    const bill = proofs.get(payment.billId), charge = bills.get(payment.billId)
    if (r.role !== 'credit' || !charge || charge.outstandingMinor === null || bill.currency !== payment.currency ||
        (payment.paidBy !== null && payment.paidBy !== 'other') ||
        payment.date < bill.date || r.date < charge.date) {
      flag(r, 'unverified-settlement')
      continue
    }
    pending.push({payment, charge, r})
  }
  for (const groupRows of group(pending, x => x.charge.id).values()) {
    const d = groupRows[0].charge
    const total = sum(groupRows, x => x.payment.totalMinor)
    if (total > BigInt(d.outstandingMinor)) {
      for (const row of [d, ...groupRows.map(x => x.r)]) flag(row, 'excess-reimbursement')
      continue
    }
    d.outstandingMinor -= Number(total)
    for (const {r} of groupRows) {
      assign(r, 'reimbursement')
      relate(d, r)
    }
  }
}
