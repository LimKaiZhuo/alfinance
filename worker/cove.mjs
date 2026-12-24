import {review} from './review.mjs'
import {digest,revisionOf,versionStore} from './versions.mjs'
import {privateTools,readBody} from './private-tools.mjs'

// One read path for the UI and owner-scoped tools. Recheck all input revisions
// after assembling a view to avoid blending an old source list and new decisions.
export async function coveRequest(req,env,owner,path,origin,{readLedger,send,denied,invalid,missing,conflict,project,prepare}){
 const isTool=path==='/mcp'
 if(!isTool&&path!=='/api/cove'&&path!=='/api/cove/update')return missing()
 if(!isTool&&path==='/api/cove'&&req.method!=='GET')return denied()
 if(path==='/api/cove/update'&&(req.method!=='POST'||req.headers.get('origin')!==origin||
  req.headers.get('sec-fetch-site')!=='same-origin'||req.headers.get('content-type')!=='application/json'))return denied()
 async function execute(action,args){
  const ledger=await readLedger(env,owner,origin)
  if(ledger instanceof Response)return ledger
  const snapshot=ledger.digest,store=versionStore(env.DB,owner,snapshot)
  const versions=await store.select()
  const {revision,input}=revisionOf(ledger.docs,ledger.history,versions)
  if(!await store.unchanged(revision))return conflict()
  const ctx={...ledger,versions,revision,input,snapshot,now:new Date().toISOString()}
  if(action==='finance_status'){
   const {coverage,reconciliation}=project(ctx)
   return send(200,{revision,snapshot,coverage:coverage.audit,matched:reconciliation.rows.filter(r=>r.primaryEvidenceId).length,
    unlinked:reconciliation.unmatched.length,exceptions:reconciliation.exceptions.length,statements:ledger.docs.filter(x=>!x.type).length,
    evidence:ledger.docs.filter(x=>x.type).length+versions.reduce((a,v)=>a+(v.kind==='evidence'?v.body.evidence.length:0),0),historical:ledger.packet.rows.length,
    decisions:ledger.history.length,versions:versions.map(({artifact,version,kind})=>({artifact,version,kind}))})
  }
  if(action==='finance_review'){
   if(args.snapshot!==snapshot||args.revision!==revision)return conflict()
   try{return send(200,{revision,...review(project(ctx),args)})}catch{return invalid()}
  }
  if(action==='view')return send(200,{...await project(ctx),snapshot,transportRevision:revision,input})
  if(action==='source'){
   if(args.snapshot!==snapshot||args.revision!==revision)return conflict()
   try{return send(200,await project(ctx,args))}catch{return invalid()}
  }
  if(args.snapshot!==snapshot)return conflict()
  const commandHash=args.requestId&&await digest(JSON.stringify([action,args]))
  if(commandHash){
   const prior=versions.find(v=>v.request_id===args.requestId)
   if(prior){
    if(prior.payload_hash!==commandHash)return conflict()
    const {kind,artifact,version}=prior
    return send(200,{added:0,accepted:[{kind,artifact,version}]})
   }
  }
  if(args.revision!==revision)return conflict()
  let records
  try{records=await prepare(ctx,action,args,isTool)}catch{return invalid()}
  if(!records?.length)return send(200,{added:0,accepted:[]})
  if(commandHash&&records.length===1&&records[0].requestId===args.requestId)records[0].commandHash=commandHash
  const receipt=await store.append(records,versions,revision)
  return receipt?send(200,receipt):conflict()
 }
 if(isTool)return privateTools(req,execute,send)
 if(req.method==='GET')return execute('view')
 let args
 try{args=await readBody(req,1500000)}catch{return invalid()}
 if(!['refresh','lineage','broker','source','report','experiment'].includes(args.action))return invalid()
 return execute(args.action,args)
}
