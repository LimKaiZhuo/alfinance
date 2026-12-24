import {verifiedIntervals} from './intervals.mjs'
import {study} from '../public/cove/lab/research.js'
import {trip} from '../public/cove/reports/focus.js'
import {moneyView,prepareEvidence} from './money-adapter.mjs'
import {brokerView,prepareBroker,singaporeDay} from './broker-adapter.mjs'
import {prepareLineage} from './ledger-adapter.mjs'
import {planRefresh,validateReport,performanceViews} from '../src/cove/reports/index.mjs'
import {performance} from '../src/cove/portfolio/index.mjs'
import {day,token,requireValid as check} from '../public/cove/reports/validation.js'
import {project as analyze,library} from '../public/cove/reports/model.js'
import {simulate} from '../public/cove/lab/index.js'
import {financeModel} from '../src/finance.mjs'
const ownerId='current'
const isInput=v=>['broker','lineage','evidence'].includes(v.kind)
const isReport=v=>['default','report'].includes(v.kind)
const revisionNumber=input=>input.split(':').reduce((sum,n)=>sum+Number(n),0)
const scope=ctx=>({ownerId,asOf:singaporeDay(ctx.now),currency:'SGD',
 revision:revisionNumber(ctx.input),sourceRevision:revisionNumber(ctx.input),
 reports:ctx.versions.filter(isReport).map(x=>x.body),
 experiments:ctx.versions.filter(v=>v.kind==='experiment').map(x=>x.body)})
function historical(ctx,query){
 const version=ctx.versions.find(x=>isReport(x)&&x.body.revision===query.sourceRevision&&x.body.end===query.end)
 check(version&&day(query.end))
 const [n,d,v]=version.input_revision.split(':').map(Number)
 check(n<=ctx.docs.length&&d<=ctx.history.length&&v<=ctx.versions.filter(isInput).length)
 return {...ctx,input:version.input_revision,docs:ctx.docs.slice(0,n),history:ctx.history.slice(0,d),
  versions:ctx.versions.filter(isInput).slice(0,v)}
}
export function project(ctx,query){
 if(query)ctx=historical(ctx,query)
 const state=scope(ctx),money=moneyView(ctx),portfolio=brokerView(ctx,query?.end)
 const end=query?.end??state.asOf
 const {periods,...details}=portfolio
 const views=portfolio.through===end?periods:performanceViews(portfolio,performance,end)
 const categories=financeModel().projection(ctx.packet,[],[]).categories
 return {...money,...state,asOf:end,categories,coverage:{...money.coverage,...verifiedIntervals(ctx,money),asOf:money.ledger.rows.at(-1)?.date??null},portfolio:{...details,performance:views},
   refreshDue:!query&&!!planRefresh(state,state.asOf).length,
   financeRevision:ctx.docs.length+':'+ctx.history.length}
}
function record(kind,body,requestId,expected=body.version-1){
 return {kind,artifact:body.id,requestId,expected,body}
}
function reportDefinition(ctx,args,agent){
 const state=scope(ctx)
 let raw=args.report
 if(agent){
  const kind={month:'spending',quarter:'spending',categories:'categories',trend:'spending',
   performance:'gain',value:'value',shopee:'shopee',trip:'trip',signals:'signals'}[args.template]
  check(kind&&day(args.start)&&day(args.end))
  check(!(args.selection||args.note)||kind==='trip')
  const investments=['gain','value'].includes(kind)
  raw={ownerId,id:args.id,cadence:'adhoc',title:args.title,revision:state.sourceRevision,
   version:args.expected+1,scope:investments?'investments':'finance',currency:'SGD',kind,
   range:args.range??(args.template==='quarter'?'3M':'1M'),end:args.end,...(!investments?{start:args.start}:{}),...(kind==='trip'?{selection:args.selection,...(args.note?{note:args.note}:{})}:{})}
 }
 const body=validateReport(raw,ownerId)
 check(body.revision===state.sourceRevision&&body.cadence==='adhoc'&&body.end<=state.asOf&&body.currency==='SGD')
 check(!/https?:|javascript:|data:|www\./i.test(body.title+' '+(body.category??'')))
 const same=state.reports.filter(x=>x.id===body.id)
 check(same.length===body.version-1&&same.every(x=>x.kind===body.kind))
 library({...state,reports:[...state.reports,body]})
 const source=project(ctx)
 if(body.scope==='investments')source.portfolio.performance=performanceViews(source.portfolio,performance,body.end)
 if(body.kind==='trip')trip(source,body)
 const analysis=analyze(source,body)
 if(agent&&body.scope==='investments')check(analysis.dates?.start===args.start)
 return record('report',body,args.requestId)
}
export function prepare(ctx,action,args,isTool){
 if(!isTool&&action==='lineage')return prepareLineage(ctx,args)
 if(!isTool&&action==='broker')return prepareBroker(ctx,args)
 if(isTool&&action==='finance_evidence')return prepareEvidence(ctx,args)
 const state=scope(ctx)
 if(!isTool&&action==='refresh')return planRefresh(state,state.asOf).map(body=>
   record('default',body,'auto:'+body.id+':'+body.version+':'+body.revision))
 if((isTool&&action==='finance_report')||(!isTool&&action==='report'))return [reportDefinition(ctx,args,isTool)]
 if((isTool&&action==='finance_experiment')||(!isTool&&action==='experiment')){
  const e=args.experiment,id=isTool?args.id:e.id
  if(isTool&&e.kind==='study'){
   const data=study(e,state.asOf)
   check(token(id)&&args.expected===0&&Object.keys(e).every(k=>Object.hasOwn(data,k)))
   return [record('experiment',{...data,id,ownerId,revision:state.sourceRevision,asOf:state.asOf},args.requestId,0)]
  }
  check(token(id)&&(!isTool||args.expected===0)&&Object.keys(e).every(k=>['monthlyMinor','months','annualBps','currency',
   ...(!isTool?['id','ownerId','asOf','revision','kind']:[])].includes(k)))
  check(e.currency==='SGD'&&(isTool||e.ownerId===ownerId&&e.revision===state.sourceRevision&&e.kind==='contributions'))
  simulate(e)
  return [record('experiment',{...e,id,kind:'contributions',ownerId,revision:state.sourceRevision,asOf:state.asOf},args.requestId,0)]
 }
 throw Error('Unknown operation')
}
