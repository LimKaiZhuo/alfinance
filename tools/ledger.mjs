// Offline migration and decision candidate. Only pass a server-derived, pinned
// owner hash. Freeze legacy writers before migration, including on a recheck.
import {inspectPacket,maxPacket} from '../src/snapshot.mjs'

const check=ok=>{if(!ok)throw Error('Ledger verification failed')}
const hex=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x)
const iso=x=>typeof x==='string' && /^20\d\d-/.test(x) && Number.isFinite(Date.parse(x)) &&
  new Date(x).toISOString()===x
const day=x=>typeof x==='string' && x.length===10 && iso(x+'T00:00:00.000Z')
const encode=x=>new TextEncoder().encode(x)
const digestOf=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
  n=>n.toString(16).padStart(2,'0')).join('')
const decisionKeys=['snapshot','row_id','version','request_id','category','status','reason','decided_at']
const categories=['Dining','Shopping','Transport','Groceries','Services','Other','Unclassified','Income',
  'Transfer','Housing','Utilities','Travel','Education','Savings','Investment','Fees']

export function validateDecision(event) {
  check(event && typeof event==='object' && !Array.isArray(event) &&
    Object.keys(event).length===decisionKeys.length && decisionKeys.every(k=>Object.hasOwn(event,k)))
  const {snapshot,row_id,version,request_id,category,status,reason,decided_at}=event
  check(hex(snapshot) && hex(row_id) && Number.isSafeInteger(version) && version>0 &&
    typeof request_id==='string' && /^[a-f0-9]{32}$/.test(request_id) &&
    typeof category==='string' && (categories.includes(category) || /^C\d{3}$/.test(category)) &&
    typeof status==='string' && /^R\d{2}$/.test(status) && ['review','correction','undo'].includes(reason) &&
    (version>1 || reason!=='undo') && iso(decided_at))
  return true
}

export async function decide(db,owner,event) {
  check(hex(owner))
  validateDecision(event)
  const values=decisionKeys.map(k=>event[k])
  // Active version, contiguous event number and request ownership are all
  // checked by the same write. Do not infer insertion from trigger changes.
  const added=await db.prepare(`INSERT INTO ledger_decision
    (owner_hash,snapshot,row_id,version,request_id,category,status,reason,decided_at)
    SELECT owner_hash, digest, row_id, ?, ?, ?, ?, ?, ? FROM active_ledger
    WHERE owner_hash=? AND digest=? AND row_id=? AND version+1=?
      AND NOT EXISTS(SELECT 1 FROM ledger_decision WHERE owner_hash=? AND request_id=?)
    RETURNING version`).bind(...values.slice(2),owner,...values.slice(0,3),owner,values[3]).all()
  check(added.success)
  if (added.results.length===1) return {duplicate:false}
  const existing=await db.prepare(`SELECT d.* FROM ledger_decision d JOIN active_projection p
    ON p.owner_hash=d.owner_hash AND p.digest=d.snapshot
    WHERE d.owner_hash=? AND d.request_id=?`).bind(owner,values[3]).first()
  if (!existing || !decisionKeys.every((k,i)=>existing[k]===values[i])) throw Error('Decision conflict')
  return {duplicate:true}
}

// Fixed SQL identifiers and positions. No submitted property names, strings
// or values are ever interpolated into a query. Input decimals stay TEXT.
const layout=[
  ['bank_account','alias ordinal bank currency coverage_start coverage_end opening closing row_count credits debits','ordinal'],
  ['category_control','alias ordinal category status row_count net','alias,ordinal'],
  ['ledger_entry','row_id ordinal alias booking_date cents category status','ordinal'],
  ['holding_set','broker ordinal source_kind period_start as_of base_currency position_count total_units stock nav_cash nav precision_scale calculated difference','ordinal'],
  ['holding','broker instrument ordinal currency units close_price market_value','ordinal'],
  ['currency_component','broker currency ordinal position_count native_value reported_cash settled trade rate rate_date','broker,ordinal']
].map(([table,columns,order])=>{
  const fields=columns.split(' ')
  const extract=fields.map((_,i)=>"json_extract(value,'$["+i+"]')").join(',')
  return {
    table,fields,
    insert:'INSERT INTO '+table+'(owner_hash,digest,'+fields.join(',')+') SELECT ?,?,'+extract+
      ' FROM json_each(?) WHERE 1 ON CONFLICT DO NOTHING',
    select:'SELECT '+fields.join(',')+' FROM '+table+' WHERE owner_hash=? AND digest=? ORDER BY '+order+' LIMIT ?'
  }
})

function project(packet) {
  const accounts=[],labels=[],entries=[],sets=[],positions=[],components=[]
  packet.accounts.forEach((a,i)=>{
    accounts.push([a.alias,i,a.bank,a.currency,a.coverageStart,a.coverageEnd,a.opening,a.closing,a.count,a.credits,a.debits])
    a.categories.forEach((c,j)=>labels.push([a.alias,j,c.category,c.status,c.count,c.net]))
  })
  packet.rows.forEach((r,i)=>entries.push([r.id,i,r.alias,r.date,r.amount,r.category,r.status]))
  packet.positionTotals.forEach((t,i)=>{
    const proof=t.reconciliation
    sets.push([t.broker,i,'release',null,t.date,t.currency,t.count,null,t.stock??t.value,
      t.navCash??t.cash,t.nav,proof?.scale??null,proof?.calculated??null,proof?.difference??null])
    for (const [j,g] of (t.groups??[t]).entries()) {
      // v2 reports cash with no trade/settled distinction or separate FX.
      components.push([t.broker,g.currency,j,g.count,g.value,g.cash??null,g.settled??null,
        g.trade??null,g.rate??null,g.rateDate??null])
    }
  })
  for(const p of packet.positions)
    positions.push([p.broker,p.instrument,positions.length,p.currency,p.units,null,p.value])
  const t=packet.tiger
  if(t){
    sets.push(['Tiger',sets.length,t.source,t.start,t.date,t.currency,t.positions.length,t.units,
      t.stock,t.convertedCash,t.nav,null,null,null])
    for(const p of t.positions)
      positions.push(['Tiger',p.instrument,positions.length,t.currency,p.units,p.close,p.value])
    t.cash.forEach((c,i)=>components.push(['Tiger',c.currency,i,null,null,c.balance,null,null,c.rate,c.rateDate]))
  }
  // Only nested arrays need grouping. Preserve the original ordinal within each group.
  const byGroup=(a,b)=>a[0]===b[0]?0:a[0]<b[0]?-1:1
  return {bank_account:accounts,category_control:labels.sort(byGroup),ledger_entry:entries,
    holding_set:sets,holding:positions,currency_component:components.sort(byGroup)}
}

function* bundles(rows){
  // The validator's closed vocabulary limits every projected value to ASCII.
  let part='['
  for(const row of rows) {
    const item=JSON.stringify(row)
    check(item.length<64000)
    if(part.length+item.length>64000) {
      yield part+']'
      part='['
    }
    part+=(part.length===1?'':',')+item
  }
  if(part.length>1) yield part+']'
}

async function backfill(db,owner,digest,packet,alreadyReady){
  const projected=project(packet), operations=[]
  if(!alreadyReady) for(const {table,insert} of layout)
    for(const batch of bundles(projected[table]))
      operations.push(db.prepare(insert).bind(owner,digest,batch))
  // Re-read each typed row with deterministic ordering. A conflict is not
  // authority to replace older values, including unwitnessed partial writes.
  const reads=layout.map(({table,select})=>db.prepare(select).bind(owner,digest,projected[table].length+1))
  const result=await db.batch([...operations,...reads])
  check(result.length===operations.length+reads.length && result.every(r=>r.success))
  for(const [i,{fields,table}] of layout.entries()){
    const actual=result[operations.length+i].results, expected=projected[table]
    check(actual.length===expected.length && actual.every((r,j)=>fields.every((k,n)=>r[k]===expected[j][n])))
  }
}

async function migrate(db,owner) {
  check(hex(owner))
  const query=sql=>db.prepare(sql).bind(owner)
  const [clock,imports,links,markers,counts]=await db.batch([
    query('SELECT revision FROM owner_revision WHERE owner_hash=?'),
    query('SELECT digest,imported_at,rolled_back_at FROM personal_imports WHERE owner_hash=? ORDER BY digest LIMIT 65'),
    query('SELECT * FROM evidence_links WHERE owner_hash=? ORDER BY snapshot,image_hash LIMIT 5001'),
    query('SELECT * FROM projection WHERE owner_hash=? ORDER BY digest LIMIT 65'),
    db.prepare(`SELECT
      (SELECT count(*) FROM personal_chunks WHERE owner_hash=?) AS chunks,
      (SELECT count(*) FROM ledger_decision WHERE owner_hash=?) AS decisions,
      (SELECT count(*) FROM evidence_proof WHERE owner_hash=?) AS proofs`).bind(owner,owner,owner)
  ])
  check([clock,imports,links,markers,counts].every(r=>r.success) && imports.results.length<=64 &&
    links.results.length<=5000 && markers.results.length<=imports.results.length)
  const current=clock.results[0]?.revision??0
  const {chunks,decisions,proofs}=counts.results[0]
  const retired=imports.results.filter(i=>i.rolled_back_at!==null).length
  check(current===imports.results.length+retired+links.results.length+decisions+proofs)
  const existing=new Map(markers.results.map(m=>[m.digest,m]))
  const linksBySnapshot=new Map()
  for (const l of links.results){
    if(!linksBySnapshot.has(l.snapshot))linksBySnapshot.set(l.snapshot,[])
    linksBySnapshot.get(l.snapshot).push(l)
  }
  let partsRead=0
  const ready=[]
  for(const {digest,imported_at,rolled_back_at} of imports.results){
    check(hex(digest) && iso(imported_at) &&
      (rolled_back_at===null || (iso(rolled_back_at) && rolled_back_at>=imported_at)))
    const parts=await db.prepare(`SELECT part,content FROM personal_chunks
      WHERE owner_hash=? AND digest=? ORDER BY part LIMIT 34`).bind(owner,digest).all()
    check(parts.success && parts.results.length>0 && parts.results.length<=Math.ceil(maxPacket/64000))
    partsRead+=parts.results.length
    let raw=''
    for(const [i,{part,content}] of parts.results.entries()){
      check(part===i && typeof content==='string' && content.length>0 && content.length<=64000)
      raw+=content
    }
    const bytes=encode(raw)
    check(bytes.length<=maxPacket && await digestOf(bytes)===digest)
    const packet=JSON.parse(raw)
    check(inspectPacket(packet)===raw)
    const ids=new Set(packet.rows.map(r=>r.id))
    for(const l of linksBySnapshot.get(digest)??[]) {
      check(ids.has(l.row_id) && hex(l.image_hash) && day(l.document_date) &&
        ['Receipt','Statement'].includes(l.kind) && ['png','jpg'].includes(l.extension) &&
        typeof l.file_id==='string' && /^(?=.*[a-zA-Z])[a-zA-Z0-9_-]{20,100}$/.test(l.file_id) &&
        iso(l.linked_at) && l.linked_at>=imported_at && (!rolled_back_at || l.linked_at<=rolled_back_at))
    }
    linksBySnapshot.delete(digest)
    const marker=existing.get(digest)
    if(marker) check(marker.packet_version===packet.schema && marker.as_of===packet.asOf &&
      marker.ready===1 && marker.projection_version===1 && marker.calculation_version===1)
    existing.delete(digest)
    await backfill(db,owner,digest,packet,Boolean(marker))
    ready.push([digest,packet.schema,packet.asOf])
  }
  check(partsRead===chunks && !linksBySnapshot.size && !existing.size)
  if(ready.length){
    // All markers become visible together only under the original revision.
    // A guarded zero-row write is a conflict, never a successful promotion.
    const [write,verified]=await db.batch([
      db.prepare(`INSERT INTO projection
        (owner_hash,digest,packet_version,as_of,projection_version,calculation_version,ready)
        SELECT ?,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),1,1,1
        FROM json_each(?) WHERE EXISTS(SELECT 1 FROM owner_revision WHERE owner_hash=? AND revision=?)
        ON CONFLICT(owner_hash,digest) DO NOTHING`).bind(owner,JSON.stringify(ready),owner,current),
      db.prepare(`SELECT digest,packet_version,as_of FROM projection p JOIN owner_revision r USING(owner_hash)
        WHERE p.owner_hash=? AND r.revision=? AND ready=1 AND projection_version=1 AND calculation_version=1
        ORDER BY digest`).bind(owner,current)
    ])
    check(write.success && verified.success && verified.results.length===ready.length &&
      verified.results.every((x,i)=>x.digest===ready[i][0] && x.packet_version===ready[i][1] && x.as_of===ready[i][2]))
  }
  return {versions:ready.length,revision:current}
}

export async function migrateLedger(db,owner) {
  // Do not forward parsing exceptions, constraint details or SQL parameters.
  try { return await migrate(db,owner) }
  catch { throw Error('Ledger migration stopped') }
}
