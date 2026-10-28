"""Snapshot fidelity checks; these tests never rebuild or alter source reviews."""
from decimal import Decimal
import copy
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from types import SimpleNamespace

import export_mooyah_recipe_costs as exporter


class SnapshotTests(unittest.TestCase):
    def dated_fixture(self, reasons=None, *, older=True, dates=True):
        raw = {"_source_file": "purchase.csv", "_source_row": 2, "DC Name": "SYSCO - TEST"}
        quote = {"source": "purchase.csv:CSV:2", "sku": "0377384", "description": "Real Mayo",
                 "order_uom": "CS", "case_quantity_in_ingredient_unit": "512", "case_conversion_basis": "physical_pack"}
        pricing = {"source_rows": [quote], "skus": ["0377384"]}
        if dates:
            pricing.update(price_report_start="2026-09-08", price_report_end="2026-09-14")
        component = {"item_type": "INGR", "item_id": "1074", "name": "Real Mayo", "pricing": pricing}
        cost = {"store": "113", "high": False, "older": older, "value": Decimal("0.091152"),
                "known": Decimal("0.091152"), "periods": "2026-09-08 to 2026-09-14", "productMismatch": False,
                "lines": [{"type": "INGR", "id": "1074", "value": Decimal("0.091152"),
                           "quantity": Decimal(1), "unit": "fl oz", "skus": ["0377384"]}]}
        payload = {"recipes": [{"type": "MENUITEM", "id": "245", "costs": [cost]}], "productReviews": []}
        source = {"Pricing Detail JSON": json.dumps([component]), "Flag IDs": "", "_reasons": reasons if reasons is not None else
                  ["earlier_price", "attached_flag:earlier_report_price_fallback", "not_latest_supplied_price:1074"]}
        worksheets = {("MENUITEM", "245", "113"): (2, source)}
        confidence = SimpleNamespace(source_data=lambda: {"purchases": [raw]}, dated_purchase_sources=lambda: {},
                                     rejection_reasons=lambda row: list(row["_reasons"]), normalized_name=lambda text: text.lower(),
                                     normalized_sku=lambda text: str(int(text)), STRONG_IDENTITY_EXCEPTIONS=set())
        return payload, worksheets, confidence

    def test_dated_price_changes_support_only_and_preserves_all_source_facts(self):
        payload, worksheets, confidence = self.dated_fixture()
        before = copy.deepcopy(payload["recipes"][0]["costs"][0])
        result = exporter.apply_dated_price_policy(payload, worksheets, {}, {}, {}, confidence)
        cost = payload["recipes"][0]["costs"][0]
        self.assertTrue(cost["high"])
        self.assertEqual(result["promotedLocationSnapshots"], 1)
        self.assertEqual(cost["datedPricePolicyReview"]["remainingChecks"], [])
        self.assertEqual({key: value for key, value in cost.items() if key not in {"high", "datedPricePolicyReview"}},
                         {key: value for key, value in before.items() if key != "high"})

    def test_age_gate_applies_even_when_legacy_older_boolean_is_false(self):
        payload, worksheets, confidence = self.dated_fixture(older=False)
        exporter.apply_dated_price_policy(payload, worksheets, {}, {}, {}, confidence)
        self.assertTrue(payload["recipes"][0]["costs"][0]["high"])

    def test_actual_scope_and_missing_rate_blockers_are_retained(self):
        for reason in ("attached_flag:drink_recipe_only_lists_cup", "attached_flag:combo_sold_meal_scope",
                       "blocked_or_missing_rate:1074", "attached_flag:beef_four_oz_patty_vs_recipe"):
            with self.subTest(reason=reason):
                payload, worksheets, confidence = self.dated_fixture(["earlier_price", reason])
                exporter.apply_dated_price_policy(payload, worksheets, {}, {}, {}, confidence)
                cost = payload["recipes"][0]["costs"][0]
                self.assertFalse(cost["high"])
                self.assertEqual(cost["datedPricePolicyReview"]["remainingChecks"], [reason])

    def test_missing_dates_are_not_misclassified_as_old_dates(self):
        payload, worksheets, confidence = self.dated_fixture(dates=False)
        exporter.apply_dated_price_policy(payload, worksheets, {}, {}, {}, confidence)
        cost = payload["recipes"][0]["costs"][0]
        self.assertFalse(cost["high"])
        self.assertEqual(cost["datedPricePolicyReview"]["remainingChecks"], ["not_latest_supplied_price:1074"])

    def test_missing_cost_never_becomes_zero_or_supported(self):
        payload, worksheets, confidence = self.dated_fixture()
        cost = payload["recipes"][0]["costs"][0]
        cost["value"] = cost["lines"][0]["value"] = None
        exporter.apply_dated_price_policy(payload, worksheets, {}, {}, {}, confidence)
        self.assertFalse(cost["high"])
        self.assertIsNone(cost["value"])

    def test_accepted_identity_can_follow_dates_but_not_a_changed_product_pack(self):
        for same_pack in (True, False):
            with self.subTest(same_pack=same_pack):
                payload, worksheets, confidence = self.dated_fixture([
                    "earlier_price", "weak_sku_identity:1074", "attached_flag:product_variant_vs_generic_ingredient"])
                target = payload["recipes"][0]["costs"][0]
                source = worksheets["MENUITEM", "245", "113"][1]
                component = json.loads(source["Pricing Detail JSON"])[0]
                component["pricing"]["source_rows"][0]["description"] = "Supplier Mayo"
                source["Pricing Detail JSON"] = json.dumps([component])
                source["Flag IDs"] = "variant-1"
                proof_source = copy.deepcopy(source)
                proof_source["_reasons"] = []
                proof_component = copy.deepcopy(component)
                proof_component["pricing"]["source_rows"][0]["source"] = "purchase.csv:CSV:3"
                proof_source["Pricing Detail JSON"] = json.dumps([proof_component])
                proof_cost = copy.deepcopy(target)
                proof_cost.update(store="117", high=True, acceptedProductEvidence=[{
                    "ingredientId": "1074", "sourceRows": ["purchase.csv:CSV:3"],
                    "acceptsIdentity": True, "clearedFlagIds": ["variant-1"]}])
                payload["recipes"][0]["costs"].append(proof_cost)
                worksheets["MENUITEM", "245", "117"] = (3, proof_source)
                rows = confidence.source_data()["purchases"]
                rows[0]["DC Product Pck Sz"] = "16 OZ" if same_pack else "32 OZ"
                rows.append({**rows[0], "_source_row": 3, "DC Product Pck Sz": "16 OZ"})
                confidence.source_data = lambda: {"purchases": rows}
                flags = {"variant-1": {"Flag": "product_variant_vs_generic_ingredient", "Entity Type": "INGR", "Item ID": "1074"}}
                exporter.apply_dated_price_policy(payload, worksheets, {}, {}, flags, confidence)
                self.assertEqual(target["high"], same_pack)
                self.assertEqual(target["value"], Decimal("0.091152"))
                self.assertEqual(target["lines"][0]["skus"], ["0377384"])

    def test_inferred_prep_portion_can_inherit_its_same_location_supported_batch(self):
        payload, worksheets, confidence = self.dated_fixture(["nested_prep_or_menu_allocation", "earlier_price"])
        parent = payload["recipes"][0]["costs"][0]
        parent["value"] = parent["known"] = Decimal("0.2")
        parent["lines"] = [{"type": "PREP", "id": "2047", "value": Decimal("0.2"), "quantity": 2,
                            "unit": "1/6 PAN", "skus": [], "inferredPortion": {"ruleId": "accepted-queso"}}]
        source = worksheets["MENUITEM", "245", "113"][1]
        source["Pricing Detail JSON"] = json.dumps([{"item_type": "PREP", "item_id": "2047", "pricing": {}}])
        child = {"store": "113", "high": True, "older": False, "value": Decimal(4), "lines": []}
        payload["recipes"].append({"type": "PREP", "id": "2047", "costs": [child]})
        worksheets["PREP", "2047", "113"] = (3, {"Pricing Detail JSON": "[]", "_reasons": []})
        rule = {"id": "accepted-queso", "prepId": "2047", "sourceRecipeUnit": "1/6 PAN",
                "weightOzPerRecipeUnit": "1", "nominalBatchInputWeightOz": "40"}
        config = {"portionInferences": [rule]}
        exporter.apply_dated_price_policy(payload, worksheets, config, {}, {}, confidence)
        self.assertTrue(parent["high"])
        # Another store cannot borrow that batch's support or cost.
        parent["high"] = False
        parent["store"] = "999"
        worksheets["MENUITEM", "245", "999"] = worksheets.pop(("MENUITEM", "245", "113"))
        exporter.apply_dated_price_policy(payload, worksheets, config, {}, {}, confidence)
        self.assertFalse(parent["high"])
        self.assertIn("nested_prep_or_menu_allocation", parent["datedPricePolicyReview"]["remainingChecks"])

    def test_wrong_or_unaccepted_prep_allocation_stays_in_review(self):
        for rule_id in ("unaccepted", "accepted-queso"):
            payload, worksheets, confidence = self.dated_fixture(["nested_prep_or_menu_allocation", "earlier_price"])
            cost = payload["recipes"][0]["costs"][0]
            cost["lines"] = [{"type": "PREP", "id": "2047", "value": Decimal("0.3"), "quantity": 2,
                              "unit": "1/6 PAN", "skus": [], "inferredPortion": {"ruleId": rule_id}}]
            worksheets["MENUITEM", "245", "113"][1]["Pricing Detail JSON"] = json.dumps([{"item_type": "PREP", "item_id": "2047", "pricing": {}}])
            payload["recipes"].append({"type": "PREP", "id": "2047", "costs": [{"store": "113", "high": True,
                                       "older": False, "value": Decimal(4), "lines": []}]})
            worksheets["PREP", "2047", "113"] = (3, {"Pricing Detail JSON": "[]", "_reasons": []})
            config = {"portionInferences": [{"id": "accepted-queso", "prepId": "2047", "sourceRecipeUnit": "1/6 PAN",
                                             "weightOzPerRecipeUnit": "1", "nominalBatchInputWeightOz": "40"}]}
            exporter.apply_dated_price_policy(payload, worksheets, config, {}, {}, confidence)
            self.assertFalse(cost["high"])

    def review_fixture(self, decision="same", promotable=True):
        review = {"id": "review-1", "ingredientId": "1019", "sku": "0377384", "status": "pending"}
        payload = {"productReviews": [review], "recipes": [{"costs": [{
            "value": Decimal("1.234567"), "known": Decimal("1.234567"), "high": False,
            "promotable": promotable, "reviewIds": ["review-1"], "lines": [
                {"value": Decimal("0.234567"), "reviewIds": ["review-1"]},
                {"value": Decimal("1.000000"), "reviewIds": []},
            ]}]}]}
        catalog_hash = hashlib.sha256(exporter.canonical([review]).encode()).hexdigest()
        decisions = {"review-1": {"decision": decision, "reviewedAt": "2026-10-15T16:53:24.488Z"}}
        backup = {"catalogHash": catalog_hash, "operationsApproval": "Pending", "totalCount": 1,
                  "reviewedCount": 1, "reviews": [{**review, **decisions["review-1"], "operationsApproval": "Pending"}],
                  "contentHash": hashlib.sha256(exporter.canonical({"catalogHash": catalog_hash, "decisions": decisions}).encode()).hexdigest()}
        return payload, backup

    def test_money_preserves_six_places_without_float_math(self):
        self.assertEqual(exporter.decimal_text(Decimal("1.234567"), money=True), "1.234567")
        self.assertEqual(exporter.decimal_text(Decimal("0"), money=True), "0.000000")
        self.assertIsNone(exporter.decimal_text(None, money=True))
        with self.assertRaisesRegex(ValueError, "six decimal"):
            exporter.decimal_text(Decimal("1.2345671"), money=True)

    def test_exact_quantity_preserved(self):
        self.assertEqual(exporter.decimal_text("35.270000000000003"), "35.270000000000003")

    def test_same_product_promotes_only_an_explicitly_promotable_cost(self):
        for promotable in (True, False):
            payload, backup = self.review_fixture(promotable=promotable)
            exporter.replay_reviews(payload, backup)
            cost = payload["recipes"][0]["costs"][0]
            self.assertEqual(cost["high"], promotable)
            self.assertEqual(cost["value"], Decimal("1.234567"))

    def test_different_product_removes_only_affected_price(self):
        payload, backup = self.review_fixture(decision="different")
        exporter.replay_reviews(payload, backup)
        cost = payload["recipes"][0]["costs"][0]
        self.assertFalse(cost["high"])
        self.assertIsNone(cost["value"])
        self.assertIsNone(cost["lines"][0]["value"])
        self.assertEqual(cost["known"], Decimal("1.000000"))

    def test_changed_catalog_rejected_even_with_same_sku(self):
        payload, backup = self.review_fixture()
        payload["productReviews"][0]["ingredientId"] = "9999"
        with self.assertRaisesRegex(ValueError, "catalog hash"):
            exporter.replay_reviews(payload, backup)

    def test_tampered_decision_hash_rejected(self):
        payload, backup = self.review_fixture()
        backup["reviews"][0]["decision"] = "different"
        with self.assertRaisesRegex(ValueError, "content hash"):
            exporter.replay_reviews(payload, backup)

    def test_pending_operations_approval_is_required(self):
        payload, backup = self.review_fixture()
        backup["operationsApproval"] = "Approved"
        with self.assertRaisesRegex(ValueError, "not Operations approved"):
            exporter.replay_reviews(payload, backup)

    def test_date_envelope_keeps_earlier_report(self):
        periods = exporter.periods("2026-09-21 to 2026-09-27|2026-09-08 to 2026-09-14")
        self.assertEqual(periods[0], {"start": "2026-09-08", "end": "2026-09-14"})
        self.assertEqual(exporter.period_envelope(periods), {"start": "2026-09-08", "end": "2026-09-27"})
        self.assertIsNone(exporter.period_envelope([]))

    def test_compiled_reader_requires_exactly_one_payload(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "index.html"
            script = '<script id="review-data" type="application/json">{"value":0.123456}</script>'
            path.write_text(script)
            self.assertEqual(exporter.read_compiled(path)["value"], Decimal("0.123456"))
            path.write_text(script + script)
            with self.assertRaisesRegex(ValueError, "one compiled"):
                exporter.read_compiled(path)

    @unittest.skipUnless((exporter.ROOT / exporter.COMPILED).is_file(), "Local source snapshots unavailable")
    def test_current_export_is_deterministic_and_read_only(self):
        first = exporter.build()
        second = exporter.build()
        self.assertEqual(exporter.canonical(first), exporter.canonical(second))
        for source in first["sourceFiles"]:
            self.assertEqual(exporter.sha256(exporter.ROOT / source["filename"]), source["sha256"])
        self.assertEqual(len(first["recipes"]), 5803)
        self.assertEqual(len({row["recipeSourceId"] for row in first["recipes"]}), 268)
        counts = {status: sum(row["status"] == status for row in first["recipes"]) for status in ("supported", "draft", "incomplete")}
        self.assertEqual(counts, {"supported": 5094, "draft": 522, "incomplete": 187})
        self.assertEqual(first["evidence"]["datedPricePolicy"]["promotedLocationSnapshots"], 777)
        self.assertTrue(all(row["evidence"]["datedPricePolicyReview"]["remainingChecks"]
                            for row in first["recipes"] if row["status"] == "draft"))
        mayo = next(row for row in first["recipes"] if row["recipeSourceId"] == "245" and row["locationId"] == "113")
        self.assertEqual((mayo["status"], mayo["totalCost"], mayo["purchasePeriod"]),
                         ("supported", "0.091152", {"start": "2026-09-08", "end": "2026-09-14"}))
        mushrooms = next(row for row in first["recipes"] if row["recipeSourceId"] == "2018" and row["locationId"] == "113")
        self.assertEqual((mushrooms["status"], mushrooms["totalCost"]), ("supported", "4.330646"))
        drink = next(row for row in first["recipes"] if row["recipeSourceId"] == "112" and row["locationId"] == "172")
        self.assertEqual((drink["status"], drink["totalCost"]), ("draft", "0.093460"))
        self.assertIn("attached_flag:drink_recipe_only_lists_cup", drink["evidence"]["datedPricePolicyReview"]["remainingChecks"])
        mint = next(row for row in first["recipes"] if row["recipeSourceId"] == "266" and row["locationId"] == "117")
        self.assertEqual((mint["status"], mint["totalCost"], mint["issues"]), ("supported", "0.734277", []))
        apple = next(row for row in first["recipes"] if row["recipeSourceId"] == "110" and row["locationId"] == "125")
        self.assertEqual(apple["lines"][0]["productSkus"], ["5561626"])
        partial_prep = next(row for row in first["recipes"] if row["recipeSourceId"] == "168" and row["locationId"] == "285")
        self.assertEqual(partial_prep["knownSubtotal"], "1.961775")
        partial_line = next(line for line in partial_prep["lines"] if line.get("componentRecipeSourceId") == "2045")
        self.assertIsNone(partial_line["cost"])
        self.assertEqual(partial_line["knownSubtotal"], "0.062113")
        self.assertTrue(all(row["operationsApproval"] == "Pending" for row in first["recipes"]))
        self.assertTrue(all(row["totalCost"] is None for row in first["recipes"] if row["status"] == "incomplete"))
        self.assertTrue(any("0377384" in line["productSkus"] for row in first["recipes"] for line in row["lines"]))


if __name__ == "__main__":
    unittest.main()
