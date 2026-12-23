// Runs outside the application in a trusted owner environment. Inputs are
// obtained independently from the primary account, never from a Site session.
// No cloud writer, OAuth credentials, console output or production restore.
import {privateArchiveItem,verifyReceiptRecovery} from './receipt-recovery.mjs'
import {checkDatabase,ownerLineage,sha256} from './database-backup.mjs'

const check=ok=>{if(!ok)throw Error('Independent recovery unavailable')}

export async function checkOwnerArchive({owner,primary,approval,archive,receipts}){
  try{
    // The owner copies a complete validated logical file. Segmented versions
    // must be assembled first. Keep the approval separately from these bytes.
    check(archive.pin.owner===primary&&privateArchiveItem(archive))
    const {file,bytes}=archive
    check(bytes instanceof Uint8Array&&file.size===String(bytes.length)&&
      file.mimeType==='application/octet-stream'&&file.sha256Checksum===approval.hash)
    const data=await checkDatabase(bytes,approval.hash)
    check(data.lineage===await ownerLineage(owner)&&data.lineage===approval.lineage&&
      data.revision===approval.revision&&data.captured===approval.captured)
    const retired=data.versions.filter(v=>v.retired!==null).map(v=>v.digest).sort()
    check(JSON.stringify(retired)===JSON.stringify(approval.retired))
    check(Array.isArray(receipts)&&receipts.length===data.links.length)
    const byLink=new Map(receipts.map(item=>[item.pin.link.snapshot+'/'+item.pin.link.hash,item]))
    const ids=new Set([file.id])
    for(const {snapshot,row,hash,file:working,date,kind,extension} of data.links){
      const item=byLink.get(snapshot+'/'+hash)
      check(item?.pin.owner===primary&&!ids.has(item.file.id))
      check(await verifyReceiptRecovery({...item,restored:{snapshot,row,hash,file:working,date,kind,extension}}))
      ids.add(item.file.id)
    }
    check(await sha256(bytes)===approval.hash)
    return {status:'verified'}
  }catch{return {status:'unverified'}}
}
