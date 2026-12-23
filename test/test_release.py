import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import subprocess

from tools.release import reconcile
from tools.kz_adapter import Rejected


def fixture():
    date='2026-01-02'
    return dict(broker='IBKR', date=date, currency='SGD', attested=True, current=True,
        reconciled=True, point_date=date, nav_date=date, point_currency='SGD',
        nav_currency='SGD', point='8.750', nav='8.75', stock='6.5', nav_cash='2.25',
        options='0', dividend='0', interest='0', other='0',
        aliases={'a':'S001','b':'S002'},
        holdings={'a':dict(date=date,currency='SGD',quantity='1',replayed='1.0',value='1.1'),
                  'b':dict(date=date,currency='USD',quantity='2',replayed='2',value='4')},
        observations={'a':[(date,'SGD','1','1.1')], 'b':[(date,'USD','2','4')]},
        cash={'SGD':[(date,'0.9','0.9')], 'USD':[(date,'0.8','1')]},
        settled={'SGD':'0.9','USD':'0.80'},rates={'USD':{date:{'1.35'}}})


class TestRelease(unittest.TestCase):
    def test_exact_projection_and_offline_recovery(self):
        positions, totals = reconcile([fixture()], '2026-01-03')
        self.assertEqual(totals[0]['groups'][1]['settled'],'0.8')
        self.assertEqual(totals[0]['groups'][1]['trade'],'1')
        packet=json.loads(subprocess.check_output(['node','--input-type=module','-e',
            'import {mixedPacket} from "./test/synthetic-packet.mjs";console.log(JSON.stringify(mixedPacket()))']))
        packet.update(positions=positions,positionTotals=totals)
        for row in packet['rows']:
            row['sourceKey']=row.pop('id')
        with TemporaryDirectory() as directory:
            key=str(Path(directory,'key'))
            prefix=str(Path(directory,'version'))
            cli=['node','tools/prepare-snapshot.mjs']
            subprocess.run(cli+['init',key],check=True)
            report=subprocess.check_output(cli+['seal',key,prefix],input=json.dumps(packet).encode())
            self.assertEqual(json.loads(report)['schema'],3)
            self.assertEqual(report,subprocess.check_output(cli+['verify',key,prefix+'.afbackup']))
            self.assertEqual(report,subprocess.check_output(cli+['restore',key,prefix+'.afbackup',prefix],input=report))
            self.assertEqual(json.loads(Path(prefix+'.afjson').read_text())['positionTotals'],totals)

    def test_rate_shape_and_source_scale(self):
        r=fixture()
        r['holdings']['a']['value']='1.10000'
        self.assertEqual(reconcile([r],r['date'])[0][0]['value'],'1.1')
        r['rates']['SGD']={r['date']:{'2'}}
        with self.assertRaises(Rejected):
            reconcile([r],r['date'])
        r.update(stock='5.1',nav_cash='1.9',nav='7',point='7',rates={'USD':{r['date']:'11'}})
        with self.assertRaises(Rejected):
            reconcile([r],r['date'])
        with self.assertRaises(Rejected):
            reconcile(iter(()),r['date'])

    def test_fail_closed(self):
        for key,value in [('attested',False),('current',False),('reconciled',False),
          ('nav_date','2026-01-01'),('point_date','2026-01-01'),('point','8.751'),
          ('options','1'),('dividend','1'),('other','1'),('interest','1'),('stock','6.500000000001'),
          ('aliases',{'a':'S001','b':'S001'}),('rates',{'USD':{'2026-01-01':{'1.35'}}}),
          ('rates',{'USD':{'2026-01-02':{'1.35','1.36'}}}),('settled',{}),
          ('rates',{'USD':{'2026-01-02':{'1.3500000000001'}}})]:
            with self.subTest(field=key), self.assertRaises(Rejected):
                reconcile([{**fixture(),key:value}], '2026-01-03')
        for mutate in [lambda r:r['holdings']['a'].update(replayed='2'),
                       lambda r:r['observations'].pop('a'),
                       lambda r:r['cash'].update(USD=[(r['date'],'0.8','0.8')]),
                       lambda r:r['cash'].update(USD=[('2026-01-01','0.8','1')]),
                       lambda r:r['settled'].update(USD='1'),
                       lambda r:r.update(nav_cash='2.26',stock='6.49'),
                       lambda r:r['observations']['a'].append((r['date'],'SGD','1','1.11'))]:
            r=deepcopy(fixture())
            mutate(r)
            with self.assertRaises(Rejected):
                reconcile([r],'2026-01-03')
        with self.assertRaises(Rejected):
            reconcile([fixture(),fixture()],'2026-01-03')


class TestPublishedDifference(unittest.TestCase):
    def check(self, change='', authenticated=True, trading='1.001'):
        import sqlite3
        class ReadView(sqlite3.Connection):
            pass
        db=sqlite3.connect(':memory:',factory=ReadView)
        self.addCleanup(db.close)
        db.executescript("""
        CREATE TABLE brokerage_accounts(id,broker,base_currency,is_active);
        INSERT INTO brokerage_accounts VALUES('a','ibkr','SGD',1);
        CREATE TABLE investment_active_ledger_revisions(brokerage_account_id,ledger_revision_id);
        INSERT INTO investment_active_ledger_revisions VALUES('a','r');
        CREATE TABLE investment_ledger_revisions(id,state,brokerage_account_id,through_date,batch_id);
        INSERT INTO investment_ledger_revisions VALUES('r','finalized','a','2026-01-02','b');
        CREATE TABLE investment_batch_sources(batch_id,source_file_id);
        INSERT INTO investment_batch_sources VALUES('b','f');
        CREATE TABLE cash_balance_snapshots(source_file_id,brokerage_account_id,period_to_date,currency,ending_settled_cash,ending_trade_cash);
        INSERT INTO cash_balance_snapshots VALUES('f','a','2026-01-02','SGD','0.9','0.9'),('f','a','2026-01-02','USD','0.8','1.001');
        CREATE TABLE investment_fx_rates(source_file_id,brokerage_account_id,report_date,from_currency,to_currency,rate);
        INSERT INTO investment_fx_rates VALUES('f','a','2026-01-02','USD','SGD','1.35');
        CREATE TABLE nav_snapshots(source_file_id,brokerage_account_id,report_date,base_currency,stock_value,cash,total_nav);
        INSERT INTO nav_snapshots VALUES('f','a','2026-01-02','SGD','6.5','2.25','8.75');
        CREATE TABLE investment_revision_reconciliations(ledger_revision_id,as_of_date,reconciliation_type,state,
         expected_value,actual_value,delta_value,tolerance_kind,tolerance_value,tolerance_scale);
        INSERT INTO investment_revision_reconciliations VALUES('r','2026-01-02','nav_reconciliation','passed',
         '8.75','8.75135','0.00135','source_precision','0.01',2);
        """+change)
        db._authenticated_revisions=frozenset(['r'] if authenticated else [])
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        r=fixture()
        r['revision']='r'
        r['cash']['USD']=[(r['date'],'0.8',trading)]
        return reconcile([r],r['date'],publication_db=db)

    def test_only_attested_bounded_evidence(self):
        positions, totals=self.check()
        t=totals[0]
        self.assertEqual(t['nav'],'8.75')
        self.assertEqual(t['reconciliation'],dict(scale=2,calculated='8.75135',difference='0.00135'))
        packet=json.loads(subprocess.check_output(['node','--input-type=module','-e',
            'import {roundedPacket} from "./test/synthetic-packet.mjs";console.log(JSON.stringify(roundedPacket()))']))
        packet.update(positions=positions,positionTotals=totals)
        for row in packet['rows']:
            row['sourceKey']=row.pop('id')
        with TemporaryDirectory() as directory:
            key=str(Path(directory,'key'))
            prefix=str(Path(directory,'verified'))
            cli=['node','tools/prepare-snapshot.mjs']
            subprocess.run(cli+['init',key],check=True)
            report=subprocess.check_output(cli+['seal',key,prefix],input=json.dumps(packet).encode())
            self.assertEqual(json.loads(report)['schema'],4)
            self.assertEqual(report,subprocess.check_output(cli+['restore',key,prefix+'.afbackup',prefix],input=report))
            self.assertEqual(json.loads(Path(prefix+'.afjson').read_text())['positionTotals'],totals)

    def test_fail_closed(self):
        update='UPDATE investment_revision_reconciliations SET '
        for change in ["UPDATE cash_balance_snapshots SET ending_trade_cash='1'",
                       "UPDATE investment_fx_rates SET rate='1.3501'",
                       "UPDATE investment_fx_rates SET report_date='2026-01-01'",
                       "UPDATE brokerage_accounts SET broker='tiger'",
                       "UPDATE investment_ledger_revisions SET state='draft'",
                       "DELETE FROM investment_active_ledger_revisions",
                       "UPDATE nav_snapshots SET cash='2.251'",
                       "UPDATE nav_snapshots SET source_file_id='new'",
                       update+"as_of_date='2026-01-01'",update+"state='failed'",
                       update+"tolerance_kind='other'",update+"delta_value='-0.00135'",
                       update+"actual_value='8.751'",update+"tolerance_value='1'",
                       update+"tolerance_value='0.001',tolerance_scale=3"]:
            with self.subTest(change=change), self.assertRaises(Rejected):
                self.check(change)
        with self.assertRaises(Rejected):
            self.check(trading='1')
        with self.assertRaises(Rejected):
            self.check(authenticated=False)
        with self.assertRaises(Rejected):
            self.check("UPDATE cash_balance_snapshots SET ending_trade_cash='1.005' WHERE currency='USD';"+update+"actual_value='8.75675',delta_value='0.00675'",trading='1.005')
