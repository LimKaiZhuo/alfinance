// Decode only single-frame, metadata-minimized JPEG/PNG. Encode a clean
// pixel-only copy. Never offer the source file as a Drive download.
function dimensions(bytes,extension) {
  const view=new DataView(bytes.buffer)
  if(extension==='png'){
    if(view.getBigUint64(0)!==0x89504e470d0a1a0an || view.getUint32(12)!==0x49484452) throw Error()
    let end=false
    for(let i=8;i<bytes.length;){
      const tag=String.fromCharCode(...bytes.slice(i+4,i+8))
      if(!['IHDR','IDAT','PLTE','tRNS','sRGB','gAMA','cHRM','pHYs','iCCP','IEND'].includes(tag)) throw Error()
      i+=view.getUint32(i)+12
      if(tag==='IEND'){end=i===bytes.length;break}
    }
    if(!end) throw Error()
    return [view.getUint32(16),view.getUint32(20)]
  }
  if(view.getUint16(0)!==0xffd8 || view.getUint16(bytes.length-2)!==0xffd9) throw Error()
  let size
  for(let i=2;i<bytes.length-2;){
    if(bytes[i++]!==255) throw Error()
    const tag=bytes[i++],len=view.getUint16(i)
    if(len<2 || (tag>=225&&tag<=239&&tag!==226)||tag===254) throw Error()
    if(tag===192||tag===194) size=[view.getUint16(i+5),view.getUint16(i+3)]
    if(tag===218) return size
    i+=len
  }
  throw Error()
}

export async function attach({element,control,main,api,lock,selecting},row,snapshot) {
  main.replaceChildren()
  const card=element(main,'section','','attachment')
  element(card,'h2','Private attachments')
  control(card,'Back to ledger',()=>location.reload())
  const {links}=await api('/evidence')
  if(!card.isConnected) return
  for(const item of links.filter(x=>x.snapshot===snapshot && x.row===row.id)){
    const link=element(card,'a',item.date+' · '+item.kind+' · Open in Drive')
    link.href='https://drive.google.com/file/d/'+encodeURIComponent(item.file)+'/view'
    link.rel='noreferrer noopener'
    link.target='_blank'
    element(card,'small','Owner recorded · Drive permissions and contents unverified')
  }
  element(card,'p','Choose a redacted JPEG or PNG up to 8 MiB and 24 megapixels. Remove location and other metadata. Exclude names, card and account details, codes, medical and insurance information. Never use an original statement.')
  element(card,'p','Your preview stays on this device. You save the file manually to private Drive. Alfinance records only the reference and creates no expense.')
  control(card,'Choose image',()=>{
    card.replaceChildren()
    document.querySelector('#status').textContent='Local image selection'
    const picker=element(card,'input')
    picker.type='file'
    picker.accept='image/png,image/jpeg'
    picker.setAttribute('aria-label','Redacted image')
    selecting(true)
    control(card,'Cancel',()=>location.reload())
    picker.onchange=async()=>{
      const file=picker.files[0]
      if(!file) return
      selecting(false)
      picker.remove()
      try {
        await api('/evidence')
        if(!card.isConnected) return
        const extension={'image/png':'png','image/jpeg':'jpg'}[file.type]
        if(!extension || !file.size || file.size>8*1024*1024) throw Error()
        const data=new Uint8Array(await file.arrayBuffer())
        const [w,h]=dimensions(data,extension)
        if(!w||!h||w*h>24000000 || Math.max(w,h)>12000) throw Error()
        const image=await createImageBitmap(file)
        if(!card.isConnected||document.hidden){image.close();return}
        if(image.width!==w||image.height!==h){image.close();throw Error()}
        element(card,'h2','Preview on this device')
        const canvas=element(card,'canvas')
        canvas.width=w
        canvas.height=h
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height)
        image.close()
        const clean=await new Promise(resolve=>canvas.toBlob(resolve,file.type,0.96))
        if(!clean||clean.type!==file.type||!clean.size||clean.size>8*1024*1024) throw Error()
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await clean.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('')
        if(!card.isConnected||document.hidden) return
        element(card,'p','Attach to '+row.date+' · '+row.alias+' · '+row.category+' · '+row.status)
        element(card,'code',row.id)
        const label=element(card,'label','Document date')
        const date=element(label,'input')
        date.type='date'
        date.value=row.date
        const type=element(element(card,'label','Document type'),'select')
        for(const k of ['Receipt','Statement']) type.add(new Option(k,k))
        const path=element(card,'p')
        const name=()=>date.value+'-'+type.value+'-'+hash+'.'+extension
        const display=()=>{path.textContent='Alfinance / Evidence / '+date.value.slice(0,4)+' / '+date.value.slice(5,7)+' / '+type.value+'s / '+name()}
        type.onchange=date.onchange=display
        display()
        element(card,'p','Check the preview and redaction. Download the re-encoded copy without original metadata, then save it in this restricted Drive folder yourself. If you leave this tab, reopen this entry and select the same source on this device and verify the filename to finish linking.')
        const message=element(card,'p','Pending · Nothing saved to Drive by Alfinance.')
        message.setAttribute('aria-live','polite')
        const valid=()=>/^20\d\d-\d\d-\d\d$/.test(date.value)
        control(card,'Download named copy',()=>{
          if(!valid()) {message.textContent='Choose a valid document date.';return}
          const url=URL.createObjectURL(clean)
          const link=document.createElement('a')
          link.download=name()
          link.href=url
          link.click()
          setTimeout(()=>URL.revokeObjectURL(url),30000)
          message.textContent='Download requested. Drive upload is still pending.'
        })
        const url=element(element(card,'label','Restricted Drive file link'),'input')
        url.type='url'
        url.autocomplete='off'
        const labelCheck=element(card,'label','I checked this exact file is redacted and only I can access it in Drive.')
        const check=element(labelCheck,'input')
        check.type='checkbox'
        labelCheck.prepend(check)
        for(const field of [date,type,url]) field.oninput=()=>{check.checked=false}
        const save=control(card,'Record private link',async()=>{
          const id=/^https:\/\/drive\.google\.com\/file\/d\/((?=[\w-]*[a-zA-Z])[\w-]{20,100})\/view(?:\?usp=(?:sharing|drive_link|drivesdk))?$/.exec(url.value.trim())?.[1]
          if(!id||!check.checked||!valid()){message.textContent='Pending. Check the date, private file link and owner confirmation.';return}
          save.disabled=true
          message.textContent='Recording reference…'
          try {
            const {duplicate}=await api('/evidence',snapshot,JSON.stringify({date:date.value,extension,file:id,hash,kind:type.value,row:row.id,snapshot}))
            lock((duplicate?'Already linked.':'Link recorded.')+' Drive access is unverified. No expense created.')
          } catch {lock('Link unconfirmed. Reopen this entry to check before retrying.')}
        })
      }catch{lock('Image or access could not be verified. Check size, type and metadata. No image was sent.')}
    }
    picker.click()
  })
}
