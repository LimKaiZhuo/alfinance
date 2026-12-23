-- Candidate only. Apply after tools/ledger.sql in an isolated database.
-- The maximum verified revision is the watermark. No mutable last-good pointer.
CREATE TABLE backup_journal (
  owner_hash TEXT NOT NULL,
  slot TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision>0),
  captured TEXT NOT NULL,
  folder TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('running','pending','paused','verified','superseded')),
  lease TEXT,
  lease_until TEXT,
  attempts INTEGER NOT NULL CHECK(attempts>0),
  retry_after TEXT,
  failure TEXT CHECK(failure IN ('denied','reconnect','quota','throttled','transient',
    'conflict','missing','unknown','capacity','corrupt','failed')),
  checksum TEXT CHECK(length(checksum)=64),
  size INTEGER CHECK(size>0),
  manifest_id TEXT UNIQUE,
  manifest_hash TEXT CHECK(length(manifest_hash)=64),
  PRIMARY KEY(owner_hash,slot),
  FOREIGN KEY(owner_hash) REFERENCES owner_revision(owner_hash),
  CHECK((lease IS NULL)=(lease_until IS NULL)),
  CHECK((state='running')=(lease IS NOT NULL)),
  CHECK((state='pending')=(retry_after IS NOT NULL)),
  CHECK((checksum IS NULL)=(size IS NULL)),
  CHECK((manifest_id IS NULL)=(manifest_hash IS NULL)),
  CHECK(manifest_id IS NULL OR checksum IS NOT NULL),
  CHECK(state<>'verified' OR (manifest_id IS NOT NULL AND failure IS NULL))
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX one_backup_job ON backup_journal(owner_hash)
  WHERE state IN ('running','pending','paused');
--> statement-breakpoint
CREATE INDEX verified_backup ON backup_journal(owner_hash,revision DESC,captured DESC)
  WHERE state='verified';
--> statement-breakpoint
-- Reservation history remains available for orphan investigation. -1 is the
-- manifest. The other ordinals are the ordered, exact slices of one export.
CREATE TABLE backup_objects (
  owner_hash TEXT NOT NULL,
  slot TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=-1),
  file_id TEXT NOT NULL UNIQUE,
  checksum TEXT NOT NULL CHECK(length(checksum)=64),
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 4194304),
  confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1)),
  PRIMARY KEY(owner_hash,slot,ordinal),
  FOREIGN KEY(owner_hash,slot) REFERENCES backup_journal(owner_hash,slot)
) STRICT;
