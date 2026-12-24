// The outer Worker checks the Site-provided identity and owner pin before entering here.
// No connector tokens or owner identifiers are accepted from callers.
const object=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false})
const string=(maxLength=128)=>({type:'string',minLength:1,maxLength})
const guard={revision:string(64),snapshot:string(64),requestId:string(),id:string(128),expected:{type:'integer',minimum:0}}
const tools=[
 ['finance_status','Read verified coverage, source revision and gaps. No raw statements or account numbers.',object({})],
 ['finance_review','Private, read-only evidence lookup. Up to 93 days and 40 rows per page. Use posted for purchase dates, exceptions or unclassified for posting dates. IDs identify records, never use amount and date alone to assign an identity.',
  object({snapshot:guard.snapshot,revision:guard.revision,start:string(10),end:string(10),mode:{enum:['posted','exceptions','unclassified']},offset:guard.expected})],
 ['finance_report','Save a dated owner analysis. Use ISO dates and expected prior version. For trip supply verified card selection of {id,category} with provisional merchant labels and optional note. No supplied totals.',object({...guard,title:string(90),template:{enum:['month','quarter','categories','trend','performance','value','shopee','signals','trip']},start:string(10),end:string(10),
   range:{enum:['1W','1M','3M','6M','YTD','1Y','5Y']},
   note:string(140),selection:{type:'array',minItems:1,maxItems:300,items:object({id:string(),category:string(64)})}},
   [...Object.keys(guard),'title','template','start','end'])],
 ['finance_experiment','Save either {months,monthlyMinor,annualBps,currency} or {kind:"study",currency:"SGD",title,assumptions,costs,benchmark,sourceRef,points}. Studies require 2–600 increasing dated {date,capitalMinor,valueMinor,benchmarkMinor} net-of-cost simulated results with equal initial capital and identical external flows. Never trades.',object({...guard,experiment:{type:'object'}})],
 ['finance_evidence','Submit verified facts only, up to 100 per request. Each needs id, sourceRef, type, channel, date, currency, totalMinor and confidence (supported or uncertain). Optional merchant, category, orderId, transactionId, sourceFactId, items. Link IDs only with independent identity proof. No decisions, images or scripts.',object({...guard,evidence:{type:'array',minItems:1,maxItems:100,items:{type:'object'}}})]
].map(([name,description,inputSchema])=>({name,description,inputSchema}))
export async function readBody(req,max=262144){
 if(!req.body||Number(req.headers.get('content-length'))>max)throw Error()
 const reader=req.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true})
 let n=0,text=''
 for(;;){
  const {done,value}=await reader.read()
  if(done)break
  if((n+=value.length)>max){await reader.cancel();throw Error()}
  text+=decoder.decode(value,{stream:true})
 }
 const value=JSON.parse(text+decoder.decode())
 if(!value||value.constructor!==Object)throw Error()
 return value
}
function conforms(x,s){
 if(s.enum)return s.enum.includes(x)
 if(s.type==='object')return x?.constructor===Object&&(!s.properties||
   (s.required.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>Object.hasOwn(s.properties,k)&&conforms(x[k],s.properties[k]))))
 if(s.type==='integer')return Number.isSafeInteger(x)&&x>=s.minimum
 if(s.type==='array')return Array.isArray(x)&&x.length>=s.minItems&&x.length<=s.maxItems&&x.every(y=>conforms(y,s.items))
 return typeof x==='string'&&x.length>=s.minLength&&x.length<=s.maxLength&&!/[<>\u0000-\u001f]/.test(x)
}
export async function privateTools(req,execute,send){
 if(req.method!=='POST'||req.headers.has('origin')||req.headers.has('sec-fetch-site')||
   !/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')||''))return send(403,{error:'Private tools'})
 let request
 try{request=await readBody(req)}catch{return send(400,{error:'Invalid request'})}
 const {id,method,params}=request
 if(request.jsonrpc!=='2.0'||!(Number.isSafeInteger(id)||typeof id==='string'&&id.length<128))
  return send(400,{error:'Invalid request'})
 const result=value=>send(200,{jsonrpc:'2.0',id,result:value})
 const error=(code,message)=>send(200,{jsonrpc:'2.0',id,error:{code,message}})
 if(method==='server/discover')return result({supportedVersions:['2026-07-28'],capabilities:{tools:{}}})
 if(method==='tools/list')return result({tools})
 if(method!=='tools/call')return error(-32601,'Unknown method')
 const tool=tools.find(x=>x.name===params?.name)
 const args=params?.arguments??{}
 if(!tool||!conforms(args,tool.inputSchema))return error(-32602,'Invalid tool input')
 try{
  const response=await execute(tool.name,args)
  return result({isError:!response.ok,content:[{type:'text',text:response.ok?
   JSON.stringify(await response.json()):response.status===409?'Data changed. Read status before retrying.':'Unable to verify request.'}]})
 }catch{return result({isError:true,content:[{type:'text',text:'Cannot verify private data.'}]})}
}
