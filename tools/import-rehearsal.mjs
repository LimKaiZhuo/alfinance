// Isolated local workerd. Never pass real data or configure network access here.
import {Miniflare} from 'miniflare'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {syntheticPacket,mixedPacket,roundedPacket,statementPacket} from '../test/synthetic-packet.mjs'
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const sample=process.argv.includes('--statement')?statementPacket:process.argv.includes("--rounded")?roundedPacket:process.argv.includes('--mixed')?mixedPacket:syntheticPacket
const text=JSON.stringify(sample())
const digest=hash(text)
const email='owner@example.invalid', id='synthetic-id'
const mf=new Miniflare({modules:true,script:readFileSync('dist/server/index.js','utf8'),
  compatibilityDate:'2025-10-01',d1Databases:['DB'],r2Buckets:['BUCKET'],
  bindings:{EVIDENCE_MODE:'manual',PILOT_OWNER:email,PILOT_OWNER_ID_HASH:hash('pilot-v1/'+id),APPROVED_SNAPSHOT_SHA256:digest}})
const origin='https://example.invalid'
const credentials={'oai-authenticated-user-email':email,'oai-authenticated-user-id':id}
const get=(path='/api/personal',auth=credentials)=>mf.dispatchFetch(origin+path,{headers:auth})
const post=(action,body,extra={})=>mf.dispatchFetch(origin+'/api/personal/'+action,{method:'POST',body,
  headers:{...credentials,'content-type':'application/json','sec-fetch-site':'same-origin',origin,
    'x-snapshot-digest':digest,...extra}})
try {
  const db=await mf.getD1Database('DB')
  for (const file of ['0000_pilot','0001_personal','0002_evidence']) {
    const migration=readFileSync('drizzle/'+file+'.sql','utf8')
    for (const sql of migration.split('--> statement-breakpoint')) await db.prepare(sql.trim()).run()
  }
  assert.equal((await get('/personal.html')).status,200)
  const landing=await (await get('/')).text()
  assert.match(landing,/Personal ledger/)
  assert.doesNotMatch(landing,/Fictional|main\.js/)
  for (const path of ['/personal.js','/snapshot.mjs','/seal.svg','/style.css'])
    assert.equal((await get(path)).status,200)
  assert.equal((await get('/api/personal',{})).status,403)
  assert.equal((await get('/api/personal',{...credentials,'oai-authenticated-user-id':'other'})).status,403)
  assert.equal((await post('check',null,{'x-snapshot-digest':'0'.repeat(64)})).status,403)
  assert.equal((await post('check',null)).status,200)
  assert.equal((await post('import',text,{origin:'https://other.example.invalid'})).status,403)
  assert.equal((await post('import',text+' ')).status,400)
  assert.equal((await (await get()).json()).packet,null)
  const attempts=await Promise.all([post('import',text),post('import',text)])
  assert.deepEqual(attempts.map(r=>r.status),[200,200])
  const results=await Promise.all(attempts.map(r=>r.json()))
  assert.equal(results.filter(r=>r.duplicate===true).length,1)
  const stored=await (await get()).json()
  assert.equal(stored.digest,digest)
  assert.equal(JSON.stringify(stored.packet),text)
  const original=sample().rows
  assert.equal(original[0].date,original[1].date)
  assert.equal(original[0].amount,original[1].amount)
  assert.notEqual(original[0].status,original[1].status)
  const changed=sample()
  ;[changed.rows[0].id,changed.rows[1].id]=[original[1].id,original[0].id]
  assert.equal((await post('import',JSON.stringify(changed))).status,400)
  assert.equal((await (await post('import',text)).json()).duplicate,true)
  assert.deepEqual((await (await get()).json()).packet.rows,original)
  assert.equal(await (await get('/')).text(),landing)
  assert.equal((await get('/api/state')).status,404)
  assert.equal((await get('/api/personal',{...credentials,'oai-authenticated-user-id':'other'})).status,403)
  const path='/api/personal/evidence'
  const link={date:original[0].date,extension:'png',file:'F'.repeat(32),hash:'c'.repeat(64),kind:'Receipt',row:original[1].id,snapshot:digest}
  const attach=(changes={},headers={})=>post('evidence',JSON.stringify({...link,...changes}),headers)
  assert.equal((await get(path,{})).status,403)
  assert.equal((await attach({},{'oai-authenticated-user-id':'other'})).status,403)
  assert.equal((await attach({},{origin:'https://other.invalid'})).status,403)
  for(const invalid of [{memo:'no'},{extension:'svg'},{date:'2025-02-29'},{file:'https://example.invalid/'},{image:'x'.repeat(640)}])
    assert.equal((await attach(invalid)).status,400)
  assert.equal((await attach({row:'a'.repeat(64)})).status,409)
  const saved=await Promise.all([attach(),attach()])
  assert.deepEqual(saved.map(r=>r.status),[200,200])
  assert.equal((await Promise.all(saved.map(r=>r.json()))).filter(x=>x.duplicate).length,1)
  for (const conflict of [{row:original[0].id},{file:'Q'.repeat(32)},{hash:'b'.repeat(64)}])
    assert.equal((await attach(conflict)).status,409)
  assert.deepEqual((await (await get(path)).json()).links,[link])
  assert.deepEqual((await (await get()).json()).packet.rows,original)
  assert.equal((await post('undo',null)).status,200)
  assert.deepEqual((await (await get(path)).json()).links,[])
  assert.equal((await attach()).status,409)
  assert.equal((await (await get()).json()).packet,null)
  assert.equal(await (await get('/')).text(),landing)
  assert.equal((await post('check',null)).status,409)
  assert.equal((await post('import',text)).status,409)
  assert.equal((await (await get()).json()).packet,null)
  const history=await db.prepare('SELECT content FROM personal_chunks ORDER BY part').all()
  assert.equal(history.results.map(r=>r.content).join(''),text)
  console.log('PASS private snapshot pin, digest, denials, concurrent import, isolated replay, rollback and stale rejection')
} finally {await mf.dispose()}
