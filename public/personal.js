import {inspectPacket,maxPacket} from './snapshot.mjs'
const main=document.querySelector('#content')
const status=document.querySelector('#status')
let epoch=0, selecting=false
function lock(message='Verification required. Reopen the personal ledger.') {
  epoch++
  selecting=false
  main.replaceChildren()
  status.textContent=message
  button(main,'Reload ledger',()=>location.reload())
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
function control(parent,title,action) {
  const b=element(parent,'button',title,'outline')
  b.onclick=action
  return b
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
function summary(packet,parent=main,holdingsOnly=false) {
  const account=new Map()
  for (const a of holdingsOnly?[]:packet.accounts) {
    const card=element(parent,'section')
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
  if (!holdingsOnly) for (const r of packet.rows)
    line(account.get(r.alias),r.date+' · '+r.category+' · '+r.status+' · '+r.id.slice(0,8),cents(r.amount))
  if (!packet.positionTotals.length) element(parent,'p','No published holdings in this snapshot.')
  if (!packet.tiger && !packet.positionTotals.some(t=>t.broker==='Tiger'))
    element(parent,'p','Tiger unavailable · No finalized release in this snapshot.')
  if(packet.tiger) {
    const t=packet.tiger, card=element(parent,'section')
    element(card,'h2','Tiger · '+t.currency)
    element(card,'p','Monthly PDF statement · '+t.start+' to '+t.date)
    element(card,'p','Statement observation only. No finalized KZ release.')
    line(card,'Reported NAV',t.nav)
    line(card,'Stock subtotal',t.stock)
    line(card,'Converted cash',t.convertedCash)
    const minor=s=>BigInt(s.replace('.',''))
    const format=n=>(n<0n?'-':'')+(n<0n?-n:n)/100n+'.'+String((n<0n?-n:n)%100n).padStart(2,'0')
    const stock=t.positions.reduce((a,p)=>a+minor(p.value),0n)
    line(card,'Printed rows minus stock subtotal',format(stock-minor(t.stock)))
    line(card,'Printed stock and cash minus NAV',format(minor(t.stock)+minor(t.convertedCash)-minor(t.nav)))
    element(card,'p','The broker rounds each displayed amount separately. Totals were checked using unrounded products.')
    for(const c of t.cash){
      line(card,'Cash · '+c.currency,c.balance)
      if(c.currency!==t.currency) element(card,'p','1 '+c.currency+' = '+c.rate+' '+t.currency+' · '+c.rateDate)
    }
    const detail=element(card,'details')
    element(detail,'summary',t.positions.length+' statement positions')
    for(const p of t.positions) line(detail,p.instrument+' · '+p.units+' units × '+p.close,p.value)
  }
  for (const t of packet.positionTotals) {
    const card=element(parent,'section')
    element(card,'h2',t.broker+' · '+t.currency)
    element(card,'p','Published holdings as of '+t.date)
    line(card,'NAV · '+t.currency,t.nav)
    if (t.reconciliation) {
      const proof=element(card,'details')
      element(proof,'summary','Source rounding · '+t.currency)
      line(proof,'Published NAV',t.nav)
      line(proof,'Calculated NAV',t.reconciliation.calculated)
      line(proof,'Calculated minus published',t.reconciliation.difference)
      element(proof,'p','The difference comes from converting trade-date cash. The ledger keeps the published NAV.')
    }
    if (t.groups) {
      line(card,'Shares · '+t.currency,t.stock)
      line(card,'Cash in NAV · '+t.currency,t.navCash)
      element(card,'p','NAV uses trade-date cash. Settled cash is shown separately.')
    }
    for (const group of t.groups??[t]) {
      const nativeGroup=element(card,'div')
      element(nativeGroup,'h3',group.currency+' balances')
      line(nativeGroup,'Positions',group.value)
      if (t.groups) {
        line(nativeGroup,'Trade-date cash',group.trade)
        line(nativeGroup,'Settled cash',group.settled)
      } else line(nativeGroup,'Cash',group.cash)
      if(group.currency!==t.currency)
        element(nativeGroup,'p','1 '+group.currency+' = '+group.rate+' '+t.currency+' · '+group.rateDate)
      if (!group.count) continue
      const details=element(nativeGroup,'details')
      element(details,'summary',group.count+(group.count===1?' position':' positions'))
      for (const p of packet.positions)
        if (p.broker===t.broker && p.currency===group.currency && p.date===t.date)
          line(details,p.instrument+' · '+p.units+' units',p.value)
    }
  }
}

function entries(parent,packet,review,checked,attachment) {
  const card=element(parent,'section')
  element(card,'h2',review?'Review source decisions':'Ledger entries')
  if (review) element(card,'p','Check each row against your source. Checkmarks last until reload. Imported categories and review codes stay unchanged.')
  const filters=element(card,'div','','filters')
  const pick=(title,options)=>{
    const label=element(filters,'label',title)
    const select=element(label,'select')
    select.add(new Option('All',''))
    for (const option of [...new Set(options)].sort()) select.add(new Option(option,option))
    select.onchange=()=>{limit=30; render()}
    return select
  }
  const account=pick('Account',packet.accounts.map(a=>a.alias))
  const month=pick('Month',packet.rows.map(r=>r.date.slice(0,7)))
  const category=pick('Category',packet.rows.map(r=>r.category))
  const statusFilter=pick('Review code',packet.rows.map(r=>r.status))
  const result=element(card,'div')
  let limit=30
  function render() {
    const rows=packet.rows.filter(r=>(!account.value||r.alias===account.value)&&
      r.date.startsWith(month.value)&&(!category.value||r.category===category.value)&&
      (!statusFilter.value||r.status===statusFilter.value))
    result.replaceChildren()
    if (!rows.length) {element(result,'p','No entries match these filters.'); return}
    const count=element(result,'p')
    const recount=()=>count.textContent=rows.length+' entries'+(review?' · '+rows.filter(r=>checked.has(r.id)).length+' checked this session':'')
    recount()
    for (const r of rows.slice(0,limit)) {
      const item=element(result,'details','','record')
      const title=element(item,'summary')
      const label=()=>{title.textContent=(checked.has(r.id)?'✓ ':'')+r.date+' · '+r.alias+' · SGD '+cents(r.amount)
        element(title,'small',r.category+' · '+r.status+' · '+r.id.slice(0,8))}
      label()
      element(item,'small','Full row ID')
      element(item,'code',r.id)
      if (attachment) control(item,'Attachments',()=>attachment(r))
      if (review) {
        const toggle=control(item,checked.has(r.id)?'Undo check':'Mark checked',()=>{
          if (checked.has(r.id)) checked.delete(r.id)
          else checked.add(r.id)
          toggle.textContent=checked.has(r.id)?'Undo check':'Mark checked'
          label()
          recount()
        })
      }
    }
    if (rows.length>limit) control(result,'Show more',()=>{limit+=30;render()})
  }
  render()
}

function workspace(packet,digest,manualEvidence) {
  const attachment=manualEvidence ? async row=>{
    try {
      const {attach}=await import('./evidence.js')
      if(tabs.isConnected && !document.hidden)
        await attach({element,control,main,api,lock,selecting:x=>{selecting=x}},row,digest)
    } catch {lock('Attachments unavailable. Reload to check access.')}
  } : null
  const tabs=element(main,'div','','tabs')
  tabs.setAttribute('role','group')
  tabs.setAttribute('aria-label','Ledger sections')
  const view=element(main,'div')
  const checked=new Set()
  const pages={
    Home:()=>summary(packet,view),
    Ledger:()=>entries(view,packet,false,checked,attachment),
    Review:()=>entries(view,packet,true,checked),
    Holdings:()=>summary(packet,view,true),
    Backup:()=>{
      const card=element(view,'section')
      element(card,'h2','Import and recovery')
      element(card,'p','Save the ledger and dated holdings as one .afjson file. It excludes attachments, review checkmarks and audit history.')
      element(card,'p','The file is readable by anyone with access. Keep it in your restricted Google Drive backup folder. Drive manages encryption. No separate recovery key is needed.')
      const progress=element(card,'p','This page does not upload to Drive.')
      progress.setAttribute('aria-live','polite')
      const download=control(card,'Download backup',async()=>{
        download.disabled=true
        progress.textContent='Checking the active snapshot…'
        try {
          const live=await api()
          if (!live.packet || live.digest!==digest) throw Error()
          const text=inspectPacket(live.packet)
          if (await checksum(text)!==digest) throw Error()
          if (!card.isConnected || document.hidden) return
          const link=document.createElement('a')
          link.download='Alfinance-'+new Date().toISOString().replace(/[:.]/g,'-')+'.afjson'
          link.href=URL.createObjectURL(new Blob([text],{type:'application/octet-stream'}))
          link.click()
          setTimeout(()=>URL.revokeObjectURL(link.href),30000)
          progress.textContent='Download requested. Save the file privately in Drive. Download it from Drive again to check your copy.'
          download.disabled=false
        } catch {lock('Backup unavailable. Reload to verify access and the active snapshot.')}
      })
      element(card,'small','Snapshot SHA-256')
      element(card,'p',digest)
      element(card,'p','Choose your copy from Drive to check it against this snapshot. This comparison stays on your device and leaves the ledger unchanged.')
      control(card,'Check restored copy',()=>{
        main.replaceChildren()
        status.textContent='Select the .afjson from Drive for a local comparison.'
        selecting=true
        const picker=element(main,'input')
        picker.type='file'
        picker.accept='.afjson'
        picker.setAttribute('aria-label','Restored copy')
        picker.onchange=async()=>{
          const file=picker.files[0]
          if (!file) return
          const opened=epoch
          selecting=false
          let ok=false
          try {
            if (file.size<=maxPacket && file.name.endsWith('.afjson')) {
              const bytes=await file.arrayBuffer()
              const hash=await crypto.subtle.digest('SHA-256',bytes)
              ok=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')===digest
            }
          } catch {}
          if (opened!==epoch || document.hidden) return
          lock(ok?'Restored copy matches the snapshot you opened.':'Copy unavailable or different. Nothing was imported.')
        }
        control(main,'Cancel',()=>location.reload())
      })
      const undo=element(view,'section')
      element(undo,'h2','Rollback')
      button(undo,'Review rollback',async()=>{
        element(undo,'p','Hide this entire import from the active ledger. Its protected history will be retained.')
        button(undo,'Confirm rollback',async()=>{await api('/undo',digest); location.reload()})
      })
    }
  }
  for (const [name,render] of Object.entries(pages)) {
    const tab=control(tabs,name,()=>{
      for(const b of tabs.children) b.setAttribute('aria-pressed',String(b===tab))
      view.replaceChildren()
      render()
      window.scrollTo(0,0)
    })
    tab.className=''
  }
  tabs.firstElementChild.click()
}
async function start(expected) {
  const opened=epoch
  const {packet,digest,ready,manualEvidence}=await api()
  if (packet) {
    if (await checksum(inspectPacket(packet))!==digest || (expected && expected!==digest) || opened!==epoch) throw Error()
    main.replaceChildren()
    status.textContent='Verified snapshot · As of '+packet.asOf+' · '+packet.rows.length+' entries'
    workspace(packet,digest,manualEvidence)
    return
  }
  if (!ready || expected) {
    lock('No approved snapshot is available. A rolled-back snapshot requires a new review.')
    return
  }
  selecting=true
  status.textContent='No active snapshot. Select the approved .afjson from your private Drive backup or this device.'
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
start().catch(()=>lock('Personal access is locked or unavailable.'))
