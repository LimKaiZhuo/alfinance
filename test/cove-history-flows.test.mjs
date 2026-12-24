import {test} from 'node:test'
import assert from 'node:assert/strict'
import {syntheticPacket} from './synthetic-packet.mjs'
import {reconcile} from '../src/cove/match/index.mjs'
import {auditCoverage} from '../worker/coverage.mjs'
import {moneyView} from '../worker/money-adapter.mjs'
import {buildDefaults,project} from '../public/cove/reports/model.js'

const packet=syntheticPacket()
const {date,alias}=packet.rows[0]
const ownerId='synthetic-owner', currency='SGD', revision=1
const posting=(id,flow,amount,legacy={},fields={})=>({
 id,date,currency,account:alias,kind:'historical',amount,originalCategory:'C001',
 category:'Other',reason:'recovered',revision:0,decisions:[],
 legacy:{kind:'deposit',flow,state:'accepted',source:'human_review',revision:1,sourceRef:id,...legacy},
 ...fields
})
const read=(rows,evidence=[])=>{
 const ledger={ownerId,revision,rows,coverage:{historicalRows:rows.filter(r=>r.kind==='historical').length}}
 const decisions=rows.flatMap(r=>r.decisions)
 const reconciliation=reconcile({ledger,evidence,decisions})
 const audit=auditCoverage(ledger,reconciliation)
 const state={ownerId,revision,ledger,reconciliation,asOf:packet.asOf,
   coverage:{finance:{complete:true,currency,start:'2025-12-04',end:packet.asOf}}}
 const report=project(state,buildDefaults(state)[0])
 return {audit,ledger,reconciliation,current:report.current,get:id=>reconciliation.rows.find(r=>r.id===id)}
}

test('Restored flow controls cost independently of category and by-source decision counts',()=>{
 const rows=[
  posting('purchase','expense',-10,{kind:'card',source:'codex_final_auto_v1'},{category:'Transfer'}),
  posting('transfer','internal_transfer',-10),
  posting('incoming','internal_transfer',10),
  posting('pay','credit_card_payment',-10),
  posting('received','credit_card_payment',10,{kind:'card'}),
  posting('income','income',10),
  posting('cash','cash_withdrawal',-10),
  posting('fee','fee',-2,{source:'codex_verified_auto'}),
  posting('interest','interest',-3,{source:'codex_verified_auto_v3'}),
  posting('credit','interest',3)
 ]
 const {audit,current,get,reconciliation}=read(rows)
 assert.equal(current.minor,15)
 assert.deepEqual(current.entries.map(e=>e.row.id),['fee','interest','purchase'])
 assert.equal(get('purchase').category,'Transfer')
 for(const r of rows)assert.equal(get(r.id).category,r.category)
 assert.equal(audit.classified,3)
 assert.equal(audit.current.named,rows.length)
 assert.equal(audit.regressions,0)
 assert.deepEqual(audit.byReason,{recovered:3})
 assert.deepEqual(audit.restored.bySource,{human_review:7,codex_final_auto_v1:1,codex_verified_auto:1,codex_verified_auto_v3:1})
 assert.equal(audit.restored.confirmed,rows.length)
 assert.equal(audit.restored.unresolved,0)
 assert.deepEqual(reconciliation.exceptions.map(e=>[e.id,e.reason]),[['fee','fee-charge'],['interest','fee-charge']])
 assert.deepEqual(read(rows.toReversed()).reconciliation,reconciliation)
})

test('Unresolved, invalidated and predicted rows cannot become costs from labels, signals, receipts or amount matches',()=>{
 const states=['pending','predicted','invalidated']
 const rows=states.map((state,i)=>posting(state,'expense',i===0?1:-1,{state,source:null},{signals:['fee']}))
 const receipts=states.map(id=>({id,transactionId:id,ownerId,date,currency,totalMinor:1,
   type:'receipt',confidence:'supported',category:'Other'}))
 const {audit,current,get,reconciliation}=read(rows,receipts)
 assert.equal(current.minor,null)
 assert.equal(reconciliation.unmatched.length,3)
 assert.equal(audit.held,2)
 assert.equal(audit.restored.held,3)
 assert.equal(audit.restored.confirmed,0)
 assert.equal(audit.restored.unresolved,3)
 assert.equal(audit.current.coded,3)
 for(const id of states){
  assert.equal(get(id).category,'C001')
  assert.equal(get(id).spendMinor,null)
  assert.equal(get(id).confidence,'unconfirmed')
  assert.equal(get(id).primaryEvidenceId,null)
 }
})

test('Incorrect signs, unlinked refunds and adjustments remain visibly held, no invented offsets',()=>{
 const rows=[
  posting('sale','expense',-1,{}, {ref:'common'}),
  posting('credit','refund',1,{}, {ref:'common',signals:['refund']}),
  posting('adjustment','adjustment',-1),
  posting('wrong','expense',1),posting('income','income',-1),posting('fee','fee',1),
  posting('pay','credit_card_payment',1),posting('card','credit_card_payment',-1,{kind:'card'}),
  posting('withdrawal','cash_withdrawal',1),posting('out','refund',-1)
 ]
 const {audit,current,get}=read(rows)
 assert.equal(current.minor,null)
 assert.equal(current.observed,1)
 assert.equal(audit.restored.held,rows.length-1)
 assert.equal(get('sale').refundedMinor,0)
 assert.deepEqual(get('credit').flags,['unlinked-refund'])
 assert.deepEqual(get('adjustment').flags,['unallocated-adjustment'])
 for(const r of rows.slice(3)){
  assert.equal(get(r.id).spendMinor,null)
  assert.deepEqual(get(r.id).flags,['historical-sign-conflict'])
 }
})

test('Owner overrides supersede restored labels without overriding the historical cash movement',()=>{
 const make=(id,flow,category,other={})=>posting(id,flow,-1,{},{
  revision,category,reason:'manual',decisions:[{ownerId,target:id,revision,category,...other}]
 })
 const {get,audit}=read([make('x','expense','Unknown'),make('y','internal_transfer','Other'),
  make('z','expense','Other',{purpose:'funding'}),make('w','expense','Other')])
 assert.equal(get('x').category,'Unknown')
 assert.equal(get('x').classified,false)
 assert.equal(get('y').spendMinor,0)
 assert.equal(get('z').spendMinor,null)
 assert.deepEqual(get('z').flags,['owner-history-conflict'])
 assert.equal(audit.restored.overrides,4)
 assert.deepEqual(audit.byReason,{unresolved:1,'owner-category':1})
 assert.equal(audit.regressions,0)
})

test('Only a confirmed shared bill and linked bank credit can reduce outstanding cost',()=>{
 const sale=posting('sale','expense',-10,{kind:'card'})
 const pay={id:'pay',date,currency,amount:3,kind:'deposit',account:'bank',revision:0,signals:['paynow'],decisions:[]}
 const bill={id:'bill',type:'tabby',transactionId:sale.id,ownerId,date,currency,confidence:'high',totalMinor:10,
  paidBy:'me',shareMinor:4}
 const settlement={...bill,id:'settlement',type:'settlement',paidBy:'other',totalMinor:3,billId:bill.id,transactionId:pay.id}
 const {get,current}=read([sale,pay],[bill,settlement])
 assert.equal(current.minor,4)
 assert.equal(get(sale.id).outstandingMinor,3)
 assert.equal(get(pay.id).role,'reimbursement')
 const credit=posting('pay','income',3,{}, {signals:['paynow']})
 assert.equal(read([sale,credit],[bill,settlement]).get(sale.id).outstandingMinor,6)
})

test('Historical scope, category, cost, source and identity regressions fail closed',()=>{
 const rows=[posting('x','expense',-1)]
 for(const patch of [{revision:null},{sourceRef:null},{source:'other'},{state:'other'},{ownerId:'other'},{flow:'other'}])
  assert.throws(()=>read([posting('x','expense',-1,patch)]))
 for(const patch of [{category:'Unknown'},{category:'Travel'},{kind:'card'},{spendMinor:0},
    {ownerId:'other'},{revision:10},{legacy:{...rows[0].legacy,revision:10}}]){
  const {ledger,reconciliation}=read(rows)
  Object.assign(reconciliation.rows[0],patch)
  assert.throws(()=>auditCoverage(ledger,reconciliation))
 }
})

test('Pre-archive coded rows retain their opaque label while awaiting stable identity proof',()=>{
 const source=syntheticPacket()
 source.accounts[0].categories[0].category=source.rows[0].category='C001'
 const ctx={packet:source,docs:[],history:[],versions:[],digest:'1'.repeat(64)}
 const {coverage,reconciliation}=moneyView(ctx)
 assert.equal(coverage.audit.current.coded,1)
 assert.equal(coverage.audit.restored.total,0)
 assert.equal(reconciliation.rows[0].spendMinor,null)
 assert.equal(reconciliation.rows[0].category,'C001')
})
