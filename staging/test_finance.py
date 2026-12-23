import tempfile,unittest,subprocess,json
from datetime import date
from finance import *
from investments import snapshot,approve_main,portfolio,export
from store import connect,baseline

def doc(kind,identifier,total,**more):
    return dict(type=kind,id=identifier,date='2000-02-03',currency='SGD',total=total,confidence='supported',**more)

class FinanceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.db,self.key=connect(self.temp.name)
    def tearDown(self):
        self.db.close();self.temp.cleanup()
    def add(self,id,amount,desc='Sample Cafe',ref='',tags=None,kind='card'):
        s=dict(id=id,kind=kind,bank='DBS',account=id,currency='SGD',end='2000-02-29',start='2000-02-01',opening=0,closing=amount)
        put(self.db,'statement',s)
        d=dict(description=desc,ref=token(self.key,ref) if ref else '',signals=tags or [])
        self.db.execute('insert into postings values(?,?,?,?,?)',(id,id,'2000-02-03',amount,encode(d)))
    def test_tabby(self):
        with write(self.db):
            a=doc('tabby','a',12000,merchant='Sample Cafe',share=4000,paidBy='me')
            self.assertTrue(evidence(self.db,self.key,a))
            self.assertFalse(evidence(self.db,self.key,a))
            evidence(self.db,self.key,doc('settlement','s',2500,reference='ABCDEF',bill='a'))
            reconcile(self.db)
            self.assertEqual(len(overview(self.db)['unmatched']),2)
            self.add('charge',-12000);reconcile(self.db)
            self.assertEqual(overview(self.db)['rows'][0]['outstanding'],8000)
            self.add('credit',2500,ref='ABCDEF',kind='deposit',tags=['paynow'])
            reconcile(self.db);reconcile(self.db)
            rows=overview(self.db)['rows']
            self.assertEqual(sum(r['spend'] for r in rows),4000)
            self.assertEqual(sum(r['outstanding'] for r in rows),5500)
    def test_evidence(self):
        with write(self.db):
            self.add('x',-1200)
            items=[dict(category='Dining',amount=1200)]
            evidence(self.db,self.key,doc('receipt','one',1200,merchant='Sample Cafe',items=items))
            reconcile(self.db)
            self.assertEqual(overview(self.db)['rows'][0]['category'],'Dining')
            decide(self.db,'x',0,'categorise','Other')
            with self.assertRaises(Check):decide(self.db,'x',0,'expected')
            decide(self.db,'x',1,'undo')
            self.assertEqual(overview(self.db)['rows'][0]['category'],'Dining')
            self.add('y',-1200);reconcile(self.db)
            self.assertEqual(len(overview(self.db)['unmatched']),1)
            with self.assertRaises(Check):evidence(self.db,self.key,doc('invoice','bad',100,items=items))
            with self.assertRaises(Check):evidence(self.db,self.key,doc('alert','bad',100,command='anything'))
    def test_refund_and_repayment(self):
        with write(self.db):
            self.add('paid',-4000,ref='refundkey',tags=['tax'])
            self.add('refund',1000,ref='refundkey',tags=['tax'],kind='deposit')
            self.add('pay',-10000,tags=['payment'],kind='deposit')
            self.add('card',10000,tags=['payment'])
            reconcile(self.db)
            self.assertEqual(sum(r['spend'] for r in overview(self.db)['rows']),3000)
    def test_legacy(self):
        raw=subprocess.check_output(['node','--input-type=module','-e',"import {statementPacket} from './test/synthetic-packet.mjs';process.stdout.write(JSON.stringify(statementPacket()))"])
        import hashlib
        pin=hashlib.sha256(raw).hexdigest()
        self.assertTrue(baseline(self.db,raw,pin))
        self.assertFalse(baseline(self.db,raw,pin))
        self.assertEqual(len(overview(self.db)['rows']),2)
        self.assertEqual(len(portfolio(self.db)['brokers']),2)
        self.assertNotIn('rows',export(self.db))
        with self.assertRaises(Check):baseline(self.db,raw+b' ',pin)
    def test_target(self):
        x=dict(broker='Tiger',date=date.today().isoformat(),currency='SGD',positions=[
            dict(instrument='ONE',units='10',value='350'),dict(instrument='TWO',units='1',value='650')],
            cash='25',flowStart=date.today().isoformat(),nav='1025',openingCash='0',flows=[dict(kind='deposit',date=date.today().isoformat(),id='d',amount='25')])
        with write(self.db):
            snapshot(self.db,x)
            approve_main(self.db,dict(version='one',weights={'A':4000,'B':6000},mapping={'Tiger:ONE':'A','Tiger:TWO':'B'},cashPolicy='excluded',brokers=['Tiger']))
            self.assertEqual(portfolio(self.db)['allocation'][0]['held'],35)
            with self.assertRaises(Check):snapshot(self.db,dict(x,nav='0'))
    def test_conflicting_settlement(self):
        with write(self.db):
            self.add('c',2500,ref='ABCDEF',tags=['interest','refund'])
            evidence(self.db,self.key,doc('settlement','s',2500,reference='ABCDEF',bill='a'))
            reconcile(self.db)
            self.assertEqual(len(overview(self.db)['unmatched']),1)
            self.add('charge',-12000)
            evidence(self.db,self.key,doc('tabby','a',12000,merchant='Sample Cafe',share=4000,paidBy='me'))
            reconcile(self.db)
            self.assertEqual(sum(r['outstanding'] for r in overview(self.db)['rows']),8000)
    def test_unknown_transfer(self):
        with write(self.db):
            self.add('w',-7500,tags=['wallet'])
            decide(self.db,'w',0,'categorise','Unknown')
            self.assertIsNone(overview(self.db)['rows'][0]['spend'])
            decide(self.db,'w',1,'categorise','Dining')
            self.assertIsNone(overview(self.db)['rows'][0]['spend'])
    def test_new_exception(self):
        with write(self.db):
            self.add('p',-12000,ref='ABCDEF')
            evidence(self.db,self.key,doc('tabby','a',12000,merchant='Sample Cafe',share=4000,paidBy='me'))
            decide(self.db,'p',0,'expected')
            self.add('r',1000,ref='ABCDEF',tags=['refund'])
            self.db.execute("update sources set details=replace(details,'\"account\":\"r\"','\"account\":\"p\"') where id='r'")
            reconcile(self.db)
            self.assertIn('Recheck shared refund',next(r for r in overview(self.db)['rows'] if r['id']=='p')['flags'])
    def test_fee_credit(self):
        with write(self.db):
            self.add('f',-5500,ref='ABCDEF',tags=['interest'])
            self.add('c',5500,ref='ABCDEF',tags=['refund','interest'])
            evidence(self.db,self.key,doc('waiver','x',5500,reference='ABCDEF'))
            reconcile(self.db)
            self.assertTrue(next(r for r in overview(self.db)['rows'] if r['id']=='c')['flags'])
            self.db.execute("update sources set details=replace(details,'\"account\":\"c\"','\"account\":\"f\"') where id='c'")
            reconcile(self.db)
            self.assertEqual(sum(r['spend'] for r in overview(self.db)['rows']),0)
    def test_direction(self):
        day=date.today().isoformat()
        x=dict(broker='Tiger',date=day,currency='SGD',positions=[],cash='0',nav='0',openingCash='25',flows=[dict(kind='deposit',date=day,id='d',amount='-25')])
        with write(self.db):
            with self.assertRaises(Check):snapshot(self.db,x)
            x.update(flowStart=day)
            with self.assertRaises(Check):snapshot(self.db,x)
            x['flows'][0]['kind']='withdrawal'
            snapshot(self.db,x)
            self.assertEqual(export(self.db)['brokers'][0]['openingCash'],'25')
    def test_target_version(self):
        with write(self.db):
            a=dict(version='v1',weights={'A':10000},mapping={},cashPolicy='excluded',brokers=['Tiger'])
            approve_main(self.db,a);approve_main(self.db,dict(a,version='v2'))
            with self.assertRaises(Check):approve_main(self.db,dict(a,weights={'B':10000}))
    def test_owned_accounts_and_broker(self):
        with write(self.db):
            self.add('first',-500,ref='WIRE121',tags=['transfer'],kind='deposit')
            self.add('second',500,ref='WIRE121',tags=['paynow'],kind='deposit')
            self.add('third',-2200,ref='WIRE123',tags=['transfer'],kind='deposit')
            day='2000-02-03'
            x=dict(broker='IBKR',date=day,flowStart=day,currency='SGD',positions=[],cash='22',nav='22',openingCash='0',flows=[dict(kind='deposit',date=day,id='d',amount='22',reference='WIRE123')])
            snapshot(self.db,x,self.key)
            reconcile(self.db)
            self.assertEqual(sorted(r['category'] for r in overview(self.db)['rows']),['Broker transfer','Own transfer','Own transfer'])
            self.assertNotIn('WIRE',encode(export(self.db)))
            self.assertNotIn('match',encode(export(self.db)))
    def test_legacy_transfer(self):
        raw=subprocess.check_output(['node','--input-type=module','-e',"import {statementPacket} from './test/synthetic-packet.mjs';process.stdout.write(JSON.stringify(statementPacket()))"]).replace(b'"Other"',b'"Transfer"')
        import hashlib
        baseline(self.db,raw,hashlib.sha256(raw).hexdigest())
        self.assertTrue(any(r['category']=='Transfer' and not r['spend'] for r in overview(self.db)['rows']))
