#!/usr/bin/env python3
"""Export traceable Mooyah ingredient/product identities, with no prices.

Only previously accepted product identities and exact catalog-name relationships
are included. These are local estimate decisions, not Operations approvals or
portion/conversion approvals. Nothing writes to the source files or a database.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path
import re
from collections import defaultdict
from decimal import Decimal, InvalidOperation


ROOT = Path(__file__).resolve().parents[3]
INVESTIGATION = Path("scratch/cogs/mooyah/investigation/2026-10-06")
REVIEW = Path("scratch/cogs/mooyah/recipe_cost_review_2026-10-13")
BACKUP = REVIEW / "operations_review_backups/product-reviews-20261015T170142549550Z-4c7ad7249af43a3b6bb4.csv"
DEFAULT_OUTPUT = ROOT / "scratch/cogs/mooyah/recipe_catalog_product_links.json"


def normalized(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def build() -> dict:
    files: set[Path] = set()

    def read_json(path: Path):
        files.add(path)
        return json.loads((ROOT / path).read_text())

    def read_csv(path: Path):
        files.add(path)
        with (ROOT / path).open(encoding="utf-8-sig", newline="") as stream:
            return list(csv.DictReader(stream))

    ingredients = read_json(INVESTIGATION / "ingredients.json")
    catalog = read_json(INVESTIGATION / "supplier_catalog.json")
    candidates = read_csv(INVESTIGATION / "ingredient_supplier_candidates.csv")
    confirmations = read_json(REVIEW / "local_recipe_confirmations.json")
    reviewed = read_csv(BACKUP)
    accepted_mappings = read_csv(REVIEW / "accepted_ingredient_mappings.csv")
    product_evidence = read_csv(REVIEW / "product_evidence_confirmations.csv")
    ingredient_by_id = {str(row["Item ID"]): row for row in ingredients}
    require(len(ingredient_by_id) == len(ingredients), "Duplicate ingredient source IDs")
    by_product = defaultdict(list)
    catalog_by_row = {}
    for row in catalog:
        key = (str(row["Supplier ID"]), str(row["SKU#"]))
        by_product[key].append(row)
        catalog_by_row[str(row["_source_row"])] = row

    # Raw workbook hashes make the generated identities traceable beyond snapshots.
    for rows in (ingredients, catalog):
        for filename in {str(row["_source_file"]) for row in rows}:
            source = Path(filename)
            require((ROOT / source).is_file(), f"Missing original source {source}")
            files.add(source)

    links: dict[tuple[str, str, str], dict] = {}
    pack_evidence: dict[tuple[str, str], set[str]] = defaultdict(set)

    def add(iid: str, supplier: str, sku: str, status: str, ref: str,
            description: str | None = None, accepted_at: str | None = None) -> None:
        iid, supplier, sku = str(iid), str(supplier), str(sku)
        require(iid in ingredient_by_id, f"Unknown ingredient {iid}")
        require(bool(supplier and sku), f"Missing product key for {iid}")
        require((supplier, sku) in by_product, f"Unknown catalog product {supplier}/{sku}")
        if description:
            require(normalized(description) == normalized(ingredient_by_id[iid]["Name"]),
                    f"Conflicting ingredient description for {iid}")
        key = (iid, supplier, sku)
        link = links.setdefault(key, {
            "ingredientSourceId": iid, "supplier": supplier, "sku": sku,
            "mappingStatus": status, "sourceRefs": [], "operationsApproval": "Pending",
        })
        if status == "accepted":
            link["mappingStatus"] = "accepted"
        link["sourceRefs"].append(ref)
        if accepted_at and (not link.get("acceptedAt") or accepted_at > link["acceptedAt"]):
            link["acceptedAt"] = accepted_at

    # Candidate files contain descriptive guesses too; include exact catalog evidence only.
    for number, row in enumerate(candidates, start=2):
        if "exact_catalog_name_and_supplier_sku_candidate" not in row["evidence"].split("|"):
            continue
        iid, supplier, sku = row["ingredient_id"], row["supplier"], row["sku"]
        exact_rows = [catalog_by_row.get(ref) for ref in row["catalog_source_rows"].split("|")]
        exact_rows = [source for source in exact_rows if source
                      and source["Supplier ID"] == supplier
                      and normalized(source["Name"]) == normalized(row["ingredient_name"])
                      # Do not merge zero-prefixed supplier product identifiers.
                      and str(source["SKU#"]) == sku]
        require(bool(exact_rows), f"Invalid exact catalog evidence at candidate row {number}")
        add(iid, supplier, sku, "source_match",
            f"{INVESTIGATION / 'ingredient_supplier_candidates.csv'}:row:{number}",
            row["ingredient_name"])
        for source in exact_rows:
            links[(iid, supplier, sku)]["sourceRefs"].append(
                f"{source['_source_file']}:row:{source['_source_row']}")

    for number, row in enumerate(reviewed, start=2):
        if row["Decision"] != "same":
            continue
        add(row["Ingredient ID"], row["Supplier"], row["Supplier SKU"], "accepted",
            f"{BACKUP}:row:{number}", row["Ingredient Description"], row["Reviewed At UTC"])
        for fact in json.loads(row["Purchase Pack Facts JSON"]):
            if fact.get("dcPackQuantity") and fact.get("dcPackSize"):
                pack_evidence[(row["Supplier"], row["Supplier SKU"])].add(
                    f"{fact['dcPackQuantity']} x {fact['dcPackSize']}")

    # These JSON records preserve acceptances even where no complete recipe cost exists.
    for section in ("productEvidenceConfirmations", "recipeUnitConfirmations", "recipeQuantityInferences"):
        for row in confirmations.get(section, []):
            skus = row.get("supplierSkus") or str(row.get("supplierSku", "")).split("|")
            for sku in skus:
                add(row["ingredientId"], row.get("supplier", "Sysco"), sku, "accepted",
                    f"{REVIEW / 'local_recipe_confirmations.json'}#{section}/{row['id']}",
                    row.get("ingredientDescription"), row.get("acceptedAt", row.get("confirmedAt")))
                if section == "recipeUnitConfirmations" and row.get("catalogCaseCount"):
                    # The accepted individual-unit interpretation is explicit evidence;
                    # catalog reporting factors alone cannot establish an each count.
                    require(row["recipeUnit"] == "ea", "Unexpected accepted case-count unit")
                    pack_evidence[(row.get("supplier", "Sysco"), sku)].add(
                        f"{row['catalogCaseCount']} EA")
                if section == "recipeQuantityInferences" and row.get("caseBagCount") and row.get("bagWeightOz"):
                    pack_evidence[(row.get("supplier", "Sysco"), sku)].add(
                        f"{row['caseBagCount']} x {row['bagWeightOz']} OZ")

    config_mappings = {(str(row["ingredientId"]), str(row["supplierSku"])):
                       row for row in confirmations["ingredientMappingReview"]["mappings"]}
    csv_mappings = {(row["Ingredient ID"], row["Supplier SKU"]) for row in accepted_mappings}
    require(set(config_mappings) == csv_mappings, "Accepted mapping CSV/config disagree")
    for number, row in enumerate(accepted_mappings, start=2):
        iid, sku = row["Ingredient ID"], row["Supplier SKU"]
        require(row["Operations Approval"] == "Pending", "Unexpected Operations approval state")
        add(iid, "Sysco", sku, "accepted",
            f"{REVIEW / 'accepted_ingredient_mappings.csv'}:row:{number}",
            row["Recipe Description"], row["Accepted At UTC"])
        if row["Purchase Pack"]:
            pack_evidence[("Sysco", sku)].add(row["Purchase Pack"])

    # Financial columns are never copied. Single-product physical packs only;
    # multi-SKU price pools cannot be split by positional description matching.
    for number, row in enumerate(product_evidence, start=2):
        sku = row["SKU"]
        if "|" in sku:
            continue
        key = (row["Ingredient ID"], "Sysco", sku)
        require(key in links and links[key]["mappingStatus"] == "accepted",
                f"Product evidence has no accepted identity at row {number}")
        links[key]["sourceRefs"].append(f"{REVIEW / 'product_evidence_confirmations.csv'}:row:{number}")
        if row["Purchase Pack"]:
            pack_evidence[("Sysco", sku)].add(row["Purchase Pack"])

    product_metadata = {}
    for supplier, sku in {(key[1], key[2]) for key in links}:
        sources = sorted(by_product[(supplier, sku)], key=lambda row: (int(row["_source_row"]), row["Name"]))
        source = sources[0]
        require(bool(source.get("Name")), f"Unnamed catalog product {supplier}/{sku}")
        packs = pack_evidence[(supplier, sku)]
        if packs:
            pack = " | ".join(sorted(packs))
        elif unambiguous_catalog_pack(source):
            pack = f"{source['Packs per Case']} x {source['Pack Size']} {source.get('Base Unit') or ''}".strip()
        else:
            pack = None
        product_metadata[(supplier, sku)] = (source["Name"], pack, sources)

    result = []
    for key, link in sorted(links.items()):
        name, pack, sources = product_metadata[(key[1], key[2])]
        link["name"], link["pack"] = name, pack
        for source in sources:
            link["sourceRefs"].append(f"{source['_source_file']}:row:{source['_source_row']}")
        link["sourceRefs"] = sorted(set(link["sourceRefs"]))
        link["scope"] = (
            "Previously accepted local product identity; Operations approval is pending. "
            "This does not approve a price, portion, conversion or availability at every location."
            if link["mappingStatus"] == "accepted" else
            "Exact normalized ingredient/catalog name and source supplier SKU. "
            "Source relationship only; user and Operations approval are not established."
        )
        if key[0] == "1008":
            link["scope"] += " CAB beef has multiple products; existing recipe and location-specific costing rules remain separate."
        result.append(link)
    return {
        "brandKey": "mooyah",
        "sourceFiles": [{"filename": str(path), "sha256": hashlib.sha256((ROOT / path).read_bytes()).hexdigest()}
                        for path in sorted(files)],
        "links": result,
    }


def unambiguous_catalog_pack(source: dict) -> bool:
    """A reporting-unit conversion must never masquerade as physical pack size."""
    try:
        factor = Decimal(str(source.get("Base Units per Pack Unit")))
        quantity = Decimal(str(source.get("Packs per Case")))
        size = Decimal(str(source.get("Pack Size")))
    except (InvalidOperation, TypeError):
        return False
    physical_units = {"EA", "EACH", "CT", "OZ", "LB", "LBS", "FL OZ", "FLOZ", "ML", "L", "GAL", "QT", "HEAD"}
    return (factor == 1 and quantity.is_finite() and quantity > 0
            and size.is_finite() and size > 0
            and str(source.get("Base Unit") or "").upper() in physical_units)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    artifact = build()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(artifact, indent=2, ensure_ascii=False) + "\n")
    links = artifact["links"]
    print(json.dumps({"output": str(args.output), "links": len(links),
                      "ingredients": len({row['ingredientSourceId'] for row in links}),
                      "accepted": sum(row['mappingStatus'] == 'accepted' for row in links),
                      "sourceMatches": sum(row['mappingStatus'] == 'source_match' for row in links)}))


if __name__ == "__main__":
    main()
