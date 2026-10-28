#!/usr/bin/env python3
"""Export the existing local Mooyah estimates without calculating new prices.

The compiled review contains accepted portion/product/unit interpretations. Its
immutable browser-review backup is replayed with product-review.js semantics.
Original reports, decisions, worksheets and the preview are read only. The only
output is the requested snapshot artifact; no database or network is used.
"""
from __future__ import annotations

import argparse
import csv
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import hashlib
from html.parser import HTMLParser
import importlib.util
import json
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[3]
REVIEW = Path("scratch/cogs/mooyah/recipe_cost_review_2026-10-13")
COMPILED = REVIEW / "site/dist/index.html"
CONFIRMATIONS = REVIEW / "local_recipe_confirmations.json"
BACKUP = REVIEW / "operations_review_backups/product-reviews-20261015T170142549550Z-4c7ad7249af43a3b6bb4.json"
WORKSHEET = Path("scratch/cogs/mooyah/recipe_costs_all.csv")
DEFAULT_OUTPUT = ROOT / "scratch/cogs/mooyah/recipe_catalog_costs.json"
MONEY_QUANTUM = Decimal("0.000001")
CALCULATION_VERSION = "mooyah-reviewed-local-snapshot-v2-dated-prices"
DATED_PRICE_POLICY = {
    "id": "mooyah-dated-purchase-price-not-a-review-blocker-v1",
    "decision": "Use each location's saved purchase prices regardless of age",
    "acceptedBy": "User instruction in conversation, 2026-10-16",
    "scope": "Price age alone does not require review. Product, unit, portion, scope and missing-price checks still apply.",
    "operationsApproval": "Pending",
}
PERIOD = re.compile(r"^(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})$")


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def canonical(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def decimal_text(value, *, money=False) -> str | None:
    if value is None or value == "":
        return None
    try:
        number = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError("Invalid decimal source value") from exc
    require(number.is_finite(), "Non-finite decimal source value")
    if money:
        require(number >= 0, "Negative source input cost")
        require(number == number.quantize(MONEY_QUANTUM), "Source cost exceeds six decimal places")
        return format(number.quantize(MONEY_QUANTUM), "f")
    return format(number, "f")


def plain_json(value):
    """Keep decimal source facts as strings; do not introduce JSON float math."""
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, dict):
        return {key: plain_json(item) for key, item in value.items()}
    if isinstance(value, list):
        return [plain_json(item) for item in value]
    return value


class PayloadParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.matches = 0
        self.in_data = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and attrs.get("id") == "review-data" and attrs.get("type") == "application/json":
            self.matches += 1
            self.in_data = True

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_data = False

    def handle_data(self, data):
        if self.in_data:
            self.parts.append(data)


def read_compiled(path: Path) -> dict:
    parser = PayloadParser()
    parser.feed(path.read_text(encoding="utf-8"))
    require(parser.matches == 1, "Expected one compiled review-data payload")
    return json.loads("".join(parser.parts), parse_float=Decimal)


def replay_reviews(payload: dict, backup: dict) -> dict:
    """Apply exactly ProductMatchReview.apply(); never promote by SKU alone."""
    reviews = {review["id"]: review for review in payload["productReviews"]}
    require(len(reviews) == len(payload["productReviews"]), "Duplicate compiled product review IDs")
    stored = {review["id"]: review for review in backup["reviews"]}
    require(len(stored) == len(backup["reviews"]) and set(stored) == set(reviews),
            "Saved product decisions do not match the compiled review catalog")
    catalog_digest = hashlib.sha256(canonical(sorted(plain_json(payload["productReviews"]), key=lambda row: row["id"])).encode()).hexdigest()
    require(catalog_digest == backup["catalogHash"], "Saved product review catalog hash is stale")
    decisions = {}
    for review_id, row in stored.items():
        require(row.get("operationsApproval") == "Pending", "Product identity is not an Operations approval")
        require(row["decision"] in {"same", "different", "pending"}, "Unknown saved product decision")
        for key, value in reviews[review_id].items():
            if key != "status":
                require(plain_json(value) == row.get(key), f"Saved product evidence changed: {review_id}/{key}")
        if row["decision"] != "pending":
            timestamp = datetime.fromisoformat(row["reviewedAt"].replace("Z", "+00:00"))
            require(timestamp.tzinfo is not None, "Product decision lacks a timezone")
            decisions[review_id] = {"decision": row["decision"], "reviewedAt": row["reviewedAt"]}
    require(backup.get("operationsApproval") == "Pending", "Snapshot is not Operations approved")
    require(backup["reviewedCount"] == len(decisions), "Saved review count disagrees")
    require(backup["totalCount"] == len(reviews), "Saved catalog count disagrees")
    digest = hashlib.sha256(canonical({"catalogHash": backup["catalogHash"], "decisions": decisions}).encode()).hexdigest()
    require(digest == backup["contentHash"], "Saved product decision content hash changed")
    for recipe in payload["recipes"]:
        for cost in recipe["costs"]:
            ids = cost.get("reviewIds", [])
            require(set(ids) <= set(reviews), "Unknown cost product review ID")
            mismatch = any(decisions.get(review_id, {}).get("decision") == "different" for review_id in ids)
            reviewed = bool(cost.get("promotable") and ids
                            and all(decisions.get(review_id, {}).get("decision") == "same" for review_id in ids))
            cost["productMismatch"] = mismatch
            cost["reviewedMatch"] = reviewed
            cost["high"] = not mismatch and (cost["high"] or reviewed)
            if mismatch:
                cost["value"] = None
            for line in cost["lines"]:
                line_ids = line.get("reviewIds", [])
                require(set(line_ids) <= set(reviews), "Unknown line product review ID")
                line["productMismatch"] = any(decisions.get(review_id, {}).get("decision") == "different" for review_id in line_ids)
                if line["productMismatch"]:
                    line["value"] = None
            if mismatch:
                cost["known"] = sum((line["value"] or Decimal(0) for line in cost["lines"]), Decimal(0))
    return decisions


def periods(value: str) -> list[dict]:
    output = []
    for text in sorted(set(filter(None, value.split("|")))):
        match = PERIOD.fullmatch(text)
        require(match is not None, f"Unsupported source report period: {text}")
        start, end = match.groups()
        require(date.fromisoformat(start) <= date.fromisoformat(end), "Reversed source period")
        output.append({"start": start, "end": end})
    return output


def period_envelope(values: list[dict]) -> dict | None:
    return {"start": min(row["start"] for row in values), "end": max(row["end"] for row in values)} if values else None


def evidence_refs(value) -> set[str]:
    """Find local evidence references, excluding web citations and prose."""
    found = set()
    if isinstance(value, dict):
        for item in value.values():
            found |= evidence_refs(item)
    elif isinstance(value, list):
        for item in value:
            found |= evidence_refs(item)
    elif isinstance(value, str) and value.startswith("scratch/"):
        # Evidence notes may append a prose annotation; keep the source token.
        candidate = re.match(r"^(scratch/.*?\.(?:xlsx|csv|json))(.*)$", value)
        if candidate:
            suffix = candidate[2]
            if not suffix or suffix.startswith((":", "#")):
                found.add(value)
    return found


def source_filename(ref: str) -> str:
    match = re.match(r"^(.*?\.(?:xlsx|csv|json|html|py|js))(?:[:#].*)?$", ref)
    require(match is not None, "Unsupported local evidence reference")
    return match[1]


def unique(items: list[str]) -> list[str]:
    return list(dict.fromkeys(filter(None, items)))


def load_confidence(root: Path):
    path = root / REVIEW / "recipe_confidence.py"
    spec = importlib.util.spec_from_file_location("mooyah_snapshot_source_confidence", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def walk_components(components):
    for component in components:
        yield component
        yield from walk_components((component.get("pricing") or {}).get("components") or [])


def accepted_portion_fraction(rule: dict, line: dict) -> Decimal | None:
    """Validate an already saved allocation, never invent a portion or price."""
    if str(line["id"]) != rule.get("prepId") or line["unit"] != rule.get("sourceRecipeUnit"):
        return None
    quantity = Decimal(str(line["quantity"]))
    if rule["prepId"] == "2047":
        return quantity * Decimal(rule["weightOzPerRecipeUnit"]) / Decimal(rule["nominalBatchInputWeightOz"])
    if rule["prepId"] == "2045":
        return quantity * Decimal(rule["flOzPerRecipeUnit"]) / Decimal(rule["nominalBatchVolumeFlOz"])
    if rule["prepId"] == "2048":
        batch = (Decimal(rule["mayonnaiseVolumeFlOz"]) * Decimal(rule["tablespoonsPerFlOz"])
                 * Decimal(rule["mayonnaiseGramsPerTablespoon"])
                 + (Decimal(rule["mustardWeightOz"]) + Decimal(rule["seasoningWeightOz"])) * Decimal(rule["gramsPerWeightOz"]))
        return quantity * Decimal(rule["weightOzPerRecipeUnit"]) * Decimal(rule["gramsPerWeightOz"]) / batch
    if rule["prepId"] in {"2018", "2042", "2043"}:
        return (quantity / Decimal(rule["recipeUnitsPerAddon"]) * Decimal(rule["addonWeightGrams"])
                / (Decimal(rule["nominalBatchInputWeightOz"]) * Decimal(rule["gramsPerWeightOz"])))
    return None


def apply_dated_price_policy(payload: dict, worksheets: dict, config: dict, decisions: dict,
                             flags: dict, confidence) -> dict:
    """Remove age gates after replaying the existing, scoped acceptance evidence.

    The source review was compiled with age checks before most accepted product
    and prep rules. Reusing its high boolean alone would leave dated prices
    flagged. This pass derives the remaining source gates, retaining all facts
    and every genuine product, portion, scope and missing-price blocker.
    """
    records = {(recipe["type"], recipe["id"], cost["store"]): (recipe, cost)
               for recipe in payload["recipes"] for cost in recipe["costs"]}
    details = {key: json.loads(value[1]["Pricing Detail JSON"]) for key, value in worksheets.items()}
    by_source = {}
    for components in details.values():
        for component in walk_components(components):
            if component["item_type"] == "INGR":
                for quote in (component.get("pricing") or {}).get("source_rows") or []:
                    by_source[component["item_id"], quote["source"]] = quote
    raw_sources = {}
    for raw in confidence.source_data()["purchases"]:
        raw_sources[f"{raw['_source_file']}:{raw.get('_source_sheet', 'CSV')}:{raw['_source_row']}"] = raw
    raw_sources.update(confidence.dated_purchase_sources())

    def fingerprint(iid, quote):
        raw = raw_sources.get(quote["source"])
        if raw is None:
            return None
        return (iid, quote["sku"], confidence.normalized_name(quote["description"]),
                "Sysco" if raw.get("DC Name", "").upper().startswith("SYSCO") else raw.get("DC Name"),
                quote.get("order_uom"), format(Decimal(str(quote["case_quantity_in_ingredient_unit"])).normalize(), "f"),
                quote.get("case_conversion_basis"), *(raw.get(field, "") for field in
                ("DC Product Pck Qty", "DC Product Pck Sz", "DC Product Label", "DC Product MFC", "DC Product MPN")))

    accepted = {}
    pools = set()
    for _, cost in records.values():
        for proof in cost.get("acceptedProductEvidence", []):
            if proof.get("pricingMethod") == "purchase-patty-count-average":
                # A location-specific portion override is not a global SKU rule.
                continue
            iid = proof["ingredientId"]
            resolved = {flags[fid]["Flag"] for fid in proof.get("clearedFlagIds", []) if fid in flags}
            if proof.get("acceptsIdentity"):
                resolved.add("weak_sku_identity")
            for ref in proof["sourceRows"]:
                quote = by_source.get((iid, ref))
                key = fingerprint(iid, quote) if quote else None
                if key:
                    accepted.setdefault(key, set()).update(resolved)
            if proof.get("pricingMethod") == "purchase-weighted-average":
                pools.add((iid, tuple(sorted(proof["skus"]))))
    reviews = payload["productReviews"]
    portion_rules = {rule["id"]: rule for rule in config.get("portionInferences", [])}
    before = {key: bool(cost["high"]) for key, (_, cost) in records.items()}

    def quote_accepted(component, reason):
        quotes = (component.get("pricing") or {}).get("source_rows") or []
        if not quotes:
            return False
        iid = component["item_id"]
        for quote in quotes:
            if reason == "weak_sku_identity":
                if (confidence.normalized_name(quote["description"]) == confidence.normalized_name(component["name"])
                        or (iid, confidence.normalized_sku(quote["sku"])) in confidence.STRONG_IDENTITY_EXCEPTIONS):
                    continue
                matches = [review for review in reviews if review["ingredientId"] == iid
                           and review["sku"] == confidence.normalized_sku(quote["sku"])
                           and quote["description"] in review["purchaseDescriptions"]
                           and quote["source"] in review["purchaseSources"]]
                if matches and all(decisions.get(review["id"], {}).get("decision") == "same" for review in matches):
                    continue
            if reason not in accepted.get(fingerprint(iid, quote), set()):
                return False
        return True

    def dependency_supported(cost, line, raw):
        child = records.get((line["type"], line["id"], cost["store"]))
        if child is None or not child[1]["high"] or child[1]["value"] is None or line["value"] is None:
            return False
        inference = line.get("inferredPortion") or {}
        candidates = [portion_rules[inference["ruleId"]]] if inference.get("ruleId") in portion_rules else []
        # The accepted prep-input review also covers the existing 16-fl-oz
        # ranch bottle. It has the original allocation evidence, not a new one.
        if not candidates and (raw.get("pricing") or {}).get("conversion_status") == "APPLIED_HIGH_CONFIDENCE_INFERENCE":
            prep_review = config.get("prepInputReview", {})
            if cost.get("_policyRecipeType") == "PREP" and cost.get("_policyRecipeId") in prep_review.get("recipeIds", []):
                candidates = [rule for rule in portion_rules.values() if rule.get("prepId") == line["id"]]
        for rule in candidates:
            fraction = accepted_portion_fraction(rule, line)
            if fraction is not None and abs(Decimal(str(line["value"])) - Decimal(str(child[1]["value"])) * fraction) <= MONEY_QUANTUM:
                return True
        return False

    def remaining_for(key):
        recipe, cost = records[key]
        source = worksheets[key][1]
        components = details[key]
        reasons = set(confidence.rejection_reasons(source))
        cleared_age = set()
        for reason in list(reasons):
            age = reason in {"earlier_price", "attached_flag:earlier_report_price_fallback"}
            if reason.startswith("not_latest_supplied_price:"):
                iid = reason.split(":", 1)[1]
                matching = [component for component in components if component["item_type"] == "INGR" and component["item_id"] == iid]
                # Missing/invalid dates remain a data blocker, not accepted age.
                age = bool(matching)
                for component in matching:
                    pricing = component.get("pricing") or {}
                    try:
                        start, end = date.fromisoformat(pricing["price_report_start"]), date.fromisoformat(pricing["price_report_end"])
                        age = age and start <= end
                    except (KeyError, TypeError, ValueError):
                        age = False
            if age:
                reasons.remove(reason)
                cleared_age.add(reason)
        all_nested = True
        for line, raw in zip(cost["lines"], components):
            iid = line["id"]
            if line["type"] != "INGR":
                supported = dependency_supported(cost, line, raw)
                all_nested = all_nested and supported
                continue
            if quote_accepted(raw, "weak_sku_identity"):
                reasons.discard("weak_sku_identity:" + iid)
            if (iid, tuple(sorted((raw.get("pricing") or {}).get("skus", [])))) in pools and quote_accepted(raw, "weak_sku_identity"):
                reasons.discard("sku_mix_or_missing:" + iid)
        if all_nested:
            reasons.discard("nested_prep_or_menu_allocation")
        if cost["value"] is not None and all(line["value"] is not None for line in cost["lines"]):
            reasons.discard("full_input_cost_missing")
        for reason in list(reasons):
            if not reason.startswith("attached_flag:"):
                continue
            flag_type = reason.split(":", 1)[1]
            owners = [flags[fid] for fid in source.get("Flag IDs", "").split("|") if fid in flags and flags[fid]["Flag"] == flag_type]
            resolved = bool(owners)
            for owner in owners:
                iid = owner["Item ID"]
                if owner["Entity Type"] == "INGR":
                    matching = [component for component in components if component["item_type"] == "INGR" and component["item_id"] == iid]
                    if matching:
                        resolved = resolved and all(quote_accepted(component, flag_type) for component in matching)
                    else:
                        nested = [(line, raw) for line, raw in zip(cost["lines"], components)
                                  if line["type"] != "INGR" and any(component["item_id"] == iid for component in walk_components([raw]))]
                        resolved = resolved and bool(nested) and all(dependency_supported(cost, line, raw) for line, raw in nested)
                elif owner["Entity Type"] == "PREP":
                    nested = [(line, raw) for line, raw in zip(cost["lines"], components) if line["type"] == "PREP" and line["id"] == iid]
                    resolved = resolved and bool(nested) and all(dependency_supported(cost, line, raw) for line, raw in nested)
                else:
                    resolved = False
            confirmation = cost.get("unitConfirmation") or {}
            if (confirmation.get("recipeId") == recipe["id"] and confirmation.get("resolvedFlag") == flag_type
                    and all(line["type"] == "INGR" and line["id"] == confirmation.get("ingredientId")
                            and line["skus"] == [confirmation.get("supplierSku")] for line in cost["lines"])):
                resolved = True
            if resolved:
                reasons.remove(reason)
        return sorted(reasons), sorted(cleared_age)

    # Only booleans/audit metadata are changed, never prices or dates. Fixed
    # point propagation permits accepted servings to inherit their own batch.
    for recipe, cost in records.values():
        cost["_policyRecipeType"], cost["_policyRecipeId"] = recipe["type"], recipe["id"]
    changed = True
    while changed:
        changed = False
        for key, (_, cost) in records.items():
            if cost["high"] or cost["value"] is None or cost.get("productMismatch"):
                continue
            remaining, cleared_age = remaining_for(key)
            if not remaining and (cleared_age or cost["older"]):
                cost["high"] = True
                changed = True
    promoted = 0
    remaining_classes = {}
    for key, (_, cost) in records.items():
        if not before[key] and cost["value"] is not None:
            remaining, cleared_age = remaining_for(key)
            cost["datedPricePolicyReview"] = {"policyId": DATED_PRICE_POLICY["id"], "clearedAgeChecks": cleared_age,
                                              "remainingChecks": remaining, "promoted": bool(cost["high"])}
            promoted += bool(cost["high"])
            if not cost["high"]:
                for reason in remaining:
                    kind = reason.split(":", 1)[0] if not reason.startswith("attached_flag:") else reason
                    remaining_classes[kind] = remaining_classes.get(kind, 0) + 1
        cost.pop("_policyRecipeType", None)
        cost.pop("_policyRecipeId", None)
    return {**DATED_PRICE_POLICY, "promotedLocationSnapshots": promoted, "remainingReviewChecks": remaining_classes}


def assumptions_for(recipe: dict, cost: dict, policy: dict) -> list[str]:
    values = [policy["basis"], policy["cookingLossAdjustment"], recipe["scope"]]
    for key in ("inferredPortion", "portionInferences", "acceptedProductEvidence", "pattyCountInference",
                "inheritedRecipeReview", "mappingSupportedWithDatedPrice", "acceptedPrepInputReview",
                "acceptedUnitInterpretation", "nominalPreparation", "unitConfirmation"):
        value = cost.get(key)
        for item in value if isinstance(value, list) else [value]:
            if isinstance(item, dict):
                values.extend(item.get("assumptions", []))
                values.extend(str(item[field]) for field in ("meaning", "portionDescription", "scope") if item.get(field))
    if cost["older"]:
        values.append("Uses this location's dated purchase evidence; no other location's price is substituted.")
    return unique(values)


def validate_freshness(root: Path, payload: dict, config: dict, files: set[Path]) -> None:
    summary = payload["summary"]
    for filename, digest in summary["source_sha256"].items():
        path = Path(filename)
        require(sha256(root / path) == digest, f"Original source changed: {filename}")
        files.add(path)
    for filename, metadata in summary["exports"].items():
        path = REVIEW / filename
        require(sha256(root / path) == metadata["sha256"], f"Original review export changed: {filename}")
        files.add(path)
    for compiled_copy in (root / REVIEW / "site/dist/csv").glob("*.csv"):
        current = root / REVIEW / compiled_copy.name
        if current.is_file():
            require(sha256(current) == sha256(compiled_copy), f"Compiled review CSV is stale: {current.name}")
            files.update({current.relative_to(root), compiled_copy.relative_to(root)})
    require(config.get("schemaVersion") == 1, "Unsupported local confirmation schema")
    for source_key, compiled_key in (("estimatePolicy", "estimatePolicy"), ("recipeQuantityInferences", "quantityInferences"),
                                     ("operationsReviewMarkers", "operationsReviewMarkers"),
                                     ("productEvidenceConfirmations", "productEvidenceConfirmations"),
                                     ("pattyCountInferences", "pattyCountInferences")):
        require(plain_json(payload.get(compiled_key)) == config.get(source_key), f"Compiled decisions are stale: {source_key}")
    # Every accepted transformation rule must be represented in the compiled
    # records or its generated audit CSV. Hashes above bind those audit files.
    searchable = (root / COMPILED).read_text()
    for path in (root / REVIEW / "site/dist/csv").glob("*.csv"):
        searchable += path.read_text(encoding="utf-8-sig")

    derived_containers = {config["ingredientMappingReview"]["id"]}
    for assessment in config.get("estimateReviewDecisions", []):
        # This superseded visual assessment copied its Operations note instead
        # of its container ID. Validate the note and the replacement rule.
        derived_containers.add(assessment["id"])
        expected = assessment["operationsReview"]
        matching = [recipe for recipe in payload["recipes"] if (recipe["type"] == "PREP" and recipe["id"] == assessment["prepId"])
                    or (recipe["type"] == "MENUITEM" and recipe["id"] in assessment["menuRecipeIds"])]
        if assessment.get("supersededBy"):
            require(assessment["supersededBy"] in searchable, "Superseding accepted assessment is absent")
        else:
            require(matching and all(plain_json(recipe.get("operationsReview")) == expected for recipe in matching), "Compiled visual assessment is stale")

    def validate_rules(value):
        if isinstance(value, dict):
            if value.get("id") and value["id"] not in derived_containers:
                require(value["id"] in searchable, f"Accepted rule is absent from compiled review: {value['id']}")
            for nested in value.values():
                validate_rules(nested)
        elif isinstance(value, list):
            for nested in value:
                validate_rules(nested)

    validate_rules(config)
    # Source-only build modules must predate the compiled payload. Never run the
    # builder: it writes review files even though this exporter is read-only.
    compiled_mtime = (root / COMPILED).stat().st_mtime_ns
    for path in (root / REVIEW / "site").glob("*.py"):
        if not path.name.startswith("test_") and path.name != "serve_local_preview.py":
            require(path.stat().st_mtime_ns <= compiled_mtime, f"Compiled calculation code is stale: {path.name}")
            files.add(path.relative_to(root))
    for name in ("product-review.js",):
        source, compiled = REVIEW / "site" / name, REVIEW / "site/dist" / name
        require(sha256(root / source) == sha256(root / compiled), "Compiled browser review logic is stale")
        files.update({source, compiled})


def build(root: Path = ROOT) -> dict:
    flag_file = WORKSHEET.with_name("recipe_cost_flags.csv")
    files = {COMPILED, CONFIRMATIONS, BACKUP, BACKUP.with_suffix(".csv"), REVIEW / "review_summary.json", WORKSHEET,
             flag_file, REVIEW / "recipe_confidence.py", Path("gcp-backend/src/scripts/export_mooyah_recipe_costs.py")}
    payload = read_compiled(root / COMPILED)
    config = json.loads((root / CONFIRMATIONS).read_text())
    validate_freshness(root, payload, config, files)
    require(payload["estimatePolicy"]["operationsApproval"] == "Pending", "Recipe estimates are not Operations approvals")
    backup = json.loads((root / BACKUP).read_text())
    decisions = replay_reviews(payload, backup)
    needed = {(recipe["type"], recipe["id"], cost["store"]) for recipe in payload["recipes"] for cost in recipe["costs"]}
    require(len(needed) == sum(len(recipe["costs"]) for recipe in payload["recipes"]), "Duplicate recipe/location snapshot")
    worksheets = {}
    with (root / WORKSHEET).open(encoding="utf-8-sig", newline="") as stream:
        for position, row in enumerate(csv.DictReader(stream), start=2):
            key = row["Master Item Type"], row["Master ID"], row["Store ID"]
            if key in needed:
                require(key not in worksheets, "Duplicate worksheet recipe/location")
                worksheets[key] = (position, row)
    require(set(worksheets) == needed, "A compiled snapshot has no matching original worksheet")
    with (root / flag_file).open(encoding="utf-8-sig", newline="") as stream:
        flags = {row["Flag ID"]: row for row in csv.DictReader(stream)}
    dated_policy = apply_dated_price_policy(payload, worksheets, config, decisions, flags, load_confidence(root))
    rows, all_periods = [], []
    for recipe in sorted(payload["recipes"], key=lambda item: (item["type"], int(item["id"]))):
        for cost in sorted(recipe["costs"], key=lambda item: int(item["store"])):
            position, worksheet = worksheets[recipe["type"], recipe["id"], cost["store"]]
            require(recipe["name"] == worksheet["Master Item Name"], "Compiled recipe name disagrees with worksheet")
            require(cost["label"] == worksheet["Store Label"], "Compiled location disagrees with worksheet")
            details = json.loads(worksheet["Pricing Detail JSON"], parse_float=Decimal)
            require(len(details) == len(cost["lines"]), "Compiled receipt has changed component count")
            actual_periods = periods(cost["periods"])
            all_periods.extend(actual_periods)
            full = decimal_text(cost["value"], money=True)
            known = decimal_text(cost["known"], money=True)
            status = "incomplete" if full is None else "supported" if cost["high"] else "draft"
            base_ref = f"{COMPILED}#recipes/{recipe['type']}/{recipe['id']}/costs/{cost['store']}"
            refs = {base_ref, f"{WORKSHEET}:row:{position}"}
            assumption_list = assumptions_for(recipe, cost, payload["estimatePolicy"])
            lines = []
            for index, (line, raw) in enumerate(zip(cost["lines"], details), start=1):
                require((line["type"], line["id"]) == (raw["item_type"], raw["item_id"]), "Compiled component identity/order changed")
                require(line["unit"] == raw["recipe_unit"], "Compiled component unit changed")
                raw_quantity, quantity = decimal_text(raw["quantity"]), decimal_text(line["quantity"])
                # Original decimal strings retain recipe precision where the
                # preview merely parsed a numeric string into a JS number.
                if quantity is not None and raw_quantity is not None and abs(Decimal(quantity) - Decimal(raw_quantity)) <= Decimal("0.000000000001"):
                    quantity = raw_quantity
                amount = decimal_text(line["value"], money=True)
                quote = raw.get("pricing") or {}
                same_source_cost = amount == decimal_text(raw["line_cost_usd"], money=True)
                unit_cost = (decimal_text(quote.get("unit_cost_usd")) if same_source_cost and not line.get("inferredPortion")
                             and not line.get("pattyCount") else None)
                line_refs = refs | {f"{base_ref}/lines/{index}"} | evidence_refs(raw)
                evidence = {"sourceQuantity": raw_quantity, "sourceStatus": raw["status"],
                            "sourceLineCost": decimal_text(raw["line_cost_usd"], money=True),
                            "sourceKnownSubtotal": decimal_text(raw["known_line_subtotal_usd"], money=True),
                            "sourceSkus": quote.get("skus", []), "productReviewIds": line.get("reviewIds", [])}
                if quote.get("source_rows"):
                    evidence["purchaseEvidence"] = quote["source_rows"]
                if quote.get("price_report_start") and quote.get("price_report_end"):
                    evidence["sourcePurchasePeriod"] = {"start": quote["price_report_start"], "end": quote["price_report_end"]}
                for field in ("inferredPortion", "acceptedMappingSkus", "mappingNote", "pattyCount"):
                    if field in line:
                        evidence[field] = line[field]
                skus = list(line["skus"])
                require(all(isinstance(sku, str) and sku for sku in skus), "Invalid source SKU string")
                result = {"sourcePosition": index, "description": line["name"], "quantity": quantity,
                          "unit": line["unit"], "unitCost": unit_cost, "cost": amount,
                          "knownSubtotal": (amount if amount is not None else None if line["productMismatch"]
                                            else decimal_text(raw["known_line_subtotal_usd"], money=True)),
                          "productSkus": skus, "supplier": "Sysco" if skus else None,
                          "status": "missing" if amount is None else "supported" if status == "supported" else "draft",
                          "sourceRefs": sorted(line_refs), "evidence": plain_json(evidence), "issues": []}
                if line["type"] == "INGR":
                    result["ingredientSourceId"] = line["id"]
                else:
                    require(line["type"] in {"PREP", "MENUITEM"}, "Unknown recipe component type")
                    result["componentRecipeSourceId"] = line["id"]
                if amount is None:
                    result["issues"] = ["Product marked different" if line["productMismatch"] else "Ingredient price or portion is unresolved"]
                lines.append(result)
            if full is not None:
                require(all(line["cost"] is not None for line in lines), "Complete total has an unpriced component")
                difference = abs(sum((Decimal(line["cost"]) for line in lines), Decimal(0)) - Decimal(full))
                require(difference <= Decimal("0.00001"), "Compiled total disagrees with its receipt")
            selected_reviews = [{"reviewId": review_id, **decisions.get(review_id, {"decision": "pending"})}
                                for review_id in cost.get("reviewIds", [])]
            evidence = {"pricePeriods": actual_periods, "olderPrice": cost["older"],
                        "sourceFlags": list(filter(None, cost["flags"])), "reviewDecisions": selected_reviews,
                        "reviewSnapshot": backup["snapshotId"], "sourceCategory": recipe["category"],
                        "sourceNeeds": recipe["needs"], "sourceCostScope": worksheet["Cost Scope"], "sourceRecipeType": recipe["type"],
                        "recipeDefinitionKind": recipe.get("kind"), "operationsReview": recipe.get("operationsReview")}
            for key in ("acceptedProductEvidence", "inferredPortion", "portionInferences", "unitConfirmation", "pattyCountInference",
                        "inheritedRecipeReview", "mappingSupportedWithDatedPrice", "acceptedPrepInputReview", "acceptedUnitInterpretation",
                        "nominalPreparation", "recoveredEvidenceNote", "datedPricePolicyReview"):
                if key in cost:
                    evidence[key] = cost[key]
            refs |= evidence_refs(evidence)
            for line in lines:
                refs.update(line["sourceRefs"])
            for ref in refs:
                path = Path(source_filename(ref))
                require((root / path).is_file(), f"Missing local source evidence: {path}")
                files.add(path)
            issues = []
            if status == "incomplete":
                issues = ["Product marked different" if cost["productMismatch"] else "Some ingredients or portions cannot be priced"]
            elif status == "draft":
                issues = ["Estimate still needs product or recipe confirmation"]
            rows.append({"recipeSourceId": recipe["id"], "recipeName": recipe["name"], "recipeType": "menu" if recipe["type"] == "MENUITEM" else "prep",
                         "locationId": cost["store"], "locationName": cost["label"], "status": status,
                         "basis": "menu_definition" if recipe["type"] == "MENUITEM" else "prep_batch",
                         "totalCost": full, "knownSubtotal": known, "currency": "USD", "purchasePeriod": period_envelope(actual_periods),
                         "assumptions": assumption_list, "issues": issues, "operationsApproval": "Pending",
                         "sourceRefs": sorted(refs), "evidence": plain_json(evidence), "lines": lines})
    # Hash every input only after all validation; the importer verifies it again.
    sources = [{"filename": str(path), "sha256": sha256(root / path)} for path in sorted(files)]
    return {"brandKey": "mooyah", "calculationVersion": CALCULATION_VERSION, "sourceFiles": sources,
            "purchasePeriod": period_envelope(all_periods), "operationsApproval": "Pending",
            "evidence": {"actualPricePeriods": sorted({canonical(item): item for item in all_periods}.values(), key=lambda item: item["start"]),
                         "estimatePolicy": plain_json(payload["estimatePolicy"]), "reviewSnapshot": backup["snapshotId"],
                         "datedPricePolicy": dated_policy,
                         "reviewCatalogHash": backup["catalogHash"], "reviewContentHash": backup["contentHash"]},
            "recipes": rows}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    artifact = build()
    output = args.output.resolve()
    # Protect all evidence inputs from accidentally being chosen as an output.
    protected = {(ROOT / row["filename"]).resolve() for row in artifact["sourceFiles"]}
    require(output not in protected, "Output would overwrite source evidence")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(artifact, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    counts = {status: sum(row["status"] == status for row in artifact["recipes"]) for status in ("supported", "draft", "incomplete")}
    print(json.dumps({"output": str(output), "recipes": len({row["recipeSourceId"] for row in artifact["recipes"]}),
                      "locationSnapshots": len(artifact["recipes"]), "lines": sum(len(row["lines"]) for row in artifact["recipes"]),
                      "statuses": counts, "sha256": sha256(output), "sourceFilesModified": False, "databaseCalls": False, "networkCalls": False}))


if __name__ == "__main__":
    main()
