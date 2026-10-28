import copy
import unittest

from export_mooyah_avocado_assumption import REASON, build


class AvocadoAssumptionTest(unittest.TestCase):
    def setUp(self):
        self.catalog = [{"id": "avocado-id", "source_id": "1002",
                         "name": "Avocado Hass Ripe Fresh #2", "products": []}]
        self.rows = [{"CONCEPT": "MOOYAH", "DCPN": "201383",
                      "Dc Name": "GORDON FOOD SERVICE - PLANT CITY", "DC Product MPN": "14068",
                      "Product Desc": "AVOCADO HASS RIPE 60 CT", "DC Prod Desc": "AVOCADO HASS RIPE 60CT",
                      "Pack Quantity": "1", "Pack Size": "23.0", "Pack UOM": "LB",
                      "DC Product Pck Qty": "1", "DC Product Pck Sz": "23 LB",
                      "DC Product UOM": "CS", "DC Product UPC": "57503017302139",
                      "Transaction Day": "2025-07-01:TUESDAY", "Total Cases": "2",
                      "Total Purchases": "120", "Store": "210:MOOYAH 210", "source_row": 9}]

    def test_scoped_provisional_conversion_preserves_physical_case(self):
        link, audit = build(self.catalog, self.rows, "snapshot.json")
        self.assertEqual(link["pack"], "1 x 23 LB")
        self.assertEqual(link["costingPack"], "60 x 1 EA")
        self.assertEqual(link["matchKind"], "ingredient_equivalent")
        self.assertEqual(link["operationsApproval"], "Pending")
        self.assertEqual(link["conversionReason"], REASON)
        self.assertEqual(link["storeIds"], ["210"])
        self.assertEqual(audit["sourcePriceYear"], 2025)
        self.assertEqual(audit["positiveCaseRows"], 1)

    def test_cross_brand_target_rows_are_rejected_even_alongside_good_rows(self):
        other = copy.deepcopy(self.rows[0])
        other["CONCEPT"] = "RUSTY TACO"
        with self.assertRaises(ValueError):
            build(self.catalog, self.rows + [other], "snapshot.json")

    def test_changed_count_year_pack_or_upc_is_held(self):
        for field, value in [("Product Desc", "AVOCADO HASS RIPE 48-60 CT"),
                             ("DC Prod Desc", "AVOCADO HASS RIPE 48CT"),
                             ("Transaction Day", "2026-07-01:WEDNESDAY"),
                             ("DC Product Pck Sz", "25 LB"),
                             ("DC Product UPC", "12345678901234"),
                             ("DC Product MPN", "different"),
                             ("DC Product UOM", "EA")]:
            rows = copy.deepcopy(self.rows)
            rows[0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                build(self.catalog, rows, "snapshot.json")

    def test_credits_never_expand_store_scope(self):
        credit = copy.deepcopy(self.rows[0])
        credit.update({"Store": "999:OTHER STORE", "Total Purchases": "-60", "Total Cases": "-1"})
        link, audit = build(self.catalog, self.rows + [credit], "snapshot.json")
        self.assertEqual(link["storeIds"], ["210"])
        self.assertEqual(audit["matchingSourceRows"], 2)
        self.assertEqual(audit["positiveCaseRows"], 1)


if __name__ == "__main__":
    unittest.main()
