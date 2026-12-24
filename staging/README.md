# Alfie Finance · private staging

This sidecar exercises the statement and evidence rules against a private local SQLite store. It has no production database path, deployment step, bank login, mailbox reader, Drive client or broker writer. The existing Worker remains unchanged.

## Hosted owner release

The Sites Worker reads the existing approved v10 packet in place. The two new tables contain additional sources, including their nested postings, and versioned owner decisions. Links are calculated from validated sources on read. The earlier owner import and evidence references remain intact. The previous release archive can be redeployed with the same owner policy and snapshot pin. Keep the new tables for forward recovery. Never delete or retire the active import to roll back.

Choose **Import private batch** on the signed-in site to add an owner-prepared .afbatch. Direct PDF intake belongs to the local tool. For each subsequent month, the private agent runs staging/pack.py with the verified intake folder, a new .afbatch filename and monthly PDF paths, using pypdf. Receipt evidence uses the same command with a dash and a private JSON stream. The intake folder must remain owner-only, outside Git. Preserve its original identity and the independently verified intake.private.json. The manifest binds the digest, issuer and known deposit aliases, including separately verified replacement accounts. A new identity or unsupported deposit requires explicit verification. Keep original documents and an independent backup. Do not report automated delivery until the separate connector has been proven.

The hosted version displays dated holdings and supports research export in browsers with a secure file picker. Main configuration, new broker statements and detailed strategy research remain local. There is no hosted trading or return estimate.

## Run privately

Use a trusted single-user Linux desktop with a private, encrypted home directory, Python 3.11+, Poppler (pdftotext) and a browser. The v10 validator also needs Node 24+. Run from the checkout or the unpacked staging bundle. The loopback browser session uses an ephemeral bearer delivered through an owner-only launcher. Stop with Ctrl+C and reopen after a page reload.

```sh
python3 staging/app.py open
```

The default private folder is ~/.alfie-private with mode 0700. The store is **not encrypted by this program**. Use an encrypted volume. Never put the store, inputs or outputs in a repository or synced Downloads folder. Never expose the local port. Do not run a second writer while reviewing, exporting or backing up. If necessary, choose a separate private folder with --store before the command.

Home shows statement cycles, fee credits, balance carry, provisional attributed costs and gaps. Review supports exceptions, personal purchase vs funding, categories, narrowly scoped opt-in rules and one-step undo/redo. Acknowledgement does not settle a disputed allocation. Skip defers locally. Holdings shows verified packet or staged snapshots only. Research files are written inside the store. No strategies are imported.

## Inputs and boundaries

* Select monthly PDFs together, including replacement cards and their successors. The CLI import command also accepts paths to UTF-8 statement text provided by an authorized connector. Use the same extraction method when replaying. Current parsers support recognized UOB account and card layouts and DBS consolidated account sections. Standalone DBS card layouts require a verified sample. Unsupported files remain out of the ledger. Keep originals and the per-run exception report privately. Check both the file count and continuity before relying on totals. Coverage warnings are provisional and cannot establish complete history. There is no activation or posting back to a bank.
* sources holds keyed statement controls, retained baseline, superseded references, evidence, broker observations and an identity binding. postings contains signed new bank movements only. links contains repeatable allocations and zero-money support edges. decisions contains versioned manual choices and the approved Main target. A statement change under the same identity is held for review. Reconciliation runs inside the import transaction. A revision requires separate comparison and an approved replacement process.
* Attach one receipt in an authorized private vision session. See agent/SKILL.md for the minimal handoff contract. An agent with private workspace access can send a structured array on stdin using the evidence - command. The owner UI also accepts a private evidence file. No model session, Gmail watch, Drive access or scheduled Tabby job is provisioned here. The recap command takes an ISO date and emits unmatched provisional evidence only to a private pipe. Never pipe private output to a log. The service never forwards mail or financial data to friends.
* Bank postings are authoritative. Evidence requires unique matches with compatible dates, currency, direction and references or exact merchant evidence. A waiver message with no amount remains pending. An unlinked credit does not silently net a purchase. A Tabby balance changes only with a linked bill and eligible incoming bank credit. Wallet funding and instalment ambiguity stay out of classified costs pending purpose confirmation. An unresolved shared refund blocks the outstanding figure. No full wallet subledger, automatic instalment schedule or guessed conversions.
* broker accepts a JSON file with broker (IBKR or Tiger), date, currency, positions, cash, nav, openingCash, flowStart and flows. Use exact decimal strings in the report currency. Positions require instrument, units and value. Include cost only when documented. Flows require unique opaque id, date, kind and signed amount. An optional exact reference for a deposit or withdrawal is keyed locally. Use null openingCash and flowStart plus empty flows when cash activity is unknown. Supply only the approved, complete same-date broker scope. Unsupported FX and valuation inputs must be resolved before entry.
* approve-main accepts an explicit owner-approved JSON file with a unique version, brokers, cashPolicy set to excluded, weights in integer basis points totaling 10000 and mapping from Broker:Instrument to asset key. Use non-personal instrument codes only. Allocation requires complete mappings, dates within 45 days and a common currency and date. Research JSON includes latest reports, dated FX where present, target, assumptions and snapshot digest. Keep it private. Research proposals cannot modify the app. Returns, DCA orders and backtesting are outside this build.

## Restore and migration gates

Use backup NEW_DIRECTORY to create an independent verified copy of the four tables and local identity. Retain original files separately. To roll back local staging, close the app and select the untouched copy using --store. Check totals and coverage again. The view-file command accepts a new .afstage path directly inside the store. Open it only with a trusted offline viewer. Treat the file like the ledger.

For a future approved rehearsal, use a consistent, standalone owner-only replica in the private store as v10.private.sqlite, mode 0600. Provide independently checked owner and digest pins plus an aliases object in pins.private.json. The replica-check command opens the copy read-only, verifies the active owner, ordered chunks, approved bytes and historical row references using the v10 schema. It cannot prove access to linked originals. The baseline command validates a canonical packet and its --digest in a fresh store. Preflight compares historical coverage with staged rows and optional verified account aliases. Comparisons are candidates only. A null unchanged field means no baseline was loaded. These tools prevent a mixed UOB import with unresolved aliases. They do not merge or publish.

### Minimal migration gate

1. **Verify the original.** Run replica-check against the private standalone copy and independently sourced owner and snapshot pins. Use mode 0600 for both files. Check ownerPinned, historicalRows, positions and verifiedReferences. This checks reference integrity only. Confirm access to originals privately. If the standalone copy is unavailable, a packet rehearsal alone leaves this gate open.
2. **Verify overlap.** In the separate statement store, supply the independently confirmed one-to-one mapping from local SGD deposit aliases to historical aliases in the same pins file. Inspect depositComparison.holds. Check uncovered history, unmatched entries, balance differences and cycle gaps. Card accounts are reported separately and must never be assigned a deposit alias. Legacy unmappedAccounts includes cards. No holds means only that this deposit comparison found no listed discrepancy. Overlaps are still candidates. Reconcile all other cycles, held files and warnings separately.
3. **Verify restore.** Repeat preflight on the independently restored baseline store against the same approved packet, with no staged aliases. Require unchanged to be true and compare row IDs, labels, cash, positions, valuations, links and decisions. A statement-only comparison normally reports unchanged as null because no baseline is loaded. Keep the stores separate until reviewed.

The commands only report checks and cannot authorize cutover. Never provide a database, owner pin, account mapping or evidence file in chat or source control.

Before a live change, verify the owner replica, original evidence access, alias mapping, every disputed overlap, holdings, cash, restored independent backups and both authorization and revocation tests. Pin the current release and active snapshot. Require separate approval, retain the prior Worker and active import untouched and switch back to both if checks differ. Do not retire the original import or run a destructive migration.

## Verify

```sh
python3 -m unittest discover -s staging
python3 staging/browser_check.py
```

The optional PDF smoke test uses PyMuPDF. Browser checks require Python Playwright and Chromium. All tracked tests generate synthetic records. No financial fixtures, data, identity files or credentials belong in source control.
