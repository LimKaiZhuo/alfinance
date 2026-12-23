import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dedicated} from './dedicated-fixture.mjs'
import {saveDedicated,importDedicated} from '../tools/dedicated-drive.mjs'
import {driveV3,ReconnectRequired} from '../tools/drive-v3.mjs'
import {verifyReceiptRecovery} from '../tools/receipt-recovery.mjs'

test('Unverified recovery or editor resharing stops before any upload',async()=>{
  for(const change of [
    f=>f.context.ownerRecoveryVerified=false,
    f=>f.files.evidence.writersCanShare=true,
    f=>delete f.files.receipts.writersCanShare,
    f=>f.files.month.capabilities.canShare=true,
    f=>delete f.files.year.capabilities.canShare
  ]){
    const f=dedicated('evidence')
    change(f)
    assert.deepEqual(await saveDedicated(f),{status:'unconfirmed'})
    assert.deepEqual(f.calls,[])
  }
})
test('Unexpected upload owner or sharing capability prevents linkage',async()=>{
  for(const change of [x=>x.owners[0].permissionId='primary',x=>x.writersCanShare=true]){
    const f=dedicated('evidence'),create=f.adapter.create
    f.adapter.create=async(...args)=>{await create(...args);change(f.files[f.reservation.file])}
    assert.deepEqual(await saveDedicated(f),{status:'unconfirmed'})
    assert.deepEqual(f.calls,['create'])
  }
})
test('Token expiry and revocation require reconnect without retry or escalation on file denial',async()=>{
  for(const reason of [401,403,'invalid_grant']){
    const f=dedicated()
    let attempts=0
    f.adapter=driveV3(async()=>{
      attempts++
      if(typeof reason==='string')throw {code:reason,details:'never echo this'}
      return new Response('private error',{status:reason})
    })
    assert.deepEqual(await importDedicated(f),{status:reason===403?'unconfirmed':'reconnect'})
    assert.equal(attempts,1)
    assert.deepEqual(f.calls,[])
  }
})
test('Revoked session after create requires owner recheck of the reserved ID before linking',async()=>{
  const f=dedicated('evidence'),create=f.adapter.create
  f.adapter.create=async(...args)=>{await create(...args);throw new ReconnectRequired()}
  assert.deepEqual(await saveDedicated(f),{status:'reconnect'})
  assert.deepEqual(f.calls,['create'])
  f.reservation.fresh=false
  f.context.explicitConfirmation=false
  assert.deepEqual(await saveDedicated(f),{status:'unconfirmed'})
  f.context.explicitConfirmation=true
  assert.deepEqual(await saveDedicated(f),{status:'linked'})
  assert.deepEqual(f.calls,['create','link'])
})
test('Removing reader access to the single copy stops both metadata and media reads',async()=>{
  const f=dedicated()
  assert.deepEqual(await importDedicated(f),{status:'imported'})
  for(const id of ['imports','one'])f.files[id].permissions.splice(1)
  await assert.rejects(f.adapter.open('one'))
  assert.deepEqual(await importDedicated(f),{status:'unconfirmed'})
  assert.deepEqual(f.calls,['read','write'])
})

function archive(f){
  const {row,snapshot,hash,kind,date,extension,file:working}=f.reservation
  const link={row,snapshot,hash,kind,date,extension,file:working}
  const owner=f.policy.primary
  const pin={owner,root:'my-drive',chain:['private'],archive:'owner-copy',working,link}
  const privateItem=(id,parent)=>({id,parents:[parent],ownedByMe:true,owners:[{permissionId:owner}],
    permissions:[{id:owner,role:'owner',type:'user'}],shared:false,trashed:false,
    mimeType:'application/vnd.google-apps.folder'})
  const file={...privateItem(pin.archive,'private'),mimeType:'image/png',
    sha256Checksum:hash,size:String(f.bytes.length)}
  return {pin,folders:[privateItem('private',pin.root)],file,bytes:f.bytes.slice(),restored:{...link}}
}

test('Simulated independent archive survives working deletion, revoked access and loss of the Site',async()=>{
  const f=dedicated('evidence'),copy=archive(f)
  assert.equal(await verifyReceiptRecovery(copy),true)
  assert.deepEqual(await saveDedicated(f),{status:'linked'})
  f.files.private=copy.folders[0]
  f.files[copy.file.id]=copy.file
  for(const id of ['private','owner-copy']){
    await assert.rejects(f.adapter.open(id))
    await assert.rejects(f.adapter.create({parents:[id]},new Uint8Array()))
  }
  delete f.files[f.reservation.file]
  for(const id of ['evidence','year','month','receipts'])f.files[id].permissions.splice(1)
  await assert.rejects(f.adapter.metadata('evidence'))
  f.bytes.fill(0)
  assert.equal(await verifyReceiptRecovery(copy),true)
})
test('Reject shared ancestor, missing ACL, shortcut, original ID, damaged bytes or substituted row',async()=>{
  for(const change of [
    x=>x.folders[0].shared=true,x=>x.folders[0].permissions.push({role:'reader'}),
    x=>delete x.file.permissions,x=>x.file.shortcutDetails={},x=>x.file.parents=['evidence'],
    x=>x.file.id=x.pin.working,x=>x.file.owners[0].permissionId='dedicated',
    x=>x.bytes[0]++,x=>x.restored.row='f'.repeat(64),x=>x.restored.memo='unexpected'
  ]){
    const copy=archive(dedicated('evidence'))
    change(copy)
    assert.equal(await verifyReceiptRecovery(copy),false)
  }
})
