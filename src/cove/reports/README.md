# Cove Reports and Strategy Lab

Node 24 ESM with no external dependencies. Serve both public folders unchanged as JS and CSS. The server entry imports the same pure validation and planning code as the browser. It performs no network, persistence, scheduling, or authentication work.

## Synthetic round trip

```js
import { buildDefaults, planRefresh, validateReport } from './src/cove/reports/index.mjs'

const state = {
  ownerId: 'test', asOf: '2030-04-30', revision: 7, sourceRevision: 4, currency: 'SGD',
  ledger: { rows: [{ id: 'p1', date: '2030-04-04', currency: 'SGD', amountMinor: -800,
    spendMinor: 800, merchant: 'Example', category: 'Home', sourceRefs: ['posting-1'] }] },
  coverage: { finance: { complete: true, start: '2030-03-01', end: '2030-04-30', currency: 'SGD' } },
  reports: [], experiments: []
}
const [template] = buildDefaults(state)
const custom = validateReport({ ...template, id: 'custom-1', cadence: 'adhoc', title: 'Home',
  category: 'Home', range: '1M' }, state.ownerId)
const reports = [...planRefresh(state), custom] // five defaults plus one saved report
const replay = planRefresh({ ...state, reports, revision: 8 }) // []
const next = planRefresh({ ...state, reports }, '2030-05-31') // five v2 definitions
```

All three server functions throw TypeError on invalid definitions or scope. Validate untrusted JSON with the authenticated owner as the second argument. Require a matching source revision and permitted dates before writing. Only the host can authorize writes, refresh monthly defaults or allocate versions. Bind version and ID uniqueness to the authenticated owner. Persist immutable definitions, never HTML or client-computed totals. At most 4,096 definitions are accepted per loaded library, including versions. Titles are plain text up to 96 characters. Optional exact category names are limited to 64. Custom date windows use inclusive start and end up to 1,827 days. The four finance/investment templates and Shopee accept the seven ranges in the UI.

Invoke planRefresh on the scheduled reporting date and after approved corrections. Append its result atomically after checking the expected revision. It emits at most one new version per default for the supplied date, skips earlier cutoffs and leaves ad hoc versions untouched. Supply a monotone sourceRevision that changes only when the underlying data change. If absent, revision identifies data and only a new month triggers refresh. No clock or random ID enters planning. For complete calendar months supply month-end asOf.

## Mount and state

Import mountReports from /cove/reports/index.js and mountLab from /cove/lab/index.js. Both take (root, context), render within that route and return cleanup. The shell provides context.state, navigate, subscribe(listener) returning unsubscribe, and async dispatch(action). Notify with the next state after a write. Resolve with {ok:true} only on successful persistence. Reject or resolve false or {ok:false} on failure. The UI sends {type:'reports/save', report} and {type:'experiments/save', experiment}. It never writes the ledger or browser storage.

- Owner and asOf are explicit in the example. The owner can also come from the scoped ledger, reconciliation or portfolio. The cutoff can come from coverage.asOf or portfolio.asOf. Currency defaults to SGD. Keep identity and revision fixed within each source snapshot.
- Supply reports as a flat version list. Include older same-owner projections in reportSources with their original sourceRevision and data. If the relevant source is absent, the report states that it is unavailable. A historical version never falls through to a different revision.
- Supply ledger.rows with reconciliation.rows from the same owner and ledger revision. Each reconciled row must match its ledger posting by stable ID, signed amount, date and currency. Reconciliation supplies spendMinor, items and reasons. A prejoined ledger with these fields is also accepted. Null spend needs a reason. The category list preserves transaction links and balanced item splits. Only explicit coverage.finance attests complete totals, including zero days. Missing coverage leaves known subtotals visible and comparisons unavailable.
- For the portfolio lane, inject its performance function into performanceViews(portfolio, performance, asOf) on the server and attach the resulting seven views as portfolio.performance for the report cutoff. Supply a matching historical projection for previous cutoffs. Each series keeps observation IDs and the projection keeps flow and coverage IDs. As a compact alternative, use portfolio.history with one aggregate {id, date, currency, valueMinor, gainMinor, reason} per observed date. This displays dated reported amounts and their changes. It never infers gains from NAV.
- Lab saves {kind:'contributions', id, ownerId, revision, asOf, currency, monthlyMinor, months, annualBps}. The host checks scope, revision and uniqueness and can use simulate from the Lab module to validate assumptions and reproduce the output. Month-end contributions range from 1 to 100,000,000 minor units over 1–240 months. The nominal yearly rate ranges from −5,000 to 2,500 basis points. Monthly interest rounds to the nearest minor unit, ties away from zero. Nothing here executes trades or supplies market returns.

## Shopee evidence

The preferred adapter supplies one fact per relevant posting under reconciliation.shopee. Each verified purchase links the signed, pre-refund statement amount to a transaction ID. For example, the following fact would require the host to have independently verified the marketplace and order for that posting.

```js
const purchase = { ownerId: 'test', transactionId: 'p1', status: 'verified', role: 'purchase',
  orderId: 'o1', sourceRefs: ['proof-1'],
  items: [{ category: 'Home', amountMinor: 800, sourceRefs: ['line-1'] }] }
const refund = { ownerId: 'test', transactionId: 'r1', status: 'verified', role: 'refund',
  purchaseId: 'p1', sourceRefs: ['proof-2'] }
```

Use opaque IDs for references. Refunds require a positive same-currency ledger posting. Attribute verified refunds through the cutoff to the original purchase period. Wallet funding, instalment legs, transfers, receipts and duplicates are excluded. Distinct order IDs can span several charges. Missing IDs withhold the average. Average gross order value uses gross charges divided by distinct orders represented in the selected period. Item categories require sourced lines reconciling to the full charge and exclude refunds.

Without explicit facts, native reconciliation rows support a conservative subset of exact Shopee marketplace descriptions with a high-confidence purchase and corroborating evidence. Uncertain candidates stay unresolved. Never infer an order ID from a payment reference. Coverage requires an explicit coverage.shopee span in the same shape as coverage.finance, covering both purchases and refund attribution. Unknowns suppress affected comparisons. The twelve-month table compares each month with its prior-year counterpart, clipping the latest partial month.

## Checks

```sh
node --test test/cove-reports*.test.mjs
python test/cove-reports-browser.py
```

The browser harness uses installed Playwright and Chromium, intercepts all requests locally and supplies only synthetic inputs. It does not exercise hosted persistence or physical devices.
