# SQLite adapter contract for fictional tests

The adapter accepts two synthetic, in-memory SQLite projections. It has no path argument, production reader, network client or upload function. It rejects attached databases, file-backed connections, pending transactions and missing fixture markers. It leaves accepted connections in query-only mode. The caller owns and closes them. A local production reader remains a separate implementation, subject to the [transfer gates](transfer.md).

## Reproduce

Run from the repository root with Python 3.12 and Node 24.

```sh
python3 -m unittest discover -s test -p test_kz_adapter.py -v
npm test
```

The integration test pipes the generated projection directly to the existing Node reducer using subprocess stdin, verifies an encrypted round trip in a disposable directory and checks aggregate-only diagnostics. No secrets, database images, projected rows or encrypted files are committed. A separate SQLite test creates a disposable synthetic WAL database, refuses direct export, then verifies that an online backup into memory includes a committed WAL change and excludes a simultaneous uncommitted change.

## Interface to map locally

`tools.kz_adapter.project(finance, investments, controls)` returns the compact JSON bytes expected by `tools/prepare-snapshot.mjs`. Keep the bytes in a private pipe. On failure it raises a fixed diagnostic code. The two databases must already be isolated consistent projections. Exact test DDL is in [the synthetic fixture factory](../test/kz_fixtures.py). The following names are **adapter fields only**. The actual source schema must be inspected and mapped independently.

| Projection | Required fields and source evidence |
| --- | --- |
| Both metadata rows | profile, role, cut, as_of, expected_accounts. The controlled test profile is fictional-v1. Require a nonempty common cut and matching as-of date. Verify source-specific cutoffs independently. |
| Account and classification maps | local_key and alias for accounts, purposes, review statuses and instruments. Review statuses also carry allows_purpose. Use stable one-to-one aliases. The status mapping must preserve the actual review state without promoting predictions. Refuse an ambiguous mapping. |
| Expected bank windows | account_key, first_day, last_day independently covering all expected complete periods. |
| Statements | sid, account_key, parser, provenance_verified, product, currency, start_day, end_day, complete, opening, closing, row_count, credits, debits, stored_ok and delta. Confirm UOB from the verified source and parser uob-coordinate-v1.1. Require complete SGD deposit windows only. |
| Extraction | eid, sid, seq in original balance order, fingerprint, resolved, signed amount, running and independently verified expected_booking_day. Require exact integer cents. |
| Canonical and lineage | cid, sid, booking_day, amount, purpose_key or null, approved, status_key and independent source_fingerprint. Pair eid and cid exactly once. Compare original identity and canonical booking semantics separately. Reject split, merge, orphan, substitution, duplicate, unresolved and mismatched source rows. The discarded fields in the fixtures are negative-test canaries only. |
| One active release per broker | local_key, broker, schema_ok, active, finalized, attested, complete, terminal_nav, through_day, snapshot_day, nav_day, cash_day, currency, cash_currency, nav_currency, expected_holdings, holdings_value, cash, nav, liabilities and accruals. Require attested finalized coverage and independent same-date native-currency controls. |
| Published holdings | local_key, instrument_key, day, valuation_day, currency, replayed and reported quantities, market_value, valued and fresh. Require equality, retain published decimal scale and validate exact cash plus value against terminal NAV. No blended values or observations as substitutes. |

The reference `Controls` includes the expected cut, as-of date, mapping digest, published release digest and finance digest. The negative tests generate them from a separate pristine fixture. For a real reader, verify release attestations first and derive these expectations independently from the approved maps, source ledger and verified publication, never from the candidate rows undergoing validation. The fixture booleans and digests by themselves cannot authenticate a release. Inspect the ordered fields and serialization in `mapping_digest`, `finance_digest` and `release_digest`. The finance control binds each statement and source fingerprint to its booking date, amount, purpose, approval and review state. Aggregate totals alone cannot detect a decision swap between equal-amount rows.

## Schema-only handoff for local implementation

Before accessing any store, identify the exact local revision and pending schema changes from code. The local implementer needs these contracts from source definitions, without examples or record values.

| Source contract | Required mapping and evidence |
| --- | --- |
| Statement provenance and extraction runs | Identify the source-to-statement foreign key, selected extraction run and supersession rule. Map parser version, verified product, currency, period boundaries, original order, source row fingerprint, balance units, opening, closing, stored reconciliation state and delta. Confirm which parser records are complete. |
| Canonical transactions and source links | Verify the link keys and cardinality for original and canonical rows. Identify the booking date rule, sign convention, amount unit, purpose node and accepted review state enumeration. Derive SQL controls separately from the projection join. Check immutable source identity against the independent decisions control. Keep unapproved predictions out of the category field. |
| Published investment read model | Confirm the read-only schema check, active finalized revision and attestation contracts. Map each account's through date, broker snapshot date, reported and replayed quantity, native valuation, currency, cash and terminal performance NAV. Specify decimal representation before conversion. Stop if only observations or blended results are available. |

Implement the mapping locally against an empty schema and generated rows first. Run the same negative cases as the projection suite. Report only missing contract names, type or cardinality mismatches and pass/fail results. Keep private schema exports, paths, identifiers, alias dictionaries, release proofs, values and controls off Git and chat. The live metadata read, consistent cut and independent reconciliation come after the access and recovery gates.

## Decisions for the local worker

- Verify source schema, pending edits, SQL access, locking and read-model semantics without migration or writes. A successful SQLite connection alone is insufficient. Read schema and controls inside the permitted snapshot. If a read fails, stop and diagnose permissions, path visibility, sidecars and locking without assuming a cause.
- Take coordinated read transactions or use an authorized SQLite online backup in protected storage. Preserve committed WAL state. Do not use a bare main-file copy, change journal mode, force a checkpoint, set immutable on a changing source or call an API that migrates or updates state. Bind the two cuts to a privately recorded manifest and recheck both before approval.
- Build only scoped canonical rows with stable statement and fingerprint identity. Recompute running, closing, source counts and debit/credit sums exactly. Compare to stored results without calling a mutating reconciler. Compute category/status aggregates using an independent SQL grouping. Preserve reviewed decisions and locally held alias dictionaries. Refuse missing lineage, unsupported currency, accounts, precision, classification or incomplete coverage.
- Verify the investment read-only model's schema and active finalized publication. Compare replayed holdings with published quantities, broker dates and exact values. Use native cash and independently finalized terminal base-currency NAV. This version requires a single currency per broker release and one account per broker. Stop on collisions, missing release, unsupported liabilities, accruals, missing valuations or unexplained differences. A separate observation store cannot establish a finalized release.
- Real-source mapping, access, release validation, owner controls and backup acceptance must be verified before any production preparation. Never feed unverified source files or arbitrary raw SQLite tables into this adapter. Nothing here enables the hosted personal endpoint.
