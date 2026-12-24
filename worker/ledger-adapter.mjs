import {archiveOf} from './recovery.mjs'
import {projectLedger,planImport} from '../src/cove/ledger/index.mjs'
import {day,label as reportLabel} from '../public/cove/reports/validation.js'
import {check,fields,dayGap,token} from '../src/cove/ledger/statements.mjs'
const ownerId='current'
export function ledgerInput({packet,docs,history,versions,digest,issuer}){
 const aliases={},historicalDecisions=[]
 const lineage=versions.filter(r=>r.kind==='lineage')
 for(const {body} of lineage){
  fields(body,'aliases issuer historicalDecisions coverage archivePage archiveSuspended')
  check(/^[0-9a-f]{32}$/.test(body.issuer)&&(!issuer||body.issuer===issuer))
  issuer=body.issuer
  check(body.aliases?.constructor===Object&&Array.isArray(body.historicalDecisions))
  for(const [account,alias] of Object.entries(body.aliases)){
   check(/^[0-9a-f]{32}$/.test(account)&&(!Object.hasOwn(aliases,account)||aliases[account]===alias))
   aliases[account]=alias
  }
  for(const d of body.historicalDecisions){
   fields(d,'snapshot target alias date amount code status category sourceRef approved')
   check(d.snapshot===digest&&reportLabel(d.category,80))
   historicalDecisions.push({...d,ownerId})
  }
 }
 const saved=archiveOf(lineage)
 return {...(saved&&!saved.suspended?{archive:JSON.parse(saved.text)}:{}),ownerId,snapshot:digest,issuer:issuer??'unassigned',packet,revision:docs.length+history.length+lineage.length,
  statements:docs.filter(d=>!d.type),decisions:history,aliases,historicalDecisions}
}
export function projectBank(ctx){return projectLedger(ledgerInput(ctx))}
export function validateIntake(ctx,batch){
 const state=ledgerInput(ctx)
 check(state.issuer!=='unassigned')
 check(state.issuer===batch.issuer)
 if(!batch.statements)return
 const plan=planImport(state,{ownerId,...batch})
 check(plan.ok&&plan.regression.changed.length===0)
}
export function prepareLineage(ctx,{id,requestId,body}){
 fields(body,'aliases issuer historicalDecisions coverage')
 check(/^[a-zA-Z0-9_-]{1,96}$/.test(id)&&!ctx.versions.some(x=>x.kind==='lineage'&&x.artifact===id))
 const next={kind:'lineage',expected:0,requestId,artifact:id,body}
 const nextCtx={...ctx,versions:[...ctx.versions,next]}
 const before=projectBank(ctx),after=projectBank(nextCtx)
 if(Object.hasOwn(body,'coverage'))validateCoverage(nextCtx,after,body.coverage)
 const prior=new Map(before.rows.map(r=>[r.id,r]))
 for(const row of after.rows){
  const old=prior.get(row.id)
  check(old&&old.originalCategory===row.originalCategory&&old.status===row.status&&old.revision===row.revision)
  check(old.category===null||row.category===old.category)
  check(old.historyConflict||!row.historyConflict)
 }
 return [next]
}

// A single owner declaration supersedes the previous one. Only periods with
// statement-level proof qualify. Account balances or a last posting date alone
// cannot establish even one day of coverage.
function uniqueIds(list,min=1){
 check(Array.isArray(list)&&list.length>=min&&list.every(token)&&new Set(list).size===list.length)
 return new Set(list)
}
export function validateCoverage(ctx,ledger,coverage){
 fields(coverage,'approved sourceRef currency start end expectedAccounts statementIds cardStarts shopee retiredCards')
 const {approved,sourceRef,currency,start,end,expectedAccounts,statementIds,cardStarts=[]}=coverage
 check(approved===true&&token(sourceRef)&&currency==='SGD')
 check(day(start)&&day(end)&&start<=end&&dayGap(end,start)<3660)
 check(Number.isFinite(Date.parse(ctx.now)))
 const today=new Date(Date.parse(ctx.now)+8*3600000).toISOString().slice(0,10)
 check(end<=today)
 const accounts=uniqueIds(expectedAccounts),ids=uniqueIds(statementIds)
 for(const v of ctx.versions){
  if(v.kind==='lineage')check(Object.keys(v.body.aliases).every(account=>accounts.has(account)))
 }
 const starts=new Map()
 check(Array.isArray(cardStarts))
 for(const item of cardStarts){
  fields(item,'id start')
  check(ids.has(item.id)&&day(item.start)&&!starts.has(item.id))
  starts.set(item.id,item.start)
 }
 const retired=new Set()
 for(const proof of coverage.retiredCards??[]){
  fields(proof,'account sourceRef through')
  check(token(proof.account)&&token(proof.sourceRef)&&day(proof.through)&&proof.through<start&&
   !accounts.has(proof.account)&&!retired.has(proof.account))
  const old=ledger.statements.filter(s=>s.account===proof.account)
  check(old.length>0&&old.every(s=>s.historical&&s.kind==='card'&&s.end<=proof.through)&&old.some(s=>s.end===proof.through))
  retired.add(proof.account)
 }
 const cycles=new Map(),selected=new Set(),priorCard=new Map()
 for(const s of ledger.statements){
  if(s.currency!==currency||retired.has(s.account))continue
  check(accounts.has(s.account))
  if(!ids.has(s.id)){
   check(s.end<start||s.end>end)
   if(s.kind==='card'&&s.end<start&&(!priorCard.has(s.account)||priorCard.get(s.account).end<s.end))
    priorCard.set(s.account,s)
   continue
  }
  const from=s.start??starts.get(s.id)
  if(s.kind==='card'){
   check(day(from)&&dayGap(s.end,from)<40)
   starts.delete(s.id)
  }
  check(from<=s.end&&from<=end&&s.end>=start&&s.end<=today)
  selected.add(s.id)
  if(!cycles.has(s.account))cycles.set(s.account,[])
  cycles.get(s.account).push({...s,start:from})
 }
 check(!starts.size&&ids.size===selected.size&&cycles.size===accounts.size)
 // No unmapped historical account can silently drop out of the account set.
 const linked=new Set(ledger.statements.filter(s=>accounts.has(s.account)).map(s=>s.history))
 check(ledger.coverage.accounts.every(a=>linked.has(a.alias)&&a.coverageEnd<start))
 for(const group of cycles.values()){
  group.sort((a,b)=>a.start.localeCompare(b.start))
  const first=group[0],prior=priorCard.get(first.account)
  check(first.start<=start&&group.at(-1).end>=end)
  // Never backdate a card period into a known earlier statement.
  if(prior)check(first.start>prior.end)
  for(let i=1;i<group.length;i++){
   const a=group[i-1],b=group[i]
   check(dayGap(b.start,a.end)===1&&b.opening===a.closing)
  }
 }
 // Dates can fall outside a printed cycle (e.g. a DBS posting). Never
 // silently include such movements from an undeclared statement.
 const inScope=new Set()
 for(const r of ledger.rows){
  if(r.currency!==currency||r.date<start||r.date>end)continue
  check(selected.has(r.sourceRefs[0].sourceId))
  inScope.add(r.id)
 }
 if(Object.hasOwn(coverage,'shopee')){
  const market=coverage.shopee
  fields(market,'approved sourceRef transactionIds')
  check(market.approved===true&&token(market.sourceRef))
  for(const id of uniqueIds(market.transactionIds,0))check(inScope.has(id))
 }
 return {currency,start,end,complete:true}
}
