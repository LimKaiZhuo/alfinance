import {test} from 'node:test'
import assert from 'node:assert/strict'
import {inspectPacket} from '../src/snapshot.mjs'
import {statementPacket} from './synthetic-packet.mjs'
test('Statement rounds native products and converted cash independently from NAV',()=>{
  const p=statementPacket()
  assert.equal(inspectPacket(p),JSON.stringify(p))
  for(const change of [
    t=>t.nav='2.76', t=>t.stock='2.00',t=>t.convertedCash='0.74', t=>t.nav='2.8',
    t=>t.positions[1].units='0', t=>t.positions[0].close='1.0025',
    t=>t.positions[0].instrument='T002',t=>t.positions[1].value='0.01',
    t=>t.released=true,t=>t.start='2025-11-01',t=>t.cash[0].rateDate='2026-01-02',
    t=>t.cash[0].balance='-1',t=>t.cash[0].currency='USD',t=>t.positions[0].memo='invalid',
    t=>t.units='2',t=>t.source='observation',t=>t.positions[0].currency='GBP'
  ]){
    const bad=statementPacket()
    change(bad.tiger)
    assert.throws(()=>inspectPacket(bad))
  }
})
