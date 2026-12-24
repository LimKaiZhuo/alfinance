import { compare, days, group, has, key, norm } from './input.mjs'
import { complete, flag, fee } from './flows.mjs'

const types = ['settlement', 'tabby', 'receipt', 'invoice', 'wallet', 'instalment', 'waiver', 'alert', 'email', 'screenshot']
const generic = new Set(['BANKPOSTING','CARDPOSTING','TAXAUTHORITY','WALLETACTIVITY','CARDORGIROPAYMENT',
  'PAYNOW','BANKTRANSFER','INTEREST','PRIVATETRANSFER','IMPORTEDENTRY','TRANSFER','UNKNOWN','PAYMENT','WALLET','SHOPEE','SHOPEESG','GRAB','GRABPAY','PAYLAH','AMAZON','PAYPAL'])
export const merchant = s => norm(s).length >= 4 && !generic.has(norm(s))

function compatible(e, r, mirror) {
  const scope = leg => leg && (!e.accountId || e.accountId === leg.accountId) &&
    (!e.bank || e.bank === leg.bank) && (!e.transactionId || e.transactionId === leg.id)
  if ((!scope(r) && !scope(mirror)) || e.reference && e.reference !== r.reference ||
      r.flags.includes('ambiguous-transfer') || r.role === 'wallet-mirror') return false
  // Do not acknowledge an evidence link against a quarantined posting.
  if (r.legacy && (r.role === 'unknown' || r.legacy.state !== 'accepted')) return false
  if (e.type === 'settlement') return r.kind==='deposit' && r.role === 'credit' && !fee(r)
    && has(r, 'transfer', 'paynow') && !has(r, 'tax', 'refund', 'waiver', 'payment', 'wallet', 'cardPayment', 'funding', 'instalment')
  if (e.type === 'waiver') return r.amountMinor > 0 && fee(r) && has(r, 'refund', 'waiver')
  if (e.type === 'alert') return r.amountMinor < 0
  if(e.type==='instalment'&&r.role==='unresolved')
    return has(r,'instalment')&&!!(e.reference||e.transactionId)
  if (e.type === 'wallet' && r.role === 'unresolved') return has(r, 'wallet') &&
    !has(r, 'funding', 'transfer', 'payment', 'cardPayment', 'paynow', 'instalment')
  return r.role === 'purchase' && (e.type !== 'tabby' || !fee(r))
}

function candidates(e, rows, mirrors) {
  const choices = []
  for (const r of rows) {
    if (!compatible(e, r, mirrors.get(r.id))) continue
    const gap = Math.min(days(e.date, r.date), days(e.date, r.purchaseDate ?? r.date))
    if (gap > 6) continue
    const exact = e.reference || e.transactionId
    if (exact || (gap <= 3 && !['settlement', 'waiver', 'alert'].includes(e.type)
        && merchant(e.merchant) && norm(e.merchant) === norm(r.description)))
      choices.push({r, basis: e.reference ? 'reference' : e.transactionId ? 'transaction-id' : 'merchant'})
  }
  return choices
}

export function match(rows, proofs, latest) {
  const index = group(rows.filter(complete), r => key(r.currency, Math.abs(r.amountMinor)))
  const mirrors = new Map(rows.filter(r => r.role === 'wallet-mirror').map(r => [r.relatedIds[0], r]))
  // Establish a uniquely itemised wallet purchase before evaluating linked
  // group bills. Keep the candidate set fixed during this first pass.
  for(const r of rows){
    if(r.role!=='unresolved'||!has(r,'wallet')||!r.reference)continue
    const peers=index.get(key(r.currency,Math.abs(r.amountMinor)))??[]
    if(peers.some(p=>p.id!==r.id&&p.amountMinor===r.amountMinor&&p.reference===r.reference&&
      p.kind!=='wallet'&&days(p.date,r.date)<=3))flag(r,'ambiguous-transfer')
  }
  const purchases=new Set()
  for(const e of proofs){
    if(e.type!=='wallet'||!e.items.length||!e.date||!e.currency||
      !['supported','high'].includes(e.confidence))continue
    const options=candidates(e,index.get(key(e.currency,e.totalMinor))??[],mirrors)
    if(options.length===1&&options[0].r.role==='unresolved'&&!latest.get(options[0].r.id)?.primaryEvidenceId)
      purchases.add(options[0].r)
  }
  for(const r of purchases){
    r.role='purchase';r.spendMinor=-r.amountMinor;r.reasons.push('wallet-items')
  }
  const unmatched = [], proposed = [], links = new Map(), basis = new Map()
  const decisions = group([...latest.values()].filter(d => d.primaryEvidenceId), d => d.primaryEvidenceId)
  for (const e of proofs) {
    let reason
    if (!types.includes(e.type)) reason = 'unsupported-type'
    else if (!e.date || !e.currency || !e.totalMinor) reason = 'missing-evidence-facts'
    else if (!['supported', 'high'].includes(e.confidence)) reason = 'uncertain'
    else if (e.type === 'tabby' && e.paidBy === 'other') reason = 'paid-by-other'
    if (reason) {
      unmatched.push({...e, reason, candidateIds: []})
      continue
    }
    const options = candidates(e, index.get(key(e.currency, e.totalMinor)) ?? [], mirrors)
    const choices = decisions.has(e.id)
      ? options.filter(o => decisions.get(e.id).some(d => d.target === o.r.id)) : options
    if (choices.length === 1) proposed.push({e, ...choices[0]})
    else {
      for (const {r} of choices) {
        flag(r, 'ambiguous-evidence')
        if(e.type==='tabby')r.outstandingMinor=r.spendMinor=null
      }
      unmatched.push({...e, reason: choices.length ? 'ambiguous-evidence' : 'awaiting-posting',
        candidateIds: choices.map(x => x.r.id)})
    }
  }
  // One primary flow per posting. Distinct documents corroborate that flow.
  // Multiple bills or settlements cannot be stacked on one bank line.
  for (const bucket of group(proposed, p => p.r.id).values()) {
    const r = bucket[0].r
    const chosen = latest.get(r.id)?.primaryEvidenceId
    const invalid = chosen && !bucket.some(p => p.e.id === chosen)
    const accepted = []
    for (const same of group(bucket, p => p.e.type).values()) {
      const exclusive = ['tabby','settlement'].includes(same[0].e.type)
      for (const {e, basis: why} of same) {
        if (invalid || (exclusive && chosen && chosen !== e.id)) {
          unmatched.push({...e, reason: 'owner-choice', candidateIds: [r.id]})
        } else if (exclusive && same.length > 1 && e.id !== chosen) {
          if (!same.some(p => p.e.id === chosen)) {
            flag(r, 'conflicting-evidence')
            if(e.type==='tabby')r.outstandingMinor=r.spendMinor=null
          }
          unmatched.push({...e, reason: 'competing-evidence', candidateIds: [r.id]})
        } else {
          accepted.push(e)
          basis.set(e.id, why)
        }
      }
    }
    const rank = e => e.id === chosen ? -1 : types.indexOf(e.type)
    accepted.sort((a,b) => rank(a) - rank(b) || compare(a,b))
    links.set(r.id, accepted)
    if (r.role === 'unresolved' && accepted[0]?.type === 'wallet' && accepted[0].items.length) {
      r.role = 'purchase'
      r.spendMinor = -r.amountMinor
      r.reasons.push('wallet-items')
    }
  }
  return {links, unmatched, basis}
}

export function describeEvidence(r, result, decision) {
  const linked = result.links.get(r.id) ?? []
  const held = r.flags.some(code => ['unverified-settlement', 'excess-reimbursement'].includes(code))
  const accepted = linked.filter(e => {
    if (e.type !== 'settlement' || !held) return true
    result.unmatched.push({...e, reason: 'allocation-held', candidateIds: [r.id]})
    return false
  })
  const [primary, ...support] = accepted
  if (decision?.primaryEvidenceId && primary?.id !== decision.primaryEvidenceId) flag(r, 'invalid-evidence-choice')
  r.primaryEvidenceId = primary?.id ?? null
  r.supportingEvidenceIds = support.map(e => e.id)
  r.evidence = accepted.map(e => ({
    id: e.id, type: e.type, ownerId: e.ownerId, sourceRef: e.sourceRef, revision: e.revision,
    provenance: e.provenance, sourceFactId: e.sourceFactId, confidence: e.confidence, basis: result.basis.get(e.id),
    role: e === primary ? 'primary' : 'supporting'
  }))
  if (primary) r.reasons.push('matched-' + result.basis.get(primary.id))
  return accepted
}
