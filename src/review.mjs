import { ledger } from './accounting.mjs'

// Decisions refer to immutable line IDs. Only accounting can create bank facts.
export function initReview(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS receipts (
      id TEXT PRIMARY KEY, merchant TEXT NOT NULL, date TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0), currency TEXT NOT NULL,
      digest TEXT NOT NULL UNIQUE REFERENCES objects(digest)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS classifications (
      line_id TEXT PRIMARY KEY REFERENCES lines(id), category TEXT,
      reason TEXT NOT NULL, rule_version INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS cases (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL,
      receipt_id TEXT UNIQUE REFERENCES receipts(id),
      line_id TEXT UNIQUE REFERENCES lines(id),
      status TEXT NOT NULL CHECK(status IN ('waiting','open','deferred','resolved')),
      revision INTEGER NOT NULL DEFAULT 1, choice TEXT,
      CHECK ((kind='match' AND receipt_id IS NOT NULL AND line_id IS NULL)
          OR (kind='category' AND receipt_id IS NULL AND line_id IS NOT NULL)),
      CHECK ((status='resolved') = (choice IS NOT NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS candidates (
      case_id TEXT NOT NULL REFERENCES cases(id), line_id TEXT NOT NULL REFERENCES lines(id),
      reason TEXT NOT NULL, PRIMARY KEY(case_id,line_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS links (
      case_id TEXT PRIMARY KEY, line_id TEXT NOT NULL,
      FOREIGN KEY(case_id,line_id) REFERENCES candidates(case_id,line_id)
    ) STRICT;
  `)
}

export const categories = Object.freeze(['Shopping','Dining','Transport','Groceries','Services','Other'])

export function classifyLines(db, lines) {
  const insert = db.prepare('INSERT OR IGNORE INTO classifications VALUES(?,?,?,1)')
  const unknown = db.prepare("INSERT INTO cases(id,kind,line_id,status) VALUES(?,'category',?,'open')")
  for (const line of lines) {
    const dining = line.description === 'Juniper Cafe' && line.amount < 0
    const result = insert.run(line.id, dining ? 'Dining' : null,
      dining ? 'Exact merchant rule · Juniper Cafe · v1' : 'No matching rule · v1')
    if (result.changes && !dining) unknown.run('category-' + line.id, line.id)
  }
}

// The extraction double is pinned to the original synthetic bytes.
export function receive(db, digest) {
  if (digest !== '0710470a054bad7e535b17c91741690bbbd41c763fbfa4fd90755c9fa7277a02')
    throw Error('Unsupported receipt')
  const result = db.prepare(`INSERT INTO receipts VALUES('AF-731','Juniper Cafe',
    '2026-06-18',1280,'SGD',?) ON CONFLICT(digest) DO NOTHING`).run(digest)
  if (result.changes) db.exec(`INSERT INTO cases(id,kind,receipt_id,status)
    VALUES('match-AF-731','match','AF-731','waiting')`)
  return {duplicate: !result.changes}
}

function addCandidates(db, caseId, receipt, lines) {
  const suggest = db.prepare('INSERT OR IGNORE INTO candidates VALUES(?,?,?)')
  let added = 0
  for (const line of lines) {
    if (line.currency === receipt.currency && line.amount === -receipt.amount &&
        line.description === receipt.merchant && line.date === receipt.date)
      added += suggest.run(caseId, line.id, 'Same date, merchant, currency and amount').changes
  }
  return added
}

export function matchPending(db, lines) {
  const pending = db.prepare(`SELECT r.*, c.id AS caseId FROM receipts r
    JOIN cases c ON c.receipt_id=r.id WHERE c.status!='resolved'`).all()
  for (const r of pending) {
    if (addCandidates(db, r.caseId, r, lines))
      db.prepare("UPDATE cases SET status='open',revision=revision+1 WHERE id=?").run(r.caseId)
  }
}

function cases(db) {
  const items = db.prepare(`SELECT id,kind,coalesce(receipt_id,line_id) subjectId,
    revision,status,choice FROM cases ORDER BY kind DESC,rowid`).all()
  const candidates = db.prepare('SELECT line_id,reason FROM candidates WHERE case_id=? ORDER BY rowid')
  return items.map(item => {
    const options = candidates.all(item.id)
    return {...item, candidates: options.map(o => o.line_id), basis: options[0]?.reason ?? null}
  })
}

export function review(db, lines) {
  const labels = db.prepare('SELECT category,reason FROM classifications WHERE line_id=?')
  return {
    lines: lines.map(line => ({...line,...labels.get(line.id)})),
    receipts: db.prepare('SELECT * FROM receipts ORDER BY id').all().map(r => ({...r})),
    cases: cases(db), categories
  }
}

export function decide(db, {caseId,revision,action,lineId,category}) {
  const current = cases(db).find(c => c.id === caseId)
  if (!current || current.revision !== revision) throw Error('Revision conflict')
  let status = 'resolved', choice = null
  if (action === 'undo') {
    if (current.status !== 'resolved') throw Error('Nothing to undo')
    status = 'open'
    if (current.kind === 'match') {
      db.prepare('DELETE FROM links WHERE case_id=?').run(caseId)
      // Imports leave resolved cases alone. Include newer lines in this undo revision.
      const receipt = db.prepare('SELECT * FROM receipts WHERE id=?').get(current.subjectId)
      addCandidates(db, caseId, receipt, ledger(db).lines)
    }
  } else {
    if (!['open','deferred'].includes(current.status)) throw Error('Case is not actionable')
    if (action === 'defer' && current.status === 'open') status = 'deferred'
    else if (action === 'classify' && current.kind === 'category' && categories.includes(category))
      choice = category
    else if (action === 'neither' && current.kind === 'match') choice = 'neither'
    else if (action === 'link' && current.kind === 'match' && current.candidates.includes(lineId)) {
      choice = lineId
      db.prepare('INSERT INTO links VALUES(?,?)').run(caseId, lineId)
    } else throw Error('Invalid choice for this case')
  }
  if (current.kind === 'category' && action !== 'defer')
    db.prepare('UPDATE classifications SET category=?,reason=? WHERE line_id=?')
      .run(choice, choice ? 'Owner decision · this entry only' : 'No matching rule · v1', current.subjectId)
  db.prepare('UPDATE cases SET revision=revision+1,status=?,choice=? WHERE id=?')
    .run(status,choice,caseId)
  return {ok:true}
}
