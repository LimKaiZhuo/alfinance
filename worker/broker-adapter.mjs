// Source decimals stay intact. Convert separately to presentation minor units
// only after the original packet has passed all printed-statement controls.
import {projectPortfolio,performance} from '../src/cove/portfolio/index.mjs'
const requireField=x=>{if(!x)throw Error('Invalid broker source')}
const key=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,96}$/.test(x)
function minor(s){
 requireField(typeof s==='string'&&/^\d+(\.\d+)?$/.test(s))
 const [whole,d='']=s.split('.')
 const value=Number((BigInt(whole+d.padEnd(3,'0').slice(0,3))+5n)/10n)
 requireField(Number.isSafeInteger(value))
 return value
}
export const singaporeDay=now=>new Date(Date.parse(now)+8*3600000).toISOString().slice(0,10)
export const ranges=['1W','1M','3M','6M','YTD','1Y','5Y']
const brokers=['IBKR','Tiger']
function sealed(x,keys){
 requireField(x?.constructor===Object&&Object.keys(x).every(k=>keys.split(' ').includes(k)))
}
function validateBatch(data){
 sealed(data,'observations fx flows flowCoverage main')
 const schema={
  observations:'date kind currency nav cash positions',
  fx:'date currency to rate',
  flows:'date type amount currency',
  flowCoverage:'start end'
 }
 for(const [name,fields] of Object.entries(schema)){
  const values=data[name]??[]
  requireField(Array.isArray(values)&&values.length<=1500)
  for(const row of values){
   sealed(row,'id accountId sourceRef '+fields)
   requireField(key(row.id)&&key(row.sourceRef)&&brokers.includes(row.accountId))
   for(const p of row.positions??[]){
    sealed(p,'instrument currency value units date')
    requireField(key(p.instrument))
   }
  }
 }
 if(data.main){
  const m=data.main
  sealed(m,'id sourceRef approved effectiveFrom effectiveTo accountIds cashAsset targets mappings monthlyMinor')
  requireField(m.approved===true&&key(m.sourceRef)&&key(m.id)&&key(m.cashAsset)&&
    Number.isSafeInteger(m.monthlyMinor)&&m.monthlyMinor>=0)
  for(const t of m.targets){
   sealed(t,'asset weightBps')
   requireField(key(t.asset))
  }
  for(const row of m.mappings){
   sealed(row,'accountId instrument asset')
   requireField(key(row.instrument)&&key(row.asset))
  }
 }
 return data
}
export function brokerView({packet,versions,now},end){
 const ownerId='current',accounts=brokers.map(id=>({id,broker:id}))
 const today=singaporeDay(now),asOf=end??today,observations=[],fx=[],flows=[],flowCoverage=[]
 const proof=(id,accountId)=>({id,ownerId,accountId,sourceRef:'snapshot:'+id,revision:1})
 function add(b,positions,kind,cash,rates){
  const accountId=b.broker,id=accountId+'-'+b.date
  observations.push({...proof(id,accountId),date:b.date,kind,currency:b.currency,
   nav:minor(b.nav),cash:minor(cash),sourceNav:b.nav,sourceCash:cash,
   positions:positions.map(p=>({instrument:p.instrument,units:p.units,currency:p.currency??b.currency,
    value:minor(p.value),sourceValue:p.value,...(p.close?{sourcePrice:p.close}:{})}))})
  for(const q of rates){
   if(q.currency===b.currency)continue
   fx.push({...proof(id+'-'+q.currency,accountId),currency:q.currency,to:b.currency,rate:q.rate,date:q.rateDate})
  }
 }
 for(const b of packet.positionTotals){
  add(b,packet.positions.filter(p=>p.broker===b.broker&&p.date===b.date),'release',b.navCash??b.cash,b.groups??[])
 }
 if(packet.tiger){
  const t=packet.tiger
  add({...t,broker:'Tiger'},t.positions,'statement',t.convertedCash,t.cash)
 }
 let main=null
 const batches=versions.filter(v=>v.kind==='broker')
 for(const v of batches){
  const data=validateBatch(v.body)
  for(const [name,list] of Object.entries({observations,fx,flows,flowCoverage})){
   for(const x of data[name]??[]){
    requireField((x.date??x.end)<=today)
    list.push({...x,ownerId,revision:v.version})
   }
  }
  if(data.main){
   requireField(!main)
   main={...data.main,ownerId,revision:v.version}
  }
 }
 const portfolio=projectPortfolio({ownerId,accounts,asOf,currency:'SGD',revision:batches.length,
   observations,fx,flows,flowCoverage,main})
 const latest=portfolio.valuations.map(v=>v.observation.date)
 const marks=new Map()
 for(const d of latest)marks.set(d,(marks.get(d)||0)+1)
 const through=latest.findLast(d=>marks.get(d)===accounts.length)??null
 const periods=through?Object.fromEntries(ranges.map(range=>[range,performance(portfolio,{range,asOf:through})])):{}
 return {...portfolio,through,periods,method:'Modified Dietz · end-of-day external flows'}
}
export function prepareBroker(ctx,args){
 const {id,requestId,body}=args
 requireField(key(id)&&!ctx.versions.some(v=>v.kind==='broker'&&v.artifact===id))
 const item={kind:'broker',artifact:id,body:validateBatch(body),expected:0,requestId}
 requireField(['fx','observations','flows','flowCoverage'].some(k=>body[k]?.length)||body.main)
 brokerView({...ctx,versions:[...ctx.versions,{...item,version:1}]})
 return [item]
}
