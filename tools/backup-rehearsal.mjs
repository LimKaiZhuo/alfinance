// Disposable local D1 bindings and simulated synthetic Google objects only.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Miniflare} from 'miniflare'
import {dedicated} from '../test/dedicated-fixture.mjs'
import {checksum,standard} from '../test/drive-fixture.mjs'
import {statementPacket} from '../test/synthetic-packet.mjs'
import {exportDatabase,restoreIsolated,ownerLineage} from './database-backup.mjs'
import {assembleBackup,backupHealth,runBackup} from './drive-backup.mjs'
import {multipartLimit,ReconnectRequired} from './drive-v3.mjs'

const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response(null,{status:403})}}',
  compatibilityDate:'2025-10-01',d1Databases:['DB','SCRATCH'],outboundService:()=>new Response(null,{status:403})})
const time='2026-02-01T12:00:00.000Z'
const when=minutes=>new Date(Date.parse(time)+minutes*60000).toISOString()
const fail=code=>{throw Object.assign(Error('simulated provider detail'),{code})}
async function initialize(name){
  const db=await mf.getD1Database(name)
  for(const file of ['drizzle/0000_pilot','drizzle/0001_personal','drizzle/0002_evidence','tools/ledger','tools/backup-journal'])
    for(const sql of readFileSync(file+'.sql','utf8').split('--> statement-breakpoint'))
      await db.prepare(sql.trim()).run()
  return db
}
async function insert(db,owner,raw=standard,day=1,retired=false){
  const imported='2026-01-'+String(day).padStart(2,'0')+'T00:00:00.000Z'
  const digest=checksum(raw)
  const ops=[db.prepare('INSERT INTO personal_imports VALUES(?,?,?,?)')
    .bind(owner,digest,imported,retired?imported.replace('00:00:00','01:00:00'):null)]
  for(let i=0;i<raw.length;i+=64000)ops.push(db.prepare('INSERT INTO personal_chunks VALUES(?,?,?,?)')
    .bind(owner,digest,i/64000,raw.slice(i,i+64000)))
  await db.batch(ops)
}
async function retire(db,owner,at='2026-02-01T11:59:00.000Z'){
  await db.prepare('UPDATE personal_imports SET rolled_back_at=? WHERE owner_hash=? AND rolled_back_at IS NULL')
    .bind(at,owner).run()
}
function largePacket(count){
  const packet=statementPacket(),a=packet.accounts[0]
  packet.rows=Array.from({length:count},(_,i)=>({...packet.rows[0],id:i.toString(16).padStart(64,'0')}))
  a.categories=[{...a.categories[0],count,net:-count}]
  Object.assign(a,{count,debits:count,closing:a.opening-count})
  return JSON.stringify(packet)
}
let sequence=0
function host(db,tag){
  const {context,policy,files,adapter:provider}=dedicated()
  files.backups={...structuredClone(files.evidence),id:'backups',name:'Backups'}
  const owner=checksum('job-'+tag)
  const p={...policy,owner,backups:'backups'}
  const c={owner,scopes:context.scopes,trustedScheduledJob:true,offlineApproved:true,ownerAclVerified:true}
  const store=new Map(),created=[],reserved=[],hooks={}
  const adapter={
    principal:provider.principal,
    async metadata(id){if(!files[id])fail('missing');return provider.metadata(id)},
    async reserve(){
      const id='generated-test-backup-'+(++sequence)
      reserved.push(id)
      return id
    },
    async createBackup(meta,data){
      assert.deepEqual(meta.parents,['backups'])
      assert.match(meta.name,/^20\d\d-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-D1-v1-[0-9a-f]{64}-(part[0-9]{3}|manifest)\.afdb$/)
      assert.ok(data.length<=multipartLimit)
      const job=await db.prepare(`SELECT j.manifest_id,j.size,
        (SELECT count(*) FROM backup_objects b WHERE b.owner_hash=j.owner_hash AND b.slot=j.slot) AS n
        FROM backup_journal j JOIN backup_objects o USING(owner_hash,slot)
        WHERE j.owner_hash=? AND o.file_id=?`).bind(owner,meta.id).first()
      assert.ok(job.manifest_id&&job.n===Math.ceil(job.size/multipartLimit)+1)
      if(hooks.before)await hooks.before(meta)
      if(store.has(meta.id))fail('conflict')
      await provider.create({...meta,mimeType:'application/octet-stream'},data)
      store.set(meta.id,new Uint8Array(data))
      files[meta.id].capabilities.canDownload=true
      created.push(meta)
      if(hooks.after)await hooks.after(meta)
    },
    async open(id){
      await provider.metadata(id)
      const bytes=store.get(id)
      return new Response(hooks.read?hooks.read(bytes,id):bytes).body
    }
  }
  const run=async(slot='event-1',minutes=0,extra={})=>
    (await runBackup({db,adapter,policy:p,context:c,slot,now:when(minutes),...extra})).status
  const journal=slot=>db.prepare('SELECT * FROM backup_journal WHERE owner_hash=? AND slot=?').bind(owner,slot).first()
  return {owner,adapter,policy:p,context:c,files,created,reserved,store,hooks,run,journal}
}
try{
  const db=await initialize('DB'),scratch=await initialize('SCRATCH')
  const a=host(db,'concurrent')
  assert.equal(await a.run(),'empty')
  await insert(db,a.owner)
  assert.equal(await a.run('bad-scope',0,{context:{...a.context,scopes:['broad']}}),'denied')
  assert.equal(await a.run('user-1',0,{context:{...a.context,trustedScheduledJob:false}}),'denied')
  assert.equal(await a.run('user-2',0,{context:{...a.context,owner:checksum('other')}}),'denied')
  assert.equal(await a.run('user-3',0,{context:{...a.context,offlineApproved:false}}),'denied')
  assert.equal(await a.run('user-4',0,{policy:{...a.policy,backups:'evidence'}}),'denied')
  assert.equal(a.reserved.length,0)
  // Force another trigger while the first one holds the claim, followed by
  // a lost creation response and replay of the exact delivery.
  let concurrent
  a.hooks.after=async()=>{
    delete a.hooks.after
    concurrent=await a.run('day-2026-02-01')
    fail('unknown')
  }
  assert.equal(await a.run(),'verified')
  assert.equal(concurrent,'busy')
  assert.equal(await a.run(),'current')
  assert.equal(await a.run('day-2026-02-01'),'current')
  assert.equal(a.created.length,2)
  assert.equal(a.reserved.length,2)
  assert.equal((await backupHealth(db,a.owner,time)).warning,false)
  assert.equal((await backupHealth(db,a.owner,when(1440))).warning,true)
  const daily=await Promise.all([a.run('day-2026-02-02',1440),a.run('day-2026-02-02',1440)])
  assert.equal(daily.filter(x=>x==='verified').length,1)
  assert.ok(daily.includes('busy')||daily.includes('current'))
  assert.equal(a.created.length,4)
  const j=await a.journal('event-1')
  const source=await exportDatabase(db,a.owner,time)
  const archive=structuredClone(a.store)
  const manifest=archive.get(j.manifest_id)
  const pin=checksum(manifest)
  assert.equal(j.manifest_hash,pin)
  // Independent local bytes survive loss of every working object and grant.
  a.files.backups.permissions=[]
  a.store.clear()
  const recovered=await assembleBackup({manifest,pin,readPart:id=>archive.get(id)})
  assert.equal(recovered.hash,source.hash)
  assert.deepEqual(await restoreIsolated({scratch,owner:a.owner,bytes:recovered.bytes,pin:source.hash,
    approval:{lineage:await ownerLineage(a.owner),revision:1,captured:time,hash:source.hash,retired:[]}}),{status:'verified'})

  const b=host(db,'acl')
  await insert(db,b.owner)
  b.files.backups.writersCanShare=true
  assert.equal(await b.run(),'denied')
  assert.equal(b.reserved.length,0)
  b.files.backups.writersCanShare=false
  assert.equal(await b.run('next'),'denied')
  b.context.resumePaused=true
  b.adapter.principal=async()=>'primary'
  assert.equal(await b.run(),'denied')
  b.adapter.principal=async()=>'dedicated'
  b.hooks.after=({id})=>b.files[id].permissions.push({id:'third',type:'user',role:'reader'})
  assert.equal(await b.run(),'denied')
  assert.equal(b.created.length,1)
  assert.equal((await b.journal('event-1')).state,'paused')
  assert.equal((await backupHealth(db,b.owner,time)).warning,true)

  const c=host(db,'retry')
  await insert(db,c.owner)
  c.hooks.before=()=>fail('quota')
  assert.equal(await c.run(),'quota')
  assert.equal(await c.run('again',100),'quota')
  c.context.resumePaused=true
  c.hooks.before=()=>{throw new ReconnectRequired()}
  assert.equal(await c.run('again',101),'reconnect')
  delete c.hooks.before
  c.hooks.read=()=>fail('transient')
  assert.equal(await c.run('again',102),'transient')
  delete c.context.resumePaused
  assert.equal(await c.run('retry',102),'backoff')
  delete c.hooks.read
  assert.equal(await c.run('retry',103),'verified')
  assert.equal(c.reserved.length,2)
  assert.equal(c.created.length,2)
  assert.equal((await c.journal('event-1')).captured,time)

  const outage=host(db,'bounded')
  await insert(db,outage.owner)
  outage.hooks.before=()=>fail('throttled')
  for(const minute of [0,1,3,7]){
    assert.equal(await outage.run('same-delivery',minute),'throttled')
    if(minute!==7)assert.equal(await outage.run('early',minute),'backoff')
  }
  const exhausted=await outage.journal('same-delivery')
  assert.equal(exhausted.state,'paused')
  assert.equal(exhausted.attempts,4)
  delete outage.hooks.before
  assert.equal(await outage.run('another-slot',1440),'throttled')
  assert.equal(outage.created.length,0)
  assert.equal(outage.reserved.length,2)

  const lost=host(db,'expired-lease')
  await insert(db,lost.owner)
  lost.hooks.after=async()=>{
    delete lost.hooks.after
    concurrent=await lost.run('same-delivery',11)
  }
  assert.equal(await lost.run('same-delivery'),'current')
  assert.equal(concurrent,'verified')
  assert.equal(lost.reserved.length,2)
  assert.equal(lost.created.length,2)

  const d=host(db,'tamper')
  await insert(db,d.owner)
  d.hooks.read=data=>new Uint8Array([...data,0])
  assert.equal(await d.run(),'corrupt')
  assert.equal(d.created.length,1)
  d.context.resumePaused=true
  d.hooks.read=data=>{const copy=data.slice();copy[0]^=1;return copy}
  assert.equal(await d.run(),'corrupt')
  assert.equal(d.created.length,1)
  delete d.hooks.read
  d.files[d.created[0].id].parents=['outside']
  assert.equal(await d.run(),'denied')
  assert.equal((await d.journal('event-1')).state,'paused')

  const e=host(db,'superseded')
  await insert(db,e.owner)
  e.hooks.after=async()=>{
    delete e.hooks.after
    await retire(db,e.owner)
    concurrent=await e.run('event-2',1)
  }
  assert.equal(await e.run(),'superseded')
  assert.equal(concurrent,'verified')
  assert.equal((await e.journal('event-1')).state,'superseded')
  assert.equal((await e.journal('event-2')).revision,2)
  assert.equal((await e.journal('event-2')).state,'verified')
  assert.equal(e.created.filter(m=>m.name.endsWith('-manifest.afdb')).length,1)
  assert.equal((await backupHealth(db,e.owner,when(1))).status,'current')
  assert.equal(await e.run(),'current')
  const f=host(db,'interrupted')
  await insert(db,f.owner)
  f.hooks.read=()=>fail('throttled')
  assert.equal(await f.run(),'throttled')
  await retire(db,f.owner)
  delete f.hooks.read
  assert.equal((await backupHealth(db,f.owner,time)).status,'pending')
  assert.equal(await f.run('event-2',1),'verified')
  assert.equal((await f.journal('event-1')).state,'superseded')
  assert.equal((await f.journal('event-2')).revision,2)
  const retired=JSON.parse(new TextDecoder().decode(f.store.get((await f.journal('event-2')).manifest_id)))
  assert.deepEqual(retired.retired,[{digest:checksum(standard),retired:'2026-02-01T11:59:00.000Z'}])

  const g=host(db,'segmented')
  for(let i=0;i<3;i++)await insert(db,g.owner,largePacket(10000+i),i+1,i!==2)
  const full=await exportDatabase(db,g.owner,time)
  assert.ok(full.bytes.length>multipartLimit)
  g.hooks.before=meta=>{if(meta.name.endsWith('-manifest.afdb'))fail('transient')}
  assert.equal(await g.run(),'transient')
  assert.equal(g.created.length,2)
  assert.equal(g.reserved.length,3)
  delete g.hooks.before
  assert.equal(await g.run('event-retry',1),'verified')
  assert.equal(g.created.length,3)
  assert.equal(g.reserved.length,3)
  assert.ok(g.created.at(-1).name.endsWith('-manifest.afdb'))
  assert.equal(g.store.get(g.created[0].id).length,multipartLimit)
  const head=await g.journal('event-1')
  const local={manifest:g.store.get(head.manifest_id),pin:head.manifest_hash,
    readPart:id=>new Response(g.store.get(id)).body}
  assert.equal((await assembleBackup(local)).hash,full.hash)
  await assert.rejects(assembleBackup({...local,readPart:()=>g.store.get(g.created[1].id)}),/assembly failed/)
  await assert.rejects(assembleBackup({...local,pin:checksum('different')}),/assembly failed/)
  const edited=JSON.parse(new TextDecoder().decode(local.manifest))
  edited.retired=[]
  const bad=new TextEncoder().encode(JSON.stringify(edited))
  await assert.rejects(assembleBackup({...local,manifest:bad,pin:checksum(bad)}),/assembly failed/)
  await retire(db,g.owner,'2026-01-03T01:00:00.000Z')
  for(let day=4;day<=6;day++)await insert(db,g.owner,largePacket(10000+day),day,day!==6)
  assert.equal(await g.run('overflow',2),'capacity')
  assert.equal(g.created.length,3)
  assert.equal((await g.journal('event-1')).state,'verified')
  console.log('PASS isolated backup: concurrent claims, ACL, quota, reconnect, retry, corruption, stale revision, retirement, multipart readback, independent local assembly and isolated restore')
}finally{await mf.dispose()}
