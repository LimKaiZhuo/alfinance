// The ledger authenticates and joins the archive by stable ID. No inference
// from a display category, a posting's sign alone or a matching amount.
const sources = new Set(['human_review','codex_final_auto_v1','codex_verified_auto','codex_verified_auto_v3'])
const states = new Set(['accepted','invalidated','predicted','pending'])
const flows = new Set(['expense','fee','interest','income','internal_transfer','credit_card_payment',
  'cash_withdrawal','refund','adjustment',null])

export function checkHistory(row) {
  const l = row.legacy
  if (l == null) return
  if (row.kind !== 'historical' || !['card','deposit'].includes(l.kind) || !states.has(l.state) ||
      !flows.has(l.flow) || !(sources.has(l.source) || (l.source === null && l.state !== 'accepted')) ||
      (l.state === 'accepted' && (l.revision == null || !l.sourceRef)) ||
      (l.ownerId !== undefined && l.ownerId !== row.ownerId) ||
      (l.sourceRef?.ownerId !== undefined && l.sourceRef.ownerId !== row.ownerId))
    throw new TypeError('Invalid historical posting')
}

export function historicalRole(r, purpose) {
  const {kind, state, flow} = r.legacy
  const debit = r.amountMinor < 0
  if (state !== 'accepted' || !flow) {
    if (debit && purpose === 'funding') return 'funding'
    if (debit && purpose === 'purchase') return 'purchase'
    return 'historical-purpose-held'
  }
  const badSign = (['expense','fee','cash_withdrawal'].includes(flow) && !debit) ||
    (['income','refund'].includes(flow) && debit) ||
    (flow === 'credit_card_payment' && (kind === 'deposit') !== debit)
  if (badSign) return 'historical-sign-conflict'
  const cost = debit && ['expense','fee','interest'].includes(flow)
  if ((purpose === 'purchase' && !cost) || (purpose === 'funding' && cost)) return 'owner-history-conflict'
  if (cost) return 'purchase'
  if (flow === 'internal_transfer') return 'own-transfer'
  if (flow === 'credit_card_payment') return 'card-payment'
  if (flow === 'cash_withdrawal') return 'cash-withdrawal'
  if (flow === 'refund') return 'unlinked-refund'
  if (flow === 'adjustment') return 'unallocated-adjustment'
  return 'historical-noncost'
}

export function historicalCategory(r, decision) {
  if (decision?.category) return decision.category
  if ((!r.legacy || r.legacy.state === 'accepted') && r.category) return r.category
  return /^C\d{3}$/.test(r.originalCategory) ? r.originalCategory : null
}
