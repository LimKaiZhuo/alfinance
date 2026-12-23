import {fixture,checksum,standard} from './drive-fixture.mjs'

// Simulated provider ACL distinct from the application checks. No network.
export function dedicated(operation='import'){
  const base=fixture()
  const {owner,bytes:size,digest}=base.policy
  const primary='primary',delegate='dedicated'
  const policy={owner,bytes:size,digest,primary,delegate,imports:'imports',evidence:'evidence',file:'one'}
  const context={...base.context,ownerAclVerified:true,reviewedImage:true,ownerRecoveryVerified:true,operation}
  delete context.googleOwner
  const bytes=new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'))
  const reservation={owner,hash:checksum(bytes),row:JSON.parse(standard).rows[0].id,snapshot:digest,
    kind:'Receipt',date:'2026-01-02',extension:'png',file:'synthetic-reservation-id',fresh:true,
    folders:['year','month','receipts']}
  const files=Object.create(null), calls=base.calls
  function item(id,name,parent,role,created=false){
    const acl=[{type:'user',id:created?delegate:primary,role:'owner'}]
    if(role)acl.push({type:'user',id:created?primary:delegate,role})
    return files[id]={id,name,parents:parent?[parent]:[],ownedByMe:created,trashed:false,
      shared:!!role,version:'1',permissions:acl,owners:[{permissionId:acl[0].id}],
      mimeType:'application/vnd.google-apps.folder',writersCanShare:false,capabilities:{canShare:created,canAddChildren:role==='writer'}}
  }
  item('imports','Imports',null,'reader')
  Object.assign(item('one','Approved','imports','reader'),{
    mimeType:'application/octet-stream',size:String(size),sha256Checksum:digest,
    capabilities:{canDownload:true,canEdit:false}})
  item('evidence','Evidence',null,'writer')
  item('year','2026','evidence','writer')
  item('month','01','year','writer')
  item('receipts','Receipts','month','writer')
  item('outside','Private',null,null)
  item('decoy','Unshared','outside',null)
  function permission(id,write=false){
    const role=files[id]?.permissions?.find(g=>g.id===delegate)?.role
    if(!role || (write&&role==='reader'))throw Error('Denied')
  }
  const adapter={
    async principal(){return delegate},
    async metadata(id){permission(id);return structuredClone(files[id])},
    async open(id){permission(id);calls.push('read');return new Response(standard).body},
    async create({id,name,parents:[parent],mimeType},data){
      permission(parent,true)
      if(files[id])throw Error('Conflict')
      calls.push('create')
      Object.assign(item(id,name,parent,'writer',true),{mimeType,size:String(data.length),sha256Checksum:checksum(data)})
    }
  }
  const commit=async(raw,h)=>({...await base.commit(raw,h),readback:standard})
  const link=async()=>{const duplicate=calls.includes('link');if(!duplicate)calls.push('link');return {duplicate}}
  return {context,policy,files,adapter,commit,link,args:{},bytes,reservation,calls}
}
