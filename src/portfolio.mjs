// One fictional snapshot per broker. All prices and cash are SGD cents as of
// the snapshot date. Units are hundredths. No FX or implied cost basis.
const samples = [
  {
    broker: 'IBKR',
    cash: 325000,
    positions: [
      { name: 'Meridian Global', asset: 'Equity', quantity: 16250, price: 11200 },
      { name: 'Harbour Income', asset: 'Bonds', quantity: 18000, price: 8100 },
    ],
  },
  {
    broker: 'Tiger',
    cash: 161000,
    positions: [
      { name: 'Kite Pacific', asset: 'Equity', quantity: 13700, price: 8000 },
    ],
  },
];

// Persist the complete source data without the time-dependent stale flag.
// Only these two synthetic payloads are permitted in this proof.
export const demoSnapshot = JSON.stringify({ asOf: '2026-06-30', snapshots: samples });
export const rehearsalSnapshot = JSON.stringify({
  asOf: '2026-07-31',
  snapshots: [{ ...samples[0], cash: 335000 }, samples[1]],
});

export function portfolio(encoded = demoSnapshot) {
  if (encoded !== demoSnapshot && encoded !== rehearsalSnapshot)
    throw Error('Unsupported fictional portfolio');
  const { asOf, snapshots } = JSON.parse(encoded);
  const cash = snapshots.reduce((sum, snapshot) => sum + snapshot.cash, 0);
  const holdings = snapshots.flatMap(({ broker, positions }) =>
    positions.map(({ name, asset, quantity, price }) => Object.freeze({
      broker, name, asset,
      units: String(quantity / 100),
      // Round each long position half up to a cent before aggregation.
      value: Math.floor((quantity * price + 50) / 100),
    })),
  );
  return Object.freeze({
    asOf,
    currency: 'SGD',
    total: holdings.reduce((sum, holding) => sum + holding.value, cash),
    cash,
    holdings: Object.freeze(holdings),
    stale: Date.now() >= Date.parse(asOf) + 8 * 86_400_000,
    source: 'Fictional broker snapshots · v1',
  });
}
