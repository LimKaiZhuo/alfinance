import {test} from 'node:test'
import assert from 'node:assert/strict'
import {moneyData, flowLayout} from '../public/cove/money/model.js'
import {observation, brokerGaps, brokerRows} from '../public/cove/invest/index.js'
import {windowData, periodStart, projectionWindow, ranges} from '../public/cove/invest/trend.js'
import {money} from '../public/cove/shell/view.js'
import {mountShell} from '../public/cove/shell/index.js'

const currency = 'SGD'
const origin = Object.freeze({ownerId:'example',revision:2})
const date = '2028-03-31'
const transaction = Object.freeze({id:'posting',date,revision:1,amount:-4000,currency,
  sourceRefs:[{sourceId:'statement'}],provenance:origin,bank:'Bank A'})
test('shell and precise ISO display remain usable without browser globals',()=>{
  assert.equal(typeof mountShell,'function')
  assert.match(money(Number.MAX_SAFE_INTEGER,currency),/90,071,992,547,409\.91$/)
  assert.match(money(1250,'IDR'),/12\.50$/)
  assert.match(money(1250,'IQD'),/1\.250$/)
  assert.match(money(156,'JPY'),/156$/)
  assert.match(money(156,'KWD'),/0\.156$/)
  assert.equal(money(0.5,currency),'—')
  assert.equal(money(null,currency),'—')
  assert.equal(money(12,null),'—')
})

test('linked evidence and review status are independent, with immutable identity and missing data',()=>{
  const issues = [{transactionId:'posting',type:'Review'},{transactionId:'other',reason:'Unlinked'}]
  const rows = Object.freeze([Object.freeze({...transaction,evidence:['receipt','invoice']}),
    {...transaction,id:'refund',amount:100,reason:'Matched postings',category:'Refund'},
    {...transaction,id:'foreign',evidence:['receipt'],flags:['FX']},
    {...transaction,id:'missing',amountMinor:null,reason:'awaiting-statement'}])
  const model = moneyData({ledger:{rows},reconciliation:{exceptions:issues}})
  assert.equal(model.entries[0].row,rows[0])
  assert.equal(model.entries[0].row.provenance,origin)
  assert.equal(model.entries[0].issues[0],issues[0])
  assert.equal(model.entries[0].target,'Multiple sources')
  assert.equal(model.entries[1].target,'Matched postings')
  assert.equal(model.entries[2].target,'receipt')
  assert.equal(model.entries[2].needsReview,true)
  assert.equal(model.missing.length,1)
  assert.equal(model.missing[0].amount,null)
  assert.deepEqual(model.unmatched,[issues[1]])
  assert.deepEqual(model.periods,['2028-03'])
})

test('Sankey conserves each posting and thickness over uneven groups',()=>{
  const entries = moneyData({ledger:{rows:Array.from({length:49},(_,i)=>({...transaction,
    id:'id-'+i,bank:'Bank '+i%3,amount:-(i+1),evidence:['proof-'+i%5]}))}}).entries
  const flow = flowLayout(entries)
  assert.equal(flow.total,1225)
  assert.equal(flow.links.length,15)
  assert.deepEqual(flow.links.flatMap(x=>x.entries).sort((a,b)=>a.amount-b.amount),entries.toReversed())
  for (const [nodes,key,offset] of [[flow.left,'from','y1'],[flow.right,'to','y2']]) {
    for (const node of nodes) {
      const links = flow.links.filter(x=>x[key]===node)
      assert.equal(links.reduce((sum,x)=>sum+x.amount,0),node.amount)
      let y = node.y
      for (const link of links) {
        assert.equal(link[offset],y)
        assert.ok(Math.abs(link.size/link.amount - node.height/node.amount)<1e-9)
        y += link.size
      }
      assert.ok(Math.abs(y-node.y-node.height)<1e-9)
    }
  }
  const first = entries[0]
  for (const bad of [{currency:'EUR'},{amount:3},{amount:null},{amount:0},{amount:-Number.MAX_SAFE_INTEGER}])
    assert.equal(flowLayout([first,{...first,...bad}]),null)
})

test('calendar windows preserve gaps, distinct currencies and immutable points',()=>{
  const points = Object.freeze([
    {date,currency,gainMinor:20,valueMinor:10000},
    {date:'2028-03-24',currency,gainMinor:null,valueMinor:1200,reason:'No mark'},
    {date:'2028-02-29',currency,gainMinor:-10,valueMinor:1000},
    {date,currency:'EUR',gainMinor:1,valueMinor:20}
  ])
  assert.equal(periodStart(date,'1M'),'2028-02-29')
  assert.equal(periodStart(date,'YTD'),'2027-12-31')
  assert.equal(periodStart('2028-02-29','1Y'),'2027-02-28')
  assert.equal(periodStart('2028-02-30','1Y'),null)
  assert.equal(periodStart(date,'10Y'),null)
  assert.equal(windowData(points,currency,'1W','gainMinor').points.at(-1).change,null)
  assert.equal(windowData(points,currency,'1M','gainMinor').points.at(-1).change,30)
  assert.equal(windowData(points,currency,'1W','valueMinor').points.at(-1).change,8800)
  assert.equal(windowData([...points,points[0]],currency,'1W','gainMinor'),null)
})

test('performance comparisons require exact projection owner, revision and boundaries',()=>{
  const p = {...origin,currency,asOf:date}
  for (const range of ranges) {
    const start = periodStart(date,range)
    const current = {start,end:date,series:[{date:start,gain:0,value:100},{date,gain:80,value:680}]}
    const result = {...origin,currency,range,current}
    const project = record=>projectionWindow(p,record,range,'gainMinor')
    assert.equal(project(result).points[1].value,80)
    for (const bad of [{ownerId:'other'},{revision:4},{currency:'USD'},{current:{...current,end:start}}])
      assert.equal(project({...result,...bad}),null)
  }
})

test('stale holdings remain dated, normalization never invents a missing NAV',()=>{
  const latest = {observation:{date,currency,kind:'statement',nav:500,sourceRef:'source'}}
  const portfolio = {asOf:'2028-05-30',coverage:[{account:{broker:'Test'},latest,reason:'stale-observation'}]}
  const [broker] = brokerRows(portfolio)
  assert.equal(broker.date,date)
  assert.equal(broker.sourceRef,'source')
  assert.match(broker.status,/statement.*stale/)
  assert.equal(brokerGaps(portfolio)[0].broker,'Test')
  assert.equal(observation({...broker,navMinor:null},'nav'),'—')
  assert.equal(observation({...broker,nav:'42.901'},'nav'),'SGD 42.901')
})

test('matching joins by immutable posting, revision and owner, preserving supporting proof',()=>{
  const ledger = {...origin, rows:[transaction]}
  const match = {...transaction,ownerId:origin.ownerId,amountMinor:transaction.amount,spendMinor:1000,
    evidence:[{type:'tabby',role:'primary'},{type:'receipt',role:'supporting'}]}
  const rec = {...origin,rows:[match],exceptions:[{transactionId:transaction.id,flags:['possible-repeat']}]}
  const data = reconciliation=>moneyData({ledger,reconciliation})
  const [entry] = data(rec).entries
  assert.equal(entry.original,transaction)
  assert.equal(entry.row,match)
  assert.deepEqual(entry.flags,['possible-repeat'])
  assert.equal(entry.target,'tabby')
  assert.equal(entry.evidence.length,2)
  for (const incompatible of [{ownerId:'another'},{revision:9},{rows:[]},
    {rows:[{...match,amountMinor:1}]},{rows:[{...match,revision:3}]},{rows:[{...match,ownerId:'another'}]}]) {
    const result = data({...rec,...incompatible})
    assert.equal(result.entries[0].row,transaction)
    assert.ok(result.warning)
    assert.equal(result.entries[0].needsReview,false)
  }
})

test('statement end determines the cycle and nested owner conflicts invalidate joins',()=>{
  const ledger = {rows:[transaction],statements:[{id:'statement',end:'2028-04-12'}]}
  assert.deepEqual(moneyData({ledger}).periods,['2028-04'])
  for (const reconciliation of [
    {ownerId:'other',rows:[{...transaction,ownerId:'other',amountMinor:transaction.amount}]},
    {unmatched:[{sourceRef:{ownerId:'other'}}]},
    {rows:[{...transaction,amountMinor:transaction.amount,evidence:[{ownerId:'other'}]}]}
  ]) {
    const result = moneyData({ledger:[transaction],reconciliation})
    assert.ok(result.warning)
    assert.deepEqual(result.unmatched,[])
    assert.equal(result.entries[0].row,transaction)
  }
})
