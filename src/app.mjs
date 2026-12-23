import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { initAccounting, importStatement, ledger } from './accounting.mjs'
import { initReview, receive, classifyLines, matchPending, review, decide } from './review.mjs'
import { objectStore } from './store.mjs'
import { demoSnapshot, portfolio } from './portfolio.mjs'

const fixtures = {
  receipt: new URL('../fixtures/receipt.svg',import.meta.url),
  statement: new URL('../fixtures/uob.json',import.meta.url)
}

const inputs = {
  receipt: [], statement: [], link: ['lineId'], classify: ['category'],
  undo: [], neither: [], defer: []
}

function validate(command) {
  if (!command || !Object.hasOwn(inputs, command.action) || typeof command.action !== 'string')
    throw Error('Unknown action')
  const {action, requestId} = command
  const fields = ['action', 'requestId', ...inputs[action]]
  if (!['receipt','statement'].includes(action)) fields.push('caseId','revision')
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId) ||
      fields.length !== Object.keys(command).length ||
      fields.some(k => k === 'revision' ? !Number.isSafeInteger(command[k]) :
        typeof command[k] !== 'string' || !command[k] || command[k].length > 160))
    throw Error('Invalid command')
  return JSON.stringify(command,fields)
}

// The rehearsal initializes a distinct fixture before opening its scratch app.
// No HTTP command can seed or replace the read-only portfolio.
export function initPortfolio(db, snapshot = demoSnapshot) {
  portfolio(snapshot) // validate the fixture before writing
  db.exec(`
    CREATE TABLE IF NOT EXISTS portfolio_sample(
      id INTEGER PRIMARY KEY CHECK(id=1), snapshot TEXT NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS preserve_sample BEFORE UPDATE ON portfolio_sample
      BEGIN SELECT RAISE(ABORT,'Immutable portfolio'); END;
    CREATE TRIGGER IF NOT EXISTS protect_sample BEFORE DELETE ON portfolio_sample
      BEGIN SELECT RAISE(ABORT,'Immutable portfolio'); END;
  `)
  db.prepare('INSERT INTO portfolio_sample VALUES(1,?) ON CONFLICT(id) DO NOTHING').run(snapshot)
}

export function storedPortfolio(db) {
  const row = db.prepare('SELECT snapshot FROM portfolio_sample WHERE id=1').get()
  if (!row) throw Error('Missing fictional portfolio')
  return portfolio(row.snapshot)
}

export function openApp(directory) {
  mkdirSync(directory,{recursive:true})
  const db = new DatabaseSync(join(directory,'local.sqlite'))
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON')
  const store = objectStore(directory,db)
  initAccounting(db)
  initReview(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS requests(
      id TEXT PRIMARY KEY, payload TEXT NOT NULL, result TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS audit(
      sequence INTEGER PRIMARY KEY, request_id TEXT UNIQUE NOT NULL REFERENCES requests(id),
      actor TEXT NOT NULL, at TEXT NOT NULL, digest TEXT REFERENCES objects(digest)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS protect_audit BEFORE DELETE ON audit
      BEGIN SELECT RAISE(ABORT,'Immutable history'); END;
    CREATE TRIGGER IF NOT EXISTS preserve_audit BEFORE UPDATE ON audit
      BEGIN SELECT RAISE(ABORT,'Immutable history'); END;
    CREATE TRIGGER IF NOT EXISTS preserve_request BEFORE UPDATE ON requests
      BEGIN SELECT RAISE(ABORT,'Immutable request'); END;
    CREATE TABLE IF NOT EXISTS export_queue(
      sequence INTEGER PRIMARY KEY REFERENCES audit(sequence), verified_at TEXT
    ) STRICT;
  `)

  function transaction(begin, fn) {
    db.exec(begin)
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  transaction('BEGIN IMMEDIATE', () => {
    initPortfolio(db)
    store.sweep(Object.values(fixtures).map(file=>readFileSync(file)))
  })

  function execute(command) {
    const payload = validate(command)
    const {action,requestId} = command
    return transaction('BEGIN IMMEDIATE', () => {
      const cached = db.prepare('SELECT * FROM requests WHERE id=?').get(requestId)
      if (cached) {
        if (cached.payload !== payload) throw Error('Request ID conflict')
        return JSON.parse(cached.result)
      }
      let digest = null, result
      if (action === 'statement' || action === 'receipt') {
        const isBank = action === 'statement'
        const bytes = readFileSync(fixtures[action])
        digest = store.stage(bytes,isBank ? 'application/json' : 'image/svg+xml')
        const outcome = isBank ? importStatement(db,bytes,digest) : receive(db,digest)
        result = {duplicate:outcome.duplicate}
        if (!result.duplicate) {
          const {lines} = ledger(db)
          if (isBank) classifyLines(db,lines)
          matchPending(db,lines)
        }
      } else {
        if (action === 'link') {
          const receipt = db.prepare('SELECT digest FROM receipts JOIN cases ON receipts.id=cases.receipt_id WHERE cases.id=?').get(command.caseId)
          if (!receipt) throw Error('Missing evidence')
          store.read(receipt.digest)
          const source = db.prepare('SELECT digest FROM statements JOIN lines ON lines.statement_id=statements.id WHERE lines.id=?').get(command.lineId)
          if (!source) throw Error('Missing line')
          store.read(source.digest)
        }
        result = decide(db,command)
      }
      db.prepare('INSERT INTO requests VALUES(?,?,?)').run(requestId,payload,JSON.stringify(result))
      if (!result.duplicate) {
        const event = db.prepare("INSERT INTO audit(request_id,actor,at,digest) VALUES(?,'local-owner',?,?)")
          .run(requestId,new Date().toISOString(),digest)
        db.prepare('INSERT INTO export_queue(sequence) VALUES(?)').run(event.lastInsertRowid)
      }
      return result
    })
  }

  function state() {
    return transaction('BEGIN', () => {
      const {statements,lines} = ledger(db)
      const audit = db.prepare(`SELECT a.sequence,a.actor,a.at,a.digest,r.payload FROM audit a
        JOIN requests r ON r.id=a.request_id ORDER BY sequence`).all()
        .map(({payload,...entry}) => ({...entry,...JSON.parse(payload)}))
      return {statements,...review(db, lines),portfolio:storedPortfolio(db),audit}
    })
  }
  return {execute,state,file:store.read,close:()=>db.close()}
}
