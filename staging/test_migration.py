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
