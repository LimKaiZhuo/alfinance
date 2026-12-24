const known=c=>!!c&&!/^(?:C\d{3}|Unknown|Unclassified|Split pending)$/.test(c)
export function auditCoverage(ledger,result){
 const posted=new Map(ledger.rows.map(r=>[r.id,r]))
 const original={coded:0,named:0},current={named:0,coded:0},byReason={}
 let held=0,expenses=0,classified=0,regressions=0
 const sequences=new Map()
 for(const row of result.rows){
  const base=posted.get(row.id)
  if(!base||base.amount!==row.amountMinor||base.currency!==row.currency||base.date!==row.date)throw Error()
  posted.delete(row.id)
  const coded=/^C\d{3}$/.test(base.originalCategory)
  if(coded)original.coded++
  if(known(base.originalCategory))original.named++
  if(row.kind==='historical'){
   if(known(row.category))current.named++
   else if(coded&&row.category===base.originalCategory)current.coded++
   if((coded||known(base.originalCategory))&&!known(row.category)&&row.category!==base.originalCategory&&
     base.decisions.at(-1)?.category!==row.category)regressions++
  }
  if(row.spendMinor===null&&row.amountMinor<0)held++
  row.classified=row.role==='purchase'&&known(row.category)&&
    !row.items.some(x=>!known(x.category))&&row.spendMinor!==null
  if(row.role==='purchase'){
   expenses++
   if(row.classified)classified++
   const basis=row.reasons.find(r=>['owner-category','recovered','approved-mapping','evidence-category',
    'balanced-items','fee-signal','premium-signal','imported-category'].includes(r))??'unresolved'
   byReason[basis]=(byReason[basis]??0)+1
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
   purchases:expenses,classified,held,regressions,byReason,flags}
}
