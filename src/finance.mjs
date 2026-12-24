// Pure projections over the immutable approved packet and private owner additions.
export function financeModel() {
 const categories=['Dining','Groceries','Transport','Household','Shopping','Services','Subscriptions','Insurance','Housing','Utilities','Tax','Health','Education','Travel','Fees','Entertainment','Other','Unknown']
 const check=x=>{if(!x)throw Error('Cannot verify private data')}
 const shape=(x,keys)=>check(x && x.constructor===Object && Object.keys(x).every(k=>keys.split(' ').includes(k)))
 const id=x=>typeof x==='string' && /^[a-f0-9]{32}$/.test(x)
 const day=x=>typeof x==='string' && /^\d{4}-\d\d-\d\d$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10)===x
 const minor=x=>Number.isSafeInteger(x)&&Math.abs(x)<1e12
 const span=(x,y)=>Math.abs(Date.parse(x.date)-Date.parse(y.date))/86400000
 const tags=(r,...set)=>r.signals.some(v=>set.includes(v))
 const signals='cardPayment tax paynow wallet instalment payment interest late fee refund premium transfer'.split(' ')
 const label=x=>typeof x==='string' && x.length<=80 && !/[@\x00-\x1f]|:\/\/|\d{6}/.test(x)
 const currency=x=>typeof x==='string'&&/^[A-Z]{3}$/.test(x)
 const norm=s=>s.toUpperCase().replace(/[^A-Z0-9]/g,'')
 const unique=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
 const inc=(m,k,n=1)=>m.set(k,(m.get(k)||0)+n)
 function validateStatement(s,base) {
  shape(s,'id bank kind account currency start end opening closing rows digest history replacement')
  check(id(s.id)&&id(s.account)&&typeof s.digest==='string'&&/^[a-f0-9]{64}$/.test(s.digest))
  check(['DBS','UOB'].includes(s.bank)&&['deposit','card'].includes(s.kind)&&currency(s.currency)&&day(s.end))
  check(s.kind==='card'?s.start===null&&s.replacement===false:day(s.start)&&s.start<=s.end&&!('replacement'in s))
  check(Array.isArray(s.rows)&&s.rows.length<=3000&&minor(s.opening)&&minor(s.closing))
  if(s.bank==='UOB'&&s.kind==='deposit'){
   const original=base.accounts.find(a=>a.alias===s.history)
   check(s.currency==='SGD' && (original||s.history==='new'))
   const end=original?.coverageEnd||base.accounts.map(x=>x.coverageEnd).sort().at(-1)
   check(s.start>end)
   if(original&&Date.parse(s.start)-Date.parse(end)===86400000)check(s.opening===original.closing)
  } else check(!('history' in s))
  let total=s.opening
  for(const r of s.rows){
   shape(r,'id date amount description ref signals foreign purchase')
   check(id(r.id)&&day(r.date)&&r.date<=s.end&&minor(r.amount)&&r.amount!==0&&label(r.description))
   check(r.ref===''||id(r.ref))
   check(Array.isArray(r.signals)&&r.signals.every(x=>signals.includes(x))&&r.signals.length<=signals.length)
   if(s.kind==='card'){
    check(day(r.purchase)&&Date.parse(s.end)-Date.parse(r.date)<=45*86400000&&Math.abs(Date.parse(r.purchase)-Date.parse(r.date))<=120*86400000)
    if(r.foreign)check(Array.isArray(r.foreign)&&r.foreign.length===2&&currency(r.foreign[0])&&/^[0-9,.]{1,20}$/.test(r.foreign[1]))
   }else check(!r.purchase&&!r.foreign&&Date.parse(r.date)>=Date.parse(s.start)-(s.bank==='DBS'?7:0)*86400000)
   total+=r.amount
  }
  check(total===s.closing)
 }
 function validateProof(x){
  shape(x,'id type date bank currency total merchant items reference confidence share paidBy bill')
  check(id(x.id)&&day(x.date)&&currency(x.currency)&&['supported','uncertain'].includes(x.confidence))
  check(['receipt','invoice','tabby','settlement','alert','wallet','instalment','waiver'].includes(x.type))
  check((minor(x.total)&&x.total>0)||(x.total===null&&x.type==='waiver'))
  check((x.bank===undefined||['UOB','DBS'].includes(x.bank))&&label(x.merchant??'')&&(!('reference'in x)||id(x.reference)))
  if('items'in x){
   check(['receipt','invoice','wallet'].includes(x.type)&&Array.isArray(x.items)&&x.items.length<=150)
   let amount=0
   for(const a of x.items){
    shape(a,'category amount')
    check(categories.includes(a.category)&&minor(a.amount)&&a.amount>0);amount+=a.amount
   }
   check(amount===x.total)
  }
  if(x.type==='tabby')check(['me','other'].includes(x.paidBy)&&minor(x.share)&&x.share>=0&&x.share<=x.total)
  else check(!('share'in x)&&!('paidBy'in x))
  check(x.type==='settlement'?id(x.bill):!('bill'in x))
 }
 function validate(base,docs){
  const ids=new Set(),cycles=new Map(),aliases=new Map(),coverage=[]
  const files=new Map()
  const seen=v=>{check(!ids.has(v));ids.add(v)}
  for(const x of docs){
   seen(x.id)
   if(x.type){validateProof(x);continue}
   validateStatement(x,base)
   // A DBS deposit PDF can contain several account/currency sections.
   // Hold indistinguishable sections for a source check instead of double-booking.
   const file=files.get(x.digest)
   const fingerprint=()=>JSON.stringify([x.currency,x.opening,x.closing,x.rows.map(
    r=>JSON.stringify([r.date,r.amount,r.ref,r.description,[...r.signals].sort()])
   ).sort()])
   if(file){
    const first=file.first
    check(first.bank==='DBS'&&x.bank==='DBS'&&first.kind==='deposit'&&x.kind==='deposit')
    check(x.start===first.start&&x.end===first.end&&x.start===x.end.slice(0,7)+'-01'&&
     new Date(Date.parse(x.end)+86400000).getUTCDate()===1)
    check(!file.accounts.has(x.account))
    file.accounts.add(x.account)
    if(x.rows.length){
     const section=fingerprint()
     check(!file.sections.has(section));file.sections.add(section)
    }
   }else files.set(x.digest,{first:x,accounts:new Set([x.account]),sections:new Set(x.rows.length?[fingerprint()]:[])})
   for(const r of x.rows)seen(r.id)
   if(x.history&&x.history!=='new'){
    check(!aliases.has(x.history)||aliases.get(x.history)===x.account)
    aliases.set(x.history,x.account)
   }
   if(!cycles.has(x.account))cycles.set(x.account,[])
   cycles.get(x.account).push(x)
  }
  for(const group of cycles.values()){
   group.sort((a,b)=>a.end.localeCompare(b.end))
   for(const [i,x] of group.entries()){
    const prev=group[i-1],card=x.kind==='card'
    const warn=reason=>coverage.push({bank:x.bank,end:x.end,reason})
    if(!prev){
     if(x.history==='new')warn('Separate account · check opening coverage')
     if(x.history&&x.history!=='new'&&Date.parse(x.start)-Date.parse(base.accounts.find(a=>a.alias===x.history).coverageEnd)!==86400000)warn('Gap after historical deposit')
     continue
    }
    check(prev.history===x.history&&prev.bank===x.bank&&prev.currency===x.currency&&prev.kind===x.kind)
    check(card?prev.end.slice(0,7)!==x.end.slice(0,7):prev.end<x.start)
    if(card?Date.parse(x.end)-Date.parse(prev.end)>40*86400000:Date.parse(x.start)-Date.parse(prev.end)!==86400000)warn('Missing cycle')
    else if(prev.closing!==x.opening)warn('Opening balance differs')
   }
  }
  return coverage
 }
 function observations(p){
  const brokers=p.positionTotals.map(b=>({broker:b.broker,date:b.date,currency:b.currency,nav:b.nav,cash:b.navCash??b.cash,
   positions:p.positions.filter(x=>x.broker===b.broker).map(({instrument,currency,units,value})=>({instrument,currency,units,value})),
   fx:(b.groups||[]).map(({currency,rate,rateDate})=>({currency,rate,rateDate})),flows:null,status:'Approved snapshot'}))
  if(p.tiger){const t=p.tiger
   brokers.push({broker:'Tiger',date:t.date,currency:t.currency,nav:t.nav,cash:t.convertedCash,positions:t.positions,fx:t.cash.map(({currency,rate,rateDate})=>({currency,rate,rateDate})),flows:null,status:'Statement observation'})}
  return {brokers,main:null,allocation:[],reason:'Awaiting verified Main weights, instrument mappings and current valuations.'}
 }
 function projection(p,docs,decisions){
  const coverage=validate(p,docs),stmts=docs.filter(x=>!x.type),evidence=docs.filter(x=>x.type)
  const byId=new Map(evidence.map(x=>[x.id,x]))
  const fresh=stmts.flatMap(s=>s.rows.map(r=>({...r,bank:s.bank,currency:s.currency,kind:s.kind,account:s.account,period:s.end.slice(0,7)})))
  const past=p.rows.map(r=>({...r,bank:'UOB',kind:'historical',account:r.alias,period:r.date.slice(0,7),currency:'SGD',description:'Imported entry',signals:[]}))
  const latest=new Map(decisions.map(d=>[d.target,d]))
  const attach=new Map(),matched=new Map(),roles=new Map(),received=new Map(),refunds=new Map()
  const debit=fresh.filter(x=>x.amount<0),credit=fresh.filter(x=>x.amount>0)
  function pairs(left,right,ok,resolve){
   const options=new Map(),n=new Map(),index=new Map()
   const indexKey=x=>x.currency+'|'+(x.total??Math.abs(x.amount))
   for(const y of right){
    const k=indexKey(y)
    if(!index.has(k))index.set(k,[])
    index.get(k).push(y)
   }
   for(const x of left)for(const y of index.get(indexKey(x))||[])if(ok(x,y)){
    options.set(x,y);inc(n,x.id);inc(n,y.id)
   }
   for(const [x,y] of options)if(n.get(x.id)===1&&n.get(y.id)===1)resolve(x,y)
  }
  const equal=(x,y)=>x.amount===-y.amount&&x.currency===y.currency
  const pair=kind=>(x,y)=>{roles.set(x.id,kind);roles.set(y.id,kind)}
  pairs(debit,credit,(x,y)=>x.kind==='deposit'&&y.kind==='card'&&x.bank===y.bank&&tags(x,'payment')&&tags(y,'payment')&&(tags(x,'cardPayment')||x.ref&&x.ref===y.ref)&&equal(x,y)&&span(x,y)<=4,pair('Card payment'))
  const byRef=new Map(),refundGroups=new Map(),ambiguous=new Set()
  for(const x of debit)if(x.ref){
   if(!byRef.has(x.ref))byRef.set(x.ref,[])
   byRef.get(x.ref).push(x)
  }
  for(const y of credit){
   if(roles.has(y.id)||!y.ref||tags(y,'payment'))continue
   const options=(byRef.get(y.ref)||[]).filter(x=>!roles.has(x.id)&&x.date<=y.date&&x.currency===y.currency&&
    !tags(x,'payment','transfer','instalment','wallet')&&(!tags(y,'late','interest','fee')||['late','interest','fee'].some(t=>tags(y,t)&&tags(x,t)))&&
    ((tags(x,'tax')&&tags(y,'tax'))||(tags(y,'refund')&&x.account===y.account)))
   if(options.length!==1)continue
   const x=options[0]
   if(!refundGroups.has(x))refundGroups.set(x,[])
   refundGroups.get(x).push(y)
  }
  for(const [x,group] of refundGroups){
   if(group.reduce((sum,y)=>sum+y.amount,0)>-x.amount){
    ambiguous.add(x.id);for(const y of group)ambiguous.add(y.id)
    continue
   }
   for(const y of group){
    inc(refunds,x.id,y.amount)
    roles.set(y.id,tags(y,'late','interest','fee')?'Fee credit':'Refund')
   }
  }
  function transfer(r){return r.kind==='deposit'&&r.ref&&!roles.has(r.id)&&tags(r,'transfer','paynow')&&!tags(r,'refund','tax','fee','interest','late','payment','wallet','instalment')}
  pairs(debit.filter(transfer),credit.filter(transfer),(a,b)=>a.account!==b.account&&a.ref===b.ref&&equal(a,b)&&span(a,b)<=2,pair('Own transfer'))
  const pending=new Map()
  function connect(x,y){
   matched.set(x.id,y)
   if(!attach.has(y.id))attach.set(y.id,[])
   attach.get(y.id).push(x)
  }
  for(const type of ['receipt','invoice','wallet','instalment','alert','waiver','tabby','settlement']){
   const incoming=['waiver','settlement'].includes(type)
   pairs(evidence.filter(x=>x.type===type&&x.confidence==='supported'&&x.paidBy!=='other'),incoming?credit:debit,(x,y)=>{
    if(x.currency!==y.currency||x.total!==Math.abs(y.amount)||(x.bank&&x.bank!==y.bank)||span(x,y)>6)return false
    if(type==='settlement'&&!transfer(y))return false
    if(type==='waiver'&&!(y.kind==='card'&&tags(y,'refund')&&tags(y,'fee','interest','late')))return false
    if(type==='tabby'&&(roles.has(y.id)||tags(y,'wallet','instalment','payment','transfer','paynow','fee','late','interest')))return false
    if(x.reference)return x.reference===y.ref
    const m=norm(x.merchant||'')
    return !['BANKPOSTING','CARDPOSTING','TAXAUTHORITY','WALLETACTIVITY','CARDORGIROPAYMENT','PAYNOW','BANKTRANSFER','INTEREST','PRIVATETRANSFER','IMPORTEDENTRY'].includes(m)&&!incoming&&type!=='alert'&&m.length>=4&&m===norm(y.description)&&span(x,y)<=3&&!tags(y,'payment','wallet','transfer','paynow')
   },(x,y)=>{
    if(type==='settlement'){
     const bill=byId.get(x.bill),charge=matched.get(x.bill)
     if(!charge||bill?.type!=='tabby'||bill.paidBy!=='me'||bill.currency!==x.currency||x.date<bill.date||y.date<charge.date||refunds.has(charge.id)||ambiguous.has(charge.id))return
     if(!pending.has(bill))pending.set(bill,[])
     pending.get(bill).push([x,y])
    }else connect(x,y)
   })
  }
  for(const [bill,group] of pending){
   if(group.reduce((sum,[x])=>sum+x.total,0)>bill.total-bill.share){
    ambiguous.add(matched.get(bill.id).id)
    for(const [,y] of group)ambiguous.add(y.id)
    continue
   }
   for(const [x,y] of group){
    inc(received,bill.id,x.total);roles.set(y.id,'Reimbursement');connect(x,y)
   }
  }
  const rules=new Map(),duplicates=new Map(),prior=new Map()
  const safe=r=>r.kind==='card'&&!r.signals.length&&norm(r.description).length>=5&&!/MARKET|MART|PAYPAL|SHOPEE|AMAZON|GRAB|PAYNOW|APPLE|GOOGLE|CARD POSTING/i.test(r.description)
  const key=r=>JSON.stringify([r.account,r.description])
  const identity=r=>JSON.stringify([r.account,r.description,r.date,r.amount])
  for(const r of fresh){
   inc(duplicates,identity(r))
   const d=latest.get(r.id)
   if(d?.remember&&safe(r)){
    if(!rules.has(key(r)))rules.set(key(r),new Set())
    rules.get(key(r)).add(d.category)
   }
  }
  const rows=[...fresh,...past].sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id)).map(r=>{
   const d=latest.get(r.id)||{},historic=r.kind==='historical',proof=attach.get(r.id)||[],links=proof.map(x=>x.type)
   const items=proof.filter(x=>x.items?.length).map(x=>x.items)
   const flags=[],needs=[]
   if(ambiguous.has(r.id))needs.push('Conflicting credits · allocation held')
   const coded=historic&&/^C\d{3}$/.test(r.category)
   let category=historic&&r.category!=='Unclassified'?r.category:'Unknown'
   let reason=historic?'Imported label':'Needs evidence',out=Math.max(-r.amount,0),outstanding=0,parts=[]
   const nonCost=historic&&['Transfer','Income','Savings','Investment'].includes(category)
   const fee=out&&tags(r,'fee','late','interest')?out:0
   if(fee){category='Fees';reason='Posted charge';flags.push('Check fee')}
   else if(out&&tags(r,'premium')){category='Insurance';reason='Insurance descriptor'}
   else if(items.length){
    if(items.every(g=>unique(g,items[0]))){
     parts=items[0];category=parts.every(x=>x.category===parts[0].category)?parts[0].category:'Split';reason='Verified item total'
    }else needs.push('Conflicting receipts')
   }else if(safe(r)&&rules.get(key(r))?.size===1){category=[...rules.get(key(r))][0];reason='Approved merchant rule'}
   if(d.category&&!nonCost){category=d.category;parts=[];reason='Your correction'}
   if(nonCost)out=0
   if(coded&&!d.category){
    reason='KZ category code · meaning unverified'
    out=null
   }
   if(roles.has(r.id)){category=roles.get(r.id);reason='Matched postings';out=0;parts=[]}
   else if(tags(r,'wallet','transfer','payment','instalment','paynow')){
    if(d.purpose==='funding'){category='Funding';reason='Your confirmation';out=0;parts=[]}
    else if(d.purpose!=='purchase'){category='Unresolved transfer';reason='Confirm purpose';out=null;parts=[]
     if(r.amount>0){out=0;reason='Unlinked credit';flags.push(reason)}
     else needs.push(reason)}
   }else if(!historic&&r.amount>0){
    if(tags(r,'refund','tax')){
     category=tags(r,'interest','fee','late')?'Fee credit':tags(r,'tax')?'Tax credit':'Refund'
     reason='Original debit unverified';needs.push(reason)
    }else{category='Other credit';reason='Posted credit'}
   }
   const bill=proof.find(x=>x.type==='tabby')
   if(bill&&out>0){
    out=bill.share;outstanding=bill.total-bill.share-(received.get(bill.id)||0)
    if(parts.length&&out!==bill.total){parts=[];category=d.category||'Unknown'}
    if(refunds.has(r.id)){out=outstanding=null;needs.push('Check refunded group expense')}
   }else if(out&&refunds.has(r.id)){
    out-=refunds.get(r.id);parts=[];if(category==='Split')category='Unknown'
   }
   if(duplicates.get(identity(r))>1)flags.push('Possible repeat')
   if(r.foreign)flags.push('Foreign currency')
   if(!historic&&category==='Unknown')flags.push('Unclassified charge')
   if(parts.some(x=>x.category==='Unknown'))needs.push('Unclassified items')
   if(!historic&&r.kind==='card'&&out>0){
    const prev=prior.get(key(r))||[]
    if(prev.length&&-r.amount>=2*Math.max(...prev.slice(-3)))flags.push('Higher than recent charges')
    prev.push(-r.amount);prior.set(key(r),prev)
   }
   if(d.expected===true)flags.length=0
   if(d.expected===false)flags.push('Owner flagged')
   return {id:r.id,period:r.period,bank:r.bank,kind:r.kind,currency:r.currency,amount:r.amount,date:r.date,category,reason,
    ...(historic?{original:{alias:r.alias,status:r.status,category:r.category}}:{}),
    label:r.description,security:!!flags.length,flags:flags.concat(needs),revision:d.revision||0,canRemember:safe(r)&&!parts.length,
    items:parts,feeCharge:fee,spend:out,outstanding,evidence:links,purchase:r.purchase,foreign:r.foreign}
  }).reverse()
  const unmatched=evidence.filter(x=>!matched.has(x.id)).map(x=>({date:x.date,currency:x.currency,total:x.total,type:x.type,merchant:x.merchant,share:x.paidBy==='other'?x.share:null}))
  return {rows,coverage,unmatched,categories,portfolio:observations(p),statements:stmts.length,evidenceCount:evidence.length,
   cards:stmts.filter(s=>s.kind==='card').map(({bank,end,opening,closing,currency})=>({bank,end,opening,closing,currency}))}
 }
 function change(state,history,input){
  shape(input,'action rid revision category remember')
  const row=state.rows.find(r=>r.id===input.rid)
  check(row&&row.revision===input.revision)
  const rev=row.revision,target=row.id
  const prior=n=>history.find(x=>x.target===target&&x.revision===n)||{}
  const d={...prior(rev),target,revision:rev+1}
  switch(input.action){
   case 'expected':case 'flag':d.expected=input.action==='expected';break
   case 'purchase':case 'funding':
    check(row.amount<0&&row.category==='Unresolved transfer');d.purpose=input.action;break
   case 'categorise':
    check(row.amount<0&&categories.includes(input.category)&&(!input.remember||row.canRemember&&input.category!=='Unknown')&&
     !['Card payment','Own transfer','Funding','Investment','Savings','Transfer','Income','Unresolved transfer'].includes(row.category))
    d.category=input.category;d.remember=!!input.remember;break
   case 'undo':check(rev>0);return {...prior(rev-1),target,revision:rev+1}
   default:check(false)
  }
  return d
 }
 return {projection,change,validate,check,shape}
}
