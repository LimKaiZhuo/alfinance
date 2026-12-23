// Candidate for a private job host only. No public handler, browser session,
// credentials or arbitrary operation. Never deserialize policy/context from HTTP.
import {backupLimit,checkDatabase,exportDatabase,ownerLineage,sha256} from './database-backup.mjs'
import {inspect} from './dedicated-drive.mjs'
import {multipartLimit,ReconnectRequired} from './drive-v3.mjs'

const scope='https://www.googleapis.com/auth/drive.file'
const hex=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const validId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(x)
const distinct=ids=>ids.every(validId)&&new Set(ids).size===ids.length
const iso=x=>typeof x==='string'&&/^20\d\d-/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x
const later=(now,ms)=>new Date(Date.parse(now)+ms).toISOString()
const encode=x=>new TextEncoder().encode(JSON.stringify(x))
const retryable=['transient','throttled','unknown']
const manifestLimit=64*1024
class Fault extends Error {
  constructor(code){super('Backup unconfirmed');this.code=code}
}
function check(ok,code='corrupt'){if(!ok)throw new Fault(code)}
function classify(e){
  if(e instanceof Fault)return e.code
  if(e instanceof ReconnectRequired)return 'reconnect'
  if([...retryable,'conflict','quota','denied','missing'].includes(e?.code))return e.code
  if(e?.code==='CAPACITY')return 'capacity'
  if(e?.code==='INVALID')return 'corrupt'
  return 'failed'
}

async function bounded(input,size){
  if(input instanceof Uint8Array){
    check(input.length===size)
    return new Uint8Array(input)
  }
  check(typeof input?.getReader==='function')
  const reader=input.getReader(), bytes=new Uint8Array(size)
  let offset=0
  try{
    for(;;){
      const {done,value}=await reader.read().catch(()=>{throw new Fault('transient')})
      if(done)break
      check(value instanceof Uint8Array&&value.length>0&&offset+value.length<=size)
      bytes.set(value,offset)
      offset+=value.length
    }
    check(offset===size)
    return bytes
  }finally{
    await reader.cancel().catch(()=>{})
    reader.releaseLock()
  }
}

function indexFor(data,hash,size,parts){
  const retired=data.versions.filter(v=>v.retired!==null).map(({digest,retired})=>({digest,retired}))
  return {format:'alfinance-parts-v1',lineage:data.lineage,revision:data.revision,
    captured:data.captured,hash,size,retired,parts:parts.map(({id,size,hash})=>({id,size,hash}))}
}

async function assemble(manifest,pin,readPart){
  check(manifest instanceof Uint8Array&&manifest.length>0&&manifest.length<=manifestLimit&&hex(pin))
  const copy=new Uint8Array(manifest)
  check(await sha256(copy)===pin)
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(copy)
  const {parts,hash,size}=JSON.parse(raw)
  check(Number.isSafeInteger(size)&&size>0&&size<=backupLimit&&hex(hash)&&Array.isArray(parts)&&
    parts.length===Math.ceil(size/multipartLimit)&&distinct(parts.map(p=>p.id)))
  const bytes=new Uint8Array(size)
  for(const [i,p] of parts.entries()){
    const offset=i*multipartLimit
    check(p.size===Math.min(multipartLimit,size-offset)&&hex(p.hash))
    const part=await bounded(await readPart(p.id,i),p.size)
    check(await sha256(part)===p.hash)
    bytes.set(part,offset)
  }
  const data=await checkDatabase(bytes,hash)
  check(JSON.stringify(indexFor(data,hash,size,parts))===raw)
  return {bytes,hash,revision:data.revision}
}

// Offline primary-owner recovery only. Pin is independently retained. Map each
// original ID to a locally archived copy, never to the dedicated user's session.
// Reassembly proves integrity, not freshness or independent approval for restore.
export async function assembleBackup({manifest,pin,readPart}){
  try{return await assemble(manifest,pin,readPart)}
  catch{throw Error('Backup assembly failed')}
}

const currentRevision='(SELECT revision FROM owner_revision WHERE owner_hash=backup_journal.owner_hash)'
const active="state IN ('running','pending','paused')"
const latest="SELECT revision,captured FROM backup_journal WHERE owner_hash=? AND state='verified' ORDER BY revision DESC,captured DESC LIMIT 1"
const changed=r=>r.success===true&&r.meta?.changes===1

// One transactional claim. A stale or expired worker must still own the lease
// and match the live revision at every publication boundary. Pauses survive
// newer writes until the host explicitly confirms remediation.
async function claim(db,p,slot,now,resume){
  const token=crypto.randomUUID(),until=later(now,600000),owner=p.owner
  const q=(sql,...args)=>db.prepare(sql).bind(...args)
  const result=await db.batch([
    q(`UPDATE backup_journal SET state='superseded',lease=NULL,lease_until=NULL,retry_after=NULL
      WHERE owner_hash=? AND ${active} AND revision<${currentRevision} AND (state!='paused' OR ?=1)`,owner,resume),
    q(`UPDATE backup_journal SET state='paused',lease=NULL,lease_until=NULL,failure='unknown'
      WHERE owner_hash=? AND state='running' AND lease_until<=? AND attempts>=4`,owner,now),
    q(`UPDATE backup_journal SET state='running',lease=?,lease_until=?,retry_after=NULL,
      attempts=CASE WHEN state='paused' THEN 1 ELSE attempts+1 END,failure=NULL
      WHERE owner_hash=? AND folder=? AND revision=${currentRevision}
      AND ((state='pending' AND retry_after<=?) OR (state='running' AND lease_until<=?)
        OR (state='paused' AND ?=1))`,token,until,owner,p.backups,now,now,resume),
    q(`INSERT INTO backup_journal(owner_hash,slot,revision,captured,folder,state,lease,lease_until,attempts)
      SELECT owner_hash,?,revision,?,?,'running',?,?,1 FROM owner_revision r
      WHERE owner_hash=? AND NOT EXISTS (SELECT 1 FROM backup_journal b WHERE b.owner_hash=r.owner_hash
        AND b.state='verified' AND (b.revision>r.revision OR (b.revision=r.revision AND b.captured>=?)))
      ON CONFLICT DO NOTHING`,slot,now,p.backups,token,until,owner,now.slice(0,10)),
    q(`SELECT * FROM backup_journal WHERE owner_hash=? AND ${active}`,owner),
    q('SELECT revision FROM owner_revision WHERE owner_hash=?',owner),q(latest,owner)
  ])
  check(result.every(r=>r.success===true),'failed')
  const [job,source,last]=result.slice(-3).map(r=>r.results[0])
  if(!source)return {status:'empty'}
  check(!last||last.revision<=source.revision)
  if(!job)return {status:last?.revision===source.revision?'current':'superseded'}
  check(job.folder===p.backups,'denied')
  if(job.lease!==token)return {status:job.state==='paused'?job.failure:job.state==='pending'?'backoff':'busy'}
  return {job}
}

async function checkedMetadata(a,p,...args){
  try{return await inspect(a,p,...args)}
  catch(e){throw new Fault(classify(e)==='failed'?'denied':classify(e))}
}
async function destination(a,p){
  check(await a.principal()===p.delegate,'denied')
  const f=await checkedMetadata(a,p,p.backups,null,'writer')
  check(f.name==='Backups'&&f.mimeType==='application/vnd.google-apps.folder'&&
    f.capabilities?.canAddChildren===true&&f.capabilities.canShare===false&&f.writersCanShare===false,'denied')
}

const guard=`owner_hash=? AND slot=? AND lease=? AND state='running' AND revision=${currentRevision}`
const keys=j=>[j.owner_hash,j.slot,j.lease]
async function fenced(db,j,sql,...args){
  const result=await db.prepare(`UPDATE backup_journal SET ${sql} WHERE ${guard}`).bind(...args,...keys(j)).run()
  check(changed(result),'superseded')
}

async function reserve(db,a,p,j){
  const cut=await exportDatabase(db,p.owner,j.captured)
  check(cut.revision===j.revision,'superseded')
  const data=await checkDatabase(cut.bytes,cut.hash)
  check(data.captured===j.captured&&data.revision===j.revision&&data.lineage===await ownerLineage(p.owner))
  const size=cut.bytes.length
  check(j.checksum===null||(cut.hash===j.checksum&&size===j.size))
  await fenced(db,j,'checksum=?,size=?',cut.hash,size)
  const existing=await db.prepare('SELECT * FROM backup_objects WHERE owner_hash=? AND slot=? ORDER BY ordinal')
    .bind(p.owner,j.slot).all()
  const rows=existing.results,n=Math.ceil(size/multipartLimit)
  const fresh=j.manifest_id===null
  check(existing.success&&rows.length===(fresh?0:n+1))
  await destination(a,p)
  const objects=[]
  const prefix=j.captured.replace(/[:.]/g,'-')+'-D1-v1-'+cut.hash+'-'
  async function add(ordinal,bytes){
    const stored=rows[ordinal+1]
    const id=fresh?await a.reserve():stored.file_id
    const hash=await sha256(bytes)
    check(fresh||(stored.ordinal===ordinal&&stored.size===bytes.length&&stored.checksum===hash))
    const label=ordinal===-1?'manifest':'part'+String(ordinal).padStart(3,'0')
    const item={ordinal,id,bytes,hash,name:prefix+label+'.afdb',size:bytes.length,confirmed:stored?.confirmed===1}
    objects.push(item)
    return item
  }
  for(let i=0;i<n;i++)await add(i,cut.bytes.subarray(i*multipartLimit,(i+1)*multipartLimit))
  const manifest=await add(-1,encode(indexFor(data,cut.hash,size,objects)))
  check(distinct([p.backups,p.imports,p.evidence,...objects.map(o=>o.id)])&&manifest.size<=manifestLimit)
  if(fresh){
    // No create call is possible until the entire ID set is durable. A
    // conflicting ID aborts the transaction. Zero matched rows never insert.
    const saved=await db.batch([
      db.prepare(`UPDATE backup_journal SET manifest_id=?,manifest_hash=? WHERE ${guard} AND manifest_id IS NULL`)
        .bind(manifest.id,manifest.hash,...keys(j)),
      ...objects.map(o=>db.prepare(`INSERT INTO backup_objects(owner_hash,slot,ordinal,file_id,checksum,size)
        SELECT owner_hash,slot,?,?,?,? FROM backup_journal WHERE ${guard} AND manifest_id=?`)
        .bind(o.ordinal,o.id,o.hash,o.size,...keys(j),manifest.id))
    ])
    check(saved.every(changed),'superseded')
  }else check(j.manifest_id===manifest.id&&j.manifest_hash===manifest.hash)
  return {objects,manifest,fresh}
}

async function inspectObject(a,p,o){
  const f=await checkedMetadata(a,p,o.id,p.backups,'writer',true)
  check(f.writersCanShare===false&&f.capabilities?.canDownload===true,'denied')
  check(f.mimeType==='application/octet-stream'&&f.name===o.name&&f.size===String(o.size)&&f.sha256Checksum===o.hash)
  return f.version
}

async function transfer(db,a,p,j,o,fresh){
  // A replay always reconciles the same generated ID before any write.
  let version
  if(!fresh){
    try{version=await inspectObject(a,p,o)}
    catch(e){if(e.code!=='missing'||o.confirmed)throw e}
  }
  if(!version){
    await destination(a,p)
    await fenced(db,j,'lease=lease')
    let uncertain
    try{await a.createBackup({id:o.id,name:o.name,parents:[p.backups]},o.bytes)}
    catch(e){
      uncertain=classify(e)
      if(![...retryable,'conflict','failed'].includes(uncertain))throw e
    }
    try{version=await inspectObject(a,p,o)}
    catch(e){
      if(e.code==='missing')throw new Fault(!uncertain||uncertain==='failed'?'unknown':uncertain)
      throw e
    }
  }
  const bytes=await bounded(await a.open(o.id),o.size)
  check(await sha256(bytes)===o.hash&&await inspectObject(a,p,o)===version)
  const saved=await db.prepare(`UPDATE backup_objects SET confirmed=1 WHERE owner_hash=? AND slot=? AND ordinal=?
    AND file_id=? AND EXISTS(SELECT 1 FROM backup_journal WHERE ${guard})`)
    .bind(p.owner,j.slot,o.ordinal,o.id,...keys(j)).run()
  check(changed(saved),'superseded')
  return {bytes,version}
}

async function finishFailure(db,j,code,now){
  const retry=retryable.includes(code)&&j.attempts<4
  const after=retry?later(now,60000*2**(j.attempts-1)):null
  // Recheck here too. Export may have failed because a concurrent write
  // postdates the original capture. Such failures must not pause a newer cut.
  const result=await db.prepare(`UPDATE backup_journal SET lease=NULL,lease_until=NULL,
    state=CASE WHEN revision<${currentRevision} THEN 'superseded' ELSE ? END,
    retry_after=CASE WHEN revision<${currentRevision} THEN NULL ELSE ? END,failure=?
    WHERE owner_hash=? AND slot=? AND lease=? RETURNING state`)
    .bind(retry?'pending':'paused',after,code==='superseded'?'failed':code,...keys(j)).first()
  if(!result){
    // A D1 response may be lost after commit. Never rewrite a completed slot.
    const row=await db.prepare('SELECT state FROM backup_journal WHERE owner_hash=? AND slot=?')
      .bind(j.owner_hash,j.slot).first()
    return row?.state==='verified'?'current':row?.state==='superseded'?'superseded':'busy'
  }
  if(result.state==='superseded')return 'superseded'
  return code==='superseded'?'failed':code
}

export async function runBackup({db,adapter:a,policy:p,context:c,slot,now=new Date().toISOString()}){
  let job
  try{
    check(c?.trustedScheduledJob===true&&c.offlineApproved===true&&c.ownerAclVerified===true&&
      hex(p?.owner)&&p.owner===c.owner&&distinct([p.primary,p.delegate])&&
      distinct([p.imports,p.evidence,p.backups])&&Array.isArray(c.scopes)&&
      c.scopes.length===1&&c.scopes[0]===scope&&typeof slot==='string'&&/^[A-Za-z0-9:_-]{1,80}$/.test(slot)&&iso(now),'denied')
    const claimed=await claim(db,p,slot,now,c.resumePaused===true?1:0)
    if(!claimed.job)return claimed
    job=claimed.job
    const {objects,manifest,fresh}=await reserve(db,a,p,job)
    const readback=new Map()
    for(const o of objects)readback.set(o.id,await transfer(db,a,p,job,o,fresh))
    const verified=await assemble(readback.get(manifest.id).bytes,manifest.hash,id=>readback.get(id).bytes)
    check(verified.revision===job.revision)
    for(const o of objects)check(await inspectObject(a,p,o)===readback.get(o.id).version)
    await destination(a,p)
    await fenced(db,job,"state='verified',lease=NULL,lease_until=NULL,failure=NULL")
    return {status:'verified'}
  }catch(e){
    const code=classify(e)
    if(!job)return {status:code}
    try{return {status:await finishFailure(db,job,code,now)}}
    catch{return {status:'failed'}} // Lost D1 response. Leave lease for reconciliation.
  }
}

export async function backupHealth(db,owner,now=new Date().toISOString()){
  check(hex(owner)&&iso(now),'denied')
  const [source,verified,activeJob]=await db.batch([
    db.prepare('SELECT revision FROM owner_revision WHERE owner_hash=?').bind(owner),
    db.prepare(latest).bind(owner),
    db.prepare(`SELECT state,captured,failure FROM backup_journal WHERE owner_hash=? AND ${active}`).bind(owner)
  ])
  check([source,verified,activeJob].every(r=>r.success),'failed')
  const current=source.results[0],last=verified.results[0],job=activeJob.results[0]
  const pending=!!current&&(!last||last.revision<current.revision)
  const stale=!!current&&(!last||later(last.captured,86400000)<=now)
  const regressed=!!last&&(!current||current.revision<last.revision)
  return {status:regressed?'corrupt':job?.state??(pending?'pending':current?'current':'empty'),
    warning:regressed||job?.state==='paused'||stale,lastVerified:last?.captured??null,
    oldestPending:job?.captured??null,failure:job?.failure??null}
}

// Advisory only. Supply one owner's complete working journal and any holds.
// Preserve distinct daily/monthly points even when the schedule has gaps.
export function planRetention(jobs){
  check(Array.isArray(jobs)&&jobs.every(j=>hex(j.owner_hash)&&j.owner_hash===jobs[0].owner_hash&&
    Number.isSafeInteger(j.revision)&&j.revision>0&&iso(j.captured))&&
    new Set(jobs.map(j=>j.slot)).size===jobs.length)
  const keep=[],review=[],days=new Set(),months=new Set()
  const sorted=[...jobs].sort((a,b)=>b.revision-a.revision||b.captured.localeCompare(a.captured))
  for(const j of sorted){
    if(j.state!=='verified'||j.independent||j.disputed||j.hold){keep.push(j.slot);continue}
    const day=j.captured.slice(0,10),month=day.slice(0,7)
    const retain=(days.size<30&&!days.has(day))||(months.size<12&&!months.has(month))
    if(retain)keep.push(j.slot)
    else review.push(j.slot)
    days.add(day)
    months.add(month)
  }
  return {keep,review}
}
