import {mountShell} from './cove/shell/index.js'
import {mountReports} from './cove/reports/index.js'
import {mountLab} from './cove/lab/index.js'

const root=document.querySelector('#app'),dialog=document.querySelector('#intake')
const file=dialog.querySelector('input'),message=dialog.querySelector('[role=status]')
let state,shell,changing=false
const listeners=new Set()
async function request(path,body,source=state){
 const options={cache:'no-store',credentials:'same-origin'}
 if(body){
  options.method='POST'
  options.headers={'content-type':'application/json','x-snapshot-digest':source.snapshot,
    'x-finance-revision':source.financeRevision,'x-cove-revision':source.transportRevision}
  options.body=JSON.stringify(body)
 }
 const response=await fetch(path,options)
 if(!response.ok)throw Error(response.status===409?'The source changed. Reload before retrying.':
   'Could not verify this request. Nothing else will be submitted.')
 return response.json()
}
const update=(action,data={},source=state)=>request('/api/cove/update',
 {...data,action,snapshot:source.snapshot,revision:source.transportRevision},source)
async function read(){
 let next=await request('/api/cove')
 if(next.refreshDue){
  await update('refresh',{},next)
  next=await request('/api/cove')
 }
 return next
}
function publish(next){
 state=next
 for(const listener of [...listeners])if(listeners.has(listener))listener(state)
}
async function dispatch(action){
 if(changing)return false
 changing=true
 try{
  if(action.type==='reports/save')await update('report',{report:action.report,requestId:action.report.id})
  else if(action.type==='experiments/save')await update('experiment',{experiment:action.experiment,requestId:action.experiment.id})
  else await request('/api/finance/decision',action)
  publish(await read())
  return {ok:true}
 }finally{changing=false}
}
function importBatch(){file.value='';message.textContent='';dialog.showModal()}
const apply=document.querySelector('#apply')
apply.onclick=async()=>{
 if(changing)return
 const doc=file.files[0]
 if(!doc||doc.size>1500000){message.textContent='Choose a batch up to 1.5 MB.';return}
 changing=apply.disabled=true
 let accepted=false
 try{
  const data=JSON.parse(await doc.text())
  let receipt
  if(doc.name.endsWith('.afbatch'))receipt=await request('/api/finance/import',data)
  else if(doc.name.endsWith('.afstage')&&data.snapshot===state.snapshot&&data.action==='restore')
   receipt=await update('restore',{body:data.body})
  else if(doc.name.endsWith('.afstage')&&data.snapshot===state.snapshot&&data.action==='suspend-restore')
   receipt=await update('suspend-restore',{pin:data.pin})
  else if(doc.name.endsWith('.afstage')&&['lineage','broker'].includes(data.action)&&data.snapshot===state.snapshot)
   receipt=await update(data.action,{id:data.id,body:data.body,requestId:data.requestId})
  else throw Error()
  accepted=true
  publish(await read())
  message.textContent=receipt.added?'Saved and reloaded.':'Already on file.'
 }catch{
  message.textContent=accepted?'Saved. Reload to verify the new revision.':'Import unconfirmed. Reload and check the source before retrying.'
 }finally{changing=apply.disabled=false}
}
const route=()=>location.hash.slice(1)||'home'
let navigating=false
async function start(){
 try{
  state=await read()
  shell=mountShell(root,{get state(){return state},dispatch,mountReports,mountLab,importBatch,
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn)},
    loadSource:(sourceRevision,end)=>update('source',{sourceRevision,end}),
    rememberReport(view,push){
     if(route()==='reports')history[push?'pushState':'replaceState']({view},'','#reports')
    },
    navigate(page,options){
     if(navigating)return
     const data=page==='reports'?{view:{filter:options?.domain,kind:options?.kind}}:null
     if(page!==route())history.pushState(data,'','#'+page)
     else history.replaceState(data,'','#'+page)
    }})
  const show=()=>{navigating=true;try{shell.navigate(route(),{restore:history.state?.view})}finally{navigating=false}}
  if(location.hash)show()
  addEventListener('popstate',show)
 }catch{
  const retry=document.createElement('button')
  retry.textContent='Reload';retry.onclick=()=>location.reload()
  root.replaceChildren('Unable to verify this private ledger. ',retry)
 }
}
start()
