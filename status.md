# Alfinance release status

Version 5 is published owner-only. The bookmark opens an empty personal ledger labelled “Awaiting real-data import”. Only the optional demo shows fictional records. The personal import and data endpoints remain locked. No personal data or source documents were imported. The project identity, runtime settings and live URL stay outside this public repository.

## Current release

- Version 5 uses application commit `9be2ecdada2e306f89ba52f7ec727e90cbdea6b9` and Worker SHA-256 `b6a43e216e62d4ccd17174e334202706d3d33e137f053420a715f3b48de9a9f2`. The private deployment bundle matched the tested Worker. No binding, migration or access change was made.
- Both the root and the old personal page serve the empty ledger without a script, amount, file picker or API request. The separate /demo entry point has a persistent label and an exit link. The independently pinned configuration opens the personal application at the root and denies the demo. No sample record was deleted.
- 37 Node tests, 11 Python projection test groups, four Chromium pilot scenarios and the personal browser scenario passed. The bundled Worker ran locally with generated identity and data. After receipt and statement saves, exit and a fresh session opened the empty ledger, while both records remained available inside the demo. The pinned configuration independently passed import, fresh load and rollback tests.
- The published Site reported one owner with no additional audience or linked page. Across 19 routes including /demo, signed-out requests received 19 HTTP 401 responses and service-only requests received 19 HTTP 403 responses. Live D1 still held the two expected sample events and fixture digests after these tests. No authenticated browser was available for a live owner inspection of the new page.
- The supported Sites management interface exposes audience policy and service access. No independent signed-in test identity or signed-in denial attestation was available. A service request carries no visitor identity. Use a separately authenticated, already authorized test account outside the audience without changing sharing. Check the root, demo, state, stored fixture files and mutation paths before admitting personal data.

## Earlier release checks

- Version 4 uses application commit `c331274af9d673ee0a13a46fcd098c82c01f9c99`. The tested and deployed Worker SHA-256 is `4868a2440e12c12faf22af51621b2c00461994b403146d9fa6bebb67b76cab45`. Versions 3 and 4 preserved the owner-only policy and existing storage schemas. Publication succeeded. After version 4 the Site had one owner and no additional grants or attached Page.
- On the live URL, 18 signed-out requests returned HTTP 401 and 18 service-only requests returned HTTP 403. These tests included all built browser assets, both state APIs, the two fixture file paths and four inert POSTs. Repeating the checks after both sample files were stored returned the same denials.
- 36 Node tests, 11 Python adapter test groups and all three existing browser scenarios passed. The personal browser scenario exercised five sections at five widths, independent row checks, a fresh session and local backup comparison with no network submission. A separate Chromium run against the local Worker imported the restored schema 2 fixture through the root URL, verified account coverage and broker dates in a new browser session and confirmed rollback without a sample fallback. These are local rehearsals with simulated identities.
- Independent review reproduced equal-amount classification swaps and inconsistent handling of unsupported quantities and duplicate broker releases. New controls bind dates, source identity, balances and decisions. The shared validator rejects unsupported releases. Replay tests compare complete rows before and after retries and in protected history after retirement.
- The owner device generated a new encrypted schema 2 fixture, uploaded only the ciphertext to a verified owner-only Drive folder and downloaded it into a separate directory. The ciphertext matched the Drive checksum. Authenticated recovery with a device-held test key and the original report returned a byte-identical packet with distinct review decisions. An altered file, wrong key and invalid report were rejected. This verifies the fictional packet recovery path. Production key custody and a production version must be verified separately.

See [the feature comparison and release order](docs/parity.md) for what remains before daily use.

## Provenance

- The sanitized recovery root is `387096b4d2b472d024b51f50d0ed8bdf5690204d`, tree `f557481e1ec39f45f61ba24a37f625d2ba080967`. Both were verified before work began. This is the separate source-only recovery of the original baseline.
- Version 1 used application source `a4e4d51`. Version 2 used `1517547c26c68c47e517c7ebfdc5eb7b02553f9b`. The version 2 Worker SHA-256 is `2347264b269b54ef3b0197fa150dba973912c66f79cae4b511de7879a2df6caa`. The private deployment checkout includes the private manifest. Its built Worker matched the tested bundle byte for byte.
- The hosting service reported successful publication, a single owner, no other user, group or editor grants and the D1 tables pilot_events, personal_imports and personal_chunks. The manifest binds private R2 for the two built-in example files only. There is no general upload route.

## What passed

- The unmodified recovered source passed 25 automated tests and three Chromium scenarios. The continuation passed 35 automated tests, those three scenarios including 45 width checks and a separate personal-ledger browser test with simulated responses.
- On the published version 2, all 11 signed-out requests returned HTTP 401. The same 11 requests with Site service access alone returned the Worker's HTTP 403 private-pilot error. No application data markers appeared in the responses. The fictional D1 event table was empty before and after the checks.
- A local Cloudflare runtime exercised the actual Worker bundle with local D1 and R2. It checked missing and wrong identities, isolated file access, staged receipt, concurrent duplicate statements, distinct equal-amount rows, exact link, cold restart, encrypted fixture restore, altered ciphertext, wrong key and undo.
- A second local runtime rehearsal verified the pinned personal route, unapproved and cross-origin rejection, digest checks, two concurrent identical submissions, a single active snapshot, full readback, separation from examples, rollback and retired-digest rejection.
- Review reproduced stale browser data after access denial, duplicate request ID reuse, missing evidence on replay, and interrupted file selection. Regression tests cover these cases. The fictional route uses the platform owner policy, required authenticated owner email and a separate Site-ID namespace. Personal APIs additionally require an independently verified Site-ID pin. Import approval is separate.

## Reproduction

Run `npm test` with Node 24, then `npm run test:ui` and `python test/personal-browser.py` with Python Playwright and Chromium. For optional local runtime checks, install Miniflare 4.20260730.0 in a disposable checkout, run `npm run build`, then `node tools/worker-rehearsal.mjs` and `node tools/import-rehearsal.mjs`. All rehearsals use generated fictional fixtures. Do not point tests at real stores.

For each live access check, disable redirects and omit user sessions. Request the home page, main script, personal page, both state APIs and both file paths derived from the SHA-256 digests of the bundled fixtures. Send an empty JSON object to the action, personal check, import and undo endpoints. Keep service credentials and response bodies out of logs. Repeat after the owner creates sample evidence, then test an independent signed-in nonowner without changing access grants.

## Remaining gates

The owner confirmed both sample actions appeared on the phone after refresh. A separate live D1 check confirmed a single partition, ordered receipt then statement, matching request IDs, distinct evidence hashes equal to the built-in fixtures, and timestamps after version 4 publication. A fresh sign-in, direct owner file read and independent signed-in nonowner denial remain unverified. Service-only checks have no signed-in identity. Phone emulation and cold restart do not establish physical foldable behavior or laptop-off access. Check both separately. No production migration, original evidence upload, planner migration, other bank support or assistant write access is enabled.

Follow [the transfer contract](docs/transfer.md) only after private access tests, consistent source inspection, independent controls, encrypted backup verification and scoped approval. Retain original data and review states unchanged. Do not treat sample portfolio output as validated historical performance or contribution logic.

## Rollback and recovery

Suspend access on an authorization incident. A runtime setting change requires redeployment. Revert application code to the prior verified private version only after checking schema compatibility. Do not roll back applied migrations by deleting tables. Snapshot rollback retires an import without deleting history. Recovery requires the owner-held key, an authenticated backup, matching schema and projection version, and isolated verification before promotion. Packet recovery does not restore the hosted event history or evidence objects. A read-only legacy cutover remains a separate owner decision.

## Offline adapter verification

The [synthetic SQLite adapter](docs/kz-adapter.md) passed ten Python test groups and the existing 35 Node tests. Two independent reviews identified same-amount lineage substitution, loose approval and key checks, alias reassignment and insufficient release binding. Regression tests now cover these cases, exact-cent rejection, period and publication coverage, committed WAL inclusion, uncommitted exclusion, precision, the packet limit and protected output. Only isolated fictional projections were used. The separate device-only source reader compiled four read queries against the current finance schema definition in memory. Generated data exercised source linkage, running balances, accepted versus pending decisions, broker quantities and NAV, offline reduction and restore, and 13 failure cases. An independent review reproduced output left behind after a simulated source change. After staging the output, the same test left zero final files and no report. No real database was opened. A verified pair of consistent read transactions, source mappings, independent control digest and authenticated investment publication are still required before production export. This offline addition does not change the deployed Worker or enable personal imports.
