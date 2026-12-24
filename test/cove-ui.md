# Cove shell contract

Node 24 ESM and browser-native DOM, with no runtime dependencies. Serve the JS, CSS and SVG files beneath `public/cove/{shell,money,invest}` at their relative paths. CSS loads from the shell module URL. Use a mobile viewport with `viewport-fit=cover`. Mount once in an empty element after the host has authenticated the owner.

## Synthetic input

```js
import {mountShell} from './public/cove/shell/index.js'

const ledger = {
  ownerId:'example-owner', revision:4, categories:['Dining','Other'],
  statements:[{id:'example-statement',end:'2030-04-06'}],
  rows:[{id:'example-entry',bank:'Bank A',date:'2030-03-31',amount:-1200,
    currency:'SGD',description:'Example shop',revision:2,
    sourceRefs:[{sourceId:'example-statement',rowId:'example-entry'}]}]
}
const state = {ledger, revision:4, coverage:{gaps:[]}, portfolio:null,
  reports:[], experiments:[], reconciliation:{
    ownerId:ledger.ownerId, revision:4,
    rows:[{...ledger.rows[0],ownerId:ledger.ownerId,amountMinor:-1200,
      spendMinor:400,outstandingMinor:800,category:'Dining',flags:['possible-repeat'],
      evidence:[{id:'bill',role:'primary',type:'tabby',sourceRef:'example-proof',revision:1}]}],
    exceptions:[{transactionId:'example-entry',priority:1,flags:['possible-repeat']}],
    unmatched:[]
  }}
const shell = mountShell(document.querySelector('#app'), {state})
shell.navigate('money')
```

Money opens April 2030. The only ribbon connects Bank A to Tabby for SGD 12.00. The exception shows SGD 4.00 personal cost and SGD 8.00 outstanding. With no dispatcher the sheet is read-only. Call `shell.update(nextState)` to replace the snapshot and `shell.destroy()` to unmount. The return value is also callable as a cleanup function.

## Host wiring

- Supply `{state,navigate,dispatch,subscribe}`. The optional `navigate(route, options)` callback observes local navigation. Routes are `home`, `money`, `invest`, `reports` and `lab`. Do not call the shell's navigate function recursively from this callback. `subscribe(listener)` returns cleanup and delivers a complete new immutable state or null to clear. With no argument the listener reads `context.state`.
- Supply `mountReports(root, context)` and `mountLab(root, context)` directly in the shell context or as `context.mounts.reports` and `context.mounts.lab`. Each gets a fresh element, the current state, routed navigate, native dialog helper `sheet(title, node)` and navigation options. Return synchronous cleanup if needed. No report or experiment code is imported by this lane. Common properties on `.cove` include `--cv-ink`, `--cv-muted`, `--cv-jade`, `--cv-clay`, `--cv-line`, `--cv-glass`, `--cv-paper`, `--cv-serif`, `--cv-radius`, `--cv-gap`.
- Supply `projectLedger` output as ledger and matching `reconcile` output as reconciliation for the same owner and revision. The host validates posts, provenance and source records. UI rejects explicit mixed owner IDs and withholds mismatched reconciliation rows. A linked cycle end takes precedence over row period, then booking date. Flows use gross amounts in a single currency and direction, with each transaction's primary proof counted once. Supporting evidence stays visible in detail. Unlinked proofs are listed separately. Missing values stay unavailable.
- A supplied dispatcher receives the pinned change shape `{action:'expected'|'flag'|'funding'|'purchase'|'undo'|'categorise',rid,revision}` with `category,remember:false` for categorisation. Example output is `{action:'expected',rid:'example-entry',revision:2}`. Provide permitted categories as ledger.categories or state.categories. Host must bind authenticated scope, check row and snapshot revisions, validate commands, append an immutable decision and publish a new state through subscribe. Reject or return false or `{ok:false}` on failure. UI never applies a speculative write.
- Supply `projectPortfolio` output in state.portfolio and the portfolio module's synchronous `performance(portfolio,{range})` as `context.performance`. Alternatively provide its precomputed results in `portfolio.performance[range]` for each of 1W, 1M, 3M, 6M, YTD, 1Y and 5Y. Series scope, dates and revision must match. The chart never derives gains from balances. For a simple display projection use `history:[{date,currency,gainMinor,valueMinor,reason}]` with cumulative, flow-adjusted gains. Comparisons use the first supplied observation within the selected range and name its date. Exact source decimal strings in legacy broker observations are display-only.

## Verification

Run `node --test test/cove-ui.test.mjs` and `python3 test/cove-ui-browser.py`. The browser tests use Playwright with synthetic data and intercepted requests. No live service, owner session, filesystem snapshots, external assets or production database are required.
