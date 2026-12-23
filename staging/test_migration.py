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
