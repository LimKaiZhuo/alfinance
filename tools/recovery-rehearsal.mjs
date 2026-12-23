// Synthetic-only D1 rehearsal. Run from the repository root in a disposable
// checkout with Miniflare. No host, original files or real identities involved.
import {Miniflare} from 'miniflare'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {syntheticPacket,mixedPacket,roundedPacket,statementPacket} from '../test/synthetic-packet.mjs'
import {inspectPacket} from '../src/snapshot.mjs'
import {migrateLedger} from './ledger.mjs'
import {backupLimit,checkDatabase,exportDatabase,ownerLineage,restoreIsolated,sha256} from './database-backup.mjs'

const owner='a'.repeat(64),other='d'.repeat(64),stamp=day=>'2026-03-'+String(day).padStart(2,'0')+'T00:00:00.000Z'
const databases=['SOURCE','RESTORED','RETIRED','HISTORY','LARGE','BROKEN']
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response(null,{status:404})}}',
  compatibilityDate:'2025-10-01',d1Databases:databases,outboundService:()=>new Response(null,{status:403})})
async function migrate(db,files,broken=false){
  for(const file of files){
    const original=readFileSync(file,'utf8')
    // Simulate a stale reader hiding legitimate reviewed categories.
    const sql=broken?original.replace('coalesce(d.category,e.category) AS effective_category',
      'e.category AS effective_category'):original
    if(broken)assert.notEqual(sql,original)
    for(const statement of sql.split('--> statement-breakpoint')){
      if(statement.trim())await db.prepare(statement.trim()).run()
    }
  }
}
async function insert(db,who,packet,day,retired=null){
  const text=inspectPacket(packet),digest=await sha256(new TextEncoder().encode(text))
  const ops=[db.prepare('INSERT INTO personal_imports VALUES(?,?,?,?)').bind(who,digest,stamp(day),retired)]
  for(let i=0;i<text.length;i+=64000)
    ops.push(db.prepare('INSERT INTO personal_chunks VALUES(?,?,?,?)').bind(who,digest,i/64000,text.slice(i,i+64000)))
  await db.batch(ops)
  return digest
}
async function link(db,digest,row,hash,file){
  await db.prepare('INSERT INTO evidence_links VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(owner,hash,file,'2026-01-02','Receipt','png',digest,row,stamp(2)).run()
}
async function record(db,digest,row,version,id,category,status,reason,day){
  await db.prepare('INSERT INTO ledger_decision VALUES(?,?,?,?,?,?,?,?,?)')
    .bind(owner,digest,row,version,id.repeat(32),category,status,reason,stamp(day)).run()
}
async function retire(db,digest,day){
  await db.prepare('UPDATE personal_imports SET rolled_back_at=? WHERE owner_hash=? AND digest=?')
    .bind(stamp(day),owner,digest).run()
}
async function active(db){
  return (await db.prepare(`SELECT row_id,category,status,version,effective_category,effective_status
    FROM active_ledger WHERE owner_hash=? ORDER BY ordinal`).bind(owner).all()).results
}
// Known synthetic control values replace an independent primary-account archive.
async function controls(file,revision,day,retired){
  return {lineage:await ownerLineage(owner),hash:file.hash,revision,captured:stamp(day),retired:[...retired].sort()}
}
const restore=(scratch,file,approval)=>restoreIsolated({scratch,owner,bytes:file.bytes,pin:file.hash,approval})
function largePacket(n){
  const packet=statementPacket(),count=10000+n
  const [row]=packet.rows
  packet.rows=Array.from({length:count},(_,i)=>({...row,id:(i+1).toString(16).padStart(64,'0')}))
  Object.assign(packet.accounts[0],{count,debits:count,closing:20-count,
    categories:[{category:row.category,status:row.status,count,net:-count}]})
  return packet
}

try{
  const [source,replay,retired,history,large,broken]=await Promise.all(databases.map(name=>mf.getD1Database(name)))
  for(const db of [source,replay,retired,history,large,broken]){
    await migrate(db,['drizzle/0000_pilot.sql','drizzle/0001_personal.sql','drizzle/0002_evidence.sql'])
    if(db!==source)await migrate(db,['tools/ledger.sql'],db===broken)
  }
  await assert.rejects(exportDatabase(replay,owner,stamp(1)),{code:'EMPTY'})
  // Legacy manual link and a separate synthetic owner predate additive SQL.
  const packet=syntheticPacket(),[first,second]=packet.rows
  const original=await insert(source,owner,packet,1)
  await insert(source,other,mixedPacket(),1)
  await link(source,original,second.id,'1'.repeat(64),'A'.repeat(32))
  await source.prepare('INSERT INTO owner_checks VALUES(?,?)').bind(owner,stamp(2)).run()
  await migrate(source,['tools/ledger.sql'])
  await migrateLedger(source,owner)
  await link(source,original,first.id,'2'.repeat(64),'B'.repeat(32))
  await source.prepare('INSERT INTO evidence_proof VALUES(?,?,?,?)').bind(owner,original,'2'.repeat(64),first.id).run()
  await record(source,original,first.id,1,'1','C111','R03','review',3)
  await record(source,original,first.id,2,'2',first.category,first.status,'undo',4)
  const earlier=await exportDatabase(source,owner,stamp(5))
  assert.equal(earlier.revision,6)
  assert.equal((await exportDatabase(source,other,stamp(5))).revision,1)
  await retire(source,original,6)
  const inactive=await exportDatabase(source,owner,stamp(7))
  const tombstone=await controls(inactive,7,7,[original])
  await assert.rejects(restore(retired,earlier,tombstone),{code:'INVALID'})
  assert.equal((await retired.prepare('SELECT count(*) AS n FROM personal_imports').first()).n,0)
  assert.deepEqual(await restore(retired,inactive,tombstone),{status:'verified'})
  assert.deepEqual(await active(retired),[])
  const current=await insert(source,owner,statementPacket(),8)
  await migrateLedger(source,owner)
  await record(source,current,second.id,1,'3','Dining','R09','correction',9)
  const file=await exportDatabase(source,owner,stamp(10))
  assert.equal(file.revision,9)
  assert.equal((await exportDatabase(source,owner,stamp(10))).hash,file.hash)
  const raw=new TextDecoder().decode(file.bytes)
  for(const value of [owner,other,'owner_checks','pilot_events','backup_journal','owner_hash'])assert(!raw.includes(value))
  const data=await checkDatabase(file.bytes,file.hash)
  assert.deepEqual(data.versions.map(v=>v.digest),[original,current])
  assert.equal(data.links.length,2)
  assert.deepEqual(data.proofs,[{snapshot:original,image_hash:'2'.repeat(64),row_id:first.id}])
  assert.equal(data.decisions.length,3)
  const approval=await controls(file,9,10,[original])
  await assert.rejects(restore(broken,file,approval),{code:'INVALID'})
  // Raw history is intact in the disposable broken target. Its view still fails.
  assert.equal((await exportDatabase(broken,owner,stamp(10))).hash,file.hash)
  assert.equal((await active(broken))[1].effective_category,second.category)
  assert.deepEqual(await restore(replay,file,approval),{status:'verified'})
  await assert.rejects(restore(replay,file,approval),{code:'INVALID'})
  assert.deepEqual(await active(replay),await active(source))
  const rows=await active(replay)
  assert.deepEqual(rows.map(r=>[r.row_id,r.effective_category,r.effective_status]),[
    [first.id,first.category,first.status],[second.id,'Dining','R09']])
  assert.equal((await replay.prepare('SELECT count(*) AS n FROM owner_checks').first()).n,0)
  assert.equal((await replay.prepare('SELECT count(*) AS n FROM personal_imports').first()).n,2)
  assert.deepEqual((await replay.prepare('SELECT broker,as_of FROM holding_set WHERE digest=? ORDER BY broker')
    .bind(current).all()).results,[{broker:'IBKR',as_of:'2026-01-02'},{broker:'Tiger',as_of:'2025-12-31'}])
  // The legacy SQL allows an invalid row ID. A backup must refuse it.
  await link(source,original,'9'.repeat(64),'3'.repeat(64),'C'.repeat(32))
  await assert.rejects(exportDatabase(source,owner,stamp(10)),{code:'INVALID'})
  console.log('PASS scoped export, retired-only restore, stale denial, review lineage, manual and proven links, broker dates')

  // More than one multipart payload. No real Drive transfer in this test.
  const closed=[]
  for(let i=0;i<3;i++)closed.push(await insert(history,owner,largePacket(i),i+1,stamp(i+2)))
  await insert(history,owner,roundedPacket(),4)
  const big=await exportDatabase(history,owner,stamp(8))
  assert(big.bytes.length>4*1024*1024&&big.bytes.length<=backupLimit)
  assert.deepEqual(await restore(large,big,await controls(big,7,8,closed)),{status:'verified'})
  assert.equal((await large.prepare('SELECT count(*) AS n FROM ledger_entry').first()).n,30005)
  // Exceed the logical cap independently of version and packet limits.
  const final=await history.prepare('SELECT digest FROM personal_imports WHERE rolled_back_at IS NULL').first()
  await retire(history,final.digest,5)
  for(let i=3;i<6;i++)await insert(history,owner,largePacket(i),i+2,stamp(i+3))
  await assert.rejects(exportDatabase(history,owner,stamp(10)),{code:'CAPACITY'})
  console.log('PASS multi-part-sized logical restore, exact re-export, capacity refusal')
}finally{await mf.dispose()}
