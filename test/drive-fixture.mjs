import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {statementPacket} from './synthetic-packet.mjs'

export const checksum=s=>createHash('sha256').update(s).digest('hex')
export const standard=JSON.stringify(statementPacket())
export function fixture(text=standard){
  const owner=checksum('synthetic'), googleOwner='owner-1'
  const context={owner,googleOwner,scopes:['https://www.googleapis.com/auth/drive.file'],
    trustedOwnerRequest:true,explicitConfirmation:true}
  const policy={owner,googleOwner,folders:['allowed','month'],myDriveRoot:'root-id',
    digest:checksum(text),bytes:Buffer.byteLength(text),file:'one'}
  const path=[policy.myDriveRoot,...policy.folders,policy.file]
  const files=Object.fromEntries(path.slice(1).map((id,i)=>[id,{
    id,ownedByMe:true,trashed:false,shared:false,version:'2',parents:[path[i]],
    owners:[{permissionId:googleOwner}],permissions:[{id:googleOwner,type:'user',role:'owner'}],
    mimeType:'application/vnd.google-apps.folder'
  }]))
  Object.assign(files.one,{size:String(policy.bytes),sha256Checksum:policy.digest,
    mimeType:'application/octet-stream',capabilities:{canDownload:true}})
  const calls=[]
  const adapter={
    async metadata(id){calls.push('metadata');return structuredClone(files[id])},
    async open(id){calls.push('read');assert.equal(id,'one');return new Response(text).body}
  }
  const commit=async(raw,digest)=>{
    assert.equal(raw,standard)
    assert.equal(checksum(raw),digest)
    const duplicate=calls.includes('write')
    if(!duplicate) calls.push('write')
    return {duplicate,digest}
  }
  return {context,policy,files,calls,adapter,commit,args:{}}
}
