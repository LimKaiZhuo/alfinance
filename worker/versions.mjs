// Private, immutable revisions. The caller supplies only authenticated context and
// server-validated domain records. A single INSERT commits all or none of a batch.
const sources=new Set(['broker','lineage','evidence'])
export const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
 new TextEncoder().encode(s))),b=>b.toString(16).padStart(2,'0')).join('')
export function revisionOf(documents,decisions,versions){
 const inputs=versions.filter(v=>sources.has(v.kind)).length
 return {input:[documents.length,decisions.length,inputs].join(':'),
  revision:[documents.length,decisions.length,inputs,versions.length].join(':')}
}
const guard=` FROM personal_imports p WHERE p.owner_hash=? AND p.digest=?
 AND p.rolled_back_at IS NULL
 AND (SELECT count(*) FROM finance_sources s WHERE s.owner_hash=p.owner_hash AND s.snapshot=p.digest)=?
 AND (SELECT count(*) FROM finance_decisions d WHERE d.owner_hash=p.owner_hash AND d.snapshot=p.digest)=?
 AND (SELECT count(*) FROM cove_versions v WHERE v.owner_hash=p.owner_hash AND v.snapshot=p.digest)=?`
export function versionStore(db,owner,snapshot){
 const scope=[owner,snapshot]
 const select=async()=> {
  const {results}=await db.prepare(`SELECT v.kind,v.artifact,v.version,v.request_id,v.payload_hash,
    v.input_revision,v.created_at,v.body FROM cove_versions v JOIN personal_imports p
    ON p.owner_hash=v.owner_hash AND p.digest=v.snapshot
    WHERE v.owner_hash=? AND v.snapshot=? AND p.rolled_back_at IS NULL ORDER BY v.rowid`).bind(...scope).all()
  return results.map(r=>({...r,body:JSON.parse(r.body)}))
 }
 const params=revision=>{
  if(!/^\d+:\d+:\d+:\d+$/.test(revision))throw Error('Invalid revision')
  const [docs,decisions,,total]=revision.split(':').map(Number)
  return [...scope,docs,decisions,total]
 }
 const unchanged=async revision=>!!await db.prepare('SELECT 1'+guard).bind(...params(revision)).first()
 async function append(records,existing,revision) {
  if(!Array.isArray(records)||!records.length||records.length>48)throw Error('Invalid batch')
  const requests=new Map(existing.map(x=>[x.request_id,x]))
  const latest=new Map(existing.map(x=>[x.kind+'/'+x.artifact,x.version]))
  const additions=[],accepted=[],input=revision.split(':').slice(0,3).join(':')
  const created=new Date().toISOString()
  for(const {kind,artifact,expected,requestId,body,commandHash} of records){
   if(!['default','report','experiment','lineage','broker','evidence'].includes(kind)||
    typeof artifact!=='string'||!/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(artifact)||
    typeof requestId!=='string'||!/^[A-Za-z0-9:_-]{8,128}$/.test(requestId)||
    !Number.isSafeInteger(expected)||expected<0||!body||body.constructor!==Object)throw Error('Invalid record')
   if(artifact.startsWith('kz-archive:')||requestId.startsWith('kz:')||requestId.startsWith('stop:')||
       'archivePage'in body||'archiveSuspended'in body){
    if(kind!=='lineage'||!artifact.startsWith('kz-archive:')||!(body.archivePage||body.archiveSuspended))throw Error('Reserved archive record')
   }
   const hash=commandHash??await digest(JSON.stringify([kind,artifact,expected,body]))
   const prior=requests.get(requestId)
   if(prior){
    if(prior.payload_hash!==hash)return null
    accepted.push({kind,artifact,version:prior.version})
    continue
   }
   if((latest.get(kind+'/'+artifact)||0)!==expected)return null
   const entry={kind,artifact,version:expected+1,request_id:requestId,payload_hash:hash,body}
   additions.push(entry);requests.set(requestId,entry);latest.set(kind+'/'+artifact,entry.version)
   accepted.push({kind,artifact,version:entry.version})
  }
  if(!additions.length)return await unchanged(revision)?{added:0,accepted}:null
  const encoded=JSON.stringify(additions)
  if(new TextEncoder().encode(encoded).length>1500000)throw Error('Oversized batch')
  const sql=`INSERT INTO cove_versions
   SELECT p.owner_hash,p.digest,j.value->>'kind',j.value->>'artifact',j.value->>'version',
   j.value->>'request_id',j.value->>'payload_hash',?,?,j.value->'body'`+
   guard.replace('FROM personal_imports p','FROM personal_imports p, json_each(?) j')
  const result=await db.prepare(sql).bind(input,created,encoded,...params(revision)).run()
  return result.meta.changes===additions.length?{added:additions.length,accepted}:null
 }
 return {select,unchanged,append}
}
