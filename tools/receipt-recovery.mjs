// Owner-side only, excluded from the Worker and the dedicated session.
// Supply independently obtained primary-account metadata and the restored
// redacted image, never a shortcut, URL, live Site assertion or OAuth token.
const identifier=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(x)
const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
const folder='application/vnd.google-apps.folder'
const check=ok=>{if(!ok)throw Error()}

export function privateArchiveItem({pin,folders,file}){
  try{
    const {owner,root,chain,archive,working}=pin
    check(identifier(owner)&&Array.isArray(chain)&&chain.length>0&&chain.length<=8)
    const ids=[root,...chain,archive,working]
    check(ids.every(identifier)&&new Set(ids).size===ids.length)
    check(Array.isArray(folders)&&folders.length===chain.length)
    for(const [i,f] of [...folders,file].entries()){
      const grant=f.permissions?.[0]
      check(f.id===ids[i+1]&&f.parents?.length===1&&f.parents[0]===ids[i]&&
        f.ownedByMe===true&&f.owners?.length===1&&f.owners[0].permissionId===owner&&
        f.shared===false&&f.trashed===false&&!f.shortcutDetails&&!f.driveId&&
        f.permissions?.length===1&&grant.type==='user'&&grant.role==='owner'&&
        grant.id===owner&&!grant.deleted&&!grant.pendingOwner)
      if(i<folders.length)check(f.mimeType===folder)
    }
    return true
  }catch{return false}
}

export async function verifyReceiptRecovery({pin,restored,folders,file,bytes}){
  try{
    const {working,link}=pin
    check(privateArchiveItem({pin,folders,file}))
    // The owner retains this mapping outside the Site and checks it against
    // an independent manifest. Never trust filenames or a live row alone.
    const keys=['date','extension','file','hash','kind','row','snapshot']
    for(const record of [link,restored]){
      check(Object.keys(record).sort().join()===keys.join()&&
        keys.every(k=>typeof record[k]==='string'&&record[k]===link[k]))
    }
    check(link.file===working&&[link.hash,link.snapshot,link.row].every(digest)&&
      ['Receipt','Statement'].includes(link.kind)&&['jpg','png'].includes(link.extension)&&
      /^20\d\d-\d\d-\d\d$/.test(link.date)&&new Date(link.date).toISOString().slice(0,10)===link.date)
    check(bytes instanceof Uint8Array&&bytes.length>0&&bytes.length<=8388608&&
      file.size===String(bytes.length)&&file.sha256Checksum===link.hash&&
      file.mimeType===(link.extension==='png'?'image/png':'image/jpeg'))
    const hash=await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))
    return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')===link.hash
  }catch{return false}
}
