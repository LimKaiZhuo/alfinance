CREATE TABLE owner_checks (
  owner_hash TEXT PRIMARY KEY,
  checked_at TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE TABLE evidence_links (
  owner_hash TEXT NOT NULL,
  image_hash TEXT NOT NULL,
  file_id TEXT NOT NULL,
  document_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('Receipt','Statement')),
  extension TEXT NOT NULL CHECK(extension IN ('png','jpg')),
  snapshot TEXT NOT NULL,
  row_id TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY(owner_hash,snapshot,image_hash),
  UNIQUE(owner_hash,snapshot,file_id),
  FOREIGN KEY(owner_hash,snapshot) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
