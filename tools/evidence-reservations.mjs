// Private candidate. The host supplies the verified redacted image, pinned
// destination and explicit owner confirmation. No automatic replay or deletion.
import {saveDedicated,authorize,destination} from './dedicated-drive.mjs'
import {multipartLimit,ReconnectRequired} from './drive-v3.mjs'

const check=ok=>{if(!ok)throw Error()}
export async function recordWorkingImage({db,adapter,policy,context,args,review,bytes}){
  try{
    const request={adapter,policy,context,args}
    await authorize(request,'evidence')
    check(context.reviewedImage===true&&context.ownerRecoveryVerified===true&&
      Object.keys(review).sort().join() === 'date,extension,folders,hash,kind,row,snapshot'&&
      Array.isArray(review.folders)&&review.folders.length===3&&
      review.folders.every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(x))&&
      new Set([policy.imports,policy.evidence,policy.file,...(policy.backups?[policy.backups]:[]),...review.folders]).size===
        (policy.backups?7:6)&&review.snapshot===policy.digest&&
      [review.row,review.snapshot,review.hash].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))&&
      ['Receipt','Statement'].includes(review.kind)&&['jpg','png'].includes(review.extension)&&
      /^20\d\d-\d\d-\d\d$/.test(review.date)&&new Date(review.date).toISOString().slice(0,10)===review.date&&
      bytes instanceof Uint8Array&&bytes.length>0&&bytes.length<=multipartLimit)
    const copy=new Uint8Array(bytes),r=structuredClone(review)
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',copy)),x=>x.toString(16).padStart(2,'0')).join('')
    check(hash===r.hash)
    const owner=policy.owner,folder=await destination(adapter,policy,r)
    const key=[owner,r.snapshot,r.hash]
    const existing=()=>db.prepare('SELECT * FROM evidence_reservation WHERE owner_hash=? AND snapshot=? AND image_hash=?').bind(...key).first()
    let held=await existing(),fresh=false
    if(!held){
      const file=await adapter.reserve()
      check(typeof file==='string'&&/^(?=.*[a-zA-Z])[a-zA-Z0-9_-]{20,100}$/.test(file))
      const added=await db.prepare(`INSERT INTO evidence_reservation
        SELECT owner_hash,digest,row_id,?,?,?,?,?,?,? FROM active_ledger a
        WHERE owner_hash=? AND digest=? AND row_id=? AND NOT EXISTS(
          SELECT 1 FROM evidence_links l WHERE l.owner_hash=a.owner_hash AND l.snapshot=a.digest
          AND (l.image_hash=? OR l.file_id=?))
        ON CONFLICT DO NOTHING RETURNING file_id`)
        .bind(r.hash,file,folder,r.date,r.kind,r.extension,new Date().toISOString(),
          owner,r.snapshot,r.row,r.hash,file).all()
      check(added.success)
      held=await existing()
      fresh=added.results.length===1&&held?.file_id===file
    }
    check(held?.row_id===r.row&&held.folder_id===folder&&held.document_date===r.date&&
      held.kind===r.kind&&held.extension===r.extension)
    const active=await db.prepare('SELECT 1 FROM active_ledger WHERE owner_hash=? AND digest=? AND row_id=?')
      .bind(owner,r.snapshot,r.row).first()
    check(active)
    const reservation={...r,owner,file:held.file_id,fresh}
    // On uncertain completion the retry only inspects the old ID. A missing
    // object requires owner reconciliation through the unresolved queue.
    return await saveDedicated({...request,reservation,bytes:copy,link:async()=>{
      const [written,proof]=await db.batch([
        db.prepare(`INSERT INTO evidence_links
          SELECT r.owner_hash,r.image_hash,r.file_id,r.document_date,r.kind,r.extension,r.snapshot,r.row_id,?
          FROM evidence_reservation r JOIN active_projection a ON a.owner_hash=r.owner_hash AND a.digest=r.snapshot
          WHERE r.owner_hash=? AND r.snapshot=? AND r.image_hash=? AND r.file_id=?
          ON CONFLICT DO NOTHING RETURNING row_id`).bind(new Date().toISOString(),...key,held.file_id),
        db.prepare(`INSERT INTO evidence_proof
          SELECT l.owner_hash,l.snapshot,l.image_hash,l.row_id FROM evidence_links l
          JOIN active_projection a ON a.owner_hash=l.owner_hash AND a.digest=l.snapshot
          WHERE l.owner_hash=? AND l.snapshot=? AND l.image_hash=? AND l.file_id=? AND l.row_id=?
            AND l.document_date=? AND l.kind=? AND l.extension=?
            AND NOT EXISTS(SELECT 1 FROM evidence_proof p WHERE p.owner_hash=l.owner_hash
              AND p.snapshot=l.snapshot AND p.image_hash=l.image_hash)
          ON CONFLICT DO NOTHING`).bind(...key,held.file_id,r.row,r.date,r.kind,r.extension)
      ])
      check(written.success&&proof.success)
      const verified=await db.prepare(`SELECT 1 FROM evidence_proof p JOIN active_projection a
        ON a.owner_hash=p.owner_hash AND a.digest=p.snapshot JOIN evidence_links l
        ON l.owner_hash=p.owner_hash AND l.snapshot=p.snapshot AND l.image_hash=p.image_hash
        WHERE p.owner_hash=? AND p.snapshot=? AND p.image_hash=? AND p.row_id=? AND l.file_id=?`)
        .bind(...key,r.row,held.file_id).first()
      check(verified)
      return {duplicate:written.results.length===0}
    }})
  }catch(e){return {status:e instanceof ReconnectRequired?'reconnect':'unconfirmed'}}
}
