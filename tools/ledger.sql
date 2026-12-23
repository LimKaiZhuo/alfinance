-- Synthetic migration candidate only. Apply once after 0002 with writers frozen.
-- Source imports and pre-existing evidence references remain intact.
CREATE TABLE owner_revision (
  owner_hash TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)
) STRICT;
--> statement-breakpoint
INSERT INTO owner_revision(owner_hash,revision)
SELECT p.owner_hash, count(*) + count(p.rolled_back_at) +
  (SELECT count(*) FROM evidence_links e WHERE e.owner_hash=p.owner_hash)
FROM personal_imports p GROUP BY p.owner_hash;
--> statement-breakpoint
CREATE TRIGGER revision_import AFTER INSERT ON personal_imports BEGIN
  INSERT INTO owner_revision(owner_hash,revision)
    VALUES(NEW.owner_hash,1 + (NEW.rolled_back_at IS NOT NULL))
    ON CONFLICT(owner_hash) DO UPDATE SET revision=revision+excluded.revision;
END;
--> statement-breakpoint
CREATE TRIGGER revision_retire AFTER UPDATE OF rolled_back_at ON personal_imports BEGIN
  SELECT CASE WHEN OLD.rolled_back_at IS NOT NULL OR NEW.rolled_back_at IS NULL
    THEN RAISE(ABORT,'Invalid retirement') END;
  UPDATE owner_revision SET revision=revision+1 WHERE owner_hash=NEW.owner_hash;
END;
--> statement-breakpoint
CREATE TRIGGER revision_link AFTER INSERT ON evidence_links BEGIN
  UPDATE owner_revision SET revision=revision+1 WHERE owner_hash=NEW.owner_hash;
END;
--> statement-breakpoint
CREATE TABLE bank_account (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  alias TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  bank TEXT NOT NULL CHECK(bank='UOB'),
  currency TEXT NOT NULL CHECK(currency='SGD'),
  coverage_start TEXT NOT NULL,
  coverage_end TEXT NOT NULL CHECK(coverage_end>=coverage_start),
  opening INTEGER NOT NULL,
  closing INTEGER NOT NULL,
  row_count INTEGER NOT NULL CHECK(row_count>=0),
  credits INTEGER NOT NULL CHECK(credits>=0),
  debits INTEGER NOT NULL CHECK(debits>=0),
  CHECK(opening+credits-debits=closing),
  PRIMARY KEY(owner_hash,digest,alias),
  UNIQUE(owner_hash,digest,ordinal),
  FOREIGN KEY(owner_hash,digest) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
--> statement-breakpoint
CREATE TABLE category_control (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  alias TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  row_count INTEGER NOT NULL CHECK(row_count>0),
  net INTEGER NOT NULL,
  PRIMARY KEY(owner_hash,digest,alias,category,status),
  UNIQUE(owner_hash,digest,alias,ordinal),
  FOREIGN KEY(owner_hash,digest,alias) REFERENCES bank_account(owner_hash,digest,alias)
) STRICT;
--> statement-breakpoint
CREATE TABLE ledger_entry (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  row_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  alias TEXT NOT NULL,
  booking_date TEXT NOT NULL,
  cents INTEGER NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY(owner_hash,digest,row_id),
  UNIQUE(owner_hash,digest,ordinal),
  FOREIGN KEY(owner_hash,digest,alias,category,status)
    REFERENCES category_control(owner_hash,digest,alias,category,status)
) STRICT;
--> statement-breakpoint
CREATE TABLE holding_set (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  broker TEXT NOT NULL CHECK(broker IN ('IBKR','Tiger')),
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  source_kind TEXT NOT NULL CHECK(source_kind IN ('release','Tiger monthly PDF')),
  period_start TEXT,
  as_of TEXT NOT NULL,
  base_currency TEXT NOT NULL,
  position_count INTEGER NOT NULL CHECK(position_count>=0),
  total_units TEXT,
  stock TEXT NOT NULL,
  nav_cash TEXT NOT NULL,
  nav TEXT NOT NULL,
  precision_scale INTEGER,
  calculated TEXT,
  difference TEXT,
  CHECK((source_kind='release' AND period_start IS NULL AND total_units IS NULL)
    OR (source_kind='Tiger monthly PDF' AND broker='Tiger' AND period_start IS NOT NULL AND total_units IS NOT NULL)),
  CHECK((precision_scale IS NULL AND calculated IS NULL AND difference IS NULL) OR
    (broker='IBKR' AND precision_scale IS NOT NULL AND precision_scale BETWEEN 2 AND 12
      AND calculated IS NOT NULL AND difference IS NOT NULL)),
  PRIMARY KEY(owner_hash,digest,broker),
  UNIQUE(owner_hash,digest,ordinal),
  FOREIGN KEY(owner_hash,digest) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
--> statement-breakpoint
CREATE TABLE holding (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  broker TEXT NOT NULL,
  instrument TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  currency TEXT NOT NULL,
  units TEXT NOT NULL,
  close_price TEXT,
  market_value TEXT NOT NULL,
  PRIMARY KEY(owner_hash,digest,broker,instrument),
  UNIQUE(owner_hash,digest,ordinal),
  FOREIGN KEY(owner_hash,digest,broker) REFERENCES holding_set(owner_hash,digest,broker)
) STRICT;
--> statement-breakpoint
CREATE TABLE currency_component (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  broker TEXT NOT NULL,
  currency TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal>=0),
  position_count INTEGER,
  native_value TEXT,
  reported_cash TEXT,
  settled TEXT,
  trade TEXT,
  rate TEXT,
  rate_date TEXT,
  CHECK((reported_cash IS NULL AND settled IS NOT NULL AND trade IS NOT NULL)
    OR (reported_cash IS NOT NULL AND settled IS NULL AND trade IS NULL)),
  CHECK((rate IS NULL)=(rate_date IS NULL)),
  PRIMARY KEY(owner_hash,digest,broker,currency),
  UNIQUE(owner_hash,digest,broker,ordinal),
  FOREIGN KEY(owner_hash,digest,broker) REFERENCES holding_set(owner_hash,digest,broker)
) STRICT;
--> statement-breakpoint
-- A readiness marker is inserted only after comparing all reconstructed rows.
CREATE TABLE projection (
  owner_hash TEXT NOT NULL,
  digest TEXT NOT NULL,
  packet_version INTEGER NOT NULL CHECK(packet_version BETWEEN 2 AND 5),
  as_of TEXT NOT NULL,
  projection_version INTEGER NOT NULL CHECK(projection_version=1),
  calculation_version INTEGER NOT NULL CHECK(calculation_version=1),
  ready INTEGER NOT NULL CHECK(ready=1),
  PRIMARY KEY(owner_hash,digest),
  FOREIGN KEY(owner_hash,digest) REFERENCES personal_imports(owner_hash,digest)
) STRICT;
--> statement-breakpoint
CREATE VIEW active_projection AS
  SELECT p.* FROM projection p JOIN personal_imports i USING(owner_hash,digest)
  WHERE i.rolled_back_at IS NULL AND p.ready=1;
--> statement-breakpoint
CREATE TABLE ledger_decision (
  owner_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  row_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
  request_id TEXT NOT NULL CHECK(length(request_id)=32 AND request_id NOT GLOB '*[^0-9a-f]*'),
  category TEXT NOT NULL CHECK(category IN ('Dining','Shopping','Transport','Groceries','Services','Other',
    'Unclassified','Income','Transfer','Housing','Utilities','Travel','Education','Savings','Investment','Fees')
    OR category GLOB 'C[0-9][0-9][0-9]'),
  status TEXT NOT NULL CHECK(status GLOB 'R[0-9][0-9]'),
  reason TEXT NOT NULL CHECK(reason IN ('review','correction','undo')),
  decided_at TEXT NOT NULL CHECK(decided_at GLOB '20??-??-??T??:??:??.???Z'
    AND strftime('%Y-%m-%dT%H:%M:%fZ',decided_at,'+0 seconds') IS decided_at),
  PRIMARY KEY(owner_hash,snapshot,row_id,version),
  UNIQUE(owner_hash,request_id),
  FOREIGN KEY(owner_hash,snapshot,row_id) REFERENCES ledger_entry(owner_hash,digest,row_id)
) STRICT;
--> statement-breakpoint
-- Isolated restore can replay historical events for retired versions.
-- Normal append additionally requires the active projection in its INSERT.
CREATE TRIGGER validate_decision BEFORE INSERT ON ledger_decision BEGIN
  -- SQLite REPLACE can skip delete triggers. Reject reuse before conflict handling.
  SELECT CASE WHEN EXISTS (
      SELECT 1 FROM ledger_decision WHERE owner_hash=NEW.owner_hash AND request_id=NEW.request_id
    ) OR NEW.version != 1 + COALESCE((
      SELECT max(version) FROM ledger_decision
      WHERE owner_hash=NEW.owner_hash AND snapshot=NEW.snapshot AND row_id=NEW.row_id
    ),0) OR EXISTS (
      SELECT 1 FROM ledger_decision
      WHERE owner_hash=NEW.owner_hash AND snapshot=NEW.snapshot AND row_id=NEW.row_id
      AND version=NEW.version-1 AND decided_at>NEW.decided_at
    ) OR NOT EXISTS (
      SELECT 1 FROM personal_imports WHERE owner_hash=NEW.owner_hash AND digest=NEW.snapshot
      AND imported_at<=NEW.decided_at AND (rolled_back_at IS NULL OR rolled_back_at>=NEW.decided_at)
    ) THEN RAISE(ABORT,'Invalid decision sequence') END;
  SELECT CASE WHEN NEW.reason='undo' AND (NEW.version<2 OR NOT EXISTS (
      SELECT 1 FROM ledger_entry e LEFT JOIN ledger_decision d ON
        d.owner_hash=e.owner_hash AND d.snapshot=e.digest AND d.row_id=e.row_id AND d.version=NEW.version-2
      WHERE e.owner_hash=NEW.owner_hash AND e.digest=NEW.snapshot AND e.row_id=NEW.row_id
        AND NEW.category=coalesce(d.category,e.category) AND NEW.status=coalesce(d.status,e.status)
    )) THEN RAISE(ABORT,'Invalid reversal') END;
END;
--> statement-breakpoint
CREATE TRIGGER revision_decision AFTER INSERT ON ledger_decision BEGIN
  UPDATE owner_revision SET revision=revision+1 WHERE owner_hash=NEW.owner_hash;
END;
--> statement-breakpoint
CREATE TRIGGER decision_no_update BEFORE UPDATE ON ledger_decision BEGIN
  SELECT RAISE(ABORT,'Decisions are append only');
END;
--> statement-breakpoint
CREATE TRIGGER decision_no_delete BEFORE DELETE ON ledger_decision BEGIN
  SELECT RAISE(ABORT,'Decisions are append only');
END;
--> statement-breakpoint
CREATE VIEW active_ledger AS
  SELECT e.*,coalesce(d.version,0) AS version,coalesce(d.category,e.category) AS effective_category,
    coalesce(d.status,e.status) AS effective_status
  FROM active_projection p JOIN ledger_entry e USING(owner_hash,digest)
  LEFT JOIN ledger_decision d ON d.owner_hash=e.owner_hash AND d.snapshot=e.digest AND d.row_id=e.row_id
    AND d.version=(SELECT max(version) FROM ledger_decision h
      WHERE h.owner_hash=e.owner_hash AND h.snapshot=e.digest AND h.row_id=e.row_id);
--> statement-breakpoint
-- Preserve manual links as assertions. A separate proof binds BOTH the exact
-- link tuple and the exact normalized row. Migration never manufactures proof.
CREATE UNIQUE INDEX evidence_link_tuple ON evidence_links(owner_hash,snapshot,image_hash,row_id);
--> statement-breakpoint
CREATE TABLE evidence_proof (
  owner_hash TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  image_hash TEXT NOT NULL,
  row_id TEXT NOT NULL,
  PRIMARY KEY(owner_hash,snapshot,image_hash),
  FOREIGN KEY(owner_hash,snapshot,image_hash,row_id) REFERENCES evidence_links(owner_hash,snapshot,image_hash,row_id),
  FOREIGN KEY(owner_hash,snapshot,row_id) REFERENCES ledger_entry(owner_hash,digest,row_id)
) STRICT;
--> statement-breakpoint
CREATE TRIGGER proof_no_replace BEFORE INSERT ON evidence_proof
WHEN EXISTS (SELECT 1 FROM evidence_proof WHERE owner_hash=NEW.owner_hash
  AND snapshot=NEW.snapshot AND image_hash=NEW.image_hash) BEGIN
  SELECT RAISE(ABORT,'Proofs are append only');
END;
--> statement-breakpoint
CREATE TRIGGER revision_proof AFTER INSERT ON evidence_proof BEGIN
  UPDATE owner_revision SET revision=revision+1 WHERE owner_hash=NEW.owner_hash;
END;
--> statement-breakpoint
CREATE TRIGGER proof_no_update BEFORE UPDATE ON evidence_proof BEGIN
  SELECT RAISE(ABORT,'Proofs are append only');
END;
--> statement-breakpoint
CREATE TRIGGER proof_no_delete BEFORE DELETE ON evidence_proof BEGIN
  SELECT RAISE(ABORT,'Proofs are append only');
END;
