import {test} from 'node:test'
import assert from 'node:assert/strict'
import {localSite} from './finance-site.mjs'
import {statementPacket} from './synthetic-packet.mjs'
import {project,library} from '../public/cove/reports/model.js'
import {prepare} from '../worker/projection.mjs'
import worker from '../dist/server/index.js'
function fixture(t){
 const {fetch,db,digest,env}=localSite(JSON.stringify(statementPacket()))
 t.after(()=>db.close())
 const get=async()=>{const response=await fetch('/api/cove');assert.equal(response.status,200);return response.json()}
 const update=async(action,extra={},state)=>fetch('/api/cove/update',{
  action,...extra,snapshot:digest,revision:(state??await get()).transportRevision})
 const rpc=async(name,args,state)=>{
  const response=await worker.fetch(new Request('https://owner.example.invalid/mcp',{method:'POST',
   headers:{'content-type':'application/json','oai-authenticated-user-id':'simulated','oai-authenticated-user-email':env.PILOT_OWNER},
   body:JSON.stringify({id:1,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:{
    ...args,expected:0,snapshot:digest,revision:(state??await get()).transportRevision}}})}),env)
  return (await response.json()).result
 }
 return {get,update,rpc,fetch}
}
test('Root uses the integrated client and all its private modules resolve',async t=>{
 const {fetch}=fixture(t)
 const page=await (await fetch('/')).text()
 assert.match(page,/type="module"/)
 for(const file of ['/finance.js','/cove/shell/index.js','/cove/reports/index.js','/cove/lab/index.js','/cove/shell/shore.svg']){
  const response=await fetch(file)
  assert.equal(response.status,200,file)
  assert.equal((await fetch(file,null,undefined,{'oai-authenticated-user-id':'foreign'})).status,403)
 }
 assert.match(await (await fetch('/finance.js')).text(),/mountShell/)
})
test('Two owner-agent reports, saved experiment and default history survive new reads',async t=>{
 const {get,update,rpc,fetch}=fixture(t)
 const initial=await get()
 assert.equal(initial.refreshDue,true)
 assert.equal((await update('refresh')).status,200)
 assert.equal((await update('refresh',{},initial)).status,409)
 assert.equal((await (await update('refresh')).json()).added,0)
 const monthly=await get()
 assert.equal(monthly.reports.filter(r=>r.kind==='shopee').length,1)
 for(const r of monthly.reports)assert.doesNotThrow(()=>project(monthly,r))
 for(const [template,title,start] of [['month','Month on month','2026-01-01'],['quarter','Quarter on quarter','2025-11-01']]){
  const result=await rpc('finance_report',{template,title,id:template,start,end:'2026-01-31',requestId:'request-'+template})
  assert.equal(result.isError,false,template)
 }
 const lab=await rpc('finance_experiment',{id:'first',requestId:'scenario-1',experiment:{months:12,currency:'SGD',annualBps:200,monthlyMinor:1000}})
 assert.equal(lab.isError,false)
 const reopen=await get(),groups=library(reopen)
 assert.equal(reopen.experiments.length,1)
 assert.equal(groups.get('quarter')[0].start,'2025-11-01')
 assert.equal(groups.get('month')[0].start,'2026-01-01')
 const first=groups.get('month')[0]
 assert.equal(project(reopen,first).current.reason,'Incomplete coverage')
 assert.equal((await fetch('/api/finance/decision',{rid:statementPacket().rows[0].id,revision:0,action:'categorise',category:'Travel'},'0:0',{'x-cove-revision':reopen.transportRevision})).status,200)
 assert.equal((await get()).refreshDue,true)
 const refresh=await update('refresh')
 assert.equal((await refresh.json()).added,monthly.reports.length)
 const changed=await get(),latest=library(changed)
 assert.equal(latest.get('monthly:shopee:SGD').length,2)
 assert.equal(project(changed,first).reason,'Original source revision unavailable')
 const old=await (await update('source',{sourceRevision:first.revision,end:first.end})).json()
 assert.equal(old.reconciliation.rows.find(x=>x.id===statementPacket().rows[0].id).category,'Other')
 assert.equal(project({...changed,reportSources:[old]},first).current.entries[0].category,'Other')
 assert.equal((await update('source',{sourceRevision:999,end:first.end})).status,400)
})
test('Reject scripts, forged owner, supplied measures, future periods and invalid research',async t=>{
 const {get,update,rpc}=fixture(t)
 const report={ownerId:'current',kind:'spending',scope:'finance',revision:0,version:1,cadence:'adhoc',currency:'SGD',
  title:'Monthly',end:'2026-01-31',id:'example',range:'1M'}
 for(const x of [{title:'<img>'},{ownerId:'foreign'},{total:20},{end:'2099-05-31'},{title:'https://example.invalid'}]){
  assert.equal((await update('report',{report:{...report,...x},requestId:'report-123'})).status,400)
 }
 const result=await rpc('finance_experiment',{id:'invalid',requestId:'attempt-one',experiment:{months:30,currency:'SGD',annualBps:300,monthlyMinor:0}})
 assert.equal(result.isError,true)
 assert.equal((await get()).reports.length,0)
})
test('Singapore month rollover produces exactly one next version per family',()=>{
 const ctx={input:'0:0:0',versions:[],now:'2025-12-31T15:59:00Z'}
 const initial=prepare(ctx,'refresh',{},false)
 ctx.versions=initial
 assert.deepEqual(prepare(ctx,'refresh',{},false),[])
 ctx.now='2025-12-31T16:00:00Z'
 const next=prepare(ctx,'refresh',{},false)
 assert.equal(initial.length,next.length)
 assert.ok(next.every(r=>r.body.version===2&&r.body.end==='2026-01-01'))
})
test('Study series and trips cannot smuggle scripts, unmatched IDs or duplicated charges',async t=>{
 const {rpc,get}=fixture(t)
 const points=[{date:'2025-03-01',valueMinor:100,benchmarkMinor:100,capitalMinor:100},
  {date:'2025-03-05',valueMinor:123,benchmarkMinor:105,capitalMinor:100}]
 const e={kind:'study',currency:'SGD',title:'Trial',assumptions:'Same capital',costs:'Fees included',
   benchmark:'Baseline',sourceRef:'study',points}
 const run=change=>rpc('finance_experiment',{requestId:'study-test',id:'trial',experiment:{...e,...change}})
 for(const change of [{points:points.toReversed()},{costs:'<script>'},{points:[points[0],points[0]]},{url:'x'}])
  assert.equal((await run(change)).isError,true)
 assert.equal((await run({})).isError,false)
 const sample={template:'trip',title:'Trial',id:'trial-trip',requestId:'trip-test',start:'2026-01-01',end:'2026-01-31'}
 const row={id:statementPacket().rows[0].id,category:'Other'}
 for(const selection of [[row],[row,row],[{...row,id:'bogus'}]]){
  assert.equal((await rpc('finance_report',{...sample,selection})).isError,true)
 }
 assert.equal((await get()).reports.length,0)
})
