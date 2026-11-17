import sys
from pathlib import Path as ModulePath
sys.path.insert(0, str(ModulePath(__file__).resolve().parents[1] / "scraping"))

import io
import json
from decimal import Decimal
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile
from payment_scraper import (collect, identifier, money, order_key, reconcile, workbook_rows,
                       scrape_payment, check_modifiers, has_food_items, ORDER)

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

    def test_only_infinitesimal_json_float_noise_is_normalized_to_cents(self):
        for value, expected in ((1.759999999999998, '1.76'),
                                (-1.759999999999998, '-1.76'),
                                (0.1 + 0.2, '0.30'), (1.760000001, '1.76')):
            self.assertEqual(money(value), Decimal(expected))
        for value in (1.755, -1.755, 1.7600000011, float('nan'), float('inf'),
                      '1.759999999999998', Decimal('1.759999999999998')):
            with self.subTest(value=value), self.assertRaises(RuntimeError):
                money(value)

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

    def test_matching_float_noise_uses_exact_totals_without_rewriting_source_entry(self):
        rows = entries()
        rows[0]['amountPaid'] = 10.049999999999998
        result = reconcile({'amount': 9.05}, rows, sample_sheets())
        self.assertEqual(result['status'], 'matched')
        self.assertEqual(result['orderPayoutTotal'], '10.05')
        self.assertEqual(rows[0]['amountPaid'], 10.049999999999998)

    def test_settlement_mismatches_are_nonblocking_warnings(self):
        result = reconcile({'amount': 9}, entries(), sample_sheets())
        self.assertEqual(result['status'], 'matched')
        self.assertTrue(result['payoutWarnings'])
        sheets = sample_sheets(); sheets['Order Data'][0]['Caterer Total Due'] = '10.04'
        self.assertTrue(reconcile({'amount': 9.05}, entries(), sheets)['payoutWarnings'])

    def test_optional_advertising_sheet(self):
        sheets = sample_sheets(); del sheets['Ad Spend Data']
        self.assertEqual(reconcile({'amount': 10.05}, entries(), sheets)['status'], 'matched')
        self.assertTrue(reconcile({'amount': 9.05}, entries(), sheets)['payoutWarnings'])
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
        self.assertIn('orderItems', ORDER)
        self.assertIn('itemChoices(customerViewableOnly: false)', ORDER)

    def test_food_presence_accepts_native_items_but_not_fee_rows_or_malformed_items(self):
        for cart in ({'foodLineItems': [{'uuid': 'food-1'}], 'orderItems': []},
                     {'foodLineItems': [], 'orderItems': [{'id': 'classic-1'}]},
                     {'foodLineItems': None, 'orderItems': [{'id': 'classic-1'}]}):
            check_modifiers({'catererCart': cart})
            self.assertTrue(has_food_items({'catererCart': cart}))
        self.assertFalse(has_food_items({'catererCart': {
            'foodLineItems': [], 'orderItems': [],
            'lineItems': [{'id': 'fee-1', 'type': 'DELIVERY_FEE', 'amount': 10}]
        }}))
        for items in ({'id': 'not-a-list'}, [None], [{}], [{'id': ''}]):
            with self.subTest(items=items), self.assertRaises(RuntimeError):
                has_food_items({'catererCart': {'foodLineItems': [], 'orderItems': items}})

    def test_classic_items_and_choices_are_preserved_without_rewriting_legacy_food_items(self):
        classic_item = {
            'id': 'classic-1', 'name': 'Taco tray', 'quantity': 1, 'price': '10.00',
            'total': '10.00', 'menuItem': {'id': 'menu-1', 'description': 'Tray'},
            'orderItemOptions': [{'id': 'option-1', 'catererLabel': 'Protein',
                                  'orderItemChoices': [{'id': 'choice-1', 'name': 'Beans',
                                                        'effectiveQuantity': 1, 'price': '0.00',
                                                        'subQuantityPercentage': 100}]}],
        }
        for cart, expected_status in [
            ({'foodLineItems': [], 'orderItems': [classic_item]}, 'matched'),
            ({'foodLineItems': None, 'orderItems': [classic_item]}, 'matched'),
            ({'foodLineItems': [{'uuid': 'legacy-1', 'modifiers': []}], 'orderItems': []}, 'matched'),
            ({'foodLineItems': [], 'orderItems': [],
              'lineItems': [{'id': 'fee-1', 'type': 'DELIVERY_FEE', 'amount': 10}]}, 'needs_review'),
        ]:
            with self.subTest(status=expected_status, cart=cart), tempfile.TemporaryDirectory() as temp:
                sheets = sample_sheets(); sheets['Order Data'][0]['Food Total'] = '10.00'
                order = {'id': '11', 'uuid': 'uuid', 'orderNumber': 'ABC123',
                         'caterer': {'id': '6'}, 'catererCart': cart}
                header = {'id': '123', 'amount': 9.05, 'recipientId': '6',
                          'vendorPaymentItems': {'totalCount': 1, 'edges': [{'node': entries()[0]}]}}
                portal = Mock(); portal.state = {'status': 'connected', 'accountKey': 'rusty_taco',
                                                 'portalAccountId': '943610'}
                portal.download_report.return_value = (b'original workbook', [])
                portal.graphql.side_effect = [
                    {'me': {'catererAccount': {'billing': {'vendorPayment': header}}}},
                    {'me': {'catererAccount': {'order': order}}},
                ]
                with patch('payment_scraper.workbook_rows', return_value=sheets):
                    result = scrape_payment(portal, '123', temp)
                self.assertEqual(result['reconciliation']['status'], expected_status)
                folder = Path(temp) / '123' / result['runId']
                saved = json.loads((folder / 'orders.ndjson').read_text())
                self.assertEqual(saved['order']['catererCart'], cart)
                self.assertEqual((folder / 'payment.xlsx').read_bytes(), b'original workbook')
                warnings = result['reconciliation']['warnings']
                self.assertEqual(warnings, [] if expected_status == 'matched' else
                                 ['Paid food has no returned line items for payment item 1'])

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
                portal = Mock(); portal.state = {'status': 'connected', 'accountKey': 'dunn_brothers', 'portalAccountId': '456'}
                portal.download_report.return_value = (b'workbook', [])
                portal.graphql.side_effect = [
                    {'me': {'catererAccount': {'billing': {'vendorPayment': header}}}},
                    RuntimeError('Request failed') if fail else {'me': {'catererAccount': {'order': order}}}]
                with patch('payment_scraper.workbook_rows', return_value=sample_sheets()):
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

    def test_adjustment_mismatch_retains_all_orders_and_raw_noisy_amount_for_review(self):
        noisy_amount = 1.759999999999998
        references = [{'id': '11', 'uuid': 'uuid-11', 'orderNumber': 'Z4AJ7Z'},
                      {'id': '12', 'uuid': 'uuid-12', 'orderNumber': '57XZ52'}]
        items = [{'id': str(index + 1), 'amountPaid': amount, 'order': reference}
                 for index, (reference, amount) in enumerate(zip(references, (noisy_amount, 20.19)))]
        header = {'id': '16853001', 'amount': 21.95, 'recipientId': '6',
                  'vendorPaymentItems': {'totalCount': 2, 'edges': [{'node': item} for item in items]}}
        sheets = {'Order Data': [
            {'Order Number': 'Z4AJ7Z', 'Caterer Total Due': '21.95', 'Food Total': '0'},
            {'Order Number': '57XZ52', 'Caterer Total Due': '20.19', 'Food Total': '0'},
            {'Order Number': 'Total', 'Caterer Total Due': '42.14', 'Food Total': '0'}]}
        portal = Mock()
        portal.state = {'status': 'connected', 'accountKey': 'dunn_brothers', 'portalAccountId': '945312'}
        portal.download_report.return_value = (b'original adjustment workbook', [])
        portal.graphql.side_effect = [
            {'me': {'catererAccount': {'billing': {'vendorPayment': header}}}},
            *[{'me': {'catererAccount': {'order': {
                **reference, 'caterer': {'id': '6'}, 'catererCart': {'foodLineItems': []}
            }}}} for reference in references]]
        with tempfile.TemporaryDirectory() as temp, patch('payment_scraper.workbook_rows', return_value=sheets):
            result = scrape_payment(portal, '16853001', temp)
            self.assertEqual(result['reconciliation']['status'], 'matched')
            self.assertEqual(result['reconciliation']['orderPayoutTotal'], '21.95')
            self.assertEqual(result['reconciliation']['difference'], '0.00')
            self.assertEqual(result['reconciliation']['payoutWarnings'],
                             ['Workbook and payment amount differ for payment item 1'])
            folder = Path(temp) / '16853001' / result['runId']
            self.assertEqual({p.name for p in folder.iterdir()}, {
                'payment.json', 'payment.xlsx', 'workbook.json', 'orders.ndjson',
                'reconciliation.json', 'manifest.json'})
            manifest = json.loads((folder / 'manifest.json').read_text())
            self.assertEqual(manifest['status'], 'complete')
            self.assertEqual(manifest['reconciliationStatus'], 'matched')
            self.assertEqual(manifest['savedOrderCount'], 2)
            saved = [json.loads(line) for line in (folder / 'orders.ndjson').read_text().splitlines()]
            self.assertEqual([row['order']['orderNumber'] for row in saved], ['Z4AJ7Z', '57XZ52'])
            self.assertEqual(saved[0]['amountPaid'], noisy_amount)
            self.assertEqual(saved[0]['financials']['Caterer Total Due'], '21.95')
            self.assertEqual((folder / 'payment.xlsx').read_bytes(), b'original adjustment workbook')

if __name__ == '__main__': unittest.main()
