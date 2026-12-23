// A separate owner-pinned snapshot, with no access to pilot inputs or R2.
async function personal(req,env,owner,path,origin) {
  if (!env.PILOT_OWNER_ID_HASH || env.PILOT_OWNER_ID_HASH!==owner) return denied()
  const db=env.DB
  const approved=env.APPROVED_SNAPSHOT_SHA256
  const active=()=>db.prepare(
    'SELECT digest FROM personal_imports WHERE owner_hash=? AND rolled_back_at IS NULL'
  ).bind(owner).first()
  const retired=()=>db.prepare('SELECT 1 FROM personal_imports WHERE owner_hash=? AND digest=? AND rolled_back_at IS NOT NULL')
    .bind(owner,approved).first()
  if (req.method==='GET' && path==='/api/personal') {
    const row=await active()
    if (!row) return send(200,{ready:/^[a-f0-9]{64}$/.test(approved||'') && !(await retired()),packet:null})
    const {results}=await db.prepare(
      'SELECT content FROM personal_chunks WHERE owner_hash=? AND digest=? ORDER BY part'
    ).bind(owner,row.digest).all()
    const text=results.map(r=>r.content).join('')
    if (await sha(encode(text))!==row.digest) throw Error('Snapshot mismatch')
    const packet=JSON.parse(text)
    if (inspectPacket(packet)!==text) throw Error('Snapshot mismatch')
    return send(200,{packet,digest:row.digest,manualEvidence:env.EVIDENCE_MODE==='manual'})
  }
  if (req.method!=='POST'|| !['/api/personal/import','/api/personal/undo','/api/personal/check'].includes(path))
    return missing()
  if (req.headers.get('origin')!==origin || req.headers.get('content-type')!=='application/json' ||
      req.headers.get('sec-fetch-site')!=='same-origin') return denied()
  const digest=req.headers.get('x-snapshot-digest')
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) return invalid()
  if (path==='/api/personal/undo') {
    const undone=await db.prepare(
      'UPDATE personal_imports SET rolled_back_at=? WHERE owner_hash=? AND digest=? AND rolled_back_at IS NULL RETURNING digest'
    ).bind(new Date().toISOString(),owner,digest).all()
    // D1 meta.changes includes revision triggers. Count only matched imports.
    return undone.success && undone.results.length===1 && undone.results[0].digest===digest ? send(200,{undone:true}) : conflict()
  }
  if (approved!==digest) return denied()
  if (await retired()) return conflict()
  if (path==='/api/personal/check') return send(200,{approved:true})
  if (!req.body || Number(req.headers.get('content-length'))>maxPacket) return invalid()
  const reader=req.body.getReader(), buffer=new Uint8Array(maxPacket)
  let offset=0
  for (;;) {
    const {value,done}=await reader.read()
    if (done) break
    if (value.length+offset>maxPacket) {await reader.cancel(); return invalid()}
    buffer.set(value,offset)
    offset+=value.length
  }
  const bytes=buffer.subarray(0,offset)
  if (await sha(bytes)!==approved) return invalid()
  let text
  try {
    text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
    if (inspectPacket(JSON.parse(text))!==text) return invalid()
  } catch { return invalid() }
  const existing=await active()
  if (existing) return existing.digest===digest ? send(200,{duplicate:true,digest}) : conflict()
  const operations=[db.prepare(
    'INSERT INTO personal_imports(owner_hash,digest,imported_at) VALUES(?,?,?)'
  ).bind(owner,digest,new Date().toISOString())]
  for (let i=0; i<text.length; i+=64000) {
    operations.push(db.prepare(
      'INSERT INTO personal_chunks(owner_hash,digest,part,content) VALUES(?,?,?,?)'
    ).bind(owner,digest,i/64000,text.slice(i,i+64000)))
  }
  try { await db.batch(operations) } catch {
    if ((await active())?.digest===digest) return send(200,{duplicate:true,digest})
    if (await db.prepare('SELECT 1 FROM personal_imports WHERE owner_hash=? AND digest=?').bind(owner,digest).first())
      return conflict()
    throw Error('Import unavailable')
  }
  return send(200,{duplicate:false,digest})
}
