import unittest,tempfile
from store import *
from statements import resolve

def statement(opening='100.00',closing='80.00',rows=None):
    return f"""DBS Consolidated Statement
Account Summary as at 31 Mar 2000
Page 1 of 1
Example Savings Account Account No. 000-00000-0
Date Description Withdrawal (-) Deposit (+) Balance (SGD)
Balance Brought Forward {opening}
{rows or '10/03/2000 Shop 10.00 90.00'+chr(10)+'10/03/2000 Shop 10.00 80.00'}
Total Balance Carried Forward: 20.00 0.00 {closing}
"""

class ImportTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.db,self.key=connect(self.tmp.name)
    def tearDown(self):
        self.db.close();self.tmp.cleanup()
    def test_repeats_and_idempotency(self):
        s=parse(statement(),self.key)
        self.assertEqual(ingest(self.db,self.key,s)['postings'],2)
        self.assertEqual(ingest(self.db,self.key,s),{'duplicate':1})
        self.assertEqual(self.db.execute('select count(*) from postings').fetchone()[0],2)
    def test_ambiguous(self):
        with self.assertRaises(Check):resolve([(1,0),(1,0)],0)
    def test_invalid(self):
        for a,b in [('1 of 1','1 of 2'),('90.00','92.00'),('20.00','21.00'),('80.00','81.00')]:
            with self.assertRaises(Check):parse(statement().replace(a,b),self.key)
    def test_changed(self):
        ingest(self.db,self.key,parse(statement(),self.key))
        additional=parse(statement().replace('000-00000-0','000-00000-1'),self.key)
        with self.assertRaises(Check):ingest(self.db,self.key,additional+parse(statement().replace('Shop','ABC'),self.key))
        self.assertEqual(len(sources(self.db,'statement')),1)
    def test_replacement(self):
        base=parse(statement(),self.key)[0]
        for r in base['rows']:r['ref']='reference'
        a=dict(base,kind='card',replacement=True,end='2000-03-10')
        b=dict(base,kind='card',account='other',id='other')
        self.assertEqual(consolidate([a,b])[0],[b])
        for rest in [[],[b,dict(b,id='another')],[dict(b,rows=b['rows'][1:])]]:
            with self.assertRaises(Check):consolidate([a]+rest)

    def test_reject_double_coverage(self):
        base=parse(statement(),self.key)[0]
        for r in base['rows']:r['ref']='reference'
        a=dict(base,kind='card',replacement=True,end='2000-03-10')
        b=dict(base,kind='card',account='other',id='other')
        with self.assertRaises(Check):consolidate([a,dict(a,id='second'),b])
        self.assertEqual(consolidate([a],[b])[1],[(a,b)])
    def test_storage_boundaries(self):
        from statements import clean
        self.assertNotIn('Sample',clean('FROM: Sample Name'))
        self.assertNotIn('0000',clean('Market 0000-0000-0000-0000'))
        s=parse(statement(),self.key)
        with self.assertRaises(Check):ingest(self.db,b'z'*32,s)
        self.assertEqual(s[0]['id'],parse(statement().replace('000-00000-0','000000000'),self.key)[0]['id'])
        root=Path(self.tmp.name)
        (root/'.git').write_text('gitdir: /unused')
        with self.assertRaises(Check):connect(root)
    def test_missing_controls_and_cross_cycle(self):
        with self.assertRaises(Check):parse(statement().replace('20.00 0.00 ',''),self.key)
        with self.assertRaises(Check):parse(statement().replace('10/03/2000 Shop','10/03/2000\nShop'),self.key)
        a=parse(statement(),self.key)
        b=parse(statement().replace('31 Mar','30 Apr').replace('10/03','10/04'),self.key)
        self.assertTrue(ingest(self.db,self.key,a+b)['coverageWarnings'])
