// Share the private dashboard between the local importer and the hosted Worker.
// Strip all local-only routes and inline code before serving it under strict CSP.
export function hostedDashboard(source){
 const [html,script]=source.replaceAll('\r\n','\n').split('<script>')
 const section=(s,a,b,value)=>{
  const start=s.indexOf(a),end=s.indexOf(b,start+1)
  if(start<0||end<0)throw Error('Dashboard contract changed')
  return s.slice(0,start)+value+'\n'+s.slice(end)
 }
 const head=html.replace(" · Private staging","").replace('Private staging','Owner only')
  .replace(/<meta http-equiv="Content-Security-Policy"[^>]+>/,'')
  .replace('Local preview · No bank login, investment orders or live changes','Private ledger · Bank statements establish posted amounts. No bank actions or trades.')
  .replace('</style>',`
   body{font-size:1rem;background:radial-gradient(ellipse at 15% -25%,#cbe6de,transparent 56%),#f5f7f8}
   .eyebrow{font-size:.77rem}header{padding:8px 0}.hero{background:linear-gradient(140deg,#102c3a,#185464)}
   .hero .number{font-size:clamp(2rem,4vw,2.75rem);letter-spacing:-.055em}
   .pill{background:#fff9;font-size:.81rem}.card{box-shadow:0 4px 18px #152b4004}
   .line p,.item p{font-size:.875rem}.item{padding:16px 0}
   .bar i{background:linear-gradient(90deg,#147362,#57ad96)}
   .primary{background:#086454}.sec{color:#075e51;background:#e4f2ed}
   nav{background:#112e480b}select{appearance:none;padding-right:30px;background:white url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='10'%3E%3Cpath d='M2 2l5 5 5-5' stroke='%23233745' stroke-width='1.6' fill='none'/%3E%3C/svg%3E") no-repeat right 10px center}
   .line b{font-variant-numeric:tabular-nums}.flex .btn{display:inline-flex;align-items:center}
   @media(max-width:740px){.line b{max-width:48%}.grid{display:block}.pill{font-size:.77rem}}
   </style>`)
  .replace('<div id="view"></div>','<div id="view"><p class="note">Checking your private ledger…</p></div>')
 const page=head+'<script type="module" src="/finance.js"></script></body></html>'
 let js=script.split('</script>')[0]
 js=section(js,'const auth=','const skipped=',"const auth=true")
 js=section(js,'async function api','function upload',`
 async function load(){
  const r=await fetch('/api/finance',{cache:'no-store',redirect:'error'})
  if(!r.ok)throw Error()
  return r.json()
 }
 async function api(action,body) {
  const r=await fetch('/api/finance/'+action,{method:'POST',headers:{'Content-Type':'application/json',
    'X-Snapshot-Digest':data.digest,'X-Finance-Revision':data.revision},body:typeof body==='string'?body:JSON.stringify(body),redirect:'error',cache:'no-store'})
  if(!r.ok)throw Error()
  const updated=await load()
  if(action==='import')notice.textContent=(await r.json()).added+' new sources · Earlier uploads are counted once.'
  return updated
 }`)
 js=section(js,'async function importFiles','function go',`
 function controls(p){
  upload(p,'Import private batch','.afbatch',async files=>{
   const f=files[0];if(f.size>1500000)throw Error()
   data=await api('import',await f.text());period='';render()
  })
 }`)
 js=section(js,' if(!data){',' const tools='," if(!data)return")
 js=section(js," if(auth)btn(view,'Save private research file'"," add(view,'p','note','Dated",`
 if(window.showSaveFilePicker)btn(view,'Save research snapshot',async()=>{
  const handle=await window.showSaveFilePicker({suggestedName:'research.private.json',types:[{description:'Private JSON',accept:{'application/json':['.json']}}]})
  const payload={schema:1,brokers:p.brokers,approvedMain:p.main,assumptions:['Dated broker values only','External flows unavailable','No strategy writeback']}
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(payload)))
  const file=await handle.createWritable()
  await file.write(JSON.stringify({...payload,snapshot:[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('')}))
  await file.close();notice.textContent='Research snapshot saved. Keep the file private.'
 })`)
 js=js.slice(0,js.lastIndexOf('\nrender()'))+"\nsafe(async()=>{data=await load();render()})\n"
 js=js.replace('Check the source or restart the local app to reconnect.', 'Refresh before retrying. Use a verified private batch and check for conflicting revisions.')
  .replace("if(!auth)add(view,'p','note','Read-only file · Open the local app to make changes.')",`
   const context=add(view,'p','note',rows.some(r=>r.kind==='historical')?'Historical snapshot · Original labels preserved. Merchant details were unavailable.':'Statement period · Confirmed postings and provisional classifications.')
   if(data.unmatched.length)btn(view,'Unmatched evidence · '+data.unmatched.length,()=>go('Review'))`)
  .replace("const ledger=group(view,", "const help=group(view,'How to add statements and receipts');add(help,'p','note','Use the private session to prepare a validated .afbatch file from monthly bank statements or receipt evidence. Select it here once. Mail alerts remain provisional. There is no automatic bank connection or unattended evidence delivery.'); const ledger=group(view,")
  .replace("const p=data.portfolio","const p=data.portfolio;add(view,'p','note','Statement values · Separate currencies and dates. No live prices.')")
  .replace("const a=card(view,'Allocation vs Main')","const a=group(view,'Allocation vs Main')")
 return {page,js}
}
