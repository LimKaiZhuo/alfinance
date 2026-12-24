import {project,prepare} from './worker/projection.mjs'
import {coveRequest} from './worker/cove.mjs'
const headers = {
  'Cache-Control':'private, no-store',
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'same-origin',
  'Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
}
function send(status, body, type='application/json') {
  return new Response(typeof body==='object' && !(body instanceof ArrayBuffer) ? JSON.stringify(body):body,
    {status,headers:{...headers,'Content-Type':type+'; charset=utf-8'}})
}
const denied = () => send(403,{error:'Private ledger'})
const missing = () => send(404,{error:'Not found'})
const conflict = () => send(409,{error:'Snapshot changed. Reload the ledger.'})
const invalid = () => send(400,{error:'Invalid request.'})
const encode = text => new TextEncoder().encode(text)
async function sha(bytes) {
  const digest = await crypto.subtle.digest('SHA-256',bytes)
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')
}

async function handle(req,env) {
  const user = req.headers.get('oai-authenticated-user-id')?.trim()
  const email = req.headers.get('oai-authenticated-user-email')?.trim().toLowerCase()
  if (!user || !email || !env.PILOT_OWNER || email!==env.PILOT_OWNER) return denied()
  const {origin,pathname:path,search} = new URL(req.url)
  const read = req.method==='GET'
  // Without a verified pin, only allow the explicit identity check to write a one-way ID hash.
  if (!env.PILOT_OWNER_ID_HASH) {
    if (env.FICTIONAL_PILOT!=='owner-only' || env.APPROVED_SNAPSHOT_SHA256) return denied()
    if (path.startsWith('/api/personal')) return denied()
    if (path==='/verify-owner' && req.method==='POST' && !search) {
      if (req.headers.get('origin')!==origin || req.headers.get('sec-fetch-site')!=='same-origin' ||
          req.headers.get('content-type')!=='application/x-www-form-urlencoded' ||
          req.headers.get('content-length')!=='12' || await req.text()!=='verify=owner') return denied()
      // Never establish an identity pin here. Compare privately with prior
      // confirmed activity and the owner policy before configuring the pin.
      await env.DB.prepare('INSERT INTO owner_checks(owner_hash,checked_at) VALUES(?,?) ON CONFLICT(owner_hash) DO UPDATE SET checked_at=excluded.checked_at')
        .bind(await sha(encode('pilot-v1/'+user)),new Date().toISOString()).run()
      return send(200,assets['/'][0].replace('Awaiting real-data import','Owner check recorded').replace(/<form .*?<\/form>/s,'<p>Import remains locked until the checks are complete.</p>'),'text/html')
    }
    if (!read || search) return missing()
    if (path==='/' || path==='/personal.html') return send(200,...assets['/'])
    if (['/style.css','/seal.svg','/wash.svg','/birds.svg'].includes(path)) return send(200,...assets[path])
    return missing()
  }
  const owner = await sha(encode('pilot-v1/'+user))
  if (owner!==env.PILOT_OWNER_ID_HASH) return denied()
  if (search) return missing()
  if(path==='/mcp'||path==='/api/cove'||path.startsWith('/api/cove/'))
    return coveRequest(req,env,owner,path,origin,{readLedger,send,denied,invalid,missing,conflict,project,prepare})
  if (read && (path==='/' || path==='/personal.html')) return send(200,...assets['/finance.html'])
  if (path==='/api/finance'||path.startsWith('/api/finance/')) return finance(req,env,owner,path,origin)
  if(path.startsWith('/api/personal')){
    if(!read||!env.APPROVED_SNAPSHOT_SHA256)return denied()
    const row=await env.DB.prepare('SELECT digest FROM personal_imports WHERE owner_hash=? AND rolled_back_at IS NULL').bind(owner).first()
    if(!row||row.digest!==env.APPROVED_SNAPSHOT_SHA256)return conflict()
  }
  if (path==='/api/personal/evidence') return evidence(req,env,owner,origin)
  if (path==='/api/personal'||path.startsWith('/api/personal/')) return personal(req,env,owner,path,origin)
  if (read && Object.hasOwn(assets,path)) return send(200,...assets[path])
  return missing()
}
export default {
  async fetch(req,env) {
    try { return await handle(req,env) }
    catch { return send(503,{error:'Unable to verify the ledger. Reload before retrying.'}) }
  }
}
