import {historicalCategory,historicalRole} from '../src/cove/match/history.mjs'

const known=c=>typeof c==='string'&&!!c.trim()&&!/^(?:C\d{3}|Unknown|Unclassified|Split pending)$/i.test(c.trim())
const count=(obj,key)=>{obj[key]=(obj[key]??0)+1}

// Count the original journal independently from today's overrides and from
// the amount we can actually allocate. A valid label can still be on hold.
function restoredRow(base,row,stats){
 const l=base.legacy
 if(JSON.stringify(row.legacy)!==JSON.stringify(l))throw Error('Historical provenance changed')
 if(!l)return
 stats.total++
 count(stats.byState,l.state)
 if(l.state==='accepted'){
  stats.confirmed++
  count(stats.bySource,l.source)
  count(stats.byFlow,l.flow??'unresolved')
 }else stats.unresolved++
 const latest=base.decisions?.at(-1)
 if(latest?.category||latest?.purpose)stats.overrides++
 if(row.spendMinor===null)stats.held++
 const expected=historicalRole({...base,amountMinor:base.amount},latest?.purpose)
 if(expected==='purchase'){
  const share=row.reasons.includes('personal-share')&&row.evidence.some(e=>e.role==='primary'&&e.type==='tabby')
  const cost=row.spendMinor
  if(row.role!=='purchase'||row.refundedMinor!==0||
    (cost!==null&&(!Number.isSafeInteger(cost)||cost<0||cost> -base.amount||(!share&&cost!== -base.amount))))
   throw Error('Historical cost changed')
 }else if(['own-transfer','card-payment','cash-withdrawal','funding','historical-noncost'].includes(expected)){
  if(row.role!==expected||row.spendMinor!==0)throw Error('Historical noncost changed')
 }else if(row.role!=='unknown'||row.spendMinor!==null)throw Error('Historical hold removed')
}
export function auditCoverage(ledger,result){
 const posted=new Map(ledger.rows.map(r=>[r.id,r]))
 if(result.ownerId!==ledger.ownerId||result.revision!==ledger.revision||posted.size!==ledger.rows.length)
  throw Error('Mismatched ledger revision')
 const restored={total:0,confirmed:0,unresolved:0,bySource:{},byState:{},byFlow:{},held:0,overrides:0}
 const original={coded:0,named:0},current={named:0,coded:0},byReason={}
 let held=0,expenses=0,classified=0,regressions=0
 const sequences=new Map()
 for(const row of result.rows){
  const base=posted.get(row.id)
  if(!base||base.kind!==row.kind||row.ownerId!==ledger.ownerId||base.revision!==row.revision||
     base.originalCategory!==row.originalCategory||base.amount!==row.amountMinor||base.currency!==row.currency||base.date!==row.date)throw Error()
  posted.delete(row.id)
  const coded=/^C\d{3}$/.test(base.originalCategory)
  if(coded)original.coded++
  if(known(base.originalCategory))original.named++
  if(base.decisions?.at(-1)?.category && row.category!==base.decisions.at(-1).category)
   throw Error('Owner category changed')
  if(row.kind==='historical'){
   restoredRow(base,row,restored)
   if(row.category!==historicalCategory(base,base.decisions?.at(-1)))regressions++
   if(known(row.category))current.named++
   else if(coded&&row.category===base.originalCategory)current.coded++
   if((coded||known(base.originalCategory))&&!known(row.category)&&row.category!==base.originalCategory&&
     base.decisions?.at(-1)?.category!==row.category)regressions++
  }
  if(row.spendMinor===null&&row.amountMinor<0)held++
  row.classified=row.role==='purchase'&&known(row.category)&&
    !row.items.some(x=>!known(x.category))&&row.spendMinor!==null
  if(row.role==='purchase'){
   expenses++
   if(row.classified)classified++
   const basis=row.classified?row.reasons.find(r=>['owner-category','recovered','approved-mapping','evidence-category',
    'balanced-items','fee-signal','premium-signal','imported-category'].includes(r))??'unresolved':'unresolved'
   count(byReason,basis)
  }
  if(row.role==='purchase'&&row.spendMinor>0&&row.description&&row.description.length>4&&
     !/^(bank|card|private|payment|transfer|wallet|paynow|shopee|grab|paypal|amazon)\b/i.test(row.description)){
   const k=JSON.stringify([row.account,row.description,row.currency,row.amountMinor])
   if(!sequences.has(k))sequences.set(k,[])
   sequences.get(k).push(row)
  }
 }
 if(posted.size||regressions)throw Error('Unexplained historical regression')
 const flags=[]
 for(const group of sequences.values()){
  const three=group.sort((a,b)=>a.date.localeCompare(b.date)).slice(-3)
  if(three.length!==3||!three.slice(1).every((x,i)=>{
   const days=(Date.parse(x.date)-Date.parse(three[i].date))/86400000
   return days>=26&&days<=35
  }))continue
  flags.push({reason:'recurring-amount',id:three.at(-1).id,related:three.map(r=>r.id)})
 }
 for(const row of result.rows){
  if(row.outstandingMinor>0)flags.push({reason:'outstanding-share',id:row.id})
  if(row.flags.includes('fee-charge'))flags.push({reason:'fee-charge',id:row.id})
 }
 return {postings:result.rows.length,historical:ledger.coverage.historicalRows,original,current,
   restored,purchases:expenses,classified,unclassified:expenses-classified,held,regressions,byReason,flags}
}
