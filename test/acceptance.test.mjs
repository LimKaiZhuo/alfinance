import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { openApp } from '../src/app.mjs';

// Treat the application as a client would. The expected rows below are transcribed
// from contract v1, independent of the import fixture and accounting implementation.
function sandbox(t) {
  const directory = mkdtempSync('.acceptance-');
  const handles = new Set();
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return (replace) => {
    if (replace) {
      replace.close();
      handles.delete(replace);
    }
    const handle = openApp(directory);
    handles.add(handle);
    return handle;
  };
}

function command(action, issue, fields = {}) {
  const target = issue ? { caseId: issue.id, revision: issue.revision } : {};
  return { action, requestId: randomUUID(), ...target, ...fields };
}

function issueOf(app, kind) {
  const matches = app.state().cases.filter(item => item.kind === kind);
  assert.equal(matches.length, 1, 'expected exactly one ' + kind + ' case');
  return matches[0];
}

function checkStatement({ statements, lines }) {
  assert.equal(statements.length, 1);
  const [s] = statements;
  assert.deepEqual([s.bank, s.account, s.period, s.currency], ['UOB', '4821', '2026-06', 'SGD']);
  assert.match(s.digest, /^[0-9a-f]{64}$/);
  assert.ok(s.parser);
  assert.deepEqual([s.opening, s.net, s.closing, s.difference], [428650, -6840, 421810, 0]);
  assert.equal(s.opening + lines.reduce((sum, line) => sum + line.amount, 0), s.closing);
  assert.equal(new Set(lines.map(line => line.id)).size, 3);
  assert.deepEqual(lines.map(line => line.booked), ['2026-06-18', '2026-06-18', '2026-06-22']);
  assert.deepEqual(lines.map(line => [
    line.statementId, line.page, line.row, line.date, line.description,
    line.reference, line.currency, line.amount
  ]), [
    [s.id, 1, 1, '2026-06-18', 'Juniper Cafe', 'JC-1432', 'SGD', -1280],
    [s.id, 1, 2, '2026-06-18', 'Juniper Cafe', 'JC-1806', 'SGD', -1280],
    [s.id, 1, 3, '2026-06-20', 'Orbit Works', 'OW-7120', 'SGD', -4280],
  ]);
}

test('Receipt before statement creates no movements and waits for an exact choice', t => {
  const connect = sandbox(t);
  let app = connect();
  assert.equal(app.execute(command('receipt')).duplicate, false);
  const pending = app.state();
  assert.deepEqual(pending.statements, []);
  assert.deepEqual(pending.lines, []);
  assert.equal(pending.receipts.length, 1);
  const [r] = pending.receipts;
  assert.deepEqual([r.id, r.merchant, r.date, r.amount, r.currency],
    ['AF-731', 'Juniper Cafe', '2026-06-18', 1280, 'SGD']);
  assert.match(r.digest, /^[0-9a-f]{64}$/);
  const waiting = issueOf(app, 'match');
  assert.equal(waiting.status, 'waiting');
  assert.deepEqual(waiting.candidates, []);
  assert.equal(app.execute(command('receipt')).duplicate, true);
  assert.deepEqual(app.state(), pending);

  app = connect(app);
  assert.equal(app.execute(command('statement')).duplicate, false);
  const verified = app.state();
  checkStatement(verified);
  const [first, second, unknown] = verified.lines;
  assert.deepEqual(verified.lines.map(line => line.category), ['Dining', 'Dining', null]);
  assert.ok(first.reason && second.reason);
  const category = issueOf(app, 'category');
  assert.equal(category.subjectId, unknown.id);
  assert.equal(category.status, 'open');
  const match = issueOf(app, 'match');
  assert.equal(match.subjectId, r.id);
  assert.equal(match.status, 'open');
  assert.deepEqual(match.candidates, [first.id, second.id]);
  assert.equal(match.choice, null);

  const link = command('link', match, { lineId: second.id });
  assert.equal(app.execute(link).ok, true);
  const saved = app.state();
  const linked = issueOf(app, 'match');
  assert.equal(linked.choice, second.id);
  assert.equal(linked.status, 'resolved');
  assert.deepEqual(saved.lines, verified.lines);
  assert.deepEqual(saved.statements, verified.statements);
  assert.deepEqual(issueOf(app, 'category'), category);
  assert.equal(saved.audit.length, 3);

  app = connect(app);
  assert.equal(app.execute(link).ok, true, 'replay after dropped response');
  for (const action of ['statement', 'receipt']) {
    assert.equal(app.execute(command(action)).duplicate, true);
  }
  assert.deepEqual(app.state(), saved);
  assert.equal(app.execute(command('undo', linked)).ok, true);
  const undone = app.state();
  assert.deepEqual(undone.lines, verified.lines);
  assert.deepEqual(undone.statements, verified.statements);
  assert.deepEqual(undone.receipts, verified.receipts);
  assert.deepEqual(undone.audit.slice(0, 3), saved.audit);
  assert.equal(undone.audit.length, 4);
  const reopened = issueOf(app, 'match');
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.choice, null);
  assert.ok(reopened.revision > linked.revision);
  assert.deepEqual(reopened.candidates, match.candidates);
});

test('Statement first queues every unknown and preserves a manual choice across retries', t => {
  const app = sandbox(t)();
  app.execute(command('statement'));
  const start = app.state();
  checkStatement(start);
  assert.deepEqual(start.receipts, []);
  assert.deepEqual(start.cases.map(c => c.subjectId),
    start.lines.filter(line => !line.category).map(line => line.id));
  const issue = issueOf(app, 'category');
  assert.equal(app.execute(command('classify', issue, { category: 'Shopping' })).ok, true);
  app.execute(command('statement'));
  app.execute(command('receipt'));
  const reviewed = app.state();
  checkStatement(reviewed);
  assert.deepEqual(reviewed.lines.map(line => line.category), ['Dining', 'Dining', 'Shopping']);
  assert.equal(reviewed.audit.length, 3);
  const done = issueOf(app, 'category');
  assert.equal(done.status, 'resolved');
  assert.equal(done.choice, 'Shopping');
  const match = issueOf(app, 'match');
  assert.equal(match.status, 'open');
  assert.equal(match.choice, null);
  app.execute(command('undo', done));
  assert.equal(issueOf(app, 'category').status, 'open');
  assert.equal(app.state().lines[2].category, null);
  assert.deepEqual(issueOf(app, 'match'), match);
  checkStatement(app.state());
});

test('Reject invalid decisions atomically without changing cases, facts or audit', t => {
  const app = sandbox(t)();
  app.execute(command('receipt'));
  app.execute(command('statement'));
  const before = app.state();
  const match = issueOf(app, 'match');
  const category = issueOf(app, 'category');
  for (const invalid of [
    command('link', match, { lineId: before.lines[2].id }),
    command('link', match, { lineId: 'missing' }),
    command('link', category, { lineId: before.lines[0].id }),
    command('classify', match, { category: 'Shopping' }),
    command('defer', { id: 'missing', revision: match.revision }),
    command('undo', match),
    { action: 'receipt' },
    command('changeBalance', null, { closing: 999999 }),
  ]) {
    assert.throws(() => app.execute(invalid), Error, invalid.action);
    assert.deepEqual(app.state(), before);
  }
});

test('Two sessions cannot both decide the same revision or reuse a key for another line', t => {
  const connect = sandbox(t);
  const a = connect();
  a.execute(command('statement'));
  a.execute(command('receipt'));
  const b = connect();
  const first = issueOf(a, 'match');
  const second = issueOf(b, 'match');
  const winner = command('link', first, { lineId: first.candidates[0] });
  const loser = command('link', second, { lineId: second.candidates[1] });
  a.execute(winner);
  const saved = a.state();
  assert.throws(() => b.execute(loser), /conflict/i);
  assert.throws(() => b.execute({ ...loser, requestId: winner.requestId }), /conflict/i);
  b.execute(winner);
  assert.equal(saved.audit.length, 3);
  assert.deepEqual(b.state(), saved);
  assert.deepEqual(a.state(), saved);
});

test('Deferring survives restart and choosing neither can be undone before relinking', t => {
  const connect = sandbox(t);
  let app = connect();
  app.execute(command('statement'));
  app.execute(command('receipt'));
  const initial = app.state();
  app.execute(command('defer', issueOf(app, 'match')));
  app = connect(app);
  const deferred = issueOf(app, 'match');
  assert.equal(deferred.status, 'deferred');
  app.execute(command('neither', deferred));
  const neither = issueOf(app, 'match');
  assert.equal(neither.choice, 'neither');
  assert.equal(neither.status, 'resolved');
  app.execute(command('undo', neither));
  const reopened = issueOf(app, 'match');
  assert.equal(reopened.choice, null);
  app.execute(command('link', reopened, { lineId: initial.lines[1].id }));
  assert.equal(issueOf(app, 'match').choice, initial.lines[1].id);
  assert.deepEqual(app.state().lines, initial.lines);
});

test('Dated portfolio reconciles separately and has no write command', t => {
  const app = sandbox(t)();
  const p = app.state().portfolio;
  assert.equal(p.asOf, '2026-06-30');
  assert.equal(p.currency, 'SGD');
  assert.ok(p.source);
  assert.equal(new Set(p.holdings.map(h => h.broker)).size, 2);
  assert.ok([p.total, p.cash, ...p.holdings.map(h => h.value)].every(Number.isSafeInteger));
  // SGD 162.5 × 112 + 180 × 81 + 137 × 80, plus 3,250 and 1,610 cash.
  assert.deepEqual([p.cash, p.total], [486000, 4860000]);
  assert.equal(p.holdings.reduce((sum, h) => sum + h.value, p.cash), p.total);
  assert.throws(() => app.execute(command('updatePortfolio', null, { cash: 0 })));
  app.execute(command('statement'));
  app.execute(command('receipt'));
  assert.deepEqual(app.state().portfolio, p);
});
