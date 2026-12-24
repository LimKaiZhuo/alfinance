import {element,heading,hint,row,money,dateLabel} from './ui.js'
import {breakdown} from './chart.js'
import {requireValid as check,add} from './validation.js'
import {financeRows} from './sources.js'

// A trip is a saved selection of source identities, never an agent-supplied total.
// The proposed tags live on the report only. They never edit the ledger.
export function trip(source,report){
 const posted=new Map(source.ledger.rows.map(r=>[r.id,r]))
 const joined=new Map(financeRows(source).map(r=>[r.id,r]))
 let total=0
 const entries=report.selection.map(({id,category})=>{
  const r=posted.get(id),sale=joined.get(id)
  check(r?.kind==='card'&&r.currency===report.currency&&sale?.role==='purchase'&&
    r.purchase>=report.start&&r.purchase<=report.end&&r.amount<0&&!r.signals.includes('instalment'))
  total=add(total,-r.amount)
  return {row:{...r,date:r.purchase},minor:-r.amount,category}
 })
 return {entries,total}
}
const pct=n=>(n/100).toFixed(2)+'%'
const clean=s=>s.replaceAll('-',' ')
export function focus(page,source,report,dates){
 const format=money(report.currency)
 if(report.kind==='trip'){
  const {entries,total}=trip(source,report)
  page.append(element('div','cr-total',format(total)),hint(entries.length+' card purchases · '+report.start+' – '+report.end),
   ...(report.note?[hint(report.note)]:[]),hint('Gross charges · Provisional merchant categories. No reimbursements or refunds deducted.'),
   breakdown(entries,format))
  return
 }
 if(report.kind==='signals'){
  const entries=new Map(financeRows(source).filter(r=>r.date>=dates.start&&r.date<=dates.end).map(r=>[r.id,r]))
  const flags=new Map()
  function flag(id,reason){
   if(!entries.has(id))return
   if(!flags.has(id))flags.set(id,new Set())
   flags.get(id).add(clean(reason))
  }
  for(const r of entries.values())for(const f of r.flags??[])flag(r.id,f)
  for(const item of source.coverage?.audit?.flags??[])flag(item.id,item.reason)
  page.append(hint(dates.start+' – '+dates.end+' · Known postings only'),heading(flags.size+' worth checking'))
  for(const id of [...flags.keys()].sort((a,b)=>Math.abs(entries.get(b).amountMinor)-Math.abs(entries.get(a).amountMinor))){
   const r=entries.get(id)
   page.append(element('details','cr-note',element('summary','',row(r.description||r.bank,money(r.currency)(r.amountMinor)),
    hint([...flags.get(id)].join(' · '))),hint(r.date+' · '+id),hint('Check against the bank record in Money.')))
  }
  page.append(hint('A flag is a prompt to check, not a finding of fraud.'))
  return
 }
 const p=source.portfolio
 if(!p?.coverage||p.asOf!==report.end){page.append(hint('Waiting for dated holdings.'));return}
 const a=p.allocation
 page.append(element('div','cr-total',format(p.total)),hint('Portfolio value · '+dateLabel(report.end)))
 if(p.reason)page.append(hint(clean(p.reason)))
 page.append(heading('Main · Actual vs target'))
 if(a.reason)page.append(hint(clean(a.reason)))
 else{
  for(const r of a.rows){
   const meter=element('meter')
   meter.min=0;meter.max=10000;meter.value=r.actualBps
   meter.setAttribute('aria-label',r.asset+' actual '+pct(r.actualBps))
   page.append(element('details','cr-category',element('summary','',row(r.asset,pct(r.actualBps)+' / '+pct(r.targetBps)),meter),
    row(format(r.value),'Drift '+(r.driftBps/100).toFixed(2)+' pp')))
  }
  page.append(hint('Monthly plan · '+format(p.main.monthlyMinor)+' · '+p.main.sourceRef))
 }
 for(const item of p.coverage){
  page.append(heading(item.account.broker))
  const v=item.latest
  if(item.reason)page.append(hint(clean(item.reason)))
  if(!v)continue
  page.append(hint(v.observation.date+' · '+v.observation.sourceRef))
  for(const h of v.holdings){
   const q=h.position
   const detail=element('details','cr-note',element('summary','',row(q.instrument,money(q.currency)(q.value))),
    hint(q.units+' units · '+(h.reason?clean(h.reason):format(h.value))))
   for(const fx of [h.brokerFX,v.fx])if(fx)detail.append(hint(fx.currency+' → '+fx.to+' · '+fx.rate+' · '+fx.date+' · '+fx.sourceRef))
   page.append(detail)
  }
  page.append(row('Cash',money(v.observation.currency)(v.observation.cash)))
 }
}
