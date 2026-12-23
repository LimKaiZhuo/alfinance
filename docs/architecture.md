# Alfie Finance data architecture

Reviewed source-only design. See the [review record](architecture-review.md). Source-only work. Production stays on the existing owner-only version until separate approval. This document governs new work together with the [security checklist](drive-security.md). Historical release reports describe their own versions.

## Inventory and evidence

| Boundary | Verified state and limitations |
| --- | --- |
| Repository | Public source baseline 89ca921. Separate historical adapter and pilot worktrees are inactive. Private publication has a separate checkout. Build allowlist in worker/build.mjs includes the personal pages, local validator and Worker. server.mjs, src/app, store, commands, accounting, portfolio, review, fixtures, research and demo assets serve local experiments only. Never route them into production. Experimental SQL must stay outside drizzle. |
| Published v10 | Existing bookmark, custom single-owner audience, server pin and approved file setting present. No evidence setting, Drive credentials or schedule. Personal import history empty at metadata check. Prior owner and signed-in nonowner checks covered the root and personal API. Repeat for new endpoints. No new physical device results. |
| Persistence | DB and BUCKET declared. D1 0000 pilot_events retained and isolated. 0001 personal_imports and ordered personal_chunks contain one active immutable packet per owner and retired history. 0002 owner_checks is bootstrap audit only. evidence_links references a version and row, unique by image and file within version. R2 has no production upload/read route. No new R2 mirror. |
| Legacy and real inputs | Previous authorized source work reported a reconciled, minimized schema 5 packet with UOB, finalized IBKR and a separate Tiger monthly statement observation. Exact pin stored privately. Owner recovery copy reported verified. No new reading of original records or transfer in this pass. No statement dates, counts, hashes or absolute paths in public notes. Reconfirm current coverage and pin privately before use. |
| Migration tools | KZ finance and investment SQLite stores remain on the owner device. tools/kz_adapter.py is a synthetic projection adapter. tools/release.py, prepare-snapshot, verify-drive, transfer and test fixtures describe verified arithmetic and reduction. Local legacy reader, raw files, WAL, account map, keyed source identity map and publication attestation remain outside Site and Git. |
| UI | personal.js supports exact-file local preflight, confirmed import, reload, filtering, holdings, comparison, manual .afjson export and rollback. Current review checkmarks are ephemeral. evidence.js offers local preview and named copy with owner-asserted link only if enabled. No automatic uploads, verified live link, OCR or full planning engine. |
| Google | Rechecked three private operational child folders and a distinct owner-only recovery sibling. No new grant. tools/drive-* and dedicated-drive prototype, test panels and recovery checks use simulated sessions. Native Sites plugin eligibility is unavailable, requires_byop is false and the published version lacks MCP. Chat connections cannot supply the Worker a runtime identity. |
| Runtime | [Sites](https://learn.chatgpt.com/docs/sites/data-and-connections) documents identity and consented connections. Current Cloudflare guides expose D1 and R2. The Sites scheduling tool schedules a prompt. No trusted cron callback, private Google redirect, egress, token vault, prompt-free job transport, plan-specific D1 capacity or time travel entitlement has been proven for this project. No financial payload or credentials via prompts, URLs or assistant tools. |

## Invariants and authority

The deployed D1 database owns all live financial and review state. KZ remains unchanged during acceptance. Use one read-only migration cut and no bidirectional sync. After verified parity of that cut and explicit owner acceptance, recommend making the legacy workflow read-only. Do not delete or lock legacy data. Drive contains working files, snapshots and independent recovery. A Drive edit can never become a ledger write through synchronization.

All routes require the platform's verified identity headers, matching configured email and server-derived pinned owner hash. Reject anonymous, service-only, nonowner, missing pin and user-supplied identity. No authorization inferred from Drive, cookies alone or a digest. Same-origin POST, content type, request limits, strict CSP, no-store, generic failures, no payload logging. An owner must deliberately confirm an import, correction, upload, restore or undo. Trusted background jobs are limited to a configured owner's approved backup policy, with no public endpoint, user header synthesis or general SQL access. Keep auth settings, grants, token material and job secrets outside exports. Separate owner from dedicated Google principal. No new public or administrator access.

## Logical data model and transaction boundaries

Use additive STRICT tables and composite owner-scoped foreign keys. Packet version, SQL migration, projection version, calculation policy and backup format have independent version numbers. Never change the meaning of an old schema in place.

| Entity and key after owner | State and rule |
| --- | --- |
| personal_imports(digest), personal_chunks(digest,part) | Immutable minimized source and one lifecycle row. Partial index selects only the active digest. Confirm byte length, contiguous parts, SHA-256, exactly approved serialization and independent source approval. Preserve retired versions as terminal. |
| bank_account(digest,alias), category_control(digest,alias,category,status) | Source window, currency, integer opening, credits, debits, counts, closing and original category/net totals. One coverage window per alias. |
| ledger_entry(digest,row_id) | Stable opaque source ID, original ordinal, booking date, account FK, signed cents, category and review status. Equal-date and equal-value entries are distinct. Source identity is keyed locally from statement and fingerprint. Only one active import can supply report rows. |
| holding_set(digest,broker), holding(digest,broker,instrument), currency_component(digest,broker,currency) | Capture source kind, separate dates, base, native quantities, prices if reported, cash, settlement, native totals, FX date and rate, reported NAV and precision proof. Preserve exact decimal text, null unavailable fields, count and order. One account per broker in current schema. Reject ambiguous multi-account aggregation. |
| projection(digest) | Immutable rebuildable normalized read model. Never a second active pointer. Validate row for row including ordinal, counts, labels, positions, links and totals before readiness. Reads join active generation only. Chunk bytes remain source proof. Never write money or source labels in place. |
| decision(digest,row_id,version) | Append-only override with controlled category/status, reason, prior version and owner-scoped unique request ID. Require an exact replay or reject conflict. Undo appends a compensating decision restoring previous effective labels. Source totals remain unchanged. Effective reports use latest version per exact row. No propagation to other snapshots. |
| evidence_links(snapshot,image_hash) | Original D1 reference preserved. Verify exact ledger row, extension, kind, day and reserved Drive ID, deduplicate by file and digest. Preserve history when a version retires. No implicit relinking. Future pre-statement evidence is a pending asset with no amount posted. Only explicit matching to an active row creates a link. |
| backup_journal(slot), upload reservations | One generated Google file ID, purpose, protected folder ID, timestamp, expected digest, size and verified state per owner and operation. Separate operational state from financial authority. No credentials. No automatic resume of unconfirmed human writes. |

### Upgrade and acceptance order

1. Freeze old writers for the migration window. Validate a recoverable export at the source boundary. Create additive tables in a disposable clone first. Read active and retired versions consistently, retaining bytes and evidence. Reject an unsupported schema or orphan. Derive normalized rows from the approved packet alone. Compare deterministic typed projections and every exact row to the reread. Quarantine mismatches and leave the old reader in place.
2. Use prepared bindings and bounded JSON arrays with json_each where needed. [D1 batches](https://developers.cloudflare.com/d1/worker-api/d1-database/) run transactionally. Zero affected rows are not an exception. Use SQL-enforced active-version and revision preconditions or a single conditional write with checked row count. Publish only completely validated generations. Existing packet reads remain available during rehearsal. No partially migrated revision visible. Restore rehearsals use an empty, isolated database only.
3. First supported production boundary stays the signed-in exact-file flow. Later switch active reads and writes together after live tests. Never roll back to a reader that silently hides decisions. An operational rollback disables new writes and preserves all history. Ledger undo retires the exact version, hides associated links and blocks replay. A new digest needs a new review. Never allow a retired snapshot to be reactivated by a backup job.
4. Confirm from a fresh session on the same bookmark, exact ordered IDs and classifications, coverage, dated holdings and no samples. Test duplicate requests, conflicting approvals, concurrent edits, replay after rollback, stale links, partial writes, browser back/lock, narrow and wide layouts, physical OPPO and laptop-off persistence separately.

## Data flows and calculations

- Source device → consistent SQLite read transaction or authorized online backup including committed WAL → minimized canonical packet → private validation and exact owner approval → D1. Close the cut across both stores with independent dates and source manifest. Never use a mutating legacy API, copy a live main file alone or bypass WAL with immutable mode. No account or card identifiers, credentials, free-text descriptions, counterparties, payment codes, raw medical or insurance records. UOB deposit windows only. DBS deferred.
- Require UOB parser and provenance, complete contiguous windows, independent SQL controls, zero running and closing difference in integer cents, accepted status aliases, no inferred predictions. Stop on gaps, overlaps, structural ambiguity or missing controls. Normalize only verified source values. Recalculate derived totals from exact rows with the same versioned validator on preview, ingest, read, migration and restore. Never sum currencies without a verified conversion and date.
- Retain schemas 2 through 5 and the [transfer rules](transfer.md). For IBKR use a finalized attested release with replayed quantities and native valuation and cash reconciliations. Preserve native decimals and independent FX dates. Only an attested signed precision difference within the schema 4 bound is valid. Tiger schema 5 comes from a separately verified monthly PDF, not a released investment ledger. Preserve printed totals and marks with their rounding proof. Never fabricate price, FX, holdings or a common date. Unsupported data stays explicitly unavailable.
- Preserve original Tiger PDF, other broker statements, receipts and raw documents in existing owner custody. Store source-specific fingerprints and provenance mapping privately outside the app. D1 has minimized source lineage by digest, broker, period and opaque ID. Never send original statements or private originals into the Site. Retain source records until independent recovery, owner acceptance and explicit disposal authority. No automatic destruction. Requests to remove a record must address D1 history, working files, recovery copies and version retention separately.
- Redact before Site selection on a trusted owner device → preview in isolated UI → explicit visual confirmation → bounded single-frame JPEG/PNG decode and pixel re-encode → independent owner backup → verified dedicated upload → D1 link. Reject unsupported types, polyglots, unsafe dimensions and decompression bombs. A decoder cannot prove visible redaction. Never select originals. Cap multipart payloads at 4 MiB after re-encoding. Require server-side validation before enabling live upload. A receipt does not create a transaction. If a statement has not arrived, retain it privately outside the Site pending a future verified match. Check status and the reserved ID after a timeout, mark orphans privately and never create a second expense.

## Google boundary under Site compromise

Assume the attacker controls the Worker, D1 and its tokens and can skip every path check. A dedicated empty Google user provides the Google-enforced separation from private primary-account files. Do not authorize the primary account. No service-account My Drive ownership, domain delegation, broad OAuth, personal connector reuse or public links. [drive.file](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) is per selected or app-created file. Picker filters provide no access boundary. Enforce a separate server allowlist of pinned IDs, parent chains, principal, exact effective ACL, revision and content before and after transfer. If required metadata is unavailable, stop. A malicious Site could read working data, reshare its own files, fill quota or create files elsewhere in the dedicated user's Drive. Provider-side visibility remains. No end-to-end encryption claim.

| My Drive area | Google grant to dedicated user | Permitted app action |
| --- | --- | --- |
| Operational parent | None | No enumeration |
| Imports | Temporary Viewer | One reviewed copy only, remove grant after readback or abandonment |
| Evidence / YYYY / MM / Receipts or Statements | Editor only after approval | Create and verify a minimized working image in exact folder |
| Backups | Separately approved Editor | Create timestamped database version and verify it by ID |
| Independent recovery sibling, other private files | None | No access, no discovery and no writes |

Restrict general access, disable editor resharing where applicable. The dedicated uploader owns its files and can delete them. Verify actual primary access and no extra permissions with synthetic files on both account views. Require denied read and create on unrelated synthetic sibling and recovery decoys, denied edit in Imports, denied access after revocation, and owner recovery despite loss of the Site. Never probe real unrelated data. Verify Google-accepted origins, secure PKCE, state, callback, consent, granted scopes, short-lived tokens and no credential logging. Background backup needs specifically approved offline access, protected renewal and a functioning trigger. External Testing refresh tokens for Drive expire in seven days. Require approved durable consent and a renewal test beyond that window. A revoked or expired session stops for reconnect. File denial never requests wider scope.

## Backup, recovery and operation

- One logical D1 cut, owner-bound transactional reads of personal versions, ordered chunks, evidence references and all durable decision events. Verify integrity and schema before upload. Skip never-initialized ledgers, preserve retired-only history. Exclude pilot data, authorization, Google configuration, secrets, job state and reconstructible projections. Never issue a full SQL dump to the app. Existing .afjson remains a manual active packet only. Add an owner-only full logical export independent of Google. Images and link recovery require their own owner-side archive.
- Proposed automatic run after an accepted write and daily catch-up, one idempotent scheduled slot per execution. Use trusted host triggers only, without browser identity or prompt-mediated data. Persist reservation before creating an immutable-by-convention UTC timestamped version with format and SHA-256. Verify by downloading a bounded stream, comparing digest, metadata and schema, then mark verified. Recovery proof is distinct. Avoid overwrites and deletes. Check the same ID after uncertain responses, back off on transient failure, pause on quota, invalid consent or corruption. No failed backup reverses a ledger write. A job must never mark a different cut successful.
- Independent owner-controlled copying outside Site reach requires a separate trusted owner process or an owner action. Verify against an independent manifest, private ancestors and primary ownership. Keep immutable prior known-good versions and receipt bytes even after grant revocation. A digest stored only beside the data cannot authenticate a compromised Site. New data requires independent comparison with source controls and owner review history before trust. No automatic failover to Drive.
- Restore validated bytes under the re-established owner into an empty isolated target. Rebuild projections, replay original decision events, compare all ledger rows, ordered labels, broker dates, totals and evidence mappings and independently retrieve each archived image. Re-export and match the approved digest. Preserve rollback tombstones. Review newer history before any cutover. Require explicit owner confirmation. No direct production overwrite or restored access settings.
- Proposed retention floor is 30 daily and 12 monthly versions plus latest verified and independent recovery points. Mark candidates for manual review only. Keep failed or disputed versions under review. Monitor latest commit versus verified watermark, backlog, oldest pending job, failed verification, last successful isolated recovery, scope expiry, orphan images and available quota. Expose only generic operational status. Proposed warning after 24 hours without a verified current cut, immediate on corruption or authorization failure. Alerting and cadence require owner approval.
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) include 2,000,000 bytes per row, 100 bound variables, 100 KB SQL and plan-specific query and capacity limits. Keep chunking, test upper bounds, reject oversized work before partial publication. Use a 4 MiB per-part cap below Google's [multipart limit](https://developers.google.com/workspace/drive/api/guides/manage-uploads). Larger data needs a separately tested resumable or segmented protocol. Keep manual export available and expose explicit capacity errors. No paid upgrade assumed.

## Implementation and release gates

First review this entire plan independently. Record findings and revise before implementing. Validate locally with synthetic data and the built Worker plus D1. Implement additive normalized migration and decisions, owner-scoped logical export and isolated restore, dedicated scheduled backup handler with stubbed provider, custody verification, retention and failure checks. Keep all modules outside production until host, privacy, mobile and restore gates pass. The full feature activation sequence and live permission matrix are separate from a source-only pass. Stop after two remediation rounds on unresolved critical findings. Existing signed-in import remains independent. No new Site or share. Preserve the [parity roadmap](parity.md) for rule engines, review automation, contribution strategy and investment performance. These need separate verified legacy behavior.


## Consolidated review decisions

These constraints apply to all flows above. The first candidate runs only in the synthetic harness.

1. Use an additive offline SQL migration under tools, never the live migration directory. Maintain one monotonically increasing revision for each owner. Trigger updates on import, retirement, link insertion and append-only decisions in the same D1 transaction. Seed from existing state including retired records. A revision above the last verified watermark is durable pending work. Capture the revision and every logical table in a single read batch. Normalized tables are deterministic, rebuildable projections with version and readiness markers. Guard visibility by joining active and ready. Validate legacy links independently against exact row IDs and retain them as owner assertions. Only separately verified records may gain stronger provenance with a composite FK. Never infer verification from location.
2. Preserve every approved packet including rollback events, manual or verified link provenance and decision history. Use a portable full logical export with a bounded implementation envelope and explicit failure, independent of the smaller transport cap. Use 4 MiB or smaller Drive parts and a versioned manifest written last. Reserve all IDs before creating bytes, verify every part then the assembled digest. Bind the manifest and owner-side independent approval to an opaque owner lineage, revision, capture time, hash and complete retired set. No raw identity or credentials. A valid older version can be investigated in isolation. Reject its promotion if any independently retained watermark, digest, owner or retirement evidence differs or is missing. Explicitly reconcile unresolved working uploads by reservation ID outside the ledger restore. Never replay them.
3. Bind job state to owner, revision, slot, capture time, checksum and pinned folder. Prevent parallel jobs from allocating competing active manifests. On retry first inspect the reserved ID. Resume the exact cut or supersede an interrupted stale job, leaving the higher revision pending. Never lower the verified watermark. Preserve failed IDs for orphan review. Classify allowlisted Google failures, distinguish capacity from temporary throttling, reconnect, permission denial, checksum mismatch and uncertain results. No payloads in errors. No automatic deletion or claim of independent custody based on a successful working upload.
4. Current supported packet shape matters. Schema 2 can have no holdings or single-currency releases. Schema 3 uses exact mixed-currency groups. Schema 4 and 5 require an attested nonzero IBKR cash reconciliation under both bounds. Schema 5 adds the separate Tiger statement. An exact zero difference with that supplement needs a new packet version. Never manufacture a difference. Use integer cents and exact decimal text with 12-place fixed inputs and full 24-place products. Keep printed two-place statement totals and reject midpoint ties. Do not silently aggregate multiple accounts per broker.
5. The independent owner archive is outside every app grant. It is verified by owner-side tooling and independent records. An app credential must never create, promote or delete the recovery copy. Use two distinct steps for working upload and independent recovery. Manual exact-file import and manual recovery remain available without Google runtime access. Separate backup consent from foreground consent. Never represent the primary address or a job flag in request JSON as authentication. Confirm the pinned platform ID header on the actual host, even when public documentation describes only email and optional name.

## Source candidate and operating boundaries

```mermaid
flowchart TD
  K[Read-only KZ and local source proofs] --> P[Validated minimized packet]
  P --> O[Signed-in owner confirmation]
  P -. Optional one-copy transfer .-> I[Imports]
  I --> O
  O --> D[(D1 personal versions and entries)]
  D --> V[Effective ledger and dated holdings]
  V --> C[Explicit review decision]
  C --> D
  L[Local redacted receipt] --> R[Separate owner custody]
  L --> E[Evidence working image]
  E --> M[Verified ID and digest]
  M --> D
  D --> J[Revision and backup journal]
  J --> B[Backups working parts and manifest]
  D --> F[Manual history export]
  B -. Independent primary-side retrieval .-> R
  F -. Independent primary-side verification .-> R
  R --> S[Isolated restore and reconciliation]
```

There is no automatic return path from the restored database into production. Treat every working upload as replaceable. An independent copy remains a separate owner-controlled operation. The status of one does not establish the other.

| Stage | Source candidate | Verification and remaining gate |
| --- | --- | --- |
| Packet to relational model | tools/ledger.sql and ledger.mjs | Apply once to a disposable copy after baseline 0002 with writers frozen. Call migrateLedger under a trusted owner pin. Inactive versions and links are validated too. Source mutations update owner_revision, a count of original imports, retirements, decisions, links and proofs. No operational job increments it. Active views require a complete verified generation. |
| Review | decide and active_ledger | Require a 128-bit request ID, server timestamp, next version, exact row and controlled labels. Unique request and version guards distinguish exact retry from conflict. Decisions remain append-only. The current public source UI still has session checkmarks only. Connect authenticated decision endpoints and effective totals together before switching readers. |
| Working receipts | tools/evidence-reservations.sql and evidence-reservations.mjs | Require approved primary recovery and an exact verified image. Reserve the file ID before sending, matching row, date, type, digest and destination. Recheck identity and location. A retry inspects that ID. Review unresolved_evidence separately before any cutover. A missing reserved object requires investigation. Never infer a link by amount or resubmit an upload on restore. No live image handler. |
| Database transport | tools/database-backup.mjs and drive-backup.mjs with backup-journal.sql | One transaction reads owner_revision and all five personal data sets. The logical file includes all retired versions. Scope approval for that history is required. Current envelope is 8 MiB, 64 versions, 5,000 links and 20,000 decisions. An over-limit history stops export. Expand or segment the logical format before reaching this point. Drive objects are capped at 4 MiB. The manifest is last. |
| Job execution | runBackup, backupHealth and planRetention | Dispatch a fresh host slot for a revision or daily event. Check the owner pin, dedicated principal, approved offline scope, backup destination and actual ACL on every run. One active job per owner. A ten-minute lease fences stale completion. Use bounded retry with the same IDs. Pause after four attempts or immediately on authorization, storage or integrity errors. Higher revisions supersede interrupted work. Retention suggests review candidates only. Schedule, secure token handling, independent alert delivery and live quota measurements remain unconfigured. |
| Manual recovery | tools/manual-export.mjs and backup-panel.mjs | A proposed owner-only POST requires same-origin confirmation and a freshly checked identity. It returns the full logical file without Google. Browser checks downloaded bytes. No live route. The existing .afjson button continues to export only the active packet. |
| Primary custody | assembleBackup, checkOwnerArchive and restoreIsolated | Fetch every part in a trusted owner context. Compare the manifest with independently held approval and the latest source and retirement state. Preserve a separate primary-owned assembled .afdb, its independent approval, exact link records and primary-owned receipt copies. Validate every ancestor and exact row. The verifier accepts trusted inputs and cannot prove their independence. It never obtains a primary token. Restore to an exclusively held empty database. Discard the entire scratch target on failure. |

### Operational decisions

- Keep one D1 service rather than introducing another ledger database or writable Drive replica. Use immutable source snapshots plus typed projections and append-only overrides. This duplicates some bytes inside one database for audit and reconstruction. Budget for those bytes and preflight migration and backup capacity before enabling further ingestion. Cross-store atomicity is unavailable. Reserved IDs, leases and explicit reconciliation bound retry behavior.
- Monitor the latest committed revision, last verified working revision, oldest pending job, independent recovery age, paused reason, capacity and count of unresolved files. Check projected growth at the next write. A current working revision does not mean independent custody. Unknown status must remain unknown. No silent pruning. At the proposed 24-hour threshold show a warning until recovered. Escalate through an approved channel only.
- Before activation test the provider's actual query count, duration, CPU, memory and size constraints including multiple versions. The local emulation does not establish a production capacity guarantee. Multi-version migration and restore run offline against isolated bindings. A hosted invocation may require a smaller bound or a dedicated approved offline migration runner. Verify the independent procedure also covers a credential-loss or rollback incident. A compromised worker may forge new content and delete backups in working folders. Retain prior good approvals off-app.
- The reviewed manual download, automatic job, normalized read and correction service, resolver and proof writer are source modules with synthetic integration tests. They are excluded from the live routes. An approved activation must package and wire them behind the verified identity and host controls. Keep new work disabled until the [Google acceptance checklist](drive-security.md) and hosted security tests pass. The database export includes evidence links and proof status. It excludes photo bytes, unresolved uploads and job state. Keep outstanding reservation records privately for orphan reconciliation. Never replay operational jobs from restored financial history.
- Source rollback before deployment is omission of candidate modules. Before any future D1 upgrade, preserve a verified complete owner copy and retain a compatible reader. Deploy the trigger-safe Worker before enabling revision triggers. Never ship v10 against the new triggers. If there is an incident, stop writes and jobs, preserve audit state, revoke access on the provider side, restore in isolation and compare to the latest independent evidence. No destructive downgrade.

### Reproducible synthetic validation

Use Node 24, Python with Playwright and Chromium, and Miniflare 4 in a disposable source checkout. No owner files, secrets or connected Google session are required.

```sh
npm test
python -m unittest discover -s test -p 'test_*.py'
for script in browser personal-browser evidence-browser dedicated-browser backup-browser
do
  python "test/$script.py"
done
for script in ledger evidence backup recovery architecture drive
do
  node "tools/$script-rehearsal.mjs"
done
node tools/import-rehearsal.mjs
node tools/import-rehearsal.mjs --mixed
node tools/import-rehearsal.mjs --rounded
node tools/import-rehearsal.mjs --statement
```

The architecture rehearsal starts at the built personal bookmark and uses the actual Worker routes for the initial import and rollback. It invokes candidate services directly with synthetic trusted inputs and simulated Drive. The browser panel runs against intercepted requests. Neither method proves a live Google upload or background execution.
