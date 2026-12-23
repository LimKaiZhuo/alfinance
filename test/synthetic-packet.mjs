// Only generated test values. This file is excluded from the Worker build.
export function syntheticPacket(){
  const labels=[{category:'Other',status:'R01'},{category:'Unclassified',status:'R02'}]
  const base={date:'2026-01-02',broker:'IBKR',currency:'SGD'}
  return {schema:2,asOf:'2026-01-03',
    accounts:[{bank:'UOB',alias:'A01',currency:'SGD',opening:20,closing:18,count:2,
      coverageStart:'2026-01-01',coverageEnd:'2026-01-03',
      credits:0,debits:2,categories:labels.map(l=>({...l,count:1,net:-1}))}],
    rows:[1,2].map(i=>({id:String(i).repeat(64),date:base.date,alias:'A01',amount:-1,...labels[i-1]})),
    positions:[{...base,instrument:'S001',units:'0.000000000001',value:'1.1000'}],
    positionTotals:[{...base,count:1,value:'1.1',cash:'0.9',nav:'2.00',released:true},
      {...base,broker:'Tiger',date:'2026-01-03',count:0,value:'0',cash:'1',nav:'1',released:true}]}
}

export function mixedPacket() {
  const packet=syntheticPacket()
  packet.schema=3
  const [first,next]=packet.positionTotals
  packet.positions.push({...packet.positions[0],instrument:'S002',units:'2',currency:'USD',value:'4.000'})
  packet.positionTotals=[{broker:first.broker,date:first.date,currency:'SGD',count:2,stock:'6.5',navCash:'2.25',nav:'8.75',released:true,groups:[
    {currency:'SGD',count:1,value:'1.1',trade:'0.9',settled:'0.9',rate:'1',rateDate:first.date},
    {currency:'USD',count:1,value:'4',trade:'1.00',settled:'0.8',rate:'1.35',rateDate:first.date}]},
    {broker:next.broker,date:next.date,currency:'USD',count:0,stock:'0',navCash:'1',nav:'1',released:true,groups:[
      {currency:'USD',count:0,value:'0',trade:'1',settled:'1',rate:'1',rateDate:next.date}]}]
  return packet
}

export function roundedPacket(){
  const packet=mixedPacket()
  packet.schema=4
  packet.positionTotals.pop()
  const t=packet.positionTotals[0]
  t.groups[1].trade='1.001'
  t.reconciliation={scale:2,calculated:'8.75135',difference:'0.00135'}
  return packet
}

export function statementPacket(){
  const packet=roundedPacket()
  packet.schema=5
  packet.tiger={source:'Tiger monthly PDF',start:'2025-12-01',date:'2025-12-31',currency:'USD',
    positions:[{instrument:'T001',units:'2',close:'1.002',value:'2.00'},
      {instrument:'T002',units:'0.001',close:'4',value:'0.00'}],
    units:'2.001',stock:'2.01',cash:[{currency:'SGD',balance:'1',rate:'0.746',rateDate:'2025-12-31'}],
    convertedCash:'0.75',nav:'2.75'}
  return packet
}
