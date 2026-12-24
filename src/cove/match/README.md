# Cove reconciliation

`reconcile({ledger, evidence = [], decisions = [], mappings = []})` is a synchronous, deterministic Node 24 ESM projection. Only ledger postings establish cash movements. A posting keeps its signed amount and stable ID even when its personal cost is zero or held for review. Run `node --test test/cove-match.test.mjs` from the repository root.

## Synthetic example

```js
import {reconcile} from './src/cove/match/index.mjs'

const scope = {ownerId: 'demo', revision: 1, date: '2030-04-08', currency: 'SGD'}
const ledger = {
  ownerId: 'demo', revision: 8,
  rows: [
    {...scope, id: 'sale', kind: 'card', accountId: 'card', description: 'Example Kitchen',
      amountMinor: -1200, sourceRef: 'statement/1'},
    {...scope, id: 'repay', kind: 'deposit', accountId: 'bank', description: 'Transfer',
      signals: ['paynow'], reference: 'payment', amountMinor: 250, sourceRef: 'statement/2'}
  ]
}
const evidence = [
  {...scope, type: 'receipt', id: 'slip', confidence: 'supported', totalMinor: 1200,
    merchant: 'Example Kitchen', category: 'Dining', sourceRef: 'receipt/1'},
  {...scope, type: 'tabby', id: 'group', confidence: 'high', totalMinor: 1200,
    merchant: 'Example Kitchen', paidBy: 'me', shareMinor: 400, sourceRef: 'bill/1',
    provenance: {sessionId: 'authorized-demo'}},
  {...scope, type: 'settlement', id: 'return', confidence: 'supported', totalMinor: 250,
    billId: 'group', reference: 'payment', sourceRef: 'settlement/1'}
]
const result = reconcile({ledger, evidence})
console.log(result.rows.map(r => [r.id, r.spendMinor, r.outstandingMinor,
  r.primaryEvidenceId, r.supportingEvidenceIds]))
// [['repay', 0, 0, 'return', []], ['sale', 400, 550, 'group', ['slip']]]
```

## Boundary and input

The host authenticates the owner and the supplying Alfie or Codex session, checks authorization, validates the approved ledger revision, and passes minimized, structured JSON facts. No network calls, attachment reading, session verification, persistence or writes occur here. Do not pass raw documents, credentials or free-form session transcripts. A session ID is provenance only.

- Use one `ledger.ownerId` and one current row per posting in `ledger.rows` or `ledger.transactions`. A nonempty array of owner-tagged rows also works. Rows may inherit the enclosing owner. Evidence, decisions and mappings require explicit matching `ownerId`. Conflicting owners, duplicate IDs within a collection, repeated source facts and duplicate decision revisions throw a TypeError. Object source references are compared by content. Supply distinct `sourceFactId` values for separate facts from one document.
- Supply stable string IDs, nonnegative integer row and evidence revisions, and source locators in `sourceRef`. Dates are real YYYY-MM-DD calendar days. Money is a safe integer in minor units with a currency supported by Node's ISO currency data. Debits are negative. Missing posting amount, currency or date holds spend at null with `missing-posting-facts`. Invalid values throw. No FX conversion occurs. A null source reference, revision, optional purchase date, account or reference means the corresponding fact was absent in the input.
- Rows can provide `bank`, `accountId`, `kind` (card, deposit, wallet, historical), `description`, `purchaseDate`, `reference`, imported `category` and `signals`. Legacy `amount`, `account`, `purchase`, `ref` and `label` are supported. Signals include payment, cardPayment, transfer, paynow, wallet, funding, instalment, tax, refund, waiver, fee, late, interest and premium.
- Evidence uses a positive `totalMinor` (or total), currency, date, type, confidence, merchant and/or reference. Accepted types are receipt, invoice, alert, wallet, instalment, email, screenshot, tabby, settlement and waiver. Optional bank, accountId, transactionId and reference constrain matches. Only supported or high confidence can auto-link. A reference or transaction ID allows six days from purchase or posting. Exact normalized merchant matches allow three days and exclude generic labels, alerts, settlements and waivers. Items are positive `{category, amountMinor}` records that sum to the evidence total.
- A tabby bill supplies `paidBy` (me or other) and `shareMinor` (or share). A settlement supplies `billId` (or bill) and can specify the sender as `paidBy: 'other'`. Only my verified bill creates a receivable. Another payer's bill stays in unmatched with its share for reference. Settlement evidence alone cannot close a receivable. The incoming bank credit must match uniquely and cannot predate the charge. Self-paid settlements and excess credits are held. Refunded groups require review.
- Each decision is a full snapshot with `target` or `transactionId`, ownerId, revision, optional id and sourceRef, and optional category, remember, primaryEvidenceId, purpose (purchase or funding), expected (boolean). Highest revision wins. To undo, append the prior snapshot with a new revision. A primary selection can resolve a tie among eligible postings. An invalid selection raises an exception. Expected suppresses anomaly alerts only. The host handles optimistic concurrency and stores the history.
- Mappings are approved `{id, ownerId, accountId, currency, merchant, category, revision, sourceRef}` records. Explicit remember decisions produce reusable mappings scoped to owner, account, currency and normalized merchant. Generic descriptors, broad marketplaces and signalled movements cannot teach or reuse a rule. Conflicting rules are held. Current owner decisions, evidence and imported labels precede reusable mappings.

## Reading the result

The returned snapshot contains `ownerId`, ledger `revision`, `rows`, `mappings`, `unmatched` and `exceptions`. Rows are sorted by ID. Their `evidence` links carry the source, revision, match basis, owner and primary or supporting role. `decision` and `mappingIds` identify applied owner input. Null decision means no decision. An absent primary or category has a corresponding entry in `reasons`. Confidence is high, review or unconfirmed. It describes the projected row and is separate from extraction confidence.

Sum `spendMinor` by currency for personal cost. Never silently coerce null allocations to zero. `outstandingMinor` is the unpaid share owed to the owner. `refundedMinor` reduces the original purchase once. `relatedIds` joins the corresponding statement legs. Paired own transfers, card payments, wallet funding and mirrored wallet legs have zero cost. A wallet mirror needs a distinct account, matching amount, currency and reference, and dates within three days. Unknown transfer purpose is held. Split items are omitted when net cost changes.

`unmatched` includes waiting, uncertain, conflicting and held evidence with a reason and candidate IDs. It does not automatically generate tasks. `exceptions` contains at most one entry per affected posting with all flags. Priority 1 covers financial conflicts, missing posting facts, possible repeats and owner flags. Priority 2 covers unresolved matching or purpose. Priority 3 covers fees, unclassified items and spikes at least twice the largest of the previous three comparable charges. Expected charges, ordinary uncategorized purchases and receipts awaiting a future statement need no automatic prompt.

## Restored history

Authenticated historical rows may carry a ledger-supplied `legacy` object with `kind`, `state`, `source`, `revision`, `sourceRef` and `flow`. Only accepted archive decisions are active. A newer owner category overrides the display label independently of cash flow. An invalidated, predicted or pending decision cannot teach a rule, acquire a guessed label, or enter spending automatically. A conflicting explicit purpose holds the allocation.

Expense, fee and interest debits are costs. Interest credits, income, card payments, own transfers and cash withdrawals are excluded from cost. Sign conflicts, unlinked archive refunds, adjustments and unknown purposes have null allocations. A verified personal share can reduce a historical purchase. Only a compatible, separately verified bank settlement can reduce its receivable.

`coverage.audit.restored` counts archive states before owner overrides. `bySource` and `byFlow` break down accepted rows. `held` includes null allocations of either sign. The outer `audit.held` counts all debit holds. `audit.classified` and `audit.byReason` concern effective purchase allocations across both archive and statements.
