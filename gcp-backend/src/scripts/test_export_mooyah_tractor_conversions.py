import copy
import unittest

from export_mooyah_tractor_conversions import RULES, SPECS, build


class TractorVerifiedVolumeTest(unittest.TestCase):
    def setUp(self):
        self.catalog, self.rows = [], []
        for index, rule in enumerate(RULES):
            ingredient = next((i for i in self.catalog if i["source_id"] == rule["ingredient"]), None)
            if ingredient is None:
                ingredient = {"source_id": rule["ingredient"], "products": []}
                self.catalog.append(ingredient)
            spec = SPECS[rule["ingredient"]]
            bek = rule["supplier"] == "Ben E. Keith"
            original = {"ingredientSourceId": rule["ingredient"], "supplier": rule["supplier"],
                        "sku": rule["sku"], "name": spec["name"], "pack": "12 x 32 OZ",
                        "mappingStatus": "accepted", "storeIds": ["141"],
                        "scope": "Previously reviewed product identity only",
                        "sourceRefs": ["prior.json#match"], "operationsApproval": "Pending",
                        "acceptedAt": "2026-10-16", "matchKind": "ingredient_equivalent"}
            ingredient["products"].append({
                "id": str(index), "name": spec["name"], "supplier": rule["supplier"],
                "sku": rule["sku"], "pack": "12 x 32 OZ", "status": "accepted",
                "source_data": {"links": [original], "importHistory": [{"old": "retained"}],
                                "sourceFiles": [{"filename": "prior.json", "sha256": "a" * 64}]},
            })
            self.rows.append({
                "CONCEPT": "MOOYAH", "Dc Name": "BEN E. KEITH - HOUSTON" if bek else "SHAMROCK - EASTVALE",
                "DCPN": rule["sku"], "Manufacturer": "TRACTOR BEVERAGE CO", "MPN": spec["mpn"],
                "UPC": spec["caseGtin"], "DC Product MFC": "TRACTOR BEVERAGES INC" if bek else "DOT FOODS",
                "DC Product MPN": spec["mpn"], "DC Product UPC": spec["caseGtin"] if bek else spec["unitUpc"],
                "DC Product Pck Qty": "12", "DC Product Pck Sz": "32 OZ", "DC Product UOM": "CS",
                "Transaction Day": "2025-07-01:TUESDAY", "Total Cases": "1", "Total Purchases": "160.00",
                "Store": "141:MOOYAH.141", "source_row": index + 9,
            })

    def test_only_four_explicit_links_and_physical_pack_and_provenance_preserved(self):
        before_catalog, before_rows = copy.deepcopy(self.catalog), copy.deepcopy(self.rows)
        links, audits = build(self.catalog, self.rows, "snapshot.json")
        self.assertEqual(4, len(links))
        self.assertEqual({"1054", "1055"}, {link["ingredientSourceId"] for link in links})
        self.assertTrue(all(link["costingPack"] == "12 x 32 FL OZ" for link in links))
        self.assertTrue(all(link["pack"] == "12 x 32 OZ" for link in links))
        self.assertTrue(all(link["mappingStatus"] == "accepted" for link in links))
        self.assertTrue(all(link["matchKind"] == "ingredient_equivalent" for link in links))
        self.assertTrue(all(link["storeIds"] == ["141"] for link in links))
        self.assertTrue(all("prior.json#match" in link["sourceRefs"] for link in links))
        self.assertTrue(all(link["acceptedAt"] == "2026-10-16" for link in links))
        self.assertTrue(all(audit["sourcePriceYear"] == 2025 for audit in audits))
        self.assertEqual(before_catalog, self.catalog)
        self.assertEqual(before_rows, self.rows)

    def test_foreign_brand_year_gtin_mpn_manufacturer_and_pack_rejected(self):
        for field, value in [
            ("CONCEPT", "DUNN BROTHERS"), ("Transaction Day", "2026-07-01:WEDNESDAY"),
            ("UPC", "10853600006555"), ("DC Product UPC", "853600006558"),
            ("MPN", "6555"), ("DC Product MPN", "6555"),
            ("Manufacturer", "OTHER COMPANY"), ("DC Product MFC", "OTHER COMPANY"),
            ("DC Product Pck Qty", "6"), ("DC Product Pck Sz", "64 OZ"),
            ("DC Product UOM", "EA"),
        ]:
            rows = copy.deepcopy(self.rows)
            rows[0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                build(self.catalog, rows, "snapshot.json")

    def test_explicit_case_vs_unit_upc_identity_does_not_zero_pad(self):
        _, audits = build(self.catalog, self.rows, "snapshot.json")
        self.assertEqual("860007779763", audits[1]["dcUpc"])
        self.assertNotEqual(audits[1]["caseGtin"], audits[1]["dcUpc"].zfill(14))
        wrong = copy.deepcopy(self.rows)
        wrong[1]["DC Product UPC"] = SPECS["1054"]["caseGtin"]
        with self.assertRaises(ValueError):
            build(self.catalog, wrong, "snapshot.json")

    def test_no_universal_unit_conversion_or_unrelated_product(self):
        self.catalog.append({"source_id": "1042", "products": [{
            "supplier": "Ben E. Keith", "sku": "185673", "pack": "12 x 32 OZ",
            "status": "accepted", "source_data": {"links": [{"keep": "unchanged"}]},
        }]})
        self.rows.append({"DCPN": "185673", "Dc Name": "BEN E. KEITH", "CONCEPT": "FOREIGN"})
        original = copy.deepcopy(self.catalog[-1])
        links, _ = build(self.catalog, self.rows, "snapshot.json")
        self.assertNotIn("1042", {link["ingredientSourceId"] for link in links})
        self.assertEqual(original, self.catalog[-1])

    def test_unaccepted_mapping_or_changed_store_scope_rejected(self):
        for field, value in [("status", "needs_review"), ("pack", "12 x 32 FL OZ")]:
            catalog = copy.deepcopy(self.catalog)
            catalog[0]["products"][0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                build(catalog, self.rows, "snapshot.json")
        self.catalog[0]["products"][0]["source_data"]["links"][0]["storeIds"] = ["141", "999"]
        with self.assertRaises(ValueError):
            build(self.catalog, self.rows, "snapshot.json")

    def test_nonpositive_purchases_cannot_establish_a_costing_conversion(self):
        for field, value in [("Total Cases", "0"), ("Total Purchases", "-160")]:
            rows = copy.deepcopy(self.rows)
            rows[0][field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                build(self.catalog, rows, "snapshot.json")


if __name__ == "__main__":
    unittest.main()
