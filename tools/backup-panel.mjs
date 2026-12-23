// Offline candidate for the existing Backup section. Render only verified
// server state. A working upload alone never proves independent recovery.
export function backupPanel({element,control,card,health,lock}){
  const section=element(card,'section')
  element(section,'h2','Database recovery')
  const state={
    current:'The latest working backup passed readback.',
    pending:'New changes are awaiting backup.',
    reconnect:'Backup paused. Reconnect the dedicated Google account.',
    quota:'Backup paused. Check the dedicated account’s storage.',
    stale:'The last verified backup is overdue.',
    corrupt:'Backup verification failed. Keep previous versions.',
    empty:'No ledger history to back up.'
  }
  element(section,'p',Object.hasOwn(state,health)?state[health]:'Automatic backup is unavailable.')
  element(section,'p','The database file includes past imports, corrections and receipt links. Save it privately. Keep separate copies of receipt images. This page cannot verify your independent recovery storage.')
  const message=element(section,'p')
  message.setAttribute('role','status')
  const button=control(section,'Download database history',async()=>{
    if(document.hidden||!section.isConnected||button.disabled)return
    button.disabled=true
    message.textContent='Checking access and preparing the file…'
    try{
      const r=await fetch('/api/personal/archive',{method:'POST',redirect:'error',cache:'no-store',
        headers:{'X-Archive-Confirm':'download'}})
      if(r.status===507){
        if(section.isConnected)lock('Full export exceeds capacity. Keep the previous recovery copy. No partial file was saved.')
        return
      }
      if(!r.ok||r.headers.get('content-type')!=='application/octet-stream')throw Error()
      const bytes=await r.arrayBuffer()
      const sum=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('')
      if(!bytes.byteLength||bytes.byteLength>8*1024*1024||sum!==r.headers.get('x-archive-sha256'))throw Error()
      if(document.hidden||!section.isConnected)return
      const link=document.createElement('a')
      link.download=new Date().toISOString().replace(/[:.]/g,'-')+'-D1-v1-'+sum+'.afdb'
      link.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}))
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
      message.textContent='Download requested. Verify a separate owner-only copy before relying on it.'
      button.disabled=false
    }catch{if(section.isConnected)lock('Database export unavailable. Check access and backup capacity.')}
  })
  button.disabled=health==='empty'
}
