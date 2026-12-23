// Run from the repository root with Miniflare in a disposable checkout.
// In-memory bindings and generated packets only, with no live Worker or files.
import {strict as assert} from 'node:assert'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {Miniflare} from 'miniflare'
import {syntheticPacket,mixedPacket,roundedPacket,statementPacket} from '../test/synthetic-packet.mjs'
import {migrateLedger,decide,validateDecision} from './ledger.mjs'
import {inspectPacket} from '../src/snapshot.mjs'

const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response(null,{status:404})}}',
  compatibilityDate:'2025-10-01',d1Databases:['DB']})
const sha=s=>createHash('sha256').update(s).digest('hex')
const stamp=n=>'2026-02-'+String(n).padStart(2,'0')+'T11:00:00.000Z'
const owner=sha('first'),other=sha('second'),image=sha('synthetic image')
const [first,second]=syntheticPacket().rows
const db=await mf.getD1Database('DB')
const apply=async file=>{
  for(const sql of readFileSync(file+'.sql','utf8').split('--> statement-breakpoint'))
    await db.prepare(sql.trim()).run()
}
const run=(sql,...args)=>db.prepare(sql).bind(...args).run()
const rows=async(sql,...args)=>(await db.prepare(sql).bind(...args).all()).results
const revision=async who=>(await db.prepare('SELECT revision FROM owner_revision WHERE owner_hash=?').bind(who).first())?.revision
const current=who=>rows('SELECT * FROM active_ledger WHERE owner_hash=? ORDER BY ordinal',who)
async function insert(who,packet,day,retired=null,part=0,raw=inspectPacket(packet)){
  const digest=sha(inspectPacket(packet))
  const ops=[db.prepare('INSERT INTO personal_imports VALUES(?,?,?,?)').bind(who,digest,stamp(day),retired)]
  for(let i=0;i<raw.length;i+=64000)
    ops.push(db.prepare('INSERT INTO personal_chunks VALUES(?,?,?,?)').bind(who,digest,part++,raw.slice(i,i+64000)))
  await db.batch(ops)
  return digest
}
const addLink=(who,digest,row)=>run('INSERT INTO evidence_links VALUES(?,?,?,?,?,?,?,?,?)',
  who,image,'F'.repeat(32),first.date,'Receipt','png',digest,row,stamp(10))
const proof=(who,digest,row)=>run('INSERT INTO evidence_proof VALUES(?,?,?,?)',who,digest,image,row)
const retire=(who,digest)=>run('UPDATE personal_imports SET rolled_back_at=? WHERE owner_hash=? AND digest=? AND rolled_back_at IS NULL',
  stamp(20),who,digest)
const none=async who=>assert.deepEqual(await current(who),[])
const withheld=async who=>{
  await assert.rejects(migrateLedger(db,who),/Ledger migration stopped/)
  await none(who)
  assert.deepEqual(await rows('SELECT digest FROM projection WHERE owner_hash=?',who),[])
}

try{
  for(const file of ['drizzle/0000_pilot','drizzle/0001_personal','drizzle/0002_evidence']) await apply(file)
  const single=await insert(owner,syntheticPacket(),1,stamp(2))
  const mixed=await insert(owner,mixedPacket(),3,stamp(4))
  const rounded=await insert(owner,roundedPacket(),5,stamp(6))
  const packet=statementPacket()
  packet.positionTotals[0].reconciliation.calculated+='0'.repeat(19)
  packet.positionTotals[0].reconciliation.difference+='0'.repeat(19)
  const digest=await insert(owner,packet,7)
  await addLink(owner,digest,second.id)
  assert.equal(await insert(other,packet,7),digest)
  // This invalid link is legal in the old schema and must block readiness.
  const orphan=sha('orphan row')
  await insert(orphan,packet,1)
  await addLink(orphan,digest,sha('nonexistent row'))
  await apply('tools/ledger')
  await none(owner)
  assert.equal(await revision(owner),8)
  assert.equal(await revision(other),1)
  await withheld(orphan)
  const expected={versions:4,revision:8}
  assert.deepEqual(await migrateLedger(db,owner),expected)
  assert.deepEqual(await migrateLedger(db,owner),expected)
  const source=await current(owner)
  assert.equal(source.length,2)
  assert.deepEqual(source.map(r=>[r.row_id,r.cents,r.booking_date,r.category,r.status]),
    packet.rows.map(r=>[r.id,r.amount,r.date,r.category,r.status]))
  assert.deepEqual(await rows('SELECT image_hash FROM evidence_proof WHERE owner_hash=?',owner),[])
  await none(other)
  await migrateLedger(db,other)
  await assert.rejects(proof(other,digest,second.id))
  await assert.rejects(proof(owner,digest,first.id))
  await proof(owner,digest,second.id)
  await assert.rejects(proof(owner,digest,second.id))
  await assert.rejects(run('INSERT OR REPLACE INTO evidence_proof VALUES(?,?,?,?)',owner,digest,image,second.id))
  assert.equal(await revision(owner),9)

  const component=(snapshot,currency)=>db.prepare(`SELECT native_value,reported_cash,settled,trade,rate FROM currency_component
    WHERE owner_hash=? AND digest=? AND broker='IBKR' AND currency=?`).bind(owner,snapshot,currency).first()
  assert.deepEqual(await component(single,'SGD'),
    {native_value:'1.1',reported_cash:'0.9',settled:null,trade:null,rate:null})
  assert.deepEqual(await component(mixed,'USD'),
    {native_value:'4',reported_cash:null,settled:'0.8',trade:'1.00',rate:'1.35'})
  assert.equal((await component(rounded,'USD')).trade,'1.001')
  const sets=await rows('SELECT * FROM holding_set WHERE owner_hash=? AND digest=? ORDER BY ordinal',owner,digest)
  assert.equal(sets[0].as_of,packet.positionTotals[0].date)
  assert.equal(sets[0].nav,packet.positionTotals[0].nav)
  assert.equal(sets[0].difference,packet.positionTotals[0].reconciliation.difference)
  assert.equal(sets[0].calculated,packet.positionTotals[0].reconciliation.calculated)
  assert.equal(sets[1].source_kind,'Tiger monthly PDF')
  assert.equal(sets[1].as_of,packet.tiger.date)
  assert.equal(sets[1].period_start,packet.tiger.start)
  const held=await rows('SELECT * FROM holding WHERE owner_hash=? AND digest=? ORDER BY ordinal',owner,digest)
  assert.equal(held[0].units,'0.000000000001')
  assert.equal(held[0].market_value,'1.1000')
  assert.equal(held.at(-1).market_value,'0.00')
  assert.equal(held.at(-1).close_price,'4')
  assert.equal(held.at(-1).units,'0.001')

  const edit={snapshot:digest,row_id:first.id,version:1,request_id:'a'.repeat(32),category:'C321',
    status:'R04',reason:'correction',decided_at:stamp(11)}
  for(const change of [{memo:'no'},{version:0},{request_id:'short'},{category:'unknown'},
    {status:'R000'},{reason:'other'},{reason:'undo'},{decided_at:'not a date'}])
    assert.throws(()=>validateDecision({...edit,...change}))
  const attempts=await Promise.all([decide(db,owner,edit),decide(db,owner,edit)])
  assert.deepEqual(attempts.map(r=>r.duplicate).sort(),[false,true])
  assert.equal(await revision(owner),10)
  await assert.rejects(run('INSERT OR REPLACE INTO ledger_decision VALUES(?,?,?,?,?,?,?,?,?)',
    owner,digest,first.id,2,edit.request_id,'Other','R02','review',stamp(12)))
  assert.deepEqual((await current(owner)).map(r=>[r.effective_category,r.effective_status,r.version]),
    [['C321','R04',1],[second.category,second.status,0]])
  assert.equal((await current(other))[0].effective_category,first.category)
  assert.deepEqual(await decide(db,other,edit),{duplicate:false})
  assert.equal(await revision(other),2)
  for(const change of [{category:'Income'},{row_id:second.id},{snapshot:mixed},{version:3},{request_id:'b'.repeat(32)},
    {version:2,request_id:'b'.repeat(32),reason:'undo'},{version:2,request_id:'b'.repeat(32),decided_at:stamp(8)}])
    await assert.rejects(decide(db,owner,{...edit,...change}))
  const undo={...edit,request_id:'b'.repeat(32),version:2,category:first.category,status:first.status,
    reason:'undo',decided_at:stamp(12)}
  await decide(db,owner,undo)
  assert.deepEqual(await decide(db,owner,edit),{duplicate:true})
  assert.equal((await current(owner))[0].effective_category,first.category)
  const race=await Promise.allSettled(['c','d'].map(k=>decide(db,owner,
    {...edit,version:3,request_id:k.repeat(32),decided_at:stamp(13)})))
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1)
  await assert.rejects(run('UPDATE ledger_decision SET category=? WHERE owner_hash=?','Income',owner))
  await assert.rejects(run('DELETE FROM ledger_decision WHERE owner_hash=?',owner))
  assert.equal(await revision(owner),12)
  assert.equal((await migrateLedger(db,owner)).revision,12)
  const changed=await retire(owner,digest)
  // This local D1 version includes trigger effects in meta.changes. Before
  // release, switch the original Worker guards to checked RETURNING rows.
  assert(changed.meta.changes>=1)
  await none(owner)
  assert.equal(await revision(owner),13)
  await assert.rejects(decide(db,owner,edit))
  await assert.rejects(decide(db,owner,{...edit,request_id:'f'.repeat(32),row_id:second.id}))
  await assert.rejects(run('UPDATE personal_imports SET rolled_back_at=NULL WHERE owner_hash=? AND digest=?',owner,digest))
  await assert.rejects(insert(owner,packet,21))
  assert.deepEqual(await migrateLedger(db,owner),{versions:4,revision:13})
  const next=syntheticPacket()
  next.positions=[];next.positionTotals=[]
  await insert(owner,next,21)
  await none(owner)
  await migrateLedger(db,owner)
  assert.equal((await current(owner))[0].version,0)
  assert.equal((await current(other))[0].version,1)

  const gap=sha('gap'),corrupt=sha('bad bytes'),stale=sha('stale'),wrong=sha('wrong projection')
  await insert(gap,packet,1,null,1)
  await withheld(gap)
  await insert(corrupt,packet,1,null,0,inspectPacket(packet)+' ')
  await withheld(corrupt)
  await insert(wrong,packet,1)
  await run('INSERT INTO bank_account VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',wrong,digest,'A01',0,'UOB',
    'SGD','2026-01-01','2026-01-03',21,19,2,0,2)
  await withheld(wrong)
  await insert(stale,packet,1)
  let changedCut=false
  const interrupted={prepare:sql=>db.prepare(sql),batch:async ops=>{
    const result=await db.batch(ops)
    if(!changedCut){changedCut=true;await retire(stale,digest)}
    return result
  }}
  await assert.rejects(migrateLedger(interrupted,stale))
  assert.deepEqual(await rows('SELECT digest FROM projection WHERE owner_hash=?',stale),[])
  assert.deepEqual(await migrateLedger(db,stale),{versions:1,revision:2})
  await none(stale)
  assert.deepEqual(await migrateLedger(db,sha('empty')),{versions:0,revision:0})
  console.log('PASS D1 schemas 2–5, exact decimals, row identity, migration restart, proof FKs, CAS, undo, owner isolation and retirement')
}finally{await mf.dispose()}
