import copy
import json
import unittest
from decimal import Decimal

from export_mooyah_purchase_conversions import CONFIRMATIONS, ROOT, build, reviewed_rules


class ReviewedConversionsTest(unittest.TestCase):
    def setUp(self):
        self.config = json.loads((ROOT / CONFIRMATIONS).read_text())
        self.catalog, self.rows = [], []
        for n, rule in enumerate(reviewed_rules(self.config)):
            ingredient = next((r for r in self.catalog if r['source_id'] == rule['ingredient']), None)
            if ingredient is None:
                ingredient = {'source_id': rule['ingredient'], 'products': []}
                self.catalog.append(ingredient)
            ingredient['products'].append({'id': str(n), 'name': rule['sku'], 'supplier': rule['supplier'],
                                          'sku': rule['sku'], 'pack': rule['pack'], 'status': 'accepted',
                                          'source_data': {'links': [{}]}})
            qty, size = rule['pack'].split(' x ')
            prefix = {'Ben E. Keith': 'BEN E. KEITH', 'Gordon Food Service': 'GORDON FOOD SERVICE',
                      'Shamrock Foods': 'SHAMROCK'}[rule['supplier']]
            self.rows.append({'Dc Name': prefix, 'DCPN': rule['sku'], 'DC Product Pck Qty': qty,
                              'DC Product Pck Sz': size, 'DC Product UPC': rule['gtin'],
                              'Transaction Day': '2025-07-01:TUESDAY', 'DC Product UOM': 'CS',
                              'Total Cases': '1', 'Total Purchases': '50', 'Store': '141', 'source_row': n+9})

    def test_approved_units_preserve_original_pack_and_price_year(self):
        links, audit = build(self.catalog, self.rows, self.config, 'snapshot.json')
        self.assertEqual(len(links), 6)
        mix = links[0]
        ounces = Decimal(mix['costingPack'].split()[2])
        self.assertAlmostEqual(float(Decimal(50) / ounces * 8), 0.544666, places=6)
        self.assertEqual(mix['pack'], '2 x 2.5 GAL')
        self.assertIn('Assumption', mix['conversionReason'])
        self.assertEqual(links[3]['costingPack'], '1 x 250 OZ')
        self.assertEqual(links[4]['costingPack'], '40 x 1 EA')
        self.assertEqual(links[5]['costingPack'], '18 x 1 EA')
        self.assertTrue(all(r['sourcePriceYear'] == 2025 for r in audit))

    def test_other_identity_year_or_case_does_not_receive_conversion(self):
        for field, value in [('DC Product UPC', '12345678901234'),
                             ('Transaction Day', '2026-07-01:WEDNESDAY'),
                             ('DC Product Pck Qty', '1')]:
            rows = copy.deepcopy(self.rows)
            rows[0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                build(self.catalog, rows, self.config, 'snapshot.json')

    def test_needs_review_mapping_is_not_promoted(self):
        self.catalog[0]['products'][0]['status'] = 'needs_review'
        with self.assertRaises(ValueError):
            build(self.catalog, self.rows, self.config, 'snapshot.json')


if __name__ == '__main__':
    unittest.main()
