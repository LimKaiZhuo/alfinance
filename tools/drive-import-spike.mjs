// Offline design experiment, excluded from the Site build. No credentials,
// transport, OAuth client, route, MCP declaration or live storage here.
// The host must supply trusted owner context and protected IDs, never user input.
import {inspectPacket,maxPacket} from '../src/snapshot.mjs'

const requireTrue=x=>{if(!x)throw Error()}
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(x)
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const folderType='application/vnd.google-apps.folder'
const scope='https://www.googleapis.com/auth/drive.file'

async function verifyLocation(adapter,policy) {
  const versions=[]
  let parent=policy.myDriveRoot
  for(const fileId of [...policy.folders,policy.file]){
    const f=await adapter.metadata(fileId)
    const p=f?.permissions
    // A shared folder, missing ACL, shortcut, alternate owner, or a moved
    // object invalidates approval. Names and Picker views are irrelevant.
    requireTrue(f?.id===fileId && f.ownedByMe===true && f.shared===false &&
      f.trashed===false && !f.driveId && !f.shortcutDetails &&
      Array.isArray(f.parents) && f.parents.length===1 && f.parents[0]===parent &&
      Array.isArray(f.owners) && f.owners.length===1 &&
      f.owners[0].permissionId===policy.googleOwner &&
      Array.isArray(p) && p.length===1 && p[0].id===policy.googleOwner &&
      p[0].type==='user' && p[0].role==='owner' && !p[0].deleted &&
      typeof f.version==='string' && /^[1-9][0-9]*$/.test(f.version))
    if(fileId===policy.file) {
      requireTrue(f.mimeType==='application/octet-stream' && f.capabilities?.canDownload===true &&
        f.size===String(policy.bytes) && f.sha256Checksum===policy.digest)
    } else requireTrue(f.mimeType===folderType)
    versions.push(f.version)
    parent=fileId
  }
  return versions
}

export async function readVerified(stream,policy) {
  const reader=stream.getReader()
  const data=new Uint8Array(policy.bytes)
  let offset=0
  try {
    for(;;) {
      const {done,value}=await reader.read()
      if(done) break
      requireTrue(value instanceof Uint8Array && value.length && offset+value.length<=policy.bytes)
      data.set(value,offset)
      offset+=value.length
    }
    requireTrue(offset===policy.bytes)
    const bytes=await crypto.subtle.digest('SHA-256',data)
    requireTrue(Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')===policy.digest)
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data)
    requireTrue(inspectPacket(JSON.parse(raw))===raw)
    return raw
  } catch {
    await reader.cancel().catch(()=>{})
    throw Error()
  } finally {
    data.fill(0)
    reader.releaseLock()
  }
}

// Only a no-argument import of one reviewed file is modeled. No per-call file
// selector, arbitrary proxy, model-visible bearer URL or response containing data.
export async function importApproved({context,policy,args,adapter,commit}) {
  try {
    requireTrue(context?.trustedOwnerRequest===true && context.explicitConfirmation===true &&
      hash(policy.owner) && context.owner===policy.owner &&
      args && Object.getPrototypeOf(args)===Object.prototype && !Reflect.ownKeys(args).length &&
      id(policy.googleOwner) && context.googleOwner===policy.googleOwner &&
      Array.isArray(context.scopes) && context.scopes.length===1 && context.scopes[0]===scope)
    requireTrue(Array.isArray(policy.folders) && policy.folders.length>=1 && policy.folders.length<=8 &&
      hash(policy.digest) && Number.isSafeInteger(policy.bytes) && policy.bytes>0 && policy.bytes<=maxPacket)
    const path=[policy.myDriveRoot,...policy.folders,policy.file]
    requireTrue(path.every(id) && new Set(path).size===path.length)
    const before=await verifyLocation(adapter,policy)
    const raw=await readVerified(await adapter.open(policy.file),policy)
    const after=await verifyLocation(adapter,policy)
    requireTrue(before.every((value,i)=>value===after[i]))
    // The real committer would recheck the pin and approval and enforce D1
    // active/retired invariants. Never synthesize browser identity headers.
    const saved=await commit(raw,policy.digest)
    requireTrue(saved?.digest===policy.digest && typeof saved.duplicate==='boolean')
    return {status:saved.duplicate?'already imported':'imported'}
  } catch {
    // A timeout can happen after commit. Do not auto-retry.
    return {status:'unconfirmed'}
  }
}
