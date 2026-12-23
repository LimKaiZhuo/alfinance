import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { portfolio } from '../src/portfolio.mjs';

test('dated SGD monitor includes two broker cash balances once and three exact positions', () => {
  const view = portfolio();
  assert.equal(view.asOf, '2026-06-30');
  assert.equal(view.currency, 'SGD');
  assert.match(view.source, /fictional/i);
  assert.equal(view.cash, 325000 + 161000);
  assert.deepEqual(view.holdings, [
    { broker: 'IBKR', name: 'Meridian Global', asset: 'Equity', units: '162.5', value: 1820000 },
    { broker: 'IBKR', name: 'Harbour Income', asset: 'Bonds', units: '180', value: 1458000 },
    { broker: 'Tiger', name: 'Kite Pacific', asset: 'Equity', units: '137', value: 1096000 },
  ]);
  assert.equal(view.total, 4860000);
  assert.throws(() => { view.holdings[0].value = 0; }, TypeError);
  assert.throws(() => { view.holdings.pop(); }, TypeError);
  assert.throws(() => { view.cash = 0; }, TypeError);
  assert.deepEqual(portfolio(), view);
});

test('sample is stale after seven UTC calendar days and retains its historical valuation', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-07-07T23:59:59Z') });
  const view = portfolio();
  assert.equal(view.stale, false);
  t.mock.timers.tick(1000);
  assert.deepEqual(portfolio(), { ...view, stale: true });
});

test('restricted synthetic CLI reproduces independently calculated quarterly results', () => {
  const script = fileURLToPath(new URL('../research/compare.mjs', import.meta.url));
  const run = () => execFileSync(process.execPath, ['--permission', script], {
    encoding: 'utf8', env: {}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const first = run();
  assert.equal(run(), first);
  const result = JSON.parse(first);
  assert.match(result.scenario, /Hypothetical/);
  const expected = [
    ['benchmark', 60, 9.79, -6.98],
    ['alternative', 50, 9.46, -5.52],
    ['sensitivity', 55, 9.63, -6.25],
  ];
  for (const [key, equity, totalReturnPct, maxDrawdownPct] of expected) {
    assert.deepEqual(result[key], {
      weightsPct: { equity, bonds: 90 - equity, cash: 10 },
      totalReturnPct, maxDrawdownPct,
    });
  }
});
