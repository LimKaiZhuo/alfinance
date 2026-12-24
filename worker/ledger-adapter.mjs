import {projectLedger,planImport} from '../src/cove/ledger/index.mjs'
import {check,fields} from '../src/cove/ledger/statements.mjs'
const ownerId='current'
export function ledgerInput({packet,docs,history,versions,digest,issuer}){
 const aliases={},historicalDecisions=[]
 const lineage=versions.filter(r=>r.kind==='lineage')
 for(const {body} of lineage){
  fields(body,'aliases issuer historicalDecisions')
  check(/^[0-9a-f]{32}$/.test(body.issuer)&&(!issuer||body.issuer===issuer))
  issuer=body.issuer
  check(body.aliases?.constructor===Object&&Array.isArray(body.historicalDecisions))
  for(const [account,alias] of Object.entries(body.aliases)){
   check(/^[0-9a-f]{32}$/.test(account)&&(!Object.hasOwn(aliases,account)||aliases[account]===alias))
   aliases[account]=alias
  }
  for(const d of body.historicalDecisions){
   fields(d,'snapshot target alias date amount code status category sourceRef approved')
   check(d.snapshot===digest&&typeof d.category==='string'&&!/[<>&]/.test(d.category))
   historicalDecisions.push({...d,ownerId})
  }
 }
 return {ownerId,snapshot:digest,issuer:issuer??'unassigned',packet,revision:docs.length+history.length+lineage.length,
  statements:docs.filter(d=>!d.type),decisions:history,aliases,historicalDecisions}
}
export function projectBank(ctx){return projectLedger(ledgerInput(ctx))}
export function validateIntake(ctx,batch){
 const state=ledgerInput(ctx)
 if(state.issuer==='unassigned')state.issuer=batch.issuer
 check(state.issuer===batch.issuer)
 if(!batch.statements)return
 const plan=planImport(state,{ownerId,...batch})
 check(plan.ok&&plan.regression.changed.length===0)
}
export function prepareLineage(ctx,{id,requestId,body}){
 check(/^[a-zA-Z0-9_-]{1,96}$/.test(id)&&!ctx.versions.some(x=>x.kind==='lineage'&&x.artifact===id))
 const next={kind:'lineage',expected:0,requestId,artifact:id,body}
 const before=projectBank(ctx),after=projectBank({...ctx,versions:[...ctx.versions,next]})
 const prior=new Map(before.rows.map(r=>[r.id,r]))
 for(const row of after.rows){
  const old=prior.get(row.id)
  check(old&&old.originalCategory===row.originalCategory&&old.status===row.status&&old.revision===row.revision)
  check(old.category===null||row.category===old.category)
  check(old.historyConflict||!row.historyConflict)
 }
 return [next]
}
