import tempfile,unittest,threading,http.client
from unittest.mock import patch
from app import *
from test_import import statement

class AppTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.db,self.key=connect(self.temp.name)
    def tearDown(self):
        self.db.close();self.temp.cleanup()
    def test_atomic(self):
        with patch('app.reconcile',side_effect=RuntimeError):
            with self.assertRaises(RuntimeError):run_import(self.db,self.key,[('file.txt',statement().encode())])
        self.assertFalse(state(self.db)['rows'])
    def test_duplicate(self):
        with self.assertRaises(Check):json_safe(b'[{"total":250,"total":750}]')
    def test_boundaries(self):
        with server(self.db,self.key) as srv:
            srv.timeout=3
            def request(host,origin,auth,path='/state'):
                result=[]
                def send():
                    h=http.client.HTTPConnection('127.0.0.1',srv.server_port,timeout=3)
                    h.request('POST',path,'{}',headers={'Host':host,'Origin':origin,'Authorization':auth,'Content-Type':'application/json'})
                    r=h.getresponse();r.read();result.append(r.status);h.close()
                t=threading.Thread(target=send);t.start();srv.handle_request();t.join()
                return result[0]
            host=srv.host;origin='http://'+host;auth=srv.auth.decode()
            self.assertEqual(request(host,origin,auth),200)
            self.assertEqual(request(host,origin,''),403)
            self.assertEqual(request(host,'https://example.invalid',auth),403)
            self.assertEqual(request('example.invalid',origin,auth),403)
            self.assertEqual(request(host,origin,auth,'/baseline'),422)
    def test_recap(self):
        packet=[dict(type='alert',id='event-1',bank='DBS',date='2000-02-04',currency='SGD',total=500,confidence='uncertain')]
        self.assertEqual(intake(self.db,self.key,packet)['evidence'],1)
        self.assertEqual(intake(self.db,self.key,packet)['evidence'],0)
        self.assertEqual(len(recap(self.db,'2000-02-04')['unmatched']),1)
        self.assertNotIn('event-1',encode(recap(self.db,'2000-02-04')))
        self.assertEqual(recap(self.db,'2000-02-03')['unmatched'],[])
    def test_partial_classification(self):
        from test_finance import FinanceTests,doc
        t=FinanceTests();t.db=self.db;t.key=self.key
        with write(self.db):t.add('a',-7500)
        items=[dict(category='Dining',amount=6750),dict(category='Unknown',amount=750)]
        intake(self.db,self.key,[doc('receipt','r',7500,merchant='Sample Cafe',items=items)])
        self.assertIn('Unclassified items',state(self.db)['rows'][0]['flags'])
    @unittest.skipUnless(__import__('importlib').util.find_spec('fitz'),'optional PDF generator')
    def test_pdf(self):
        import fitz
        with fitz.open() as doc:
            doc.new_page().insert_text((50,50),statement())
            payload=[base64.b64encode(doc.tobytes()).decode()]
        self.assertEqual(dispatch(self.db,self.key,'/statements',payload)['postings'],2)
        self.assertEqual(dispatch(self.db,self.key,'/statements',payload)['duplicate'],1)
