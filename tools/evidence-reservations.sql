-- Apply to isolated candidate D1 only. No photo bytes and no replay from restore.
CREATE TABLE evidence_reservation (
  owner_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  row_id TEXT NOT NULL,
  image_hash TEXT NOT NULL,
  file_id TEXT NOT NULL UNIQUE,
  folder_id TEXT NOT NULL,
  document_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('Receipt','Statement')),
  extension TEXT NOT NULL CHECK(extension IN ('jpg','png')),
  reserved_at TEXT NOT NULL,
  PRIMARY KEY(owner_hash,snapshot,image_hash),
  FOREIGN KEY(owner_hash,snapshot,row_id) REFERENCES ledger_entry(owner_hash,digest,row_id)
) STRICT;
--> statement-breakpoint
CREATE VIEW unresolved_evidence AS
SELECT r.* FROM evidence_reservation r
WHERE NOT EXISTS (
  SELECT 1 FROM evidence_proof p JOIN evidence_links l
    ON l.owner_hash=p.owner_hash AND l.snapshot=p.snapshot AND l.image_hash=p.image_hash
  WHERE p.owner_hash=r.owner_hash AND p.snapshot=r.snapshot AND p.image_hash=r.image_hash
    AND p.row_id=r.row_id AND l.file_id=r.file_id
);
