import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

test('M2 local oracle validates both the prepared and freshly generated phone fixtures',()=>{
  for (const csv of [readFileSync('fixtures/mobile-M2.csv','utf8'),
      execFileSync(process.execPath,['tools/mobile-fixture.mjs'],{encoding:'utf8'})]) {
    const [header,...rows]=csv.trim().split('\n')
    assert.equal(header,'marker,kind,id,merchant,amount,currency,date')
    assert.equal(rows.length,7)
    const parsed=rows.map(row=>{
      const [marker,kind,id,merchant,amount,currency,date]=row.split(',')
      assert.match(marker,/^[A-F0-9]{8}$/)
      return {marker,kind,id,merchant,cents:Number(amount.replace('.','')),currency,date}
    })
    assert.equal(new Set(parsed.map(r=>r.marker)).size,1)
    const bank=parsed.filter(r=>r.kind==='statement')
    assert.equal(bank.length,3)
    assert.equal(bank.reduce((v,l)=>v+l.cents,0),-3240)
    const receipts=new Map()
    for (const r of parsed.filter(r=>r.kind==='receipt')){
      if(receipts.has(r.id)) assert.deepEqual(receipts.get(r.id),r)
      receipts.set(r.id,r)
    }
    const counts=Object.fromEntries([...receipts].map(([id,r])=>[id,bank.filter(l=>
      l.currency===r.currency && l.date===r.date && l.merchant===r.merchant && l.cents===-r.cents
    ).length]))
    assert.deepEqual(counts,{'AF-731':2,'AF-732':1,'AF-733':0})
  }
})
