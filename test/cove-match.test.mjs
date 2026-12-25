import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcile } from '../src/cove/match/index.mjs'

const ownerId = 'synthetic-owner'
const date = '2030-04-08'
const currency = 'SGD'
const merchant = 'Example Kitchen'
const posting = (id, amountMinor = -1200, fields = {}) => ({
  id, amountMinor, ownerId, revision: 2, date, currency, description: merchant,
  accountId: 'account-a', kind: 'card', bank: 'Example', sourceRef: {statement: 's1', row: id},
  signals: [], ...fields
})
const proof = (id, type = 'receipt', fields = {}) => ({
  id, ownerId, revision: 1, date, type, currency, merchant, totalMinor: 1200,
  confidence: 'supported', sourceRef: {document: id}, provenance: {sessionId: 'synthetic-session'}, ...fields
})
const decision = (target, fields = {}) => ({ownerId, target, revision: 1, sourceRef: 'owner-action', ...fields})
const run = (rows, evidence = [], decisions = [], mappings = []) =>
  reconcile({ledger: {rows, ownerId, revision: 8}, evidence, decisions, mappings})
const row = (result, id) => result.rows.find(r => r.id === id)
test('two payments in one mail thread stay distinct by reference and fact on replay', () => {
  const ids = ['left', 'right']
  const rows = ids.map(id => posting(id, -1200, {reference: 'ref-' + id}))
  const receipts = ids.map(id => proof('mail-' + id, 'email', {
    sourceRef: 'one-thread', sourceFactId: 'fact-' + id, reference: 'ref-' + id
  }))
  const result = run(rows, receipts)
  assert.deepEqual(run(rows, receipts.toReversed()), result)
  assert.equal(result.rows.length, 2)
  for (const id of ids) assert.equal(row(result,id).primaryEvidenceId, 'mail-' + id)
  assert.equal(result.rows.reduce((n,r) => n+r.spendMinor,0), 2400)
  assert.throws(() => run(rows, [...receipts,{...receipts[0],id:'alias'}]), TypeError)
  assert.ok(run(rows, receipts.map(x => ({...x,reference:null}))).rows.every(r => !r.primaryEvidenceId))
})
const bill = proof('bill', 'tabby', {paidBy: 'me', shareMinor: 400})
const received = (id, amount, fields) => posting(id, amount, {kind: 'deposit', accountId: 'account-b',
  reference: id, signals: ['paynow'], ...fields})
const settlement = (id, totalMinor, fields) => proof('settle-' + id, 'settlement',
  {reference: id, totalMinor, billId: 'bill', ...fields})

test('one bank posting, one primary and supporting links, no mutation, stable revisions and provenance', () => {
  const rows = [posting('charge', -1200, {reference: 'order'})]
  const docs = [proof('alert', 'alert', {reference: 'order'}), proof('receipt', 'receipt', {
    merchant: 'EXAMPLE-kitchen', items: [{category: 'Dining', amountMinor: 1200}]
  }), proof('mail', 'email')]
  const before = structuredClone({rows, docs})
  const out = run(rows, docs)
  assert.deepEqual({rows, docs}, before)
  assert.deepEqual(out, run(rows, docs.toReversed()))
  assert.equal(out.rows.length, 1)
  const [r] = out.rows
  assert.equal(r.primaryEvidenceId, 'receipt')
  assert.deepEqual(r.supportingEvidenceIds, ['alert', 'mail'])
  assert.equal(r.spendMinor, 1200)
  assert.equal(r.category, 'Dining')
  assert.equal(r.confidence, 'high')
  assert.equal(r.revision, 2)
  assert.equal(out.revision, 8)
  assert.deepEqual(r.sourceRef, rows[0].sourceRef)
  assert.deepEqual(r.evidence[0].sourceRef, docs[1].sourceRef)
  assert.deepEqual(r.evidence[0].provenance, docs[1].provenance)
  assert.equal(r.evidence[0].ownerId, ownerId)
  assert.equal(r.evidence[0].revision, 1)
  assert.deepEqual(out.exceptions, [])
})

test('evidence arrives before the posting and cannot invent spend or cross currency, sign, date or account', () => {
  const e = proof('doc')
  for (const rows of [[], [posting('c', 1200)], [posting('d', -1200, {currency: 'USD'})],
    [posting('d', -1200, {date: '2030-05-01'})], [posting('d', -1201)]]) {
    const out = run(rows, [e])
    assert.equal(out.unmatched[0].reason, 'awaiting-posting')
    assert.equal(out.rows.length, rows.length)
    assert.deepEqual(out.exceptions, [])
  }
  const docs = [proof('x', 'invoice', {accountId: 'other'}), proof('y', 'receipt', {reference: 'wrong'}),
    proof('z', 'screenshot', {confidence: 'uncertain'}), proof('a', 'alert'), proof('b', 'email', {date: null})]
  const out = run([posting('d')], docs)
  assert.equal(out.unmatched.length, docs.length)
  assert.equal(out.rows[0].primaryEvidenceId, null)
  assert.ok(out.rows[0].reasons.includes('no-confirmed-evidence'))
  assert.equal(run([posting('d')], [e]).unmatched.length, 0)
})

test('generic descriptors cannot match, and ties need a unique owner choice', () => {
  assert.equal(run([posting('d', -1200, {description: 'Bank posting'})],
    [proof('doc', 'receipt', {merchant: 'Bank posting'})]).unmatched.length, 1)
  const rows = [posting('a'), posting('b')]
  const docs = [proof('doc')]
  const ambiguous = run(rows, docs)
  assert.deepEqual(ambiguous.unmatched[0].candidateIds, ['a','b'])
  assert.ok(ambiguous.rows.every(r => !r.primaryEvidenceId && r.flags.includes('ambiguous-evidence')))
  const selected = run(rows, docs, [decision('b', {primaryEvidenceId: 'doc'})])
  assert.equal(row(selected, 'b').primaryEvidenceId, 'doc')
  assert.equal(row(selected, 'a').primaryEvidenceId, null)
})

test('group cost stays at my share with partial, full and excessive credits in either order', () => {
  const charge = posting('expense')
  const receipt = proof('receipt', 'receipt', {items: [{category: 'Dining', amountMinor: 1200}]})
  const first = received('first', 250)
  const pay = settlement('first', 250)
  const partial = run([charge, first], [receipt, bill, pay])
  assert.equal(row(partial, 'expense').primaryEvidenceId, bill.id)
  assert.equal(row(partial, 'expense').spendMinor, 400)
  assert.deepEqual(row(partial, 'expense').items, [])
  assert.equal(row(partial, 'expense').outstandingMinor, 550)
  assert.equal(row(partial, 'first').role, 'reimbursement')
  assert.equal(row(partial, 'first').spendMinor, 0)
  for (const amount of [550,551]) {
    const rows = [charge, first, received('next', amount)]
    const docs = [bill, pay, settlement('next', amount)]
    const out = run(rows, docs)
    assert.deepEqual(out, run(rows.toReversed(), docs.toReversed()))
    assert.equal(row(out, 'expense').outstandingMinor, amount === 550 ? 0 : 800)
    assert.equal(out.unmatched.length, amount === 550 ? 0 : 2)
    assert.equal(row(out, 'first').role, amount === 550 ? 'reimbursement' : 'credit')
  }
})

test('settlement requires matching bill, reference, bank credit and chronological order', () => {
  const rows = [posting('expense'), received('first', 250)]
  for (const fields of [{reference: 'other'}, {billId: 'unknown'}, {date: '2030-04-07'}, {currency: 'USD'}]) {
    const out = run(rows, [bill, settlement('first', 250, fields)])
    assert.equal(row(out, 'expense').outstandingMinor, 800)
    assert.equal(row(out, 'first').role, 'credit')
  }
  const other = run(rows, [{...bill, paidBy: 'other'}])
  assert.equal(other.unmatched[0].reason, 'paid-by-other')
  assert.equal(row(other, 'expense').spendMinor, 1200)
})

test('refunds aggregate on the original debit only, reject excess, hold refunded groups', () => {
  const charge = posting('expense', -1200, {reference: 'purchase'})
  const refund = (id, value) => posting(id, value, {reference: 'purchase', signals: ['refund']})
  const rows = [charge, refund('a', 300), refund('b', 200)]
  const out = run(rows)
  assert.equal(row(out, 'expense').spendMinor, 700)
  assert.equal(row(out, 'expense').refundedMinor, 500)
  assert.equal(row(out, 'b').role, 'refund')
  const excess = run([...rows, refund('c', 701)])
  assert.equal(row(excess, 'expense').spendMinor, 1200)
  assert.ok(excess.rows.every(r => r.flags.includes('excess-refund')))
  const grouped = row(run(rows, [bill]), 'expense')
  assert.equal(grouped.spendMinor, null)
  assert.equal(grouped.outstandingMinor, null)
  assert.ok(grouped.flags.includes('group-refund'))
})

test('pair own transfers and card payments only when both legs are unique', () => {
  const debit = posting('out', -1200, {kind: 'deposit', reference: 'pair', signals: ['transfer']})
  const credit = received('in', 1200, {reference: 'pair'})
  const out = run([credit, debit])
  assert.ok(out.rows.every(r => r.role === 'own-transfer' && r.spendMinor === 0))
  const duplicate = run([credit, debit, {...credit, id:'other'}])
  assert.ok(duplicate.rows.every(r => r.flags.includes('ambiguous-transfer')))
  assert.equal(row(duplicate, 'out').spendMinor, null)
  const card = {...credit, kind:'card', signals:['payment'], reference:null}
  const payment = {...debit, signals:['payment'], reference:null}
  assert.equal(row(run([card,payment]), 'out').spendMinor, null)
  assert.ok(run([card,{...payment, signals:['cardPayment']}]).rows.every(r => r.role === 'card-payment'))
})

test('wallet evidence, a mirrored wallet purchase and wallet funding do not multiply cost', () => {
  const card = posting('bank', -1200, {signals:['wallet'], reference:'order'})
  const wallet = posting('mirror', -1200, {accountId:'wallet', kind:'wallet', reference:'order'})
  const doc = proof('wallet-evidence', 'wallet', {reference:'order', items:[{amountMinor:1200, category:'Travel'}]})
  const out = run([card,wallet], [doc])
  assert.equal(row(out, 'bank').spendMinor, 1200)
  assert.equal(row(out, 'bank').category, 'Travel')
  assert.equal(row(out, 'mirror').role, 'wallet-mirror')
  assert.equal(row(out, 'mirror').spendMinor, 0)
  assert.equal(row(run([card], [doc]), 'bank').spendMinor, 1200)
  const funding = run([card,{...wallet, amountMinor:1200, signals:['funding']}], [doc])
  assert.ok(funding.rows.every(r => r.role === 'wallet-funding' && r.spendMinor === 0))
})

test('remembered category is account and currency scoped, superseded and reversible', () => {
  const rows = [posting('first'), posting('repeat', -50), posting('other', -50, {accountId:'other'}),
    posting('foreign', -50, {currency:'USD'})]
  const d = decision('first', {category:'Dining', remember:true})
  const out = run(rows, [], [d])
  assert.equal(row(out, 'repeat').category, 'Dining')
  assert.equal(row(out, 'other').category, null)
  assert.equal(row(out, 'foreign').category, null)
  assert.equal(run([rows[1]], [], [], out.mappings).rows[0].category, 'Dining')
  assert.deepEqual(run(rows, [], [decision('first', {revision:2}), d], out.mappings).mappings, [])
  const conflicting = run(rows, [], [d, decision('repeat', {category:'Travel', remember:true})])
  assert.equal(conflicting.mappings.length, 2)
  assert.ok(run([posting('later')], [], [], conflicting.mappings).rows[0].flags.includes('conflicting-mappings'))
  assert.deepEqual(run([posting('first', -1200, {description:'PAYPAL'})], [], [d]).mappings, [])
})

test('routine unmatched purchases stay quiet, financial conflicts outrank advisories', () => {
  const rows = [1,2,3,4].map(i => posting('routine-' + i, i === 4 ? -201 : -100, {date:'2030-04-0' + i}))
  rows.push(posting('fee', -70, {signals:['fee']}), posting('move', -20, {signals:['transfer']}))
  const out = run(rows, [], [decision('routine-2', {expected:false})])
  assert.deepEqual(out.exceptions.map(x => x.reason), ['owner-flagged', 'confirm-purpose', 'fee-charge', 'amount-spike'])
  assert.deepEqual(run(rows, [], [decision('fee', {expected:true}), decision('routine-4', {expected:true}),
    decision('move', {purpose:'funding'})]).exceptions, [])
})

test('fail closed on mixed owners, duplicate IDs or revisions, invalid facts and unbalanced items', () => {
  const rows = [posting('d')]
  for (const fn of [
    () => run([posting('x', -1, {ownerId:'other'})]),
    () => run(rows, [proof('e', 'receipt', {ownerId:'other'})]),
    () => run(rows, [], [decision('d', {ownerId:'other'})]),
    () => run(rows, [], [], [{id:'bad', ownerId:'other', merchant, accountId:'a', currency, category:'Other'}]),
    () => run([...rows, ...rows]), () => run(rows, [bill, bill]),
    () => run(rows, [], [decision('d'), decision('d')]),
    () => run([posting('x', -1, {date:'2030-02-30'})]), () => run([posting('x', 1.2)]),
    () => run([posting('x', Number.MAX_SAFE_INTEGER + 1)]),
    () => run(rows, [proof('e', 'receipt', {items:[{category:'Other', amountMinor:2}]})]),
    () => run(rows, [{...bill, shareMinor:1201}])
  ]) assert.throws(fn, TypeError)
  const missing = run([posting('x', -1, {date:null})])
  assert.equal(missing.rows[0].spendMinor, null)
  assert.equal(missing.exceptions[0].reason, 'missing-posting-facts')
})

test('held wallet legs cannot absorb refunds or become negative, waiver requires a fee', () => {
  const card = posting('bank', -1200, {signals:['wallet'], reference:'order'})
  const mirror = posting('wallet', -1200, {accountId:'wallet', kind:'wallet', reference:'order'})
  const refund = posting('credit', 100, {signals:['refund'], reference:'order'})
  const out = run([card,mirror,{...mirror,id:'another'},refund])
  assert.equal(row(out, 'bank').spendMinor, null)
  assert.equal(row(out, 'credit').role, 'credit')
  assert.ok(out.rows.every(r => r.spendMinor === null || r.spendMinor >= 0))
  const waiver = {...refund,signals:['waiver']}
  assert.equal(row(run([{...card,signals:[]},waiver]), 'bank').spendMinor, 1200)
  assert.equal(row(run([{...card,signals:['interest']},waiver]), 'bank').spendMinor, 1100)
})

test('an owner-selected receipt and invalid choices both prevent a supporting bill changing cost', () => {
  const docs = [proof('receipt'), bill]
  for (const primaryEvidenceId of ['receipt','missing']) {
    const out = run([posting('a')], docs, [decision('a', {primaryEvidenceId})])
    const [r] = out.rows
    assert.equal(r.spendMinor, 1200)
    assert.equal(r.outstandingMinor, 0)
    assert.equal(r.primaryEvidenceId, primaryEvidenceId === 'receipt' ? 'receipt' : null)
    assert.equal(r.flags.includes('invalid-evidence-choice'), primaryEvidenceId === 'missing')
  }
})

test('a wallet mirror can bind evidence to its unique bank leg even without a bank wallet signal', () => {
  const card = posting('bank', -1200, {reference:'order'})
  const wallet = posting('mirror', -1200, {accountId:'wallet', kind:'wallet', reference:'order'})
  const doc = proof('items', 'wallet', {accountId:'wallet', items:[{amountMinor:1200, category:'Travel'}]})
  const out = run([card,wallet], [doc])
  assert.equal(row(out, 'bank').category, 'Travel')
  assert.equal(row(out, 'mirror').spendMinor, 0)
  const payment = {...card, signals:['wallet','cardPayment']}
  assert.equal(run([payment], [{...doc,accountId:'account-a'}]).rows[0].spendMinor, null)
})

test('source references and evidence metadata remain independent after return, a fact cannot fund two bills', () => {
  const d = posting('charge'), e = proof('e')
  const [r] = run([d], [e]).rows
  d.sourceRef.row = 'changed'
  e.provenance.sessionId = 'changed'
  assert.equal(r.sourceRef.row, 'charge')
  assert.equal(r.evidence[0].provenance.sessionId, 'synthetic-session')
  assert.throws(() => run([d,posting('another')], [
    {...bill, transactionId:'charge',sourceRef:{doc:'d',row:1}},
    {...bill, transactionId:'another',id:'replay',sourceRef:{row:1,doc:'d'}}
  ]), /duplicate evidence source fact/)
  assert.throws(() => run([d],[{...e,provenance:{ownerId:'another'}}]), /provenance owner/)
})

test('settlements can identify another payer, unknown mappings and invalid ISO currencies fail closed', () => {
  const out = run([posting('charge'),received('credit',300)], [bill,settlement('credit',300,{paidBy:'other'})])
  assert.equal(row(out,'charge').outstandingMinor,500)
  assert.throws(() => run([posting('d', -1, {currency:'ZZZ'})]), /currency/)
  assert.throws(() => run([posting('d')], [], [], [{ownerId,id:'rule',category:'Unknown',currency,merchant,accountId:'account-a'}]), /mapping/)
  assert.throws(() => run([posting('d', null, {amount:-1})]), /conflicting aliases/)
})

test('self-paid settlement cannot close an incoming receivable', () => {
  const out = run([posting('charge'), received('credit',800)], [bill, settlement('credit',800,{paidBy:'me'})])
  assert.equal(row(out,'charge').outstandingMinor,800)
  assert.equal(row(out,'credit').role,'credit')
  assert.equal(row(out,'credit').primaryEvidenceId,null)
  assert.ok(row(out,'credit').flags.includes('unverified-settlement'))
})

test('a later decision revokes a persisted mapping outside its posting window', () => {
  const source = decision('original', {category:'Travel',remember:true})
  const {mappings} = run([posting('original')], [], [source])
  const repeat = [posting('repeat')]
  assert.equal(run(repeat, [], [source], mappings).rows[0].category, 'Travel')
  const revoked = run(repeat, [], [source, decision('original', {revision:2,remember:false})], mappings)
  assert.deepEqual(revoked.mappings, [])
  assert.equal(revoked.rows[0].category, null)
})

test('conflicting purpose holds transfer pairing, competing bills need an owner selection', () => {
  const debit = posting('out', -1200, {kind:'deposit',reference:'pair',signals:['paynow']})
  const credit = received('in', 1200, {reference:'pair'})
  const out = run([debit,credit], [], [decision('out', {purpose:'purchase'})])
  assert.ok(out.rows.every(r => r.flags.includes('ambiguous-transfer')))
  assert.equal(row(out, 'out').spendMinor, null)
  const docs = [bill,{...bill,id:'competing',shareMinor:200,sourceRef:'another'}]
  const held = run([posting('charge')], docs)
  assert.equal(held.unmatched.length,2)
  assert.ok(held.rows[0].flags.includes('conflicting-evidence'))
  assert.equal(run([posting('charge')], docs,[decision('charge',{primaryEvidenceId:'competing'})]).rows[0].spendMinor,200)
})

test('normal transfer signals do not pair on inconsistent references', () => {
  const d = posting('a', -1200, {kind:'deposit', reference:'one',signals:['transfer']})
  const credit = received('two',1200)
  assert.equal(row(run([d,credit]),'a').spendMinor,null)
})

test('a credit with mixed signals cannot refund a fee and settle a group bill twice', () => {
  const charge = posting('expense')
  const fee = posting('fee', -300, {accountId:'account-b',reference:'credit',signals:['fee']})
  const credit = received('credit',300,{signals:['paynow','waiver']})
  const out = run([charge,fee,credit],[bill,settlement('credit',300)])
  assert.equal(row(out,'expense').outstandingMinor,800)
  assert.equal(row(out,'fee').spendMinor,0)
  assert.equal(row(out,'credit').role,'fee-credit')
  assert.deepEqual(row(out,'credit').relatedIds,['fee'])
  assert.equal(out.unmatched.length,1)
})
test('Evidence order cannot inflate a shared wallet purchase or settle from a card credit',()=>{
 const charge=posting('charge',-1200,{signals:['wallet']})
 const wallet=proof('verified-order','wallet',{items:[{category:'Dining',amountMinor:1200}]})
 const cardCredit=received('pay',800,{kind:'card'})
 const a=run([charge,cardCredit],[wallet,bill,settlement('pay',800)])
 assert.equal(row(a,'charge').spendMinor,400)
 assert.equal(row(a,'charge').outstandingMinor,800)
 assert.equal(row(a,'pay').primaryEvidenceId,null)
 const conflicting=run([posting('x')],[bill,{...bill,id:'different',sourceRef:'other',shareMinor:20}])
 assert.equal(row(conflicting,'x').spendMinor,null)
 assert.equal(row(conflicting,'x').outstandingMinor,null)
})
test('An unresolved historical purpose never becomes verified spending',()=>{
 for(const category of [null,'Unclassified','C012','Unknown']){
  const r=run([posting('old',-100,{kind:'historical',category})]).rows[0]
  assert.equal(r.spendMinor,null)
 }
 const receipt=proof('item','receipt',{category:'Dining'})
 const original=posting('old',-1200,{kind:'historical',category:'Travel'})
 assert.equal(run([original],[receipt]).rows[0].category,'Travel')
 assert.equal(run([posting('x')],[receipt],[decision('x',{category:'Unknown'})]).rows[0].category,'Unknown')
})
test('Payment credits cannot refund a purchase on the same reference',()=>{
 const credit=posting('in',800,{reference:'pay',signals:['refund','payment']})
 const out=run([posting('charge',-1200,{reference:'pay'}),credit])
 assert.equal(row(out,'charge').refundedMinor,0)
})
test('Approved funding wins over fee labels. Instalment alerts link without creating spend.',()=>{
 const fund=posting('fund',-1200,{signals:['wallet','fee']})
 assert.equal(run([fund],[],[decision('fund',{purpose:'funding'})]).rows[0].spendMinor,0)
 const plan=posting('plan',-1200,{signals:['instalment'],reference:'plan'})
 const item=proof('order','instalment',{reference:'plan'})
 const result=run([plan],[item]).rows[0]
 assert.equal(result.primaryEvidenceId,'order')
 assert.equal(result.spendMinor,null)
})
test('An itemized wallet debit cannot multiply an existing charge with the same reference',()=>{
 const card=posting('bank',-1200,{reference:'order',description:'Shopee'})
 const bank=posting('deposit',-1200,{kind:'deposit',signals:['wallet'],reference:'order',accountId:'b'})
 const doc=proof('w','wallet',{transactionId:'deposit',items:[{category:'Shopping',amountMinor:1200}]})
 const result=run([bank,card],[doc])
 assert.equal(row(result,'deposit').spendMinor,null)
 assert.equal(row(result,'bank').spendMinor,1200)
 assert.equal(row(result,'deposit').role,'unresolved')
 const choices=run([posting('a'),posting('b')],[bill])
 assert.ok(choices.rows.every(r=>r.spendMinor===null))
 assert.equal(run([card],[proof('email','email',{merchant:'Shopee'})]).rows[0].primaryEvidenceId,null)
})
