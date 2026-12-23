// Offline integration component. Only mount after the owner session is checked.
// Host supplies a same-origin, one-shot action bound to this exact approval.
export function drivePanel({main,element,control,lock,ready,action,finish,operation}){
  const card=element(main,'section')
  const evidence=operation==='evidence'
  element(card,'h2',evidence?'Save to Evidence':'Import from Drive')
  const message=element(card,'p')
  message.setAttribute('role','status')
  if(ready!==true||!['import','evidence'].includes(operation)){
    message.textContent='Drive is disconnected. Only the dedicated Alfinance account can connect.'
    return
  }
  message.textContent=evidence?
    'Check the preview, date and entry. Keep a separate owner-only backup. The dedicated account owns the working image in Evidence.':
    'Only the approved snapshot in Alfinance / Imports will be read. Your recovery folder stays separate.'
  const label=element(card,'label',evidence?' I checked the redaction and selected entry.':' I want this verified snapshot in my personal ledger.')
  const confirm=element(label,'input')
  confirm.type='checkbox'
  label.prepend(confirm)
  const button=control(card,evidence?'Save and link image':'Import approved snapshot',async()=>{
    if(button.disabled||!confirm.checked||!card.isConnected||document.hidden)return
    button.disabled=confirm.disabled=true
    message.textContent=evidence?'Saving and checking the link…':'Checking access and importing…'
    try{
      const {status}=await action()
      if(!card.isConnected||document.hidden)return
      if(status==='reconnect'){
        lock('Drive disconnected. Check the ledger first, then reconnect only the dedicated account. Nothing will retry automatically.')
        return
      }
      if(!(evidence?['linked','already linked']:['imported','already imported']).includes(status))throw Error()
      await finish()
    }catch{
      if(card.isConnected)lock('Drive result unconfirmed. Reload to check before retrying.')
    }
  })
  button.disabled=true
  confirm.onchange=()=>{button.disabled=confirm.disabled||!confirm.checked}
  const expire=()=>{if(card.isConnected&&document.hidden)lock('Reopen the ledger to check Drive access.')}
  document.addEventListener('visibilitychange',expire,{once:true})
}
