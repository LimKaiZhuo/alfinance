import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
test('Candidate migration, credentials and jobs stay out of the production artifact',()=>{
  const names=['0000_pilot.sql','0001_personal.sql','0002_evidence.sql']
  assert.deepEqual(readdirSync('dist/drizzle').sort(),names)
  for(const file of names)assert.deepEqual(readFileSync('dist/drizzle/'+file),readFileSync('drizzle/'+file))
  const bundle=readFileSync('dist/server/index.js','utf8')
  assert.doesNotMatch(bundle,/ledger_decision|owner_revision|backup_journal|active_projection|backup_objects|runBackup|drive\.file|manualExport|api\/personal\/archive|googleapis\.com/)
  assert.match(bundle,/RETURNING digest/)
  assert.match(bundle,/RETURNING image_hash/)
})
