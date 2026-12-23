import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { openApp } from '../src/app.mjs'
import { localServer, seedDemo } from '../server.mjs'

function sandbox(t) {
  const dir = mkdtempSync('.store-')
  const app = openApp(dir)
  const db = new DatabaseSync(join(dir,'local.sqlite'))
  t.after(()=>{ db.close(); app.close(); rmSync(dir,{recursive:true,force:true}) })
  const run = (action,fields={})=>app.execute({action,requestId:randomUUID(),...fields})
  return {dir,app,db,run}
}

test('Failed export enqueue rolls back the statement, journal, queue, request and audit', t=>{
  const {app,db,dir,run}=sandbox(t)
  run('receipt')
  const before=app.state()
  const requestId=randomUUID()
  db.exec(`CREATE TRIGGER fault BEFORE INSERT ON export_queue
    BEGIN SELECT RAISE(ABORT,'intentional fault'); END`)
  assert.throws(()=>run('statement',{requestId}),/intentional fault/)
  assert.deepEqual(app.state(),before)
  for(const table of ['postings','classifications','lines','statements'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0)
  for(const table of ['audit','requests','export_queue','objects'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,1)
  const objects=join(dir,'objects')
  writeFileSync(join(objects,'notes.txt'),'keep')
  const unrelated=createHash('sha256').update('unrelated').digest('hex')
  writeFileSync(join(objects,unrelated),'unrelated')
  const reopened=openApp(dir)
  try {
    assert.deepEqual(readdirSync(objects).sort(), [unrelated,before.receipts[0].digest,'notes.txt'].sort())
    assert.deepEqual(reopened.file(before.receipts[0].digest).bytes,readFileSync('fixtures/receipt.svg'))
  } finally {
    reopened.close()
  }
  db.exec('DROP TRIGGER fault')
  run('statement',{requestId})
  run('statement',{requestId})
  run('statement')
  assert.equal(db.prepare('SELECT count(*) AS n FROM postings').get().n,6)
  assert.equal(db.prepare('SELECT count(*) AS n FROM export_queue').get().n,2)
  assert.throws(()=>db.exec('DELETE FROM audit'),/immutable/i)
  assert.throws(()=>db.exec("UPDATE requests SET payload='x'"),/immutable/i)
})

test('Damaged originals block linking. Audit, export and link commit once on a retry',t=>{
  const {app,db,dir,run}=sandbox(t)
  run('receipt')
  run('statement')
  const before=app.state()
  const match=before.cases.find(c=>c.kind==='match')
  const cmd={caseId:match.id,lineId:before.lines[1].id,revision:match.revision,requestId:randomUUID()}
  for(const source of [before.receipts[0],before.statements[0]]){
    const path=join(dir,'objects',source.digest)
    const bytes=readFileSync(path)
    writeFileSync(path,'broken')
    assert.throws(()=>run('link',cmd),/integrity/)
    assert.deepEqual(app.state(),before)
    writeFileSync(path,bytes)
  }
  run('link',cmd)
  run('link',cmd)
  assert.equal(db.prepare('SELECT line_id AS id FROM links').get().id,before.lines[1].id)
  assert.equal(db.prepare('SELECT count(*) AS n FROM export_queue').get().n,3)
  assert.equal(app.state().audit.length,3)
  run('undo',{caseId:match.id,revision:match.revision+1})
  assert.equal(db.prepare('SELECT count(*) AS n FROM links').get().n,0)
  assert.deepEqual(app.state().lines,before.lines)
})

test('Local test session gates commands, state and original bytes. No arbitrary files',async t=>{
  const {app,run}=sandbox(t)
  run('receipt')
  run('statement')
  const server=localServer(app)
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  const page=await fetch(origin)
  const cookie=page.headers.get('set-cookie').split(';')[0]
  const state=app.state()
  const headers={cookie,origin,'Content-Type':'application/json'}
  const post={method:'POST',headers,body:JSON.stringify({action:'receipt',requestId:randomUUID()})}
  const guest=cookie.split('=')[0]+'=guest'
  for(const bad of ['', guest]){
    assert.equal((await fetch(origin+'/api/state',{headers:{cookie:bad}})).status,403)
    assert.equal((await fetch(origin+'/api/actions',{...post,headers:{...headers,cookie:bad}})).status,403)
  }
  for(const [source,fixture] of [[state.receipts[0],'receipt.svg'],[state.statements[0],'uob.json']]){
    const url=origin+'/api/files/'+source.digest
    assert.equal((await fetch(url)).status,403)
    assert.equal((await fetch(url,{headers:{cookie:guest}})).status,403)
    const original=await fetch(url,{headers})
    assert.deepEqual(Buffer.from(await original.arrayBuffer()),readFileSync('fixtures/'+fixture))
  }
  assert.equal((await fetch(origin+'/api/actions',{...post,headers:{...headers,origin:'https://example.invalid'}})).status,403)
  assert.equal((await fetch(origin+'/api/actions',{...post,body:JSON.stringify({action:'receipt',requestId:randomUUID(),amount:777})})).status,400)
  assert.equal((await fetch(origin+'/api/files/'+'a'.repeat(64),{headers})).status,404)
  assert.equal((await fetch(origin+'/fixtures/uob.json',{headers})).status,404)
  assert.deepEqual(app.state(),state)
})

test('Two loopback ports can share one host cookie jar without losing either session',async t=>{
  const jar = new Map()
  const origins = []
  for (let i=0;i<2;i++) {
    const {app,run} = sandbox(t)
    if (i===0) run('receipt')
    const server = localServer(app)
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    t.after(()=>server.close())
    const origin = 'http://127.0.0.1:'+server.address().port
    origins.push(origin)
    const shell = await fetch(origin)
    const [name,value] = shell.headers.get('set-cookie').split(';')[0].split('=')
    jar.set(name,value)
  }
  const cookie = Array.from(jar,([name,value])=>name+'='+value).join('; ')
  for (const [i,origin] of origins.entries()) {
    const response = await fetch(origin+'/api/state',{headers:{cookie}})
    assert.equal(response.status,200)
    assert.equal((await response.json()).receipts.length,i===0?1:0)
  }
})

test('Demo startup completes interrupted seeds without duplicating actions or replacing decisions',t=>{
  for (const first of ['receipt','statement']) {
    const {dir,run} = sandbox(t)
    run(first)
    const app = openApp(dir)
    try {
      seedDemo(app)
      const seeded = app.state()
      assert.equal(seeded.audit.length,2)
      assert.equal(seeded.receipts.length,1)
      assert.equal(seeded.statements.length,1)
      const match = seeded.cases.find(c=>c.kind==='match')
      run('link',{caseId:match.id,revision:match.revision,lineId:seeded.lines[1].id})
      const decided = app.state()
      seedDemo(app)
      assert.deepEqual(app.state(),decided)
    } finally {
      app.close()
    }
  }
})
