// Offline candidate only. No public route, complete SQL dump or storage credentials.
// This file describes ledger state. Image custody and grant verification are separate.
import {inspectPacket,maxPacket} from '../src/snapshot.mjs'
import {migrateLedger,validateDecision} from './ledger.mjs'

export const backupLimit=8*1024*1024 // logical cut, independent of smaller Drive parts
const maxVersions=64,maxLinks=5000,maxDecisions=20000,partSize=64000
const maxParts=Math.ceil(backupLimit/partSize)+maxVersions
const encode=s=>new TextEncoder().encode(s)
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const iso=s=>typeof s==='string'&&/^20\d\d-/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString()===s
const format='alfinance-d1-v1'
class BackupError extends Error {
  constructor(code='INVALID'){
    super(code==='EMPTY'?'No database history':code==='CAPACITY'?
      'Database snapshot exceeds capacity':code==='transient'?'Database read unavailable':'Invalid database snapshot')
    this.code=code
  }
}
// D1 exceptions and JSON parser diagnostics can include source fragments.
async function guarded(action){
  try{return await action()}catch(e){throw e instanceof BackupError?e:new BackupError()}
}
function check(ok){if(!ok)throw new BackupError()}
function capacity(ok){if(!ok)throw new BackupError('CAPACITY')}
function exact(o,keys){
  check(o&&typeof o==='object'&&!Array.isArray(o))
  const fields=Object.keys(o)
  check(fields.length===keys.length&&keys.every((k,i)=>fields[i]===k))
}
export const sha256=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('')

// A domain-separated, pseudonymous lineage, not the platform ID or an auth token.
export async function ownerLineage(owner){
  check(hex(owner))
  return sha256(encode(format+'/lineage/'+owner))
}

const versionKeys=['digest','imported','retired','packet']
const linkKeys=['snapshot','row','hash','file','date','kind','extension','linked']
const decisionKeys=['snapshot','row_id','version','request_id','category','status','reason','decided_at']
const proofKeys=['snapshot','image_hash','row_id']
function during(v,t){
  return iso(t)&&t>=v.imported&&(v.retired===null||t<=v.retired)
}
async function validate(data){
  exact(data,['format','lineage','revision','captured','versions','links','decisions','proofs'])
  const {lineage,revision,captured,versions,links,decisions,proofs}=data
  check(data.format===format&&hex(lineage)&&Number.isSafeInteger(revision)&&revision>0&&iso(captured))
  check([versions,links,decisions,proofs].every(Array.isArray)&&versions.length>0)
  capacity(versions.length<=maxVersions&&links.length<=maxLinks&&decisions.length<=maxDecisions&&proofs.length<=maxLinks)
  const sources=new Map(),images=new Map(),files=new Set(),requests=new Set()
  let previous='',retired=0
  for(const v of versions){
    exact(v,versionKeys)
    check(hex(v.digest)&&!sources.has(v.digest)&&iso(v.imported)&&v.imported<=captured)
    check(previous<v.imported+v.digest)
    previous=v.imported+v.digest
    if(v.retired!==null){
      check(iso(v.retired)&&v.retired>=v.imported&&v.retired<=captured)
      retired++
    }
    const bytes=encode(inspectPacket(v.packet))
    check(bytes.length<=maxPacket&&await sha256(bytes)===v.digest)
    sources.set(v.digest,{...v,rows:new Map(v.packet.rows.map(r=>[r.id,r]))})
  }
  // Same-millisecond events can tie. Check lifecycle order independently of digest order.
  const chronology=versions.slice().sort((a,b)=>a.imported<b.imported?-1:a.imported>b.imported?1:
    (a.retired??'~')<(b.retired??'~')?-1:(a.retired??'~')>(b.retired??'~')?1:0)
  for(let i=1;i<chronology.length;i++){
    const end=chronology[i-1].retired
    check(end!==null&&end<=chronology[i].imported)
  }
  check(revision===versions.length+retired+links.length+decisions.length+proofs.length)
  previous=''
  for(const l of links){
    exact(l,linkKeys)
    const source=sources.get(l.snapshot)
    check(source?.rows.has(l.row)&&hex(l.hash)&&typeof l.file==='string'&&
      /^(?=.*[a-zA-Z])[a-zA-Z0-9_-]{20,100}$/.test(l.file)&&typeof l.date==='string'&&
      /^20\d\d-\d\d-\d\d$/.test(l.date)&&iso(l.date+'T00:00:00.000Z')&&
      ['Receipt','Statement'].includes(l.kind)&&['png','jpg'].includes(l.extension)&&
      during(source,l.linked)&&l.linked<=captured)
    const image=l.snapshot+'/'+l.hash,file=l.snapshot+'/'+l.file
    check(previous<image&&!files.has(file))
    previous=image
    images.set(image,l.row)
    files.add(file)
  }
  previous=''
  for(const proof of proofs){
    exact(proof,proofKeys)
    check([proof.snapshot,proof.image_hash,proof.row_id].every(hex))
    const image=proof.snapshot+'/'+proof.image_hash
    check(previous<image&&images.get(image)===proof.row_id)
    previous=image
  }
  previous=''
  let prior,before
  for(const event of decisions){
    exact(event,decisionKeys)
    check(validateDecision(event)===true)
    const source=sources.get(event.snapshot),row=source?.rows.get(event.row_id)
    check(row&&during(source,event.decided_at)&&event.decided_at<=captured&&!requests.has(event.request_id))
    requests.add(event.request_id)
    const key=event.snapshot+'/'+event.row_id
    if(key!==previous){
      check(previous<key)
      previous=key
      prior={...row,version:0,decided_at:source.imported}
      before=null
    }
    check(event.version===prior.version+1&&event.decided_at>=prior.decided_at)
    if(event.reason==='undo')check(before&&event.category===before.category&&event.status===before.status)
    before=prior
    prior=event
  }
  return data
}

export async function exportDatabase(db,owner,captured){
  return guarded(async()=>{
    check(iso(captured))
    const lineage=await ownerLineage(owner)
    const query=sql=>db.prepare(sql).bind(owner)
    // One transaction for every durable source and the corresponding revision.
    // LIMIT + 1 detects overflow without silently truncating history.
    const result=await db.batch([
      query('SELECT revision FROM owner_revision WHERE owner_hash=?'),
      query(`SELECT digest,imported_at AS imported,rolled_back_at AS retired FROM personal_imports
        WHERE owner_hash=? ORDER BY imported_at,digest LIMIT ${maxVersions+1}`),
      query(`SELECT digest,part,CASE WHEN length(CAST(content AS BLOB)) BETWEEN 1 AND ${partSize}
        THEN content END AS content FROM personal_chunks WHERE owner_hash=? ORDER BY digest,part LIMIT ${maxParts+1}`),
      query(`SELECT snapshot,row_id AS row,image_hash AS hash,file_id AS file,document_date AS date,kind,extension,
        linked_at AS linked FROM evidence_links WHERE owner_hash=? ORDER BY snapshot,image_hash LIMIT ${maxLinks+1}`),
      query(`SELECT snapshot,row_id,version,request_id,category,status,reason,decided_at FROM ledger_decision
        WHERE owner_hash=? ORDER BY snapshot,row_id,version LIMIT ${maxDecisions+1}`),
      query(`SELECT snapshot,image_hash,row_id FROM evidence_proof WHERE owner_hash=?
        ORDER BY snapshot,image_hash LIMIT ${maxLinks+1}`)
    ]).catch(()=>{throw new BackupError('transient')})
    check(result.length===6&&result.every(x=>x.success===true&&Array.isArray(x.results)))
    const [head,imports,parts,links,decisions,proofs]=result.map(x=>x.results)
    if(!imports.length&&!parts.length&&!links.length&&!decisions.length&&!proofs.length&&!head.length)
      throw new BackupError('EMPTY')
    check(head.length===1)
    const revision=head[0].revision
    capacity(imports.length<=maxVersions&&parts.length<=maxParts&&links.length<=maxLinks&&
      decisions.length<=maxDecisions&&proofs.length<=maxLinks)
    const contents=new Map()
    let size=0
    for(const {digest,part,content} of parts){
      const chunks=contents.get(digest)??[]
      check(hex(digest)&&part===chunks.length&&typeof content==='string'&&content.length>0&&
        (!part||chunks[part-1].length===partSize)&&part*partSize+content.length<=maxPacket)
      size+=content.length
      capacity(size<=backupLimit)
      chunks.push(content)
      contents.set(digest,chunks)
    }
    check(contents.size===imports.length)
    const versions=imports.map(({digest,imported,retired})=>{
      const raw=contents.get(digest)?.join('')
      check(raw)
      const packet=JSON.parse(raw)
      check(inspectPacket(packet)===raw)
      return {digest,imported,retired,packet}
    })
    const data=await validate({format,lineage,revision,captured,versions,links,decisions,proofs})
    const bytes=encode(JSON.stringify(data))
    capacity(bytes.length<=backupLimit)
    const hash=await sha256(bytes)
    const name=captured.replace(/[:.]/g,'-')+'-D1-v1-'+hash+'.afdb'
    return {name,bytes,hash,revision}
  })
}

export async function checkDatabase(bytes,pin){
  return guarded(async()=>{
    check(bytes instanceof Uint8Array&&bytes.length>0&&hex(pin))
    capacity(bytes.length<=backupLimit)
    const copy=new Uint8Array(bytes)
    check(await sha256(copy)===pin)
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(copy)
    const data=JSON.parse(raw)
    check(JSON.stringify(data)===raw)
    return validate(data)
  })
}

// The caller must supply an independently retained, current approval. A backup
// cannot vouch for its own lineage, high-water mark, capture, hash or tombstones.
function approved(data,pin,lineage,approval){
  check(data.lineage===lineage&&approval?.lineage===lineage&&approval.revision===data.revision&&
    approval.captured===data.captured&&approval.hash===pin&&Array.isArray(approval.retired))
  const retired=data.versions.filter(v=>v.retired!==null).map(v=>v.digest).sort()
  check(approval.retired.length===retired.length&&retired.every((digest,i)=>approval.retired[i]===digest))
}

// Restore only validated, ASCII, typed rows. Pack JSON arrays to stay below D1
// parameter and row limits. SQL names here are constants, never from the backup.
function writeGroups(db,owner,ops,table,columns,rows){
  const projections=columns.map((_,i)=>`json_extract(value,'$[${i}]')`).join(',')
  const statement=db.prepare(`INSERT INTO ${table}(owner_hash,${columns.join(',')})
    SELECT ?,${projections} FROM json_each(?) ORDER BY CAST(key AS INTEGER)`)
  let batch=[],size=2
  function flush(){
    if(batch.length)ops.push(statement.bind(owner,'['+batch.join(',')+']'))
    batch=[]
    size=2
  }
  for(const row of rows){
    const json=JSON.stringify(row)
    if(size+json.length+1>384*1024)flush()
    capacity(json.length+2<=384*1024)
    batch.push(json)
    size+=json.length+1
  }
  flush()
}
function* chunks(versions){
  for(const v of versions){
    const text=inspectPacket(v.packet)
    for(let i=0;i<text.length;i+=partSize)yield [v.digest,i/partSize,text.slice(i,i+partSize)]
  }
}
async function apply(db,ops){
  if(!ops.length)return
  const applied=await db.batch(ops)
  check(applied.length===ops.length&&applied.every(x=>x.success===true))
}

async function verifyView(db,owner,data){
  const active=data.versions.find(v=>v.retired===null),rows=active?.packet.rows??[]
  const latest=new Map()
  for(const event of data.decisions)if(event.snapshot===active?.digest)latest.set(event.row_id,event)
  const [markers,entries]=await db.batch([
    db.prepare('SELECT digest FROM active_projection WHERE owner_hash=? LIMIT 2').bind(owner),
    db.prepare(`SELECT digest,row_id,ordinal,version,effective_category,effective_status
      FROM active_ledger WHERE owner_hash=? ORDER BY ordinal LIMIT ?`).bind(owner,rows.length+1)
  ])
  check(markers.success&&entries.success&&markers.results.length===(active?1:0)&&
    markers.results[0]?.digest===active?.digest&&entries.results.length===rows.length)
  for(const [i,entry] of entries.results.entries()){
    const row=rows[i],event=latest.get(row.id)
    check(entry.digest===active.digest&&entry.ordinal===i&&entry.row_id===row.id&&
      entry.version===(event?.version??0)&&entry.effective_category===(event??row).category&&
      entry.effective_status===(event??row).status)
  }
}

// Use a disposable, exclusively held D1 target initialized with the baseline and
// tools/ledger.sql. On any failure discard that target. No production cutover,
// history deletion, access configuration, image bytes or upload replay here.
export async function restoreIsolated({scratch,owner,bytes,pin,approval}){
  return guarded(async()=>{
    const data=await checkDatabase(bytes,pin)
    approved(data,pin,await ownerLineage(owner),approval)
    const tables=['pilot_events','owner_checks','personal_imports','personal_chunks','evidence_links',
      'owner_revision','ledger_decision','evidence_proof','projection','ledger_entry','bank_account',
      'category_control','holding_set','holding','currency_component']
    const empty=await scratch.prepare('SELECT '+tables.map(t=>'EXISTS(SELECT 1 FROM '+t+')').join(' OR ')+' AS occupied').first()
    check(empty?.occupied===0)
    const source=[]
    writeGroups(scratch,owner,source,'personal_imports',['digest','imported_at','rolled_back_at'],
      data.versions.map(v=>[v.digest,v.imported,v.retired]))
    writeGroups(scratch,owner,source,'personal_chunks',['digest','part','content'],chunks(data.versions))
    writeGroups(scratch,owner,source,'evidence_links',
      ['snapshot','row_id','image_hash','file_id','document_date','kind','extension','linked_at'],
      data.links.map(l=>linkKeys.map(k=>l[k])))
    await apply(scratch,source)
    await migrateLedger(scratch,owner)
    const events=[]
    writeGroups(scratch,owner,events,'ledger_decision',decisionKeys,data.decisions.map(e=>decisionKeys.map(k=>e[k])))
    writeGroups(scratch,owner,events,'evidence_proof',proofKeys,data.proofs.map(p=>proofKeys.map(k=>p[k])))
    await apply(scratch,events)
    // Rebuild checks each projection against the packet. A full re-export also
    // catches silent zero writes, label substitutions and lost link provenance.
    await migrateLedger(scratch,owner)
    await verifyView(scratch,owner,data)
    const reread=await exportDatabase(scratch,owner,data.captured)
    check(reread.hash===pin&&reread.revision===data.revision)
    return {status:'verified'}
  })
}
