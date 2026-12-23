// Narrow transport for a host-provided dedicated Google session. Never use
// browser cookies. No credentials, endpoint selection or OAuth flow here.
const base='https://www.googleapis.com/drive/v3/'
const fields='id,name,parents,owners(permissionId),ownedByMe,shared,writersCanShare,trashed,driveId,shortcutDetails,inheritedPermissionsDisabled,version,mimeType,size,sha256Checksum,capabilities(canAddChildren,canShare,canEdit,canDownload)'
const path=id=>{
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(id))throw Error()
  return base+'files/'+id
}
// A token broker may signal revoked consent. File-level 403s are not
// a reason to request further OAuth scopes or reconnect automatically.
export class ReconnectRequired extends Error {}
export function driveV3(authenticatedFetch){
  async function request(url,options={}){
    let res
    try{res=await authenticatedFetch(url,{redirect:'error',credentials:'omit',cache:'no-store',
      referrerPolicy:'no-referrer',signal:AbortSignal.timeout(30000),...options})}
    catch(error){
      if(error?.code==='invalid_grant')throw new ReconnectRequired()
      throw Error()
    }
    if(res.status===401){
      await res.body?.cancel().catch(()=>{})
      throw new ReconnectRequired()
    }
    if(!res.ok||res.redirected){await res.body?.cancel();throw Error()}
    return res
  }
  const json=async url=>(await request(url)).json()
  return {
    async principal(){return (await json(base+'about?fields=user(permissionId)')).user.permissionId},
    async metadata(id){
      const url=path(id)
      const f=await json(url+'?fields='+fields)
      // files.permissions may be unavailable to a viewer. Reject incomplete
      // or paginated results. Independently verify the owner-side ACL too.
      const acl=await json(url+'/permissions?fields=nextPageToken,permissions(id,type,role,deleted,pendingOwner)&pageSize=100')
      if(acl.nextPageToken||!Array.isArray(acl.permissions))throw Error()
      return {...f,permissions:acl.permissions}
    },
    async open(id){return (await request(path(id)+'?alt=media')).body},
    async reserve(){
      const {ids}=await json(base+'files/generateIds?count=1&space=drive&type=files')
      if(!Array.isArray(ids)||ids.length!==1)throw Error()
      path(ids[0])
      return ids[0]
    },
    async create({id,name,mimeType,parents},data){
      path(id)
      if(!Array.isArray(parents)||parents.length!==1||!['image/png','image/jpeg'].includes(mimeType)||
        !(data instanceof Uint8Array)||!data.length||data.length>8*1024*1024||
        !/^20\d\d-\d\d-\d\d-(Receipt|Statement)-[a-f0-9]{64}\.(jpg|png)$/.test(name))throw Error()
      path(parents[0])
      const boundary='af-'+crypto.randomUUID()
      const body=new Blob(['--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n',
        JSON.stringify({id,name,mimeType,parents,writersCanShare:false}),'\r\n--'+boundary+'\r\nContent-Type: '+mimeType+'\r\n\r\n',
        data,'\r\n--'+boundary+'--\r\n'])
      const response=await request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
        {method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})
      if((await response.json()).id!==id)throw Error()
    }
  }
}
