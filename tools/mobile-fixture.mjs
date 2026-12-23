import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'

const marker = randomBytes(4).toString('hex').toUpperCase()
const rows = [
  ['receipt','AF-731','Juniper Cafe','12.80'],
  ['receipt','AF-732','Clover Tea','6.80'],
  ['receipt','AF-731','Juniper Cafe','12.80'],
  ['receipt','AF-733','Paper Finch','9.50'],
  ['statement','JC-1432','Juniper Cafe','-12.80'],
  ['statement','JC-1806','Juniper Cafe','-12.80'],
  ['statement','CT-0817','Clover Tea','-6.80']
]
const csv = ['marker,kind,id,merchant,amount,currency,date',
  ...rows.map(row=>[marker,...row,'SGD','2026-06-18'].join(','))
].join('\n')+'\n'
if (process.argv[2]) writeFileSync(process.argv[2],csv,{flag:'wx'})
else process.stdout.write(csv)
