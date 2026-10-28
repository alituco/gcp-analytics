"""Fill missing local recipe prices from reviewed, same-store historical purchases.

This module never changes source exports or contacts a database. Complete saved
snapshots remain unchanged. New arithmetic does not waive recipe, product or
portion review: those decisions are inherited only from the matching evidence.
"""
from __future__ import annotations

from collections import Counter
import copy
import csv
from decimal import Decimal, ROUND_HALF_UP
import functools
import json
from pathlib import Path
import re
import sys

from export_mooyah_recipe_costs import (
    ROOT, REVIEW, WORKSHEET, CONFIRMATIONS, accepted_portion_fraction,
    period_envelope, sha256,
)

MODULE = Path("gcp-backend/src/scripts/mooyah_historical_costs.py")
INVESTIGATION = Path("scratch/cogs/mooyah/investigation/2026-10-06")
VERSION = "mooyah-reviewed-local-v3-same-store-historical-purchases"
POLICY = {
    "id": "mooyah-same-store-historical-price-recovery-v1",
    "acceptedAt": "2026-10-16",
    "acceptedBy": "User instruction in conversation; local child database only",
    "basis": "Fill missing prices from the latest eligible transaction day for the same store and ingredient; retain actual supplier, pack and purchase dates.",
    "scope": "Existing complete estimates and accepted quantities are preserved. Product identifiers and physical packs must match. No annual pooling, other-store prices, new yield assumptions or Operations approvals.",
    "operationsApproval": "Pending",
}
Q = Decimal("0.000001")
UQ = Decimal("0.000000000000000001")


def money(value):
    return format(Decimal(str(value)).quantize(Q, rounding=ROUND_HALF_UP), "f")


def decimal(value):
    return format(Decimal(str(value)).quantize(UQ, rounding=ROUND_HALF_UP), "f").rstrip("0").rstrip(".") or "0"


def kind(value):
    return "menu" if value in {"menu", "MENUITEM"} else "prep"


def key(row):
    return row["recipeType"], row["recipeSourceId"], row["locationId"]


def quote_key(iid, quote):
    """An accepted physical quote, not an unqualified supplier SKU approval."""
    capacity = quote.get("case_quantity_in_ingredient_unit")
    return (iid, quote.get("sku"), re.sub(r"[^a-z0-9]", "", quote.get("description", "").lower()),
            quote.get("order_uom"), decimal(capacity) if capacity is not None else None,
            quote.get("case_conversion_basis"), quote.get("dc", "").split(" - ")[0])


def signature(lines, *, raw=False):
    if raw:
        return [(line["item_type"], line["item_id"], decimal(line["quantity"]), line["recipe_unit"]) for line in lines]
    return [("INGR" if line.get("ingredientSourceId") else "PREP", line.get("ingredientSourceId") or line.get("componentRecipeSourceId"),
             decimal(line.get("evidence", {}).get("sourceQuantity") or line["quantity"]), line["unit"]) for line in lines]


class Recovery:
    def __init__(self, baseline, worksheets, historical, config, ingredients, convert, unit):
        self.baseline = {key(row): row for row in baseline["recipes"]}
        self.worksheets = worksheets
        self.rates = {(row["storeId"], row["ingredientId"]): row for row in historical["selectedRates"]}
        self.config, self.ingredients, self.convert, self.unit = config, ingredients, convert, unit
        self.portions = config.get("portionInferences", [])
        self.supported_templates = {}
        self.supported_quotes = set()
        self.known_quotes = set()
        self.audit = []
        for row in baseline["recipes"]:
            if row["status"] == "supported":
                self.supported_templates.setdefault((row["recipeType"], row["recipeSourceId"]), row)
            for line in row["lines"]:
                if not line.get("ingredientSourceId"):
                    continue
                for quote in line.get("evidence", {}).get("purchaseEvidence", []):
                    fingerprint = quote_key(line["ingredientSourceId"], quote)
                    self.known_quotes.add(fingerprint)
                    if (row["status"] == "supported" and line["cost"] is not None
                            and not line.get("evidence", {}).get("pattyCount")
                            and not (line.get("ingredientSourceId") == "1008" and row.get("evidence", {}).get("pattyCountInference"))):
                        self.supported_quotes.add(fingerprint)

    def raw_line(self, component, position, refs):
        quote = component.get("pricing") or {}
        amount = component.get("line_cost_usd")
        amount = money(amount) if amount not in (None, "") else None
        line_refs = set(refs)
        if component.get("recipe_source"):
            line_refs.add(component["recipe_source"])
        for purchase in quote.get("source_rows", []):
            line_refs.add(purchase["source"])
            if purchase.get("catalog_source_file"):
                line_refs.add(purchase["catalog_source_file"])
        supported = bool(quote.get("source_rows")) and all(
            quote_key(component["item_id"], purchase) in self.supported_quotes
            for purchase in quote.get("source_rows", []))
        period = ({"start": quote["price_report_start"], "end": quote["price_report_end"]}
                  if quote.get("price_report_start") and quote.get("price_report_end") else None)
        result = {
            "sourcePosition": position, "description": component["name"], "quantity": component["quantity"],
            "unit": component["recipe_unit"], "unitCost": quote.get("unit_cost_usd") if amount is not None else None,
            "cost": amount, "knownSubtotal": amount, "productSkus": quote.get("skus", []),
            "supplier": "Sysco" if quote.get("skus") else None,
            "status": "missing" if amount is None else "supported" if supported else "draft",
            "sourceRefs": sorted(line_refs), "issues": [],
            "evidence": {"sourceQuantity": component["quantity"], "sourceStatus": component["status"],
                         "sourceLineCost": amount, "sourceSkus": quote.get("skus", []),
                         "purchaseEvidence": quote.get("source_rows", []), "sourcePurchasePeriod": period},
        }
        result["ingredientSourceId" if component["item_type"] == "INGR" else "componentRecipeSourceId"] = component["item_id"]
        return result

    def price_ingredient(self, component, line, sid):
        # A new product identity cannot override a rejected product or a blocked
        # existing price pool. Only a genuinely absent store price is filled.
        if line["cost"] is not None or component.get("pricing") or "No usable store price" not in component["status"]:
            return False
        iid = component["item_id"]
        rate = self.rates.get((sid, iid))
        if not rate or rate.get("identityStatus") != "accepted_historical_crosswalk":
            return False
        quantity = Decimal(str(component["quantity"]))
        # The tea export's 2.75 ea is not a supported count of bags.
        if iid == "1132" and self.unit(component["recipe_unit"]) == "ea" and quantity == Decimal("2.75"):
            return False
        try:
            converted = self.convert(quantity, component["recipe_unit"], rate["baseUnit"])
        except (KeyError, ValueError):
            return False
        if converted < 0:
            return False
        amount = money(converted * Decimal(rate["unitCost"]))
        line.update(cost=amount, knownSubtotal=amount, unitCost=decimal(Decimal(rate["unitCost"]) * converted / quantity) if quantity else None,
                    supplier=rate["supplier"], productSkus=rate["skus"], productNames=rate["productNames"], status="supported")
        line["sourceRefs"] = sorted(set(line["sourceRefs"]) | set(rate["sourceRefs"]))
        line["evidence"].update(historicalPurchaseRate=rate,
            sourcePurchasePeriod={"start": rate["date"], "end": rate["date"]},
            priceRecoveryPolicy=POLICY["id"], convertedQuantity=decimal(converted), costBaseUnit=rate["baseUnit"])
        return True

    def fraction(self, component, parent_key):
        for rule in self.portions:
            value = accepted_portion_fraction(rule, {"id": component["item_id"], "quantity": component["quantity"], "unit": component["recipe_unit"]})
            if value is not None:
                return value, rule
        # This recovery was explicitly accepted for a single order definition
        # at Store 145. A saved numerical fraction is not a global bottle rule.
        if (parent_key == ("menu", "1165", "145") and component["item_id"] == "2044"
                and component["recipe_unit"] == "BOTTLE" and Decimal(component["quantity"]) == Decimal("0.0625")):
            review = self.config.get("recoveryReview", {})
            if review.get("id") == "five-file-backed-recoveries-v1" and review.get("operationsApproval") == "Pending":
                return Decimal("0.0625"), {"id": "saved-store145-spicy-ranch-sixteenth-bottle", "scope": "menu1165, Store145 only"}
        return None, None

    @functools.lru_cache(None)
    def recover(self, recipe_type, rid, sid):
        lookup = recipe_type, rid, sid
        existing = self.baseline.get(lookup)
        if existing and existing["totalCost"] is not None:
            return existing, False
        source = self.worksheets.get(lookup)
        if source is None:
            return None, False
        position, worksheet, components = source
        refs = {f"{WORKSHEET}:row:{position}", str(CONFIRMATIONS), str(MODULE)}
        existing_lines = {line["sourcePosition"]: line for line in existing["lines"]} if existing else {}
        lines, used_historical = [], False
        for index, component in enumerate(components, 1):
            line = copy.deepcopy(existing_lines[index]) if index in existing_lines else self.raw_line(component, index, refs)
            # A rejected product is never revived by another supplier's quote.
            if "Product marked different" in line.get("issues", []):
                lines.append(line)
                continue
            if component["item_type"] == "INGR":
                if line["cost"] is not None and all(quote_key(component["item_id"], quote) in self.supported_quotes
                        for quote in line.get("evidence", {}).get("purchaseEvidence", [])) and line.get("evidence", {}).get("purchaseEvidence"):
                    line["status"] = "supported"
                used_historical = self.price_ingredient(component, line, sid) or used_historical
            elif line["cost"] is None:
                child_type = kind(component["item_type"])
                child, child_uses_history = self.recover(child_type, component["item_id"], sid)
                fraction, rule = (None, None)
                if component["item_type"] == "MENUITEM" and self.unit(component["recipe_unit"]) in {"ea", "ct"}:
                    fraction, rule = Decimal(component["quantity"]), {"id": "explicit-menu-recipe-count"}
                elif component["item_type"] == "PREP":
                    fraction, rule = self.fraction(component, lookup)
                if child and child["totalCost"] is not None and fraction is not None:
                    amount = money(Decimal(child["totalCost"]) * fraction)
                    line.update(cost=amount, knownSubtotal=amount, status="supported" if child["status"] == "supported" else "draft", issues=[])
                    line["sourceRefs"] = sorted(set(line["sourceRefs"]) | set(child["sourceRefs"]))
                    line["evidence"].update(acceptedAllocation=rule, allocationFraction=decimal(fraction),
                        childCost=child["totalCost"], childLocationId=sid, sourcePurchasePeriod=child["purchasePeriod"])
                    used_historical = used_historical or child_uses_history
            lines.append(line)
        if not lines or any(line["cost"] is None for line in lines):
            return existing, False
        template = self.supported_templates.get((recipe_type, rid))
        # Source definitions are fixed across stores. Quantity/unit overrides
        # cannot be carried into a different definition or location implicitly.
        shape_matches = bool(template) and signature(template["lines"]) == signature(components, raw=True)
        # BYO Chicken's only previously missing input is now identified by the
        # existing accepted crispy-chicken mapping; its five explicit inputs
        # have no combo/portion scope blocker. Its combo remains draft.
        chicken = recipe_type == "menu" and rid == "1063"
        if chicken:
            shape_matches = ([(c["item_type"], c["item_id"], decimal(c["quantity"]), c["recipe_unit"]) for c in components] == [
                ("INGR", "1037", "1", "ea"), ("INGR", "1144", "4", "oz"), ("INGR", "1039", "1", "fl oz"),
                ("INGR", "1062", "0.1", "ea"), ("INGR", "1135", "0.11", "ea")])
        supported = shape_matches and all(line["status"] == "supported" for line in lines)
        if worksheet.get("Needs Combo Or Drink Scope Review") == "Yes":
            supported = False
        status = "supported" if supported else "draft"
        total = money(sum(Decimal(line["cost"]) for line in lines))
        periods = [line.get("evidence", {}).get("sourcePurchasePeriod") for line in lines]
        periods = [period for period in periods if period]
        all_refs = refs | {ref for line in lines for ref in line["sourceRefs"]}
        evidence = {"sourceRecipeType": worksheet["Master Item Type"], "sourceCostScope": worksheet["Cost Scope"],
                    "sourceFlags": worksheet.get("Flag Types", "").split("|"), "pricePeriods": periods,
                    "historicalRecovery": {"policy": POLICY, "usedHistoricalPrice": used_historical,
                        "supportedTemplateLocation": template["locationId"] if template else None,
                        "supportedTemplateMatches": shape_matches, "explicitChickenDefinition": chicken,
                        "preservedBaselineSnapshot": existing is None,
                        "previousSnapshot": copy.deepcopy(existing) if existing else None}}
        result = {"recipeSourceId": rid, "recipeType": recipe_type, "recipeName": worksheet["Master Item Name"],
                  "locationId": sid, "locationName": worksheet["Store Label"], "status": status,
                  "basis": "menu_definition" if recipe_type == "menu" else "prep_batch", "totalCost": total, "knownSubtotal": total,
                  "currency": "USD", "purchasePeriod": period_envelope(periods), "operationsApproval": "Pending",
                  "assumptions": list(template["assumptions"]) if template else [self.config["estimatePolicy"]["basis"]],
                  "issues": [] if supported else ["Existing product, portion or recipe scope review remains"],
                  "sourceRefs": sorted(all_refs), "evidence": evidence, "lines": lines}
        return result, used_historical


def extend_costs(baseline, historical, root=ROOT):
    accepted_products = {(row["ingredientSourceId"], row["supplier"], row["sku"]) for row in historical["acceptedLinks"]}
    for rate in historical["selectedRates"]:
        if any((rate["ingredientId"], rate["supplier"], sku) not in accepted_products for sku in rate["skus"]):
            raise ValueError("Historical rate lacks an accepted supplier/product identity")
    csv.field_size_limit(10_000_000)
    worksheets = {}
    locations = {row["locationId"] for row in baseline["recipes"]}
    with (root / WORKSHEET).open(encoding="utf-8-sig", newline="") as stream:
        for position, row in enumerate(csv.DictReader(stream), 2):
            if row["Store ID"] not in locations:
                continue
            lookup = kind(row["Master Item Type"]), row["Master ID"], row["Store ID"]
            if lookup in worksheets:
                raise ValueError("Duplicate source recipe/location")
            worksheets[lookup] = position, row, json.loads(row["Pricing Detail JSON"])
    config = json.loads((root / CONFIRMATIONS).read_text())
    ingredients = {row["Item ID"]: row for row in json.loads((root / INVESTIGATION / "ingredients.json").read_text())}
    # Import pure standard-unit arithmetic only; do not run the review builder.
    sys.path.insert(0, str(root / INVESTIGATION))
    try:
        from conversion_semantics_audit import convert, unit
    finally:
        sys.path.pop(0)
    engine = Recovery(baseline, worksheets, historical, config, ingredients, convert, unit)
    result = copy.deepcopy(baseline)
    output = {key(row): row for row in result["recipes"]}
    changes = []
    for lookup in sorted(worksheets):
        existing = output.get(lookup)
        if existing and existing["totalCost"] is not None:
            continue
        recovered, used_history = engine.recover(*lookup)
        if recovered is None or recovered["totalCost"] is None or not used_history:
            continue
        output[lookup] = recovered
        changes.append({"recipeType": lookup[0], "recipeSourceId": lookup[1], "locationId": lookup[2],
                        "recipeName": recovered["recipeName"], "status": recovered["status"],
                        "previousStatus": existing["status"] if existing else "unavailable", "totalCost": recovered["totalCost"],
                        "purchasePeriod": recovered["purchasePeriod"]})
    # Complete snapshots, including draft scope decisions, cannot be replaced.
    for row in baseline["recipes"]:
        if row["totalCost"] is not None and output[key(row)] != row:
            raise ValueError("An existing complete snapshot changed")
    result["recipes"] = sorted(output.values(), key=lambda row: (row["recipeType"], int(row["recipeSourceId"]), int(row["locationId"])))
    files = {row["filename"]: row["sha256"] for row in baseline["sourceFiles"]}
    for source in historical["sourceFiles"]:
        files[source["filename"]] = source["sha256"]
    for filename in [MODULE, INVESTIGATION / "ingredients.json", INVESTIGATION / "conversion_semantics_audit.py"]:
        files[str(filename)] = sha256(root / filename)
    result["sourceFiles"] = [{"filename": path, "sha256": digest} for path, digest in sorted(files.items())]
    # Validate all expanded references now, before the independent importer.
    for row in result["recipes"]:
        for ref in row["sourceRefs"]:
            if not any(ref == filename or ref.startswith(filename + ":") or ref.startswith(filename + "#") for filename in files):
                raise ValueError(f"Unhashed historical source: {ref}")
    result["calculationVersion"] = VERSION
    result["purchasePeriod"] = period_envelope([row["purchasePeriod"] for row in result["recipes"] if row["purchasePeriod"]])
    result["evidence"]["historicalRecovery"] = {"policy": POLICY, "sourceAudit": historical["audit"],
        "changedSnapshots": changes, "addedOrCompleted": len(changes),
        "statuses": dict(Counter(row["status"] for row in changes)),
        "baselineCompleteSnapshotsPreserved": sum(row["totalCost"] is not None for row in baseline["recipes"])}
    return result
