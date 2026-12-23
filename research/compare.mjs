// Self-contained hypothetical scenario. No imports, external inputs or writes.
const quarters = [
  // Fictional total returns in basis points for equity, bonds, cash.
  [ 600,  100, 50], // 2024 Q3
  [-900,  300, 50],
  [-400, -100, 50],
  [ 800,  200, 50],
  [ 500, -200, 50],
  [ 200,  150, 50],
  [-300,  200, 50],
  [ 700,  100, 50], // 2026 Q2
];

function simulate(equity) {
  const weights = [equity, 90 - equity, 10];
  let wealth = 1;
  let peak = 1;
  let drawdown = 0;
  for (const returns of quarters) {
    const bps = returns.reduce((sum, rate, i) => sum + rate * weights[i], 0) / 100;
    wealth *= 1 + bps / 10000;
    peak = Math.max(peak, wealth);
    drawdown = Math.min(drawdown, wealth / peak - 1);
  }
  return {
    weightsPct: { equity, bonds: weights[1], cash: weights[2] },
    totalReturnPct: Number(((wealth - 1) * 100).toFixed(2)),
    maxDrawdownPct: Number((drawdown * 100).toFixed(2)),
  };
}

export function compare() {
  return {
    scenario: 'Hypothetical • synthetic quarterly index returns v1 • 2024-07-01 to 2026-06-30',
    assumptions: 'SGD, quarterly rebalance, reinvested income, zero fees, taxes and contributions.',
    caveat: 'Quarter-end drawdown misses intra-quarter losses. No historical performance or forecast.',
    benchmark: simulate(60),
    alternative: simulate(50),
    sensitivity: simulate(55),
  };
}

if (import.meta.main) console.log(JSON.stringify(compare(), null, 2));
