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
  // Without a verified pin, never touch storage or serve application scripts.
  if (!env.PILOT_OWNER_ID_HASH) {
    if (env.FICTIONAL_PILOT!=='owner-only' || env.APPROVED_SNAPSHOT_SHA256) return denied()
    if (path.startsWith('/api/personal')) return denied()
    if (!read || search) return missing()
    if (path==='/' || path==='/personal.html') return send(200,...assets['/'])
    if (['/style.css','/seal.svg','/wash.svg','/birds.svg'].includes(path)) return send(200,...assets[path])
    return missing()
  }
  const owner = await sha(encode('pilot-v1/'+user))
  if (owner!==env.PILOT_OWNER_ID_HASH) return denied()
  if (search) return missing()
  if (read && path==='/') return send(200,...assets['/personal.html'])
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
