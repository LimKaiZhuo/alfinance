import {test} from 'node:test'
import assert from 'node:assert/strict'
import {privateTools} from '../worker/private-tools.mjs'
const send=(status,value)=>Response.json(value,{status})
const api=(method,params,execute,headers={})=>privateTools(new Request('https://owner.example.invalid/mcp',
 {method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({id:1,jsonrpc:'2.0',method,params})}),execute,send)
test('Private tools have no arbitrary command, raw HTML, owner or trade interface',async()=>{
 let calls=0
 const run=async()=>{calls++;return send(200,{saved:true})}
 const list=(await (await api('tools/list',{},run)).json()).result.tools
 assert.equal(list.length,5)
 const name='finance_report'
 const a={revision:'1:0:0:0',snapshot:'a'.repeat(64),requestId:'report-1',id:'monthly',expected:0,
  title:'Synthetic report',start:'2025-01-01',end:'2025-01-31',template:'month'}
 for(const fields of [{title:'<b>Example</b>'},{owner:'other'},{total:1},{template:'trade'},{revision:-1}]){
  const response=await api('tools/call',{name,arguments:{...a,...fields}},run)
  assert.equal((await response.json()).error.code,-32602)
 }
 const params={name,arguments:a}
 assert.equal((await api('tools/call',params,run,{origin:'https://other.example.invalid'})).status,403)
 assert.equal(calls,0)
 assert.equal((await (await api('tools/call',params,run)).json()).result.isError,false)
 assert.equal(calls,1)
})
import {localSite} from './finance-site.mjs'
import {statementPacket} from './synthetic-packet.mjs'
test('Worker verifies the owner before any tool discovery or call and pins active state',async t=>{
 const {fetch,db,env}=localSite(JSON.stringify(statementPacket()));t.after(()=>db.close())
 const worker=(await import('../dist/server/index.js')).default
 const rpc=(method,extra={},params={})=>worker.fetch(new Request('https://owner.example.invalid/mcp',{
  method:'POST',headers:{'content-type':'application/json','oai-authenticated-user-id':'simulated',
  'oai-authenticated-user-email':env.PILOT_OWNER,...extra},
  body:JSON.stringify({jsonrpc:'2.0',method,id:3,params})}),env)
 assert.equal((await rpc('tools/list',{'oai-authenticated-user-id':'someone-else'})).status,403)
 assert.equal((await rpc('tools/list',{origin:'https://owner.example.invalid'})).status,403)
 assert.equal((await fetch('/api/cove/update',{},undefined,{origin:'https://outside.example.invalid'})).status,403)
 assert.equal((await (await rpc('tools/list')).json()).result.tools.length,5)
 const status=async()=> (await (await rpc('tools/call',{},{name:'finance_status'})).json()).result
 const x=await status()
 assert.equal(x.isError,false)
 const data=JSON.parse(x.content[0].text)
 assert.equal(data.historical,2);assert.equal(data.revision,'0:0:0:0')
 assert.equal(data.rows,undefined)
 const review=async fields=>(await (await rpc('tools/call',{},{name:'finance_review',arguments:{
  revision:data.revision,snapshot:data.snapshot,mode:'posted',start:'2026-01-01',end:'2026-01-31',offset:0,...fields}})).json()).result
 const page=JSON.parse((await review()).content[0].text)
 assert.equal(page.total,2)
 assert.ok(page.rows.every(r=>r.id&&!('account' in r)&&!('description' in r)))
 assert.equal((await review({revision:'0'})).isError,true)
 assert.equal((await review({end:'2026-07-01'})).isError,true)
 env.APPROVED_SNAPSHOT_SHA256='0'.repeat(64)
 assert.equal((await status()).isError,true)
})
