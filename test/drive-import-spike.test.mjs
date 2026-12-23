import {test} from 'node:test'
import assert from 'node:assert/strict'
import {importApproved} from '../tools/drive-import-spike.mjs'
import {fixture,checksum,standard} from './drive-fixture.mjs'

async function stopped(f){
  assert.deepEqual(await importApproved(f),{status:'unconfirmed'})
  assert.ok(!f.calls.includes('write'))
}
test('No access for nonowner, service, missing consent, broad scope, wrong Google account or caller-supplied ID',async()=>{
  for(const change of [
    f=>f.context.owner=checksum('another'),f=>f.context.trustedOwnerRequest=false,
    f=>f.context.explicitConfirmation=false,f=>f.context.googleOwner='another',
    f=>f.context.scopes.push('https://www.googleapis.com/auth/drive'),
    f=>f.args.file='outside',f=>f.args.url='https://example.invalid/',f=>f.policy.folders=[],
    f=>f.policy.folders.push('allowed'),f=>f.policy.bytes=2097153
  ]){
    const f=fixture()
    change(f)
    await stopped(f)
    assert.deepEqual(f.calls,[])
  }
})
test('Outside files, sibling backup tree, moved ancestors and incomplete permissions stop before bytes',async()=>{
  for(const change of [
    f=>f.one.parents=['outside'],f=>f.month.parents=['sibling-backups'],
    f=>f.allowed.parents=['other-root'],f=>f.one.parents.push('outside'),
    f=>f.one.id='substitute',f=>f.one.trashed=true,f=>f.allowed.shared=true,
    f=>f.month.driveId='team',f=>f.one.shortcutDetails={targetId:'another'},
    f=>f.one.permissions.push({type:'anyone'}),f=>delete f.month.permissions,
    f=>f.one.owners[0].permissionId='other',f=>f.one.capabilities.canDownload=false,
    f=>f.one.sha256Checksum=checksum('different'),f=>f.one.mimeType='application/pdf'
  ]){
    const f=fixture()
    change(f.files)
    await stopped(f)
    assert.ok(!f.calls.includes('read'))
  }
})
test('Moved or reshared during transfer, altered, oversized or invalid source and provider errors never commit',async()=>{
  for(const change of [
    f=>f.files.one.parents=['outside'],f=>f.files.allowed.shared=true,
    f=>f.files.month.version='3',f=>f.files.one.version='4',
  ]){
    const f=fixture()
    f.adapter.open=async()=>{change(f);return new Response(standard).body}
    await stopped(f)
  }
  for(const text of ['short',standard+' ',standard.replace('R01','R09')]){
    const f=fixture()
    f.adapter.open=async()=>new Response(text).body
    await stopped(f)
  }
  await stopped(fixture(JSON.stringify({...JSON.parse(standard),memo:'forbidden'})))
  const f=fixture()
  f.adapter.open=async()=>{throw Error('never echo provider detail')}
  await stopped(f)
})
test('Restricted import returns status only and duplicate retries add no rows',async()=>{
  const f=fixture()
  assert.deepEqual(await importApproved(f),{status:'imported'})
  assert.deepEqual(await importApproved(f),{status:'already imported'})
  assert.equal(f.calls.filter(x=>x==='write').length,1)
  f.commit=async()=>{throw Error('uncertain')}
  assert.deepEqual(await importApproved(f),{status:'unconfirmed'})
})
