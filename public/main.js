const paths = {
  external:'M13 4h7v7M20 4 9 15M9 5H4v15h15v-6',
  home: 'M3 10 12 3l9 7v11h-6v-8H9v8H3Z',
  ledger: 'M5 3h15v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M7 3v18M11 8h5m-5 4h4',
  review: 'M5 4h14a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M8 12l3 3 5-6',
  portfolio: 'M10 3a9 9 0 1 0 11 11H10ZM14 2v8h8a10 10 0 0 0-8-8Z',
  add: 'M4 12h16M12 4v16', right: 'm9 6 6 6-6 6', back: 'M20 12H4m7-7-7 7 7 7',
  receipt: 'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2zM9 9h6m-6 4h4',
  tag: 'M3 4h9l10 10-8 8L3 11Zm5 4h.1',
  bank: 'm2 9 10-6 10 6H2Zm3 3v5m5-5v5m4-5v5m5-5v5M2 21h20',
  check: 'm5 12 4 4 10-10', clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  coffee:'M3 9h14v7a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5ZM17 10h2a3 3 0 0 1 0 6h-2M6 3v2m4-3v3m4-2v2',
  link:'M10 14l4-4m-6 1-3 3a4 4 0 0 0 6 6l3-3m2-4 3-3a4 4 0 0 0-6-6l-3 3',
  undo:'M4 11h11a5 5 0 0 1 0 10h-4M9 5l-6 6 6 6',
}
const icon = (name, size=20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
const badge = name => `<span class="symbol ${name}">${icon(name,21)}</span>`
const money = n => (n<0 ? '−' : '') + 'S$' + (Math.abs(n)/100).toLocaleString('en-SG',{minimumFractionDigits:2,maximumFractionDigits:2})
const date = d => new Date(d).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
const period = s => new Date(s.period+'-01').toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'})
const account = s => `${s.bank} •• ${s.account}`
const statement = l => data.statements.find(s=>s.id===l.statementId)
const receiptCase = r => data.cases.find(c=>c.kind==='match' && c.subjectId===r.id)
const category = l => l.category || 'Unclassified'
const original = digest => `<a class="text" target="_blank" rel="noopener" href="/api/files/${digest}">View original ${icon('external',16)}</a>`
const main = document.querySelector('main')
const notice = document.querySelector('#notice')
const problem = document.querySelector('#problem')
let data, homeStatementId, busy = false, timeout, needsRefresh = false
const line = id => data.lines.find(l => l.id === id)
const issue = id => data.cases.find(c => c.id === id)
const active = () => data.cases.filter(c => ['open','deferred'].includes(c.status))
const linked = id => data.cases.find(c => c.kind==='match' && c.choice===id)
const route = () => location.hash.slice(1).split('/')
const label = (name,text) => `<div class="spread"><span>${name}</span><b>${text}</b></div>`
const panel = (name,content,link='') => `<section><div class="spread heading"><h2>${name}</h2>${link}</div>${content}</section>`
const jump = (page,text) => `<a class="text" href="#${page}">${text} ${icon('right',15)}</a>`
const back = (page,text) => `<a href="#${page}" class="text back">${icon('back',18)} ${text}</a>`
const button = (action,text,style='primary') => `<button class="${style}" data-action="${action}">${text}</button>`
const locator = l => `Page ${l.page} · Row ${l.row} · ${l.reference}`
const amount = l => money(Math.abs(l.amount))
function item(path,symbol,title,detail,value,extra='') {
  const total = extra ? `<span class="amount">${extra}<b>${value}</b></span>` : `<b>${value}</b>`
  return `<a class="entry" href="#${path}">${badge(symbol)}<span class="grow"><strong>${title}</strong>
    <small>${detail}</small></span>${total}${icon('right',16)}</a>`
}

function caseRow(c) {
  const match = c.kind === 'match'
  const subject = match ? data.receipts.find(r=>r.id===c.subjectId) : line(c.subjectId)
  const detail = c.status==='resolved' ? (line(c.choice)?.reference ?? (c.choice==='neither'?'Neither entry':c.choice))
    : c.status==='waiting' ? 'Waiting for statement'
    : (match ? 'Match receipt · '+c.candidates.length+' entries' : 'Choose a category') + (c.status==='deferred'?' · Later':'')
  return item('case/'+c.id,match?'receipt':'tag',match?subject.merchant:subject.description,detail,amount(subject))
}
function entryRow(l) {
  return item('entry/'+l.id,l.category==='Dining'?'coffee':'tag',l.description,
    `${date(l.date).slice(0,6)} · ${l.reference}${linked(l.id)?' · Linked':''}`,money(l.amount),
    `<span class="pill ${l.category?'':'amber'}">${category(l)}</span>`)
}
function statementPicker(current) {
  if (data.statements.length === 1) return `${account(current)} <span> / </span> ${period(current)}`
  const options = data.statements.map(s =>
    `<option value="${s.id}" ${current.id===s.id?'selected':''}>${account(s)} · ${period(s)}</option>`)
  return `<select name="statement" aria-label="Account and statement period">${options.join('')}</select>`
}
function banner(s) {
  return `<div class="hero"><div class="scape"><i></i></div><div class="intro">${s?
    `<div class="eyebrow">${icon('bank',18)} ${statementPicker(s)}</div>
    <h1>${money(s.closing)}</h1>
    <div class="balance">Closing balance <span class="verified">${icon('check',16)} Reconciled</span></div>`:
    `<div class="eyebrow">Fictional walkthrough</div><h1>${data.receipts.length?'Receipt saved':'Start with a receipt'}</h1>
    ${jump('add',data.receipts.length?'Import a statement':'Add sample data')}`}</div></div>`
}
function allocation(p) {
  const stocks = p.holdings.filter(h=>h.asset==='Equity').reduce((v,h)=>v+h.value,0)
  const share = n => Math.round(100*n/p.total)
  const e=share(stocks), c=share(p.cash)
  return `<div class="allocation"><div><div class="value">${money(p.total)}</div>
    <small>${date(p.asOf)}${p.stale?' · Stale':''}</small></div>
    <div class="ring" aria-label="Allocation" style="--e:${e}%;--b:${100-c}%"></div></div>
    <div class="legend"><span>Equity ${e}%</span><span>Bonds ${100-e-c}%</span><span>Cash ${c}%</span></div>`
}
function home() {
  const current = data.statements.find(s=>s.id===homeStatementId) ?? data.statements[0]
  const entries = data.lines.filter(l=>l.statementId===current?.id)
  const heading = data.statements.length > 1 ? 'Review · all accounts' : 'Needs review'
  const issues = active()
  const queue = issues.length ? issues.map(caseRow).join('') :
    `<p>${data.cases.some(c=>c.status==='waiting')?'One receipt is waiting for a statement.':'No decisions waiting.'}</p>`
  return banner(current) + `<div class="pair">${panel(heading,queue,jump('review','View all'))}
    ${panel('Portfolio',allocation(data.portfolio),jump('portfolio','Details'))}</div>` +
    (entries.length ? panel('Statement entries',entries.map(entryRow).join(''),jump('ledger','Ledger')) : '')
}
function ledger() {
  if (!data.statements.length) return '<h1>Ledger</h1><p>No statements imported.</p>'+jump('add','Import a statement')
  return `<h1>Ledger</h1>` + data.statements.map(s=>`<div class="split">${panel(account(s),`<p>${period(s)} · ${s.currency}</p>
    ${label('Opening',money(s.opening))}${label('Net movement',money(s.net))}
    ${label('Closing',money(s.closing))}${label('Difference',money(s.difference))}
    <p class="verified">${icon('check')} Reconciled</p><div>${original(s.digest)}</div>`)}
    ${panel('Statement entries',data.lines.filter(l=>l.statementId===s.id).map(entryRow).join(''))}</div>`).join('')
}
function entry(l) {
  const c = data.cases.find(c=>c.subjectId===l.id)
  const m = linked(l.id)
  const s = statement(l)
  return `${back('ledger','Ledger')}<h1>${l.description}</h1><div class="pair">
    ${panel('Statement entry',`<p>${s.bank} •• ${s.account} · ${locator(l)}</p>
      ${label('Purchase',date(l.date))}${label('Booked',date(l.booked))}${label('Amount',money(l.amount))}
      ${original(s.digest)}`)}
    ${panel('Classification',`${label('Category',l.category||'Unclassified')}<p>${l.reason}</p>
      ${c?jump('case/'+c.id,'Review category'):''}
      <div>${m?jump('case/'+m.id,'Linked receipt '+m.subjectId):'<p>No linked receipt</p>'}</div>`)}</div>`
}
function queue() {
  const group = (name,list) => list.length ? panel(name,list.map(caseRow).join('')) : ''
  const subset = status => data.cases.filter(c=>c.status===status)
  return `<div class="narrow"><h1>Review</h1>${group('Needs review',active())||'<p>No decisions waiting.</p>'}
    ${group('Waiting',subset('waiting'))}${group('Resolved',subset('resolved'))}
    ${jump('history','Activity history')}<a class="text" href="/personal.html">Personal ledger and migration</a></div>`
}
function choice(value,title,sub='') {
  return `<label><input type="radio" name="choice" value="${value}"><span>${title}
    ${sub?`<small>${sub}</small>`:''}</span></label>`
}
function decision(c) {
  const match = c.kind==='match'
  const r = data.receipts.find(receipt=>receipt.id===c.subjectId)
  const l = line(c.subjectId)
  const source = match ? `<div class="receiptPaper"><img alt="${r.merchant} receipt ${r.id}" src="/api/files/${r.digest}"></div>${original(r.digest)}`
    : `<h2>${l.description}</h2><p>${account(statement(l))} · ${date(l.date)}</p>
       <div class="value">${money(l.amount)}</div><p>${locator(l)}</p>${jump('entry/'+l.id,'Statement details')}`
  let options
  if (c.status==='resolved') {
    const target = line(c.choice)
    options = `<h2>${match?(target?'Receipt linked':'Neither entry'):'Category saved'}</h2>
       ${target ? `<p>${account(statement(target))} · ${date(target.date)}</p><strong>${locator(target)}</strong>
       ${label(target.description,money(target.amount))}${label('Category',category(target))}${jump('entry/'+target.id,'View entry')}` : match ? '<p>The receipt remains unlinked.</p>' : `<p>${c.choice} · This entry only</p>`}
       <div class="actions">${button('undo',icon('undo',17)+' Undo '+(target?'link':'decision'),'outline')}${jump('review','Review queue')}</div>`
  } else if (c.status==='waiting') {
    options = '<h2>Waiting for statement</h2><p>This receipt has created no bank entries.</p>'+jump('add','Import statement')
  } else {
    const choices = match ? c.candidates.map(line).map(t=>choice(t.id,locator(t),
      `${account(statement(t))} · ${date(t.date)}<br>${t.description} · ${amount(t)} · ${category(t)}`)).join('')+choice('neither','Neither entry')
      : data.categories.map(k=>choice(k,k)).join('')
    options = `<h2>${match?'Which entry matches?':'Choose a category'}</h2>
      <p>${match?`${c.basis}.`:'This choice applies to this entry only.'}</p>
      <fieldset aria-label="${match?'Statement entry':'Category'}" class="${match?'':'grid'}">${choices}</fieldset>
      <div class="actions"><button class="primary" data-action="confirm" disabled>${match?'Link receipt':'Save category'}</button>
      ${c.status==='deferred'?'':button('defer','Decide later','quiet')}</div>`
  }
  return `<div class="caseTitle">${back('review','Review')}<h1>${match?'Match receipt':'Classify entry'}</h1></div>
    <div class="pair decision"><section class="source ${match?'paper':''}">${source}</section>
    <section>${options}</section></div>`
}
function portfolio() {
  const p=data.portfolio
  return `<h1>Portfolio</h1><div class="split">${panel('Read-only snapshot',allocation(p)+
    `<p>${p.source}<br>All values in SGD. ${p.stale?'Prices are over seven days old.':''}</p>`)}
    ${panel('Holdings',p.holdings.map(h=>`<div class="entry">${badge('portfolio')}
    <span class="grow"><strong>${h.name}</strong><small>${h.broker} · ${h.units} units · ${h.asset}</small></span>
    <b>${money(h.value)}</b></div>`).join('')+label('Cash',money(p.cash)))}</div>`
}
function add() {
  const r=data.receipts[0], s=data.statements[0]
  return `<div class="narrow"><h1>Add sample data</h1><p>Only fictional files are available in this pilot.</p>
    ${panel('Receipt',`<p>${r?`${r.merchant} · ${date(r.date)} · ${amount(r)}`:'Sample café receipt'}</p><div class="actions">
      ${button('receipt',r?'Retry receipt':'Add receipt')}${r?jump('case/'+receiptCase(r).id,s?'Review receipt':'Waiting for statement'):''}</div>`)}
    ${panel('Statement',`<p>${s?account(s)+' · '+period(s):'UOB'} · Illustrative format</p><div class="actions">
      ${button('statement',s?'Retry statement':'Import statement')}${s?jump('ledger','View ledger'):''}</div>`)}
    ${jump('history','Activity history')}<a class="text" href="/personal.html">Personal ledger and migration</a></div>`
}
function history() {
  const actions={receipt:'Receipt received',statement:'Statement reconciled',link:'Receipt linked',classify:'Category saved',undo:'Decision undone',neither:'Both entries rejected',defer:'Review deferred'}
  const entries = data.audit.slice().reverse().map(e => {
    const r = data.receipts.find(r=>r.digest===e.digest)
    const s = data.statements.find(s=>s.digest===e.digest)
    const path = e.caseId?'case/'+e.caseId:r?'case/'+receiptCase(r).id:'ledger'
    const subject = line(e.lineId)?.reference || e.category || s?.bank || r?.id || issue(e.caseId)?.kind
    return item(path,'clock',actions[e.action],`${subject} · ${e.at.slice(0,10)} ${e.at.slice(11,19)} UTC`,'#'+e.sequence)
  })
  return `<div class="narrow"><h1>Activity history</h1>${panel('Owner',entries.join('')||'<p>No activity yet.</p>')}
    <p>Fictional data only. No backup has been verified.</p>${jump('add','Add sample data')}</div>`
}

function render() {
  if (!data) return
  const [page,id]=route()
  const here = ({entry:'ledger',case:'review'})[page]||page||'home'
  const count = active().length
  document.querySelector('nav').innerHTML = ['Home','Ledger','Add','Review','Portfolio'].map(title=>{
    const key=title.toLowerCase()
    return `<a href="#${key}" class="${key}" ${here===key?'aria-current="page"':''}>
      ${icon(key,21)}<span>${title}</span>${key==='review' && count?`<em>${count}</em>`:''}</a>`
  }).join('')
  const screens = {home,add,portfolio,ledger,history,review:queue,
    case:()=>issue(id)?decision(issue(id)):queue(),entry:()=>line(id)?entry(line(id)):ledger()}
  main.innerHTML = Object.hasOwn(screens,page) ? screens[page]() : home()
  lockForm()
}

function lockForm() {
  main.inert=busy || needsRefresh
  if (needsRefresh) {
    main.querySelectorAll('button,input').forEach(control=>control.disabled=true)
  }
}

function showProblem(message,block) {
  needsRefresh=block
  problem.hidden=false
  problem.querySelector('span').textContent=message
  problem.querySelector('button').hidden=!block
  problem.focus()
  problem.scrollIntoView({block:'start'})
}
problem.querySelector('button').addEventListener('click',()=>location.reload())

function tell(message) {
  clearTimeout(timeout)
  notice.textContent=message
  timeout=setTimeout(()=>notice.textContent='',4000)
}
let generation = 0
function clearSession() {
  generation++
  data = homeStatementId = undefined
  document.querySelector('nav').replaceChildren()
  notice.textContent = ''
  main.textContent = 'Reopen the private ledger to continue.'
  problem.hidden = true
}
function expired(res) {
  return [401,403].includes(res.status) || res.redirected ||
    !res.headers.get('content-type')?.startsWith('application/json')
}
async function read() {
  const opened = generation
  const res=await fetch('/api/state')
  if (expired(res) || !res.ok) { clearSession(); throw Error('Reopen the app.') }
  const current = await res.json()
  if (generation!==opened) return
  data=current
  render()
}

main.addEventListener('change',e=>{
  if (e.target.name==='statement') {
    homeStatementId=e.target.value
    render()
    main.querySelector('select[name=statement]').focus({preventScroll:true})
    return
  }
  if (e.target.name!=='choice') return
  const confirm=main.querySelector('[data-action=confirm]')
  confirm.disabled=false
  if (issue(route()[1]).kind==='match') confirm.textContent=e.target.value==='neither'?'Confirm neither':'Link receipt'
})

main.addEventListener('click',async e=>{
  const target=e.target.closest('[data-action]')
  if (!target || busy || needsRefresh) return
  let action=target.dataset.action
  const current=issue(route()[1])
  const payload={requestId:crypto.randomUUID()}
  if (current) {
    Object.assign(payload,{caseId:current.id,revision:current.revision})
    if (action==='confirm') {
      const value=main.querySelector('input:checked')?.value
      if (!value) return
      if (current.kind==='category') { action='classify'; payload.category=value }
      else if (value==='neither') action='neither'
      else { action='link'; payload.lineId=value }
    }
  }
  const opened = generation
  busy=true
  lockForm()
  problem.hidden=true
  notice.textContent=''
  target.textContent='Saving…'
  target.disabled=true
  try {
    const send=()=>fetch('/api/actions',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...payload,action})})
    const response=await send().catch(error=>{
      if (generation!==opened) throw error
      return send()
    })
    if (generation!==opened) return
    if (expired(response)) {
      clearSession()
      showProblem('Session ended. Reopen the app.',true)
      return
    }
    const result=await response.json()
    if (generation!==opened) return
    if (!response.ok) {
      const conflict=response.status===409
      if (conflict) await read()
      showProblem(result.error,!conflict)
      return
    }
    data=result.state
    render()
    const messages={receipt:'Receipt saved',statement:'Statement reconciled',undo:'Decision undone',
      defer:'Saved for later',neither:'Receipt kept separate',classify:'Category saved',link:'Receipt linked'}
    tell(result.result.duplicate?'Already imported · No changes':messages[action])
    if (action==='defer' && route()[1]===current.id) location.hash='review'
  } catch {
    showProblem('Save unconfirmed. Reload before making another decision.',true)
  } finally {
    busy=false
    if (needsRefresh) target.textContent='Save unconfirmed'
    lockForm()
  }
})

window.addEventListener('hashchange',()=>{
  if (!needsRefresh) problem.hidden=true
  render()
  main.focus({preventScroll:true})
  window.scrollTo(0,0)
})
read().catch(()=>main.textContent='Unable to load the ledger. Reload to retry.')


// Never restore an old ledger from the browser's back-forward cache.
window.addEventListener('pageshow', event => { if (event.persisted) location.reload() })

document.addEventListener('visibilitychange',()=>{
  if (document.hidden) clearSession()
  else location.reload()
})
window.addEventListener('pagehide',clearSession)
