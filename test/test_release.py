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
