import {moneyView,prepareEvidence} from './money-adapter.mjs'
import {brokerView,prepareBroker} from './broker-adapter.mjs'
import {prepareLineage} from './ledger-adapter.mjs'
export function project(ctx){
 const money=moneyView(ctx),portfolio=brokerView(ctx)
 return {...money,portfolio,financeRevision:ctx.docs.length+':'+ctx.history.length}
}
export function prepare(ctx,action,args,isTool){
 if(!isTool&&action==='lineage')return prepareLineage(ctx,args)
 if(!isTool&&action==='broker')return prepareBroker(ctx,args)
 if(isTool&&action==='finance_evidence')return prepareEvidence(ctx,args)
 throw Error('Unknown operation')
}
