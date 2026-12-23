import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { initPortfolio, openApp } from '../src/app.mjs'
import { rehearsalSnapshot } from '../src/portfolio.mjs'
import { rehearse } from '../tools/rehearsal.mjs'

test('Isolated encrypted round trip retains exact link, pending classification, full journal and both files',async()=>{
  const {last,counts,objects,portfolio,schema}=await rehearse()
  assert.equal(schema,2)
  assert.deepEqual(portfolio,{asOf:'2026-07-31',total:4870000})
  assert.equal(last,3)
  assert.equal(objects.length,2)
  assert.deepEqual(counts,{
    audit:3,candidates:2,cases:2,classifications:3,export_queue:3,lines:3,links:1,
    objects:2,portfolio_sample:1,postings:6,receipts:1,requests:3,statements:1
  })
})

test('Dated portfolio remains immutable and recalculates freshness after restart', t=>{
  const dir=mkdtempSync('.acceptance-')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-08-07T23:59:59Z')})
  const db=new DatabaseSync(join(dir,'local.sqlite'))
  try {
    assert.throws(()=>initPortfolio(db, JSON.stringify({asOf:'2026-07-31'})),/Unsupported/)
    initPortfolio(db,rehearsalSnapshot)
    assert.throws(()=>db.exec('DELETE FROM portfolio_sample'),/Immutable/)
    assert.throws(()=>db.exec("UPDATE portfolio_sample SET snapshot='{}'"),/Immutable/)
  } finally {
    db.close()
  }

  const initial=openApp(dir)
  const before=initial.state().portfolio
  initial.close()
  assert.equal(before.asOf,'2026-07-31')
  assert.equal(before.cash,496000)
  assert.equal(before.total,4870000)
  assert.equal(before.stale,false)
  t.mock.timers.tick(1000)
  const reopened=openApp(dir)
  try {
    assert.deepEqual(reopened.state().portfolio,{...before,stale:true})
  } finally {
    reopened.close()
  }
})
