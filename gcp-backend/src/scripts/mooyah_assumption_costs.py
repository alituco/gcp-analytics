"""Apply explicitly researched, provisional conversions to local Mooyah costs.

This is a separate, auditable pass over the preserved historical snapshot. It
does not guess pans, pickle yield, lettuce portions or missing drink recipes.
All assumption-dependent amounts remain draft and Operations Pending.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import copy
import csv
from decimal import Decimal, ROUND_HALF_UP
import functools
import json
from pathlib import Path
import re

from export_mooyah_recipe_costs import ROOT, REVIEW, WORKSHEET, CONFIRMATIONS, BACKUP, accepted_portion_fraction, sha256

D = Decimal
Q = D("0.000001")
VERSION = "mooyah-local-v4-researched-assumptions-20261022"
MODULE = Path("gcp-backend/src/scripts/mooyah_assumption_costs.py")
PURCHASES = Path("scratch/cogs/mooyah/investigation/2026-10-06/purchases.json")
PURCHASE_CSV = Path("scratch/dbac_frontend/itrade/Product Analysis.csv")
BASELINE = Path("scratch/cogs/mooyah/historical_purchase_recovery_2026-10-16/recipe_catalog_costs.json")
OUTPUT = Path("scratch/cogs/mooyah/assumption_costs_2026-10-22")
SHAKE_ALLOCATION = "shake-named-prep-one-serving-estimate-v1"
FLAVOUR_RULE = "shake-flavour-portions-same-for-little-big-v1"


def money(value):
    return format(D(str(value)).quantize(Q, rounding=ROUND_HALF_UP), "f")


def number(value):
    return format(D(str(value)).quantize(D("0.000000000000000001")), "f").rstrip("0").rstrip(".") or "0"


def key(row):
    return row["recipeType"], row["recipeSourceId"], row["locationId"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def period_envelope(periods):
    return {"start": min(x["start"] for x in periods), "end": max(x["end"] for x in periods)} if periods else None


def read_purchase_period(root):
    header = (root / PURCHASE_CSV).read_text(encoding="utf-8-sig").splitlines()[:8]
    match = re.search(r"Time Range\s*:\s*(\d{2})-([A-Za-z]{3})-(\d{4}) - (\d{2})-([A-Za-z]{3})-(\d{4})", "\n".join(header))
    require(match is not None, "Purchase reporting period is missing")
    months = {name: index for index, name in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}
    day, month, year, end_day, end_month, end_year = match.groups()
    return {"start": f"{year}-{months[month]:02}-{day}", "end": f"{end_year}-{months[end_month]:02}-{end_day}"}


def build_rates(purchases, rules, period):
    """Total Cases is report-normalized case equivalents, including EA rows.

    Reconcile spend/cases with the reported case average before using that
    normalization. An EA row containing 0.25 cases is not a quarter of one jar.
    """
    target = {r["supplierSku"]: r for r in rules.values() if r.get("supplierSku")}
    buckets, held = defaultdict(list), []
    for row in purchases:
        sku = row.get("DCPN")
        if sku not in target:
            continue
        rule = target[sku]
        iid = rule["ingredientId"]
        expected = ("2", "2.5GAL") if iid == "1052" else ("4", "1GAL")
        size = re.sub(r"\s+", "", row.get("DC Product Pck Sz", "").upper())
        expected_gtin = {"7087732": "10889356016654", "8426330": "10734730039807", "6549511": "01793569113043"}[sku]
        reason = None
        if not row.get("DC Name", "").upper().startswith("SYSCO"):
            reason = "Supplier is not the accepted Sysco product"
        elif (row.get("DC Product Pck Qty"), size) != expected or row.get("DC Product UPC") != expected_gtin:
            reason = "SKU pack or GTIN does not match the scoped assumption"
        elif row.get("DC Product UOM") not in {"CS", "EA"}:
            reason = "Unsupported purchasing unit"
        cases, spend = D(row["Total Cases"]), D(row["Total Purchases"])
        if cases <= 0 or spend <= 0:
            reason = "Nonpositive purchased case equivalents or spend"
        elif abs(spend / cases - D(row["Avg Price Per Case"])) > D("0.011"):
            reason = "Spend/case normalization does not reconcile"
        store_match = re.search(r"MOOYAH[.\s]*(\d+)", row.get("Store", ""), re.I)
        if not store_match:
            reason = "Purchasing store is unidentified"
        if reason:
            held.append({"sku": sku, "store": row.get("Store"), "reason": reason, "sourceRow": row["_source_row"]})
            continue
        if iid == "1052":
            pack = rule["purchasePack"]
            capacity = (D(pack["bagsPerCase"]) * D(pack["usGallonsPerBag"]) * D(pack["litresPerUsGallon"])
                        * D(rule["adoptedDensityKgPerLitre"]) * 1000 / D(rule["gramsPerWeightOz"]))
        else:
            capacity = D(rule["adoptedUsableWeightOzPerCase"])
        store = str(int(store_match[1]))
        buckets[store, iid].append({"sku": sku, "ruleId": rule["id"], "cases": str(cases), "spendUSD": str(spend),
            "usableOzPerCase": number(capacity), "usablePurchasedOz": number(cases * capacity),
            "reportedOrderUnit": row["DC Product UOM"], "quantityBasis": "report-normalized case equivalents",
            "description": row["DC Product Desc"], "gtin": expected_gtin,
            "source": f"{row['_source_file']}:CSV:{row['_source_row']}"})
    rates = {}
    for lookup, quotes in buckets.items():
        spend = sum(D(x["spendUSD"]) for x in quotes)
        ounces = sum(D(x["usablePurchasedOz"]) for x in quotes)
        rates[lookup] = {"unitCost": number(spend / ounces), "baseUnit": "oz", "purchasePeriod": period,
            "skus": sorted({x["sku"] for x in quotes}), "ruleIds": sorted({x["ruleId"] for x in quotes}),
            "quotes": quotes, "sourceRefs": sorted({x["source"] for x in quotes})}
    return rates, held


class AssumptionCosts:
    def __init__(self, baseline, worksheets, rates, rules, config, assumption_ref, rejected=()):
        self.baseline = {key(row): row for row in baseline["recipes"]}
        self.worksheets, self.rates, self.rules, self.config = worksheets, rates, rules, config
        self.assumption_ref = assumption_ref
        self.rejected = set(rejected)
        self.flavour_ids = {r["recipeId"] for r in config["shakeFlavorPortionConfirmations"][0]["flavorRecipes"]}
        self.visiting = set()

    def mark(self, row, ids):
        if not ids:
            return
        evidence = row.setdefault("evidence", {})
        ids = sorted(set(ids) | set(evidence.get("appliedAssumptionIds", [])))
        evidence.update(assumptionBased=True, appliedAssumptionIds=ids, assumptionLabel="Assumption — Ops pending")
        row["assumptions"] = list(dict.fromkeys(row.get("assumptions", []) + [self.rules[i]["marker"] for i in ids]))
        row["sourceRefs"] = sorted(set(row.get("sourceRefs", [])) | {f"{self.assumption_ref}#{i}" for i in ids} | {str(MODULE)})

    @functools.lru_cache(None)
    def affected(self, recipe_type, rid, sid):
        source = self.worksheets.get((recipe_type, rid, sid))
        if source is None:
            return False
        if recipe_type == "menu" and rid in self.flavour_ids:
            return True
        return any(c["item_type"] == "INGR" and c["item_id"] in {"1052", "1089"}
                   or c["item_type"] != "INGR" and self.affected("menu" if c["item_type"] == "MENUITEM" else "prep", c["item_id"], sid)
                   for c in source[2])

    def raw_line(self, c, position, ref):
        pricing = c.get("pricing") or {}
        amount = money(c["line_cost_usd"]) if c.get("line_cost_usd") not in (None, "") else None
        rejected = any((c["item_id"], sku) in self.rejected for sku in pricing.get("skus", []))
        if rejected:
            amount = None
        refs = {ref, str(WORKSHEET)} | ({c["recipe_source"]} if c.get("recipe_source") else set())
        refs |= {p["source"] for p in pricing.get("source_rows", [])}
        result = {"sourcePosition": position, "description": c["name"], "quantity": c["quantity"], "unit": c["recipe_unit"],
            "unitCost": pricing.get("unit_cost_usd") if amount is not None else None, "cost": amount,
            "knownSubtotal": amount, "status": "draft" if amount is not None else "missing", "supplier": "Sysco" if pricing.get("skus") else None,
            "productSkus": pricing.get("skus", []), "sourceRefs": sorted(refs),
            "issues": ["Product marked different"] if rejected else [] if amount is not None else ["Ingredient price or portion is unresolved"],
            "evidence": {"sourceQuantity": c["quantity"], "sourceStatus": c["status"], "purchaseEvidence": pricing.get("source_rows", [])}}
        if pricing.get("price_report_start") and pricing.get("price_report_end"):
            result["evidence"]["sourcePurchasePeriod"] = {"start": pricing["price_report_start"], "end": pricing["price_report_end"]}
        result["ingredientSourceId" if c["item_type"] == "INGR" else "componentRecipeSourceId"] = c["item_id"]
        return result

    def allocation(self, parent, component, line):
        quantity = D(component["quantity"])
        if component["item_type"] == "MENUITEM" and component["recipe_unit"].lower() in {"ea", "ct"}:
            return quantity, set()
        for rule in self.config.get("portionInferences", []):
            fraction = accepted_portion_fraction(rule, {"id": component["item_id"], "unit": component["recipe_unit"], "quantity": component["quantity"]})
            if fraction is not None:
                return fraction, set()
        valid_shakes = {("menu", "145", "2039", "14 OZ SHAKE"), ("menu", "147", "2040", "20 OZ SHAKE")}
        if (parent[0], parent[1], component["item_id"], component["recipe_unit"]) in valid_shakes:
            return quantity, {SHAKE_ALLOCATION}
        if line.get("evidence", {}).get("allocationFraction") is not None:
            return D(line["evidence"]["allocationFraction"]), set()
        return None, set()

    @functools.lru_cache(None)
    def cost(self, recipe_type, rid, sid):
        lookup = recipe_type, rid, sid
        original = self.baseline.get(lookup)
        source = self.worksheets.get(lookup)
        if source is None or not self.affected(*lookup):
            return copy.deepcopy(original) if original else None
        require(lookup not in self.visiting, "Recipe dependency cycle")
        self.visiting.add(lookup)
        position, worksheet, components = source
        ref = f"{WORKSHEET}:row:{position}"
        existing_lines = {x["sourcePosition"]: x for x in original["lines"]} if original else {}
        lines, ids = [], set()
        for index, c in enumerate(components, 1):
            line = copy.deepcopy(existing_lines[index]) if index in existing_lines else self.raw_line(c, index, ref)
            require(line.get("ingredientSourceId", line.get("componentRecipeSourceId")) == c["item_id"], "Recipe line identity changed")
            require(line["unit"] == c["recipe_unit"], "Recipe source unit changed")
            line_ids = set(line.get("evidence", {}).get("appliedAssumptionIds", []))
            if c["item_type"] == "INGR" and c["item_id"] in {"1052", "1089"} and "Product marked different" not in line.get("issues", []):
                rate = self.rates.get((sid, c["item_id"]))
                if rate and c["recipe_unit"] == "oz" and not any((c["item_id"], sku) in self.rejected for sku in rate["skus"]):
                    amount = money(D(c["quantity"]) * D(rate["unitCost"]))
                    line.update(unitCost=rate["unitCost"], cost=amount, knownSubtotal=amount, status="draft", supplier="Sysco",
                                productSkus=rate["skus"], productNames=sorted({x["description"] for x in rate["quotes"]}), issues=[])
                    line["evidence"].update(assumptionPurchaseRate=rate, sourcePurchasePeriod=rate["purchasePeriod"])
                    line["sourceRefs"] = sorted(set(line["sourceRefs"]) | set(rate["sourceRefs"]))
                    line_ids |= set(rate["ruleIds"])
            elif c["item_type"] != "INGR":
                child_type = "menu" if c["item_type"] == "MENUITEM" else "prep"
                if self.affected(child_type, c["item_id"], sid):
                    child = self.cost(child_type, c["item_id"], sid)
                    fraction, allocation_ids = self.allocation(lookup, c, line)
                    if child:
                        child_ids = set(child.get("evidence", {}).get("appliedAssumptionIds", []))
                        if fraction is not None and child_ids:
                            amount = money(D(child["totalCost"]) * fraction) if child["totalCost"] is not None else None
                            known = money(D(child["knownSubtotal"]) * fraction) if child["knownSubtotal"] is not None else None
                            line.update(cost=amount, knownSubtotal=amount if amount is not None else known,
                                        unitCost=number(D(amount) / D(c["quantity"])) if amount is not None and D(c["quantity"]) else None,
                                        status="draft" if amount is not None else "missing",
                                        issues=[] if amount is not None else ["Nested recipe still has missing inputs"])
                            line["evidence"].update(allocationFraction=number(fraction), childCost=child["totalCost"], childLocationId=sid,
                                                    sourcePurchasePeriod=child["purchasePeriod"], baseMixOnly=rid in {"145", "147"})
                            line["sourceRefs"] = sorted(set(line["sourceRefs"]) | set(child["sourceRefs"]))
                            line_ids |= child_ids | allocation_ids
                        elif child_ids:
                            line.update(cost=None, knownSubtotal=None, unitCost=None, status="missing", issues=["Prep serving allocation remains unresolved"])
                            line_ids |= child_ids
            if recipe_type == "menu" and rid in self.flavour_ids:
                flavour = next(r for r in self.config["shakeFlavorPortionConfirmations"][0]["flavorRecipes"] if r["recipeId"] == rid)
                expected = next((i for i in flavour["inputs"] if i["ingredientId"] == c["item_id"]), None)
                require(expected and D(expected["quantity"]) == D(c["quantity"]) and expected["unit"] == c["recipe_unit"], "Flavour source quantity changed")
                if line["cost"] is not None:
                    line_ids.add(FLAVOUR_RULE)
                    line["status"] = "draft"
            self.mark(line, line_ids)
            ids |= line_ids
            lines.append(line)
        self.visiting.remove(lookup)
        if not ids:
            return copy.deepcopy(original) if original else None
        complete = all(line["cost"] is not None for line in lines)
        total = money(sum(D(line["cost"]) for line in lines)) if complete else None
        known_values = [D(line["knownSubtotal"]) for line in lines if line["knownSubtotal"] is not None]
        known = money(sum(known_values)) if known_values else None
        periods = [l.get("evidence", {}).get("sourcePurchasePeriod") for l in lines]
        periods = [p for p in periods if p]
        row = copy.deepcopy(original) if original else {"recipeSourceId": rid, "recipeName": worksheet["Master Item Name"],
            "recipeType": recipe_type, "locationId": sid, "locationName": worksheet["Store Label"], "currency": "USD",
            "basis": "menu_definition" if recipe_type == "menu" else "prep_batch", "assumptions": [], "evidence": {}}
        row.update(totalCost=total, knownSubtotal=known, status="draft" if complete else "incomplete", lines=lines,
                   operationsApproval="Pending", purchasePeriod=period_envelope(periods),
                   issues=["Assumption — Ops pending"] + ([] if complete else ["Some ingredients or portions cannot be priced"]))
        row["sourceRefs"] = sorted(set(row.get("sourceRefs", [])) | {ref} | {ref for l in lines for ref in l["sourceRefs"]})
        row["evidence"].update(assumptionCalculationVersion=VERSION, baselineStatus=original["status"] if original else "unavailable",
            baselineTotalCost=original["totalCost"] if original else None, baseMixOnly=rid in {"145", "147"},
            flavourApplicabilityOnly=recipe_type == "menu" and rid in self.flavour_ids,
            vanillaAdditiveInterpretation="Unresolved; do not automatically add Vanilla #262 to shake base",
            remainingMissingInputs=[{"id": l.get("ingredientSourceId", l.get("componentRecipeSourceId")), "description": l["description"]} for l in lines if l["cost"] is None])
        self.mark(row, ids)
        return row


def build(root=ROOT, baseline_path=BASELINE, assumptions_path=OUTPUT / "assumptions.json"):
    baseline = json.loads((root / baseline_path).read_text())
    # The immutable October16 artifact embeds its original provenance hashes.
    # Three review files legitimately evolved on October19. Their old references
    # point into the frozen artifact, never to today's differently hashed file.
    # Source recipes, purchasing files and calculation modules must still match.
    mutable_review_files = {str(CONFIRMATIONS), str(REVIEW / "site/build_local_preview.py"), str(REVIEW / "site/dist/index.html")}
    historical_sources = []
    for entry in baseline["sourceFiles"]:
        current = sha256(root / entry["filename"])
        if current != entry["sha256"]:
            require(entry["filename"] in mutable_review_files, f"Changed baseline evidence: {entry['filename']}")
            historical_sources.append({**entry, "currentSha256": current,
                "referenceBasis": "Frozen values and original provenance are retained in the hashed baseline artifact; the evolved review builder is not executed"})
    assumption_document = json.loads((root / assumptions_path).read_text())
    rules = {r["id"]: r for r in assumption_document["rules"]}
    require(all(r["operationsApproval"] == "Pending" for r in rules.values()), "Assumptions cannot grant Operations approval")
    config = json.loads((root / CONFIRMATIONS).read_text())
    purchases = json.loads((root / PURCHASES).read_text())
    rates, held = build_rates(purchases, rules, read_purchase_period(root))
    worksheets = {}
    csv.field_size_limit(10_000_000)
    with (root / WORKSHEET).open(encoding="utf-8-sig", newline="") as stream:
        for position, row in enumerate(csv.DictReader(stream), 2):
            recipe_type = "menu" if row["Master Item Type"] == "MENUITEM" else "prep"
            worksheets[recipe_type, row["Master ID"], row["Store ID"]] = position, row, json.loads(row["Pricing Detail JSON"])
    product_reviews = json.loads((root / BACKUP).read_text())
    rejected = {(r["ingredientId"], r["sku"]) for r in product_reviews["reviews"] if r["decision"] == "different"}
    engine = AssumptionCosts(baseline, worksheets, rates, rules, config, str(assumptions_path), rejected)
    output = {key(row): copy.deepcopy(row) for row in baseline["recipes"]}
    changes = []
    for lookup in sorted(worksheets):
        if not engine.affected(*lookup):
            continue
        result = engine.cost(*lookup)
        if result is None or result == engine.baseline.get(lookup):
            continue
        output[lookup] = result
        old = engine.baseline.get(lookup)
        changes.append({"recipeType": lookup[0], "recipeId": lookup[1], "recipeName": result["recipeName"], "locationId": lookup[2],
            "beforeStatus": old["status"] if old else "unavailable", "beforeCost": old["totalCost"] if old else None,
            "afterStatus": result["status"], "afterCost": result["totalCost"], "knownSubtotal": result["knownSubtotal"],
            "marker": "Assumption — Ops pending", "assumptionIds": result["evidence"]["appliedAssumptionIds"],
            "remainingMissingInputs": result["evidence"]["remainingMissingInputs"], "purchasePeriod": result["purchasePeriod"]})
    artifact = copy.deepcopy(baseline)
    artifact["recipes"] = sorted(output.values(), key=lambda r: (r["recipeType"], int(r["recipeSourceId"]), int(r["locationId"])))
    historical_names = {r["filename"] for r in historical_sources}
    files = {r["filename"]: r["sha256"] for r in baseline["sourceFiles"] if r["filename"] not in historical_names}
    for path in [baseline_path, assumptions_path, MODULE, PURCHASES, PURCHASE_CSV, CONFIRMATIONS]:
        files[str(path)] = sha256(root / path)
    artifact.update(calculationVersion=VERSION, sourceFiles=[{"filename": f, "sha256": digest} for f, digest in sorted(files.items())])
    artifact["purchasePeriod"] = period_envelope([r["purchasePeriod"] for r in artifact["recipes"] if r["purchasePeriod"]])
    artifact["evidence"]["educatedAssumptions"] = {"ledger": str(assumptions_path), "operationsApproval": "Pending", "scope": assumption_document["scope"],
        "priceBasis": "Each purchasing location's own matching supplier SKU; no Plum store402 pricing equivalence claimed",
        "changedSnapshots": len(changes), "changedRecipeIds": sorted({x["recipeId"] for x in changes}, key=int),
        "baselineArtifact": str(baseline_path), "historicalReviewSources": historical_sources}
    def historical_ref(ref):
        if any(ref == f or ref.startswith(f + ":") or ref.startswith(f + "#") for f in historical_names):
            return f"{baseline_path}#frozen-source/{ref}"
        return ref
    for r in artifact["recipes"]:
        r["sourceRefs"] = sorted({historical_ref(ref) for ref in r["sourceRefs"]})
        require(r["operationsApproval"] == "Pending", "Unexpected approval")
        if r.get("evidence", {}).get("assumptionBased"):
            require(r["status"] != "supported", "Assumption-based result cannot be certified supported")
        if r["totalCost"] is not None:
            difference = abs(sum(D(l["cost"]) for l in r["lines"]) - D(r["totalCost"]))
            tolerance = D(0) if r.get("evidence", {}).get("assumptionBased") else D("0.00001")
            require(difference <= tolerance, f"Line total mismatch: {key(r)}")
        for line in r["lines"]:
            line["sourceRefs"] = sorted({historical_ref(ref) for ref in line["sourceRefs"]})
            for ref in line["sourceRefs"]:
                require(any(ref == f or ref.startswith(f + ":") or ref.startswith(f + "#") for f in files), f"Unhashed source {ref}")
    summary = {"calculationVersion": VERSION, "operationsApproval": "Pending", "changedSnapshots": len(changes),
        "changedRecipeIds": artifact["evidence"]["educatedAssumptions"]["changedRecipeIds"],
        "newlyCompleteSnapshots": sum(r["afterCost"] is not None and r["beforeCost"] is None for r in changes),
        "ratesByIngredient": dict(Counter(iid for sid, iid in rates)), "heldPurchases": held,
        "statusCounts": dict(Counter(r["status"] for r in artifact["recipes"])),
        "limits": ["Named shake menu recipes are mix-base estimates only; flavour portions remain separate.",
                   "Vanilla #262 is not automatically added to base mix.", "Unanswered pan, pickle, lettuce and drink-batch conversions remain unresolved.",
                   "Recipe availability across purchasing locations is not same-store402 COGS coverage."],
        "databaseUpdated": False}
    return artifact, changes, summary, list(rates.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=OUTPUT)
    parser.add_argument("--baseline", type=Path, default=BASELINE)
    args = parser.parse_args()
    output = args.output_dir if args.output_dir.is_absolute() else ROOT / args.output_dir
    assumption_path = (output / "assumptions.json").relative_to(ROOT)
    artifact, changes, summary, rates = build(baseline_path=args.baseline, assumptions_path=assumption_path)
    output.mkdir(parents=True, exist_ok=True)
    for name, value in [("recipe_catalog_costs.json", artifact), ("application_summary.json", summary), ("assumed_purchase_rates.json", rates)]:
        (output / name).write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")
    with (output / "recalculated_recipe_costs.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(changes[0]) if changes else ["recipeId"])
        writer.writeheader()
        for row in changes:
            writer.writerow({k: json.dumps(v, ensure_ascii=False) if isinstance(v, (list, dict)) else v for k, v in row.items()})
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == "__main__":
    main()
