import {localSite} from './finance-site.mjs'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {statementPacket} from './synthetic-packet.mjs'
import {inspectPacket} from '../src/snapshot.mjs'

const verify=x=>{if(!x)throw Error('Check failed')}
const folder=process.env.FINANCE_REHEARSAL
async function check(){
 let text,body,attempt='packet',browser
 try {
 if(folder){
  const db=new DatabaseSync(join(folder,'backup.private.sqlite'),{readOnly:true})
  text=db.prepare('SELECT content FROM personal_chunks ORDER BY part').all().map(x=>x.content).join('')
  db.close()
  body=readFileSync(join(folder,'verified-statements.afbatch'),'utf8')
 }else{text=JSON.stringify(statementPacket())}
 const p=JSON.parse(text)
 verify(inspectPacket(p)===text)
 const {db,fetch,digest,site}=localSite(text,process.env.COVE_ISSUER)
 const get=async()=>{let res=await fetch('/api/finance');verify(res.ok);return res.json()}
 const before=await get()
 verify(before.digest===digest&&before.rows.length===p.rows.length)
 const holdingCount=before.portfolio.brokers.reduce((n,x)=>n+x.positions.length,0)
 verify(holdingCount===p.positions.length+(p.tiger?.positions.length||0))
 const original=()=>JSON.stringify(db.prepare('SELECT * FROM personal_chunks ORDER BY part').all())
 const snapshot=original()
 if(body){
  attempt='batch'
  const pack=JSON.parse(body)
  verify(pack.snapshot===digest)
  const start=performance.now()
  const r=await fetch('/api/finance/import',body)
  if(!r.ok){console.log('Import held',r.status);throw Error()}
  const elapsed=performance.now()-start
  const load=performance.now()
  const after=await get()
  console.log('Local import and reload ms',Math.round(elapsed),Math.round(performance.now()-load))
  verify(after.rows.length===before.rows.length+pack.statements.reduce((s,x)=>s+x.rows.length,0))
  verify(JSON.stringify(after.portfolio)===JSON.stringify(before.portfolio))
  verify(after.rows.filter(r=>r.kind==='historical').every(r=>before.rows.some(x=>x.id===r.id&&x.date===r.date&&x.amount===r.amount)))
  verify(after.rows.filter(r=>r.category==='Tax credit'&&r.bank==='DBS'&&r.period==='2026-07').length===1)
  const retry=await fetch('/api/finance/import',body,after.revision)
  verify(retry.ok&&(await retry.json()).added===0)
  verify((await get()).rows.length===after.rows.length&&original()===snapshot)
  console.log('Rehearsal counts',before.rows.length,after.rows.length,holdingCount,after.coverage.length)
 }
 attempt='private browser'
 const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright')
 browser=await chromium.launch({executablePath:process.env.TEST_CHROME||undefined,args:['--disable-background-networking','--disable-sync']})
 const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:false})
 const page=await ctx.newPage()
 const failures=[]
 page.on('pageerror',()=>failures.push('page'))
 await ctx.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url())
  if(u.origin!==site){failures.push('network');return route.abort()}
  if(u.pathname==='/favicon.ico')return route.fulfill({status:204,body:''})
  const res=await fetch(u.pathname,req.postData()||undefined,req.headers()['x-finance-revision'],req.headers()['x-cove-revision']?{'x-cove-revision':req.headers()['x-cove-revision']}:{})
  return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()})
 })
 page.setDefaultTimeout(7000)
 await page.goto(site)
 await page.waitForSelector('.cv-hero')
 if(body){
  attempt='browser retry'
  await page.getByRole('button',{name:'Import'}).click()
  await page.locator('input[type=file]').setInputFiles(join(folder,'verified-statements.afbatch'))
  await page.locator('#apply').click()
  await page.waitForFunction(()=>document.querySelector('#intake [role=status]').textContent==='Already on file.')
  await page.keyboard.press('Escape')
 }
 for(const w of [320,390,1280]){
  await page.setViewportSize({width:w,height:820})
  for(const name of ['Home','Money','Invest','Reports','Lab']){
   attempt=name+' '+w
   await page.locator('nav').getByText(name,{exact:true}).click()
   verify(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
 }
 verify(!failures.length)
 verify(original()===snapshot)
 db.exec('DROP TABLE finance_sources;DROP TABLE finance_decisions')
 verify(original()===snapshot)
 db.close()
 console.log('Responsive views, original packet and legacy rollback layout passed')
 }catch(e){console.error('Check failed at',attempt,e.name, (e.stack||'').match(/finance-browser.mjs:\d+:\d+/)?.[0]);process.exitCode=1}
 finally{await browser?.close()}
}
await check()
