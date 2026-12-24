import {day,requireValid as check} from '../public/cove/reports/validation.js'

// Limited, revision-pinned evidence lookup for a private session. No account
// aliases, raw files, document bodies or merchant descriptions are returned.
export function review(state,{start,end,offset,mode}){
 check(day(start)&&day(end)&&start<=end&&Date.parse(end)-Date.parse(start)<=92*86400000&&
   Number.isSafeInteger(offset)&&offset>=0&&['posted','exceptions','unclassified'].includes(mode))
 const rec=state.reconciliation
 const flags=new Map(rec.exceptions.map(x=>[x.id,x.priority]))
 const rows=rec.rows.filter(r=>{
  const date=mode==='posted'?(r.purchaseDate??r.date):r.date
  if(date<start||date>end)return false
  return mode==='posted'||(mode==='exceptions'?flags.has(r.id):r.role==='purchase'&&!r.classified)
 }).sort((a,b)=>(flags.get(a.id)??4)-(flags.get(b.id)??4)||
   Math.abs(b.amountMinor)-Math.abs(a.amountMinor)||a.id.localeCompare(b.id))
 const page=rows.slice(offset,offset+40).map(r=>({
  id:r.id,bank:r.bank,kind:r.kind,date:r.date,purchase:r.purchaseDate,currency:r.currency,amountMinor:r.amountMinor,
  reason:r.flags,role:r.role,category:r.category,classified:r.classified,confidence:r.confidence,
  provenance:r.reasons,channels:[...new Set(r.evidence.map(x=>x.provenance?.channel??x.type))]
 }))
 return {mode,total:rows.length,offset,next:offset+page.length<rows.length?offset+page.length:null,rows:page}
}
