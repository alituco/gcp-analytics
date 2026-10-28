"""Small synthetic fixtures for historical identity, billing and date policies."""
import copy
import csv
from pathlib import Path
import tempfile
import unittest

import mooyah_historical_purchases as historical


class HistoricalPurchasesTests(unittest.TestCase):
    def setUp(self):
        self.ingredients = {"1101": {"Item ID": "1101", "Name": "A1 Steak Sauce", "Unit Type": "fl oz"}}
        self.links = [{"ingredientSourceId": "1101", "supplier": "Sysco", "sku": "4296646",
                       "mappingStatus": "accepted", "sourceRefs": ["catalog.xlsx:row:2"]}]
        self.old = {"DC Name": "SYSCO - TEST", "DCPN": "4296646", "DC Product Desc": "SAUCE STEAK",
                    "Product Desc": "SAUCE STEAK ORIGINAL", "Manufacturer": "KRAFT HEINZ CO",
                    "MPN": "544000000100", "UPC": "10054400000013", "DC Product UPC": "10054400000013",
                    "DC Product MFC": "KRAFT HEINZ CO", "DC Product MPN": "544000000100",
                    "Pack Quantity": "2", "Pack Size": "1", "Pack UOM": "GL",
                    "DC Product Pck Qty": "2", "DC Product Pck Sz": "1 GAL", "DC Product UOM": "CS",
                    "_source_file": "old.csv", "_source_sheet": "CSV", "_source_row": 2}

    def row(self, number=10, stamp="2025-09-05", **changes):
        row = {**self.old, "Dc Name": "BEN E. KEITH - TEST", "DC Prod Desc": "A1 STEAK SAUCE",
               "DCPN": "00123", "Store": "141:MOOYAH.141", "CONCEPT": "MOOYAH",
               "Transaction Day": stamp + ":FRIDAY", "Total Cases": "1", "Total Purchases": "77.66",
               "Avg Price Per Case": "77.66", "_source_file": "historical.csv", "_source_row": number}
        row.pop("DC Name")
        row.pop("DC Product Desc")
        row.update(changes)
        return row

    def analyze(self, rows, *, old=None, links=None, ingredients=None):
        return historical.analyze_historical_rows(rows, links or self.links, ingredients or self.ingredients,
                                                 old or [self.old], source_file="historical.csv")

    def test_actual_supplier_sku_date_and_lineage_survive_conversion_alias(self):
        row = self.row()
        before = copy.deepcopy(row)
        result = self.analyze([row])
        rate = result["selectedRates"][0]
        self.assertEqual(row, before)
        self.assertEqual((rate["supplier"], rate["skus"]), ("Ben E. Keith", ["00123"]))
        self.assertEqual((rate["baseUnit"], rate["caseCapacity"], rate["unitCost"]), ("fl oz", "256", "0.303359375"))
        self.assertEqual(rate["sourceRow"]["DCPN"], "00123")
        self.assertEqual(rate["conversionChecks"][0]["conversionAliasSku"], "4296646")
        self.assertEqual(rate["sourceRefs"], ["historical.csv:CSV:10"])
        self.assertEqual(rate["date"], "2025-09-05")
        self.assertEqual(rate["operationsApproval"], "Pending")
        self.assertEqual(result["acceptedLinks"][0]["sku"], "00123")

    def test_source_match_lineage_is_not_rewritten_as_old_user_approval(self):
        links = copy.deepcopy(self.links)
        links[0]["mappingStatus"] = "source_match"
        result = self.analyze([self.row()], links=links)
        self.assertEqual(result["selectedRates"][0]["originalSyscoLinks"][0]["mappingStatus"], "source_match")
        self.assertEqual(result["acceptedLinks"][0]["operationsApproval"], "Pending")

    def test_latest_observation_and_same_date_quantity_weighting_no_annual_pool(self):
        rows = [self.row(10, "2025-01-01", **{"Total Cases": "10", "Total Purchases": "100", "Avg Price Per Case": "10"}),
                self.row(11, "2025-09-05", **{"Total Cases": "1", "Total Purchases": "70", "Avg Price Per Case": "70"}),
                self.row(12, "2025-09-05", **{"Total Cases": "3", "Total Purchases": "240", "Avg Price Per Case": "80"})]
        rate = self.analyze(list(reversed(rows)))["selectedRates"][0]
        self.assertEqual(rate["sourceRows"], [12, 11])
        self.assertEqual(rate["purchaseSpend"], "310")
        self.assertEqual(rate["purchasedPhysicalQuantity"], "1024")
        self.assertEqual(rate["unitCost"], "0.302734375")

    def test_latest_fractional_each_bad_price_and_pack_hold_instead_of_fallback(self):
        cases = [({"Total Cases": "0.5", "Total Purchases": "38.83"}, "fractional_case_basis"),
                 ({"DC Product UOM": "EA"}, "order_unit_not_case"),
                 ({"Avg Price Per Case": "5"}, "price_quantity_disagreement"),
                 ({"DC Product Pck Sz": "2 GAL"}, "changed_or_invalid_case_pack")]
        for changes, reason in cases:
            with self.subTest(reason=reason):
                result = self.analyze([self.row(10, "2025-01-01"), self.row(11, "2025-09-05", **changes)])
                self.assertEqual(result["selectedRates"], [])
                self.assertIn(reason, result["heldRates"][0]["reviewReasons"])

    def test_credits_zero_and_negative_spend_are_separate_from_positive_prices(self):
        for changes in [{"Total Cases": "-1", "Total Purchases": "-77.66"},
                        {"Total Cases": "0", "Total Purchases": "0"},
                        {"Total Cases": "1", "Total Purchases": "-5"}]:
            with self.subTest(changes=changes):
                result = self.analyze([self.row(10, "2025-01-01"), self.row(11, "2025-09-05", **changes)])
                self.assertEqual(result["selectedRates"][0]["date"], "2025-01-01")
                self.assertEqual(len(result["credits"]), 1)
        self.assertEqual(self.analyze([self.row(**{"Total Cases": "-1", "Total Purchases": "-77.66"})])["selectedRates"], [])

    def test_bad_or_changed_latest_upc_does_not_reuse_old_good_observation(self):
        for code in ["UNKNOWN", "99999999999997", "10054400000014", "123", "00000000000000", "10013000514917"]:
            with self.subTest(code=code):
                result = self.analyze([self.row(10, "2025-01-01"),
                    self.row(11, "2025-09-05", **{"UPC": code, "DC Product UPC": code})])
                self.assertEqual(result["selectedRates"], [])
                self.assertIn("missing_or_changed_upc", result["heldRates"][0]["reviewReasons"])
        result = self.analyze([self.row(10, "2025-01-01"),
                               self.row(11, "2025-09-05", UPC="10013000514917")])
        self.assertEqual(result["selectedRates"], [])
        self.assertIn("master_upc_conflict", result["heldRates"][0]["reviewReasons"])

    def test_fresh_frozen_and_raw_cooked_conflicts_are_held(self):
        for old_description, new_description in [("BEEF PATTY FROZEN", "BEEF PATTY RAW REFRIG"),
                                                  ("CHICKEN BREAST RAW", "CHICKEN BREAST COOKED")]:
            old = {**self.old, "Product Desc": old_description}
            new = self.row(**{"Product Desc": new_description})
            result = self.analyze([new], old=[old])
            self.assertEqual(result["selectedRates"], [])
            self.assertIn("contradictory_product_state", result["heldRates"][0]["reviewReasons"])
            self.assertEqual(result["acceptedLinks"], [])

    def test_missing_state_is_not_invented_as_opposite_state(self):
        old = {**self.old, "Product Desc": "A1 STEAK SAUCE FROZEN"}
        result = self.analyze([self.row()], old=[old])
        self.assertEqual(len(result["selectedRates"]), 1)

    def test_manufacturer_or_mpn_changes_and_description_contradiction_are_not_approved(self):
        for changes, reason in [({"Manufacturer": "OTHER COMPANY", "DC Product MFC": "OTHER COMPANY"}, "manufacturer_or_mpn_not_verified"),
                                ({"MPN": "544000000100B", "DC Product MPN": "544000000100B"}, "manufacturer_or_mpn_not_verified"),
                                ({"Product Desc": "UNRELATED DESSERT", "DC Prod Desc": "VANILLA CUSTARD"}, "description_not_verified")]:
            with self.subTest(changes=changes):
                result = self.analyze([self.row(**changes)])
                self.assertEqual(result["selectedRates"], [])
                self.assertIn(reason, result["heldRates"][0]["reviewReasons"])

    def test_distinct_ingredient_and_manufacturer_upc_ambiguity_is_not_approved(self):
        other = {**self.old, "DCPN": "2", "_source_row": 3}
        ingredients = {**self.ingredients, "1102": {"Item ID": "1102", "Name": "Other Sauce", "Unit Type": "fl oz"}}
        links = self.links + [{**self.links[0], "ingredientSourceId": "1102", "sku": "2"}]
        result = self.analyze([self.row()], old=[self.old, other], links=links, ingredients=ingredients)
        self.assertEqual(result["selectedRates"], [])
        self.assertTrue(all("ambiguous_historical_supplier_sku_mapping" in row["reviewReasons"] for row in result["heldRates"]))
        other = {**self.old, "MPN": "OTHER123", "DC Product MPN": "OTHER123", "_source_row": 3}
        result = self.analyze([self.row()], old=[self.old, other])
        self.assertEqual(result["selectedRates"], [])
        self.assertIn("ambiguous_upc_manufacturer_mapping", result["heldRates"][0]["reviewReasons"])

    def test_unknown_store_and_undated_positive_observation_are_not_priced(self):
        result = self.analyze([self.row(Store="CORPORATE OFFICE")])
        self.assertEqual(result["selectedRates"], [])
        self.assertEqual(result["audit"]["unresolvedStoreRows"], 1)
        result = self.analyze([self.row(10), self.row(11, stamp="bad-date")])
        self.assertEqual(result["selectedRates"], [])
        self.assertIn("undated_positive_observation", result["heldRates"][0]["reviewReasons"])
        result = self.analyze([self.row(11, stamp="bad-date")])
        self.assertEqual(result["selectedRates"], [])
        self.assertIn("undated_positive_observation", result["heldRates"][0]["reviewReasons"])

    def test_rates_are_backed_by_globally_consistent_accepted_product_links(self):
        bad_identity = {"Manufacturer": "UNKNOWN", "MPN": "NOT ASSIGNED",
                        "DC Product MFC": "UNKNOWN", "DC Product MPN": "NOT ASSIGNED"}
        result = self.analyze([self.row(10), self.row(11, Store="142:MOOYAH.142", **bad_identity)])
        self.assertEqual(result["acceptedLinks"], [])
        self.assertEqual(result["selectedRates"], [])
        self.assertTrue(any("supplier_product_has_unresolved_identity" in row["reviewReasons"]
                            for row in result["heldRates"]))
        result = self.analyze([self.row(10)])
        keys = {(link["ingredientSourceId"], link["supplier"], link["sku"]) for link in result["acceptedLinks"]}
        self.assertTrue(all((rate["ingredientId"], rate["supplier"], sku) in keys
                            for rate in result["selectedRates"] for sku in rate["skus"]))

    def test_nonfinite_numbers_and_outside_report_dates_never_create_prices(self):
        for changes in [{"Total Cases": "NaN"}, {"Total Purchases": "Infinity"},
                        {"Avg Price Per Case": "NaN"}]:
            with self.subTest(changes=changes):
                result = self.analyze([self.row(**changes)])
                self.assertEqual(result["selectedRates"], [])
        result = self.analyze([self.row(stamp="2026-01-01")])
        self.assertEqual(result["selectedRates"], [])

    def test_read_csv_preserves_actual_columns_source_rows_and_filters_brands(self):
        row = self.row()
        fields = [field for field in row if not field.startswith("_")]
        fields = ["Transaction Day"] + [field for field in fields if field != "Transaction Day"]
        with tempfile.TemporaryDirectory(dir="/tmp") as directory:
            path = Path(directory) / "purchase.csv"
            with path.open("w", newline="") as stream:
                stream.write("Product Analysis\n\n")
                writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
                writer.writeheader()
                writer.writerow(row)
                writer.writerow({**row, "CONCEPT": "OTHER"})
            records = list(historical.read_historical(path, "purchase.csv"))
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["_source_row"], 4)
        self.assertEqual(records[0]["DCPN"], "00123")
        self.assertNotIn("DC Name", records[0])


class ReviewedBeefIdentityTests(unittest.TestCase):
    def fixtures(self, *, shamrock=False):
        maker = "COLORADO PREMIUM FOODS" if shamrock else "PLYMOUTH BEEF"
        upc = "10885023813403" if shamrock else "00810081104203"
        mpn = "81340" if shamrock else "9038PKC-25-CB"
        sku = "7495229" if shamrock else "7495800"
        description = "BEEF PATTY PUCK 3.8 OZ" if shamrock else "BEEF PATTY 3.8 OZ"
        old = {"DC Name": "SYSCO - TEST", "DCPN": sku,
               "Product Desc": description, "DC Product Desc": description + " RAW REFRIG",
               "Manufacturer": maker, "MPN": mpn, "UPC": upc,
               "DC Product MFC": maker, "DC Product MPN": mpn, "DC Product UPC": upc,
               "DC Product Pck Qty": "128" if shamrock else "108",
               "DC Product Pck Sz": "3.8 OZ", "DC Product UOM": "CS",
               "_source_file": "old.csv", "_source_sheet": "CSV", "_source_row": 2}
        link = {"ingredientSourceId": "1008", "supplier": "Sysco", "sku": sku,
                "mappingStatus": "accepted", "sourceRefs": ["old.csv:CSV:2"]}
        row = {**old, "Dc Name": "SHAMROCK - EASTVALE" if shamrock else "BEN E. KEITH - DALLAS / FORT WORTH",
               "DCPN": "0035889" if shamrock else "205265",
               "DC Prod Desc": "BEEF, PTY 78/22 3.8Z PUCK RAW REFRIG" if shamrock else "BEEF PATTY 3.8 OZ MOOYAH",
               "MPN": "81340" if shamrock else "9038PKC25C",
               "DC Product MPN": "81340" if shamrock else "9038PKC25C",
               "DC Product UPC": "UNKNOWN" if shamrock else upc,
               "Store": "141:MOOYAH.141", "CONCEPT": "MOOYAH",
               "Transaction Day": "2025-10-01:WEDNESDAY", "Total Cases": "1",
               "Total Purchases": "100", "Avg Price Per Case": "100",
               "_source_file": "historical.csv", "_source_row": 10}
        row.pop("DC Name")
        row.pop("DC Product Desc")
        return row, {"row": old, "link": link}

    def analyze(self, rows, anchors):
        return historical.analyze_historical_rows(
            rows, [anchor["link"] for anchor in anchors],
            {"1008": {"Item ID": "1008", "Name": "BEEF - C.A.B Ground", "Unit Type": "oz"}},
            [anchor["row"] for anchor in anchors], source_file="historical.csv")

    def frozen_sibling(self, anchor):
        sibling = copy.deepcopy(anchor)
        sibling["row"].update({"DCPN": "7496868", "DC Product Desc": "BEEF PATTY 78/22 CAB PUCK FRZ",
                               "DC Product MPN": "7495229", "_source_row": 3})
        sibling["link"].update({"sku": "7496868", "sourceRefs": ["old.csv:CSV:3"]})
        return sibling

    def test_bek_review_accepts_only_known_mpn_variation_with_lineage(self):
        row, anchor = self.fixtures()
        before = copy.deepcopy((row, anchor))
        accepted, reasons, notes = historical._identity(row, [anchor])
        self.assertEqual(accepted, [anchor])
        self.assertEqual(reasons, [])
        review_id = "beef-1008-bek-205265-plymouth-upc-pack-v1"
        self.assertIn("reviewed_identity:" + review_id, notes)
        self.assertEqual((row, anchor), before)

        result = self.analyze([row], [anchor])
        self.assertEqual(len(result["selectedRates"]), 1)
        self.assertEqual(result["selectedRates"][0]["caseCapacity"], "410.4")
        accepted_link = result["acceptedLinks"][0]
        self.assertEqual((accepted_link["supplier"], accepted_link["sku"]), ("Ben E. Keith", "205265"))
        self.assertIn(str(historical.IDENTITY_REVIEWS_FILE) + "#" + review_id, accepted_link["sourceRefs"])
        self.assertEqual(accepted_link["operationsApproval"], "Pending")

    def test_bek_review_does_not_waive_changed_identity_pack_or_state(self):
        changes = [
            {"DCPN": "205266"},
            {"Dc Name": "GORDON FOOD SERVICE - TEST"},
            {"MPN": "9038PKC25C-OTHER", "DC Product MPN": "9038PKC25C-OTHER"},
            {"UPC": "10054400000013", "DC Product UPC": "10054400000013"},
            {"DC Product Pck Qty": "72"},
            {"DC Product Pck Sz": "4 OZ"},
            {"Manufacturer": "OTHER MEAT COMPANY", "DC Product MFC": "OTHER MEAT COMPANY"},
            {"Product Desc": "BEEF PATTY FROZEN", "DC Prod Desc": "BEEF PATTY FROZEN"},
            {"Product Desc": "BEEF PATTY COOKED", "DC Prod Desc": "BEEF PATTY COOKED"},
            {"Product Desc": "UNRELATED DESSERT", "DC Prod Desc": "VANILLA CUSTARD"},
        ]
        for change in changes:
            with self.subTest(change=change):
                row, anchor = self.fixtures()
                row.update(change)
                _, reasons, notes = historical._identity(row, [anchor])
                self.assertTrue(reasons)
                self.assertFalse(any(note.startswith("reviewed_identity:") for note in notes))
                result = self.analyze([row], [anchor])
                self.assertEqual(result["selectedRates"], [])
                self.assertEqual(result["acceptedLinks"], [])

    def test_bek_review_requires_exact_anchor_pair_and_identity(self):
        for change in [{"DCPN": "7495801"}, {"MPN": "UNREVIEWED"},
                       {"UPC": "10054400000013"}, {"Manufacturer": "OTHER MEAT COMPANY"},
                       {"DC Product Pck Qty": "72"}]:
            with self.subTest(change=change):
                row, anchor = self.fixtures()
                anchor["row"].update(change)
                if "DCPN" in change:
                    anchor["link"]["sku"] = change["DCPN"]
                accepted, review_ids = historical._reviewed_identity(
                    row, [anchor], {"manufacturer_or_mpn_not_verified"})
                self.assertEqual(accepted, [])
                self.assertEqual(review_ids, set())

    def test_shamrock_fresh_match_survives_frozen_sibling_in_either_order(self):
        row, fresh = self.fixtures(shamrock=True)
        frozen = self.frozen_sibling(fresh)
        review_id = "beef-1008-shamrock-0035889-fresh-colorado-v1"
        for anchors in [[fresh, frozen], [frozen, fresh]]:
            with self.subTest(first_anchor=anchors[0]["link"]["sku"]):
                accepted, reasons, notes = historical._identity(row, anchors)
                self.assertEqual(accepted, [fresh])
                self.assertEqual(reasons, [])
                self.assertIn("reviewed_identity:" + review_id, notes)
                result = self.analyze([row], anchors)
                rate = result["selectedRates"][0]
                self.assertEqual(rate["caseCapacity"], "486.4")
                self.assertEqual(rate["conversionChecks"][0]["conversionAliasSku"], "7495229")
                self.assertEqual([link["sku"] for link in rate["originalSyscoLinks"]], ["7495229"])

    def test_shamrock_frozen_only_anchor_remains_held(self):
        row, fresh = self.fixtures(shamrock=True)
        frozen = self.frozen_sibling(fresh)
        _, reasons, notes = historical._identity(row, [frozen])
        self.assertIn("contradictory_product_state", reasons)
        self.assertFalse(any(note.startswith("reviewed_identity:") for note in notes))
        result = self.analyze([row], [frozen])
        self.assertEqual(result["selectedRates"], [])
        self.assertEqual(result["acceptedLinks"], [])

    def test_reviews_do_not_waive_additional_ambiguity_or_billing_checks(self):
        row, anchor = self.fixtures()
        accepted, review_ids = historical._reviewed_identity(
            row, [anchor], {"manufacturer_or_mpn_not_verified", "ambiguous_upc_ingredient_mapping"})
        self.assertEqual((accepted, review_ids), ([], set()))
        for change in [{"DC Product UOM": "EA"}, {"Total Cases": "0.5", "Total Purchases": "50"},
                       {"Avg Price Per Case": "5"}]:
            with self.subTest(change=change):
                result = self.analyze([{**row, **change}], [anchor])
                self.assertEqual(result["selectedRates"], [])
                self.assertTrue(result["heldRates"])

    def test_reviewed_products_still_exclude_credit_and_zero_rows(self):
        for shamrock in [False, True]:
            row, anchor = self.fixtures(shamrock=shamrock)
            anchors = [anchor, self.frozen_sibling(anchor)] if shamrock else [anchor]
            for quantity, spend in [("-1", "-100"), ("-0.32", "-32"), ("0", "0")]:
                with self.subTest(shamrock=shamrock, quantity=quantity):
                    credit = {**row, "Total Cases": quantity, "Total Purchases": spend,
                              "Transaction Day": "2025-10-02:THURSDAY", "_source_row": 11}
                    result = self.analyze([row, credit], anchors)
                    self.assertEqual(result["selectedRates"][0]["date"], "2025-10-01")
                    self.assertEqual(result["selectedRates"][0]["purchaseSpend"], "100")
                    self.assertEqual(len(result["credits"]), 1)
                    self.assertEqual(self.analyze([credit], anchors)["selectedRates"], [])


if __name__ == "__main__":
    unittest.main()
