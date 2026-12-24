import { checkHistory } from './history.mjs'

// The caller authenticates the session and supplies a single owner's snapshot.
// Explicit owner mismatches and ambiguous identities fail the whole projection.
export const text = x => typeof x === 'string' && x.trim().length > 0
export const key = (...parts) => JSON.stringify(parts)
export const compare = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
export const norm = s => (s ?? '').normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')
export const has = (r, ...tags) => tags.some(tag => r.signals.includes(tag))
export const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000
export const sum = (xs, read) => xs.reduce((n, x) => n + BigInt(read(x)), 0n)

export function group(items, by) {
  const groups = new Map()
  for (const item of items) {
    const k = by(item)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(item)
  }
  return groups
}

function check(ok, field) {
  if (!ok) throw new TypeError('Invalid reconciliation ' + field)
}

function date(value) {
  check(value == null || (typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value)), 'date')
  return value ?? null
}

function money(value, positive = false) {
  check(value == null || (Number.isSafeInteger(value) && (positive ? value > 0 : value !== 0)), 'minor units')
  return value ?? null
}

const currencies = new Set(Intl.supportedValuesOf('currency'))
function currency(value) {
  check(value == null || currencies.has(value), 'currency')
  return value ?? null
}

function identity(x, ownerId) {
  check(text(x?.id) && text(ownerId) && x.ownerId === ownerId, 'identity or owner')
  for (const meta of [x.provenance, x.sourceRef]) {
    check(meta?.ownerId === undefined || meta.ownerId === ownerId, 'provenance owner')
  }
  check(x.revision == null || Number.isSafeInteger(x.revision) && x.revision >= 0, 'revision')
  return { id: x.id, ownerId, revision: x.revision ?? null, sourceRef: x.sourceRef ?? null }
}

function unique(rows) {
  check(new Set(rows.map(x => x.id)).size === rows.length, 'duplicate ID')
  return rows.sort(compare)
}

function field(x, ...names) {
  const present = names.filter(name => Object.hasOwn(x, name))
  check(present.every(name => x[name] === x[present[0]]), 'conflicting aliases')
  return present.length ? x[present[0]] : null
}

// A source reference locates one fact. Multi-line documents can supply a
// distinct sourceFactId per line. Object property order is not identity.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]))
  return value
}

function proof(x, ownerId) {
  const totalMinor = money(field(x, 'totalMinor', 'total', 'amountMinor'), true)
  const e = {
    ...identity(x, ownerId), type: x.type, date: date(x.date), currency: currency(x.currency),
    totalMinor, merchant: x.merchant ?? null, reference: x.reference || null,
    accountId: x.accountId ?? null, bank: x.bank ?? null, confidence: x.confidence ?? null,
    category: x.category ?? null, transactionId: x.transactionId ?? null,
    shareMinor: field(x, 'shareMinor', 'share'), paidBy: x.paidBy ?? null, billId: field(x, 'billId', 'bill'),
    provenance: x.provenance ?? null, sourceFactId: x.sourceFactId ?? null,
    items: (x.items ?? []).map(i => ({category: i.category, amountMinor: money(field(i, 'amountMinor', 'amount'), true)}))
  }
  check(text(e.type) && [e.category, e.reference, e.merchant, e.transactionId, e.bank, e.accountId, e.sourceFactId]
    .every(v => v === null || text(v)), 'evidence')
  if (e.items.length) check(e.items.every(i => text(i.category) && i.amountMinor !== null)
    && totalMinor !== null && sum(e.items, i => i.amountMinor) === BigInt(totalMinor), 'item allocation')
  if (e.type === 'tabby') check(['me', 'other'].includes(e.paidBy) && Number.isSafeInteger(e.shareMinor)
    && e.shareMinor >= 0 && totalMinor !== null && e.shareMinor <= totalMinor, 'group share')
  if (e.type === 'settlement') check(text(e.billId), 'settlement')
  return e
}

export function inputs({ledger, evidence = [], decisions = [], mappings = []}) {
  const raw = Array.isArray(ledger) ? ledger : ledger?.rows ?? ledger?.transactions
  const ownerId = ledger?.ownerId ?? raw?.[0]?.ownerId
  check(text(ownerId) && Array.isArray(raw), 'ledger scope')
  const rows = unique(raw.map(x => {
    const id = identity({ownerId: ledger.ownerId, ...x}, ownerId)
    const r = {
      ...x, ...id, amountMinor: money(field(x, 'amountMinor', 'amount')), currency: currency(x.currency),
      accountId: x.accountId ?? x.account ?? null, date: date(x.date), purchaseDate: date(x.purchaseDate ?? x.purchase),
      description: x.description ?? x.merchant ?? x.label ?? '', reference: x.reference || x.ref || null,
      signals: x.signals ?? []
    }
    check(typeof r.description === 'string' && (!r.reference || text(r.reference))
      && (r.accountId == null || text(r.accountId)) && Array.isArray(r.signals) && r.signals.every(text), 'posting')
    checkHistory(r)
    return r
  }))
  const proofs = unique(evidence.map(e => proof(e, ownerId)))
  const facts = proofs.filter(e => e.sourceRef !== null || e.sourceFactId !== null)
    .map(e => key(canonical(e.sourceRef), e.sourceFactId))
  check(new Set(facts).size === facts.length, 'duplicate evidence source fact')
  const latest = new Map(), seen = new Set()
  for (const d of decisions) {
    const target = d.transactionId ?? d.target
    check(text(target) && Number.isSafeInteger(d.revision) && d.revision >= 0, 'decision')
    const id = identity({...d, id: d.id ?? target}, ownerId)
    const k = key(target, d.revision)
    check(!seen.has(k), 'duplicate decision revision')
    seen.add(k)
    if (!latest.has(target) || latest.get(target).revision < d.revision)
      latest.set(target, {...d, ...id, target})
  }
  const rules = unique(mappings.map(m => {
    check(text(m.accountId) && text(m.merchant) && currency(m.currency) && text(m.category)
      && !['Unknown', 'Unclassified'].includes(m.category), 'mapping')
    return {...m, ...identity(m, ownerId)}
  }))
  return {ownerId, revision: ledger.revision ?? null, rows, proofs, latest, rules}
}
