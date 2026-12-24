import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planImport, projectLedger} from '../src/cove/ledger/index.mjs'
import {december, hash, manifest, scope} from '../tools/cove/ledger/manifest.mjs'
import {syntheticPacket} from './synthetic-packet.mjs'

function deposit(id = 'one', overrides = {}) {
  const row = {date:'2001-12-30', amount:-10, description:'Example', ref:'ref', signals:[]}
  return {id, bank:'DBS', kind:'deposit', account:'synthetic-account', digest:hash(id),
    currency:'SGD', opening:40, closing:20, start:'2001-12-01', end:'2001-12-31',
    rows:[{...row,id:id+'-a'}, {...row,id:id+'-b'}], ...overrides}
}
const batch = (...statements) => ({...scope, statements})
function held(current, incoming, reason) {
  const plan = planImport(current, incoming)
  assert.equal(plan.ok, false)
  assert.deepEqual(plan.holds, [reason])
  assert.deepEqual(plan.added, [])
  assert.deepEqual(plan.before, plan.after)
  assert.deepEqual(plan.regression.changed, [])
  assert.equal(plan.next.revision, current.revision ?? 0)
}

test('DBS and UOB normalize deposit directions, ISO dates, exact printed totals and running controls', () => {
  const s = deposit('one', {credits:10, debits:30, closing:20, count:2})
  const [a,b] = s.rows
  delete a.amount
  delete b.amount
  Object.assign(a, {date:'30/12/2001', debit:30, running:10})
  Object.assign(b, {credit:10, running:20})
  for (const bank of ['DBS','UOB']) {
    const view = projectLedger(batch({...s, bank}))
    assert.deepEqual(view.rows.map(r => [r.date, r.amount, r.currency]), [['2001-12-30',-30,'SGD'],['2001-12-30',10,'SGD']])
    assert.equal(view.statements[0].checkedRunning, 2)
    assert.deepEqual(view.rows[0].provenance, scope)
    assert.deepEqual(view.rows[0].sourceRefs,[{sourceId:s.id, rowId:a.id, digest:s.digest}])
    assert.equal(view.rows[0].missing.foreign, 'not-supplied')
    assert.equal(view.rows[0].category, null)
  }
})

test('failed controls reject a whole batch without logging data or mutating arguments', () => {
  for (const [reason, mutate] of [
    ['running-balance',s => s.rows[0].running = 2],
    ['statement-controls',s => s.count = 1],
    ['statement-controls',s => s.credits = 5],
    ['statement-controls',s => s.debits = 25],
    ['invalid-date',s => s.rows[0].date = '2001-02-29'],
    ['posting-window',s => s.rows[0].date = '2002-01-01'],
    ['closing-balance',s => s.closing++],
    ['ambiguous-sign',s => s.rows[0].debit = 10],
    ['invalid-minor-units',s => s.rows[0].amount = -10.1],
    ['invalid-minor-units',s => {s.opening = Number.MAX_SAFE_INTEGER; s.rows[0].amount = 1}],
    ['unsupported-statement',s => s.currency = 'ZZZ'],
    ['duplicate-id',s => s.rows[1].id = s.rows[0].id],
    ['unexpected-fields',s => s.rows[0].category = 'Approved'],
    ['unexpected-fields',s => s.ownerId = 'someone-else']
  ]) {
    const s = deposit()
    mutate(s)
    const input = batch(deposit('other',{account:'other'}),s), copy = structuredClone(input)
    held(scope, input, reason)
    assert.deepEqual(input,copy)
    assert.equal(Object.isFrozen(s),false)
  }
})

test('card foreign amount normalization respects currency scale and does not synthesize FX', () => {
  const {cycle} = december()
  cycle.rows[0].foreign = ['JPY','2,000.00']
  cycle.rows[1].foreign = ['USD','1.23']
  const view = projectLedger(batch(cycle))
  assert.deepEqual(view.rows[0].foreign, {currency:'JPY',amount:2000})
  assert.deepEqual(view.rows[1].foreign, {currency:'USD',amount:123})
  assert.equal(view.rows[0].amount,-10)
  cycle.rows[0].foreign[1] = '2.34'
  held(scope,batch(cycle),'foreign-precision')
})

test('synthetic December 104-posting cycle counts each distinct ID once, regardless of input order', () => {
  const {cycle, transferred} = december()
  const first = planImport(scope,batch(transferred,cycle,cycle))
  assert.equal(first.ok,true)
  assert.deepEqual(first.duplicates,[cycle.id])
  assert.equal(first.after.excludedPostings,104)
  assert.equal(first.after.rows,104)
  const view = projectLedger(first.next)
  assert.equal(new Set(view.rows.map(r => r.id)).size,104)
  assert.deepEqual(view,projectLedger({...batch(cycle,transferred), revision:1}))
  const replay = planImport(first.next,batch(cycle,transferred))
  assert.deepEqual(replay.next,first.next)
  assert.deepEqual(replay.added,[])
  assert.deepEqual(replay.regression, {unchanged:104,changed:[],inserted:0})
  assert.deepEqual(manifest().replay.regression,replay.regression)
  assert.throws(() => { replay.next.statements[0].rows[0].amount = 3 },TypeError)
  assert.throws(() => { view.rows[0].sourceRefs.push({}) },TypeError)
})

test('only unique, complete multiset coverage can exclude a transferred cycle', () => {
  const {cycle, transferred} = december()
  held(scope,batch(transferred),'replacement-ambiguous')
  const alternate = {...cycle,account:'third',id:'alternate',digest:hash('alt'),
    rows:cycle.rows.map(r => ({...r,id:'alt-'+r.id}))}
  held(scope,batch(transferred,cycle,alternate),'replacement-ambiguous')
  const partial = structuredClone(cycle)
  partial.rows[1].ref = 'different'
  held(scope,batch(transferred,partial),'replacement-ambiguous')
  const unreferenced = structuredClone(transferred)
  unreferenced.rows[0].ref = ''
  held(scope,batch(unreferenced,cycle),'replacement-evidence')
  const incremental = planImport(batch(cycle),batch(transferred))
  assert.equal(incremental.ok,true)
  assert.equal(incremental.regression.unchanged,104)
  assert.equal(incremental.after.excludedPostings,104)
})

test('scope, revision, conflicting bodies, owner decision injection, rekeying and overlaps fail closed', () => {
  const s = deposit(), current = {...batch(s),revision:4}
  for (const key of ['ownerId','snapshot','issuer']) held(current,{...batch(s),[key]:'other'},'owner-scope')
  held(current,{...batch(s),revision:3},'stale-revision')
  held(current,{...batch(s),decisions:[]},'unexpected-fields')
  held(current,{...batch(s),excluded:104},'missing-replacement-evidence')
  held(current,batch({...s,digest:hash('reissued')}),'statement-revision')
  held(current,batch(deposit('changed',{digest:s.digest,account:'other'})),'source-rekeyed')
  held(current,batch(deposit('changed')),'cycle-overlap')
  const change = structuredClone(s)
  change.rows[0].description = 'Changed'
  held(scope,batch(s,change),'statement-revision')
})

test('continuity, missing periods and separate DBS consolidated sections', () => {
  const s = deposit(), second = deposit('two',{account:'second',digest:s.digest,currency:'NOK'})
  assert.equal(projectLedger(batch(s,second)).rows.length,4)
  const next = deposit('next',{start:'2002-01-01',end:'2002-01-31',opening:20,closing:20,rows:[]})
  assert.equal(planImport(batch(s),batch(next)).ok,true)
  held(batch(s),batch({...next,opening:40,closing:40}),'balance-discontinuity')
  const after = planImport(batch(s),batch({...next,start:'2002-01-04'})).after
  assert.deepEqual(after.gaps,[{account:s.account, previousEnd:s.end, next:'next', reason:'missing-cycle'}])
})

test('verified deposit alias carries forward packet controls and never implies historical overlap is new', () => {
  const packet = syntheticPacket()
  const s = deposit('two',{bank:'UOB',history:'A01',start:'2026-01-04',end:'2026-01-31',
    opening:18,closing:18,rows:[]})
  const current = {...scope,packet,aliases:{[s.account]:'A01'}}
  const plan = planImport(current,batch(s))
  assert.equal(plan.ok,true)
  assert.deepEqual(plan.regression,{unchanged:2,changed:[],inserted:0})
  held({...current,aliases:{}},batch(s),'unverified-alias')
  held(current,batch({...s,start:'2026-01-03'}),'cycle-overlap')
  held(current,batch({...s,opening:17,closing:17}),'balance-discontinuity')
  assert.throws(() => projectLedger({...current,aliases:{a:'A01',b:'A01'}}),/alias-conflict/)
  packet.accounts[0].debits++
  assert.throws(() => projectLedger(current),/invalid-snapshot/)
})

test('a covered December cycle cannot return as active with reissued IDs and digest', () => {
  const {cycle,transferred} = december()
  const previous = planImport(scope,batch(cycle,transferred)).next
  const reissue = {...transferred,id:'again',replacement:false,digest:hash('reissue'),
    rows:transferred.rows.map(r => ({...r,id:'again-'+r.id}))}
  held(previous,batch(reissue),'cycle-overlap')
  held(scope,batch({...cycle,rows:[],closing:0}),'row-count')
})

test('DBS grace period cannot admit an old movement with different derived tags', () => {
  const next = deposit('next',{start:'2002-01-01',end:'2002-01-31',opening:20,closing:0})
  for (const r of next.rows) r.signals = ['tax']
  held(batch(deposit()),batch(next),'cross-cycle-duplicate')
})

test('trusted aliases reserve their identities, and a new UOB deposit cannot overlap the baseline', () => {
  const current = {...scope,packet:syntheticPacket(),aliases:{'synthetic-account':'new'}}
  held(current,batch(deposit('dbs',{account:'A01'})),'account-conflict')
  held(current,batch(deposit()),'account-conflict')
  held(current,batch(deposit('old',{bank:'UOB',history:'new'})),'cycle-overlap')
  const next = deposit('new',{bank:'UOB',history:'new',start:'2026-01-04',end:'2026-01-31',rows:[],closing:40})
  const plan = planImport(current,batch(next))
  assert.equal(plan.ok,true)
  assert.equal(plan.after.gaps[0].reason,'unverified-opening')
})

test('missing transfer markers and rekeyed simultaneous card cycles cannot double-count December', () => {
  const {cycle, transferred} = december()
  const previous = {...transferred, replacement:false}
  held(scope,batch(previous,cycle),'ambiguous-card-identity')
  held(batch(previous),batch(cycle),'ambiguous-card-identity')
  held(batch(cycle),batch(previous),'ambiguous-card-identity')
  delete previous.replacement
  held(scope,batch(cycle,previous),'ambiguous-card-identity')
  held(scope,batch(cycle,{...previous,end:cycle.end}),'ambiguous-card-identity')
  const other = {...previous,rows:previous.rows.map(r => ({...r,ref:'other-'+r.ref}))}
  assert.equal(projectLedger(batch(cycle,other)).rows.length,208)
})

test('one-batch DBS document rekey held, distinct same-currency sections allowed', () => {
  const first = deposit()
  const other = deposit('other',{account:'second',digest:first.digest})
  held(scope,batch(first,other),'source-rekeyed')
  for (const row of other.rows) row.ref = 'second-reference'
  assert.equal(planImport(scope,batch(first,other)).ok,true)
})
