// Synthetic local D1 only. No outbound transport or real identity.
import {dedicated} from '../test/dedicated-fixture.mjs'
import {importDedicated,saveDedicated} from './dedicated-drive.mjs'
import {Miniflare} from 'miniflare'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {importApproved} from './drive-import-spike.mjs'
import {fixture,checksum,standard} from '../test/drive-fixture.mjs'

const origin='https://example.invalid'
const email='owner@example.invalid',id='generated-owner'
const digest=checksum(standard)
const mf=new Miniflare({modules:true,script:readFileSync('dist/server/index.js','utf8'),
  compatibilityDate:'2025-10-01',d1Databases:['DB'],outboundService:()=>new Response(null,{status:403}),
  bindings:{EVIDENCE_MODE:'manual',PILOT_OWNER:email,PILOT_OWNER_ID_HASH:checksum('pilot-v1/'+id),APPROVED_SNAPSHOT_SHA256:digest}})
const headers={'oai-authenticated-user-id':id,'oai-authenticated-user-email':email}
const read=async()=>await (await mf.dispatchFetch(origin+'/api/personal',{headers})).json()
const send=(action,body,extra={})=>mf.dispatchFetch(origin+'/api/personal/'+action,{method:'POST',body,
  headers:{...headers,'content-type':'application/json','sec-fetch-site':'same-origin',origin,
    'x-snapshot-digest':digest,...extra}})
const run=(options={},extra={})=>importApproved({...fixture(),...options,commit:async(raw,approved)=>{
  assert.equal(approved,digest)
  const r=await send('import',raw,extra)
  if(!r.ok)throw Error('Denied')
  return r.json()
}})
try{
  const db=await mf.getD1Database('DB')
  for(const name of ['0000_pilot','0001_personal','0002_evidence'])
    for(const sql of readFileSync('drizzle/'+name+'.sql','utf8').split('--> statement-breakpoint'))
      await db.prepare(sql.trim()).run()
  assert.match(await (await mf.dispatchFetch(origin+'/',{headers})).text(),/personal\.js/)
  const moved=fixture()
  moved.files.one.parents=['outside']
  assert.deepEqual(await run(moved),{status:'unconfirmed'})
  assert.ok(!moved.calls.includes('read'))
  assert.deepEqual(await run({},{'oai-authenticated-user-id':'nonowner'}),{status:'unconfirmed'})
  assert.deepEqual(await run({},{origin:'https://other.invalid'}),{status:'unconfirmed'})
  assert.equal((await read()).packet,null)
  const restricted=dedicated()
  restricted.commit=async(raw,approved)=>{
    assert.equal(approved,digest)
    const response=await send('import',raw)
    if(!response.ok)throw Error()
    return {...await response.json(),readback:JSON.stringify((await read()).packet)}
  }
  const attempts=await Promise.all([importDedicated(restricted),importDedicated(restricted)])
  assert.deepEqual(attempts.map(a=>a.status).sort(),['already imported','imported'])
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM personal_imports').first()).n,1)
  assert.equal(JSON.stringify((await read()).packet),standard)
  const image=dedicated('evidence')
  image.link=async body=>{
    const response=await send('evidence',JSON.stringify(body))
    if(!response.ok)throw Error()
    return response.json()
  }
  assert.deepEqual(await saveDedicated(image),{status:'linked'})
  image.reservation.fresh=false
  assert.deepEqual(await saveDedicated(image),{status:'already linked'})
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM evidence_links').first()).n,1)
  assert.equal(JSON.stringify((await read()).packet),standard)
  assert.equal((await send('undo')).status,200)
  assert.deepEqual(await importDedicated(restricted),{status:'unconfirmed'})
  assert.deepEqual(await saveDedicated(image),{status:'unconfirmed'})
  assert.deepEqual(await run(),{status:'unconfirmed'})
  assert.equal((await read()).packet,null)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM personal_imports').first()).n,1)
  console.log('PASS local owner route, outside-folder refusal, denial, concurrent retry, exact D1 readback, one evidence link, retired replay')
} finally {await mf.dispose()}
