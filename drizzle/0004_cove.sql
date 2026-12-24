-- Additive only. Existing snapshot, evidence, import and correction tables stay intact.
CREATE TABLE cove_versions (
  owner_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('default','report','experiment','lineage','broker','evidence')),
  artifact TEXT NOT NULL CHECK(length(artifact) BETWEEN 1 AND 160),
  version INTEGER NOT NULL CHECK(version>0),
  request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 8 AND 128),
  payload_hash TEXT NOT NULL CHECK(length(payload_hash)=64),
  input_revision TEXT NOT NULL,
  created_at TEXT NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body) AND length(CAST(body AS BLOB))<=262144),
  PRIMARY KEY(owner_hash,snapshot,kind,artifact,version),
  UNIQUE(owner_hash,snapshot,request_id),
  FOREIGN KEY(owner_hash,snapshot) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
