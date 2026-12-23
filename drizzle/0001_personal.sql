CREATE TABLE personal_imports (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  rolled_back_at TEXT,
  PRIMARY KEY(owner_hash,digest)
) STRICT;
--> statement-breakpoint
CREATE UNIQUE INDEX one_active_import ON personal_imports(owner_hash) WHERE rolled_back_at IS NULL;
--> statement-breakpoint
CREATE TABLE personal_chunks (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  part INTEGER NOT NULL,
  content TEXT NOT NULL,
  PRIMARY KEY(owner_hash,digest,part),
  FOREIGN KEY(owner_hash,digest) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
