import {test} from 'node:test'
import assert from 'node:assert/strict'
import {localSite} from './finance-site.mjs'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {statementPacket} from './synthetic-packet.mjs'
import worker from '../dist/server/index.js'
import {financeModel} from '../src/finance.mjs'
const sha=s=>createHash('sha256').update(s).digest('hex')
const key=n=>String(n).padStart(32,'0')
function bank(){
 const row={id:key(3),date:'2026-01-05',description:'Cafe',amount:-500,signals:[],ref:''}
 return {id:key(1),account:key(2),bank:'DBS',kind:'deposit',currency:'SGD',start:'2026-01-01',end:'2026-01-31',opening:500,closing:0,digest:sha('controlled'),rows:[row]}
}
function receipt(){
 return {id:key(5),type:'receipt',date:'2026-01-05',merchant:'Cafe',total:500,currency:'SGD',confidence:'supported',items:[{category:'Dining',amount:500}]}
}
const base=JSON.stringify(statementPacket())
const state=async f=>{const r=await f('/api/finance');assert.equal(r.status,200);return r.json()}
test('Pinned state, private incremental upload, idempotency, conflicts and owner corrections',async()=>{
 const {db,fetch,digest}=localSite(base,key(99))
 const batch={schema:1,issuer:key(99),snapshot:digest,statements:[bank()]}
 const upload='/api/finance/import',decide='/api/finance/decision'
 assert.equal((await state(fetch)).rows.length,2)
 assert.equal((await fetch(upload,batch,'0:0',{origin:'https://other.example.invalid'})).status,403)
 assert.equal((await fetch(upload,batch,'0:0',{'sec-fetch-site':'cross-site'})).status,403)
 assert.equal((await fetch(upload,{...batch,snapshot:sha('wrong')})).status,400)
 assert.equal((await fetch(upload,batch)).status,200)
 assert.equal((await fetch(upload,batch)).status,409)
 assert.equal((await fetch(upload,batch,'1:0')).status,200)
 assert.equal((await fetch(upload,{...batch,statements:[{...bank(),opening:999}]},'1:0')).status,400)
 assert.equal((await fetch(upload,{schema:1,issuer:key(99),snapshot:digest,evidence:[receipt()]},'1:0')).status,200)
 assert.equal((await state(fetch)).rows.find(x=>x.id===key(3)).category,'Dining')
 const d={rid:key(3),revision:0,action:'categorise',category:'Other'}
 assert.equal((await fetch(decide,d,'2:0')).status,200)
 assert.equal((await fetch(decide,d,'2:0')).status,409)
 assert.equal((await state(fetch)).rows.find(x=>x.id===key(3)).category,'Other')
 assert.equal((await fetch(decide,{rid:key(3),revision:1,action:'undo'},'2:1')).status,200)
 assert.equal((await state(fetch)).rows.find(x=>x.id===key(3)).category,'Dining')
 assert.equal((await fetch('/api/personal/undo',{})).status,403)
 assert.equal(JSON.stringify((await (await fetch('/api/personal')).json()).packet),base)
 db.close()
})
test('Reject overlapping cycles, false assignments, invalid items and historical writes',()=>{
 const {validate,projection}=financeModel(),p=JSON.parse(base),s=bank()
 assert.throws(()=>validate(p,[s,{...s,id:key(7),rows:[]}]))
 assert.throws(()=>validate(p,[{...s,bank:'UOB',history:p.accounts[0].alias}]))
 assert.throws(()=>validate(p,[{...receipt(),items:[{category:'Dining',amount:100}]}]))
 const a=projection(p,[{...receipt(),merchant:'Imported entry',total:1,items:[{category:"Other",amount:1}]}],[])
 assert.equal(a.unmatched.length,1)
 assert.equal(a.rows.length,2)
})
test('Hosted evidence before posting and partial Tabby reimbursement',()=>{
 const {projection}=financeModel(),p=JSON.parse(base),s=bank()
 const ref=key(23)
 const credit={...s.rows[0],id:key(25),amount:150,signals:['paynow'],ref}
 const bill={id:key(6),date:'2026-01-05',type:'tabby',merchant:'Cafe',currency:'SGD',confidence:'supported',total:500,paidBy:'me',share:200}
 const pay={id:key(7),date:bill.date,type:'settlement',reference:ref,currency:'SGD',confidence:'supported',total:150,bill:bill.id}
 const get=x=>projection(p,x,[]).rows.find(r=>r.id===key(3))
 assert.equal(get([bill,pay,s]).outstanding,300)
 s.rows.push(credit);s.closing=150
 assert.equal(get([bill,pay,s]).outstanding,150)
 assert.equal(get([s,pay,bill]).spend,200)
 credit.signals=['interest','refund']
 assert.equal(get([s,pay,bill]).outstanding,300)
})

test('A missing or wrong pin locks every legacy path including undo',async()=>{
 for(const pin of [undefined,sha('wrong')]){
  const {db,fetch,env}=localSite(base,key(99))
  env.APPROVED_SNAPSHOT_SHA256=pin
  for(const [path,body] of [['/api/personal/undo',{}],['/api/personal'],['/api/personal/evidence'],['/api/finance']]){
   const res=await fetch(path,body)
   assert.ok(res.status===403||res.status===409)
  }
  assert.equal(db.prepare('select count(*) n from personal_imports where rolled_back_at is null').get().n,1)
  db.close()
 }
})
test('Identity reset cannot duplicate a source under a fresh account',async()=>{
 const {fetch,db,digest}=localSite(base,key(99)),s=bank()
 const upload=statements=>({schema:1,issuer:key(99),snapshot:digest,statements})
 assert.equal((await fetch('/api/finance/import',upload([s]))).status,200)
 const copy={...s,id:key(29),account:key(28),rows:[{...s.rows[0],id:key(27)}]}
 assert.equal((await fetch('/api/finance/import',upload([copy]),'1:0')).status,400)
 assert.equal((await fetch('/api/finance/import',{...upload([copy]),issuer:key(88)},'1:0')).status,400)
 assert.equal((await state(fetch)).rows.length,3)
 db.close()
})
test('Refund ambiguity is held regardless of order',()=>{
 const s=bank(),ref=key(33),get=()=>financeModel().projection(JSON.parse(base),[s],[]).rows.find(x=>x.id===key(3))
 s.rows[0].ref=ref
 for(const amount of [300,400])s.rows.push({...s.rows[0],amount,id:key(amount),signals:['refund']})
 s.closing=700
 assert.equal(get().spend,500)
 s.rows.reverse()
 assert.equal(get().spend,500)
})
test('No classification by generic text, no payment pairing by GIRO alone',()=>{
 const s=bank(),get=docs=>financeModel().projection(JSON.parse(base),docs,[]).rows.find(x=>x.id===key(3))
 s.rows[0].description='Bank posting'
 assert.equal(get([s,{...receipt(),merchant:'Bank posting'}]).category,'Unknown')
 s.rows[0].signals=['payment']
 const other={...s,kind:'card',id:key(88),account:key(89),start:null,opening:0,closing:500,replacement:false,
 digest:sha('card'),rows:[{...s.rows[0],amount:500,id:key(90),purchase:s.rows[0].date}]}
 assert.notEqual(get([s,other]).category,'Card payment')
})
test('Excess Tabby credits are held together',()=>{
 const s=bank(),bill={id:key(7),date:'2026-01-05',type:'tabby',merchant:'Cafe',currency:'SGD',confidence:'supported',total:500,paidBy:'me',share:200}
 const docs=[s,bill]
 for(const amount of [160,180]){
  const reference=key(amount+1)
  s.rows.push({...s.rows[0],amount,id:key(amount),ref:reference,signals:['paynow']})
  docs.push({id:key(amount+2),type:'settlement',currency:'SGD',confidence:'supported',total:amount,reference,date:bill.date,bill:bill.id})
 }
 s.closing=340
 const r=financeModel().projection(JSON.parse(base),docs,[])
 assert.equal(r.rows.find(x=>x.id===key(3)).outstanding,300)
 assert.equal(r.unmatched.length,2)
})