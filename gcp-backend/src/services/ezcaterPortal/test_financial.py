import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile
from financial import (collect, identifier, money, order_key, reconcile, workbook_rows,
                       scrape_payment, check_modifiers, ORDER)

def sample_sheets():
    return {'Order Data': [{'Order Number': '# ABC-123', 'Caterer Total Due': '10.05', 'Food Total': '0'},
                           {'Order Number': 'Total', 'Caterer Total Due': '10.05'}],
            'Ad Spend Data': [{'Store Number': '6', 'Charge Type': 'Ad spend', 'Total': '-1.00'},
                              {'Store Number': 'Total', 'Charge Type': None, 'Total': '-1.00'}]}

def entries():
    return [{'id': '1', 'amountPaid': 10.05, 'order': {'id': '11', 'orderNumber': 'ABC123', 'uuid': 'uuid'}}]

class FinancialTest(unittest.TestCase):
    def test_identifiers_and_decimal_money(self):
        self.assertEqual(identifier(123), '123')
        self.assertEqual(order_key('# ABC-123'), 'ABC123')
        for invalid in ('../secret', '-1', '', 'https://evil.com', 'a1'):
            with self.assertRaises(RuntimeError): identifier(invalid)
        for invalid in (None, '', 'NaN', 'Infinity', '0.001'):
            with self.assertRaises(RuntimeError): money(invalid)
        self.assertEqual(str(money(10.05)), '10.05')

    def test_pagination_exhausts_all_pages(self):
        fetch = Mock(side_effect=[{'totalCount': 3, 'edges': [{'node': {'id': '1'}}, {'node': {'id': '2'}}]},
                                  {'totalCount': 3, 'edges': [{'node': {'id': '3'}}]}])
        self.assertEqual(len(collect(fetch)), 3)
        self.assertEqual([c.args[0] for c in fetch.call_args_list], [0, 2])

    def test_pagination_does_not_silently_skip(self):
        first = {'totalCount': 2, 'edges': [{'node': {'id': '1'}}]}
        for second in ({'totalCount': 2, 'edges': []}, first, {'totalCount': 3, 'edges': []}):
            with self.assertRaises(RuntimeError): collect(Mock(side_effect=[first, second]))

    def test_order_financials_match_and_summary_not_double_counted(self):
        rows = entries()
        result = reconcile({'amount': 9.05}, rows, sample_sheets())
        self.assertEqual(result['status'], 'matched')
        self.assertEqual(result['difference'], '0.00')
        self.assertEqual(result['advertisingTotal'], '-1.00')
        self.assertEqual(rows[0]['paymentFinancials']['Caterer Total Due'], '10.05')

    def test_mismatches_are_not_successful_reconciliation(self):
        self.assertEqual(reconcile({'amount': 9}, entries(), sample_sheets())['status'], 'needs_review')
        sheets = sample_sheets(); sheets['Order Data'][0]['Caterer Total Due'] = '10.04'
        self.assertEqual(reconcile({'amount': 9.05}, entries(), sheets)['status'], 'needs_review')

    def test_optional_advertising_sheet(self):
        sheets = sample_sheets(); del sheets['Ad Spend Data']
        self.assertEqual(reconcile({'amount': 10.05}, entries(), sheets)['status'], 'matched')
        self.assertEqual(reconcile({'amount': 9.05}, entries(), sheets)['status'], 'needs_review')
        del sheets['Order Data']
        with self.assertRaises(RuntimeError): reconcile({'amount': 10.05}, entries(), sheets)

    def test_unmatched_and_duplicate_orders_stop(self):
        for value in ('UNMATCHED', None):
            rows = entries(); rows[0]['order']['orderNumber'] = value
            with self.assertRaises(RuntimeError): reconcile({'amount': 9.05}, rows, sample_sheets())
        sheets = sample_sheets(); sheets['Order Data'].append(sheets['Order Data'][0])
        with self.assertRaises(RuntimeError): reconcile({'amount': 9.05}, entries(), sheets)
        with self.assertRaises(RuntimeError): reconcile({'amount': 9.05}, [], sample_sheets())

    def test_xlsx_columns_blanks_dates_and_empty_styled_cells(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w') as z:
            z.writestr('xl/workbook.xml', '''<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Order Data" r:id="r1"/><sheet name="Ad Spend Data" r:id="r2"/></sheets></workbook>''')
            z.writestr('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>')
            z.writestr('xl/worksheets/sheet1.xml', '''<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c r="A1" t="inlineStr"><is><t>Order Number</t></is></c><c r="B1" t="inlineStr"><is><t>Event Date</t></is></c><c r="C1" t="inlineStr"><is><t>Fee</t></is></c></row><row><c r="A2" t="inlineStr"><is><t>ABC-123</t></is></c><c r="B2"><v>2</v></c><c r="D2" s="5"/></row></sheetData></worksheet>''')
            z.writestr('xl/worksheets/sheet2.xml', '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>')
        result = workbook_rows(stream.getvalue())
        self.assertEqual(result['Order Data'], [{'Order Number': 'ABC-123', 'Event Date': '1900-01-01T00:00:00', 'Fee': None}])

    def test_query_excludes_auth_and_card_fields(self):
        for field in ('paymentMethod', 'CreditCard', 'intercomToken', 'webChatIdentityToken'):
            self.assertNotIn(field, ORDER)
        self.assertIn('foodLineItems', ORDER)
        self.assertIn('modifiers', ORDER)

    def test_deep_modifiers_stop_instead_of_truncation(self):
        check_modifiers({'catererCart': {'foodLineItems': [{'modifiers': []}]}})
        node = {'id': '0', 'modifiers': []}
        for _ in range(7): node = {'id': '1', 'modifiers': [node]}
        with self.assertRaises(RuntimeError):
            check_modifiers({'catererCart': {'foodLineItems': [{'modifiers': [node]}]}})

    def test_complete_snapshot_and_failure_manifest(self):
        order = {'id': '11', 'uuid': 'uuid', 'orderNumber': 'ABC123',
                 'caterer': {'id': '6'}, 'catererCart': {'foodLineItems': []}}
        header = {'id': '123', 'amount': 9.05, 'recipientId': '6',
                  'vendorPaymentItems': {'totalCount': 1, 'edges': [{'node': entries()[0]}]}}
        with tempfile.TemporaryDirectory() as temp:
            for fail in (False, True):
                portal = Mock(); portal.state = {'status': 'connected'}
                portal.download_report.return_value = (b'workbook', [])
                portal.graphql.side_effect = [
                    {'me': {'catererAccount': {'billing': {'vendorPayment': header}}}},
                    RuntimeError('Request failed') if fail else {'me': {'catererAccount': {'order': order}}}]
                with patch('financial.workbook_rows', return_value=sample_sheets()):
                    if fail:
                        with self.assertRaises(RuntimeError) as failure: scrape_payment(portal, '123', temp)
                        snapshot_id = failure.exception.snapshot_run_id
                        self.assertRegex(snapshot_id, r'^\d{8}T\d{6}Z-[a-f0-9]{8}$')
                        partial = Path(temp) / '123' / snapshot_id
                        self.assertEqual(json.loads((partial / 'manifest.json').read_text())['status'], 'incomplete')
                        self.assertEqual((partial / 'payment.xlsx').read_bytes(), b'workbook')
                    else:
                        result = scrape_payment(portal, '123', temp)
                        self.assertEqual(result['reconciliation']['status'], 'matched')
            manifests = [json.loads(p.read_text()) for p in Path(temp).glob('123/*/manifest.json')]
            self.assertEqual(sorted(m['status'] for m in manifests), ['complete', 'incomplete'])
            saved = [p for p in Path(temp).glob('123/*/orders.ndjson') if p.stat().st_size]
            record = json.loads(saved[0].read_text())
            self.assertEqual(record['paymentId'], '123')
            self.assertEqual(record['order']['uuid'], 'uuid')
            self.assertEqual(saved[0].stat().st_mode & 0o777, 0o600)

if __name__ == '__main__': unittest.main()
