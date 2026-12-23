import { createHash } from 'node:crypto';

// The import boundary accepts only reconciled statements. The caller owns the
// transaction spanning these tables, the stored object reference and review.
export function initAccounting(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS statements (
      id TEXT PRIMARY KEY,
      bank TEXT NOT NULL,
      account TEXT NOT NULL,
      period TEXT NOT NULL,
      currency TEXT NOT NULL,
      digest TEXT NOT NULL UNIQUE,
      parser TEXT NOT NULL,
      opening INTEGER NOT NULL,
      closing INTEGER NOT NULL,
      net INTEGER NOT NULL,
      debits INTEGER NOT NULL CHECK (debits >= 0),
      credits INTEGER NOT NULL CHECK (credits >= 0),
      page_count INTEGER NOT NULL,
      line_count INTEGER NOT NULL,
      CHECK (closing = opening + net AND net = credits - debits),
      UNIQUE (bank, account, period, currency),
      UNIQUE (id, currency)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS lines (
      id TEXT PRIMARY KEY,
      statement_id TEXT NOT NULL,
      page INTEGER NOT NULL CHECK (page > 0),
      row INTEGER NOT NULL CHECK (row > 0),
      raw_text TEXT NOT NULL,
      date TEXT NOT NULL,
      booked TEXT NOT NULL,
      description TEXT NOT NULL,
      reference TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK (amount <> 0),
      currency TEXT NOT NULL,
      FOREIGN KEY (statement_id, currency) REFERENCES statements (id, currency),
      UNIQUE (statement_id, page, row)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS postings (
      line_id TEXT NOT NULL REFERENCES lines (id),
      side TEXT NOT NULL CHECK (side IN ('bank','clearing')),
      amount INTEGER NOT NULL,
      currency TEXT NOT NULL,
      PRIMARY KEY (line_id, side)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS journal_line AFTER INSERT ON lines
    BEGIN
      INSERT INTO postings (line_id, side, amount, currency) VALUES
        (NEW.id, 'bank', NEW.amount, NEW.currency),
        (NEW.id, 'clearing', -NEW.amount, NEW.currency);
    END;
  `);
  for (const table of ['statements', 'lines', 'postings']) {
    for (const operation of ['UPDATE', 'DELETE']) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS protect_${table}_${operation}
        BEFORE ${operation} ON ${table}
        BEGIN SELECT RAISE(ABORT, 'immutable accounting record'); END;
      `);
    }
  }
  // SQLite otherwise skips delete triggers on INSERT OR REPLACE.
  db.exec('PRAGMA recursive_triggers = ON');
}

function requireValid(ok, message) {
  if (!ok) throw new Error(message);
}

function validDate(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(text);
  return Number.isFinite(+date) && date.toISOString().startsWith(text);
}

function minor(text) {
  requireValid(typeof text === 'string' && /^-?(0|[1-9]\d{0,13})\.\d{2}$/.test(text),
    'Invalid statement money format');
  const value = Number(text.replace('.', ''));
  requireValid(Number.isSafeInteger(value) && !Object.is(value, -0), 'Invalid statement amount');
  return value;
}

// Only the adapter knows this illustrative UOB layout. Additional adapters
// must supply the same statement controls and normalized, located lines.
function parseUob(doc) {
  const { bank, account, period, currency, count, pageCount, pages } = doc;
  requireValid(bank === 'UOB' && currency === 'SGD' &&
    typeof account === 'string' && /^\d{4}$/.test(account) &&
    typeof period === 'string' && validDate(period + '-01'), 'Invalid statement scope');
  requireValid(Array.isArray(pages) && pages.length === pageCount && pageCount > 0,
    'Statement page count mismatch');
  const lines = [];
  for (const [index, sheet] of pages.entries()) {
    requireValid(sheet?.page === index + 1 && Array.isArray(sheet.rows) && sheet.rows.length,
      'Missing or invalid statement page');
    for (const [offset, raw] of sheet.rows.entries()) {
      requireValid(typeof raw === 'string' && !/[\x00-\x1f\x7f]/.test(raw), 'Invalid statement row');
      const fields = raw.split('|');
      const [locator, date, booked, description, reference, value] = fields;
      requireValid(fields.length === 6 && locator === String(offset + 1) &&
        description.trim() && reference.trim(), 'Invalid statement row or locator');
      requireValid(validDate(date) && validDate(booked) && booked.startsWith(period) && date <= booked,
        'Invalid statement dates');
      const amount = minor(value);
      requireValid(amount !== 0, 'Zero movement');
      lines.push({ page: sheet.page, row: offset + 1, raw, date, booked, description, reference, amount });
    }
  }
  return {
    bank, account, period, currency, count, pageCount, lines, parser: 'fictional-uob-v1',
    opening: minor(doc.opening), closing: minor(doc.closing),
    debits: minor(doc.debits), credits: minor(doc.credits)
  };
}

const adapters = new Map([['fictional-uob-v1', parseUob]]);

function reconcile(db, statement) {
  const { bank, account, period, currency, opening, closing, lines } = statement;
  requireValid(lines.length === statement.count, 'Statement row count mismatch');
  let debits = 0, credits = 0;
  for (const { amount } of lines) {
    if (amount < 0) debits -= amount;
    else credits += amount;
  }
  requireValid(debits === statement.debits && credits === statement.credits,
    'Statement totals mismatch');
  const net = credits - debits;
  requireValid(opening + net === closing, 'Statement balance mismatch');

  // Check either neighbor, so backfilling the prior month cannot hide a gap.
  const neighbors = db.prepare(`
    SELECT period, opening, closing FROM statements
    WHERE bank = ? AND account = ? AND currency = ?
      AND period BETWEEN strftime('%Y-%m', ?, '-1 month') AND strftime('%Y-%m', ?, '+1 month')
  `).all(bank, account, currency, period + '-01', period + '-01');
  for (const neighbor of neighbors) {
    requireValid(neighbor.period !== period, 'Statement period conflict');
    requireValid(neighbor.period < period ? neighbor.closing === opening : neighbor.opening === closing,
      'Adjacent statement balance mismatch');
  }
  return net;
}

export function importStatement(db, bytes, digest) {
  requireValid(Buffer.isBuffer(bytes) && bytes.length <= 512 * 1024, 'Invalid statement size');
  requireValid(createHash('sha256').update(bytes).digest('hex') === digest, 'Statement digest mismatch');
  const existing = db.prepare('SELECT id FROM statements WHERE digest = ?').get(digest);
  if (existing) return { id: existing.id, duplicate: true };

  let doc;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('Invalid statement JSON');
  }
  const parse = adapters.get(doc?.format);
  requireValid(parse, 'Unsupported statement format');
  const statement = parse(doc);
  const net = reconcile(db, statement);
  const { bank, account, period, currency, parser, opening, closing, debits, credits, pageCount, count } = statement;
  const id = 'stmt_' + digest;
  db.prepare(`
    INSERT INTO statements (id, bank, account, period, currency, digest, parser, opening, closing,
      net, debits, credits, page_count, line_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, bank, account, period, currency, digest, parser, opening, closing, net, debits, credits, pageCount, count);
  const insert = db.prepare(`
    INSERT INTO lines (id, statement_id, page, row, raw_text, date, booked, description,
      reference, amount, currency) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const { page, row, raw, date, booked, description, reference, amount } of statement.lines) {
    insert.run(`line_${digest}_${page}_${row}`, id, page, row, raw, date, booked, description,
      reference, amount, currency);
  }
  return { id, duplicate: false };
}

export function ledger(db) {
  const statements = db.prepare(`
    SELECT id, bank, account, period, currency, digest, opening, closing, net,
      opening + net - closing AS difference, parser
    FROM statements ORDER BY period, bank, account, currency
  `).all();
  const lines = db.prepare(`
    SELECT l.id, l.statement_id AS statementId, l.page, l.row, l.date, l.booked, l.description,
      l.reference, l.amount, l.currency
    FROM lines l JOIN statements s ON s.id = l.statement_id
    ORDER BY s.period, s.bank, s.account, s.currency, l.page, l.row
  `).all();
  return { statements, lines };
}
