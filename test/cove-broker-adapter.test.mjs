import {test} from 'node:test'
import assert from 'node:assert/strict'
import {brokerView,prepareBroker} from '../worker/broker-adapter.mjs'
import {statementPacket} from './synthetic-packet.mjs'
test('Released controls, original units and separate PDF observations remain distinct',()=>{
 const ctx={packet:statementPacket(),now:'2026-06-01T16:00:00Z',versions:[]}
 const view=brokerView(ctx)
 assert.equal(view.asOf,'2026-06-02')
 assert.equal(view.through,null)
 assert.equal(view.total,null)
 assert.ok(view.coverage.every(r=>r.stale))
 assert.deepEqual(view.observations.map(x=>x.kind),['statement','release'])
 assert.equal(view.observations[0].sourceNav,ctx.packet.tiger.nav)
 assert.equal(view.observations[1].positions[0].units,ctx.packet.positions[0].units)
 assert.equal(view.observations[0].positions[0].sourcePrice,ctx.packet.tiger.positions[0].close)
 assert.deepEqual(view.periods,{})
})
test('Incomplete coverage withholds return, cash-only verified window separates flows',()=>{
 const ctx={packet:statementPacket(),now:'2026-03-10T12:00:00Z',versions:[]}
 const source=(id,accountId)=>({id,accountId,sourceRef:'test-release'})
 const observations=['IBKR','Tiger'].flatMap(a=>['2026-03-03','2026-03-10'].map((date,i)=>{
  const cash=i?11000:10000
  return {...source(a+i,a),kind:'release',currency:'SGD',cash,nav:cash,date,positions:[]}
 }))
 const record={id:'batch',requestId:'request-1',body:{observations}}
 const run=()=>brokerView({...ctx,versions:prepareBroker(ctx,record).map(r=>({...r,version:1}))})
 assert.equal(run().periods['1W'].current.gain,null)
 record.body.flowCoverage=['IBKR','Tiger'].map(a=>({...source(a,a),start:'2026-03-04',end:'2026-03-10'}))
 record.body.flows=[{...source('extra','IBKR'),type:'contribution',amount:1500,currency:'SGD',date:'2026-03-10'}]
 assert.equal(run().periods['1W'].current.gain,500)
 assert.equal(run().periods['1W'].current.returnBps,250)
 record.body.observations[0].ownerId='someone'
 assert.throws(run)
})
test('Return comparison rounds only the final difference of exact Dietz ratios',()=>{
 const ctx={packet:statementPacket(),now:'2032-03-31T12:00:00Z',versions:[]}
 const body={observations:[],flowCoverage:[]}
 for(const accountId of ['IBKR','Tiger']){
  const proof={accountId,sourceRef:'proof'}
  body.flowCoverage.push({...proof,id:accountId,start:'2032-03-18',end:'2032-03-31'})
  for(const [i,day] of [17,24,31].entries()){
   const nav=accountId==='IBKR'?[1000000,1000049,1000100][i]:0
   body.observations.push({...proof,id:accountId+i,date:'2032-03-'+day,kind:'release',currency:'SGD',nav,cash:nav,positions:[]})
  }
 }
 ctx.versions=[{kind:'broker',version:1,body}]
 const result=brokerView(ctx).periods['1W']
 assert.equal(result.comparison.returnDeltaBps,0)
 assert.doesNotThrow(()=>JSON.stringify(result))
})
