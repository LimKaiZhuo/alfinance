import {check, compare, fields, label, token} from './statements.mjs'

const coded = category => /^C\d{3}$/.test(category)
const readable = category => label(category) && category === category.trim() &&
  !/^(?:C\d{3}|Unknown|Unclassified)$/i.test(category)

// Both journals are supplied by trusted owner-side readers. Statement batches
// cannot add to either journal. Every manual revision is a complete snapshot.
function manualHistory(decisions, ids) {
  const journals = new Map()
  for (const d of decisions) {
    fields(d, 'target revision category remember purpose expected')
    check(ids.has(d.target) && Number.isSafeInteger(d.revision) && d.revision > 0, 'decision-target')
    check(!('category' in d) || readable(d.category) || d.category === 'Unknown', 'decision-category')
    check(!('purpose' in d) || ['purchase','funding'].includes(d.purpose), 'decision-purpose')
    for (const key of ['expected','remember']) check(!(key in d) || typeof d[key] === 'boolean', 'decision-flag')
    if (!journals.has(d.target)) journals.set(d.target, [])
    journals.get(d.target).push(d)
  }
  for (const journal of journals.values()) {
    journal.sort((a,b) => a.revision - b.revision)
    check(journal.every((d,i) => d.revision === i + 1), 'decision-revision')
  }
  return journals
}

function recover(input, rows) {
  const matches = new Map(), refs = new Set()
  for (const d of input.historicalDecisions) {
    fields(d, 'ownerId snapshot target alias date amount code status category sourceRef approved')
    check(d.ownerId === input.ownerId && d.snapshot === input.snapshot, 'history-scope')
    const row = rows.get(d.target)
    check(row?.kind === 'historical' && row.account === d.alias && row.amount === d.amount &&
      row.date === d.date && row.originalCategory === d.code && row.status === d.status, 'history-identity')
    check(typeof d.approved === 'boolean' && token(d.sourceRef) && !refs.has(d.sourceRef) &&
      readable(d.category), 'history-evidence')
    refs.add(d.sourceRef)
    if (!matches.has(d.target)) matches.set(d.target, [])
    matches.get(d.target).push(d)
  }
  for (const entries of matches.values()) entries.sort((a,b) => compare(a.sourceRef,b.sourceRef))
  return matches
}

export function classify(input, rows) {
  const byId = new Map(rows.map(r => [r.id, r]))
  const journals = manualHistory(input.decisions, byId), matches = recover(input, byId)
  const counts = {coded:0, withCandidates:0, candidateDecisions:0, recovered:0, conflicts:0, manual:0, unresolved:0}
  for (const row of rows) {
    const manual = journals.get(row.id) ?? []
    const latest = manual.at(-1)
    const candidates = matches.get(row.id) ?? []
    const accepted = candidates.filter(c => c.approved)
    const original = row.originalCategory
    const imported = readable(original)
    if(row.legacy)check(!candidates.length,'archive-journal-conflict')
    const conflict = accepted.length > 1 || (imported && accepted.some(d => d.category !== original))
    row.decisions = manual
    row.revision = latest?.revision ?? 0
    row.candidates = candidates
    row.historyConflict = conflict
    if (coded(original)) counts.coded++
    if (candidates.length) counts.withCandidates++
    counts.candidateDecisions += candidates.length
    if (conflict) counts.conflicts++
    if (latest?.category) {
      row.category = latest.category
      row.reason = 'manual'
      counts.manual++
    } else if (row.legacy?.category) {
      row.category = row.legacy.category
      row.reason = 'recovered'
      counts.recovered++
    } else if (imported) {
      row.category = original
      row.reason = 'imported'
    } else if (accepted.length === 1 && !conflict) {
      row.category = accepted[0].category
      row.reason = 'recovered'
      counts.recovered++
    } else {
      row.category = null
      row.reason = conflict ? 'conflicting-history' : candidates.length ? 'unapproved-history'
        : coded(original) ? 'coded-only' : 'unclassified'
    }
    if (row.category === null || row.category === 'Unknown') counts.unresolved++
  }
  return counts
}
