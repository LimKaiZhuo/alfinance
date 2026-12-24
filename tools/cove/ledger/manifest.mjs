// This executable always constructs fictional inputs in memory.
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {kzTarget, recoverKZ} from './recover.mjs'
import {syntheticPacket} from '../../../test/synthetic-packet.mjs'
import {planImport} from '../../../src/cove/ledger/index.mjs'

export const hash = text => createHash('sha256').update(text).digest('hex')
export const scope = {ownerId:'synthetic', issuer:'test-extractor', snapshot:hash('synthetic-snapshot')}

export function december() {
  const rows = Array.from({length:104}, (_,i) => ({
    id:'posting-' + i, ref:'reference-' + Math.floor(i / 2),
    date:'2001-12-07', purchase:'2001-12-06', description:'Example', amount:-10, signals:[]
  }))
  const cycle = {id:'cycle', digest:hash('synthetic-cycle'), bank:'UOB', kind:'card', account:'successor',
    currency:'SGD', start:null, end:'2001-12-30', opening:0, closing:-1040, replacement:false, rows}
  const transferred = {...cycle, id:'transferred', digest:hash('synthetic-previous'), account:'predecessor',
    replacement:true, end:'2001-12-15', rows:rows.map(r => ({...r,id:'previous-' + r.id}))}
  return {cycle, transferred}
}

export function manifest() {
  const {cycle, transferred} = december()
  const first = planImport(scope, {...scope, statements:[cycle, transferred]})
  const replay = planImport(first.next, {...scope, statements:[transferred, cycle]})
  if (!first.ok || !replay.ok || first.after.rows !== 104 || replay.added.length ||
    replay.regression.unchanged !== 104 || replay.after.excludedPostings !== 104) throw Error('Synthetic regression')
  const packet = syntheticPacket(), key = Buffer.alloc(32)
  const entry = {statement:'example', fingerprint:'line-a', alias:'A01', date:'2026-01-02', amount:-1,
    code:'C001', status:'R01', category:'Dining', sourceRef:'review', approved:true}
  packet.rows[0].id = kzTarget(key,entry.alias,entry.statement,entry.fingerprint)
  packet.rows[0].category = packet.accounts[0].categories[0].category = entry.code
  const {before,after,regression} = recoverKZ({...scope,packet}, {
    ownerId:scope.ownerId,snapshot:scope.snapshot,entries:[entry]
  },key)
  if (before.decisions.coded !== 1 || before.decisions.withCandidates !== 0 ||
      after.decisions.recovered !== 1 || regression.manualChanged) throw Error('Synthetic history regression')
  const recovery = {before:before.decisions, after:after.decisions, regression}
  return {synthetic:true, recovery, before:first.before, after:first.after, regression:first.regression,
    replay:{duplicates:replay.duplicates, revision:replay.next.revision, regression:replay.regression}}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(manifest(), null, 2) + '\n')
}
