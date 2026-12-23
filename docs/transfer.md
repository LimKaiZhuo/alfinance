# One-way snapshot transfer

This is the interface for a trusted adapter running locally on the source machine. The adapter itself depends on a verified source schema. The CLI is an offline reducer and validator. It does not open source databases, contact banks or upload files.

## Before preparing a real snapshot

1. Check the original application revision, schema, pending edits, dates, publication state and local permissions without changing the legacy tree. Do not use live investment data without verifying the finalized active release and attestation through the source read model.
2. Use a consistent read-only SQLite view or the authorized SQLite online backup mechanism into an isolated protected local area. Include committed WAL data. Never copy a live main file alone, force a checkpoint, run schema upgrades, write source sidecars or assume immutable access to a changing store. Stop if a consistent read without legacy changes is unavailable. Record cuts of both stores independently and recheck for intervening changes. Do not export a whole database.
3. Use canonical bank rows with source lineage. Verify running balances, statement counts, debits, credits, closing and adjacent periods through the existing reconciliation logic. Include complete, nonoverlapping UOB deposit windows only. Exclude cards, other banks, raw documents, free text, counterparties, personal identifiers, payment details, account numbers, credentials, health and insurance evidence. Do not treat predictions as accepted labels. Keep approved rule history, source links, local alias dictionaries and release attestations local. Stop if a field cannot be mapped losslessly.
4. Hold real preparation and transfer until the independent live owner, signed-out, nonowner and persistence checks pass and an approved restricted encrypted backup destination is available. Keep the owner key outside Drive and the application. If no provider visibility is acceptable, keep all real data local.

## Source adapter output

Use a private stdin pipe to the CLI. Generate unique JSON keys and deterministic row ordering. Never paste records into prompts, chat, shell arguments or logs. All keys below are required, and additional keys are rejected. The authoritative validator is in `src/snapshot.mjs`. See the generated fictional structure in `test/synthetic-packet.mjs`, replacing each row's id with sourceKey at adapter input.

| Object | Required fields and constraints |
| --- | --- |
| Root | schema equal to 1, asOf as YYYY-MM-DD, accounts, rows, positions and positionTotals arrays. Both input and output are bounded at 2 MiB. |
| Account control | bank UOB, alias A01 through A99, currency SGD, opening, closing, count, credits, debits and categories. Monetary values are signed integer cents. Credits and debits are nonnegative totals. One window per alias. |
| Category control | category, status, count and net signed cents for every category and review-status pair. Compute controls independently from local source totals. |
| Bank row | sourceKey, alias, date, amount in signed cents, category, status. sourceKey is a lowercase SHA-256 hex digest of the stable canonical source identity, such as a deterministic serialization of the statement identity and row fingerprint. Never derive it from date and amount. The local CLI replaces it with a keyed opaque id. Stable IDs require preserving the key and alias map. |
| Classification | Use the exact accepted category vocabulary in the validator or a stable C000–C999 alias. Use a reversible R00–R99 status mapping. Preserve distinctions between pending, reviewed and accepted. Unclassified stays unclassified. Keep the mapping local. |
| Position | date, broker IBKR or Tiger, instrument alias S000–S999, currency, units and value. One finalized position per instrument, currency, broker and date. No ticker inference. |
| Position control | date, broker, currency, count, value, cash, nav and released equal to true. Verify the source release independently. Keep dates separate. Preserve decimal strings exactly up to 12 fractional places and 11 integral digits. Values must be reported in the same currency. Do not convert or invent prices. Stop if positions plus cash do not equal that released NAV or if adjustment components or precision are unsupported. |

The contract supports one reconciled snapshot. It cannot represent every legacy dataset. Do not truncate, round to force equality, invent missing releases, infer classifications or silently drop exceptions.

## Local commands

Use Node 24 or later on an owner-controlled computer. Use distinct protected, non-synced local directories for the key, backup preparation and temporary plaintext. Use new versioned filenames. Restrict the operating-system account and directory permissions. On Windows apply private ACLs independently.

```sh
node tools/prepare-snapshot.mjs init "$KEY_FILE"
```

Initialize once only. Put a recoverable copy of the key under separate owner control. Pipe the approved local adapter's output into the following command without terminal history or logging of rows.

```sh
node tools/prepare-snapshot.mjs prepare "$KEY_FILE" "$BACKUP_PREFIX" "$LOCAL_ONLY_PREFIX"
node tools/prepare-snapshot.mjs verify "$KEY_FILE" "$BACKUP_PREFIX.afbackup" --owner-totals
```

The CLI emits only counts, checksum, schema and reconciliation status by default. The optional totals flag is limited to an interactive owner terminal. Keep even aggregates private. Only the versioned .afbackup ciphertext may go to a verified owner-only Drive folder. Check inherited permissions, download that version and run verify again on the downloaded file. Match the digest and independent controls before permitting import. The backup covers this minimized packet, without original evidence, the private local mapping or later hosted activity. Never synchronize the key or the temporary .afjson file.

## Owner-authenticated transfer

1. Recheck the audience and effective grants. Independently verify the Site-scoped owner ID in an authenticated owner session. Set PILOT_OWNER_ID_HASH as a protected runtime value using the lowercase SHA-256 of the UTF-8 string formed by the prefix `pilot-v1/` and that verified ID. Do not bootstrap access from the first visitor, an arbitrary submitted ID or an unverified database row. Confirm both denial and owner access on the deployed version.
2. After source verification, recovery and owner approval, set APPROVED_SNAPSHOT_SHA256 to the exact approved canonical packet checksum as a protected runtime value. The private deployment must be refreshed for settings to apply. Keep deployment settings, files and identifiers outside source control.
3. Open the published Site as the owner and choose **Add** then **Personal ledger and migration**. Select only the locally prepared .afjson. The browser validates it and submits a digest for authorization before exposing a local preview. Compare the alias totals, dates, row counts, categories, statuses, cash, positions and NAV against independent local controls. Only the explicit import button submits the approved packet directly to the published Site.
4. The Worker rejects invalid requests, mismatched owner pins, cross-origin writes, unapproved hashes and unexpected data. D1 atomically records one active snapshot per owner separately from the example ledger. It stores the normalized packet in ordered chunks. The app recomputes the complete checksum and controls on reload. Compare the hosted digest, counts, balances and every broker date to the local report. Reconcile a fresh session and check the legacy cutoff again. Remove import approval after the verified transfer. R2 accepts no personal evidence through this workflow.
5. Rollback retires the active import and keeps its audit and protected data. The same digest cannot be reactivated automatically. An authorized correction requires independent review and a new packet. Erasure and retention are separate decisions. Verify restricted deletion and restore practices before production. Keep the legacy application unchanged until explicit owner acceptance. Then propose a read-only legacy cutover separately.
