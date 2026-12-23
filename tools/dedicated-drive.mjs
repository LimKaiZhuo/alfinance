// Offline integration boundary, excluded from production. The host supplies one
// owner-confirmed operation, protected policy and a short-lived dedicated session.
// Never deserialize these capabilities or policy from a client or model.
import {ReconnectRequired,multipartLimit} from './drive-v3.mjs'
import {maxPacket} from '../src/snapshot.mjs'
import {readVerified} from './drive-import-spike.mjs'

const check=x=>{if(!x)throw Error()}
const valid=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(x)
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const folder='application/vnd.google-apps.folder'
const scope='https://www.googleapis.com/auth/drive.file'
const pathOK=ids=>ids.every(valid)&&new Set(ids).size===ids.length
const failure=e=>({status:e instanceof ReconnectRequired?'reconnect':'unconfirmed'})

export async function authorize({context:c,policy:p,adapter:a,args},operation){
  check(c?.trustedOwnerRequest===true && c.explicitConfirmation===true &&
    c.operation===operation && hash(p.owner) && c.owner===p.owner &&
    args && Object.getPrototypeOf(args)===Object.prototype && !Reflect.ownKeys(args).length &&
    pathOK([p.primary,p.delegate]) && pathOK([p.imports,p.evidence,p.file,...(p.backups?[p.backups]:[])]) &&
    c.scopes?.length===1 && Array.isArray(c.scopes) && c.scopes[0]===scope &&
    c.ownerAclVerified===true && await a.principal()===p.delegate)
}

// Shared roots are pinned independently. A delegate need not see the private
// parent of either root. All descendants require one exact, visible parent.
export async function inspect(a,p,id,parent,role,created=false){
  const f=await a.metadata(id)
  const owner=created?p.delegate:p.primary, other=created?p.primary:p.delegate
  const acl=f?.permissions
  check(f?.id===id && f.ownedByMe===created && f.shared===true && f.trashed===false &&
    !f.driveId && !f.shortcutDetails && !f.inheritedPermissionsDisabled &&
    typeof f.version==='string' && /^[1-9][0-9]*$/.test(f.version) &&
    (!parent || (Array.isArray(f.parents)&&f.parents.length===1&&f.parents[0]===parent)) &&
    Array.isArray(f.owners) && f.owners.length===1 && f.owners[0].permissionId===owner &&
    Array.isArray(acl) && acl.length===2 && acl.every(g=>g.type==='user'&&!g.deleted&&!g.pendingOwner) &&
    acl.some(g=>g.id===owner&&g.role==='owner') && acl.some(g=>g.id===other&&g.role===role))
  return f
}

async function source(a,p){
  const dir=await inspect(a,p,p.imports,null,'reader')
  const f=await inspect(a,p,p.file,p.imports,'reader')
  check(dir.mimeType===folder && dir.capabilities?.canAddChildren===false &&
    f.mimeType==='application/octet-stream' && f.capabilities?.canDownload===true &&
    f.capabilities.canEdit===false && f.size===String(p.bytes) && f.sha256Checksum===p.digest)
  return dir.version+'/'+f.version
}

export async function importDedicated(request){
  try{
    const {adapter:a,policy:p,commit}=request
    check(hash(p.digest)&&Number.isSafeInteger(p.bytes)&&p.bytes>0&&p.bytes<=maxPacket)
    await authorize(request,'import')
    const before=await source(a,p)
    const raw=await readVerified(await a.open(p.file),p)
    check(await a.principal()===p.delegate && await source(a,p)===before)
    // The host rechecks the approval, commits atomically, then reads back D1.
    const result=await commit(raw,p.digest)
    check(result.digest===p.digest && typeof result.duplicate==='boolean' && result.readback===raw)
    return {status:result.duplicate?'already imported':'imported'}
  }catch(e){return failure(e)}
}

export async function destination(a,p,r){
  const names=['Evidence',r.date.slice(0,4),r.date.slice(5,7),r.kind+'s']
  let parent=null
  for(const [i,id] of [p.evidence,...r.folders].entries()){
    const f=await inspect(a,p,id,parent,'writer')
    check(f.mimeType===folder && f.name===names[i] && f.capabilities?.canAddChildren===true &&
      f.capabilities.canShare===false && f.writersCanShare===false)
    parent=id
  }
  return parent
}

// The host first reserves a Google-generated ID against the active D1 row
// and digest. Reuse that reservation across failures. Never update any file.
// Only accept bytes after the host has reviewed and re-encoded an image.
export async function saveDedicated(request){
  try{
    const {adapter:a,policy:p,reservation:r,bytes,link}=request
    await authorize(request,'evidence')
    check(request.context.ownerRecoveryVerified===true && request.context.reviewedImage===true && r.owner===p.owner &&
      hash(r.snapshot)&&hash(r.row)&&hash(r.hash)&&r.snapshot===p.digest &&
      ['Receipt','Statement'].includes(r.kind)&&['jpg','png'].includes(r.extension)&&
      /^20\d\d-\d\d-\d\d$/.test(r.date)&&new Date(r.date).toISOString().slice(0,10)===r.date &&
      Array.isArray(r.folders)&&r.folders.length===3 && pathOK([p.imports,p.file,p.evidence,...(p.backups?[p.backups]:[]),...r.folders,r.file]) &&
      /^(?=.*[a-zA-Z])[a-zA-Z0-9_-]{20,100}$/.test(r.file)&&
      bytes instanceof Uint8Array&&bytes.length>0&&bytes.length<=multipartLimit)
    const data=new Uint8Array(bytes)
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('')
    check(digest===r.hash)
    const parent=await destination(a,p,r)
    const mimeType=r.extension==='jpg'?'image/jpeg':'image/png'
    const name=r.date+'-'+r.kind+'-'+digest+'.'+r.extension
    if(r.fresh===true){
      try{await a.create({id:r.file,parents:[parent],name,mimeType},data)}
      catch(e){
        if(e instanceof ReconnectRequired)throw e
        // Check an uncertain result only through the reserved ID.
      }
    }
    const f=await inspect(a,p,r.file,parent,'writer',true)
    check(f.writersCanShare===false && f.mimeType===mimeType && f.name===name && f.size===String(data.length) &&
      f.sha256Checksum===digest && await a.principal()===p.delegate &&
      await destination(a,p,r)===parent)
    const result=await link({file:r.file,row:r.row,snapshot:r.snapshot,kind:r.kind,
      date:r.date,extension:r.extension,hash:r.hash})
    check(typeof result.duplicate==='boolean')
    return {status:result.duplicate?'already linked':'linked'}
  }catch(e){return failure(e)}
}
