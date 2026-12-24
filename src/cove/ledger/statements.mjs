// The private extractor supplies opaque account, cycle and posting IDs.
// Never manufacture an identity from a display label or date/amount pair.
export class Hold extends Error {}
export function check(condition, code = 'invalid-input') {
  if (!condition) throw new Hold(code)
}
export function fields(object, names) {
  check(object?.constructor === Object && Object.keys(object).every(k => names.split(' ').includes(k)), 'unexpected-fields')
}
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
export const token = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(x)
export const digest = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
export const label = x => typeof x === 'string' && !!x.trim() && x.length <= 80 && !/[@\x00-\x1f]|:\/\/|\d{6}/.test(x)
export const dayGap = (a, b) => (Date.parse(a) - Date.parse(b)) / 86400000
const currencies = new Set(Intl.supportedValuesOf('currency'))
const signals = 'cardPayment tax paynow wallet instalment payment interest late fee refund premium transfer'.split(' ')

function day(value) {
  check(typeof value === 'string', 'invalid-date')
  const date = value.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$2-$1')
  check(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date, 'invalid-date')
  return date
}

function minor(value) {
  check(Number.isSafeInteger(value), 'invalid-minor-units')
  return value || 0
}

// pack.py emits the original currency and a decimal string, without an FX rate.
function foreignMoney(pair) {
  if (pair == null) return null
  check(Array.isArray(pair) && pair.length === 2 && currencies.has(pair[0]), 'foreign-currency')
  const [currency, value] = pair
  check(typeof value === 'string' && value.length <= 24 &&
    /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(value), 'foreign-amount')
  const [whole, fraction = ''] = value.replaceAll(',', '').split('.')
  const scale = new Intl.NumberFormat('en', {style:'currency', currency}).resolvedOptions().maximumFractionDigits
  check(!/[1-9]/.test(fraction.slice(scale)), 'foreign-precision')
  return {currency, amount:minor(Number(whole + fraction.slice(0, scale).padEnd(scale, '0')))}
}

function normalizeRow(row, statement) {
  fields(row, 'id date purchase amount debit credit description signals ref foreign running')
  const {id, description, signals:tags = []} = row
  const date = day(row.date)
  const ref = row.ref === '' ? null : row.ref ?? null
  check(token(id) && (ref === null || token(ref)) && label(description), 'posting-identity')
  check(Array.isArray(tags) && tags.every(t => signals.includes(t)), 'signals')
  const card = statement.kind === 'card'
  const purchase = card ? day(row.purchase) : null
  check(card || (row.purchase == null && row.foreign == null), 'deposit-card-fields')
  check(date <= statement.end && (card
    ? dayGap(statement.end, date) <= 45 && dayGap(date, purchase) >= -1 && dayGap(date, purchase) <= 120
    : dayGap(date, statement.start) >= (statement.bank === 'DBS' ? -7 : 0)), 'posting-window')
  let amount
  if ('amount' in row) {
    check(!('debit' in row || 'credit' in row), 'ambiguous-sign')
    amount = minor(row.amount)
  } else {
    const debit = minor(row.debit ?? 0), credit = minor(row.credit ?? 0)
    check(debit >= 0 && credit >= 0 && !!debit !== !!credit, 'ambiguous-sign')
    amount = credit - debit
  }
  check(amount !== 0, 'zero-movement')
  return {id, date, amount, purchase, ref, description:description.trim(), signals:[...new Set(tags)].sort(),
    foreign:foreignMoney(row.foreign), running:row.running == null ? null : minor(row.running)}
}

export function normalize(source) {
  fields(source, 'id bank kind account currency start end opening closing rows digest history replacement count credits debits')
  const {id, bank, kind, account, currency, history = null, replacement = false} = source
  const card = kind === 'card'
  check(token(id) && token(account) && digest(source.digest), 'statement-identity')
  check(['UOB','DBS'].includes(bank) && (card || kind === 'deposit') && currencies.has(currency), 'unsupported-statement')
  check(typeof replacement === 'boolean' && (!replacement || card), 'invalid-replacement')
  check(history === null || (!card && bank === 'UOB' && currency === 'SGD' && token(history)), 'invalid-alias')
  const start = card ? null : day(source.start), end = day(source.end)
  check(card ? source.start == null : start <= end, 'statement-period')
  const opening = minor(source.opening), closing = minor(source.closing)
  const result = {id, bank, kind, account, currency, start, end, opening, closing, history, replacement, digest:source.digest}
  check(Array.isArray(source.rows) && source.rows.length <= 3000 && (!card || source.rows.length > 0), 'row-count')
  let balance = opening, credits = 0, debits = 0, checkedRunning = 0
  const rows = source.rows.map(input => {
    const row = normalizeRow(input, result)
    balance = minor(balance + row.amount)
    if (row.amount > 0) credits = minor(credits + row.amount)
    else debits = minor(debits - row.amount)
    if (row.running !== null) {
      check(balance === row.running, 'running-balance')
      checkedRunning++
    }
    return row
  })
  check(balance === closing, 'closing-balance')
  const totals = {count:rows.length, credits, debits}
  for (const [key, value] of Object.entries(totals)) {
    check(!(key in source) || source[key] === value, 'statement-controls')
  }
  return {...result, rows, ...totals, checkedRunning,
    printedControls:['count','credits','debits'].filter(k => k in source)}
}

function signature({date, amount, purchase, ref, description, foreign}) {
  return JSON.stringify([date, amount, purchase, ref, description, foreign])
}

// Require full multiset coverage, including repeated purchases. Never use a
// posting count or the month alone to recognize a transferred card.
function covers(previous, next) {
  if (next.kind !== 'card' || next.bank !== previous.bank || next.currency !== previous.currency ||
      next.account === previous.account || next.opening !== previous.opening ||
      next.end <= previous.end || next.end.slice(0, 7) !== previous.end.slice(0, 7)) return false
  return containsRows(previous, next)
}

function containsRows(previous, next) {
  const remaining = new Map()
  for (const row of next.rows) {
    const key = signature(row)
    remaining.set(key, (remaining.get(key) ?? 0) + 1)
  }
  return previous.rows.every(row => {
    const key = signature(row)
    if (!remaining.get(key)) return false
    remaining.set(key, remaining.get(key) - 1)
    return true
  })
}

// A new account token is insufficient evidence of distinct movements. Hold
// corroborated replicas for review, never merge independently active accounts.
function guardReplicas(active) {
  const groups = new Map()
  for (const s of active) {
    const card = s.kind === 'card'
    if (!s.count || (card && !s.rows.some(r => r.ref))) continue
    const key = JSON.stringify([s.bank, s.kind, s.currency, card ? null : s.digest])
    const prior = groups.get(key) ?? []
    for (const other of prior) {
      if (s.account === other.account) continue
      if (card) {
        if (Math.abs(dayGap(s.end, other.end)) > 45) continue
        const [smaller, larger] = s.count <= other.count ? [s,other] : [other,s]
        check(!containsRows(smaller, larger), 'ambiguous-card-identity')
      } else if (s.count === other.count && s.opening === other.opening && s.closing === other.closing) {
        check(!containsRows(s, other), 'source-rekeyed')
      }
    }
    prior.push(s)
    groups.set(key,prior)
  }
}

export function reconcile(statements, accounts, aliases) {
  const active = statements.filter(s => !s.replacement)
  const covered = [], claimed = new Set(), groups = new Map(), mapped = new Set()
  const history = new Map(accounts.map(a => [a.alias, a]))
  for (const [account, alias] of Object.entries(aliases)) {
    check(token(account) && (alias === 'new' || (history.has(alias) && !mapped.has(alias))), 'alias-conflict')
    mapped.add(alias)
  }
  const cutoff = accounts.map(a => a.coverageEnd).sort().at(-1)
  for (const s of statements) {
    const linked = s.bank === 'UOB' && s.kind === 'deposit'
    check(!history.has(s.account) && (linked || !Object.hasOwn(aliases, s.account)), 'account-conflict')
    if (linked && accounts.length) {
      check(Object.hasOwn(aliases, s.account) && aliases[s.account] === s.history, 'unverified-alias')
      if (s.history === 'new') check(s.start > cutoff, 'cycle-overlap')
    } else check(s.history === null || s.history === 'new', 'unverified-alias')
    // Reserve superseded account periods too. Exclusion from spending must not
    // allow a reissued copy to enter as a fresh active cycle.
    if (!groups.has(s.account)) groups.set(s.account, [])
    groups.get(s.account).push(s)
    if (s.replacement) {
      check(s.rows.some(r => r.ref) && s.rows.every(r => r.ref ||
        r.signals.some(t => ['interest','payment','late','fee','refund'].includes(t))), 'replacement-evidence')
      const candidates = active.filter(next => covers(s, next))
      check(candidates.length === 1 && !claimed.has(candidates[0].id), 'replacement-ambiguous')
      const successor = candidates[0].id
      claimed.add(successor)
      covered.push({id:s.id, successor, excluded:s.count})
    }
  }
  const gaps = []
  for (const cycles of groups.values()) {
    cycles.sort((a,b) => compare(a.end, b.end))
    const first = cycles[0], original = history.get(first.history)
    if (first.history === 'new') gaps.push({account:first.account, next:first.id, reason:'unverified-opening'})
    let prior = original && {end:original.coverageEnd, closing:original.closing}
    const postings = new Set()
    for (const cycle of cycles) {
      check(['bank','currency','kind','history'].every(k => first[k] === cycle[k]), 'account-conflict')
      if (prior) {
        const card = cycle.kind === 'card'
        check(card ? cycle.end.slice(0,7) !== prior.end.slice(0,7) : cycle.start > prior.end, 'cycle-overlap')
        if (dayGap(cycle.start ?? cycle.end, prior.end) > (card ? 40 : 1)) {
          gaps.push({account:cycle.account, previousEnd:prior.end, next:cycle.id, reason:'missing-cycle'})
        }
        check(cycle.opening === prior.closing, 'balance-discontinuity')
      }
      const keys = cycle.rows.map(signature)
      check(!keys.some(k => postings.has(k)), 'cross-cycle-duplicate')
      for (const k of keys) postings.add(k)
      prior = cycle
    }
  }
  guardReplicas(active)
  return {active, covered, gaps}
}
