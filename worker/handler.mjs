// Bundled with the shared commands, portfolio and allowlisted build inputs.
const headers = {
  'Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
}
function send(status, body, type='application/json') {
  return new Response(typeof body==='object' && !(body instanceof ArrayBuffer) ? JSON.stringify(body):body,
    {status,headers:{...headers,'Content-Type':type+'; charset=utf-8'}})
}
const denied = () => send(403,{error:'Private pilot'})
const missing = () => send(404,{error:'Not found'})
const conflict = () => send(409,{error:'Review changed. Check the latest decision.'})
const invalid = () => send(400,{error:'Unsupported pilot action.'})
const encode = text => new TextEncoder().encode(text)
async function sha(bytes) {
  const digest = await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
}

// D1 is authoritative. A conditional R2 put can safely be retried after an
// interrupted import. An uncommitted object cannot be fetched through the API.
async function evidence(bucket,digest,action) {
  const key = 'pilot/v1/'+digest
  if (action) await bucket.put(key,encode(fixtures[action]),{onlyIf:{etagDoesNotMatch:'*'}})
  const item = await bucket.get(key)
  if (!item) throw Error('Unavailable evidence')
  const bytes = await item.arrayBuffer()
  if (await sha(bytes) !== digest) throw Error('Evidence mismatch')
  return bytes
}

function decideProjection(state, command) {
  const item = state.cases.find(c=>c.id===command.caseId)
  const change = transition(item, command)
  Object.assign(item,change,{revision:item.revision+1})
  if (item.kind==='category' && command.action!=='defer') {
    const line = state.lines.find(l=>l.id===item.subjectId)
    line.category = change.choice
    line.reason = change.choice ? 'Owner decision · this entry only' : 'No matching rule · v1'
  }
}

function project(rows) {
  const digests = new Set()
  for (const [i,row] of rows.entries()) {
    const event = JSON.parse(row.command)
    if (row.sequence!==i+1 || validate(event)!==row.command || event.requestId!==row.request_id ||
        !!row.evidence!==['receipt','statement'].includes(event.action) ||
        !!row.duplicate!==digests.has(row.evidence))
      throw Error('Inconsistent history')
    if (row.evidence) digests.add(row.evidence)
  }
  const audit = rows.filter(row=>!row.duplicate).map((row,index)=>({sequence:index+1,at:row.recorded_at,digest:row.evidence,
    actor:'owner',...JSON.parse(row.command)}))
  const imported = ['receipt','statement'].filter(a=>audit.some(e=>e.action===a))
  const state = structuredClone(projections[imported.join('+')])
  for (const entry of audit) {
    if (entry.caseId) decideProjection(state,entry)
    else if (!(entry.action==='receipt'?state.receipts:state.statements).some(x=>x.digest===entry.digest))
      throw Error('Unknown evidence version')
  }
  return {...state,audit,portfolio:portfolio()}
}

async function parseCommand(req) {
  if (Number(req.headers.get('content-length'))>2048 || !req.body) throw Error()
  const reader = req.body.getReader()
  const bytes = new Uint8Array(2048)
  let length = 0
  for (;;) {
    const {value,done} = await reader.read()
    if (done) break
    if (length+value.length > bytes.length) { await reader.cancel(); throw Error() }
    bytes.set(value,length)
    length += value.length
  }
  const command = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)))
  return validate(command)
}

async function handle(req,env) {
  const user = req.headers.get('oai-authenticated-user-id')?.trim()
  const email = req.headers.get('oai-authenticated-user-email')?.trim().toLowerCase()
  // Sites enforces the owner-only audience. Independently require the configured
  // owner on every route, including evidence and static assets. Never use a body ID.
  if (!user || !email || !env.PILOT_OWNER || email!==env.PILOT_OWNER) return denied()
  const owner = await sha(encode('pilot-v1/'+user))
  // Only the fictional pilot supports the native owner-only policy plus
  // verified owner email without an independently preconfigured ID pin.
  if (env.PILOT_OWNER_ID_HASH ? owner!==env.PILOT_OWNER_ID_HASH :
      env.FICTIONAL_PILOT!=='owner-only') return denied()
  const {origin,pathname:path,search} = new URL(req.url)
  if (search) return missing()
  const read = req.method==='GET'
  // An independently pinned deployment serves only the personal ledger.
  // Failed verification and rollback must never fall back to example amounts.
  if (env.PILOT_OWNER_ID_HASH) {
    if (read && path==='/') return send(200,...assets['/personal.html'])
    if (path==='/api/personal'||path.startsWith('/api/personal/')) return personal(req,env,owner,path,origin)
    if (read && ['/personal.html','/personal.js','/snapshot.mjs','/seal.svg','/style.css'].includes(path))
      return send(200,...assets[path])
    return missing()
  }
  // The unpinned home page is static and never loads the sample ledger.
  if (read && path==='/personal.html') return send(200,...assets['/'])
  if (read && Object.hasOwn(assets,path)) return send(200,...assets[path])
  if (path==='/api/personal'||path.startsWith('/api/personal/')) return personal(req,env,owner,path,origin)
  const file = read && /^\/api\/files\/[a-f0-9]{64}$/.test(path)
  const write = req.method==='POST' && path==='/api/actions'
  if (!write && !file && !(read && path==='/api/state')) return missing()
  let payload, command
  if (write) {
    if (req.headers.get('origin')!==origin || req.headers.get('content-type')!=='application/json' ||
        (req.headers.has('sec-fetch-site') && req.headers.get('sec-fetch-site')!=='same-origin')) return denied()
    try { payload = await parseCommand(req); command = JSON.parse(payload) } catch { return invalid() }
  }
  // The primary key is a compare-and-append guard. Concurrent writers cannot
  // commit a decision against a stale revision or repeat the same request.
  for (let attempt=0;attempt<4;attempt++) {
    const {results:rows} = await env.DB.prepare('SELECT * FROM pilot_events WHERE owner_hash=? ORDER BY sequence').bind(owner).all()
    if (rows.some(r=>r.owner_hash!==owner)) return denied()
    const state = project(rows)
    if (file) {
      const digest = path.slice(11)
      const receipt = state.receipts.some(r=>r.digest===digest)
      if (!receipt && !state.statements.some(s=>s.digest===digest)) return missing()
      return send(200,await evidence(env.BUCKET,digest),receipt?'image/svg+xml':'application/json')
    }
    for (const obj of [...state.receipts,...state.statements])
      await evidence(env.BUCKET,obj.digest)
    if (!write) return send(200,state)
    const {action,requestId} = command
    const previous = rows.find(r=>r.request_id===requestId)
    const importing = action==='receipt'||action==='statement'
    if (previous) return previous.command===payload ?
      send(200,{result:importing?{duplicate:!!previous.duplicate}:{ok:true},state}) : conflict()
    let digest = null, duplicate = 0
    if (importing) {
      digest = await sha(encode(fixtures[action]))
      duplicate = Number(rows.some(row=>row.evidence===digest))
      if (!duplicate) await evidence(env.BUCKET,digest,action)
    } else {
      try { decideProjection(state,command) } catch(e) {
        return e.message==='Revision conflict'?conflict():invalid()
      }
    }
    const row = {sequence:(rows.at(-1)?.sequence??0)+1,owner_hash:owner,request_id:requestId,
      command:payload,recorded_at:new Date().toISOString(),evidence:digest,duplicate}
    const saved = await env.DB.prepare(
      'INSERT INTO pilot_events(sequence,owner_hash,request_id,command,recorded_at,evidence,duplicate) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING'
    ).bind(row.sequence,owner,requestId,payload,row.recorded_at,digest,duplicate).run()
    if (saved.meta.changes===1)
      return send(200,{result:importing?{duplicate:!!duplicate}:{ok:true},state:project([...rows,row])})
  }
  return conflict()
}
export default {
  async fetch(req,env) {
    try { return await handle(req,env) }
    catch { return send(503,{error:'Unable to verify the ledger. Reload before retrying.'}) }
  }
}
