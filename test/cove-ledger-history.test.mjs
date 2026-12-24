import {test} from 'node:test'
import assert from 'node:assert/strict'
import {syntheticPacket} from './synthetic-packet.mjs'
import {planImport, projectLedger} from '../src/cove/ledger/index.mjs'
import {december, scope} from '../tools/cove/ledger/manifest.mjs'
import {kzTarget, recoverKZ} from '../tools/cove/ledger/recover.mjs'

const key = Buffer.alloc(32)
const target = kzTarget(key,'A01','test-α','token-🙂')
function baseline() {
  const packet = syntheticPacket()
  packet.rows[0].id = target
  packet.rows[0].category = packet.accounts[0].categories[0].category = 'C001'
  return {...scope,packet}
}
const journal = (...entries) => ({ownerId:scope.ownerId,snapshot:scope.snapshot,entries})
const decision = {statement:'test-α', fingerprint:'token-🙂', alias:'A01', date:'2026-01-02', amount:-1,
  code:'C001', status:'R01', category:'Dining', sourceRef:'decision-a', approved:true}
const find = (state, id = target) => projectLedger(state).rows.find(row => row.id === id)

test('offline KZ target matches independent Python ensure_ascii and snapshot HMAC calculation', () => {
  assert.equal(target,'7ccbb0f6d21460e013b774387b1fe7204d59d1c4c250cdfbfe31ad7759a2bd39')
  const state = baseline()
  const report = recoverKZ(state,journal(decision),key)
  assert.equal(report.before.decisions.coded,1)
  assert.equal(report.before.decisions.candidateDecisions,0)
  assert.equal(report.after.decisions.coded,1)
  assert.equal(report.after.decisions.withCandidates,1)
  assert.equal(report.after.decisions.recovered,1)
  assert.equal(report.regression.changedCategories,1)
  assert.equal(JSON.stringify(report).includes('token-'),false)
  const recovered = {...state,historicalDecisions:report.historicalDecisions}
  const row = find(recovered)
  assert.equal(row.category,'Dining')
  assert.equal(row.originalCategory,'C001')
  assert.equal(row.reason,'recovered')
  assert.equal(find(recovered,state.packet.rows[1].id).category,null)
  const replay = recoverKZ(recovered,journal(decision),key)
  assert.equal(replay.duplicates,1)
  assert.notEqual(replay.historicalDecisions[0],report.historicalDecisions[0])
  assert.throws(() => { replay.historicalDecisions[0].category = 'Other' },TypeError)
  assert.throws(() => recoverKZ(recovered,journal({...decision,category:'Other'}),key), /history-revision/)
})

test('no inference from codes, status or coincident signed amounts, and no recovery from predictions', () => {
  const state = baseline()
  assert.equal(find(state).reason,'coded-only')
  const report = recoverKZ(state,journal({...decision,fingerprint:'absent'}, {...decision,approved:false}),key)
  assert.equal(report.unmatched,1)
  assert.equal(report.after.decisions.recovered,0)
  assert.equal(report.after.decisions.candidateDecisions,1)
  assert.equal(find({...state,historicalDecisions:report.historicalDecisions}).reason,'unapproved-history')
  const conflicts = recoverKZ(state,journal(decision,{...decision,sourceRef:'decision-b',category:'Travel'}),key)
  assert.equal(conflicts.after.decisions.conflicts,1)
  assert.equal(conflicts.after.decisions.candidateDecisions,2)
  assert.equal(conflicts.after.decisions.withCandidates,1)
  assert.equal(find({...state,historicalDecisions:conflicts.historicalDecisions}).category,null)
})

test('journal must match immutable owner, snapshot, identity, status, date, amount and code', () => {
  const state = baseline()
  for (const patch of [{amount:-2},{status:'R99'},{date:'2026-01-03'},{code:'C009'}]) {
    assert.throws(() => recoverKZ(state,journal({...decision,...patch}),key), /history-identity/)
  }
  for (const patch of [{ownerId:'other'},{snapshot:'other'}]) {
    assert.throws(() => recoverKZ(state,{...journal(decision),...patch},key), /history-scope/)
  }
  assert.equal(recoverKZ(state,journal(decision),Buffer.alloc(32,1)).unmatched,1)
})

test('manual snapshots survive exact historical recovery, import, replay, and undo without mutation', () => {
  const decisions = [{target,revision:2,category:'Other',expected:true}, {target,revision:1,category:'Dining'}]
  const state = {...baseline(),decisions}
  const recovery = recoverKZ(state,journal(decision),key)
  assert.equal(recovery.after.decisions.manual,1)
  assert.equal(recovery.after.decisions.recovered,0)
  assert.equal(recovery.regression.manualChanged,0)
  const prior = {...state,historicalDecisions:recovery.historicalDecisions}
  const batch = {...scope,statements:[december().cycle]}
  const plan = planImport(prior,batch)
  assert.equal(plan.ok,true)
  assert.equal(plan.regression.unchanged,2)
  const row = find(planImport(plan.next,batch).next)
  assert.equal(row.category,'Other')
  assert.equal(row.revision,2)
  assert.equal(row.decisions[1].expected,true)
  assert.throws(() => { row.decisions[0].category = 'Travel' },TypeError)
  assert.equal(decisions[0].revision,2)
  const undo = find({...prior,decisions:[...decisions,{target,revision:3}]})
  assert.equal(undo.reason,'recovered')
  assert.equal(undo.revision,3)
  for (const bad of [[decisions[0]],[decisions[1],decisions[1]]]) {
    assert.throws(() => projectLedger({...prior,decisions:bad}), /decision-revision/)
  }
})

test('reserved labels cannot masquerade as recovered decisions', () => {
  for (const category of [' C001 ', 'Unknown ', 'Unclassified ', 'unknown', 'c001']) {
    assert.throws(() => recoverKZ(baseline(),journal({...decision,category}),key), /history-evidence/)
  }
})
