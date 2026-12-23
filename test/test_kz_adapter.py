"""Run from the repo root with python3 -m unittest discover -s test -p test_kz_adapter.py."""
from contextlib import closing, redirect_stderr, redirect_stdout
from hashlib import sha256
from io import StringIO
import json
from pathlib import Path
import sqlite3
from subprocess import run
from tempfile import TemporaryDirectory
import unittest

from kz_fixtures import finance, investments
from tools.kz_adapter import (MAX_BYTES, Rejected, Controls, mapping_digest, finance_digest,
                              release_digest, project as export)


def controls_for(f,i):
    return Controls("test-cut","2026-03-31",mapping_digest(f,i),release_digest(i),finance_digest(f))


# Independently generated, untouched reference projection for negative tests.
with closing(finance()) as control_f, closing(investments()) as control_i:
    BASELINE = controls_for(control_f,control_i)


def project(f,i):
    return export(f,i,BASELINE)


class AdapterTest(unittest.TestCase):
    def pair(self):
        f, i = finance(), investments()
        self.addCleanup(f.close)
        self.addCleanup(i.close)
        return f, i

    def rejects(self, changes, store=0):
        for label, sql in changes.items():
            with self.subTest(reason=label):
                f,i = self.pair()
                (f,i)[store].executescript(sql)
                with self.assertRaises(Rejected):
                    project(f,i)

    def test_stable_lineage_and_independent_controls(self):
        f,i = self.pair()
        data = project(f,i)
        self.assertEqual(data,project(f,i))
        p = json.loads(data)
        self.assertEqual(p["accounts"], [dict(bank="UOB",alias="A01",currency="SGD",
            coverageStart="2026-01-01",coverageEnd="2026-02-28",
            opening=1000,closing=801,count=3,debits=200,credits=1,
            categories=[dict(category="C012",status="R01",count=2,net=-99),
                        dict(category="Unclassified",status="R02",count=1,net=-100)])])
        a,b,c = p["rows"]
        self.assertEqual((a["amount"],a["date"]),(b["amount"],b["date"]))
        self.assertEqual(a["sourceKey"],sha256(b'["first","identity-a"]').hexdigest())
        self.assertEqual(len({r["sourceKey"] for r in (a,b,c)}),3)
        self.assertEqual((b["category"],b["status"]),("Unclassified","R02"))
        self.assertEqual(p["positions"][0]["units"],"0.000000000001")
        self.assertEqual([t["date"] for t in p["positionTotals"]],["2026-03-02","2026-03-01"])
        self.assertEqual(p["positionTotals"][0]["nav"],"1.334567891234")
        self.assertEqual(f.execute("PRAGMA query_only").fetchone(),(1,))
        self.assertFalse(f.in_transaction or i.in_transaction)

    def test_independent_statement_and_decision_binding(self):
        for change in [
            """UPDATE fixture_canonical SET purpose_key=CASE WHEN cid=2 THEN 'accepted-local-node' END,
               status_key=CASE WHEN cid=2 THEN 'reviewed' ELSE 'pending' END,
               approved=(cid=2) WHERE cid<=2""",
            """UPDATE fixture_extracted SET expected_booking_day='2026-01-03' WHERE eid=1;
               UPDATE fixture_canonical SET booking_day='2026-01-03' WHERE cid=1""",
            """UPDATE fixture_statements SET opening=opening+1,closing=closing+1;
               UPDATE fixture_extracted SET running=running+1""",
            """UPDATE fixture_statements SET sid='replacement' WHERE sid='first';
               UPDATE fixture_canonical SET sid='replacement' WHERE sid='first';
               UPDATE fixture_extracted SET sid='replacement' WHERE sid='first'"""
        ]:
            f,i = self.pair()
            f.executescript(change)
            with self.assertRaisesRegex(Rejected,"finance-control"):
                project(f,i)

    def test_reject_invalid_source_and_continuity(self):
        self.rejects({
            "same-amount swap":"UPDATE fixture_lineage SET cid=3-cid WHERE cid<=2",
            "in-window date":"UPDATE fixture_canonical SET booking_day='2026-01-03' WHERE cid=1",
            "approval inconsistency":"UPDATE fixture_canonical SET status_key='pending' WHERE cid=1",
            "alias reassigned":"UPDATE fixture_accounts SET alias='A02'",
            "blank fingerprint":"UPDATE fixture_extracted SET fingerprint=' ' WHERE eid=1",
            "empty key":"UPDATE fixture_statements SET sid=NULL WHERE sid='first'",
            "bank provenance":"UPDATE fixture_statements SET provenance_verified=0",
            "parser":"UPDATE fixture_statements SET parser='unknown'",
            "card":"UPDATE fixture_statements SET product='card'",
            "currency":"UPDATE fixture_statements SET currency='USD'",
            "partial statement":"UPDATE fixture_statements SET complete=0",
            "stored failure":"UPDATE fixture_statements SET stored_ok=0",
            "delta":"UPDATE fixture_statements SET delta=1",
            "source count":"UPDATE fixture_statements SET row_count=0",
            "debits off by one":"UPDATE fixture_statements SET debits=debits+1",
            "closing off by one":"UPDATE fixture_statements SET closing=closing-1",
            "matched bogus controls":"UPDATE fixture_statements SET debits=debits+1,credits=credits+1",
            "bad adjacency":"""UPDATE fixture_statements SET opening=opening+1,closing=closing+1 WHERE sid='second';
                               UPDATE fixture_extracted SET running=running+1 WHERE sid='second'""",
            "gap":"UPDATE fixture_statements SET end_day='2026-01-30' WHERE sid='first'",
            "overlap":"UPDATE fixture_statements SET start_day='2026-01-31' WHERE sid='second'",
            "period end missing":"UPDATE fixture_statements SET end_day='2026-02-27' WHERE sid='second'",
            "partial start":"UPDATE fixture_statements SET start_day='2026-01-02' WHERE sid='first'",
            "booking day":"UPDATE fixture_canonical SET booking_day='2026-03-01' WHERE cid=3",
            "bad date":"UPDATE fixture_canonical SET booking_day='2026-02-30' WHERE cid=3",
            "non-cent":"UPDATE fixture_extracted SET amount=-100.1 WHERE eid=1",
            "missing running":"UPDATE fixture_extracted SET running=NULL WHERE eid=1",
            "running off by one":"UPDATE fixture_extracted SET running=901 WHERE eid=1",
            "source changed":"UPDATE fixture_extracted SET amount=-99 WHERE eid=2",
            "duplicate source":"UPDATE fixture_extracted SET fingerprint='identity-a' WHERE eid=2",
            "unresolved":"UPDATE fixture_extracted SET resolved=0 WHERE eid=2",
            "out of order":"UPDATE fixture_extracted SET seq=99 WHERE eid=2",
            "split":"INSERT INTO fixture_lineage VALUES(1,2)",
            "merge":"UPDATE fixture_lineage SET cid=1 WHERE eid=2",
            "missing lineage":"DELETE FROM fixture_lineage WHERE eid=3",
            "unknown source":"INSERT INTO fixture_lineage VALUES(999,999)",
            "cross window":"UPDATE fixture_lineage SET cid=4-cid WHERE cid IN (1,3)",
            "promoted prediction":"UPDATE fixture_canonical SET purpose_key='accepted-local-node' WHERE approved=0",
            "new review state":"UPDATE fixture_canonical SET status_key='unknown'",
            "alias collision":"UPDATE fixture_statuses SET alias='R01'",
            "exposed identifier":"UPDATE fixture_accounts SET alias='sensitive-canary'",
            "unknown purpose":"DELETE FROM fixture_purposes",
            "unmatched cutoff":"UPDATE fixture_meta SET cut='other'",
            "missing schema":"DROP TABLE fixture_windows",
            "wrong profile":"UPDATE fixture_meta SET profile='other'"
        })

    def test_reject_incomplete_or_inexact_investments(self):
        self.rejects({
            "unbound release":"UPDATE fixture_releases SET local_key=NULL WHERE broker='Tiger'",
            "altered release":"UPDATE fixture_holdings SET reported='500',replayed='500'",
            "stale stamp":"UPDATE fixture_releases SET snapshot_day='2026-02-28'",
            "stale valuation":"UPDATE fixture_holdings SET valuation_day='2025-12-31'",
            "missing value":"UPDATE fixture_holdings SET market_value=NULL",
            "mismatched units":"UPDATE fixture_holdings SET reported='1'",
            "stale":"UPDATE fixture_holdings SET fresh=0",
            "incomplete coverage":"UPDATE fixture_releases SET complete=0",
            "missing holding":"DELETE FROM fixture_holdings",
            "unknown instrument":"DELETE FROM fixture_instruments",
            "unmapped holding":"UPDATE fixture_holdings SET local_key='other'",
            "duplicate instrument":"INSERT INTO fixture_holdings SELECT * FROM fixture_holdings",
            "duplicate broker":"UPDATE fixture_releases SET broker='Tiger'",
            "unverified Tiger":"UPDATE fixture_releases SET attested=0 WHERE broker='Tiger'",
            "not published":"UPDATE fixture_releases SET finalized=0",
            "superseded":"UPDATE fixture_releases SET active=0",
            "invalid schema":"UPDATE fixture_releases SET schema_ok=0",
            "missing release":"DELETE FROM fixture_releases WHERE broker='Tiger'",
            "wrong terminal NAV":"UPDATE fixture_releases SET terminal_nav=0",
            "cash day":"UPDATE fixture_releases SET cash_day='2026-01-01'",
            "missing cash":"UPDATE fixture_releases SET cash=NULL",
            "negative cash":"UPDATE fixture_releases SET cash='-1'",
            "accrual":"UPDATE fixture_releases SET accruals='0.000000000001'",
            "liability":"UPDATE fixture_releases SET liabilities='0.01'",
            "mismatched NAV":"UPDATE fixture_releases SET nav='2.000000000001' WHERE broker='Tiger'",
            "native currency":"UPDATE fixture_holdings SET currency='SGD'",
            "cash currency":"UPDATE fixture_releases SET cash_currency='USD'",
            "base currency":"UPDATE fixture_releases SET nav_currency='HKD'",
            "float":"UPDATE fixture_releases SET cash=0.10",
            "lost precision":"UPDATE fixture_holdings SET replayed='0.0000000000001'"
        },store=1)

    def test_file_database_refused_and_online_backup_includes_only_committed_wal(self):
        f,i = self.pair()
        with TemporaryDirectory(dir=".") as d:
            path = Path(d,"fictional.sqlite")
            with closing(sqlite3.connect(path)) as writer:
                f.backup(writer)
                self.assertEqual(writer.execute("PRAGMA journal_mode=WAL").fetchone()[0],"wal")
                writer.execute("PRAGMA wal_autocheckpoint=0")
                writer.execute("UPDATE fixture_statuses SET alias='R03' WHERE alias='R02'")
                writer.commit()
                self.assertGreater(Path(str(path)+"-wal").stat().st_size,0)
                with self.assertRaisesRegex(Rejected,"memory-only"):
                    project(writer,i)
                with closing(sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True)) as reader:
                    with self.assertRaisesRegex(Rejected,"memory-only"):
                        project(reader,i)
                    writer.execute("UPDATE fixture_statuses SET alias='R04' WHERE alias='R03'")
                    with closing(sqlite3.connect(":memory:")) as copy:
                        reader.backup(copy)
                        self.assertEqual(json.loads(export(copy,i,controls_for(copy,i)))["rows"][1]["status"],"R03")
                    writer.rollback()

    def test_do_not_commit_pending_work(self):
        f,i = self.pair()
        f.execute("UPDATE fixture_statuses SET alias='R04'")
        with self.assertRaisesRegex(Rejected,"connection"):
            project(f,i)
        self.assertTrue(f.in_transaction)
        f.rollback()

    def test_attach_and_incomplete_copy_are_refused(self):
        f,i = self.pair()
        f.execute("ATTACH DATABASE ':memory:' AS additional")
        with self.assertRaisesRegex(Rejected, "memory-only"):
            project(f,i)
        f,i = self.pair()
        f.executescript("DELETE FROM fixture_lineage WHERE eid=3; DELETE FROM fixture_extracted WHERE eid=3;"
                        "DELETE FROM fixture_canonical WHERE cid=3; DELETE FROM fixture_statements WHERE sid='second'")
        with self.assertRaisesRegex(Rejected, "partial-window"):
            project(f,i)

    def test_malformed_group_keys_and_attestation(self):
        f,i = self.pair()
        i.executescript("UPDATE fixture_holdings SET reported='12',replayed='12'")
        with self.assertRaisesRegex(Rejected,"release-control"):
            project(f,i)
        f,i = self.pair()
        f.executescript("UPDATE fixture_accounts SET alias='A11'")
        with self.assertRaisesRegex(Rejected,"mapping-control"):
            project(f,i)
        f,i = self.pair()
        f.executescript("UPDATE fixture_lineage SET cid=3-cid WHERE cid<=2")
        with self.assertRaisesRegex(Rejected,"source-link"):
            project(f,i)

    def test_published_scale_and_cut_types(self):
        f,i = self.pair()
        i.executescript("UPDATE fixture_holdings SET replayed='1',reported='1.000000000000'")
        result = export(f,i,controls_for(f,i))
        self.assertEqual(json.loads(result)["positions"][0]["units"],"1.000000000000")
        for cut in ("1","'   '","NULL"):
            f,i = self.pair()
            for db in (f,i):
                db.executescript("UPDATE fixture_meta SET cut="+cut)
            with self.assertRaisesRegex(Rejected,"fixture-profile"):
                project(f,i)

    def test_actual_size_cap(self):
        f,i = self.pair()
        f.executescript("""
          WITH RECURSIVE ids(n) AS (VALUES(4) UNION ALL SELECT n+1 FROM ids WHERE n<16003)
          INSERT INTO fixture_extracted SELECT n,'second',n-2,'extra-'||n,1,1,798+n,'2026-02-02',NULL FROM ids;
          INSERT INTO fixture_canonical SELECT eid,sid,'2026-02-02',1,NULL,0,'pending',fingerprint,NULL
             FROM fixture_extracted WHERE eid>=4;
          INSERT INTO fixture_lineage SELECT eid,eid FROM fixture_extracted WHERE eid>=4;
          UPDATE fixture_statements SET row_count=16001,credits=16001,closing=16801 WHERE sid='second';
        """)
        self.assertEqual(MAX_BYTES,2097152)
        with self.assertRaisesRegex(Rejected,"size-cap"):
            project(f,i)

    def test_synthetic_offline_pipe_and_private_diagnostics(self):
        f,i = self.pair()
        out,err=StringIO(),StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            data=project(f,i)
            bad,_=self.pair()
            bad.executescript("UPDATE fixture_accounts SET alias='sensitive-canary'")
            with self.assertRaises(Rejected) as failure:
                project(bad,i)
        self.assertEqual(out.getvalue()+err.getvalue(),"")
        self.assertNotIn("sensitive-canary",str(failure.exception))
        with TemporaryDirectory(dir=".") as d:
            root=Path(d)
            script=["node","tools/prepare-snapshot.mjs"]
            key=root/"key"
            run([*script,"init",key],capture_output=True,check=True)
            result=run([*script,"prepare",key,root/"backup",root/"packet"],input=data,
                       capture_output=True,check=True)
            verify=run([*script,"verify",key,root/"backup.afbackup"],capture_output=True,check=True)
            self.assertEqual(result.stdout,verify.stdout)
            self.assertEqual(set(json.loads(result.stdout)),{"schema","sha256","rows","positions","reconciled"})
            self.assertFalse(result.stderr or verify.stderr)
            payload=(root/"packet.afjson").read_bytes()
            self.assertNotIn(b"sourceKey",payload)
            self.assertEqual(json.loads(result.stdout)["sha256"],sha256(payload).hexdigest())
            for marker in ("sensitive-canary","discard-me","private-key","local-asset","identity-a",
                           "accepted-local-node","investment-one"):
                self.assertNotIn(marker.encode(),data+payload+result.stdout+result.stderr)
