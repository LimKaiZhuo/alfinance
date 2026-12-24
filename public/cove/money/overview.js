import {el,button,svg,row,note,money} from '../shell/view.js'
import {flowLayout} from './model.js'
const proofType={tabby:'Tabby',email:'Gmail',screenshot:'Screenshots',wallet:'Wallet',receipt:'Receipts',invoice:'Invoices',alert:'Bank alert'}
function basis(r){
 const proof=r.evidence?.find(e=>e.role==='primary')
 if(proof)return proof.provenance?.channel??proofType[proof.type]??proof.type
 if(r.reason==='manual')return 'Confirmed'
 if(r.kind==='historical'&&r.classified)return 'KZ history'
 if(r.mappingIds?.length||r.classified)return 'Rules'
 return 'Unmatched'
}
function bands(items,inspect){
 const entries=items.map(e=>({...e,target:basis(e.row),currency:'SGD',amount:-1,originalEntry:e}))
 const flow=flowLayout(entries)
 if(!flow)return note('No confirmed purchases in this period.')
 const plot=el('div','cv-rivers')
 const count=Math.max(flow.left.length,flow.right.length)
 const h=Math.max(152,count*52),total=h-36*count
 plot.style.height=h+'px'
 const height=n=>total*n/items.length
 const chart=svg('svg',{viewBox:'0 0 200 '+h,preserveAspectRatio:'none','aria-hidden':'true'})
 const defs=svg('defs',{})
 chart.append(defs)
 const colors=['#218062','#518694','#b67f32','#7b7893']
 const palette=n=>n.label==='Unmatched'?'#bb4d30':colors[flow.right.indexOf(n)%4]
 const from=el('div','cv-from'),to=el('div','cv-to')
 for(const [nodes,box,x] of [[flow.left,from,0],[flow.right,to,194]]){
  let y=0
  const space=(h-total)/nodes.length
  for(const node of nodes){
   y+=space/2
   node.next=y
   const ink=x?palette(node):node.label==='DBS'?'#b44f36':'#236997'
   const chosen=entries.filter(e=>(x?e.target:e.bank)===node.label).map(e=>e.originalEntry)
   const item=button(el('span','',el('b','',node.label),el('span','',String(node.amount))),()=>inspect(node.label,chosen),'cv-node')
   item.style.setProperty('--node',ink)
   item.style.flex='0 0 '+(height(node.amount)+space)+'px'
   if(node.label==='Unmatched')item.classList.add('cv-unknown')
   box.append(item)
   chart.append(svg('rect',{x,y,width:6,height:height(node.amount),rx:2,fill:ink}))
   y+=height(node.amount)+space/2
  }
 }
 let i=0
 for(const link of flow.links){
  const a=link.from.next,b=link.to.next,size=height(link.amount)
  const name='ribbon'+i++
  const fill=svg('linearGradient',{id:name})
  for(const [offset,color] of [['0%',link.from.label==='DBS'?'#b44f36':'#236997'],['52%','#86ac9a'],['100%',palette(link.to)]]){
   fill.append(svg('stop',{offset,'stop-color':color}))
  }
  defs.append(fill)
  const path=svg('path',{d:'M6 '+a+' C98 '+a+' 102 '+b+' 194 '+b+'v'+size+' C102 '+(b+size)+' 98 '+(a+size)+' 6 '+(a+size)+'Z',fill:'url(#'+name+')'})
  path.onclick=()=>inspect(link.from.label+' · '+link.to.label,link.entries.map(e=>e.originalEntry))
  chart.append(path)
  link.from.next+=size;link.to.next+=size
 }
 plot.append(from,chart,to)
 return plot
}
export function overview(root,ui,data,month,period,filters,inspect,show,details){
 const purchases=month.filter(e=>e.row.role==='purchase')
 const confirmed=purchases.filter(e=>e.row.classified)
 const review=month.filter(e=>e.needsReview).sort((a,b)=>(a.issues[0]?.priority??4)-(b.issues[0]?.priority??4)||Math.abs(b.amount)-Math.abs(a.amount))
 const {audit,cycles,accounts,gaps}=ui.state.coverage
 const bank=cycles.filter(s=>s.end.slice(0,7)===period)
 const archive=accounts.filter(a=>a.coverageStart.slice(0,7)<=period&&period<=a.coverageEnd.slice(0,7))
 const sources=()=>{
  const box=el('div','cv-detail')
  for(const name of ['UOB','DBS'])for(const kind of ['deposit','card']){
   const list=bank.filter(s=>s.bank===name&&s.kind===kind)
   const past=kind==='deposit'?archive.filter(a=>a.bank===name):[]
   const type=name+(kind==='card'?' · Credit card':' · Deposit / debit')
   if(!list.length&&!past.length)box.append(row(type,'No file',period))
   for(const s of list){
    const hits=month.filter(e=>e.original.sourceRefs.some(r=>r.sourceId===s.id))
    box.append(button(row(type,s.count+' posted', (s.start?s.start+' – ':'Through ')+s.end+' · '+money(s.opening,s.currency)+' → '+money(s.closing,s.currency)),
     ()=>inspect(type,hits),'cv-link'))
   }
   for(const a of past){
    const hits=month.filter(e=>e.row.account===a.alias)
    box.append(button(row(type,hits.length+' recorded','KZ archive · '+a.coverageStart+' – '+a.coverageEnd),()=>inspect(type,hits),'cv-link'))
   }
  }
  for(const g of gaps)box.append(note([g.bank,g.previousEnd,g.reason].filter(Boolean).join(' · ')))
  ui.sheet('Source coverage',box)
 }
 const counts=()=>{
  const box=el('div','cv-detail',row('Confirmed purchases',confirmed.length+' / '+purchases.length,period),
   row('Historical records',String(audit.historical),'All periods'),
   row('KZ labels before',String(audit.original.named),audit.original.coded+' coded separately'),
   row('Named after review',String(audit.current.named),audit.current.coded+' codes awaiting a verified mapping'),
   row('Historical decisions',String(audit.restored?.confirmed??ui.state.coverage.decisions.recovered),audit.restored?.total?audit.restored.unresolved+' without approval':'Restored by stable ID'),
   row('All classified purchases',audit.classified+' / '+audit.purchases),
   row('Personal cost on hold',String(audit.held),'Excluded from confirmed spend'),
   button('See purchases',()=>inspect('Purchases',purchases)))
  ui.sheet('Classification',box)
 }
 const title=el('div','cv-facts',el('div','cv-between',el('span','cv-kicker',period<ui.state.asOf.slice(0,7)?'Past period':'This month'),filters),
  button(el('span','',String(confirmed.length),el('em','',' of '),String(purchases.length)+' classified ›'),counts,'cv-score'),
  button(month.length+' postings · '+purchases.length+' purchases · '+(month.length-purchases.length)+' other  ›',details,'cv-breakout'))
 const flow=el('section','cv-map',el('div','cv-between',
  button(el('span','',el('small','','Lane 1'),'Bank purchases ›'),sources,'cv-side'),
  button(el('span','',el('small','','Lane 2'),'Primary match ›'),counts,'cv-side')),
  bands(purchases,inspect),note('One path per purchase. Tap a match to see why.'))
 const footer=el('div','cv-bottom')
 const present=new Set(bank.map(s=>s.bank+s.kind))
 for(const account of archive)present.add(account.bank+'deposit')
 const gapsLabel=present.size+' of 4 source types'
 footer.append(button(row(gapsLabel,'›',bank.length+' statements · '+archive.length+' archive accounts'),sources,'cv-link'))
 if(review.length){
  const a=review[0]
  footer.append(button(row(a.row.description||a.bank,money(a.amount,a.currency),a.flags[0]?.replaceAll('-',' ')),()=>show(a),'cv-link'))
  if(review.length>1)footer.append(button('Review '+review.length+' exceptions ›',()=>inspect('To check',review),'cv-breakout'))
 }
 const pending=month.filter(e=>e.row.outstandingMinor>0)
 if(pending.length)footer.append(button('Awaiting repayment · '+pending.length,()=>inspect('Awaiting repayment',pending),'cv-link'))
 const recurring=month.filter(e=>audit.flags.some(f=>f.id===e.id&&f.reason==='recurring-amount'))
 if(recurring.length)footer.append(button('Possible subscriptions · '+recurring.length,()=>inspect('Recurring amounts',recurring),'cv-link'))
 if(data.unmatched.length)footer.append(button('Unlinked evidence · '+data.unmatched.length,details,'cv-link'))
 footer.append(button('Expense reports  ›',()=>ui.go('reports',{domain:'finance'}),'cv-report-link'))
 root.replaceChildren(el('div','cv-bank',title,flow,footer))
}
