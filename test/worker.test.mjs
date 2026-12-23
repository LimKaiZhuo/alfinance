import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import worker from '../dist/test/index.js'

const origin='https://pilot.example.invalid'
const email='owner@example.invalid'
const owner={'oai-authenticated-user-email':email,'oai-authenticated-user-id':'synthetic-owner'}
const cmd=(action,fields={})=>({action,requestId:crypto.randomUUID(),...fields})
function pilot(t) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(readFileSync('drizzle/0000_pilot.sql','utf8'))
  const objects = new Map()
  let failure
  const env={PILOT_OWNER:email,FICTIONAL_PILOT:'owner-only',
    DB:{prepare(sql) {
      const statement=db.prepare(sql)
      return {
        all:async()=>({results:statement.all()}),
        bind:(...args)=>({all:async()=>({results:statement.all(...args)}),run:async()=>{
          if (failure==='before') throw Error()
          const meta=statement.run(...args)
          if (failure==='after') throw Error()
          return {meta}
        }})
      }
    }},
    BUCKET:{
      async put(key,bytes,options) {
        assert.equal(options.onlyIf.etagDoesNotMatch,'*')
        if (!objects.has(key)) objects.set(key,bytes.slice())
      },
      async get(key) {
        const bytes = objects.get(key)
        return bytes && {arrayBuffer:async()=>bytes.slice().buffer}
      }
    }
  }
  const get=(path='/api/state',headers=owner)=>worker.fetch(new Request(origin+path,{headers}),env)
  const post=(command,headers=owner,source=origin)=>worker.fetch(new Request(origin+'/api/actions',
    {method:'POST',headers:{...headers,origin:source,'Content-Type':'application/json'},body:JSON.stringify(command)}),env)
  const run=async c=>{ const response=await post(c); assert.equal(response.status,200); return await response.json() }
  return {env,objects,get,post,run,fail:v=>failure=v}
}

test('Owner required for shell, assets, API and committed R2 files, including after sign out',async t=>{
  const p=pilot(t)
  const {state}=await p.run(cmd('receipt'))
  for (const headers of [{},{...owner,'oai-authenticated-user-email':'other@example.invalid'},
    {'oai-authenticated-user-email':email},{'oai-authenticated-user-id':'synthetic-owner'}]) {
    for (const path of ['/','/demo','/personal.html','/main.js','/api/state','/api/files/'+state.receipts[0].digest]) {
      const response=await p.get(path,headers)
      assert.equal(response.status,403)
      assert.match(response.headers.get('cache-control'),/no-store/)
      assert.deepEqual(await response.json(),{error:'Private pilot'})
    }
    assert.equal((await p.post(cmd('statement'),headers)).status,403)
  }
  const other={...owner,'oai-authenticated-user-id':'different'}
  assert.equal((await (await p.get('/api/state',other)).json()).receipts.length,0)
  assert.equal((await p.get('/api/files/'+state.receipts[0].digest,other)).status,404)
  delete p.env.FICTIONAL_PILOT
  assert.equal((await p.get()).status,403)
  p.env.FICTIONAL_PILOT='owner-only'
  assert.equal((await p.post(cmd('statement'),owner,'https://other.example.invalid')).status,403)
  delete p.env.PILOT_OWNER
  assert.equal((await p.get()).status,403)
})

test('Worker only accepts fixed examples, no raw records or arbitrary files',async t=>{
  const p=pilot(t)
  for(const fields of [{raw:'synthetic'},{document:{name:'synthetic'}},{extra:'x'.repeat(3000)}])
    assert.equal((await p.post(cmd('statement',fields))).status,400)
  assert.equal(p.objects.size,0)
  assert.equal((await p.get('/api/files/'+'0'.repeat(64))).status,404)
  assert.equal((await p.get('/fixtures/uob.json')).status,404)
  assert.match(await (await p.get('/demo')).text(),/Fictional demo/)
})

test('Receipt first, parallel retries, two equal amounts, exact link, reload, undo and stale denial',async t=>{
  const p=pilot(t)
  const r=cmd('receipt')
  const {state:waiting}=await p.run(r)
  assert.equal(waiting.cases[0].status,'waiting')
  assert.equal(waiting.lines.length,0)
  assert.equal((await p.run(r)).state.audit.length,1)
  assert.equal((await p.post({...r,action:'statement'})).status,409)
  const parallel=await Promise.all([p.run(cmd('statement')),p.run(cmd('statement'))])
  assert.equal(parallel.filter(v=>v.result.duplicate).length,1)
  let state=await (await p.get()).json()
  assert.equal(state.audit.length,2)
  assert.equal(state.statements[0].difference,0)
  const [a,b]=state.lines
  assert.equal(a.amount,b.amount)
  assert.notEqual(a.id,b.id)
  const m=state.cases.find(c=>c.kind==='match')
  const link=cmd('link',{caseId:m.id,revision:m.revision,lineId:b.id})
  await p.run(link)
  state=await (await p.get()).json()
  assert.equal(state.cases[0].choice,b.id)
  assert.equal((await p.post({...link,requestId:crypto.randomUUID()})).status,409)
  const undone=await p.run(cmd('undo',{caseId:m.id,revision:m.revision+1}))
  assert.equal(undone.state.cases[0].choice,null)
  const c=state.cases.find(x=>x.kind==='category')
  await p.run(cmd('classify',{caseId:c.id,revision:c.revision,category:'Shopping'}))
  assert.equal((await (await p.get()).json()).lines[2].category,'Shopping')
  for (const [obj,path] of [[state.receipts[0],'receipt.svg'],[state.statements[0],'uob.json']]) {
    const res=await p.get('/api/files/'+obj.digest)
    assert.equal(await res.text(),readFileSync('fixtures/'+path,'utf8'))
  }
})

test('Orphaned evidence stays private, lost acknowledgment retries once, corrupted bytes fail closed',async t=>{
  const p=pilot(t), r=cmd('receipt')
  p.fail('before')
  assert.equal((await p.post(r)).status,503)
  const [key]=p.objects.keys()
  const path='/api/files/'+key.split('/').at(-1)
  assert.equal((await p.get(path)).status,404)
  p.fail('after')
  assert.equal((await p.post(r)).status,503)
  p.fail(null)
  assert.equal((await p.run(r)).state.audit.length,1)
  assert.equal(p.objects.size,1)
  const {state}=await p.run(cmd('statement'))
  p.objects.get(key)[0]^=1
  assert.equal((await p.get(path)).status,503)
  assert.equal((await p.post(cmd('receipt'))).status,503)
  assert.equal((await p.post(cmd('statement'))).status,503)
  const m=state.cases[0]
  assert.equal((await p.post(cmd('link',{caseId:m.id,revision:m.revision,lineId:m.candidates[0]}))).status,503)
})

test('Retry IDs include no-op imports and subsequent replay verifies committed evidence',async t=>{
  const p=pilot(t), r=cmd('receipt'), duplicate=cmd('receipt')
  await p.run(r)
  assert.equal((await p.run(duplicate)).result.duplicate,true)
  assert.equal((await p.post({...duplicate,action:'statement'})).status,409)
  assert.equal((await p.run(duplicate)).state.audit.length,1)
  p.objects.clear()
  assert.equal((await p.get()).status,503)
  assert.equal((await p.post(r)).status,503)
})

test('A distinct identity cannot occupy the owner ledger or use a pinned pilot',async t=>{
  const p=pilot(t), wrong={...owner,'oai-authenticated-user-id':'different'}
  p.env.PILOT_OWNER_ID_HASH='0'.repeat(64)
  assert.equal((await p.get('/api/state',wrong)).status,403)
  assert.equal((await p.post(cmd('receipt'),wrong)).status,403)
})

test('Pinning switches the entry point and disables all earlier sample paths',async t=>{
  const p=pilot(t)
  const {state}=await p.run(cmd('receipt'))
  const file='/api/files/'+state.receipts[0].digest
  assert.equal((await p.get(file)).status,200)
  p.env.PILOT_OWNER_ID_HASH=createHash('sha256').update('pilot-v1/'+owner['oai-authenticated-user-id']).digest('hex')
  const page=await (await p.get('/')).text()
  assert.match(page,/Personal ledger/)
  assert.doesNotMatch(page,/main\.js|Fictional/)
  for (const path of ['/','/personal.html','/personal.js','/style.css','/seal.svg','/snapshot.mjs']) {
    assert.equal((await p.get(path)).status,200)
    assert.equal((await p.get(path,{})).status,403)
    assert.equal((await p.get(path,{...owner,'oai-authenticated-user-id':'other'})).status,403)
  }
  for (const path of ['/demo','/main.js','/api/state',file]) assert.equal((await p.get(path)).status,404)
  assert.equal((await p.post(cmd('receipt'))).status,404)
  assert.equal((await p.get('/api/personal')).status,503) // Missing personal tables, no sample fallback.
})

test('Broken event history fails closed',async t=>{
  const p=pilot(t)
  await p.run(cmd('receipt'))
  await p.run(cmd('statement'))
  const db=p.env.DB
  p.env.DB={prepare(sql) {return {bind:(...args)=>({async all(){
    const {results}=await db.prepare(sql).bind(...args).all()
    return {results:results.slice(1)}
  }})}}}
  assert.equal((await p.get()).status,503)
})

test('The default and old personal bookmarks remain empty with saved examples',async t=>{
  const p=pilot(t)
  await p.run(cmd('receipt'))
  await p.run(cmd('statement'))
  const before=await (await p.get()).json()
  assert.equal(before.audit.length,2)
  for(const path of ['/','/personal.html']) {
    const res=await p.get(path)
    assert.equal(res.status,200)
    assert.match(res.headers.get('cache-control'),/no-store/)
    const html=await res.text()
    assert.match(html,/Awaiting real-data import/)
    assert.doesNotMatch(html,/href="\/demo"/)
    assert.doesNotMatch(html,/<script|S\$|api\/state|api\/personal|Juniper Cafe|type="file"/)
  }
  assert.equal((await p.get('/api/personal')).status,403)
  assert.match(await (await p.get('/demo')).text(),/Exit demo/)
  assert.deepEqual((await (await p.get()).json()).audit,before.audit)
})
