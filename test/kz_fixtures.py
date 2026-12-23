"""Synthetic projection schema only. These names do not describe legacy tables."""
import sqlite3


def database(role, expected):
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE fixture_meta(profile,role,cut,as_of,expected_accounts)")
    db.execute("INSERT INTO fixture_meta VALUES('fictional-v1',?,'test-cut','2026-03-31',?)",
               (role, expected))
    return db


def finance():
    db = database("finance", 1)
    db.executescript("""
        CREATE TABLE fixture_accounts(local_key TEXT PRIMARY KEY,alias);
        CREATE TABLE fixture_windows(account_key TEXT PRIMARY KEY,first_day,last_day);
        CREATE TABLE fixture_purposes(local_key TEXT PRIMARY KEY,alias);
        CREATE TABLE fixture_statuses(local_key TEXT PRIMARY KEY,alias,allows_purpose);
        CREATE TABLE fixture_statements(
          sid TEXT PRIMARY KEY,account_key,parser,provenance_verified,product,currency,
          start_day,end_day,complete,opening,closing,row_count,credits,debits,stored_ok,delta);
        CREATE TABLE fixture_extracted(eid INTEGER PRIMARY KEY,sid,seq,fingerprint,resolved,
                                       amount,running,expected_booking_day,discarded_text);
        CREATE TABLE fixture_canonical(cid INTEGER PRIMARY KEY,sid,booking_day,amount,
                                       purpose_key,approved,status_key,source_fingerprint,discarded_prediction);
        CREATE TABLE fixture_lineage(eid INTEGER,cid INTEGER);
        CREATE INDEX by_extraction ON fixture_lineage(eid);
        CREATE INDEX by_canonical ON fixture_lineage(cid);
        CREATE INDEX by_statement ON fixture_canonical(sid);
        INSERT INTO fixture_accounts VALUES('private-key','A01');
        INSERT INTO fixture_windows VALUES('private-key','2026-01-01','2026-02-28');
        INSERT INTO fixture_purposes VALUES('accepted-local-node','C012');
        INSERT INTO fixture_statuses VALUES('reviewed','R01',1),('pending','R02',0);
        INSERT INTO fixture_statements VALUES
          ('first','private-key','uob-coordinate-v1.1',1,'deposit','SGD',
           '2026-01-01','2026-01-31',1,1000,800,2,0,200,1,0),
          ('second','private-key','uob-coordinate-v1.1',1,'deposit','SGD',
           '2026-02-01','2026-02-28',1,800,801,1,1,0,1,0);
        INSERT INTO fixture_extracted VALUES
          (1,'first',1,'identity-a',1,-100,900,'2026-01-02','sensitive-canary'),
          (2,'first',2,'identity-b',1,-100,800,'2026-01-02','sensitive-canary'),
          (3,'second',1,'identity-a',1,1,801,'2026-02-01','sensitive-canary');
        INSERT INTO fixture_canonical VALUES
          (1,'first','2026-01-02',-100,'accepted-local-node',1,'reviewed','identity-a',NULL),
          (2,'first','2026-01-02',-100,NULL,0,'pending','identity-b','discard-me'),
          (3,'second','2026-02-01',1,'accepted-local-node',1,'reviewed','identity-a',NULL);
        INSERT INTO fixture_lineage VALUES(1,1),(2,2),(3,3);
    """)
    return db


def investments():
    db = database("investments",2)
    db.executescript("""
        CREATE TABLE fixture_instruments(local_key TEXT PRIMARY KEY,alias);
        CREATE TABLE fixture_releases(
          local_key TEXT PRIMARY KEY,broker,schema_ok,active,finalized,attested,complete,terminal_nav,
          through_day,snapshot_day,nav_day,cash_day,currency,cash_currency,nav_currency,
          expected_holdings,holdings_value,cash,nav,liabilities,accruals);
        CREATE TABLE fixture_holdings(
          local_key,instrument_key,day,valuation_day,currency,replayed,reported,market_value,valued,fresh);
        INSERT INTO fixture_instruments VALUES('local-asset','S002');
        INSERT INTO fixture_releases VALUES
          ('investment-one','IBKR',1,1,1,1,1,1,'2026-03-02','2026-03-02','2026-03-02',
           '2026-03-02','USD','USD','USD',1,'1.234567891234','0.10','1.334567891234','0','0'),
          ('investment-two','Tiger',1,1,1,1,1,1,'2026-03-01','2026-03-01','2026-03-01',
           '2026-03-01','SGD','SGD','SGD',0,'0','2','2','0','0');
        INSERT INTO fixture_holdings VALUES
          ('investment-one','local-asset','2026-03-02','2026-03-02','USD',
           '0.000000000001','0.000000000001','1.234567891234',1,1);
    """)
    return db
