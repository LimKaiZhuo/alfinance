import {test} from 'node:test'
import assert from 'node:assert/strict'
import {syntheticPacket} from './synthetic-packet.mjs'
import {localSite} from './finance-site.mjs'
import {digest} from '../worker/versions.mjs'
import {validateCoverage} from '../worker/ledger-adapter.mjs'
import {planImport} from '../src/cove/ledger/index.mjs'
const id=n=>String(n).padStart(32,'0')
async function session(t,mutate=()=>{}){
 const packet=syntheticPacket()
 const code=packet.rows[0].category=packet.accounts[0].categories[0].category='C001'
 const site=localSite(JSON.stringify(packet),id(1))
 t.after(()=>site.db.close())
 const [a,b]=packet.rows,asTuple=r=>[r.id,r.alias,r.date,r.amount,r.category,r.status]
 const body={schema:1,snapshot:site.digest,issuer:id(1),purposes:[[id(2),'Dining']],
  bank:[[...asTuple(a),id(2),'credit_card_payment','accepted','human_review',[id(3),id(4)]],
   [...asTuple(b),null,null,'predicted',null,[]]],
  cards:[{id:id(5),account:id(6),end:a.date,opening:0,closing:a.amount,count:1,credits:0,debits:-a.amount,
   rows:[[id(7),a.date,a.amount,a.date,id(2),'expense','accepted','codex_verified_auto',[id(8)]]]}],
  controls:{human:1,automatic:1,bank:2,card:1,cycles:1,unresolved:1,superseded:1}}
 mutate(body)
 const pin=site.env.COVE_HISTORY_SHA256=await digest(JSON.stringify(body))
 const read=async()=>{const s=await site.fetch('/api/cove');assert.equal(s.status,200);return s.json()}
 const send=(action,data,revision)=>site.fetch('/api/cove/update',{action,snapshot:site.digest,revision,...data})
 const restore=async(revision='0:0:0:0')=>send('restore',{body},revision)
 const stop=async state=>send('suspend-restore',{pin},state.transportRevision)
 return {...site,read,restore,stop,body,code}
}
test('Pinned owner restore is complete, auditable, reversible and replayable',async t=>{
 const s=await session(t)
 const pin=s.env.COVE_HISTORY_SHA256
 delete s.env.COVE_HISTORY_SHA256
 assert.equal((await s.restore()).status,400)
 s.env.COVE_HISTORY_SHA256=pin
 assert.equal((await s.restore()).status,200)
 const state=await s.read()
 assert.equal(state.coverage.audit.restored.confirmed,2)
 assert.equal(state.coverage.audit.regressions,0)
 assert.equal(state.reconciliation.rows.find(r=>r.legacy.kind==='deposit'&&r.legacy.source).spendMinor,0)
 assert.equal((await (await s.restore(state.transportRevision)).json()).added,0)
 assert.equal((await s.restore()).status,409)
 assert.equal((await s.stop(state)).status,200)
 assert.equal((await s.read()).ledger.rows.length,2)
 assert.equal((await s.stop(state)).status,409)
})
test('Restored card accepts flag, correction and undo. Later user edits prevent suspension.',async t=>{
 const s=await session(t)
 await s.restore()
 for(const action of ['flag','categorise','undo']){
  const state=await s.read()
  const target=state.reconciliation.rows.find(r=>r.id===id(7))
  const res=await s.fetch('/api/finance/decision',{rid:target.id,revision:target.revision,action,
   ...(action==='categorise'?{category:'Shopping'}:{})},state.financeRevision,{'x-cove-revision':state.transportRevision})
  assert.equal(res.status,200)
  const read=(await s.read()).reconciliation.rows.find(r=>r.id===target.id)
  assert.equal(read.category,action==='categorise'?'Shopping':'Dining')
  assert.equal(read.revision,target.revision+1)
  assert.equal(read.legacy.sourceRef,id(8))
 }
 assert.equal((await s.stop(await s.read())).status,400)
})
test('Reject mismatches, duplicates, wrong source scope, forged decision, partial or altered pages',async t=>{
 for(const mutate of [a=>a.bank.pop(),a=>a.bank[0][3]--,a=>a.cards[0].closing--,a=>a.cards[0].rows[0][0]=id(5),
  a=>a.controls.human++,a=>a.bank[1][6]=id(2),a=>a.cards[0].rows[0][8]=[id(3)],a=>a.issuer=id(4)]){
  const s=await session(t,mutate)
  assert.equal((await s.restore()).status,400)
  assert.equal((await s.read()).ledger.rows.length,2)
 }
 const changed=await session(t)
 await changed.restore()
 changed.db.exec("UPDATE cove_versions SET kind='experiment'")
 assert.equal((await changed.fetch('/api/cove')).status,409)
 for(const alter of ["json_remove(body,'$.archivePage')","json_set(body,'$.aliases.fake','new')","json_set(body,'$.archivePage.text','{}')"]){
  const s=await session(t)
  await s.restore()
  s.db.exec('UPDATE cove_versions SET body='+alter)
  assert.equal((await s.fetch('/api/cove')).status,409)
 }
})
test('Account retirement proof is mandatory to certify a later period',async t=>{
 const s=await session(t)
 await s.restore()
 const state=await s.read()
 const start='2026-01-04',end='2026-01-31'
 state.ledger.statements.push({id:'next',account:id(10),bank:'UOB',kind:'deposit',currency:'SGD',start,end,history:'A01'})
 const ctx={now:'2026-02-01T00:00:00Z',versions:[]}
 const coverage={approved:true,sourceRef:'audit',start,end,currency:'SGD',expectedAccounts:[id(10)],statementIds:['next']}
 assert.throws(()=>validateCoverage(ctx,state.ledger,coverage))
 coverage.retiredCards=[{account:id(6),sourceRef:'proof',through:'2026-01-02'}]
 assert.equal(validateCoverage(ctx,state.ledger,coverage).complete,true)
 coverage.retiredCards[0].through='2026-01-01'
 assert.throws(()=>validateCoverage(ctx,state.ledger,coverage))
})
test('A gap never excuses a changed opening balance',()=>{
 const current={ownerId:'current',issuer:id(1),snapshot:'a'.repeat(64)}
 const cycle={id:'one',account:'source',currency:'SGD',bank:'DBS',kind:'deposit',opening:0,closing:0,
  start:'2026-01-01',end:'2026-01-03',digest:'a'.repeat(64),rows:[]}
 const next={...cycle,id:'two',opening:1,closing:1,start:'2026-01-05',end:'2026-01-07',digest:'b'.repeat(64)}
 assert.deepEqual(planImport(current,{...current,statements:[cycle,next]}).holds,['balance-discontinuity'])
})

test('Older purchase dates require a verified refund credit and never reduce spend without a link',async t=>{
 const delayed=a=>{a.cards[0].rows[0][3]='2025-07-01'}
 const credit=a=>{
  delayed(a)
  const c=a.cards[0]
  c.closing=c.credits=c.rows[0][2]=1
  c.debits=0
 }
 for(const edit of [delayed,credit,a=>{delayed(a);a.cards[0].rows[0][5]='refund'}]){
  const s=await session(t,edit)
  assert.equal((await s.restore()).status,400)
 }
 const s=await session(t,a=>{credit(a);a.cards[0].rows[0][5]='refund'})
 assert.equal((await s.restore()).status,200)
 const row=(await s.read()).reconciliation.rows.find(r=>r.id===id(7))
 assert.equal(row.spendMinor,null)
 assert.equal(row.legacy.flow,'refund')
 assert.ok(row.flags.includes('unlinked-refund'))
})
