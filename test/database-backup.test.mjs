import {test} from 'node:test'
import assert from 'node:assert/strict'
import {backupLimit,checkDatabase,exportDatabase,ownerLineage,restoreIsolated,sha256} from '../tools/database-backup.mjs'
import {statementPacket} from './synthetic-packet.mjs'

const owner='e'.repeat(64),encode=value=>new TextEncoder().encode(JSON.stringify(value))
const date=day=>'2026-02-0'+day+'T12:00:00.000Z'
async function fixture(){
  const packet=statementPacket(),snapshot=await sha256(encode(packet))
  const [first,second]=packet.rows
  const link={snapshot,row:second.id,hash:'b'.repeat(64),file:'F'.repeat(32),date:first.date,
    kind:'Receipt',extension:'png',linked:date(2)}
  const event={snapshot,row_id:first.id,version:1,request_id:'a'.repeat(32),category:'C003',status:'R09',
    reason:'review',decided_at:date(2)}
  return {format:'alfinance-d1-v1',lineage:await ownerLineage(owner),revision:6,captured:date(5),
    versions:[{digest:snapshot,imported:date(1),retired:date(4),packet}],links:[link],
    decisions:[event,{...event,version:2,request_id:'b'.repeat(32),category:first.category,
      status:first.status,reason:'undo',decided_at:date(3)}],
    proofs:[{snapshot,image_hash:link.hash,row_id:link.row}]}
}
async function validate(data){
  const bytes=encode(data)
  return checkDatabase(bytes,await sha256(bytes))
}

test('Historical review, evidence provenance and Tiger release distinction survive logical validation',async()=>{
  const record=await fixture()
  assert.notEqual(record.lineage,owner)
  assert.deepEqual(await validate(record),record)
  const manual=structuredClone(record)
  manual.proofs=[]
  manual.revision--
  assert.deepEqual(await validate(manual),manual)
})

test('Recomputed hashes cannot conceal inconsistent history, inserted fields or mismatched rows',async()=>{
  const record=await fixture(),first=record.versions[0].packet.rows[0]
  for(const mutate of [
    r=>r.owner=owner,
    r=>r.revision++,
    r=>r.versions[0].packet.rows[0].id='9'.repeat(64),
    r=>r.versions[0].retired=date(6),
    r=>r.versions[0].imported=date(3),
    r=>r.links[0].linked=date(5),
    r=>r.links[0].row='9'.repeat(64),
    r=>r.links[0].date='2026-02-29',
    r=>r.links[0].file='https://example.invalid/',
    r=>r.links[0].extension='svg',
    r=>r.proofs[0].row_id=first.id,
    r=>r.proofs[0].image_hash='c'.repeat(64),
    r=>r.decisions[1].version++,
    r=>r.decisions[1].request_id=r.decisions[0].request_id,
    r=>r.decisions[1].category='Dining',
    r=>r.decisions[1].status='R90',
    r=>r.decisions[0].category='unapproved',
    r=>r.decisions[0].reason='undo',
    r=>r.decisions[0].decided_at=date(4),
    r=>r.decisions[1].decided_at=date(5),
    r=>r.decisions[1].row_id=r.links[0].row,
    r=>r.decisions[1].memo='excluded',
  ]){
    const changed=structuredClone(record)
    mutate(changed)
    await assert.rejects(validate(changed),{code:'INVALID'})
  }
})

test('Bounded canonical decoding without diagnostics containing input fragments',async()=>{
  const bytes=encode(await fixture()),pin=await sha256(bytes)
  const malformed=new TextEncoder().encode('{"example":"forbidden-fragment"')
  const alternate=new Uint8Array([...bytes,32])
  for(const value of [malformed,alternate,new Uint8Array([255])]){
    await assert.rejects(checkDatabase(value,await sha256(value)),
      {code:'INVALID',message:'Invalid database snapshot'})
  }
  await assert.rejects(checkDatabase(bytes,'f'.repeat(64)),{code:'INVALID'})
  await assert.rejects(checkDatabase(new Uint8Array(backupLimit+1),pin),{code:'CAPACITY'})
  const broken=await fixture()
  broken.versions=Array(65).fill(broken.versions[0])
  await assert.rejects(validate(broken),{code:'CAPACITY'})
})

test('No database access until current independent approval, lineage and complete tombstones match',async()=>{
  const data=await fixture(),bytes=encode(data),pin=await sha256(bytes)
  const approval={hash:pin,lineage:data.lineage,revision:data.revision,captured:data.captured,
    retired:data.versions.map(v=>v.digest)}
  let accesses=0
  const scratch={prepare(){accesses++;throw Error('unexpected access')}}
  const request={scratch,owner,bytes,pin,approval}
  for(const change of [{hash:owner},{lineage:owner},{revision:approval.revision+1},
      {revision:approval.revision-1},{captured:date(6)},{retired:[]},{retired:[owner]},{retired:undefined}]){
    await assert.rejects(restoreIsolated({...request,approval:{...approval,...change}}),{code:'INVALID'})
  }
  await assert.rejects(restoreIsolated({...request,approval:undefined}),{code:'INVALID'})
  await assert.rejects(restoreIsolated({...request,owner:'f'.repeat(64)}),{code:'INVALID'})
  assert.equal(accesses,0)
})

test('Source read interruption is retryable without returning D1 exception details',async()=>{
  const db={prepare:()=>({bind(){}}),async batch(){throw Error('excluded diagnostic')}}
  await assert.rejects(exportDatabase(db,owner,date(5)),{code:'transient',message:'Database read unavailable'})
})
