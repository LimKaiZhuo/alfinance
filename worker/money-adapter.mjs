import {label as reportLabel} from '../public/cove/reports/validation.js'
import {matchedShopee} from '../public/cove/reports/sources.js'
import {auditCoverage} from './coverage.mjs'
import {reconcile} from '../src/cove/match/index.mjs'
import {projectBank} from './ledger-adapter.mjs'
import {check,fields,token,label} from '../src/cove/ledger/statements.mjs'

function evidenceRecord(e,revision){
 fields(e,'id sourceRef sourceFactId channel orderId type date currency totalMinor merchant reference accountId bank category transactionId shareMinor paidBy billId confidence items')
 check(token(e.id)&&token(e.sourceRef)&&['screenshot','email','tabby','receipt','invoice','alert','settlement','wallet','instalment','waiver'].includes(e.type))
 check(['Tabby','Gmail','Grab','Shopee','PayLah','UOB','DBS','Receipt','Screenshot'].includes(e.channel))
 check(['supported','uncertain'].includes(e.confidence)&&/^[A-Z]{3}$/.test(e.currency)&&/^20\d\d-\d\d-\d\d$/.test(e.date))
 check(Number.isSafeInteger(e.totalMinor)&&e.totalMinor>0)
 for(const k of ['sourceFactId','accountId','transactionId','reference','billId'])if(k in e)check(token(e[k]))
 if('orderId'in e)check(e.channel==='Shopee'&&token(e.orderId)&&['receipt','email','invoice'].includes(e.type))
 if('bank'in e)check(['UOB','DBS'].includes(e.bank))
 const safe=x=>label(x)&&reportLabel(x,80)&&!/[<>]|www\./i.test(x)
 for(const k of ['merchant','category'])if(k in e)check(safe(e[k]))
 if('shareMinor'in e)check(e.type==='tabby')
 if('paidBy'in e)check(['me','other'].includes(e.paidBy)&&['settlement','tabby'].includes(e.type))
 if('items'in e){
  check(Array.isArray(e.items)&&e.items.length<=150)
  for(const x of e.items){
   fields(x,'category amountMinor')
   check(safe(x.category)&&Number.isSafeInteger(x.amountMinor)&&x.amountMinor>0)
  }
 }
 return {...e,ownerId:'current',revision,provenance:{channel:e.channel}}
}
export function moneyView(ctx){
 const ledger=projectBank(ctx)
 const evidence=ctx.docs.filter(x=>x.type).map(e=>({...e,sourceRef:e.id,ownerId:ledger.ownerId,revision:1}))
 for(const v of ctx.versions.filter(x=>x.kind==='evidence')){
  for(const item of v.body.evidence)evidence.push(evidenceRecord(item,v.version))
 }
 const decisions=ctx.history.map(x=>({...x,ownerId:ledger.ownerId,sourceRef:x.target+'-'+x.revision}))
 const rows=ledger.rows.map(r=>({...r,sourceRef:r.sourceRefs[0]}))
 const reconciliation=reconcile({ledger:{...ledger,rows},evidence,decisions})
 const byId=new Map(ledger.rows.map(x=>[x.id,x]))
 for(const r of reconciliation.rows){
  if(r.kind!=='historical')continue
  const original=r.originalCategory
  const effective=byId.get(r.id)
  // Never use opaque codes as merchant evidence or infer an approved purpose.
  if(effective.category){
   r.category=effective.category
   r.reasons.push(effective.reason)
   if(effective.decisions.at(-1)?.category&&['Income','Transfer','Savings','Investment'].includes(original)){
    r.spendMinor=null
    r.reasons.push('owner-history-conflict')
   }
  }else if(/^C\d{3}$/.test(original)||effective.historyConflict||effective.reason==='unapproved-history'){
   r.category=original
   r.spendMinor=null
   r.confidence='unconfirmed'
   r.reasons.push(effective.reason)
  }
 }
 const byProof=new Map(evidence.map(x=>[x.id,x]))
 const marketRows=reconciliation.rows.map(r=>{
  const proof=r.evidence.some(x=>x.provenance?.channel==='Shopee'&&['transaction-id','reference'].includes(x.basis))
  return proof?{...r,description:'Shopee'}:r
 })
 reconciliation.shopee=matchedShopee(marketRows)
 const marketById=new Map(reconciliation.rows.map(r=>[r.id,r]))
 for(const fact of reconciliation.shopee){
  if(fact.role!=='purchase'||fact.status!=='verified')continue
  const sale=marketById.get(fact.transactionId)
  const ids=new Set(sale.evidence.filter(e=>['transaction-id','reference'].includes(e.basis))
   .map(e=>byProof.get(e.id)?.orderId).filter(Boolean))
  if(ids.size===1)fact.orderId=[...ids][0]
  if(ids.size>1)fact.status='unknown'
 }
 const audit=auditCoverage(ledger,reconciliation)
 return {ledger,reconciliation,coverage:{...ledger.coverage,audit}}
}
export function prepareEvidence(ctx,args){
 const {id,requestId,expected,evidence}=args
 check(token(id)&&expected===0&&Array.isArray(evidence)&&evidence.length>0&&evidence.length<=100)
 const record={kind:'evidence',artifact:id,requestId,expected,body:{evidence}}
 moneyView({...ctx,versions:[...ctx.versions,{...record,version:1}]})
 return [record]
}
