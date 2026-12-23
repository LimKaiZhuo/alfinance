import test from 'node:test'
import assert from 'node:assert/strict'
import {checksum,standard} from './drive-fixture.mjs'
import {ownerLineage} from '../tools/database-backup.mjs'
import {assembleBackup,planRetention} from '../tools/drive-backup.mjs'

const owner=checksum('test-retention')
const encode=o=>new TextEncoder().encode(JSON.stringify(o))
test('retention protects daily and monthly points across gaps, latest, independent and disputed versions',()=>{
  const jobs=Array.from({length:395},(_,i)=>({owner_hash:owner,slot:'daily-'+i,revision:i+1,
    captured:new Date(Date.UTC(2026,0,1+i)).toISOString(),state:'verified'}))
  jobs.push({...jobs.at(-1),revision:396,slot:'newest'})
  jobs[1].state='superseded'
  jobs[2].state='paused'
  jobs[3].independent=true
  jobs[4].disputed=true
  jobs[5].hold=true
  for(const job of jobs.slice(-6,-1))job.state='pending'
  const {keep,review}=planRetention(jobs)
  assert.ok(keep.includes('newest'))
  assert.ok(keep.includes('daily-361')) // 30 distinct eligible days despite the gap
  assert.ok(keep.includes('daily-58')) // end of February, the 12th eligible month
  for(let i=1;i<=5;i++)assert.ok(keep.includes('daily-'+i))
  assert.ok(review.includes('daily-0')&&review.includes('daily-357'))
  assert.equal(keep.length+review.length,jobs.length)
  assert.deepEqual(planRetention([...jobs].reverse()),{keep,review})
  assert.throws(()=>planRetention([...jobs,{...jobs[0],slot:'other',owner_hash:checksum('other')}]))
  assert.throws(()=>planRetention([...jobs,jobs[0]]))
})

test('owner-side assembly checks independent pin before opening parts and rejects a mismatched cut',async()=>{
  const captured='2026-02-01T12:00:00.000Z',lineage=await ownerLineage(owner)
  const bytes=encode({format:'alfinance-d1-v1',lineage,revision:1,captured,
    versions:[{digest:checksum(standard),imported:captured,retired:null,packet:JSON.parse(standard)}],
    links:[],decisions:[],proofs:[]})
  const hash=checksum(bytes),size=bytes.length
  const info={format:'alfinance-parts-v1',lineage,revision:1,captured,hash,size,retired:[],
    parts:[{id:'archived-part',size,hash}]}
  const manifest=encode(info),pin=checksum(manifest)
  let reads=0
  const readPart=async()=>{reads++;return bytes}
  await assert.rejects(assembleBackup({manifest,pin:checksum('untrusted'),readPart}))
  assert.equal(reads,0)
  assert.deepEqual(await assembleBackup({manifest,pin,readPart}),{bytes,hash,revision:1})
  for(const change of [{lineage:checksum('other')},{revision:2},{captured:'2026-02-02T12:00:00.000Z'},
    {hash:checksum('substitute')},{retired:[{digest:hash,retired:captured}]},{extra:'field'}]){
    const altered=encode({...info,...change})
    await assert.rejects(assembleBackup({manifest:altered,pin:checksum(altered),readPart}))
  }
})
