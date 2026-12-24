import {test} from 'node:test'
import assert from 'node:assert/strict'
import {statementPacket} from './synthetic-packet.mjs'
import {localSite} from './finance-site.mjs'
const id=n=>String(n).padStart(32,'0')
const cycle=(n,amount=-100)=>({
 id:id(n),bank:'DBS',kind:'deposit',currency:'SGD',account:id(n+10),digest:'a'.repeat(64),
 start:'2026-01-01',end:'2026-01-31',opening:200,closing:200+amount,
 rows:amount?[{id:id(n+20),description:'Cafe',date:'2026-01-05',ref:'',amount,signals:[]}]:[]
})
test('A coded historical transaction survives owner edits, undo and fresh reads',async t=>{
 const packet=statementPacket(),original=packet.rows[0]
 original.category=packet.accounts[0].categories[0].category='C003'
 const {fetch,db}=localSite(JSON.stringify(packet)); t.after(()=>db.close())
 const read=async()=> (await (await fetch('/api/finance')).json()).rows.find(x=>x.id===original.id)
 const first=await read()
 assert.equal(first.category,'C003')
 assert.equal(first.spend,null)
 assert.deepEqual(first.original,{category:'C003',alias:original.alias,status:original.status})
 const change=(revision,action,fields)=>fetch('/api/finance/decision',{rid:original.id,revision,action,...fields},'0:'+revision)
 assert.equal((await change(0,'categorise',{category:'Dining'})).status,200)
 assert.equal((await read()).category,'Dining')
 assert.equal((await read()).original.category,'C003')
 assert.equal((await change(1,'undo')).status,200)
 assert.equal((await read()).category,'C003')
})
test('One PDF can have several distinct DBS sections. Never count a second copy.',async t=>{
 const {fetch,db,digest}=localSite(JSON.stringify(statementPacket())); t.after(()=>db.close())
 const send=(statements,revision='0:0')=>fetch('/api/finance/import',{issuer:id(9),snapshot:digest,schema:1,statements},revision)
 const card=n=>({...cycle(n),bank:'UOB',kind:'card',start:null,replacement:false,
  rows:cycle(n).rows.map(x=>({...x,purchase:x.date}))})
 for(const batch of [[card(1),card(2)],[cycle(1),cycle(2)],[cycle(1),card(2)],
  [cycle(1),{...cycle(2,-120),end:'2026-01-30'}]]){
   assert.equal((await send(batch)).status,400)
   assert.equal(db.prepare('SELECT COUNT(*) n FROM finance_sources').get().n,0)
 }
 const distinct=[cycle(1),cycle(2,-120),cycle(3,0),cycle(4,0),{...cycle(5),currency:'USD'}]
 assert.deepEqual(await (await send(distinct)).json(),{added:5})
 assert.deepEqual(await (await send(distinct,'5:0')).json(),{added:0})
 assert.equal((await send([cycle(6,-150)],'5:0')).status,400)
})
import {prepareLineage,projectBank} from '../worker/ledger-adapter.mjs'
test('Owner-verified history preserves codes and stable identity. No inferred matches.',()=>{
 const packet=statementPacket(),r=packet.rows[0]
 packet.accounts[0].categories[0].category=r.category='C101'
 const ctx={packet,docs:[],history:[],versions:[],digest:'1'.repeat(64)}
 const record={id:'recovered',requestId:'history-v1',body:{aliases:{},issuer:id(9),historicalDecisions:[
  {target:r.id,snapshot:ctx.digest,alias:r.alias,date:r.date,amount:r.amount,code:r.category,
   status:r.status,category:'Dining',sourceRef:'proof',approved:true}]}}
 ctx.versions=prepareLineage(ctx,record)
 const ledger=projectBank(ctx)
 assert.equal(ledger.coverage.decisions.recovered,1)
 assert.equal(ledger.coverage.decisions.coded,1)
 assert.equal(ledger.rows.find(x=>x.id===r.id).originalCategory,'C101')
 ctx.history.push({target:r.id,revision:1,category:'Shopping'})
 assert.equal(projectBank(ctx).rows.find(x=>x.id===r.id).category,'Shopping')
 const copy=structuredClone(record)
 copy.body.historicalDecisions[0].target=packet.rows[1].id
 assert.throws(()=>prepareLineage({...ctx,versions:[]},copy))
})
import {december} from '../tools/cove/ledger/manifest.mjs'
test('Hosted path retains both source sections but counts exactly one cycle after reload',async t=>{
 const {fetch,db,digest}=localSite(JSON.stringify(statementPacket()));t.after(()=>db.close())
 const statements=Object.values(december()).map((s,i)=>({...s,id:id(i+1),account:id(i+10),
  rows:s.rows.map((r,n)=>({...r,id:id(1000*(i+1)+n),ref:id(300+Math.floor(n/2))}))}))
 const data={schema:1,issuer:id(9),snapshot:digest,statements,excluded:0}
 const upload=(d,revision)=>fetch('/api/finance/import',d,revision)
 assert.equal((await upload({...data,excluded:104,statements:statements.slice(0,1)})).status,400)
 assert.equal((await upload({...data,statements:statements.slice(1)})).status,400)
 assert.deepEqual(await (await upload(data)).json(),{added:2})
 assert.deepEqual(await (await upload(data,'2:0')).json(),{added:0})
 const read=await (await fetch('/api/finance')).json()
 assert.equal(read.rows.filter(r=>r.kind==='card').length,104)
 assert.equal(read.rows.filter(r=>r.kind==='historical').length,2)
})
