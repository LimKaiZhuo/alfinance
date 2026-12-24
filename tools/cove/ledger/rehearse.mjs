// Owner device only. Use a private stdin pipe, no network or disk database.
// Run from the clean source root after building. Never log inputs or errors.
import {createHash} from 'node:crypto'
import {localSite} from '../../../test/finance-site.mjs'
import {inspectPacket} from '../../../src/snapshot.mjs'
import {project} from '../../../worker/projection.mjs'
import {archivePages} from '../../../worker/recovery.mjs'
const sha=s=>createHash('sha256').update(s).digest('hex')
const check=x=>{if(!x)throw Error()}
let stage='verified device pipe'
async function run(){
 check(!process.stdin.isTTY)
 const chunks=[]
 let bytes=0
 for await(const chunk of process.stdin){
  bytes+=chunk.length;check(bytes<=4000000)
  chunks.push(chunk)
 }
 const {packet,body}=JSON.parse(Buffer.concat(chunks).toString('utf8'))
 const text=inspectPacket(packet)
 check(text===JSON.stringify(packet)&&sha(text)===body.snapshot)
 const site=localSite(text,body.issuer)
 const {fetch,db,digest,env}=site
 const pin=env.COVE_HISTORY_SHA256=sha(JSON.stringify(body))
 const before=await fetch('/api/personal')
 check(before.ok&&(await before.json()).digest===digest)
 const read=async()=>{const r=await fetch('/api/cove');check(r.ok);return r.json()}
 const submit=(action,revision,fields)=>fetch('/api/cove/update',{action,revision,snapshot:digest,...fields})
 const atStart=await read()
 const revision=atStart.transportRevision
 const args={action:'restore',snapshot:digest,revision,body}
 stage='page size or pin'
 check(Buffer.byteLength(JSON.stringify(args))<=1500000)
 const ctx={digest,packet,issuer:body.issuer,versions:[],history:[],docs:[],input:'0:0:0',now:new Date().toISOString()}
 const pages=await archivePages(ctx,args,pin)
 stage='private source projection'
 project({...ctx,versions:pages})
 stage='packaged Worker guarded restore'
 const written=await submit('restore',revision,{body})
 check(written.ok&&(await written.json()).added===pages.length)
 stage='persisted projection'
 const view=await read()
 const count=view.coverage.audit
 check(count.regressions===0&&count.restored.confirmed===body.controls.human+body.controls.automatic&&
  count.restored.unresolved===body.controls.unresolved&&count.historical===body.controls.bank+body.controls.card)
 const index=new Map(view.reconciliation.rows.map(r=>[r.id,r]))
 check(index.size===count.historical)
 const labels=new Map(body.purposes)
 const costs=['expense','interest','fee']
 let cost=0,controls=0,held=0
 for(const tuple of [...body.bank,...body.cards.flatMap(s=>s.rows)]){
  const r=index.get(tuple[0]),[key,flow,state,source,refs]=tuple.slice(-5)
  const [date,amount]=tuple.length===11?tuple.slice(2,4):tuple.slice(1,3)
  check(r.date===date&&r.amountMinor===amount&&r.legacy.flow===flow&&r.legacy.source===source&&
   r.legacy.state===state&&r.legacy.revision===refs.length&&r.category===(labels.get(key)??null)&&
   JSON.stringify([...r.legacy.priorRefs,...(refs.length?[r.legacy.sourceRef]:[])])===JSON.stringify(refs))
  if(state==='accepted'&&costs.includes(flow)&&amount<0){check(r.spendMinor===-amount);controls-=amount}
  else check(!r.spendMinor)
  if(r.spendMinor===null)held++
  cost+=r.spendMinor??0
 }
 check(controls===cost)
 stage='replay and broker controls'
 const replay=await submit('restore',view.transportRevision,{body})
 check(replay.ok&&(await replay.json()).added===0)
 check((await submit('restore',revision,{body})).status===409)
 const second=await read()
 check(JSON.stringify(view.reconciliation)===JSON.stringify(second.reconciliation))
 check(JSON.stringify(view.portfolio)===JSON.stringify(atStart.portfolio))
 const brokerCounts=Object.fromEntries(view.portfolio.observations.map(b=>[b.accountId,b.positions.length]))
 check(brokerCounts.IBKR===packet.positions.filter(p=>p.broker==='IBKR').length)
 if(packet.tiger)check(brokerCounts.Tiger===packet.tiger.positions.length)
 stage='owner isolation'
 check((await fetch('/api/cove',null,'0:0',{'oai-authenticated-user-id':'other'})).status===403)
 stage='guarded suspension'
 check((await submit('suspend-restore',view.transportRevision,{pin})).ok)
 const rolled=await read()
 check(JSON.stringify(atStart.reconciliation.rows)===JSON.stringify(rolled.reconciliation.rows))
 check(JSON.stringify((await (await fetch('/api/personal')).json()).packet)===text)
 db.close()
 console.log(JSON.stringify({offline:true,heldForRelease:true,counts:body.controls,
  active:index.size,pages:pages.length,regressions:count.regressions,heldAllocations:held,
  classifiedCosts:count.classified,exactGrossCost:true,replayAdded:0,staleRejected:true,ownerIsolation:true,
  brokerCounts,rollbackVerified:true,liveWrites:0}))
}
try{await run()}catch(e){
 const safe=['archive-posting','archive-code','archive-identity','archive-scope','archive-duplicate','archive-purpose',
  'archive-cycle','archive-continuity','archive-balance','archive-controls','archive-proof','archive-unapproved','archive-incomplete',
  'Invalid broker source','Invalid historical posting','Invalid portfolio input','Historical cost changed','Historical hold removed']
 console.log(JSON.stringify({hold:stage,reason:safe.includes(e?.message)?e.message:'verification error'}))
 process.exitCode=2
}
