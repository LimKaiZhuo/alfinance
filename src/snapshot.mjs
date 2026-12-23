// The local exporter, browser and Worker all enforce the same closed vocabulary.
// Inputs are already reduced by an owner-side adapter. Never parse a bank file here.
export const maxPacket = 2 * 1024 * 1024
export function inspectPacket(packet) {
  const requireOK = ok => { if (!ok) throw Error('Invalid minimized snapshot') }
  const exact = (obj,fields) => requireOK(obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).sort().join('|')===fields.split(' ').sort().join('|') &&
    fields.split(' ').every(k=>Object.hasOwn(obj,k)))
  const date = d => typeof d==='string' && /^20\d\d-\d\d-\d\d$/.test(d) &&
    new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d
  const integer = n => Number.isSafeInteger(n) && Math.abs(n)<1e12
  const match = (v,re) => typeof v==='string' && re.test(v)
  const groups = new Map(), totals = new Map(), ids = new Set(), positions = new Set()
  const vocabulary = ['Dining','Shopping','Transport','Groceries','Services','Other',
    'Unclassified','Income','Transfer','Housing','Utilities','Travel','Education','Savings','Investment','Fees']
  function decimal(s) {
    requireOK(match(s,/^-?(?:0|[1-9]\d{0,10})(?:\.\d{1,12})?$/))
    const [whole,fraction='']=s.replace('-','').split('.')
    return BigInt(whole+fraction.padEnd(12,'0'))*(s.startsWith('-')?-1n:1n)
  }
  exact(packet,'schema asOf accounts rows positions positionTotals')
  requireOK([2,3,4].includes(packet.schema) && date(packet.asOf))
  for (const list of [packet.accounts,packet.rows,packet.positions,packet.positionTotals])
    requireOK(Array.isArray(list))
  requireOK(packet.accounts.length>0 && packet.accounts.length<=99)
  for (const a of packet.accounts) {
    exact(a,'bank alias currency coverageStart coverageEnd opening closing count credits debits categories')
    requireOK(date(a.coverageStart) && date(a.coverageEnd) &&
      a.coverageStart<=a.coverageEnd && a.coverageEnd<=packet.asOf)
    requireOK(a.bank==='UOB' && match(a.alias,/^A(0[1-9]|[1-9]\d)$/) && a.currency==='SGD' &&
      !groups.has(a.alias) && [a.opening,a.closing,a.count,a.credits,a.debits].every(integer) &&
      a.count>=0 && a.credits>=0 && a.debits>=0 && Array.isArray(a.categories))
    groups.set(a.alias,{start:a.coverageStart,end:a.coverageEnd,count:0,credits:0,debits:0,labels:new Map()})
  }
  for (const row of packet.rows) {
    exact(row,'id alias date amount category status')
    const g=groups.get(row.alias)
    requireOK(g && date(row.date) && g.start<=row.date && row.date<=g.end && match(row.id,/^[0-9a-f]{64}$/) &&
      !ids.has(row.id) && integer(row.amount) && (vocabulary.includes(row.category) || match(row.category,/^C[0-9]{3}$/)) &&
      match(row.status,/^R[0-9]{2}$/))
    ids.add(row.id)
    g.count++
    if (row.amount>0) g.credits+=row.amount
    else g.debits-=row.amount
    const key=row.category+'/'+row.status
    const label=g.labels.get(key) || {count:0,net:0}
    label.count++
    label.net+=row.amount
    requireOK(integer(g.credits) && integer(g.debits) && integer(label.net))
    g.labels.set(key,label)
  }
  for (const a of packet.accounts) {
    const g=groups.get(a.alias)
    requireOK(g.count===a.count && g.credits===a.credits && g.debits===a.debits &&
      a.opening+g.credits-g.debits===a.closing)
    for (const label of a.categories) {
      exact(label,'category status count net')
      requireOK(typeof label.category==='string' && typeof label.status==='string')
      const key=label.category+'/'+label.status
      const l=g.labels.get(key)
      requireOK(l && l.count===label.count && l.net===label.net)
      g.labels.delete(key)
    }
    requireOK(!g.labels.size)
  }
  const group = p => {
    requireOK(date(p.date) && p.date<=packet.asOf && ['IBKR','Tiger'].includes(p.broker) &&
      ['SGD','USD','HKD','GBP','EUR'].includes(p.currency))
    return [p.date,p.broker,p.currency].join('/')
  }
  for (const p of packet.positions) {
    exact(p,'date broker instrument currency units value')
    const key=group(p)
    const id=p.broker+'/'+p.instrument
    requireOK(match(p.instrument,/^S[0-9]{3}$/) && !positions.has(id))
    requireOK(decimal(p.units)>0n)
    const value=decimal(p.value)
    requireOK(value>=0n)
    positions.add(id)
    const t=totals.get(key)||{count:0,value:0n}
    t.count++
    t.value+=value
    totals.set(key,t)
  }
  const released = new Set()
  requireOK(packet.schema===2 || packet.positionTotals.length>0)
  // Schema 4 is limited to one verified IBKR release. Its exact source
  // reconciliation is checked offline before approving the whole packet hash.
  const precision=packet.schema===4
  requireOK(!precision || packet.positionTotals.length===1)
  for (const target of packet.positionTotals) {
    if (packet.schema>=3) {
      exact(target,'date broker currency count groups stock navCash nav released'+(precision?' reconciliation':''))
      group(target)
      requireOK(!released.has(target.broker) && target.released===true &&
        Array.isArray(target.groups) && target.groups.length>0 && target.groups.length<=5)
      released.add(target.broker)
      let count=0, stock=0n, trade=0n, converted=false
      const seen=new Set(), unit=decimal('1')
      for (const g of target.groups) {
        exact(g,'currency count value settled trade rate rateDate')
        const key=group({broker:target.broker,date:target.date,currency:g.currency})
        const t=totals.get(key)||{count:0,value:0n}
        const settled=decimal(g.settled), cash=decimal(g.trade), rate=decimal(g.rate)
        requireOK(!seen.has(g.currency) && g.rateDate===target.date && rate>0n &&
          (g.currency!==target.currency || rate===unit) &&
          g.count===t.count && decimal(g.value)===t.value && cash>=0n && settled>=0n)
        // Each rate is base per native unit on this release date. Keep the
        // full product scale. No cent tolerance, FX lookup or balancing entry.
        stock+=t.value*rate
        trade+=cash*rate
        if (g.currency!==target.currency && cash>0n && rate!==unit) converted=true
        count+=t.count
        seen.add(g.currency)
        totals.delete(key)
      }
      const nav=decimal(target.nav)*unit, cash=decimal(target.navCash)*unit
      requireOK(count===target.count && stock===decimal(target.stock)*unit &&
        cash>=0n && stock+cash===nav)
      if (!precision) requireOK(trade===cash)
      else {
        const proof=target.reconciliation
        exact(proof,'scale calculated difference')
        requireOK(converted && target.broker==='IBKR' && Number.isInteger(proof.scale) &&
          proof.scale>=2 && proof.scale<=12)
        // Multiplying two 12-place decimals can require 24 fractional digits.
        const product = s => {
          requireOK(match(s,/^-?(?:0|[1-9]\d{0,10})(?:\.\d{1,24})?$/))
          const [whole,frac='']=s.replace('-','').split('.')
          return BigInt(whole+frac.padEnd(24,'0'))*(s.startsWith('-')?-1n:1n)
        }
        const difference=product(proof.difference)
        const magnitude=difference<0n?-difference:difference
        const navUnit=10n**BigInt(24-proof.scale)
        const halfCent=5n*10n**21n
        requireOK(nav%navUnit===0n && stock+trade===product(proof.calculated) &&
          difference===trade-cash && magnitude>0n && magnitude<=navUnit &&
          magnitude<halfCent)
      }
      continue
    }
    exact(target,'date broker currency count value cash nav released')
    const key=group(target),t=totals.get(key)||{count:0,value:0n}
    const cash=decimal(target.cash)
    requireOK(!released.has(target.broker) && target.released===true && t.count===target.count &&
      cash>=0n && t.value===decimal(target.value) && t.value+cash===decimal(target.nav))
    released.add(target.broker)
    totals.delete(key)
  }
  requireOK(!totals.size)
  const text=JSON.stringify(packet)
  requireOK(text.length<=maxPacket)
  return text
}
