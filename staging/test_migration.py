from migration import *
import unittest,subprocess
from store import Check

class Restore(unittest.TestCase):
    def test_recover(self):
        with tempfile.TemporaryDirectory() as root:
            raw=subprocess.check_output(['node','--input-type=module','-e',"import {statementPacket} from './test/synthetic-packet.mjs';process.stdout.write(JSON.stringify(statementPacket()))"])
            pin=hashlib.sha256(raw).hexdigest()
            folder=Path(root)/'original'
            db,key=connect(folder)
            try:
                baseline(db,raw,pin)
                self.assertEqual(preflight(db,raw,pin,{})['positions'],4)
                other=raw.replace(b'"Other"',b'"Transfer"')
                self.assertFalse(preflight(db,raw,pin,{})['liveWrite'])
                with self.assertRaises(Check):preflight(db,other,hashlib.sha256(other).hexdigest(),{})
                with self.assertRaises(Check):preflight(db,raw,'a'*64,{})
                dest=Path(root)/'backup'
                self.assertEqual(backup(db,folder,dest)['sources'],2)
                with self.assertRaises(Check):backup(db,folder,dest)
            finally:db.close()
    def test_symlink_parent(self):
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'original'
            db,key=connect(folder)
            try:
                repo=Path(root)/'repo'
                (repo/'.git').mkdir(parents=True)
                (repo/'.git/HEAD').touch()
                (repo/'sub').mkdir();alias=Path(root)/'alias';alias.symlink_to(repo/'sub')
                with self.assertRaises(Check):backup(db,folder,alias/'copy')
                self.assertFalse((repo/'sub'/'copy').exists())
            finally:db.close()
    def test_replica(self):
        raw=subprocess.check_output(['node','--input-type=module','-e',"import {statementPacket} from './test/synthetic-packet.mjs';process.stdout.write(JSON.stringify(statementPacket()))"])
        pin=hashlib.sha256(raw).hexdigest()
        with tempfile.TemporaryDirectory() as folder:
            db,key=connect(folder)
            path=Path(folder)/'v10.private.sqlite'
            c=sqlite3.connect(path);path.chmod(0o600)
            for name in ('0001_personal.sql','0002_evidence.sql'):
                c.executescript((Path('drizzle')/name).read_text())
            owner='a'*64
            c.execute('insert into personal_imports values(?,?,?,null)',(owner,pin,'today'))
            c.execute('insert into personal_chunks values(?,?,0,?)',(owner,pin,raw.decode()))
            c.execute('insert into evidence_links values(?,?,?,?,?,?,?,?,?)',(owner,'b'*64,'dummy'*6,'2000-01-01','Receipt','png',pin,json.loads(raw)['rows'][0]['id'],'today'))
            c.commit();c.close()
            before=path.read_bytes()
            manifest=dict(owner=owner,digest=pin,aliases={})
            self.assertIsNone(replica_check(db,folder,manifest)['unchanged'])
            baseline(db,raw,pin)
            report=replica_check(db,folder,manifest)
            self.assertTrue(report['unchanged'])
            self.assertEqual(report['verifiedReferences'],1)
            with self.assertRaises(Check):replica_check(db,folder,dict(manifest,owner='f'*64))
            self.assertEqual(before,path.read_bytes())
            c=sqlite3.connect(path)
            c.execute('update evidence_links set row_id=?',('unknown',));c.commit();c.close()
            with self.assertRaises(Check):replica_check(db,folder,manifest)
            db.close()

class History(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.folder=Path(self.tmp.name)/'original'
        self.db,self.key=connect(self.folder)
        self.addCleanup(self.db.close)
        self.raw=subprocess.check_output(['node','--input-type=module','-e',"import {statementPacket} from './test/synthetic-packet.mjs';process.stdout.write(JSON.stringify(statementPacket()))"])
        self.pin=hashlib.sha256(self.raw).hexdigest()

    def test_comparison(self):
        from store import ingest
        def check(mapping):
            return preflight(self.db,self.raw,self.pin,mapping)
        row=dict(description='Synthetic',ref='',signals=[],date='2026-01-02',amount=-1,id='r')
        deposit=dict(id='s',account='k',bank='UOB',kind='deposit',currency='SGD',opening=999,
                     closing=998,start='2026-01-01',end='2026-01-03',rows=[row])
        card=dict(deposit,id='c',account='other',kind='card',rows=[dict(row,id='r2')])
        ingest(self.db,self.key,[deposit,card])
        with self.assertRaises(Check):check({'other':'A01'})
        with self.assertRaises(Check):check({'k':'A01','other':'A01'})
        result=check({'k':'A01'})
        self.assertEqual(result['unmappedAccounts'],1)
        comparison=result['depositComparison']
        self.assertEqual(comparison['separateCardAccounts'],1)
        self.assertEqual(comparison['unmappedDeposits'],0)
        self.assertEqual(comparison['holds'],['opening_mismatch','closing_mismatch','missing_in_statement'])
        self.assertIn('deposit_mapping_incomplete',check({})['depositComparison']['holds'])
        self.assertEqual(result['counts'],dict(overlap_candidates=1,missing_in_statement=1,
            unmapped=1,opening_mismatch=1,closing_mismatch=1))
        self.assertEqual(result['incompleteHistoryBounds'],0)
        self.assertEqual(check({})['counts']['history_uncovered'],2)
        with self.assertRaises(Check):baseline(self.db,self.raw,self.pin)

    def test_corrupted_baseline(self):
        baseline(self.db,self.raw,self.pin)
        with self.db:
            self.db.execute("update sources set details=replace(details,'Other','Fees') where kind='baseline'")
        with self.assertRaises(Check):baseline_data(self.db)
        with self.assertRaises(Check):baseline(self.db,self.raw,self.pin)
        with self.assertRaises(Check):backup(self.db,self.folder,self.folder.parent/'copy')
        self.assertFalse((self.folder.parent/'copy').exists())
        with self.assertRaises(Check):connect(self.folder)

    def test_anonymous_rows_and_recovery(self):
        from finance import match,overview,decide
        from store import write
        from investments import reports
        p=json.loads(self.raw)
        p['rows'][1]['amount']=-10
        a=p['accounts'][0];a.update(debits=11,closing=9);a['categories'][1]['net']=-10
        raw=json.dumps(p,separators=(',',':')).encode()
        pin=hashlib.sha256(raw).hexdigest()
        baseline(self.db,raw,pin)
        row=next(movements(self.db))
        self.assertFalse(match(dict(type='receipt',total=1,merchant='Imported Entry',confidence='supported',
                                    date=row['date'],currency='SGD'),row))
        before=overview(self.db)
        self.assertFalse(any(x['flags'] for x in before['rows']))
        dest=self.folder.parent/'copy'
        backup(self.db,self.folder,dest)
        with write(self.db):decide(self.db,row['id'],0,'flag')
        self.assertNotEqual(overview(self.db),before)
        restored,key=connect(dest)
        self.addCleanup(restored.close)
        self.assertEqual(key,self.key)
        self.assertTrue(preflight(restored,raw,pin,{})['unchanged'])
        self.assertEqual(before,overview(restored))
        self.assertEqual(reports(self.db),reports(restored))

    def test_matched_deposit_and_separate_card(self):
        from store import ingest
        rows=[dict(description='Synthetic',ref='',signals=[],date=x['date'],amount=x['amount'],id=str(i))
              for i,x in enumerate(json.loads(self.raw)['rows'])]
        deposit=dict(id='s',account='d',bank='UOB',kind='deposit',currency='SGD',opening=20,
                     closing=18,start='2026-01-01',end='2026-01-03',rows=rows)
        card=dict(deposit,id='c',account='other',kind='card',rows=[],closing=20)
        ingest(self.db,self.key,[deposit,card])
        summary=preflight(self.db,self.raw,self.pin,{'d':'A01'})
        self.assertEqual(summary['depositComparison']['holds'],[])
        self.assertEqual(summary['depositComparison']['separateCardAccounts'],1)
        self.assertIsNone(summary['unchanged'])
        self.assertFalse(summary['liveWrite'])
        self.assertEqual(summary['counts']['overlap_candidates'],2)
