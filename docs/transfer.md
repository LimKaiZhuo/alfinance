# One-way snapshot transfer

This is the interface for a trusted adapter running locally on the source machine. The adapter itself depends on a verified source schema. The CLI is an offline reducer and validator. It does not open source databases, contact banks or upload files.

## Before preparing a real snapshot

1. Check the original application revision, schema, pending edits, dates, publication state and local permissions without changing the legacy tree. Do not use live investment data without verifying the finalized active release and attestation through the source read model.
2. Use a consistent read-only SQLite view or the authorized SQLite online backup mechanism into an isolated protected local area. Include committed WAL data. Never copy a live main file alone, force a checkpoint, run schema upgrades, write source sidecars or assume immutable access to a changing store. Stop if a consistent read without legacy changes is unavailable. Record cuts of both stores independently and recheck for intervening changes. Do not export a whole database.
3. Use canonical bank rows with source lineage. Verify running balances, statement counts, debits, credits, closing and adjacent periods through the existing reconciliation logic. Include complete, nonoverlapping UOB deposit windows only. Exclude cards, other banks, raw documents, free text, counterparties, personal identifiers, payment details, account numbers, credentials, health and insurance evidence. Do not treat predictions as accepted labels. Keep approved rule history, source links, local alias dictionaries and release attestations local. Stop if a field cannot be mapped losslessly.
4. Allow only separately authorized, device-local read-only diagnostics and encrypted-only staging before live checks. Hold plaintext export and transfer until the independent live owner, signed-out, nonowner and persistence checks pass and an approved restricted encrypted backup destination is available. Keep the owner key outside Drive and the application. If no provider visibility is acceptable, keep all real data local.

## Source adapter output

Use a private stdin pipe to the CLI. Generate unique JSON keys and deterministic row ordering. Never paste records into prompts, chat, shell arguments or logs. All keys below are required, and additional keys are rejected. The authoritative validator is in `src/snapshot.mjs`. See the generated fictional structure in `test/synthetic-packet.mjs`, replacing each row's id with sourceKey at adapter input.

| Object | Required fields and constraints |
| --- | --- |
| Root | schema equal to 2, asOf as YYYY-MM-DD, accounts, rows, positions and positionTotals arrays. Both input and output are bounded at 2 MiB. |
| Account control | bank UOB, alias A01 through A99, currency SGD, coverageStart, coverageEnd, opening, closing, count, credits, debits and categories. Set the inclusive dates from verified full statement windows even when there are days without transactions. Require every booking within that range and the end no later than asOf. Monetary values are signed integer cents. Credits and debits are nonnegative totals. One window per alias. |
| Category control | category, status, count and net signed cents for every category and review-status pair. Compute controls independently from local source totals. |
| Bank row | sourceKey, alias, date, amount in signed cents, category, status. sourceKey is a lowercase SHA-256 hex digest of the stable canonical source identity, such as a deterministic serialization of the statement identity and row fingerprint. Never derive it from date and amount. The local CLI replaces it with a keyed opaque id. Stable IDs require preserving the key and alias map. |
| Classification | Use the exact accepted category vocabulary in the validator or a stable C000–C999 alias. Use a reversible R00–R99 status mapping. Preserve distinctions between pending, reviewed and accepted. Unclassified stays unclassified. Keep the mapping local. |
| Position | date, broker IBKR or Tiger, instrument alias S000–S999, currency, units and value. One finalized position per instrument, currency, broker and date. No ticker inference. |
| Position control | date, broker, currency, count, value, cash, nav and released equal to true. Verify the source release independently. Keep dates separate. Preserve decimal strings exactly up to 12 fractional places and 11 integral digits. Values must be reported in the same currency. Do not convert or invent prices. Stop if positions plus cash do not equal that released NAV or if adjustment components or precision are unsupported. |

The contract supports one reconciled snapshot and one dated, single-currency release per broker. It cannot represent every legacy dataset. Do not truncate, round to force equality, invent missing releases, infer classifications or silently drop exceptions. Schema 1 fictional packets lack source coverage and are rejected. Regenerate from the approved source projection.

## Local commands

Use Node 24 or later on an owner-controlled computer. Use distinct protected, non-synced local directories for the key, backup preparation and temporary plaintext. Use new versioned filenames. Restrict the operating-system account and directory permissions. On Windows apply private ACLs independently.

```sh
node tools/prepare-snapshot.mjs init "$KEY_FILE"
```

For authorized local-only staging, pipe the verified minimum projection into the following command with stdout captured privately. It writes only an authenticated encrypted file, verifies it from disk and rejects a plaintext destination. Retain the preparation report outside synced folders and logs. Use the existing independent controls and coordinated read guard. A failed guard invalidates all staged outputs. Do not transfer, restore to plaintext or set a hosted approval during this phase.

```sh
node tools/prepare-snapshot.mjs seal "$KEY_FILE" "$NEW_BACKUP_PREFIX"
```

Initialize once only. Put a recoverable copy of the key under separate owner control. Pipe the approved local adapter's output into the following command without terminal history or logging of rows.

```sh
umask 077
set -C
node tools/prepare-snapshot.mjs prepare "$KEY_FILE" "$BACKUP_PREFIX" "$LOCAL_ONLY_PREFIX" > "$NEW_PRIVATE_REPORT"
node tools/prepare-snapshot.mjs verify "$KEY_FILE" "$BACKUP_PREFIX.afbackup" --owner-totals
```

The CLI emits only counts, checksum, schema and reconciliation status by default. The optional totals flag is limited to an interactive owner terminal. Keep even aggregates private. Only the versioned .afbackup ciphertext may go to a verified owner-only Drive folder. Check inherited permissions, download that version and run verify again on the downloaded file. Match the digest and independent controls before permitting import. The backup covers this minimized packet, without original evidence, the private local mapping or later hosted activity. Never synchronize the key or the temporary .afjson file.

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
