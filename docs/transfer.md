# One-way snapshot transfer

This is the interface for a trusted adapter running locally on the source machine. The adapter itself depends on a verified source schema. The CLI is an offline reducer and validator. It does not open source databases, contact banks or upload files.

## Before preparing a real snapshot

1. Check the original application revision, schema, pending edits, dates, publication state and local permissions without changing the legacy tree. Do not use live investment data without verifying the finalized active release and attestation through the source read model.
2. Use a consistent read-only SQLite view or the authorized SQLite online backup mechanism into an isolated protected local area. Include committed WAL data. Never copy a live main file alone, force a checkpoint, run schema upgrades, write source sidecars or assume immutable access to a changing store. Stop if a consistent read without legacy changes is unavailable. Record cuts of both stores independently and recheck for intervening changes. Do not export a whole database.
3. Use canonical bank rows with source lineage. Verify running balances, statement counts, debits, credits, closing and adjacent periods through the existing reconciliation logic. Include complete, nonoverlapping UOB deposit windows only. Exclude cards, other banks, raw documents, free text, counterparties, personal identifiers, payment details, account numbers, credentials, health and insurance evidence. Do not treat predictions as accepted labels. Keep approved rule history, source links, local alias dictionaries and release attestations local. Stop if a field cannot be mapped losslessly.
4. Allow only separately authorized, device-local read-only diagnostics and encrypted-only staging before live checks. Hold plaintext export and transfer until the independent live owner, signed-out, nonowner and persistence checks pass and an approved restricted Drive destination is available. Keep device keys and private reports local. If no provider visibility is acceptable, keep all real data local.

## Source adapter output

Use a private stdin pipe to the CLI. Generate unique JSON keys and deterministic row ordering. Never paste records into prompts, chat, shell arguments or logs. All keys below are required, and additional keys are rejected. The authoritative validator is in `src/snapshot.mjs`. See the generated fictional structure in `test/synthetic-packet.mjs`, replacing each row's id with sourceKey at adapter input.

| Object | Required fields and constraints |
| --- | --- |
| Root | schema equal to 2, 3, 4 or 5 (schema 5 additionally requires tiger), asOf as YYYY-MM-DD, accounts, rows, positions and positionTotals arrays. Both input and output are bounded at 2 MiB. |
| Account control | bank UOB, alias A01 through A99, currency SGD, coverageStart, coverageEnd, opening, closing, count, credits, debits and categories. Set the inclusive dates from verified full statement windows even when there are days without transactions. Require every booking within that range and the end no later than asOf. Monetary values are signed integer cents. Credits and debits are nonnegative totals. One window per alias. |
| Category control | category, status, count and net signed cents for every category and review-status pair. Compute controls independently from local source totals. |
| Bank row | sourceKey, alias, date, amount in signed cents, category, status. sourceKey is a lowercase SHA-256 hex digest of the stable canonical source identity, such as a deterministic serialization of the statement identity and row fingerprint. Never derive it from date and amount. The local CLI replaces it with a keyed opaque id. Stable IDs require preserving the key and alias map. |
| Classification | Use the exact accepted category vocabulary in the validator or a stable C000–C999 alias. Use a reversible R00–R99 status mapping. Preserve distinctions between pending, reviewed and accepted. Unclassified stays unclassified. Keep the mapping local. |
| Position | date, broker IBKR or Tiger, instrument alias S000–S999, currency, units and value. One finalized position per instrument, currency, broker and date. No ticker inference. |
| Position control | date, broker, currency, count, value, cash, nav and released equal to true. Verify the source release independently. Keep dates separate. Preserve decimal strings exactly up to 12 fractional places and 11 integral digits. For schema 2, values must be reported in the same currency. Never infer prices. Stop if positions plus cash do not equal that released NAV or if adjustment components or precision are unsupported. |

Schema 2 supports one reconciled snapshot and one dated, single-currency release per broker. The mixed-currency contract below uses schema 3 and replaces the position control only. It cannot represent every legacy dataset. Do not truncate, round to force equality, invent missing releases, infer classifications or silently drop exceptions. Schema 1 fictional packets lack source coverage and are rejected. Regenerate from the approved source projection.

## Schema 3 release controls

Use the [offline reconciliation function](../tools/release.py) only with the authenticated active revision and an independently verified read-only cut. Use the app’s private review ledger, identified from its current launcher, and the finalized investment store. Do not assume a default path or historical archive is current. Verify the cutoff and reconcile both sources again before approval. Keep all account, revision, batch, instrument and alias mapping keys local.

- Each broker has exactly one **position control** with date, broker, currency (base), count, groups, stock, navCash, nav and released equal to true. There must be at least one release. Preserve the dates separately. The top-level asOf must cover all source dates. Never substitute the latest observation for an authenticated release.
- Each **group** has currency, count, value, settled, trade, rate and rateDate. Use native position values, settled cash and trade-date cash with original precision. Confirm each settled balance against the replay and exact dated broker cash report. The rate is base currency per unit of native currency on that release date. Require one distinct positive direct rate in the authenticated batch for each foreign currency. The identity factor is one. No interpolation, inferred inverses, older quotes or rates from other accounts.
- Independently compare the terminal replay with all same-day summary observations, requiring matching sets, timestamps, quantities, currencies and valuations. Check the dated, finalized reconciliation results. Confirm the unique broker NAV observation and the available terminal performance point in the same account and base currency. Verify stock and NAV cash separately as the exact sums of native position values and trade-date cash respectively times their dated rates. Require their sum to equal NAV. Settled cash is shown separately. Reject rounding gaps, negative balances, unsupported options, liabilities, accruals, missing currencies and additional components. Never manufacture a balancing entry.
- The normalized projection is bounded by the same strict schema as the bank-only import. A missing broker or failed control blocks the combined packet. Keep an explicitly scoped bank-only snapshot separate. Never silently present a subset as complete. The projection cannot authenticate a release on its own. Source attestation, full coverage, independently derived expected digest and the approved hash remain mandatory.

## Schema 4 verified IBKR precision

Use schema 4 only for one active finalized IBKR release with an explained nonzero cash conversion difference. Tiger observations remain unavailable as finalized holdings. Preserve the published NAV, stock and NAV cash. Include a reconciliation object with scale (the integer total tolerance scale), calculated (the original projected NAV decimal) and difference (the original signed calculated minus published decimal). Never alter native amounts, settled balances, FX or the published NAV. Schemas 2 and 3 retain exact equality.

Use the original authenticated read transaction and supply its revision to the local reducer. Verify that the publication attests the full reconciliation record. Require a unique passed source-precision control for the same revision, date and currency. Compare native trade and settled cash and every direct rate to same-batch observations. Verify the separate dated terminal point, quantities, FX coverage, aliases and complete broker scope independently. A caller-provided flag or submitted JSON alone cannot establish provenance.

KZ applies its source precision checks separately to cash and total. Each permits one least significant unit, inclusive. Only the total scale is independently published on the reconciliation row. Rely on the authenticated passed cash check. Never infer its source scale from stored decimals or read originals to reconstruct it. Additionally require exact stock, exact published component sum and a positive foreign trade balance with a nonidentity rate. Recompute both the projected total and its signed difference at full product precision. Both must match the published control exactly. Reject a difference larger than the attested total unit, a total scale outside 2 through 12, or a magnitude of half a cent or more. The latter is a stricter application bound, independent of source precision.

After the separate live and backup gates, approve only the checksum independently verified from the authenticated reader. The browser and Worker recheck the arithmetic and the server requires the exact approved checksum. They cannot authenticate the private original publication themselves. Keep the publication and its verification evidence local. Rehearse all three schemas with the local runtime using tools/import-rehearsal.mjs with no flag, --mixed and --rounded. A code rollback must retain support for the active schema.

## Private Drive backup and restore

These steps concern v10 active packet recovery. A full logical database version is a separate candidate format covering retired versions, decisions and evidence metadata. Never import a database file as a packet. Refer to the [reviewed architecture](architecture.md) for the separate, unactivated backup service.

D1 is the live store. Drive holds independent versions of the approved normalized packet. A Drive change cannot update D1. This release has no hosted Drive writer. No separate recovery key or removable storage is required to read the Drive version. [Google manages encryption in transit and at rest](https://support.google.com/drive/answer/10375054). The downloaded .afjson is readable. Anyone who obtains file access can see its contents. This is not end-to-end encryption.

1. Verify the exact intended Google owner and sole owner permissions on the destination. Require private My Drive, no extra direct or inherited grants, no shared drive, shortcuts or public links. Missing permission metadata blocks transfer. Keep live and rehearsal files separate.
2. After independent access checks, use only the approved minimized .afjson from the protected source process. Save a new dated version without overwriting any earlier file. Keep the independent report local. Never transfer original statements, source databases, keys, alias dictionaries or unredacted evidence. After activation, **Backup → Download backup** rechecks the current snapshot. Save the download manually in the restricted folder. A browser download does not establish Drive storage.
3. Check the new file ID, folder, permissions, byte length and SHA-256. Download the exact version into a protected local folder. Run the offline verifier with the independently retained preparation report. Never trust a digest generated from the retrieved file as its own approval.

```sh
node tools/verify-drive.mjs "$DOWNLOADED_AFJSON" < "$NEW_PRIVATE_REPORT"
```

4. Verify full ordered row identity and decisions, source coverage, exact financial controls and separate broker dates through the owner entry point. For an active ledger, **Check restored copy** compares locally without a write. For a fresh empty ledger use the approved import flow below. Do not roll back an active import to test recovery.
5. This file recovers normalized balances, decisions and holdings. It excludes evidence links, images, audit history, temporary checkmarks and local adapter mappings. Recreating the original pseudonymous IDs from source still requires the local seed and aliases. Restoring existing IDs from the saved ledger requires no seed. Keep existing local backups intact.

## Optional device encryption commands

Use Node 24 or later on an owner-controlled computer. Use distinct protected, non-synced local directories for the key, backup preparation and temporary plaintext. Use new versioned filenames. Restrict the operating-system account and directory permissions. On Windows apply private ACLs independently.

```sh
node tools/prepare-snapshot.mjs init "$KEY_FILE"
```

For authorized local-only staging, pipe the verified minimum projection into the following command with stdout captured privately. It writes only an authenticated encrypted file, verifies it from disk and rejects a plaintext destination. Retain the preparation report outside synced folders and logs. Use the existing independent controls and coordinated read guard. A failed guard invalidates all staged outputs. Do not transfer, restore to plaintext or set a hosted approval during this phase.

```sh
node tools/prepare-snapshot.mjs seal "$KEY_FILE" "$NEW_BACKUP_PREFIX"
```

Initialize once only. For separate recovery of optional locally encrypted archives, retain the key privately. Pipe the approved local adapter's output into the following command without terminal history or logging of rows.

```sh
umask 077
set -C
node tools/prepare-snapshot.mjs prepare "$KEY_FILE" "$BACKUP_PREFIX" "$LOCAL_ONLY_PREFIX" > "$NEW_PRIVATE_REPORT"
node tools/prepare-snapshot.mjs verify "$KEY_FILE" "$BACKUP_PREFIX.afbackup" --owner-totals
```

The CLI emits only counts, checksum, schema and reconciliation status by default. The optional totals flag is limited to an interactive owner terminal. Keep even aggregates private. Keep optional .afbackup archives local. For Drive use the private backup procedure above. Match the digest and independent controls before permitting import. The backup covers this minimized packet, without original evidence, the private local mapping or later hosted activity. Never synchronize keys or a working directory. Transfer only the verified version explicitly.

Retain the original preparation report separately under owner control. The shell example uses a new report path with overwrite protection. Keep the report outside Drive and separate from the key. For recovery download the selected version into a protected directory, then run the following in isolation with an unused output prefix.

```sh
node tools/prepare-snapshot.mjs restore "$KEY_FILE" "$DOWNLOADED_BACKUP" "$NEW_RESTORE_PREFIX" < "$NEW_PRIVATE_REPORT"
```

Restore authenticates the ciphertext and checks the canonical ledger, digest, schema and counts against the original report before creating a private .afjson. A report regenerated from the downloaded backup would defeat the independent version check. Reconcile against approved source controls again. Recovery does not authorize reactivation of a retired digest.

## Owner-authenticated transfer

1. Recheck the audience and effective grants. Independently verify the Site-scoped owner ID in an authenticated owner session. Set PILOT_OWNER_ID_HASH as a protected runtime value using the lowercase SHA-256 of the UTF-8 string formed by the prefix `pilot-v1/` and that verified ID. Do not bootstrap access from the first visitor, an arbitrary submitted ID or an unverified database row. Confirm both denial and owner access on the deployed version.
2. After source verification, recovery and owner approval, set APPROVED_SNAPSHOT_SHA256 to the exact approved canonical packet checksum as a protected runtime value. The private deployment must be refreshed for settings to apply. Keep deployment settings, files and identifiers outside source control.
3. At the production transition deploy the tested personal-only Worker with the verified pin and remove FICTIONAL_PILOT. Verify the root opens **Personal ledger** and all sample API and file routes are disabled. Abort if the example interface appears. Select only the locally prepared .afjson. The browser validates it and submits a digest for authorization before exposing a local preview. Compare the alias totals, dates, row counts, categories, statuses, cash, positions and NAV against independent local controls. Only the explicit import button submits the approved packet directly to the published Site.
4. The Worker rejects invalid requests, mismatched owner pins, cross-origin writes, unapproved hashes and unexpected data. D1 atomically records one active snapshot per owner separately from the example ledger. It stores the normalized packet in ordered chunks. The app recomputes the complete checksum and controls on reload. Compare the hosted digest, counts, balances and every broker date to the local report. Reconcile a fresh session and check the legacy cutoff again. Remove import approval after the verified transfer. R2 accepts no personal evidence through this workflow.
5. Rollback retires the active import and keeps its audit and protected data. The same digest cannot be reactivated automatically. An authorized correction requires independent review and a new packet. Erasure and retention are separate decisions. Verify restricted deletion and restore practices before production. Keep the legacy application unchanged until explicit owner acceptance. Then propose a read-only legacy cutover separately.

## Final acceptance through the bookmark

Open the unchanged published root in a new authenticated owner session, with no navigation through the sample interface. Require the personal ledger, independently approved snapshot digest and as-of date, complete coverage dates for each account, and distinct publication dates for each broker. Compare the complete ordered packet against the approved local report by digest. That report must come from the independently reconciled projection with each original statement and fingerprint bound to the exact review status and accepted category. Short row IDs in the UI are display aids only.

Rehearse with fictional data before authorizing a real transfer. Include two equal-date, equal-amount rows with distinct decisions. Require that an exact retry preserves both decisions and that a row-ID swap is rejected. Verify a fresh read, rollback, unchanged protected history and rejection of replay of the retired packet. Rollback, a missing packet and a failed verification must each leave an explicit message without any balances or example data. Do not roll back an accepted real snapshot to perform this test.


## Operator checklist for the first production cut

1. Verify owner-only visibility and the same bookmark. With no personal data present, check denial outside the audience, including an authenticated second account, before any approval. Verify the owner session independently, set the protected identity pin, remove the waiting flag and deploy privately without a snapshot approval. Verify root access and personal read, and repeat all denial probes. No user identities or grant changes belong in Git.
2. Freeze the scope and independently reconcile the live read cut and release controls. Require verified local maps and the protected original report. After authorization, verify a versioned .afjson round trip from restricted Drive including an independent digest comparison, isolated restore and exact row, decision, quantity and balance comparisons. Stop on any discrepancy.
3. Only then privately deploy the approved digest. Check the active ledger is empty. On the owner device choose the exact restored packet and compare the local preview to the original report. Check the preflight transmits only the digest. Use **Import verified snapshot** once. On interrupted acknowledgement, reload before retrying. The same approved digest is idempotent while active. Never retire an active packet merely to run an acceptance test.
4. Compare the fresh bookmarked root and full checksum in **Backup** with the independent report. Check **Ledger**, **Review**, **Holdings** and **Check restored copy**. Revoke import approval and redeploy privately. Confirm existing readback still matches. Keep earlier source accounts and their original files unchanged.
5. For an authorized reversal, capture the approved report privately. In **Backup** choose **Review rollback** and **Confirm rollback**. Verify the fresh root has no active rows or examples, the retired digest cannot be resubmitted, and the verified recovery version remains available. The old D1 chunks and import history remain protected. Retiring a digest is final for that digest. Any replacement needs fresh authorization and a new verified digest. Never roll the application back to a version unable to read its active schema.

## Statement supplement and private attachments

Schema 5 adds a separately dated monthly Tiger PDF observation to schema 4. This is a statement source, with no finalized release flag. Keep the original bytes, account check, digest, archive comparison and broker-scoped instrument map on the owner device. Select by the parsed period end and reject conflicting source bytes, missing coverage, stale rates and unsupported components. Match printed positions, marks, cash, totals and FX to independent parsing. Only base-currency stocks with a unit multiplier qualify. Keep positive quantities even at zero printed value. Preserve two decimal places on printed monetary totals. Verify row values, stock subtotal, converted cash and NAV independently using unrounded products. Reject halfway rounding ties. Do not merge broker dates or invent currency rates. A separate reviewed packet digest and authenticated recovery are required. Schema 4 can proceed independently.

On the waiting page **Verify owner account** records only a one-way Site identity hash and check time. It grants no access. Require a match with independently confirmed earlier owner activity under unchanged owner policy before configuring the protected pin. The verification route is absent in pinned mode.

Keep EVIDENCE_MODE unset until evidence privacy and recovery have been accepted. The optional manual mode is available on an active ledger entry under **Attachments**. Select a redacted image and check the local preview. Download its named, re-encoded copy, then save that copy yourself to restricted My Drive under Alfinance / Evidence / YYYY / MM / Receipts or Statements. Never use a raw statement or a medical, insurance or payment document. Check the named file and sole-owner access before recording its restricted file link. The browser sends only the Drive file ID, digest of the named copy, extension, kind, date and exact snapshot and row IDs. It sends no image bytes. Drive access and file contents are owner-confirmed only. There is no automatic upload, permission check, ledger posting or remote preview. A failed save requires checking the existing link before retry. Rollback hides the references with the snapshot and retains their audit. Packet recovery excludes this separate metadata and the Drive files. Keep attachments locked until recovery covers that scope.

See [private Drive evidence](drive-evidence.md) for the conditional owner-managed workflow, connector limits and optional consent design. Evidence authorization is separate from financial import.

### Independent custody without removable media

Optional for separately encrypted device archives only. The standard private Drive backup has no recovery-kit step.

A separately trusted, owner-controlled encrypted device can hold a passphrase-protected recovery kit. Transfer it locally outside Drive and outside synchronized folders. Keep the high-entropy passphrase in a separate owner-controlled location. Never send the passphrase, keys, kit, reports or source rows through messaging. Keep the encrypted backup files separate from the kit. A second directory on the same computer does not establish independent custody.

Require an acknowledged off-device copy and verify a retrieved copy against the encrypted backup versions in an isolated process without device-bound key access. Check the authenticated manifest, original schema, aliases, release linkage, exact ordered rows and holdings, plus wrong-key and tamper rejection. Rehearsals in memory establish compatibility only. The separate restricted backup download and restore still have to pass before activating import.
