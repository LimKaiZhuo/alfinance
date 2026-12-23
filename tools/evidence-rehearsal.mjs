import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Miniflare} from 'miniflare'
import {dedicated} from '../test/dedicated-fixture.mjs'
import {standard} from '../test/drive-fixture.mjs'
import {recordWorkingImage} from './evidence-reservations.mjs'
import {migrateLedger} from './ledger.mjs'

const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response(null,{status:403})}}',
  compatibilityDate:'2025-10-01',d1Databases:['DB'],outboundService:()=>new Response(null,{status:403})})
try{
  const db=await mf.getD1Database('DB')
  for(const file of ['drizzle/0000_pilot','drizzle/0001_personal','drizzle/0002_evidence','tools/ledger','tools/evidence-reservations'])
    for(const sql of readFileSync(file+'.sql','utf8').split('--> statement-breakpoint'))await db.prepare(sql.trim()).run()
  const f=dedicated('evidence'),{owner,digest}=f.policy
  await db.batch([
    db.prepare('INSERT INTO personal_imports VALUES(?,?,?,NULL)').bind(owner,digest,'2026-01-01T00:00:00.000Z'),
    db.prepare('INSERT INTO personal_chunks VALUES(?,?,0,?)').bind(owner,digest,standard)
  ])
  await migrateLedger(db,owner)
  const {file,fresh,owner:_,...review}=f.reservation
  const save=(override={})=>recordWorkingImage({...f,db,review,...override})
  const count=async table=>(await db.prepare('SELECT count(*) AS n FROM '+table).first()).n
  let ids=0
  f.adapter.reserve=async()=>file+(++ids)
  assert.deepEqual(await save({context:{...f.context,ownerRecoveryVerified:false}}),{status:'unconfirmed'})
  assert.equal(ids,0)
  const read=f.adapter.metadata
  let interrupted=true
  f.adapter.metadata=async id=>{
    if(id.startsWith(file)&&interrupted)throw Error('simulated lost acknowledgment')
    return read(id)
  }
  assert.deepEqual(await save(),{status:'unconfirmed'})
  assert.equal(await count('unresolved_evidence'),1)
  assert.equal(await count('evidence_links'),0)
  interrupted=false
  const sibling=JSON.parse(standard).rows[1].id
  assert.deepEqual(await save({review:{...review,row:sibling}}),{status:'unconfirmed'})
  assert.deepEqual(await save(),{status:'linked'})
  assert.deepEqual(await save(),{status:'already linked'})
  assert.equal(ids,1)
  assert.equal(f.calls.filter(x=>x==='create').length,1)
  assert.equal(await count('evidence_proof'),1)
  assert.equal(await count('unresolved_evidence'),0)
  assert.equal(await count('active_ledger'),2)
  assert.equal((await db.prepare('SELECT row_id FROM evidence_links').first()).row_id,review.row)
  await db.prepare('UPDATE personal_imports SET rolled_back_at=? WHERE owner_hash=?').bind(new Date().toISOString(),owner).run()
  assert.deepEqual(await save(),{status:'unconfirmed'})
  assert.equal(await count('evidence_links'),1)
  console.log('PASS interruption, durable reservation, row mismatch, single verified link, no extra expense, retirement denial')
}finally{await mf.dispose()}
