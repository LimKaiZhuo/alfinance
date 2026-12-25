"""Synthetic controls only. In-memory PDF tests exercise actual text and layout readers."""
import copy
from importlib.util import find_spec
import io
import unittest
from controls import audit, read_verified
from statements import Check, parse


def cycle(name, start, end, opening, amount, account='test', **extra):
    row = dict(id='row-' + name, date=end, amount=amount, ref='test-ref', description='Example', signals=[])
    if not start:
        row.update(date=end[:8]+'01', purchase=end[:8]+'01')
    return dict(id=name, bank='DBS' if start else 'UOB', kind='deposit' if start else 'card',
                currency='SGD', account=account, start=start, end=end, opening=opening,
                closing=opening+amount, rows=[row], **extra)


class AuditTests(unittest.TestCase):
    def test_shared_document_holds_transitive_siblings_without_inventing_deltas(self):
        a = cycle('a', '2000-01-01', '2000-01-31', 900, 100, 'first', digest='a'*64)
        b = cycle('b', '2000-02-01', '2000-02-29', 990, 10, 'first', digest='b'*64)
        c = cycle('c', '2000-01-01', '2000-01-31', 50, 10, 'second', digest='a'*64)
        d = cycle('d', '2000-03-01', '2000-03-31', 60, 10, 'second', digest='c'*64)
        e = cycle('e', '2000-03-01', '2000-03-31', 0, 20, 'third', digest='c'*64)
        f = cycle('f', '2000-03-01', '2000-03-31', 0, 20, 'independent', digest='d'*64)
        result = audit([a,b,c,d,e,f])
        self.assertEqual(result, audit([f,e,d,c,b,a]))
        self.assertEqual(result['eligibleIds'], ['f'])
        self.assertEqual(result['quarantinedIds'], ['a','b','c','d','e'])
        self.assertEqual(result['counts']['directHoldPostings'], 2)
        self.assertEqual(result['counts']['linkedHoldPostings'], 3)
        self.assertEqual(result['counts']['discontinuities'], 1)
        self.assertEqual(result['counts']['gaps'], 1)
        self.assertEqual({a['account'] for a in result['accounts'] if a['linkedHold']},
                         {'second', 'third'})
        fixed = dict(b, opening=1000, closing=1010)
        self.assertFalse(audit([a,fixed,c,d,e,f])['quarantinedIds'])

    def test_discontinuity_holds_all_rows_and_reports_materiality(self):
        sections = [
            cycle('b', '2000-02-01', '2000-02-29', 950, 40),
            cycle('a', '2000-01-01', '2000-01-31', 1000, -60),
            cycle('c', '2000-03-01', '2000-03-31', 990, -120),
            cycle('d', '2000-03-01', '2000-03-31', 990, 10, 'other'),
        ]
        original = copy.deepcopy(sections)
        result = audit(sections)
        self.assertEqual(result['quarantinedIds'], ['a','b','c'])
        self.assertEqual(result['eligibleIds'], ['d'])
        self.assertEqual(result['counts']['quarantinedPostings'], 3)
        self.assertEqual(result['counts']['eligiblePostings'], 1)
        self.assertEqual(len(result['issues']), 1)
        issue = result['issues'][0]
        self.assertEqual((issue['previousEnd'], issue['start']), ('2000-01-31','2000-02-01'))
        self.assertEqual(issue['deltaMinor'], 10)
        self.assertFalse(issue['gap'])
        totals = next(s for s in result['accounts'] if s['quarantined'])
        self.assertEqual((totals['debitsMinor'], totals['creditsMinor'], totals['netMinor']), (180,40,-140))
        self.assertEqual(sections, original)
        self.assertEqual(audit(sections[::-1]), result)

    def test_gaps_cannot_hide_deltas(self):
        a = cycle('a', '2000-01-01', '2000-01-31', 900, 100)
        b = cycle('b', '2000-03-01', '2000-03-31', 1000, -40)
        result = audit([a,b])
        self.assertEqual(result['counts']['gaps'], 1)
        self.assertEqual(result['issues'][0]['deltaMinor'], 0)
        self.assertFalse(result['quarantinedIds'])
        result = audit([a,dict(b, opening=900, closing=860)])
        self.assertEqual(result['issues'][0]['deltaMinor'], -100)
        self.assertTrue(result['issues'][0]['gap'])
        self.assertEqual(result['counts']['discontinuities'], 1)
        self.assertFalse(result['eligibleIds'])

    def test_overlap_and_invalid_sections(self):
        a = cycle('a', '2000-01-01', '2000-01-31', 900, 100)
        b = cycle('b', '2000-01-31', '2000-02-29', 1000, -40)
        self.assertEqual(audit([a,b])['quarantinedIds'], ['a','b'])
        for cases in [[], [a,a], [a,dict(b,closing=0)], [dict(a,opening=900.0)], [a,dict(b,currency='EUR')]]:
            with self.assertRaises(Check):
                audit(cases)

    def test_replacement_pair_stays_together(self):
        old = cycle('a', None, '2000-01-10', 0, -80, 'old', replacement=True)
        new = cycle('b', None, '2000-01-15', 0, -80, 'new')
        further = cycle('c', None, '2000-03-15', -80, -30, 'new')
        result = audit([old,new,further])
        self.assertEqual(result['replacements'], [dict(original='a',successor='b')])
        self.assertEqual(result['eligibleIds'], ['a','b','c'])
        self.assertEqual(result['counts']['suppressed'], 1)
        self.assertEqual(result['counts']['postings'], 2)
        self.assertEqual(result['counts']['gaps'], 1)
        issue = cycle('d', None, '1999-12-15', 0, -50, 'old')
        self.assertEqual(audit([old,new,issue])['quarantinedIds'], ['a','b','d'])
        for cases in [[old], [old,new,dict(new,id='x',account='other')]]:
            with self.assertRaises(Check):
                audit(cases)


def printed_pdf(side=371, second=470, control='10.00', extra=False):
    from reportlab.pdfgen.canvas import Canvas
    buf = io.BytesIO()
    doc = Canvas(buf)
    doc.setFont('Helvetica', 10)
    for i, line in enumerate(['DBS Consolidated Statement', 'Account Summary as at 31 Jan 2000',
                              'Page 1 of 1', 'Test Account No. 000-00000-0']):
        doc.drawString(45,800-i*15,line)
    doc.drawString(45,725,'Date')
    doc.drawRightString(375,725,'Withdrawal')
    doc.drawRightString(475,725,'Deposit')
    doc.drawString(45,700,'Balance Brought Forward 100.00')
    doc.drawString(45,680,'10 Jan          Shop')
    doc.drawRightString(side,680,'10.00')
    doc.drawString(45,660,'11 Jan          Refund')
    doc.drawRightString(second,660,'10.00')
    doc.drawRightString(550,660,'100.00')
    doc.drawString(45,630,'Total Balance Carried Forward: '+control+' 10.00 100.00')
    if extra:
        doc.drawString(45,600,'12 Jan')
        doc.drawRightString(371,600,'11.00')
    doc.save()
    return buf.getvalue()


@unittest.skipUnless(all(find_spec(m) for m in ('pypdf','pdfplumber','reportlab')), 'PDF test dependencies')
class ColumnTests(unittest.TestCase):
    def test_geometry_resolves_ambiguous_text_without_changing_parse(self):
        from pypdf import PdfReader
        raw = printed_pdf()
        text = PdfReader(io.BytesIO(raw)).pages[0].extract_text()
        with self.assertRaisesRegex(Check, 'ambiguous directions'):
            parse(text,b'test')
        for doc, pair in [(raw,[-1000,1000]), (printed_pdf(470,371),[1000,-1000])]:
            result = read_verified(doc,b'test')
            self.assertEqual([r['amount'] for r in result[0]['rows']], pair)
            self.assertEqual(audit(result)['counts']['postings'], 2)
        with self.assertRaisesRegex(Check, 'ambiguous directions'):
            parse(text,b'test')

    def test_incomplete_or_conflicting_columns_fail_closed(self):
        for raw, reason in [
            (b'text', 'invalid PDF'),
            (printed_pdf(side=340), 'printed sequence mismatch'),
            (printed_pdf(second=440), 'missing printed movement'),
            (printed_pdf(second=371), 'running balance mismatch'),
            (printed_pdf(control='12.00'), 'printed debit/credit mismatch'),
            (printed_pdf(extra=True), 'unused printed movements'),
        ]:
            with self.assertRaisesRegex(Check, reason):
                read_verified(raw,b'test')


if __name__ == '__main__':
    unittest.main()
