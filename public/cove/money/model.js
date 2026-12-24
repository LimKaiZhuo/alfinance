import { currencyCode, isDay, list, singleOwner } from '../shell/view.js'

const periodOf = r => /^\d{4}-(0[1-9]|1[0-2])$/.test(r.period) ? r.period
  : isDay(r.date) ? r.date.slice(0,7) : null
const labelOf = x => typeof x === 'string' ? x : x?.type ?? x?.label ?? x?.kind
const open = new Set(['missing','unmatched','ambiguous','unresolved','partial','review','conflict','pending'])
const settled = new Set(['matched','confirmed','verified','resolved'])
export function moneyData(state) {
  const ledger = state.ledger ?? {}
  const raw = Array.isArray(ledger) ? ledger : list(ledger.rows ?? ledger.transactions)
  const candidate = state.reconciliation ?? {}
  // A reconciliation is an overlay on one exact ledger revision. Reject the
  // entire overlay rather than mixing current postings and stale detail.
  const index = new Map(raw.map(row => [row.id,row]))
  const matches = list(candidate.rows)
  const aligned = singleOwner([ledger,candidate]) && ['ownerId','revision'].every(key => ledger[key] == null || candidate[key] === ledger[key])
    && (!Array.isArray(candidate.rows) || (matches.length === raw.length &&
      new Set(matches.map(m => m.id)).size === raw.length && matches.every(m => {
        const original = index.get(m.id)
        return original && m.ownerId === candidate.ownerId && m.revision === (original.revision ?? null)
          && m.date === original.date && m.currency === original.currency
          && m.amountMinor === (Object.hasOwn(original,'amountMinor') ? original.amountMinor : original.amount)
      })))
  const rec = aligned ? candidate : {}
  const rows = rec.rows ? matches : raw
  const cycles = new Map(list(ledger.statements ?? ledger.coverage?.cycles)
    .filter(s=>s.id && isDay(s.end)).map(s=>[s.id,s.end.slice(0,7)]))
  const byTransaction = new Map()
  for (const item of list(rec.exceptions)) {
    const key = item.transactionId ?? item.rowId
    if (!byTransaction.has(key)) byTransaction.set(key, [])
    byTransaction.get(key).push(item)
  }
  const entries = rows.map(row => {
    const id = row.id ?? row.transactionId
    const issues = id ? byTransaction.get(id) ?? [] : []
    byTransaction.delete(id)
    const status = String(row.matchStatus ?? row.status ?? '').toLowerCase()
    const evidence = list(row.evidence).map(labelOf).filter(Boolean)
    const flags = [...new Set([...list(row.flags), ...issues.flatMap(i => i.flags ?? [i.reason ?? i.type ?? 'Review'])])]
    if (row.historyConflict) flags.push('Conflicting history')
    const needsReview = !!flags.length || !!row.security || open.has(status)
    const sources = [...new Set(evidence)]
    // A single transaction contributes its amount only once, even with multiple proofs.
    const primary = list(row.evidence).find(e => e.role === 'primary')
    const source = primary?.type ?? (sources.length > 1 ? 'Multiple sources' : sources[0])
    const target = source || (row.reason === 'Matched postings' || row.relatedIds?.length ? 'Matched postings' :
      settled.has(status) ? 'Matched' : !row.evidence ? 'Not evaluated' : 'No evidence')
    const amount = Object.hasOwn(row,'amountMinor') ? row.amountMinor : row.amount
    const original = index.get(id) ?? row
    const statement = list(original.sourceRefs).find(ref=>cycles.has(ref.sourceId))
    const period = statement ? cycles.get(statement.sourceId) : periodOf(original)
    return {row, original, id, issues, flags, evidence, target, needsReview, period,
      bank:row.bank || row.accountLabel || 'Statement', currency:row.currency,
      amount:Number.isSafeInteger(amount) ? amount : null}
  })
  const unmatched = [...list(rec.unmatched ?? ledger.unmatched), ...[...byTransaction.values()].flat()]
  const periods = [...new Set(entries.map(x => x.period).filter(Boolean))].sort().reverse()
  const missing = entries.filter(x => !x.period || !currencyCode(x.currency) || x.amount == null)
  const warning = !aligned && state.reconciliation ? 'Reconciliation unavailable. Check the ledger revision.' : null
  return {entries, periods, missing, unmatched, warning, categories:list(ledger.categories ?? state.categories)}
}

// A bipartite Sankey. Scale is common to both banks and evidence. Extra space
// between nodes never changes a ribbon's monetary thickness.
export function flowLayout(entries) {
  if (!entries.length) return null
  const currency = entries[0].currency
  const direction = Math.sign(entries[0].amount)
  const left = new Map(), right = new Map()
  let total = 0
  for (const entry of entries) {
    const {bank, target, amount} = entry
    if (!currencyCode(currency) || currency !== entry.currency || !Number.isSafeInteger(amount)
        || !amount || Math.sign(amount) !== direction) return null
    total += Math.abs(amount)
    if (!Number.isSafeInteger(total)) return null
    if (!left.has(bank)) left.set(bank, {label:bank, amount:0, groups:new Map()})
    if (!right.has(target)) right.set(target, {label:target, amount:0})
    const from = left.get(bank), to = right.get(target)
    from.amount += Math.abs(amount)
    to.amount += Math.abs(amount)
    if (!from.groups.has(target)) from.groups.set(target, {from, to, amount:0, entries:[]})
    const link = from.groups.get(target)
    link.amount += Math.abs(amount)
    link.entries.push(entry)
  }
  const count = Math.max(left.size, right.size)
  const height = count === 1 ? 44 : Math.max(128, 40 * count)
  const scale = (height - (count - 1) * 12) / total
  for (const nodes of [left, right]) {
    let y = 0
    for (const node of nodes.values()) {
      node.y = node.next = y
      node.height = node.amount * scale
      y += node.height + (height - total * scale) / Math.max(1, nodes.size - 1)
    }
  }
  const links = []
  for (const from of left.values()) {
    for (const target of right.keys()) {
      const link = from.groups.get(target)
      if (!link) continue
      const size = link.amount * scale
      links.push({...link, y1:from.next, y2:link.to.next, size})
      link.to.next += size
      from.next += size
    }
  }
  return {height, total, currency, links, left:[...left.values()], right:[...right.values()]}
}
