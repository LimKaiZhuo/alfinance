import { historicalCategory } from './history.mjs'
import { compare, group, has, inputs, key, norm, text } from './input.mjs'
import { complete, fee, flag, flows, refunds, reimburse } from './flows.mjs'
import { describeEvidence, match, merchant } from './evidence.mjs'

const reusable = r => r.role === 'purchase' && !!r.accountId && !r.legacy && !r.signals.length && merchant(r.description)
  && !/PAYPAL|SHOPEE|AMAZON|GRAB|APPLE|GOOGLE|MARKET|MART|PAYNOW/.test(norm(r.description))
const ruleKey = (r, name) => key(r.accountId, r.currency, norm(name))
const classified = c => text(c) && !/^(?:C\d{3}|Unknown|Unclassified|Split pending)$/i.test(c.trim())

function mappingsFor(input) {
  const rules = new Map(input.rules.map(m => [m.id, m]))
  const byId = new Map(input.rows.map(r => [r.id, r]))
  for (const [target, d] of input.latest) {
    const id = key('remember', target)
    const prior = rules.get(id)
    if (prior && prior.revision > d.revision) continue
    const r = byId.get(target)
    // A revocation can arrive after the source posting left this window.
    if (!r && prior && d.remember === true && prior.category === d.category) continue
    rules.delete(id)
    if (r && d.remember === true && classified(d.category) && reusable(r)) {
      rules.set(id, {id, ownerId: r.ownerId, accountId: r.accountId, currency: r.currency,
        merchant: r.description, category: d.category, revision: d.revision, sourceRef: d.sourceRef,
        transactionId: r.id, decisionId: d.id})
    }
  }
  const mappings = [...rules.values()].sort(compare)
  return {mappings, byMerchant: group(mappings, m => ruleKey(m, m.merchant))}
}

function classify(r, docs, decision, rules) {
  const inherited = r.kind === 'historical' ? historicalCategory(r, decision) : r.category
  r.items = []
  r.category = null
  r.mappingIds = []
  r.decision = decision ? {id: decision.id, revision: decision.revision, sourceRef: decision.sourceRef,
    ownerId: decision.ownerId} : null
  const categories = docs.filter(e => !['alert', 'settlement', 'waiver'].includes(e.type))
  const splits = categories.filter(e => e.items.length).map(e => e.items)
  const labels = new Set(categories.map(e => e.category).filter(classified))
  const conflict = splits.some(xs => key(xs) !== key(splits[0])) || labels.size > 1 ||
    (labels.size && splits.some(xs => xs.some(i => !labels.has(i.category))))
  const options = reusable(r) ? rules.get(ruleKey(r, r.description)) ?? [] : []
  function label(category, reason) {
    r.category = category
    r.reasons.push(reason)
  }
  if (r.kind === 'historical') {
    // An owner correction can change the category without retyping the cash
    // movement. Never leak draft labels through evidence or remembered rules.
    label(inherited, decision?.category ? 'owner-category' :
      r.legacy && r.legacy.state !== 'accepted' ? 'history-' + r.legacy.state :
      r.reason === 'recovered' ? 'recovered' : classified(inherited) ? 'imported-category' :
      r.reason ?? 'unclassified')
    if (r.legacy?.state === 'accepted') r.reasons.push(r.legacy.source, r.legacy.flow ?? 'flow-unconfirmed')
  } else if (r.role !== 'purchase') {
    if (r.role === 'unresolved') flag(r, 'confirm-purpose')
    if (decision?.category) label(decision.category, 'owner-category')
    else if (!['unknown','unresolved'].includes(r.role)) label(r.role, 'posting-role')
  } else if (decision?.category) label(decision.category, 'owner-category')
  else if (conflict) flag(r, 'conflicting-evidence')
  else if (fee(r)) label('Fees', 'fee-signal')
  else if (splits.length && r.spendMinor === -r.amountMinor) {
    r.items = splits[0]
    const parts = new Set(r.items.map(i => i.category))
    label(parts.size === 1 ? r.items[0].category : 'Split', 'balanced-items')
    if (r.items.some(i => !classified(i.category))) flag(r, 'unclassified-items')
  } else if (labels.size) label([...labels][0], 'evidence-category')
  else if (classified(inherited)) label(inherited, 'imported-category')
  else if (has(r, 'premium')) label('Insurance', 'premium-signal')
  else if (options.length) {
    r.mappingIds = options.map(m => m.id)
    if (new Set(options.map(m => m.category)).size > 1) flag(r, 'conflicting-mappings')
    else label(options[0].category, 'approved-mapping')
  }
  if (!classified(r.category)) r.reasons.push('category-unconfirmed')
  if (!r.primaryEvidenceId) r.reasons.push('no-confirmed-evidence')
  if (r.spendMinor === null) r.reasons.push('allocation-held')
  if (decision?.expected === false) flag(r, 'owner-flagged')
}

function anomalies(rows, latest) {
  const purchases = rows.filter(r => complete(r) && r.accountId && r.amountMinor < 0 &&
    (r.role === 'purchase' || r.role === 'card-payment'))
  const seen = group(purchases, r => key(r.accountId, r.currency, r.date, r.amountMinor,
    r.role === 'card-payment' ? r.role : norm(r.description)))
  const history = new Map()
  for (const list of seen.values()) {
    for (const r of list) {
      if (latest.get(r.id)?.expected === true) continue
      if (list.length > 1 && (r.role === 'card-payment' || merchant(r.description))) flag(r, 'possible-repeat')
      if (r.role === 'purchase' && fee(r) && r.spendMinor > 0) flag(r, 'fee-charge')
    }
  }
  for (const r of purchases.sort((a,b) => a.date.localeCompare(b.date) || compare(a,b))) {
    if (r.role !== 'purchase' || !merchant(r.description) || !r.spendMinor) continue
    const k = ruleKey(r, r.description)
    const prev = history.get(k) ?? []
    if (prev.length === 3 && -r.amountMinor >= 2 * Math.max(...prev) && latest.get(r.id)?.expected !== true)
      flag(r, 'amount-spike')
    history.set(k, [...prev, -r.amountMinor].slice(-3))
  }
}

const urgent = new Set(['historical-sign-conflict','owner-history-conflict','owner-flagged', 'excess-reimbursement', 'excess-refund', 'group-refund',
  'possible-repeat', 'missing-posting-facts', 'conflicting-evidence', 'ambiguous-transfer'])
const advisory = new Set(['fee-charge', 'amount-spike', 'unclassified-items'])
const priority = code => urgent.has(code) ? 1 : advisory.has(code) ? 3 : 2

export function reconcile({ledger, evidence, decisions, mappings}) {
  const input = inputs({ledger, evidence, decisions, mappings})
  const {rows, proofs, latest, ownerId, revision} = input
  flows(rows, latest)
  const result = match(rows, proofs, latest)
  refunds(rows)
  reimburse(rows, result.links, new Map(proofs.map(e => [e.id, e])))
  const rules = mappingsFor(input)
  for (const r of rows) {
    const d = latest.get(r.id)
    classify(r, describeEvidence(r, result, d), d, rules.byMerchant)
  }
  anomalies(rows, latest)
  const exceptions = []
  for (const r of rows) {
    r.confidence = r.flags.some(f => !advisory.has(f)) ? 'review' :
      r.primaryEvidenceId || r.relatedIds.length || r.mappingIds.length || classified(r.category) ? 'high' : 'unconfirmed'
    if (!r.flags.length) continue
    r.flags.sort((a,b) => priority(a) - priority(b) || a.localeCompare(b))
    exceptions.push({id: r.id, transactionId: r.id, ownerId, revision: r.revision, sourceRef: r.sourceRef,
      priority: priority(r.flags[0]), reason: r.flags[0], flags: [...r.flags]})
  }
  exceptions.sort((a,b) => a.priority - b.priority || compare(a,b))
  return structuredClone({ownerId, revision, rows, mappings: rules.mappings, exceptions,
    unmatched: result.unmatched.sort(compare)})
}
