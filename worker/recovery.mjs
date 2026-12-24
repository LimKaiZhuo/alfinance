// Stored as immutable input versions, partitioned only for the row size limit.
// One payload, one approved digest, one guarded SQL insert, no partial restore.
import {check,fields,digest as validDigest} from '../src/cove/ledger/statements.mjs'
import {digest} from './versions.mjs'
const prefix='kz-archive:'
export function archiveOf(versions){
 const pages=versions.filter(v=>v.kind==='lineage'&&v.body.archivePage)
 if(!pages.length)return null
 const {pin,total}=pages[0].body.archivePage
 check(validDigest(pin)&&total===pages.length&&total>0&&total<=48,'archive-incomplete')
 const parts=pages.map(({artifact,body},i)=>{
  const p=body.archivePage
  check(artifact===prefix+i&&p.index===i&&p.total===total&&p.pin===pin&&typeof p.text==='string','archive-page')
  return p.text
 })
 const suspended=versions.some(v=>v.kind==='lineage'&&v.body.archiveSuspended===pin)
 return {text:parts.join(''),pin,suspended}
}
export async function checkArchive(versions,pin){
 try{
  for(const v of versions){
   const reserved=v.artifact.startsWith(prefix)
   const b=v.body
   if(v.kind!=='lineage'){
    check(!reserved&&!('archivePage'in b)&&!('archiveSuspended'in b)&&!v.request_id.startsWith('kz:')&&!v.request_id.startsWith('stop:'))
    continue
   }
   if(!reserved){
    check(!('archivePage'in b)&&!('archiveSuspended'in b))
    continue
   }
   const stop=v.artifact===prefix+'suspended'
   fields(b,'issuer aliases historicalDecisions '+(stop?'archiveSuspended':'archivePage'))
   check(v.version===1&&b.aliases?.constructor===Object&&!Object.keys(b.aliases).length&&
    Array.isArray(b.historicalDecisions)&&!b.historicalDecisions.length)
   if(stop)check(b.archiveSuspended===pin&&v.request_id==='stop:'+pin)
   else{
    fields(b.archivePage,'index total pin text')
    check(v.request_id==='kz:'+pin+':'+b.archivePage.index)
   }
  }
  const saved=archiveOf(versions)
  if(!saved)return !versions.some(v=>v.kind==='lineage'&&v.artifact.startsWith(prefix))
  if(pin!==saved.pin||await digest(saved.text)!==pin)return false
  const {issuer}=JSON.parse(saved.text)
  return versions.filter(v=>v.kind==='lineage'&&v.artifact.startsWith(prefix)).every(v=>v.body.issuer===issuer)
 }catch{return false}
}
export async function archivePages(ctx,args,pin){
 fields(args,'action snapshot revision body')
 const a=args.body
 check(a?.snapshot===ctx.digest&&a.issuer===ctx.issuer&&validDigest(pin),'archive-pin')
 const text=JSON.stringify(a)
 check(await digest(text)===pin,'archive-digest')
 const saved=archiveOf(ctx.versions)
 if(saved){
  check(!saved.suspended&&saved.pin===pin&&saved.text===text,'archive-revision')
  return []
 }
 // Take at most 36k UTF-16 units. Split only between code points.
 const parts=[]
 for(let i=0;i<text.length;){
  let end=Math.min(i+36000,text.length)
  if(/[\ud800-\udbff]/.test(text[end-1]))end--
  parts.push(text.slice(i,end));i=end
 }
 return parts.map((text,index)=>({kind:'lineage',artifact:prefix+index,expected:0,
  requestId:'kz:'+pin+':'+index,body:{issuer:a.issuer,aliases:{},historicalDecisions:[],
   archivePage:{index,total:parts.length,pin,text}}}))
}

// Roll back only the just-restored batch. Never strand a later edit, source,
// or custom report. Old default versions retain their original source view.
export function suspendArchive(ctx,args,pin){
 fields(args,'action snapshot revision pin')
 const saved=archiveOf(ctx.versions)
 check(saved&&saved.pin===pin&&pin===args.pin,'archive-pin')
 if(saved.suspended)return []
 const i=ctx.versions.findLastIndex(v=>v.body.archivePage)
 check(i>=0&&ctx.versions.slice(i+1).every(v=>v.kind==='default'),'archive-in-use')
 const [docs,decisions]=ctx.versions[i].input_revision.split(':').map(Number)
 check(ctx.docs.length===docs&&ctx.history.length===decisions,'archive-in-use')
 return [{kind:'lineage',artifact:prefix+'suspended',expected:0,requestId:'stop:'+pin,
  body:{issuer:ctx.issuer,aliases:{},historicalDecisions:[],archiveSuspended:pin}}]
}
