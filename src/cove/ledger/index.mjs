import {restoreArchive} from './archive.mjs'
import {inspectPacket} from '../../snapshot.mjs'
import {Hold, check, compare, digest, fields, normalize, reconcile, token} from './statements.mjs'
import {classify} from './history.mjs'

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

function context(input) {
  fields(input, 'ownerId issuer snapshot revision packet aliases statements decisions historicalDecisions archive')
  const state = structuredClone({revision:0, packet:null, aliases:{}, statements:[], decisions:[], historicalDecisions:[], ...input})
  check(token(state.ownerId) && token(state.issuer) && digest(state.snapshot), 'owner-scope')
  check(Number.isSafeInteger(state.revision) && state.revision >= 0, 'revision')
  check(state.aliases?.constructor === Object &&
    [state.statements, state.decisions, state.historicalDecisions].every(Array.isArray))
  if (state.packet !== null) {
    try { inspectPacket(state.packet) } catch { throw new Hold('invalid-snapshot') }
  }
  return state
}

function collect(sources, existing = []) {
  const index = new Map(existing.map(s => [s.id, s]))
  const previousDigests = new Set(existing.map(s => s.digest))
  const added = [], duplicates = []
  for (const source of sources) {
    const s = normalize(source)
    const known = index.get(s.id)
    if (known) {
      check(JSON.stringify(known) === JSON.stringify(s), 'statement-revision')
      duplicates.push(s.id)
      continue
    }
    // One original DBS statement may include several distinct account sections.
    // Once committed, its digest cannot re-enter under a new identity.
    check(!previousDigests.has(s.digest), 'source-rekeyed')
    index.set(s.id, s)
    added.push(source)
  }
  const order = (a,b) => compare(a.id,b.id)
  return {all:[...index.values()].sort(order), added:added.sort(order), duplicates:duplicates.sort()}
}

function validateIds(statements, past) {
  const ids = new Set(past.map(r => r.id))
  const documents = new Map()
  for (const s of statements) {
    for (const {id} of [s, ...s.rows]) {
      check(!ids.has(id), 'duplicate-id')
      ids.add(id)
    }
    const previous = documents.get(s.digest)
    if (previous) check(s.bank === 'DBS' && previous.bank === 'DBS' &&
      s.kind === 'deposit' && previous.kind === 'deposit' &&
      s.start === previous.start && s.end === previous.end, 'source-rekeyed')
    documents.set(s.digest,s)
  }
}

function project(state, statements) {
  const {ownerId, issuer, snapshot, revision} = state
  const {accounts = [], rows:past = []} = state.packet ?? {}
  validateIds(statements, past)
  const {active, covered, gaps} = reconcile(statements, accounts, state.aliases)
  const provenance = {ownerId, issuer, snapshot}
  const rows = past.map(r => ({
    id:r.id, bank:'UOB', kind:'historical', account:r.alias, currency:'SGD', date:r.date,
    amount:r.amount, originalCategory:r.category, status:r.status, description:null,
    purchase:null, foreign:null, ref:null, signals:[], running:null,
    missing:{description:'minimized-snapshot', purchase:'deposit', foreign:'deposit', ref:'minimized-snapshot', running:'minimized-snapshot'},
    provenance, sourceRefs:[{sourceId:snapshot, rowId:r.id}]
  }))
  const archive=restoreArchive(state,rows,statements,provenance)
  const prior=archive.at(-1)
  if(prior){
    const next=active.filter(x=>x.bank==='UOB'&&x.kind==='card').sort((a,b)=>compare(a.end,b.end))[0]
    if(next)gaps.push({bank:'UOB',previousEnd:prior.end,next:next.id,reason:'verify-card-continuation'})
  }
  for (const s of active) {
    for (const r of s.rows) {
      const missing = {originalCategory:'statement', status:'statement'}
      for (const k of ['purchase','foreign','ref','running']) if (r[k] === null) missing[k] = 'not-supplied'
      rows.push({...r, bank:s.bank, kind:s.kind, account:s.account, currency:s.currency,
        originalCategory:null, status:null, missing, provenance,
        sourceRefs:[{sourceId:s.id, rowId:r.id, digest:s.digest}]})
    }
  }
  rows.sort((a,b) => compare(a.date,b.date) || compare(a.id,b.id))
  const decisions = classify(state, rows)
  const historyCount=past.length+(state.archive?.controls.card??0)
  const controls = active.map(({rows, ...s}) => ({...s, provenance,
    ...(s.start === null ? {startReason:'card-statement-date-only'} : {}),
    ...(s.history === null ? {historyReason:'no-legacy-link'} : {})}))
  controls.push(...archive)
  const coverage = {historicalRows:historyCount, statementRows:rows.length - historyCount,
    activeStatements:active.length, excludedPostings:covered.reduce((n,c) => n + c.excluded, 0),
    rows:rows.length, gaps, decisions, accounts:accounts.map(({categories, ...account}) => account),
    cycles:controls.map(({id,account,bank,kind,currency,start,end,count,opening,closing,credits,debits,checkedRunning}) =>
      ({id, account, bank, kind, currency, start, end, count, opening, closing, credits, debits, checkedRunning,
        ...(start === null ? {startReason:'card-statement-date-only'} : {})}))}
  return {ownerId, issuer, snapshot, revision, rows, statements:controls, covered, coverage}
}

export function projectLedger(input) {
  const state = context(input)
  return freeze(project(state, collect(state.statements).all))
}

function regression(before, after) {
  const byId = new Map(after.rows.map(r => [r.id,r]))
  const changed = before.rows.filter(r => JSON.stringify(r) !== JSON.stringify(byId.get(r.id))).map(r => r.id)
  return {unchanged:before.rows.length - changed.length, changed, inserted:after.rows.length - before.rows.length}
}

// Pure, atomic preview. An invalid trusted baseline is an exception. An invalid
// batch returns a hold with the original state and no partially admitted rows.
export function planImport(current, incoming) {
  const state = context(current)
  const previous = collect(state.statements).all
  const before = project(state, previous)
  function result(ok, next, after, added, duplicates, holds) {
    return freeze({ok, next, added, duplicates, holds, before:before.coverage, after:after.coverage,
      regression:regression(before, after)})
  }
  try {
    fields(incoming, 'ownerId issuer snapshot schema statements excluded revision')
    check(incoming.ownerId === state.ownerId && incoming.snapshot === state.snapshot &&
      incoming.issuer === state.issuer, 'owner-scope')
    check(!('revision' in incoming) || incoming.revision === state.revision, 'stale-revision')
    check(!('schema' in incoming) || incoming.schema === 1, 'batch-schema')
    check(Array.isArray(incoming.statements) && incoming.statements.length > 0, 'empty-batch')
    check(!('excluded' in incoming) || incoming.excluded === 0, 'missing-replacement-evidence')
    const {all, added, duplicates} = collect(structuredClone(incoming.statements), previous)
    if (!added.length) return result(true, state, before, [], duplicates, [])
    check(state.revision < Number.MAX_SAFE_INTEGER, 'revision')
    const next = {...state, statements:[...state.statements, ...added], revision:state.revision + 1}
    const after = project(next, all)
    check(!regression(before, after).changed.length, 'prior-row-changed')
    return result(true, next, after, added, duplicates, [])
  } catch (error) {
    if (!(error instanceof Hold)) throw error
    return result(false, state, before, [], [], [error.message])
  }
}
