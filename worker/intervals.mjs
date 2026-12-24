import {validateCoverage} from './ledger-adapter.mjs'
import {moneyView} from './money-adapter.mjs'
import {Hold} from '../src/cove/ledger/statements.mjs'

// Coverage is for this exact authenticated source projection. A later import
// can invalidate an earlier account declaration. Fail closed, never fall back
// to another attestation or let a stale approval block the rest of the ledger.
export function verifiedIntervals(ctx,money){
 const item=ctx.versions.findLast(v=>v.kind==='lineage'&&Object.hasOwn(v.body,'coverage'))
 if(!item)return {}
 const coverage=item.body.coverage
 money??=moneyView(ctx)
 const {ledger,reconciliation}=money
 let finance
 try{finance=validateCoverage(ctx,ledger,coverage)}
 catch(error){if(error instanceof Hold)return {};throw error}
 const result={finance}
 if(!coverage.shopee||!Array.isArray(reconciliation?.shopee))return result
 const dates=new Map(ledger.rows.filter(r=>r.currency===finance.currency).map(r=>[r.id,r.date]))
 const expected=new Set(coverage.shopee.transactionIds)
 for(const fact of reconciliation.shopee){
  const date=dates.get(fact.transactionId)
  if(!date||date<finance.start||date>finance.end)continue
  if(fact.status!=='verified'||!expected.delete(fact.transactionId))return result
 }
 if(!expected.size)result.shopee={...finance}
 return result
}
