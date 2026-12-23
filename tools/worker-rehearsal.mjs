// Optional test-only historical audit check, with local emulators and ephemeral keys only.
// Install the documented Miniflare version in a disposable test checkout.
import {Miniflare} from 'miniflare'
import {readFileSync,mkdtempSync} from 'node:fs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {createHash, randomBytes, createCipheriv, createDecipheriv} from 'node:crypto'
import {mkdirSync, rmSync} from 'node:fs'
const root=process.cwd()
mkdirSync('.local',{recursive:true})
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const migration = readFileSync(root+'/drizzle/0000_pilot.sql','utf8')
const bundle = readFileSync(root+'/dist/test/index.js','utf8')
const work=mkdtempSync('.local/worker-')
const owner='fictional@example.invalid'
const config={modules:true,script:bundle,compatibilityDate:'2025-10-01',d1Databases:['DB'],r2Buckets:['BUCKET'],d1Persist:resolve(work,'d1'),r2Persist:resolve(work,'r2'),bindings:{PILOT_OWNER:owner,FICTIONAL_PILOT:'owner-only'}}
let mf=new Miniflare(config)
const origin='https://demo.example.invalid'
const who={'oai-authenticated-user-email':owner,'oai-authenticated-user-id':'fictional'}
const call=(path,headers=who)=>mf.dispatchFetch(origin+path,{headers})
const run=async (action,extra={})=>{
 const res=await mf.dispatchFetch(origin+'/api/actions',{method:'POST',headers:{...who,origin,'content-type':'application/json'},body:JSON.stringify({action,requestId:crypto.randomUUID(),...extra})})
 assert.equal(res.status,200)
 return res.json()
}
try {
 const db=await mf.getD1Database('DB')
 await db.prepare(migration).run()
 assert.equal((await call('/',{})).status,403)
 assert.equal((await call('/')).status,200)
 const first=await run('receipt')
 assert.equal(first.state.cases[0].status,'waiting')
 const file='/api/files/'+first.state.receipts[0].digest
 assert.equal((await call(file,{})).status,403)
 assert.equal((await call(file,{...who,'oai-authenticated-user-email':'someone@example.invalid'})).status,403)
 assert.equal((await run('receipt')).result.duplicate,true)
 const pair=await Promise.all([run('statement'),run('statement')])
 assert.equal(pair.filter(x=>x.result.duplicate).length,1)
 let {state}=pair[0], match=state.cases[0]
 const link=await run('link',{caseId:match.id,revision:match.revision,lineId:state.lines[1].id})
 assert.equal(link.state.cases[0].choice,state.lines[1].id)
 console.log('PASS actual Worker bundle on workerd with local D1/R2, owner gate, receipt, duplicate, concurrent statements, link')
 await mf.dispose()
 mf=new Miniflare(config)
 const fresh=await (await call('/api/state')).json()
 assert.equal(fresh.cases[0].choice,state.lines[1].id)
 assert.equal(fresh.audit.length,3)
 assert.equal(await (await call(file)).text(),readFileSync(root+'/fixtures/receipt.svg','utf8'))
 // Test-only snapshot of synthetic emulator state. Never read a hosted binding.
 const sourceDb=await mf.getD1Database('DB')
 const sourceBucket=await mf.getR2Bucket('BUCKET')
 const rows=(await sourceDb.prepare('SELECT * FROM pilot_events ORDER BY sequence').all()).results
 const files=[]
 for (const {key} of (await sourceBucket.list()).objects) {
   const obj=await sourceBucket.get(key)
   const bytes=Buffer.from(await obj.arrayBuffer())
   assert.equal(key,'pilot/v1/'+hash(bytes))
   files.push([key,bytes.toString('base64')])
 }
 assert.equal(files.length,2)
 const packet=JSON.stringify({version:1,schema:hash(migration),worker:hash(bundle),rows,files})
 const key=randomBytes(32), iv=randomBytes(12)
 const encrypt=createCipheriv('aes-256-gcm',key,iv)
 const ciphertext=Buffer.concat([encrypt.update(packet),encrypt.final()])
 const tag=encrypt.getAuthTag()
 function open(bytes,secret) {
   const decrypt=createDecipheriv('aes-256-gcm',secret,iv)
   decrypt.setAuthTag(tag)
   return JSON.parse(Buffer.concat([decrypt.update(bytes),decrypt.final()]).toString())
 }
 assert.throws(()=>open(ciphertext,randomBytes(32)))
 const corrupt=Buffer.from(ciphertext)
 corrupt[0]^=1
 assert.throws(()=>open(corrupt,key))
 const recovered=open(ciphertext,key)
 assert.equal(recovered.version,1)
 assert.equal(recovered.schema,hash(migration))
 assert.equal(recovered.worker,hash(bundle))
 await mf.dispose()
 mf=new Miniflare({...config,d1Persist:resolve(work,'restored-db'),r2Persist:resolve(work,'restored-files')})
 const target=await mf.getD1Database('DB')
 const bucket=await mf.getR2Bucket('BUCKET')
 await target.prepare(migration).run()
 for (const [name,base64] of recovered.files) {
   const bytes=Buffer.from(base64,'base64')
   assert.equal(name,'pilot/v1/'+hash(bytes))
   await bucket.put(name,bytes,{onlyIf:{etagDoesNotMatch:'*'}})
 }
 await target.batch(recovered.rows.map(row=>target.prepare(
   'INSERT INTO pilot_events(sequence,owner_hash,request_id,command,recorded_at,evidence,duplicate) VALUES(?,?,?,?,?,?,?)'
 ).bind(row.sequence,row.owner_hash,row.request_id,row.command,row.recorded_at,row.evidence,row.duplicate)))
 assert.deepEqual(await (await call('/api/state')).json(),fresh)
 console.log('PASS isolated encrypted fixture restore including evidence, rejection of wrong key and altered ciphertext')
 assert.equal((await run('undo',{caseId:match.id,revision:fresh.cases[0].revision})).state.cases[0].choice,null)
 console.log('PASS cold restart, audit, receipt byte equality, exact link and undo')
} finally {await mf.dispose(); rmSync(work,{recursive:true,force:true})}
