# Cove investments

Node 24 ESM, no I/O or runtime packages. Run `node --test test/cove-portfolio.test.mjs` from the repository root. The tests use generated examples only.

## Synthetic example

```js
import { projectPortfolio, performance } from './src/cove/portfolio/index.mjs'

const ownerId = 'example-owner'
const proof = id => ({ id, ownerId, revision: 1, sourceRef: 'example/' + id })
const accountId = 'example-account'
const currency = 'SGD'
const asOf = '2032-03-31'
const p = projectPortfolio({
  ownerId, revision: 4, asOf, currency,
  accounts: [{ id: accountId, broker: 'IBKR' }],
  observations: [['2032-03-24', 10000], [asOf, 11100]].map(([date, nav]) => ({
    ...proof('statement-' + date), accountId, kind: 'release', date, currency,
    nav, cash: nav, positions: [],
  })),
  flowCoverage: [{ ...proof('window'), accountId, start: '2032-03-25', end: asOf }],
  flows: [{ ...proof('deposit'), accountId, date: asOf, type: 'contribution', amount: 1000, currency }],
})
const { current, prior } = performance(p, { range: '1W' })
// p.total === 11100, p.allocation.reason === 'missing-approved-main'
// current.gain === 100, current.returnBps === 100, current.flows.netExternal === 1000
// prior.gain === null, prior.reason === 'missing-observation'
```

## Boundary

The lead's authenticated adapter supplies a JSON snapshot of one owner's active records. Verify approvals, source completeness and revision selection there. Keep original broker decimal evidence and release controls upstream. Supply normalized integer minor units, and retain source references to original precision and any signed differences. Never create a cash adjustment to force agreement. A projection does not authenticate its inputs or persist changes.

- `ownerId` is a nonempty opaque string, `revision` a nonnegative safe integer, `currency` a supported ISO 4217 reporting code, and `asOf` a UTC calendar date in YYYY-MM-DD form. `accounts` is the full expected set of `{id, broker}`, including missing accounts. Broker is IBKR or Tiger. A deliberately scoped projection can contain only one account. An empty set yields unavailable totals.
- Each observation, FX quote, flow, coverage window and Main version carries the fields returned by `proof` above. Supply stable transaction IDs and opaque source references. Pass one revision per ID per collection. A correction creates a new projection. Previous outputs remain frozen. Foreign owners, duplicate IDs, invalid dates, ambiguous marks, invalid currencies and unsafe integers fail validation. Missing amounts use explicit null. Unknown arrays of observations, FX, flows or windows can be omitted.
- Observations are unique per account and day. Each holds `accountId, date, kind, currency, nav, cash, positions`. Kind is `release` or `statement`. Both are dated evidence. A statement never gains released status. Cash is the broker's NAV cash in its base currency. Each position has `instrument, units, currency, value` and optionally `date` (defaults to the observation day). Units are positive decimal strings preserved exactly. Value is the native market value. Use null positions for unknown holdings and [] for verified cash-only. This model supports nonnegative balances and long holdings.
- `fx` contains `{...proof(id), accountId, date, currency, to, rate}`. Rate is a positive decimal string of destination major units per source major unit. Supply same-day direct rates for native to broker and broker to reporting conversions, and for each foreign flow directly to reporting currency. No carry-forward, cross-account reuse or inferred inverse. Each conversion rounds half up to destination minor units using integer arithmetic. Supported ISO scales are explicit in [model.mjs](./model.mjs). See [ISO 4217 currency data](https://www.six-group.com/en/products-services/financial-information/market-reference-data/data-standards.html).
- Flow amounts are positive magnitudes, or null when missing. Type is `contribution`, `withdrawal`, `dividend` or `fee`. Classify transfers within the selected scope upstream and exclude them from external flows. Dividends and fees are already reflected in NAV. A distributed dividend also needs the actual external withdrawal record. Enter only verified complete inclusive intervals in `flowCoverage`, even for periods with zero flows. An absent window leaves a gap.
- `main` is null until verified. An approved KZ Main version includes `...proof(id), approved: true, effectiveFrom, accountIds, cashAsset, targets, mappings`, optionally inclusive `effectiveTo`. Each `{asset, weightBps}` target is unique, nonnegative and together they cover 10,000 basis points including cash. Map each scoped instrument explicitly using `{accountId, instrument, asset}`. The tests show a synthetic two-account example. No strategy, target, mapping or account membership is inferred.

## Reading the outputs

Store the frozen projection in `state.portfolio`. It includes source records through the cutoff, dated `valuations`, converted `transactions`, and per-account `coverage` with the latest observation, its age, stale flag and reason. `staleAfterDays` defaults to seven. Render the actual observation date and kind alongside a retained historical value. `total` requires a valid same-day mark for every expected account. Broker cash plus converted holdings must equal published NAV. In reporting currency the published NAV is converted independently. A reporting rounding gap blocks allocation while preserving that total. Main `allocation.rows` reports values, actual and target basis points, and signed drift within its own account scope. Rounded weights may differ from 10,000 by rounding.

`performance(p, {range, asOf})` uses the projection cutoff by default. An earlier date is allowed. The result includes owner, revision, reporting currency, `current`, `prior` and `comparison`. Use observation, flow and coverage IDs to recover exact source records from the same revision.

- 1W spans seven calendar days. 1M, 3M, 6M, 1Y and 5Y use calendar months anchored to the requested end and clamped to month end. The preceding window ends on the opening mark. YTD starts at the previous December 31 close and compares through the equivalent date one year earlier.
- Periods use exact opening and closing marks. Flows are after the opening close through the closing date inclusive. `series` keeps observed dates and explicit boundaries only. Partial dates have null value. Missing coverage or marks withhold affected gains and returns. A missing prior never suppresses a valid current period.
- `gain = closing − opening − contributions + withdrawals`. The accounting bridge is `gain = residualChange + dividends − fees`. Residual change includes price, currency and any other unattributed movement. No realized or unrealized split is inferred.
- `returnBps` is the nonannualized Modified Dietz estimate. Divide gain by opening plus each signed external flow weighted by remaining calendar days after booking over total days. Use end-of-day timing and round only the final basis points, ties away from zero. Zero or negative weighted capital leaves gain visible and the rate unavailable. Comparison deltas are current minus prior. Check `reason`, `flowsReason` and `returnReason` for null results.
