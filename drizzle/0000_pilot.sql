CREATE TABLE pilot_events (
  sequence INTEGER NOT NULL CHECK(sequence > 0),
  owner_hash TEXT NOT NULL,
  request_id TEXT NOT NULL,
  command TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  evidence TEXT,
  duplicate INTEGER NOT NULL CHECK(duplicate IN (0,1)),
  PRIMARY KEY (owner_hash,sequence),
  UNIQUE (owner_hash,request_id)
) STRICT;
