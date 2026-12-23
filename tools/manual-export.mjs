// Candidate private download handler. Mount only behind Sites identity.
// No credential, live route or connection to Google is provided here.
import {exportDatabase,sha256} from './database-backup.mjs'

export async function manualExport(request,env){
  const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
    'Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer'}
  const deny=status=>new Response(null,{status,headers})
  try{
    const h=request.headers,url=new URL(request.url)
    const user=h.get('oai-authenticated-user-id')?.trim()
    const email=h.get('oai-authenticated-user-email')?.trim().toLowerCase()
    if(!user||!email||email!==env.PILOT_OWNER||!env.PILOT_OWNER_ID_HASH||
      request.method!=='POST'||url.protocol!=='https:'||url.pathname!=='/api/personal/archive'||
      url.search||h.get('origin')!==url.origin||h.get('sec-fetch-site')!=='same-origin'||
      h.get('x-archive-confirm')!=='download'||request.body!==null)return deny(403)
    const owner=await sha256(new TextEncoder().encode('pilot-v1/'+user))
    if(owner!==env.PILOT_OWNER_ID_HASH)return deny(403)
    const result=await exportDatabase(env.DB,owner,new Date().toISOString())
    return new Response(result.bytes,{headers:{...headers,'Content-Type':'application/octet-stream',
      'Content-Disposition':'attachment; filename="'+result.name+'"','X-Archive-SHA256':result.hash}})
  }catch(e){return deny(e?.code==='EMPTY'?404:e?.code==='CAPACITY'?507:503)}
}
