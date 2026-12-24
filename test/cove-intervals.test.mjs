import test from 'node:test'
import assert from 'node:assert/strict'
import {prepareLineage} from '../worker/ledger-adapter.mjs'
import {verifiedIntervals} from '../worker/intervals.mjs'
import {moneyView} from '../worker/money-adapter.mjs'
import {buildDefaults,project} from '../public/cove/reports/model.js'
import {statementPacket} from './synthetic-packet.mjs'

const id=n=>String(n).padStart(32,'0')
const span={start:'2026-01-04',end:'2026-01-31',currency:'SGD'}
function setup(){
 const packet=statementPacket()
 const base={...span,kind:'deposit',currency:'SGD',rows:[],opening:18,closing:18}
 const docs=[
  {...base,id:'one',account:id(1),bank:'UOB',history:'A01',digest:'a'.repeat(64),end:'2026-01-16'},
  {...base,id:'two',account:id(1),bank:'UOB',history:'A01',digest:'b'.repeat(64),start:'2026-01-17'},
  {...base,id:'three',account:id(2),bank:'DBS',digest:'c'.repeat(64),kind:'card',start:null,closing:-82,
   rows:[{id:'purchase',description:'Shopee',date:'2026-01-05',purchase:'2026-01-05',amount:-100}]}
 ]
 const aliases={kind:'lineage',artifact:'aliases',body:{aliases:{[id(1)]:'A01'},issuer:id(9),historicalDecisions:[]}}
 const ctx={packet,docs,now:'2026-02-02T00:00:00Z',history:[],versions:[aliases],digest:'d'.repeat(64),issuer:id(9)}
 const coverage={...span,approved:true,sourceRef:'audit',expectedAccounts:[id(1),id(2)],
  statementIds:['one','two','three'],cardStarts:[{id:'three',start:span.start}]}
 const body={aliases:{[id(1)]:'A01'},issuer:id(9),historicalDecisions:[],coverage}
 const save=()=>ctx.versions.push(...prepareLineage(ctx,{id:'declaration',requestId:'owner-scope',body}))
 return {ctx,coverage,body,save}
}
test('Only a bounded account-complete owner attestation supplies zero days or totals',()=>{
 const {ctx,save}=setup()
 assert.deepEqual(verifiedIntervals(ctx),{})
 save()
 const money=moneyView(ctx)
 const coverage=verifiedIntervals(ctx,money)
 assert.deepEqual(coverage,{finance:{...span,complete:true}})
 const state={...money,coverage,ownerId:'current',revision:1,asOf:span.end,currency:span.currency}
 const [report]=buildDefaults(state)
 const result=project(state,report,'1W')
 assert.equal(result.current.minor,0)
 assert.equal(result.current.points.length,7)
 assert.equal(project(state,report,'1M').current.reason,'Incomplete coverage')
 assert.equal(project({...state,coverage:{}},report,'1W').current.minor,null)
})
test('Reject missing, duplicated, disjoint, future, or unverifiable sources',()=>{
 const changes=[
  c=>c.approved=false,c=>c.sourceRef='',c=>c.currency='USD',c=>c.start='2026-01-03',
  c=>c.end='2026-02-01',c=>c.end='2026-01-32',c=>c.expectedAccounts.pop(),
  c=>c.expectedAccounts.push(id(4)),c=>c.statementIds.push('other'),c=>c.statementIds.push('one'),
  c=>c.statementIds.shift(),c=>delete c.cardStarts,c=>c.cardStarts[0].start='2025-02-01',
  c=>c.cardStarts[0].start='2026-01-06',c=>c.shopee=true,
  c=>c.shopee={approved:true,sourceRef:'shop',transactionIds:['unverified']},
  (_,ctx)=>ctx.docs[1].start='2026-01-18',(_,ctx)=>ctx.now='2026-01-10T00:00:00Z',
  (_,ctx)=>ctx.docs[1].closing=100
 ]
 for(const change of changes){
  const {ctx,coverage,save}=setup()
  change(coverage,ctx)
  assert.throws(save,String(change))
 }
})
test('Later account invalidates current attestation while the earlier source remains reproducible',()=>{
 const {ctx,save}=setup()
 save()
 const historical=structuredClone(ctx)
 ctx.docs.push({...ctx.docs[0],bank:'DBS',history:null,id:'four',account:id(3),digest:'f'.repeat(64)})
 assert.deepEqual(verifiedIntervals(ctx),{})
 assert.equal(verifiedIntervals(historical).finance.complete,true)
})
test('Shopee requires a separate declaration and exact verified evidence, including nonzero totals',()=>{
 const {coverage,ctx,save}=setup()
 const card=ctx.docs[2]
 card.rows[0].ref='purchase-ref'
 card.rows.push({id:'refund',description:'Shopee',ref:'purchase-ref',signals:['refund'],
  date:'2026-01-09',purchase:'2026-01-09',amount:25})
 card.closing+=25
 coverage.shopee={approved:true,sourceRef:'orders',transactionIds:['purchase','refund']}
 save()
 assert.equal(verifiedIntervals(ctx).shopee,undefined)
 ctx.versions.push({kind:'evidence',version:1,body:{evidence:[{id:'slip',channel:'Shopee',type:'receipt',
  sourceRef:'receipt',date:'2026-01-05',confidence:'supported',currency:'SGD',totalMinor:100,
  transactionId:'purchase',orderId:'order',merchant:'Shopee',category:'Shopping'}]}})
 const money=moneyView(ctx)
 const intervals=verifiedIntervals(ctx)
 assert.deepEqual(intervals.shopee,{...span,complete:true})
 const state={...money,coverage:intervals,ownerId:'current',revision:1,asOf:span.end,currency:span.currency}
 const template=buildDefaults(state).find(r=>r.kind==='shopee')
 const analysis=project(state,{...template,cadence:'adhoc',id:'trip',start:span.start})
 assert.equal(analysis.current.minor,75)
 assert.equal(analysis.purchases.selected.grossMinor,100)
 assert.equal(analysis.purchases.selected.refundMinor,25)
 assert.equal(analysis.purchases.selected.orders,1)
 assert.equal(analysis.previous.minor,null)
 coverage.shopee.transactionIds=['purchase']
 assert.equal(verifiedIntervals(ctx).shopee,undefined)
})
test('Owner-supplied start cannot overlap an earlier card statement',()=>{
 const {ctx,coverage,save}=setup()
 const earlier='2025-12-31'
 ctx.docs.push({...ctx.docs[2],id:'earlier',end:earlier,opening:28,closing:18,digest:'e'.repeat(64),
  rows:[{id:'earlier-row',description:'Market',date:earlier,purchase:earlier,amount:-10}]})
 coverage.cardStarts[0].start=earlier
 assert.throws(save)
 coverage.cardStarts[0].start='2026-01-01'
 save()
 assert.equal(verifiedIntervals(ctx).finance.complete,true)
})
test('A separate explicit zero-order audit is required for a covered zero Shopee period',()=>{
 const {ctx,coverage,save}=setup()
 ctx.docs[2].rows[0].description='Cafe'
 coverage.shopee={approved:true,sourceRef:'orders',transactionIds:[]}
 save()
 assert.equal(verifiedIntervals(ctx).shopee.complete,true)
 const body={...ctx.versions.at(-1).body,coverage:{...coverage}}
 delete body.coverage.shopee
 ctx.versions.push(...prepareLineage(ctx,{id:'superseding',requestId:'replace-span',body}))
 assert.deepEqual(verifiedIntervals(ctx),{finance:{...span,complete:true}})
})
