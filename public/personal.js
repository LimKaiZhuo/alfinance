import {inspectPacket,maxPacket} from './snapshot.mjs'
const main=document.querySelector('#content')
const status=document.querySelector('#status')
let epoch=0, selecting=false
function lock(message='Verification required. Reopen the personal ledger.') {
  epoch++
  selecting=false
  main.replaceChildren()
  status.textContent=message
}
function element(parent,tag,text='',className='') {
  const item=document.createElement(tag)
  item.textContent=text
  item.className=className
  parent.append(item)
  return item
}
function line(parent,label,value) {
  const row=element(parent,'div','','spread')
  element(row,'span',label)
  element(row,'strong',value)
}
function button(parent,title,action) {
  const b=element(parent,'button',title,'primary')
  b.onclick=async()=>{
    if (!b.isConnected) return
    b.disabled=true
    try {await action()} catch {lock('Unable to verify the operation. Reload to check before retrying.')}
  }
}
const cents=n=>(n/100).toLocaleString('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2})
async function checksum(text) {
  const result=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
  return Array.from(new Uint8Array(result),b=>b.toString(16).padStart(2,'0')).join('')
}
async function api(path='',digest,body) {
  const opened=epoch
  const response=await fetch('/api/personal'+path,{cache:'no-store',redirect:'error',
    ...(digest?{method:'POST',headers:{'Content-Type':'application/json','X-Snapshot-Digest':digest},body}: {})})
  if (!response.ok) throw Error()
  const result=await response.json()
  if (opened!==epoch || document.hidden) throw Error()
  return result
}
function summary(packet) {
  const account=new Map()
  for (const a of packet.accounts) {
    const card=element(main,'section')
    element(card,'h2',a.bank+' · '+a.alias+' · '+a.currency)
    element(card,'p','Statement coverage · '+a.coverageStart+' to '+a.coverageEnd)
    for (const k of ['opening','credits','debits','closing']) line(card,k[0].toUpperCase()+k.slice(1),cents(a[k]))
    const categories=element(card,'details')
    element(categories,'summary','Category and review totals')
    for (const c of a.categories) line(categories,c.category+' · '+c.status+' · '+c.count,cents(c.net))
    const details=element(card,'details')
    element(details,'summary',a.count+' entries')
    account.set(a.alias,details)
  }
  for (const r of packet.rows)
    line(account.get(r.alias),r.date+' · '+r.category+' · '+r.status+' · '+r.id.slice(0,8),cents(r.amount))
  for (const t of packet.positionTotals) {
    const card=element(main,'section')
    element(card,'h2',t.broker+' · '+t.currency)
    element(card,'p','Published holdings as of '+t.date)
    line(card,'Positions',t.value)
    line(card,'Cash',t.cash)
    line(card,'NAV',t.nav)
    const details=element(card,'details')
    element(details,'summary',t.count+' positions')
    for (const p of packet.positions)
      if (p.broker===t.broker && p.currency===t.currency && p.date===t.date)
        line(details,p.instrument+' · '+p.units+' units',p.value)
  }
}
async function start(expected) {
  const opened=epoch
  const {packet,digest,ready}=await api()
  if (packet) {
    if (await checksum(inspectPacket(packet))!==digest || (expected && expected!==digest) || opened!==epoch) throw Error()
    main.replaceChildren()
    status.textContent='Verified snapshot · As of '+packet.asOf+' · '+packet.rows.length+' entries'
    summary(packet)
    element(main,'p','Snapshot SHA-256 · '+digest)
    button(main,'Review rollback',async()=>{
      element(main,'p','Hide this entire import from the active ledger. Its protected history will be retained.')
      button(main,'Confirm rollback',async()=>{await api('/undo',digest); location.reload()})
    })
    return
  }
  if (!ready || expected) {
    lock('No approved snapshot is available. A rolled-back snapshot requires a new review.')
    return
  }
  selecting=true
  status.textContent='No active snapshot. Choose only the locally approved .afjson file.'
  const picker=element(main,'input')
  picker.type='file'
  picker.accept='.afjson'
  picker.setAttribute('aria-label','Choose prepared snapshot')
  picker.onchange=async()=>{
    try {
      const file=picker.files[0]
      if (!file) return
      selecting=false
      if (!file || file.size>maxPacket || !file.name.endsWith('.afjson')) throw Error()
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer())
      const local=JSON.parse(text)
      if (inspectPacket(local)!==text) throw Error()
      const digest=await checksum(text)
      if (opened!==epoch || !picker.isConnected) return
      await api('/check',digest)
      main.replaceChildren()
      status.textContent='Local preview · '+local.asOf+' · Compare all totals with the source before importing.'
      summary(local)
      element(main,'p','Approved SHA-256 · '+digest)
      button(main,'Import verified snapshot',async()=>{
        await api('/import',digest,text)
        await start(digest)
      })
    } catch {lock('Snapshot rejected. No ledger rows were submitted. Reload to retry.')}
  }
}
window.addEventListener('pagehide',()=>lock())
document.addEventListener('visibilitychange',()=>{
  if (selecting) return // Nothing private is displayed. The hash check revalidates the session.
  if (document.hidden) lock()
  else location.reload()
})
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()})
start().catch(()=>lock('Personal access is locked or unavailable. No demo records appear here.'))
