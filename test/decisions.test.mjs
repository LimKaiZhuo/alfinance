import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openApp } from '../src/app.mjs'
import { importStatement, ledger } from '../src/accounting.mjs'
import { objectStore } from '../src/store.mjs'
import { classifyLines, matchPending } from '../src/review.mjs'

function sandbox(t) {
  const dir = mkdtempSync('.acceptance-')
  const app = openApp(dir)
  const run = (action, target, fields = {}) => app.execute({
    requestId: randomUUID(), action,
    ...(target && {caseId: target.id, revision: target.revision}),
    ...fields
  })
  t.after(() => {
    app.close()
    rmSync(dir, {recursive:true, force:true})
  })
  return {dir, app, run}
}

// Exercise the adapter boundary directly. The public demo exposes only one statement.
function addSecondAccount(dir) {
  const bytes = Buffer.from(JSON.stringify({
    ...JSON.parse(readFileSync(new URL('../fixtures/uob.json', import.meta.url))),
    account: '4822'
  }))
  const db = new DatabaseSync(join(dir, 'local.sqlite'))
  try {
    const store = objectStore(dir, db)
    db.exec('BEGIN IMMEDIATE')
    importStatement(db, bytes, store.stage(bytes, 'application/json'))
    const {lines} = ledger(db)
    classifyLines(db, lines)
    matchPending(db, lines)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

test('Undo includes new account candidates without disturbing a confirmed link during import', t => {
  const {dir, app, run} = sandbox(t)
  run('receipt')
  run('statement')
  const match = () => app.state().cases.find(c => c.kind === 'match')
  const selected = match().candidates[1]
  run('link', match(), {lineId:selected})
  const confirmed = match()
  addSecondAccount(dir)
  assert.deepEqual(match(), confirmed)
  const beforeUndo = app.state().lines
  const expected = beforeUndo.filter(l => l.amount === -1280).map(l => l.id)
  assert.equal(expected.length, 4)
  run('undo', confirmed)
  const reopened = match()
  assert.equal(reopened.status, 'open')
  assert.equal(reopened.choice, null)
  assert.equal(reopened.revision, confirmed.revision + 1)
  assert.deepEqual(reopened.candidates, expected)
  run('link', reopened, {lineId:expected[3]})
  assert.equal(match().choice, expected[3])
  assert.deepEqual(app.state().lines, beforeUndo)
})

test('One app reader cannot extend the classification allowlist in another app', t => {
  const reader = sandbox(t)
  const writer = sandbox(t)
  writer.run('statement')
  const before = writer.app.state()
  const target = before.cases.find(c => c.kind === 'category')
  const category = 'Unsupported choice'
  const list = reader.app.state().categories
  if (!Object.isFrozen(list)) list.push(category)
  assert.throws(() => writer.run('classify', target, {category}), /Invalid choice/)
  assert.equal(writer.app.state().categories.includes(category), false)
  assert.deepEqual(writer.app.state(), before)
})
