// Cross-boundary rehearsal with only generated fixtures. No external requests.
// Production code handles the original import and undo. All candidate D1
// upgrades and exports are staged against ephemeral local bindings only.
import {Miniflare} from 'miniflare'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {checksum,standard} from '../test/drive-fixture.mjs'
import {dedicated} from '../test/dedicated-fixture.mjs'
import {decide,migrateLedger} from './ledger.mjs'
import {manualExport} from './manual-export.mjs'
import {ownerLineage,restoreIsolated,checkDatabase} from './database-backup.mjs'
import {runBackup,assembleBackup} from './drive-backup.mjs'
import {checkOwnerArchive} from './owner-archive.mjs'

const base='https://example.invalid',email='owner@example.invalid',user='synthetic-owner'
const owner=checksum('pilot-v1/'+user),digest=checksum(standard)
const bindings={PILOT_OWNER:email,PILOT_OWNER_ID_HASH:owner,APPROVED_SNAPSHOT_SHA256:digest,EVIDENCE_MODE:'manual'}
const mf=new Miniflare({modules:true,script:readFileSync('dist/server/index.js','utf8'),
  compatibilityDate:'2025-10-01',d1Databases:['DB','RESTORE'],bindings,
  outboundService:()=>new Response(null,{status:403})})
const headers={'oai-authenticated-user-id':user,'oai-authenticated-user-email':email}
const send=(action,body)=>mf.dispatchFetch(base+'/api/personal/'+action,{method:'POST',body,
  headers:{...headers,'content-type':'application/json','sec-fetch-site':'same-origin',origin:base,
    'x-snapshot-digest':digest}})
const install=async(db,paths)=>{
  for(const path of paths)for(const sql of readFileSync(path+'.sql','utf8').split('--> statement-breakpoint'))
    if(sql.trim())await db.prepare(sql.trim()).run()
}
const baseline=['drizzle/0000_pilot','drizzle/0001_personal','drizzle/0002_evidence']
const upgrade=['tools/ledger','tools/backup-journal']
function ownerCopy(primary,working,archive,bytes,mimeType){
  const meta=(id,parent)=>({id,parents:[parent],ownedByMe:true,shared:false,trashed:false,
    permissions:[{type:'user',role:'owner',id:primary}],owners:[{permissionId:primary}],
    mimeType:'application/vnd.google-apps.folder'})
  return {pin:{owner:primary,working,archive,root:'my-drive',chain:['private-copies']},
    folders:[meta('private-copies','my-drive')],bytes:bytes.slice(),file:{
      ...meta(archive,'private-copies'),size:String(bytes.length),sha256Checksum:checksum(bytes),mimeType}}
}
try{
  const db=await mf.getD1Database('DB'),scratch=await mf.getD1Database('RESTORE')
  await install(db,baseline)
  const root=await mf.dispatchFetch(base+'/',{headers})
  assert.match(await root.text(),/personal\.js/)
  assert.equal((await send('import',standard)).status,200)
  assert.equal((await (await send('import',standard)).json()).duplicate,true)
  const f=dedicated('evidence'),r=f.reservation
  const link={snapshot:digest,row:r.row,hash:r.hash,file:r.file,date:r.date,kind:r.kind,extension:r.extension}
  assert.equal((await send('evidence',JSON.stringify(link))).status,200)
  await install(db,upgrade)
  await install(scratch,[...baseline,...upgrade])
  await migrateLedger(db,owner)
  // The revision trigger is already attached. An insertion must report a
  // first write, then a retry must report a duplicate.
  const second={...link,file:'second-generated-file-id',hash:checksum('second image'),row:JSON.parse(standard).rows[1].id}
  const testLink=async()=>await (await send('evidence',JSON.stringify(second))).json()
  assert.deepEqual(await testLink(),{duplicate:false})
  assert.deepEqual(await testLink(),{duplicate:true})
  assert.equal((await db.prepare('SELECT count(*) AS n FROM evidence_proof').first()).n,0)
  const edit={snapshot:digest,row_id:r.row,version:1,request_id:'f'.repeat(32),
    category:'Dining',status:'R03',reason:'correction',decided_at:new Date().toISOString()}
  await decide(db,owner,edit)
  const view=async d=>(await d.prepare('SELECT row_id,effective_category,effective_status FROM active_ledger WHERE owner_hash=? ORDER BY row_id').bind(owner).all()).results
  const before=await view(db)
  assert.equal(before.length,2)
  assert.equal(before.find(x=>x.row_id===r.row).effective_category,'Dining')
  assert.equal(before.find(x=>x.row_id!==r.row).effective_category,'Unclassified')
  const download=(extra={},method='POST')=>manualExport(new Request(base+'/api/personal/archive',{method,
    headers:{...headers,'X-Archive-Confirm':'download',origin:base,'sec-fetch-site':'same-origin',...extra}}),{...bindings,DB:db})
  for(const change of [{'oai-authenticated-user-id':''},{'oai-authenticated-user-id':'other'},
    {'oai-authenticated-user-email':'other@example.invalid'},{origin:'https://other.invalid'},
    {'sec-fetch-site':'cross-site'},{'X-Archive-Confirm':''}]){
    const res=await download(change)
    assert.equal(res.status,403)
    assert.equal(await res.text(),'')
  }
  assert.equal((await download({},'GET')).status,403)
  const manual=await download()
  assert.equal(manual.status,200)
  const exported=await checkDatabase(new Uint8Array(await manual.arrayBuffer()),manual.headers.get('x-archive-sha256'))
  assert.equal(exported.links.length,2)
  assert.equal(exported.decisions.length,1)
  const {files,adapter,context}=f
  const policy={...f.policy,owner,backups:'backups'}
  files.backups={...structuredClone(files.evidence),id:'backups',name:'Backups'}
  const media=new Map()
  let reserved=0
  adapter.reserve=async()=>'synthetic-archive-file-'+(++reserved)
  adapter.createBackup=async(meta,data)=>{
    assert.deepEqual(meta.parents,['backups'])
    await adapter.create({...meta,mimeType:'application/octet-stream'},data)
    files[meta.id].capabilities.canDownload=true
    media.set(meta.id,new Uint8Array(data))
  }
  adapter.open=async id=>{
    if(!media.has(id))throw Error()
    return new Response(media.get(id)).body
  }
  const now=new Date().toISOString()
  const job={db,policy,adapter,now,context:{owner,ownerAclVerified:true,trustedScheduledJob:true,
    offlineApproved:true,scopes:context.scopes},slot:'event-1'}
  const result=await runBackup(job)
  assert.equal(result.status,'verified')
  const manifest=await db.prepare("SELECT manifest_id,manifest_hash FROM backup_journal WHERE owner_hash=? AND state='verified'").bind(owner).first()
  // Simulate primary-side custody and comparison to separately approved controls.
  const local=structuredClone(media)
  const archivePin=checksum(local.get(manifest.manifest_id))
  assert.equal(archivePin,manifest.manifest_hash)
  const assembled=await assembleBackup({manifest:local.get(manifest.manifest_id),pin:archivePin,readPart:async id=>local.get(id)})
  const approval={lineage:await ownerLineage(owner),revision:exported.revision,captured:now,retired:[],
    hash:checksum(JSON.stringify({...exported,captured:now}))}
  assert.equal(approval.hash,assembled.hash)
  const archive=ownerCopy(policy.primary,manifest.manifest_id,'primary-database',assembled.bytes,'application/octet-stream')
  const receipt=ownerCopy(policy.primary,link.file,'primary-receipt',f.bytes,'image/png')
  receipt.pin.link=link
  const receipt2=ownerCopy(policy.primary,second.file,'primary-receipt-two',new TextEncoder().encode('second image'),'image/png')
  receipt2.pin.link=second
  media.clear()
  files.backups.permissions.splice(1)
  await assert.rejects(adapter.metadata('backups'))
  const check=receipts=>checkOwnerArchive({owner,primary:policy.primary,approval,archive,receipts})
  assert.equal((await check([])).status,'unverified')
  assert.equal((await check([receipt])).status,'unverified')
  assert.equal((await check([receipt,receipt2])).status,'verified')
  const args={scratch,owner,bytes:archive.bytes,pin:approval.hash,approval}
  await restoreIsolated(args)
  assert.deepEqual(await view(scratch),before)
  assert.equal((await send('undo')).status,200)
  assert.equal((await view(db)).length,0)
  assert.equal((await send('undo')).status,409)
  assert.equal((await checkOwnerArchive({owner,primary:policy.primary,approval:{...approval,
    revision:approval.revision+1,retired:[digest]},archive,receipts:[receipt,receipt2]})).status,'unverified')
  console.log('PASS original bookmark, upgrade, isolated decision, manual auth, scheduled backup, independent recovery, tombstone safety')
}finally{await mf.dispose()}
