"""Provisional costs preserve physical units, store ownership and missing inputs."""
import copy
from decimal import Decimal as D
import unittest

from mooyah_assumption_costs import AssumptionCosts, build_rates, money, SHAKE_ALLOCATION, FLAVOUR_RULE


def rules():
    return {
        "density": {"id": "density", "supplierSku": "7087732", "ingredientId": "1052", "marker": "Assumption: generic density",
                    "purchasePack": {"bagsPerCase": "2", "usGallonsPerBag": "2.5", "litresPerUsGallon": "3.785411784"},
                    "adoptedDensityKgPerLitre": "1.10", "gramsPerWeightOz": "28.349523125"},
        "pepper": {"id": "pepper", "supplierSku": "6549511", "ingredientId": "1089", "marker": "Assumption: related pepper yield",
                   "adoptedUsableWeightOzPerCase": "250"},
        SHAKE_ALLOCATION: {"id": SHAKE_ALLOCATION, "marker": "Assumption: one named shake base"},
        FLAVOUR_RULE: {"id": FLAVOUR_RULE, "marker": "User-confirmed common flavour amount; Ops pending"},
    }


def purchase(sku="7087732", store="141", unit="CS", cases="5", spend="268", avg="53.60"):
    mix = sku == "7087732"
    return {"DCPN": sku, "DC Name": "SYSCO - TEST", "DC Product Pck Qty": "2" if mix else "4",
            "DC Product Pck Sz": "2.5GAL" if mix else "1 GAL", "DC Product UPC": "10889356016654" if mix else "01793569113043",
            "DC Product UOM": unit, "Total Cases": cases, "Total Purchases": spend, "Avg Price Per Case": avg,
            "Store": store + ":MOOYAH." + store, "DC Product Desc": "MIX" if mix else "PEPPERS",
            "_source_file": "purchase.csv", "_source_row": 10}


def component(iid="1052", quantity="8", unit="oz", typ="INGR", cost=""):
    return {"item_type": typ, "item_id": iid, "name": "Ingredient " + iid, "quantity": quantity,
            "recipe_unit": unit, "line_cost_usd": cost, "status": "No usable store price", "pricing": None}


def fixture(extra=None, baseline=None):
    worksheets = {}
    def add(typ, rid, components, sid="141"):
        worksheets[typ, rid, sid] = (2, {"Master Item Name": "Recipe " + rid, "Store Label": sid + ":MOOYAH." + sid}, components)
    add("prep", "2039", [component()])
    add("prep", "2040", [component(quantity="10")])
    add("menu", "145", [component("2039", "1", "14 OZ SHAKE", "PREP")])
    add("menu", "147", [component("2040", "1", "20 OZ SHAKE", "PREP")])
    add("menu", "262", [component(quantity="2")])
    if extra:
        extra(add)
    rates, _ = build_rates([purchase(), purchase("6549511", cases="1", spend="35.92", avg="35.92")], rules(), {"start": "2026-09-21", "end": "2026-09-27"})
    config = {"portionInferences": [], "shakeFlavorPortionConfirmations": [{"flavorRecipes": [
        {"recipeId": "262", "inputs": [{"ingredientId": "1052", "quantity": "2", "unit": "oz"}]}]}]}
    return AssumptionCosts({"recipes": baseline or []}, worksheets, rates, rules(), config, "assumptions.json")


class AssumptionCostTests(unittest.TestCase):
    def test_mix_uses_weight_ounces_not_fluid_ounces(self):
        engine = fixture()
        row = engine.cost("prep", "2039", "141")
        self.assertEqual(row["totalCost"], "0.583882")
        self.assertEqual(row["lines"][0]["quantity"], "8")
        self.assertEqual(row["lines"][0]["unit"], "oz")
        self.assertEqual(row["status"], "draft")
        self.assertTrue(row["evidence"]["assumptionBased"])
        self.assertEqual(row["operationsApproval"], "Pending")

    def test_named_shake_inherits_base_once_and_does_not_add_vanilla(self):
        engine = fixture()
        little, big = engine.cost("menu", "145", "141"), engine.cost("menu", "147", "141")
        self.assertEqual(little["totalCost"], "0.583882")
        self.assertEqual(big["totalCost"], "0.729852")
        self.assertTrue(little["evidence"]["baseMixOnly"])
        self.assertIn(SHAKE_ALLOCATION, little["evidence"]["appliedAssumptionIds"])
        self.assertEqual(len(little["lines"]), 1)
        self.assertEqual(engine.cost("menu", "262", "141")["totalCost"], "0.145970")

    def test_flavour_amount_is_preserved_and_marked(self):
        row = fixture().cost("menu", "262", "141")
        self.assertEqual(row["lines"][0]["quantity"], "2")
        self.assertIn(FLAVOUR_RULE, row["evidence"]["appliedAssumptionIds"])
        self.assertTrue(row["evidence"]["flavourApplicabilityOnly"])

    def test_wrong_or_unknown_pack_and_gtin_are_held(self):
        for field, value in [("DC Product Pck Qty", "1"), ("DC Product Pck Sz", "2 GAL"),
                             ("DC Product UPC", "another"), ("DC Name", "OTHER SUPPLIER")]:
            quote = purchase()
            quote[field] = value
            rates, held = build_rates([quote], rules(), {})
            self.assertFalse(rates)
            self.assertEqual(len(held), 1)

    def test_normalized_fractional_case_is_not_divided_by_four_again(self):
        quote = purchase("6549511", unit="EA", cases="0.25", spend="8.98", avg="35.92")
        rates, held = build_rates([quote], rules(), {})
        self.assertFalse(held)
        self.assertEqual(D(rates["141", "1089"]["unitCost"]), D("35.92") / 250)
        quote["Avg Price Per Case"] = "8.98"
        self.assertFalse(build_rates([quote], rules(), {})[0])

    def test_zero_negative_or_unknown_order_units_do_not_price(self):
        for q in [purchase(cases="0"), purchase(spend="-5"), purchase(unit="LB")]:
            self.assertFalse(build_rates([q], rules(), {})[0])

    def test_another_store_cannot_borrow_a_price(self):
        engine = fixture(lambda add: add("prep", "2039", [component()], "142"))
        self.assertIsNone(engine.cost("prep", "2039", "142"))

    def test_rejected_product_is_never_revived(self):
        engine = fixture()
        engine.rejected.add(("1052", "7087732"))
        self.assertIsNone(engine.cost("prep", "2039", "141"))

    def test_unknown_pan_portion_stays_incomplete(self):
        engine = fixture(lambda add: add("menu", "999", [component("2039", "7", "HOTEL PAN", "PREP")]))
        row = engine.cost("menu", "999", "141")
        self.assertIsNone(row["totalCost"])
        self.assertIsNone(row["lines"][0]["cost"])
        self.assertEqual(row["status"], "incomplete")
        self.assertTrue(row["evidence"]["assumptionBased"])

    def test_unpriced_non_target_ingredient_keeps_recipe_incomplete(self):
        engine = fixture(lambda add: add("menu", "55", [component("1089", "0.8"), component("1090", "0.35")]))
        row = engine.cost("menu", "55", "141")
        self.assertIsNone(row["totalCost"])
        self.assertEqual(row["knownSubtotal"], "0.114944")
        self.assertIsNone(row["lines"][1]["cost"])

    def test_unaffected_complete_snapshot_and_original_are_preserved(self):
        original = {"recipeType": "menu", "recipeSourceId": "81", "locationId": "141", "totalCost": "0.80", "lines": []}
        engine = fixture(lambda add: add("menu", "81", [component("1093", "12.6", cost="0.80")]), [copy.deepcopy(original)])
        self.assertEqual(engine.cost("menu", "81", "141"), original)
        self.assertEqual(engine.baseline["menu", "81", "141"], original)

    def test_dependent_recipe_count_multiplies_exactly_once(self):
        engine = fixture(lambda add: add("menu", "998", [component("145", "2", "ea", "MENUITEM")]))
        row = engine.cost("menu", "998", "141")
        self.assertEqual(row["totalCost"], money(D("0.583882") * 2))
        self.assertTrue(row["lines"][0]["evidence"]["assumptionBased"])


if __name__ == "__main__":
    unittest.main()
