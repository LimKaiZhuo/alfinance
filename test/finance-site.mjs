import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import worker from '../dist/server/index.js'
const sha=s=>createHash('sha256').update(s).digest('hex')
export function localSite(text,issuer){
 const digest=sha(text),site='https://owner.example.invalid',db=new DatabaseSync(':memory:')
 const owner='simulated',email='owner@example.invalid',pin=sha('pilot-v1/'+owner)
 for(const f of ['0001_personal','0002_evidence','0003_finance','0004_cove'])db.exec(readFileSync('drizzle/'+f+'.sql','utf8'))
 db.prepare('INSERT INTO personal_imports VALUES(?,?,?,NULL)').run(pin,digest,'test')
 for(let n=0;n<text.length;n+=64000)
  db.prepare('INSERT INTO personal_chunks VALUES(?,?,?,?)').run(pin,digest,n/64000,text.slice(n,n+64000))
 const env={COVE_ISSUER:issuer,PILOT_OWNER:email,PILOT_OWNER_ID_HASH:pin,APPROVED_SNAPSHOT_SHA256:digest,DB:{prepare(sql){
  const s=db.prepare(sql)
  return {bind:(...a)=>({all:async()=>({results:s.all(...a)}),first:async()=>s.get(...a),run:async()=>({meta:s.run(...a)})})}
 }}}
 const fetch=(path,body,revision='0:0',extra={})=>worker.fetch(new Request(site+path,{
  method:body?'POST':'GET',headers:{'oai-authenticated-user-id':owner,'oai-authenticated-user-email':email,
   'content-type':'application/json','x-finance-revision':revision,'x-snapshot-digest':digest,'sec-fetch-site':'same-origin',origin:site,...extra},
  body:body?typeof body==='string'?body:JSON.stringify(body):undefined}),env)
 return {db,fetch,digest,site,env}
}
