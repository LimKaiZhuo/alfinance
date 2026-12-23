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
