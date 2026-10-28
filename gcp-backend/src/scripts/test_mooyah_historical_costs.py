"""Price-only recovery must preserve store, unit, scope and decision boundaries."""
import copy
from decimal import Decimal
import unittest

from mooyah_historical_costs import Recovery, money


def convert(q, a, b):
    units = {"oz": ("mass", Decimal(1)), "lb": ("mass", Decimal(16)), "fl oz": ("volume", Decimal(1)),
             "gal": ("volume", Decimal(128)), "ea": ("count", Decimal(1))}
    if a not in units or b not in units or units[a][0] != units[b][0]:
        raise ValueError("Incompatible units")
    return Decimal(q) * units[a][1] / units[b][1]


def component(iid="1101", quantity="16", unit="fl oz", typ="INGR"):
    return {"item_type": typ, "item_id": iid, "name": "A1 Steak Sauce", "quantity": quantity,
            "recipe_unit": unit, "status": "No usable store price in supplied reports.", "line_cost_usd": "", "pricing": None}


def fixture(components=None, *, recipe_type="prep", rid="2055", store="141", scope="No"):
    components = components or [component()]
    line = {"sourcePosition": 1, "ingredientSourceId": "1101", "quantity": "16", "unit": "fl oz",
            "cost": "4.966250", "evidence": {"sourceQuantity": "16"}}
    template = {"recipeType": "prep", "recipeSourceId": "2055", "locationId": "125", "status": "supported",
                "totalCost": "4.966250", "lines": [line], "assumptions": ["Nominal ingredients"]}
    baseline = {"recipes": [template]}
    row = {"Master Item Type": "PREP" if recipe_type == "prep" else "MENUITEM", "Master Item Name": "A1 BOTTLE - LINE",
           "Store Label": store + ":MOOYAH." + store, "Cost Scope": "Listed inputs", "Needs Combo Or Drink Scope Review": scope}
    worksheets = {(recipe_type, rid, store): (2, row, components)}
    rate = {"storeId": "141", "ingredientId": "1101", "baseUnit": "fl oz", "unitCost": "0.303359375",
            "supplier": "Ben E. Keith", "skus": ["661043"], "productNames": ["SAUCE STEAK A1"],
            "date": "2025-09-05", "sourceRefs": ["purchase.csv:row:5"], "identityStatus": "accepted_historical_crosswalk"}
    historical = {"selectedRates": [rate]}
    config = {"estimatePolicy": {"basis": "Listed nominal inputs"}, "portionInferences": []}
    return Recovery(baseline, worksheets, historical, config, {}, convert, lambda x: x)


class HistoricalCostTests(unittest.TestCase):
    def test_a1_uses_same_store_real_supplier_and_date(self):
        engine = fixture()
        row, uses_history = engine.recover("prep", "2055", "141")
        self.assertTrue(uses_history)
        self.assertEqual(row["status"], "supported")
        self.assertEqual(row["totalCost"], "4.853750")
        self.assertEqual(row["purchasePeriod"], {"start": "2025-09-05", "end": "2025-09-05"})
        self.assertEqual(row["lines"][0]["supplier"], "Ben E. Keith")
        self.assertEqual(row["lines"][0]["productSkus"], ["661043"])
        self.assertEqual(row["operationsApproval"], "Pending")

    def test_other_store_cannot_borrow_price(self):
        engine = fixture(store="142")
        row, history = engine.recover("prep", "2055", "142")
        self.assertIsNone(row)
        self.assertFalse(history)

    def test_unsupported_dimensions_and_tea_count_remain_missing(self):
        for c in [component(unit="oz"), component("1132", "2.75", "ea")]:
            engine = fixture([c])
            if c["item_id"] == "1132":
                rate = engine.rates.pop(("141", "1101"))
                engine.rates["141", "1132"] = {**rate, "ingredientId": "1132", "baseUnit": "ea"}
            row, history = engine.recover("prep", "2055", "141")
            self.assertIsNone(row)
            self.assertFalse(history)

    def test_held_identity_or_blocked_existing_pool_cannot_supply_price(self):
        for case in ["identity", "blocked", "other_status"]:
            c = component()
            if case == "blocked":
                c["pricing"] = {"rate_blocked": True}
            if case == "other_status":
                c["status"] = "Product not equivalent"
            engine = fixture([c])
            if case == "identity":
                engine.rates["141", "1101"]["identityStatus"] = "needs_review"
            self.assertIsNone(engine.recover("prep", "2055", "141")[0])

    def test_complete_baseline_is_returned_exactly(self):
        engine = fixture()
        original = copy.deepcopy(engine.baseline["prep", "2055", "125"])
        result, history = engine.recover("prep", "2055", "125")
        self.assertEqual(result, original)
        self.assertFalse(history)

    def test_new_recipe_scope_and_combo_never_green_by_arithmetic_only(self):
        for rid, scope in [("999", "No"), ("2055", "Yes")]:
            engine = fixture(rid=rid, scope=scope)
            result, history = engine.recover("prep", rid, "141")
            self.assertTrue(history)
            self.assertEqual(result["totalCost"], "4.853750")
            self.assertEqual(result["status"], "draft")

    def test_changed_recipe_quantity_does_not_inherit_green(self):
        engine = fixture([component(quantity="8")])
        result, _ = engine.recover("prep", "2055", "141")
        self.assertEqual(result["totalCost"], "2.426875")
        self.assertEqual(result["status"], "draft")

    def test_unknown_prep_portion_remains_missing(self):
        engine = fixture([component("2055", "1", "BOTTLE", "PREP")], recipe_type="menu", rid="173")
        result, _ = engine.recover("menu", "173", "141")
        self.assertIsNone(result)

    def test_source_fraction_does_not_extend_store145_bottle_exception(self):
        engine = fixture()
        c = component("2044", "0.0625", "BOTTLE", "PREP")
        c["pricing"] = {"allocation_fraction": "0.0625", "conversion_status": "APPLIED_HIGH_CONFIDENCE_INFERENCE"}
        engine.config["recoveryReview"] = {"id": "five-file-backed-recoveries-v1", "operationsApproval": "Pending"}
        self.assertEqual(engine.fraction(c, ("menu", "1165", "145"))[0], Decimal("0.0625"))
        self.assertEqual(engine.fraction(c, ("menu", "1165", "141")), (None, None))
        self.assertEqual(engine.fraction(c, ("menu", "999", "145")), (None, None))

    def test_whole_patty_support_is_not_a_global_mass_quote_approval(self):
        engine = fixture()
        quote = {"sku": "7201488", "source": "purchase.csv:row:2", "description": "BEEF PATTY", "order_uom": "CS",
                 "case_quantity_in_ingredient_unit": "512", "case_conversion_basis": "dc_physical_pack", "dc": "SYSCO - TEST"}
        source = copy.deepcopy(next(iter(engine.baseline.values())))
        source.update(recipeType="menu", recipeSourceId="213", evidence={"pattyCountInference": {"scope": "Named stores and recipes"}})
        source["lines"] = [{"ingredientSourceId": "1008", "cost": "1.2", "evidence": {"pattyCount": 1, "purchaseEvidence": [quote]}}]
        recovery = Recovery({"recipes": [source]}, {}, {"selectedRates": []}, engine.config, {}, convert, lambda x: x)
        c = component("1008", "3.8", "oz")
        c.update(line_cost_usd="1.14", pricing={"source_rows": [quote], "skus": ["7201488"]})
        self.assertEqual(recovery.raw_line(c, 1, {"fixture.csv"})["status"], "draft")

    def test_money_rounding_is_decimal(self):
        self.assertEqual(money("1.1234565"), "1.123457")


if __name__ == "__main__":
    unittest.main()
