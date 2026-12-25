// In-memory test of the packaged Worker at its root. No network, cookies or live finance records.
import {localSite} from './finance-site.mjs'
import {statementPacket} from './synthetic-packet.mjs'
import worker from '../dist/server/index.js'
import {createRequire} from 'node:module'
import {createHash} from 'node:crypto'
import {strict as assert} from 'node:assert'
import {mkdirSync} from 'node:fs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
const out=process.env.COVE_PROOF
const iso=n=>new Date(n).toISOString().slice(0,10)
const now=Date.now()+28800000,today=iso(now),month=today.slice(0,7),day=Number(today.slice(-2))
const tag=x=>createHash('sha256').update(x+'').digest('hex')
const id=n=>tag(n).slice(0,32)
const directory=out&&mkdirSync(out,{recursive:true})
async function seed(){
 const instance=localSite(JSON.stringify(statementPacket()),id('key'))
 const {fetch,env,site,digest}=instance
 const statements=[],evidence=[]
 for(let n=1;n<=2;n++){
  const rows=[]
  for(let i=0;i<18;i++){
   const date=month+'-'+String(1+(i%day)).padStart(2,'0')
   const sale=i===0,amount=-(800+93*i),description=sale?'Shopee':'Shop '+String.fromCharCode(65+i)
   const rid=id('r'+n+'-'+i)
   const ref=id('ref'+n+'-'+i)
   rows.push({id:rid,ref,description,date,purchase:date,amount,signals:[]})
   if(i!==4)evidence.push({id:id('e'+n+'-'+i),merchant:description,sourceRef:id('s'+n+'-'+i),
    type:['email','receipt','screenshot','invoice','receipt'][i%5],totalMinor:-amount,date,currency:'SGD',
    channel:sale?'Shopee':['Gmail','Receipt','Screenshot','Grab','Receipt'][i%5],
    confidence:'supported',category:['Shopping','Dining','Groceries'][i%3],transactionId:rid,...(sale?{orderId:id('o'+n)}:{})})
  }
  rows.push({id:id('credit'+n),ref:rows[0].ref,date:today,purchase:today,amount:200,signals:['refund'],description:'Shopee'})
  statements.push({bank:n===1?'UOB':'DBS',kind:'card',currency:'SGD',opening:0,
   closing:rows.reduce((x,y)=>x+y.amount,0),start:null,end:today,rows,id:id(n),digest:tag(n),account:id('account'+n),replacement:false})
 }
 const post=async(action,fields)=>{
  const current=await (await fetch('/api/cove')).json()
  const resp=await fetch('/api/cove/update',{snapshot:digest,revision:current.transportRevision,action,...fields})
  assert.equal(resp.status,200,action)
 }
 assert.equal((await fetch('/api/finance/import',{schema:1,issuer:id('key'),snapshot:digest,statements})).status,200)
 const rpc=async(name,fields)=>{
  const current=await (await fetch('/api/cove')).json()
  const response=await worker.fetch(new Request(site+'/mcp',{method:'POST',headers:{'content-type':'application/json',
   'oai-authenticated-user-email':env.PILOT_OWNER,'oai-authenticated-user-id':'simulated'},body:JSON.stringify({
    jsonrpc:'2.0',id:7,method:'tools/call',params:{name,arguments:{expected:0,snapshot:digest,
     revision:current.transportRevision,requestId:'request-'+fields.id,...fields}}})}),env)
  assert.equal((await response.json()).result.isError,false,name)
 }
 await rpc('finance_evidence',{id:'evidence',evidence})
 const observations=[],flowCoverage=[]
 for(const accountId of ['IBKR','Tiger']){
  const dates=new Set()
  for(let i=0;i<=72;i++){
   const d=new Date(today);d.setUTCMonth(d.getUTCMonth()-i,1)
   d.setUTCDate(Math.min(day,new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate()))
   dates.add(iso(+d))
  }
  for(let i=0;i<68;i++)dates.add(iso(now-i*86400000))
  dates.add((Number(today.slice(0,4))-1)+'-12-31')
  dates.delete('2025-12-31');dates.delete('2026-01-02')
  let i=0
  for(const date of [...dates].sort()){
   const nav=500000+1000*i+Math.round(Math.sin(i/5)*12000+Math.cos(i/2)*5800)
   i++
   observations.push({id:accountId+date,sourceRef:'mark-'+i,accountId,kind:'statement',currency:'SGD',date,
    positions:[{instrument:'TEST',units:'2.5',value:nav-1000,currency:'SGD'}],cash:1000,nav})
  }
  flowCoverage.push({id:accountId,accountId,start:[...dates].sort()[0],end:today,sourceRef:'simulated'})
 }
 await post('broker',{body:{observations,flowCoverage,main:{approved:true,id:'sample',sourceRef:'example-mandate',
  accountIds:['IBKR','Tiger'],cashAsset:'Reserve',monthlyMinor:10000,effectiveFrom:today,
  targets:[{asset:'Sample',weightBps:8500},{asset:'Reserve',weightBps:1500}],
  mappings:['IBKR','Tiger'].map(accountId=>({accountId,instrument:'TEST',asset:'Sample'}))}},id:'test',requestId:'request-broker'})
 for(const [template,title,days] of [['month','This month',0],['quarter','Quarterly review',80]])await rpc('finance_report',
  {id:template,title,template,start:days?iso(now-days*86400000):month+'-01',end:today})
 await rpc('finance_report',{id:'visit',template:'trip',title:'Weekend trip',start:month+'-01',end:today,
  selection:[{id:id('r1-1'),category:'Snacks'},{id:id('r1-2'),category:'Transport'}]})
 await rpc('finance_experiment',{id:'study',experiment:{kind:'study',title:'Monthly vs quarterly',currency:'SGD',
   benchmark:'Quarterly',assumptions:'Equal deposits. Cash held between purchases.',costs:'Net of nominal fees.',sourceRef:'synthetic',
   points:[{date:iso(now-92*86400000),capitalMinor:10000,valueMinor:10000,benchmarkMinor:10000},
    {date:today,capitalMinor:10000,valueMinor:10100,benchmarkMinor:10030}]}})
 return instance
}
const browser=await chromium.launch({executablePath:process.env.TEST_CHROME||'/usr/bin/chromium',args:['--disable-background-networking','--disable-sync']})
try{
for(const width of (process.env.WIDTHS||'320,390,768,1440').split(',').map(Number)){
 const {site,fetch,db}=await seed()
 const ctx=await browser.newContext({viewport:{width,height:width===320?568:width<600?844:940},hasTouch:width<600,isMobile:width<600,
  serviceWorkers:'block',reducedMotion:width===390?'no-preference':'reduce'})
 const p=await ctx.newPage(),errors=[]
 p.on('pageerror',e=>errors.push(e.message))
 await p.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url())
  if(u.origin!==site){errors.push('external');return route.abort()}
  const res=await fetch(u.pathname,req.postData()??undefined,req.headers()['x-finance-revision'],req.headers()['x-cove-revision']?{'x-cove-revision':req.headers()['x-cove-revision']}:{})
  if(!res.ok)errors.push(u.pathname+' '+res.status)
  await route.fulfill({status:res.status,body:await res.text(),headers:Object.fromEntries(res.headers)})
 })
 p.setDefaultTimeout(3600)
 const L=s=>p.locator(s)
 const click=async l=>width<600?l.tap():l.click()
 const go=s=>click(L('nav [data-route="'+s+'"]'))
 async function shot(name){
  await p.waitForTimeout(width===390?700:120)
  assert.deepEqual(errors,[],name)
  if(out)await p.screenshot({path:out+'/'+name+'-'+width+'.png'})
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' overflow '+width)
 }
 try{
  await p.goto(site+'/');await L('.cv-hero').waitFor();await shot('home')
  assert.match(await L('.cv-line').filter({hasText:'Personal spending'}).innerText(),/Partial/)
  await go('money');await shot('money')
  assert.match(await L('.cv-sources').innerText(),/Sources 2\/4/i)
  await click(L('.cv-sources'));await L('dialog[open]').waitFor();await p.keyboard.press('Escape')
  await click(L('.cv-score'));await L('dialog[open]').waitFor();await p.keyboard.press('Escape')
  await click(L('.cv-node').filter({hasText:'Receipt'}));await L('dialog[open] .cv-entries button').first().click()
  assert.doesNotMatch(await L('dialog[open]').innerText(),/unclassified/i)
  await shot('receipt')
  await p.keyboard.press('Escape')
  await go('invest');await shot('invest')
  await go('reports');await shot('library')
  for(const [name,text] of [['spending','Spending over time'],['shopee','Shopee spending'],['gain','Investment gains'],['allocation','Holdings & allocation'],['month','This month'],['quarter','Quarterly review'],['trip','Weekend trip'],['flags','Things to check']]){
   if(name==='gain'||name==='month')await click(L('.cr-segments button').filter({hasText:name==='gain'?'Investments':'Finance'}))
   await click(L('.cr-card').filter({hasText:text}).first());await shot(name)
   if(name==='spending'){
    assert.equal(await L('.cr-comparison:disabled').evaluate(el=>getComputedStyle(el).opacity),'1')
   }
   if(name==='allocation'){
    assert.ok(await L('.cr-category summary').first().evaluate(s=>s.querySelector('meter').getBoundingClientRect().top>s.querySelector('.cr-row').getBoundingClientRect().bottom))
    await click(L('.cr-category summary').first())
    assert.match(await L('body').innerText(),/Drift/)
   }
   if(name==='shopee'){
    const summary=await L('.cr-orders').textContent()
    assert.ok(summary.includes('16.00')&&summary.includes('4.00')&&summary.includes('12.00'),summary)
   }
   if(name==='gain'||name==='spending'){
    for(const r of ['1W','1M','3M','6M','YTD','1Y','5Y']){
     const tab=L('.cr-ranges button').filter({hasText:new RegExp('^'+r+'$')})
     if(await tab.isDisabled())continue
     await click(tab);assert.equal(await tab.getAttribute('aria-pressed'),'true')
     const slider=L('[role=slider]').first()
     if(await slider.count()){
      await slider.press('Home');await slider.press('ArrowRight')
      const box=await slider.boundingBox()
      if(width<600)await p.touchscreen.tap(box.x+box.width*.55,box.y+box.height/2)
      else await p.mouse.click(box.x+box.width*.65,box.y+box.height/2)
     }
    }
   }
   if(name==='gain'){
    const ytd=L('.cr-ranges button').filter({hasText:'YTD'})
    if(await ytd.isDisabled()){
     const toggle=t=>L('.cr-mode button').filter({hasText:t})
     await click(toggle('Value'))
     if(!await ytd.isDisabled()){
      await click(ytd)
      assert.ok(await toggle('Gain').isDisabled())
     }
     await click(L('.cr-ranges button').filter({hasText:'5Y'}))
     await click(toggle('Gain'))
    }
    const selected=await L('.cr-ranges button[aria-pressed=true]').textContent()
    await click(L('.cr-holdings'))
    await L('.cr-category summary').first().waitFor()
    await p.goBack();await L('.cr-ranges').waitFor()
    assert.equal(await L('.cr-ranges button[aria-pressed=true]').textContent(),selected)
    await p.reload();await L('.cr-ranges').waitFor()
    assert.equal(await L('.cr-ranges button[aria-pressed=true]').textContent(),selected)
    await p.goBack();await L('.cr-card').first().waitFor()
    assert.equal(await L('.cr-segments button[aria-pressed=true]').textContent(),'Investments')
    continue
   }
   if(name==='trip'){
    await click(L('.cr-category summary').first())
    assert.ok((await L('.cr-total').textContent()).includes('18.79'))
   }
   await click(p.getByRole('button',{name:'‹ Reports',exact:true}))
  }
  await go('lab');await shot('lab')
  await click(L('.cr-card').filter({hasText:'Monthly vs quarterly'}));await shot('study')
  await L('.cr-study input').press('Home')
  assert.ok((await L('.cr-study .cr-orders').textContent()).includes('100.00'))
  await click(L('.cr-study .cr-back'))
  await go('home');await p.reload();await L('.cv-hero').waitFor();await go('reports')
  assert.equal(await L('.cr-card').filter({hasText:'Quarterly review'}).count(),1)
  assert.equal(await L('.cr-card').filter({hasText:'This month'}).count(),1)
  assert.deepEqual(errors,[])
  console.log(width,'pass')
 }catch(e){console.error(width,errors,(await L('body').innerText()).slice(0,260));throw e}
 finally{await ctx.close();db.close()}
}
}finally{await browser.close()}
