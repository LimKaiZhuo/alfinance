// The owner device attests this complete projection before transfer. No source
// identifiers, account numbers, merchant strings or decision text are accepted.
import {check,fields,digest,dayGap,label} from './statements.mjs'
const tag=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x)
const day=x=>typeof x==='string'&&/^20\d\d-\d\d-\d\d$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x
const integer=x=>Number.isSafeInteger(x)&&Math.abs(x)<1e12
const flows=new Set(['expense','fee','credit_card_payment','internal_transfer','income','cash_withdrawal','interest','refund','adjustment'])
const sources=new Set(['human_review','codex_final_auto_v1','codex_verified_auto','codex_verified_auto_v3'])
const safe=x=>label(x)&&x.trim()===x&&!/[<>\x7f-\x9f\u202a-\u202e\u2066-\u2069]|www\./i.test(x)&&
 !/^(C\d{3}|Unknown|Unclassified|Split pending)$/i.test(x)

// Tuple layout is fixed by tools/cove/ledger/device.py. Bank rows must bind
// to every existing immutable ID. Card rows must reconcile to every cycle.
export function restoreArchive(state,rows,statements,provenance){
 const a=state.archive
 if(!a)return []
 fields(a,'schema issuer snapshot purposes bank cards controls')
 check(a.schema===1&&a.issuer===state.issuer&&a.snapshot===state.snapshot&&tag(a.issuer),'archive-scope')
 const ids=new Set(rows.map(r=>r.id)),refs=new Set(),labels=new Map(),names=new Set(),codes=new Map()
 const reserve=(set,id)=>{check(tag(id)&&!set.has(id),'archive-duplicate');set.add(id)}
 const bank=new Map(rows.map(r=>[r.id,r]))
 const {purposes,controls}=a
 check(Array.isArray(purposes)&&purposes.length<=2000)
 for(const pair of purposes){
  check(Array.isArray(pair)&&pair.length===2&&tag(pair[0])&&safe(pair[1])&&!labels.has(pair[0])&&!names.has(pair[1]),'archive-purpose')
  labels.set(...pair);names.add(pair[1])
 }
 const totals={human:0,automatic:0,unresolved:0,superseded:0,bank:0,card:0,cycles:0}
 fields(controls,Object.keys(totals).join(' '))
 const used=new Set()
 function attach(r,kind,[key,flow,status,source,events]){
  const accepted=status==='accepted'
  check(Array.isArray(events)&&events.length<=128)
  if(accepted){
   check(labels.has(key)&&flows.has(flow)&&sources.has(source)&&events.length>0,'archive-proof')
   for(const ref of events)reserve(refs,ref)
   used.add(key)
   totals[source==='human_review'?'human':'automatic']++
   totals.superseded+=events.length-1
   if(kind==='deposit'){
    check(/^C\d{3}$/.test(r.originalCategory)&&(!codes.has(r.originalCategory)||codes.get(r.originalCategory)===key),'archive-code')
    codes.set(r.originalCategory,key)
   }
  }else{
   check(['invalidated','pending','predicted'].includes(status)&&key===null&&flow===null&&source===null&&
    events.length===0&&r.originalCategory==='Unclassified','archive-unapproved')
   totals.unresolved++
  }
  r.legacy={kind,state:status,source,flow,purposeId:key,category:labels.get(key)??null,
   revision:events.length,sourceRef:events.at(-1)??null,priorRefs:events.slice(0,-1)}
 }
 check(Array.isArray(a.bank)&&a.bank.length===rows.length&&rows.length>0,'archive-incomplete')
 for(const item of a.bank){
  check(Array.isArray(item)&&item.length===11)
  const [id,alias,date,amount,code,status,...decision]=item,r=bank.get(id)
  check(r&&r.account===alias&&r.date===date&&r.amount===amount&&r.originalCategory===code&&r.status===status,'archive-identity')
  bank.delete(id);attach(r,'deposit',decision);totals.bank++
 }
 check(bank.size===0&&Array.isArray(a.cards)&&a.cards.length>0,'archive-incomplete')
 for(const s of statements){
  ids.add(s.id)
  for(const row of s.rows)ids.add(row.id)
 }
 let prior
 const cycles=[]
 for(const c of a.cards){
  fields(c,'id account end opening closing count credits debits rows')
  reserve(ids,c.id)
  check(day(c.end)&&tag(c.account)&&integer(c.opening)&&integer(c.closing)&&Array.isArray(c.rows)&&
   c.rows.length===c.count&&c.count>0&&c.count<=3000,'archive-cycle')
  if(prior)check(c.account===prior.account&&dayGap(c.end,prior.end)>=24&&dayGap(c.end,prior.end)<=40&&
   c.end.slice(0,7)!==prior.end.slice(0,7)&&c.opening===prior.closing,'archive-continuity')
  let credits=0,debits=0
  for(const item of c.rows){
   check(Array.isArray(item)&&item.length===9)
   const [id,date,amount,purchase,...decision]=item
   reserve(ids,id)
   // Verified refund credits may reference an older purchase. The posting
   // still has to fall in this cycle. Reconciliation holds an unlinked credit.
   const credit=amount>0&&decision[1]==='refund'&&decision[2]==='accepted'
   check(day(date)&&date<=c.end&&(!prior||date>prior.end)&&dayGap(c.end,date)<=45&&day(purchase)&&
    dayGap(date,purchase)>=-1&&(dayGap(date,purchase)<=120||credit)&&integer(amount)&&amount!==0,'archive-posting')
   if(amount>0)credits+=amount
   else debits-=amount
   const row={id,date,purchase,amount,account:c.account,bank:'UOB',currency:'SGD',kind:'historical',
    status:decision[2],originalCategory:decision[2]==='accepted'?null:'Unclassified',provenance,
    description:null,foreign:null,ref:null,running:null,signals:[],missing:{description:'minimized-history',foreign:'not-projected',ref:'not-projected',running:'card'},
    sourceRefs:[{sourceId:c.id,rowId:id}]}
   attach(row,'card',decision);rows.push(row);totals.card++
  }
  check(credits===c.credits&&debits===c.debits&&integer(credits)&&integer(debits)&&
   c.opening+credits-debits===c.closing,'archive-balance')
  const {rows:ignored,...control}=c
  cycles.push({...control,kind:'card',bank:'UOB',currency:'SGD',start:null,startReason:'card-statement-date-only',historical:true,provenance})
  prior=c;totals.cycles++
 }
 check(used.size===labels.size&&Object.keys(totals).every(k=>totals[k]===controls[k]),'archive-controls')
 // The old card token cannot be assumed equal to the new intake token.
 for(const s of statements)if(s.kind==='card'&&s.bank==='UOB')
  check(s.end.slice(0,7)>prior.end.slice(0,7)&&s.rows.every(r=>r.date>prior.end),'archive-overlap')
 return cycles
}
