import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import worker from '../dist/server/index.js'

const email = 'owner@example.invalid'
const id = 'generated-owner'
const pin = createHash('sha256').update('pilot-v1/'+id).digest('hex')
const owner = {'oai-authenticated-user-email':email,'oai-authenticated-user-id':id}
const waiting = {PILOT_OWNER:email,FICTIONAL_PILOT:'owner-only'}
const pinned = {PILOT_OWNER:email,PILOT_OWNER_ID_HASH:pin}
const oldPaths=['/demo','/demo.html','/main.js','/api/state','/api/actions','/api/files/'+'a'.repeat(64),'/fixtures/uob.json']
const invoke=(env,path,headers=owner,method='GET')=>worker.fetch(new Request('https://example.invalid'+path,{method,headers}),env)

test('Production artifact contains no sample data, routes, object reader or sample event queries',async()=>{
  const bundle=readFileSync('dist/server/index.js','utf8')
  assert.doesNotMatch(bundle,/fictional-uob|Juniper Cafe|AF-731|\bportfolio\(|pilot_events|\b(?:env|bindings)\.BUCKET\b|\/demo|\/api\/state|\/api\/files|\/api\/actions|main\.js/i)
  assert.doesNotMatch(bundle,/BUCKET|syntheticPacket|test-extractor|statementPacket|synthetic-owner/)
  for(const env of [waiting,pinned]) {
    for(const path of oldPaths) assert.equal((await invoke(env,path)).status,404)
    assert.equal((await invoke(env,'/api/actions',owner,'POST')).status,404)
    for(const path of ['/','/personal.html']) {
      const r=await invoke(env,path)
      assert.equal(r.status,200)
      const page=await r.text()
      assert.doesNotMatch(page,/fiction|demo|sample|S\$/i)
      if(env===waiting) {
        assert.match(page,/Awaiting real-data import/)
        assert.doesNotMatch(page,/<script|type="file"/)
      } else assert.match(page,/finance\.js/)
    }
  }
  assert.equal((await invoke({...waiting,APPROVED_SNAPSHOT_SHA256:'0'.repeat(64)},'/')).status,403)
})

test('Independent simulated IDs and wrong emails denied before any storage across all production paths',async()=>{
  const env={...pinned,get DB(){ throw Error('premature storage access') }}
  for (const headers of [{},{...owner,'oai-authenticated-user-id':'another'},
       {...owner,'oai-authenticated-user-email':'other@example.invalid'},
       {'oai-authenticated-user-id':id},{'oai-authenticated-user-email':email}]) {
    for(const path of [...oldPaths,'/api/finance','/api/finance/import','/api/finance/decision','/finance.js','/finance.html','/','/personal.html','/personal.js','/snapshot.mjs','/style.css','/seal.svg',
      '/wash.svg','/birds.svg','/api/personal','/verify-owner','/evidence.js','/api/personal/evidence','/api/personal/check','/api/personal/import','/api/personal/undo']) {
      for(const method of ['GET','POST']) {
        const res=await invoke(env,path,headers,method)
        assert.equal(res.status,403)
        assert.match(res.headers.get('cache-control'),/no-store/)
        assert.deepEqual(await res.json(),{error:'Private ledger'})
      }
    }
  }
})
