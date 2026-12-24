import {checkArchive} from './worker/recovery.mjs'
import {moneyView} from './worker/money-adapter.mjs'
import {validateIntake} from './worker/ledger-adapter.mjs'
import {revisionOf,versionStore} from './worker/versions.mjs'
async function readLedger(env,owner,origin){
 const original=await personal(new Request(origin+'/api/personal'),env,owner,'/api/personal',origin)
 if(!original.ok)return original
 const {digest,packet}=await original.json()
 if(!digest||digest!==env.APPROVED_SNAPSHOT_SHA256||!packet)return conflict()
 const db=env.DB
 const bind=(sql,...more)=>db.prepare(sql).bind(owner,digest,...more)
 const sources=(await bind('SELECT issuer,body FROM finance_sources WHERE owner_hash=? AND snapshot=? ORDER BY rowid').all()).results
 const docs=sources.map(x=>JSON.parse(x.body))
 financeModel().check(sources.every(s=>s.issuer===sources[0].issuer))
 const history=(await bind('SELECT body FROM finance_decisions WHERE owner_hash=? AND snapshot=? ORDER BY rowid').all()).results.map(x=>JSON.parse(x.body))
 if(env.COVE_ISSUER&&sources.length&&sources[0].issuer!==env.COVE_ISSUER)return conflict()
 return {packet,digest,docs,history,issuer:sources[0]?.issuer??env.COVE_ISSUER}
}
// All callers have passed the existing email and Site identity checks.
async function finance(req,env,owner,path,origin) {
 const {projection,change,validate,check,shape}=financeModel()
 const read=req.method==='GET'
 if(!read&&!(req.method==='POST'&&req.headers.get('origin')===origin&&
   req.headers.get('sec-fetch-site')==='same-origin'&&req.headers.get('content-type')==='application/json'))return denied()
 if(!(read&&path==='/api/finance'||!read&&['/api/finance/import','/api/finance/decision'].includes(path)))return missing()
 const ledger=await readLedger(env,owner,origin)
 if(ledger instanceof Response)return ledger
 const {packet,digest,docs,history,issuer}=ledger,db=env.DB
 const current=projection(packet,docs.filter(x=>!x.replacement),history)
 const revision=docs.length+':'+history.length
 if(read)return send(200,{...current,revision,digest})
 if(req.headers.get('x-snapshot-digest')!==digest||req.headers.get('x-finance-revision')!==revision)return conflict()
 const chunks=[],reader=req.body?.getReader()
 if(!reader)return invalid()
 let size=0
 while(true){
  const {done,value}=await reader.read()
  if(done)break
  size+=value.length
  if(size>1500000){await reader.cancel();return invalid()}
  chunks.push(value)
 }
 const raw=new Uint8Array(size)
 let start=0
 for(const part of chunks){raw.set(part,start);start+=part.length}
 let payload
 try{
  const t=new TextDecoder('utf-8',{fatal:true}).decode(raw)
  payload=JSON.parse(t)
  // Reject duplicate fields and alternate representations.
  check(JSON.stringify(payload)===t)
 }catch{return invalid()}
 const versions=await versionStore(db,owner,digest).select()
 if(!await checkArchive(versions,env.COVE_HISTORY_SHA256))return conflict()
 const seen=req.headers.get('x-cove-revision')
 if((seen!==null||versions.length)&&seen!==revisionOf(docs,history,versions).revision)return conflict()
 const guard=' FROM personal_imports p WHERE p.owner_hash=? AND p.digest=? AND p.rolled_back_at IS NULL AND (SELECT count(*) FROM finance_sources WHERE owner_hash=p.owner_hash AND snapshot=p.digest)=? AND (SELECT count(*) FROM finance_decisions WHERE owner_hash=p.owner_hash AND snapshot=p.digest)=? AND (SELECT count(*) FROM cove_versions v WHERE v.owner_hash=p.owner_hash AND v.snapshot=p.digest)=?'
 let sql
 if(path.endsWith('/decision')){
  let d
  try{
   const restored=versions.some(v=>v.body.archivePage)&&moneyView({...ledger,versions}).reconciliation.rows
    .find(r=>r.id===payload.rid&&r.legacy)
   if(restored&&payload.action==='categorise')check(restored.role==='purchase'&&!payload.remember)
   d=change(restored?{rows:[{...restored,amount:restored.amountMinor,canRemember:false}]}:current,history,payload)
   moneyView({...ledger,versions,history:[...history,d]})
  }catch{return invalid()}
  sql=db.prepare('INSERT INTO finance_decisions SELECT p.owner_hash,p.digest,?,?,?'+guard)
    .bind(d.target,d.revision,JSON.stringify(d),owner,digest,docs.length,history.length,versions.length)
 }else{
  let added
  try{
   shape(payload,'schema snapshot statements evidence excluded issuer')
   check(payload.snapshot===digest&&payload.schema===1&&('statements'in payload)!==('evidence'in payload))
   check(typeof payload.issuer==='string'&&/^[0-9a-f]{32}$/.test(payload.issuer)&&(!issuer||issuer===payload.issuer))
   const previousDigests=new Set(docs.filter(d=>!d.type).map(d=>d.digest))
   const entries=payload.statements??payload.evidence
   check(Array.isArray(entries)&&entries.length>0&&entries.length<=2000)
   const index=new Map(docs.map(x=>[x.id,JSON.stringify(x)]))
   added=[]
   for(const x of entries){
    check(('type'in x)===('evidence'in payload))
    const text=JSON.stringify(x)
    check(text.length<=120000)
    if(index.has(x.id))check(index.get(x.id)===text)
    else{check(x.type||!previousDigests.has(x.digest));added.push(x);index.set(x.id,text)}
   }
   validate(packet,docs.concat(added).filter(x=>!x.replacement))
   validateIntake({...ledger,versions},payload)
   moneyView({...ledger,versions,docs:docs.concat(added)})
  }catch{return invalid()}
  if(!added.length)return send(200,{added:0})
  // One guarded SQL statement commits the complete batch or none of it.
  sql=db.prepare("INSERT INTO finance_sources SELECT p.owner_hash,p.digest,json_extract(j.value,'$.id'),?,j.value"+
    guard.replace('FROM personal_imports p','FROM personal_imports p, json_each(?) j'))
    .bind(payload.issuer,JSON.stringify(added),owner,digest,docs.length,history.length,versions.length)
 }
 const result=await sql.run()
 return result.meta?.changes>0?send(200,{added:result.meta.changes}):conflict()
}
