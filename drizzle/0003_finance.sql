-- Append only. Existing signed-off snapshots and evidence links stay in place.
CREATE TABLE finance_sources (
  owner_hash TEXT NOT NULL, snapshot TEXT NOT NULL,
  source_id TEXT NOT NULL, issuer TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
  PRIMARY KEY(owner_hash,snapshot,source_id),
  FOREIGN KEY(owner_hash,snapshot) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
--> statement-breakpoint
CREATE TABLE finance_decisions (
  owner_hash TEXT NOT NULL, snapshot TEXT NOT NULL,
  target TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
  body TEXT NOT NULL CHECK(json_valid(body)),
  PRIMARY KEY(owner_hash,snapshot,target,revision),
  FOREIGN KEY(owner_hash,snapshot) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
