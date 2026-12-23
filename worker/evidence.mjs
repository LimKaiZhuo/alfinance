// Only a restricted Drive reference, never a photo, file name, memo or URL.
async function evidence(req,env,owner,origin) {
  if (env.EVIDENCE_MODE!=='manual' || owner!==env.PILOT_OWNER_ID_HASH) return denied()
  const db=env.DB
  if (req.method==='GET') {
    const {results}=await db.prepare(`SELECT image_hash AS hash,file_id AS file,document_date AS date,kind,extension,row_id AS row,snapshot
      FROM evidence_links e WHERE owner_hash=? AND EXISTS
      (SELECT 1 FROM personal_imports p WHERE p.owner_hash=e.owner_hash AND p.digest=e.snapshot AND rolled_back_at IS NULL)
      ORDER BY document_date DESC, image_hash`).bind(owner).all()
    return send(200,{links:results})
  }
  if (req.method!=='POST'||req.headers.get('origin')!==origin||
      req.headers.get('content-type')!=='application/json'||req.headers.get('sec-fetch-site')!=='same-origin') return denied()
  if (!req.body||Number(req.headers.get('content-length'))>640) return invalid()
  const reader=req.body.getReader(),buffer=new Uint8Array(640)
  let offset=0
  for(;;) {
    const {value,done}=await reader.read()
    if(done) break
    if(offset+value.length>640){await reader.cancel();return invalid()}
    buffer.set(value,offset)
    offset+=value.length
  }
  let v,raw
  try {
    raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,offset))
    v=JSON.parse(raw)
  } catch {return invalid()}
  if (!v || JSON.stringify(v)!==raw || Object.keys(v).sort().join()!=='date,extension,file,hash,kind,row,snapshot' ||
    Object.values(v).some(x=>typeof x!=='string') || !['Receipt','Statement'].includes(v.kind) ||
    !['png','jpg'].includes(v.extension)||!/^20\d\d-\d\d-\d\d$/.test(v.date)||
    !Number.isFinite(Date.parse(v.date))||new Date(v.date).toISOString().slice(0,10)!==v.date||
    ![v.hash,v.row,v.snapshot].every(x=>/^[a-f0-9]{64}$/.test(x))||
    !/^(?=.*[a-zA-Z])[a-zA-Z0-9_-]{20,100}$/.test(v.file)) return invalid()
  const response=await personal(new Request(origin+'/api/personal'),env,owner,'/api/personal',origin)
  if (!response.ok) return response
  const current=await response.json()
  if (current.digest!==v.snapshot || !current.packet.rows.some(r=>r.id===v.row)) return conflict()
  const result=await db.prepare(`INSERT INTO evidence_links
    (owner_hash,image_hash,file_id,document_date,kind,extension,snapshot,row_id,linked_at)
    SELECT owner_hash,?,?,?,?,?,digest,?,? FROM personal_imports
      WHERE owner_hash=? AND digest=? AND rolled_back_at IS NULL ON CONFLICT DO NOTHING RETURNING image_hash`)
    .bind(v.hash,v.file,v.date,v.kind,v.extension,v.row,new Date().toISOString(),owner,v.snapshot).all()
  // Trigger side effects must not turn a new attachment into a duplicate.
  if (result.success && result.results.length===1 && result.results[0].image_hash===v.hash) return send(200,{duplicate:false})
  const match=await db.prepare(`SELECT 1 FROM evidence_links e JOIN personal_imports p
    ON p.owner_hash=e.owner_hash AND p.digest=e.snapshot
    WHERE e.owner_hash=? AND image_hash=? AND file_id=? AND document_date=? AND kind=? AND extension=?
    AND snapshot=? AND row_id=? AND rolled_back_at IS NULL`)
    .bind(owner,v.hash,v.file,v.date,v.kind,v.extension,v.snapshot,v.row).first()
  return match ? send(200,{duplicate:true}) : send(409,{error:'Check existing links and active snapshot.'})
}
