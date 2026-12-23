import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { initAccounting, importStatement, ledger } from '../src/accounting.mjs';

const source = readFileSync(new URL('../fixtures/uob.json', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initAccounting(db);
  function submit(bytes = source) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = importStatement(db, bytes, digest(bytes));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { db, submit };
}

function edited(edit) {
  const statement = JSON.parse(source);
  edit(statement, statement.pages[0].rows);
  return Buffer.from(JSON.stringify(statement));
}

test('A1: exact source trace, dates, amount and duplicate protection', t => {
  const { db, submit } = setup(t);
  const { id, duplicate } = submit();
  assert.equal(duplicate, false);
  assert.deepEqual(submit(), { id, duplicate: true });
  const { statements, lines } = ledger(db);
  assert.equal(statements.length, 1);
  assert.deepEqual({ ...statements[0] }, {
    id, bank: 'UOB', account: '4821', period: '2026-06', currency: 'SGD',
    digest: digest(source), opening: 428650, closing: 421810, net: -6840,
    difference: 0, parser: 'fictional-uob-v1'
  });
  assert.equal(new Set(lines.map(line => line.id)).size, 3);
  assert.deepEqual(lines.map(({ id: _, ...line }) => line), [
    { statementId: id, page: 1, row: 1, date: '2026-06-18', booked: '2026-06-18',
      description: 'Juniper Cafe', reference: 'JC-1432', amount: -1280, currency: 'SGD' },
    { statementId: id, page: 1, row: 2, date: '2026-06-18', booked: '2026-06-18',
      description: 'Juniper Cafe', reference: 'JC-1806', amount: -1280, currency: 'SGD' },
    { statementId: id, page: 1, row: 3, date: '2026-06-20', booked: '2026-06-22',
      description: 'Orbit Works', reference: 'OW-7120', amount: -4280, currency: 'SGD' }
  ]);
  assert.deepEqual(db.prepare('SELECT raw_text FROM lines ORDER BY row').all().map(r => r.raw_text),
    JSON.parse(source).pages[0].rows);
});

test('A1: equal purchases with identical descriptions, amounts, dates and references stay distinct', t => {
  const { db, submit } = setup(t);
  submit(edited((s, rows) => { rows[1] = rows[0].replace(/^1/, '2'); }));
  const [first, second] = ledger(db).lines;
  assert.notEqual(first.id, second.id);
  assert.equal(first.reference, second.reference);
  assert.equal(first.amount, second.amount);
});

test('A1: invalid input cannot reach accounting or replace the last good statement', t => {
  const { db, submit } = setup(t);
  assert.throws(() => importStatement(db, source, 'wrong'), /digest/);
  assert.throws(() => submit(Buffer.from('{')), /JSON/);
  assert.throws(() => submit(Buffer.alloc(524289)), /size/);
  submit();
  const before = ledger(db);
  for (const [edit, reason] of [
    [s => { s.format = 'unsupported'; }, /format/],
    [s => { s.currency = 'USD'; }, /scope/],
    [s => { s.closing = '4218.11'; }, /balance/],
    [s => { s.closing = '4218.101'; }, /money/],
    [s => { s.closing = '99999999999999.99'; }, /amount/],
    [s => { s.debits = '68.41'; }, /totals/],
    [s => { s.pageCount = 2; }, /page count/],
    [s => { s.pages[0].page = 2; }, /page/],
    [(s, rows) => { rows.pop(); }, /row count/],
    [(s, rows) => { rows[1] = rows[0]; }, /locator/],
    [(s, rows) => { rows[0] = rows[0].replace('06-18', '06-31'); }, /dates/],
    [(s, rows) => { rows[0] = rows[0].replace('JC-1432', 'JC-1433'); }, /conflict/]
  ]) {
    assert.throws(() => submit(edited(edit)), reason);
    assert.deepEqual(ledger(db), before);
  }
});

function month(period, opening, closing) {
  return edited((s, rows) => {
    Object.assign(s, { period, opening, closing, credits: '1.25', debits: '0.00', count: 1 });
    rows.splice(0, rows.length, `1|${period}-15|${period}-16|Interest|CR-1|1.25`);
  });
}

test('A1: adjacent balances checked in either import order and by account', t => {
  const { db, submit } = setup(t);
  submit();
  assert.throws(() => submit(month('2026-07', '4218.11', '4219.36')), /Adjacent/);
  assert.throws(() => submit(month('2026-05', '4285.26', '4286.51')), /Adjacent/);
  submit(month('2026-07', '4218.10', '4219.35'));
  submit(month('2026-05', '4285.25', '4286.50'));
  submit(edited(s => { s.account = '4822'; }));
  assert.deepEqual(ledger(db).statements.map(s => s.net), [125, -6840, -6840, 125]);
});

test('A2: each journal pair balances in source currency and accounting facts are immutable', t => {
  const { db, submit } = setup(t);
  submit();
  submit(month('2026-07', '4218.10', '4219.35'));
  assert.equal(db.prepare('SELECT count(*) n FROM postings').get().n, 8);
  for (const line of ledger(db).lines) {
    const postings = db.prepare('SELECT * FROM postings WHERE line_id = ? ORDER BY side').all(line.id);
    assert.deepEqual(postings.map(p => [p.currency, p.side, p.amount]), [
      ['SGD', 'bank', line.amount], ['SGD', 'clearing', -line.amount]
    ]);
  }
  for (const table of ['lines', 'statements', 'postings']) {
    assert.throws(() => db.exec(`UPDATE ${table} SET currency = 'USD'`), /immutable/);
    assert.throws(() => db.exec(`DELETE FROM ${table}`), /immutable/);
    assert.throws(() => db.exec(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`), /immutable/);
  }
});

test('A2: caller rollback removes partially inserted rows and journal entries', t => {
  const { db, submit } = setup(t);
  db.exec(`CREATE TRIGGER interrupt BEFORE INSERT ON lines WHEN NEW.row = 2
           BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END`);
  assert.throws(() => submit(), /interruption/);
  assert.deepEqual(ledger(db), { statements: [], lines: [] });
  assert.equal(db.prepare('SELECT count(*) n FROM postings').get().n, 0);
});
