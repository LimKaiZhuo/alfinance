# Independent design review

A fresh GPT-6.3 Astra Codex Cloud reviewer at extra-high effort assessed the initial architecture (SHA-256 3ea8bb6e324c4bcc7cbec3506cafd6d71bbbf02e15f6386395032fee9cc77267) against baseline 89ca921, excluding preliminary sketches. The reviewer advised holding activation. The lead verified the following findings before one consolidated revision. This was a review of the design, not certification of the resulting code or a live deployment.

| Finding | Independent lead check | Decision |
| --- | --- | --- |
| High, full backups can exceed one upload | Generated three valid schema 5 packets of 10,000 to 10,002 rows. Combined bytes exceeded 4 MiB. Exact byte totals depend on fixtures. Google documents 5 MB multipart. | Separate logical size from transfer size. Test segmented assembly and fail closed on overflow. |
| High, a hash cannot resume a cut after another mutation | Baseline writers lack a revision or outbox. Local Miniflare showed a zero-match guard followed by two committed inserts. Google documents safe retries with pre-generated IDs. | Track revision transactionally and durable pending state. Verify reserved IDs. Supersede stale work without regressing. |
| High, valid earlier backups can resurrect a retired ledger | Reproduced a lifecycle transition in SQLite. Existing .afjson omits lifecycle state. Older bytes cannot represent later retirement. | Require independent owner, high-water, hash and complete tombstones for promotion. |
| High, legacy links have no verified provenance | Baseline SQL accepted a nonexistent row with foreign keys enabled. Worker separately checks the row. | Repeat validation on migration and restore. Preserve manual provenance, add composite row constraints and reconcile orphans privately. |
| High, Site selection exposes original bytes and multipart cap is wrong | Browser reads selected bytes before re-encoding. Committed transport accepts 8 MiB. Google recommends resumable above 5 MB. | Redact outside Site before selection. Enforce 4 MiB multipart for working images. Hold live image handling pending server validation. |
| High, error classification and folder instructions conflict | Verified generic transport errors, old two-child table and Google quota, permission and rate-limit documentation. | Use allowlisted failure classes, bounded retries and distinct working Backups and independent recovery. |
| Medium, experimental migrations can ship and ID header needs proof | Build copies all of drizzle. Public Sites guide documents email and optional name. Existing code also requires a pinned ID. | Isolate candidate SQL, inspect built bundle, keep the ID gate and reverify at release. |

All seven risks were substantiated. Missing public ID documentation does not prove the header is absent. Do not remove the pin. No grant, new publication or second correction round follows from this review.

## Material integration finding after the design revision

A second, narrowly scoped correction was required by a reproduced transaction bug. Local D1 counted a revision trigger as an extra change. The original Worker returned 409 after a successful retirement, while the active ledger was already empty. The original evidence writer could label a new attachment a duplicate for the same reason. The candidate uses SQL RETURNING on those two writes. Integration tests now verify first insertion, exact duplicate, successful retirement and conflicting repeat. A duplicate proof check respects the append-only trigger. The release build copies only explicitly allowed baseline migrations. The live version and database remain unchanged.
