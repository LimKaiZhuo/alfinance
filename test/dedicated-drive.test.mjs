import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dedicated} from './dedicated-fixture.mjs'
import {saveDedicated,importDedicated} from '../tools/dedicated-drive.mjs'

const denied={status:'unconfirmed'}
test('Simulated principal cannot read an off-app private file or create outside Evidence',async()=>{
  const {adapter:a,calls}=dedicated()
  await assert.rejects(a.open('decoy'))
  await assert.rejects(a.metadata('outside'))
  for(const id of ['outside','imports'])await assert.rejects(a.create({parents:[id]},new Uint8Array()))
  assert.deepEqual(calls,[])
})
test('Require separate principal, verified ACL, owner approval bound to operation and drive.file only',async()=>{
  for(const op of ['import','evidence'])for(const mutate of [
    f=>f.adapter.principal=async()=>f.policy.primary,
    f=>f.policy.delegate=f.policy.primary,
    f=>f.context.scopes.push('https://www.googleapis.com/auth/drive'),
    f=>f.context.ownerAclVerified=false,f=>f.context.trustedOwnerRequest=false,
    f=>f.context.owner='nonowner',f=>f.context.operation='other',f=>f.context.explicitConfirmation=false,
    f=>f.args.file='decoy'
  ]){
    const f=dedicated(op)
    mutate(f)
    assert.deepEqual(await (op==='import'?importDedicated:saveDedicated)(f),denied)
    assert.deepEqual(f.calls,[])
  }
})
test('Imported data must stay in approved reader folder and match exact readback',async()=>{
  for(const mutate of [
    f=>f.files.one.parents=['outside'],f=>f.files.imports.permissions[1].role='writer',
    f=>f.files.one.permissions.push({type:'anyone'}),f=>delete f.files.one.permissions,
    f=>f.files.one.shortcutDetails={},f=>f.files.one.capabilities.canEdit=true,
    f=>f.files.one.sha256Checksum='changed',f=>f.files.one.owners[0].permissionId='other'
  ]){
    const f=dedicated()
    mutate(f)
    assert.deepEqual(await importDedicated(f),denied)
    assert.deepEqual(f.calls,[])
  }
  const f=dedicated(),open=f.adapter.open
  f.adapter.open=async id=>{f.files.one.version='2';return open(id)}
  assert.deepEqual(await importDedicated(f),denied)
  assert.deepEqual(f.calls,['read'])
  f.adapter.open=open
  f.commit=async()=>({digest:f.policy.digest,duplicate:false,readback:'mismatch'})
  assert.deepEqual(await importDedicated(f),denied)
})
test('Deny moved destination even with writer permission, extra grantees, invalid review or wrong bytes',async()=>{
  for(const mutate of [
    f=>f.files.year.parents=['outside'],f=>f.files.month.parents=['imports'],
    f=>f.files.receipts.name='Statements',f=>f.files.month.name='02',
    f=>f.files.year.permissions.push({id:'extra',role:'reader',type:'user'}),
    f=>f.files.evidence.capabilities.canAddChildren=false,f=>f.files.month.shortcutDetails={},
    f=>f.context.reviewedImage=false,f=>f.bytes[0]++,f=>f.bytes=new Uint8Array(8388609),
    f=>f.reservation.extension='pdf',f=>f.reservation.snapshot='wrong',f=>f.reservation.date='2026-02-31'
  ]){
    const f=dedicated('evidence')
    mutate(f)
    assert.deepEqual(await saveDedicated(f),denied)
    assert.deepEqual(f.calls,[])
  }
})
test('Lost response and retry reuse one immutable file and exact link, no expense',async()=>{
  const f=dedicated('evidence'),create=f.adapter.create
  f.adapter.create=async(...args)=>{await create(...args);throw Error('lost')}
  assert.deepEqual(await saveDedicated(f),{status:'linked'})
  const x=f.files[f.reservation.file]
  assert.equal(x.name,'2026-01-02-Receipt-'+f.reservation.hash+'.png')
  assert.deepEqual(x.parents,['receipts'])
  f.reservation.fresh=false
  assert.deepEqual(await saveDedicated(f),{status:'already linked'})
  assert.deepEqual(f.calls,['create','link'])
})
test('Failed write, changed ancestry, ACL or mismatched reserved object never links',async()=>{
  for(const mutate of [
    (f,x)=>x.parents=['outside'],(f,x)=>x.sha256Checksum='altered',
    (f,x)=>x.permissions.push({type:'anyone'}),f=>f.files.year.parents=['outside'],null
  ]){
    const f=dedicated('evidence'),create=f.adapter.create
    f.adapter.create=async(...args)=>{
      if(!mutate)throw Error('private provider error')
      await create(...args)
      mutate(f,f.files[f.reservation.file])
    }
    assert.deepEqual(await saveDedicated(f),denied)
    assert.ok(!f.calls.includes('link'))
  }
})
test('An exact owner import replays without a second write',async()=>{
  const f=dedicated()
  assert.deepEqual(await importDedicated(f),{status:'imported'})
  assert.deepEqual(await importDedicated(f),{status:'already imported'})
  assert.equal(f.calls.filter(x=>x==='write').length,1)
})

import {driveV3} from '../tools/drive-v3.mjs'
import {standard} from './drive-fixture.mjs'
test('Fixed Drive v3 transport with fake HTTP refuses partial ACL and arbitrary paths',async()=>{
  const f=dedicated(),requests=[]
  let partial=true
  const a=driveV3(async(url,o)=>{
    const u=new URL(url)
    assert.equal(u.origin,'https://www.googleapis.com')
    assert.equal(o.redirect,'error')
    assert.equal(o.credentials,'omit')
    requests.push(u.pathname)
    if(u.pathname.endsWith('/about'))return Response.json({user:{permissionId:f.policy.delegate}})
    const [,id,acl]=u.pathname.split('/files/')
      .flatMap((x,i)=>i?x.split('/'):[x])
    if(acl)return Response.json({permissions:f.files[id].permissions,nextPageToken:partial?'more':undefined})
    if(u.searchParams.has('alt'))return new Response(standard)
    return Response.json(f.files[id])
  })
  f.adapter=a
  await assert.rejects(a.open('../outside'))
  assert.equal(requests.length,0)
  assert.deepEqual(await importDedicated(f),denied)
  assert.equal(f.calls.length,0)
  partial=false
  assert.deepEqual(await importDedicated(f),{status:'imported'})
})
test('Drive create uses generated ID, one parent, no update or permission grant',async()=>{
  const f=dedicated('evidence'),r=f.reservation
  let writes=0
  const a=driveV3(async(url,o)=>{
    const u=new URL(url)
    if(u.pathname.endsWith('generateIds'))return Response.json({ids:[r.file]})
    assert.equal(u.pathname,'/upload/drive/v3/files')
    assert.equal(o.method,'POST')
    const meta=JSON.parse((await o.body.text()).split('\r\n')[3])
    assert.deepEqual(meta.parents,['receipts'])
    assert.equal(meta.id,r.file)
    assert.deepEqual(Object.keys(meta).sort(),['id','mimeType','name','parents','writersCanShare'])
    assert.equal(meta.writersCanShare,false)
    writes++
    return Response.json({id:meta.id})
  })
  const id=await a.reserve()
  await a.create({id,name:r.date+'-Receipt-'+r.hash+'.png',parents:['receipts'],mimeType:'image/png'},f.bytes)
  assert.equal(writes,1)
})

test('Changing the original Node buffer during folder checks cannot alter reviewed bytes',async()=>{
  const f=dedicated('evidence'),read=f.adapter.metadata
  f.bytes=Buffer.from(f.bytes)
  f.adapter.metadata=async id=>{f.bytes[0]=0;return read(id)}
  assert.deepEqual(await saveDedicated(f),{status:'linked'})
  assert.equal(f.files[f.reservation.file].sha256Checksum,f.reservation.hash)
})
