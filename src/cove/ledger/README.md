# Cove ledger

These synchronous Node 24 ESM functions have no I/O or runtime dependencies beyond the existing snapshot validator and platform APIs. They consume minimized statement sections from the private extractor. PDF parsing, original document verification, authentication, storage and applying a planned revision stay with the caller. Load one owner at a time. Neither function fetches a baseline or substitutes rehearsal records.

## Synthetic contract

Run from the repository root.

```js
import {planImport, projectLedger} from './src/cove/ledger/index.mjs'
import {scope, december} from './tools/cove/ledger/manifest.mjs'

const {cycle, transferred} = december()
const incoming = {...scope, statements:[cycle, transferred]}
const result = planImport(scope, incoming)
const ledger = projectLedger(result.next)
const replay = planImport(result.next, incoming)
// result.ok === true, result.before.rows === 0, result.after.rows === 104
// ledger.covered[0].excluded === 104, ledger.revision === 1
// replay.regression === {unchanged:104, changed:[], inserted:0} by value
```

The helper creates fictional December statements in memory. It deliberately includes pairs with identical movement details and distinct posting IDs. Keep the helper and the offline recovery tool outside the client and Worker builds.

- The trusted current state requires `{ownerId, issuer, snapshot}`. Use opaque owner and extractor identifiers and a lowercase 64-hex snapshot digest. Optional `packet` is the already pinned, approved snapshot. The caller verifies its bytes and the issuer against independent trusted pins before projection. The module calls `inspectPacket` to recheck its internal controls. Omit the packet only for a deliberately separate empty baseline.
- `revision` defaults to integer zero. Pass the existing `statements`, `decisions`, `historicalDecisions` arrays and verified `aliases` object with the state. Decisions and mappings must be read under the same authenticated owner and snapshot. A verified alias maps an extractor account token to one distinct historical deposit alias or the explicit value `new`.
- Supply a separate incoming envelope with the same scope and a nonempty `statements` array. Bind its owner on the server. Optional fields are `schema:1`, the expected integer `revision` and `excluded:0`. A nonzero exclusion count alone is insufficient to reconstruct the replacement evidence. Supply both original sections in that case. Incoming packets cannot edit mappings or decisions.
- Use the section and posting fields from `staging/pack.py`. Keep the extractor's stable statement ID, original digest, bank, kind, account token, ISO currency, period, signed opening/closing and ordered postings. Provide minimized descriptions and opaque reference tokens only. Every posting requires an immutable ID. The extractor's occurrence ordinal distinguishes equal movements. New card sources need purchase dates. Their start may be null. UOB deposits extending a packet require the matching `history` value.
- Use signed integer minor units with positive credits, negative debits and liabilities below zero. Alternatively supply a single positive `debit` or `credit` column. Optional posting `running` and section `count`, `debits`, `credits` are checked in source order. The latter two are positive magnitudes. Dates normalize from ISO or DD/MM/YYYY to YYYY-MM-DD. The optional card `foreign` pair contains an ISO currency and decimal string. The output carries native integer units and no inferred exchange rate.
- The frozen ledger exposes `rows` sorted by date and ID, statement controls, excluded predecessor links, coverage, revision and owner scope. Each row carries `id, bank, account, kind, date, amount, currency, purchase, foreign, ref, description, signals, sourceRefs, provenance, category, originalCategory, status, reason, missing, revision, decisions, candidates, historyConflict`. The row revision tracks manual edits independently. Missing fields use null with a reason in `missing` or `reason`. Statement controls report how many running balances were supplied and which printed totals were checked.
- `planImport` returns frozen `{ok, next, added, duplicates, holds, before, after, regression}`. Use `next` as the next input. `added` contains source sections, including any superseded sections retained for audit. Only active rows affect balances. Require an atomic owner/snapshot/revision comparison before writing. A replay adds nothing and preserves the revision. Invalid current state throws. Invalid JSON-shaped batches produce a hold with no partial additions. Gaps in coverage remain visible even when individual statements reconcile. A gap precludes proof of continuity.
- The two coverage manifests separate historical and active rows, superseded postings, cycles, controls, gaps and decision counts. Regression compares every prior projected row including its IDs, provenance and manual revisions. Keep owner manifests private.

## Decision recovery

Manual revisions are complete snapshots from `financeModel().change` with `target`, consecutive `revision` starting at 1 and optional `category, purpose, expected, remember`. Supply the whole journal including undo revisions. The latest manual category wins. Undo to a revision without a category exposes the underlying imported or recovered decision again.

Offline, call `recoverKZ(current, {ownerId, snapshot, entries}, key)` from `tools/cove/ledger/recover.mjs` in the trusted extractor process. Use the original 32-byte preparation key. Each entry needs `statement, fingerprint, alias, date, amount, code, status, category, sourceRef, approved`. Obtain approval and the plain category from independently verified review data and the private dictionary. The tool derives the original snapshot ID using the adapter's statement and fingerprint encoding and the preparation HMAC. No raw source key or fingerprint is returned. A wrong key can produce entirely unmatched entries. Inspect `unmatched`, `duplicates`, conflicts and coverage before using the proposed `historicalDecisions` in a separately approved revision.

Coded rows, rows with candidates and individual candidate decisions have separate counts. A code or review status alone supplies no label. Only one approved exact match can recover a category. Conflicting evidence remains visible for review. Imported readable labels and manual corrections survive. The recovery report compares category changes separately from statement import regression.

## Verification

```sh
node --test test/cove-ledger*.test.mjs
node tools/cove/ledger/manifest.mjs
```

The manifest command generates synthetic before, after, regression, replay and recovery results as JSON on stdout. It does not read an owner store. These checks establish no live coverage or release readiness.
