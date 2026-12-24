// Offline only. Reproduce the existing kz_adapter.py → prepare-snapshot.mjs
// identity chain. No database, file, environment, network or logging access.
import {createHash, createHmac} from 'node:crypto'
import {check, digest, fields, token} from '../../../src/cove/ledger/statements.mjs'
import {projectLedger} from '../../../src/cove/ledger/index.mjs'

export function kzTarget(key, alias, statement, fingerprint) {
  check(key instanceof Uint8Array && key.byteLength === 32, 'identity-key')
  check(typeof alias === 'string' && /^A(?:0[1-9]|[1-9][0-9])$/.test(alias), 'identity-alias')
  for (const v of [statement, fingerprint]) {
    check(typeof v === 'string' && v === v.trim() && v.length > 0 && v.length <= 256, 'identity-fields')
  }
  // Python json.dumps(ensure_ascii=True) escapes each UTF-16 code unit.
  const pair = JSON.stringify([statement, fingerprint]).replace(/[\x7f-\uffff]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
  const sourceKey = createHash('sha256').update(pair, 'ascii').digest('hex')
  const idKey = createHmac('sha256', key).update('alfinance-row-v1').digest()
  return createHmac('sha256', idKey).update(JSON.stringify([alias, sourceKey])).digest('hex')
}

// Accept only a trusted, independently verified owner export. Neither a code
// nor a guessed merchant/date pair is a review decision. Unmatched records
// are counted privately, never re-targeted to a row with similar attributes.
export function recoverKZ(current, journal, key) {
  fields(journal, 'ownerId snapshot entries')
  const {ownerId, snapshot, entries} = journal
  check(token(ownerId) && ownerId === current.ownerId && digest(snapshot) && snapshot === current.snapshot, 'history-scope')
  check(Array.isArray(entries), 'history-journal')
  const before = projectLedger(current)
  const ids = new Set(before.rows.filter(row => row.kind === 'historical').map(row => row.id))
  const previous = new Map((current.historicalDecisions ?? []).map(d => [d.sourceRef,d]))
  let unmatched = 0, duplicates = 0
  for (const entry of entries) {
    fields(entry, 'statement fingerprint alias date amount code status category sourceRef approved')
    const {statement, fingerprint, alias, date, amount, code, status, category, sourceRef, approved} = entry
    const target = kzTarget(key, alias, statement, fingerprint)
    if (!ids.has(target)) { unmatched++; continue }
    const decision = {ownerId, snapshot, target, alias, date, amount, code, status, category, sourceRef, approved}
    if (previous.has(sourceRef)) {
      const prior = previous.get(sourceRef)
      check(Object.entries(decision).every(([k,v]) => prior[k] === v), 'history-revision')
      duplicates++
    } else previous.set(sourceRef, decision)
  }
  const after = projectLedger({...current, historicalDecisions:[...previous.values()]})
  // Return the validated, frozen copies so a preview cannot mutate the prior journal.
  const historicalDecisions = Object.freeze(after.rows.flatMap(row => row.candidates))
  const oldRows = new Map(before.rows.map(r => [r.id,r]))
  const changes = after.rows.filter(r => oldRows.get(r.id).category !== r.category)
  check(!changes.some(r => oldRows.get(r.id).reason === 'manual'), 'manual-regression')
  return {historicalDecisions, unmatched, duplicates, before:before.coverage, after:after.coverage,
    regression:{changedCategories:changes.length, manualChanged:0, unchangedRows:after.rows.length - changes.length}}
}
