import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readdirSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {inspectPacket} from '../src/snapshot.mjs'
import {syntheticPacket} from './synthetic-packet.mjs'
import worker from '../dist/server/index.js'

test('Local filter rejects extra fields, broken controls, unknown classifications and unreleased holdings',()=>{
  const p=syntheticPacket()
  assert.equal(inspectPacket(p),JSON.stringify(p))
  for (const mutate of [
    x=>x.schema=1,x=>delete x.accounts[0].coverageStart,
    x=>x.accounts[0].coverageStart='2026-01-03',x=>x.accounts[0].coverageEnd='2026-01-01',
    x=>x.accounts[0].coverageEnd='2026-01-04',
    x=>x.rows[0].memo='synthetic',x=>x.rows[0].id=x.rows[1].id,
    x=>x.rows[0].category='Unapproved',x=>x.rows[0].status='Prediction',
    x=>x.rows[1].date='2026-02-30',x=>x.accounts[0].bank='DBS',
    x=>x.accounts[0].categories[0].net++,x=>x.accounts[0].closing++,
    x=>x.positionTotals[0].released=false,x=>x.positionTotals[0].nav='9',
    x=>x.positionTotals[1].broker='IBKR',x=>x.positions[0].units='-1',x=>x.positions[0].units='0',
    x=>Object.assign(x.positionTotals[0],{cash:'-0.1',nav:'1'}),
    x=>{x.positions[0].value='-1';Object.assign(x.positionTotals[0],{value:'-1',cash:'3'})},
    x=>x.positions[0].units='0.1234567891234',x=>x.positionTotals[0].date='2026-01-01',
    x=>x.positions[0].instrument='Q123',x=>x.accounts[0].alias='A0001',
    x=>x.positions.push(x.positions[0]),x=>x.rows[0].amount=1.5,
    x=>x.positionTotals[0].hidden={text:'synthetic'},x=>x.asOf='2020-01-01'
  ]) {
    const copy=structuredClone(p)
    mutate(copy)
    assert.throws(()=>inspectPacket(copy))
  }
})

test('Offline CLI generates stable keyed row IDs, verifies recovery and never echoes source fields',t=>{
  const dir=mkdtempSync('.acceptance-')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const run=(args,obj)=>spawnSync(process.execPath,['tools/prepare-snapshot.mjs',...args],
    {input:JSON.stringify(obj??{}),encoding:'utf8'})
  const key=dir+'/key', out=dir+'/one'
  assert.equal(run(['init',key]).status,0)
  const sample=syntheticPacket()
  sample.rows=sample.rows.map(({id,...row})=>({sourceKey:id,...row}))
  const first=run(['prepare',key,out,out],sample)
  assert.equal(first.status,0)
  assert.ok(!first.stdout.includes('opening')&&!first.stdout.includes('nav'))
  const before=readdirSync(dir)
  const sealed=['seal',key,dir+'/sealed']
  assert.notEqual(run([...sealed,dir+'/plaintext'],sample).status,0)
  assert.equal(run(sealed,sample).stdout,first.stdout)
  assert.notEqual(run(sealed,sample).status,0)
  assert.deepEqual(readdirSync(dir).filter(p=>!before.includes(p)),['sealed.afbackup'])
  assert.equal(run(['verify',key,dir+'/sealed.afbackup']).stdout,first.stdout)
  const packet=readFileSync(out+'.afjson','utf8')
  assert.ok(!packet.includes('sourceKey'))
  assert.notEqual(JSON.parse(packet).rows[0].id,sample.rows[0].sourceKey)
  assert.notEqual(JSON.parse(packet).rows[0].id,JSON.parse(packet).rows[1].id)
  assert.equal(JSON.parse(first.stdout).sha256,createHash('sha256').update(packet).digest('hex'))
  assert.equal(run(['verify',key,out+'.afbackup']).stdout,first.stdout)
  const expected=JSON.parse(first.stdout)
  const restore=['restore',key,out+'.afbackup',dir+'/restored']
  assert.notEqual(run(restore,{...expected,sha256:'0'.repeat(64)}).status,0)
  assert.notEqual(run(restore,{...expected,rows:expected.rows+1}).status,0)
  assert.equal(run(['init',dir+'/wrong']).status,0)
  assert.notEqual(run(['restore',dir+'/wrong',out+'.afbackup',dir+'/restored'],expected).status,0)
  assert.equal(run(restore,expected).stdout,first.stdout)
  assert.notEqual(run(restore,expected).status,0)
  assert.equal(readFileSync(dir+'/restored.afjson','utf8'),packet)
  assert.equal(run(['prepare',key,dir+'/two',dir+'/other'],sample).stdout,first.stdout)
  const backup=readFileSync(out+'.afbackup')
  backup[39]^=1
  writeFileSync(dir+'/bad',backup)
  assert.notEqual(run(['verify',key,dir+'/bad']).status,0)
  assert.notEqual(run(['restore',key,dir+'/bad',dir+'/invalid'],expected).status,0)
  sample.rows[0].memo='never-echo'
  const rejected=run(['prepare',key,dir+'/rejected',dir+'/rejected'],sample)
  assert.notEqual(rejected.status,0)
  assert.equal(rejected.stdout,'')
  assert.ok(!rejected.stderr.includes('never-echo'))
})

test('Personal API remains closed without a separately verified Site-specific owner pin',async()=>{
  const env={FICTIONAL_PILOT:'owner-only',PILOT_OWNER:'owner@example.invalid'}
  for (const [path,method] of [['','GET'],['/import','POST'],['/check','POST'],['/undo','POST']]) {
    const res=await worker.fetch(new Request('https://pilot.example.invalid/api/personal'+path,
      {method,headers:{'oai-authenticated-user-id':'fictional','oai-authenticated-user-email':env.PILOT_OWNER}}),env)
    assert.equal(res.status,403)
  }
})

import {mixedPacket} from './synthetic-packet.mjs'
test('Each published broker independently reconciles native holdings and cash to its dated base NAV',()=>{
  const clean=mixedPacket()
  assert.equal(inspectPacket(clean),JSON.stringify(clean))
  for(const change of [
    (p,t,g)=>g.rateDate=p.asOf,
    (p,t,g)=>g.rate='1.350000000001',
    (p,t,g)=>g.rate='1.3500000000001',
    (p,t,g)=>g.rate='0',
    (p,t,g)=>g.rate='-1',
    (p,t,g)=>g.settled='-1',
    (p,t,g)=>g.trade=g.settled,
    (p,t,g)=>{t.stock='6.51';t.navCash='2.24'},
    (p,t,g)=>delete g.rate,
    (p,t,g)=>g.memo='canary',
    (p,t,g)=>t.groups.push(g),
    (p,t,g)=>t.groups.pop(),
    (p,t,g)=>t.groups[0].rate='2',
    (p,t,g)=>t.count++,
    (p,t,g)=>t.nav='8.750000000001',
    (p,t,g)=>t.date=p.asOf,
    (p,t,g)=>p.positions[1].instrument=p.positions[0].instrument,
    (p,t,g)=>p.positionTotals[1].broker=t.broker,
    (p,t,g)=>p.positions[1].currency='EUR',
    (p,t,g)=>p.schema=2
  ]) {
    const p=mixedPacket(),t=p.positionTotals[0]
    change(p,t,t.groups[1])
    assert.throws(()=>inspectPacket(p))
  }
})

import {roundedPacket} from './synthetic-packet.mjs'
test('IBKR cash precision is independently bounded, signed and cannot hide a stock error',()=>{
  const p=roundedPacket()
  assert.equal(inspectPacket(p),JSON.stringify(p))
  for(const mutate of [
    (t,r)=>r.difference='-0.00135',
    (t,r)=>r.difference='0.001350000000000000000001',
    (t,r)=>r.calculated='8.75',
    (t,r)=>r.scale=3,
    (t,r)=>r.scale=1,
    (t,r)=>r.scale='2',
    (t,r)=>r.hidden='x',
    (t,r)=>t.navCash='2.2501',
    (t,r)=>delete t.reconciliation,
    (t,r)=>t.groups[1].rateDate='2026-01-01',
    (t,r)=>{t.stock='6.51';t.navCash='2.24'},
    (t,r)=>{t.groups[1].trade='1.01';r.calculated='8.7635';r.difference='0.0135'},
    (t,r)=>{t.groups[0].trade='0.905';t.groups[1].trade='1';r.calculated='8.755';r.difference='0.005'},
    (t,r)=>{t.groups[1].trade='1';r.calculated='8.75';r.difference='0'}
  ]) {
    const changed=roundedPacket(), t=changed.positionTotals[0]
    mutate(t,t.reconciliation)
    assert.throws(()=>inspectPacket(changed))
  }
  const t=p.positionTotals[0]
  t.groups[1].trade='0.999'
  t.reconciliation={scale:2,calculated:'8.74865',difference:'-0.00135'}
  assert.equal(inspectPacket(p),JSON.stringify(p))
  p.schema=3
  delete t.reconciliation
  assert.throws(()=>inspectPacket(p))
})
