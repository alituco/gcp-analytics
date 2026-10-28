#!/usr/bin/env python3
"""Export reviewed 2025 supplier links and missing costs for the local child DB.

Generate only: no database/network calls, source exports and base artifacts stay
unchanged. Validate/import the generated products and costs using the existing
staging-only importers with --links-file/--costs-file, respectively.
"""
from collections import Counter
import argparse
import csv
import json
from pathlib import Path

from export_mooyah_product_links import build as build_products
from export_mooyah_recipe_costs import ROOT, build as build_costs, sha256
from mooyah_historical_purchases import build_historical_candidates, IDENTITY_REVIEWS, IDENTITY_REVIEWS_FILE
from mooyah_historical_product_links import extend_product_links, build_audit
from mooyah_historical_costs import extend_costs, POLICY

DEFAULT_OUTPUT = ROOT / "scratch/cogs/mooyah/historical_purchase_recovery_2026-10-16"


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def write_csv(path, rows, columns):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        writer.writerows({field: json.dumps(row.get(field), ensure_ascii=False) if isinstance(row.get(field), (dict, list))
                         else row.get(field) for field in columns} for row in rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--reviewed-products-only", action="store_true",
                        help="Export only explicitly reviewed identity additions; do not generate or replace recipe costs.")
    args = parser.parse_args()
    if args.reviewed_products_only and args.output_dir is None:
        parser.error("--reviewed-products-only requires a separate --output-dir")
    args.output_dir = args.output_dir or DEFAULT_OUTPUT
    historical = build_historical_candidates()
    if args.reviewed_products_only:
        keys = {(row["ingredientSourceId"], row["supplier"], row["sku"]) for row in IDENTITY_REVIEWS["matches"]}
        selected = [row for row in historical["acceptedLinks"]
                    if (row["ingredientSourceId"], row["supplier"], row["sku"]) in keys]
        if len(selected) != len(keys):
            raise ValueError("A reviewed historical identity no longer passes the source checks")
        products = extend_product_links({"brandKey": "mooyah", "sourceFiles": [], "links": []},
                                        {**historical, "acceptedLinks": selected})
        output = args.output_dir.resolve()
        protected = {(ROOT / source["filename"]).resolve() for source in products["sourceFiles"]}
        if any(output / name in protected for name in ("recipe_catalog_product_links.json", "identity_review_audit.json")):
            raise ValueError("Output would overwrite source evidence")
        existing = output / "recipe_catalog_product_links.json"
        if existing.exists():
            prior = json.loads(existing.read_text())
            prior_keys = {(row["ingredientSourceId"], row["supplier"], row["sku"]) for row in prior["links"]}
            if prior_keys != keys:
                raise ValueError("Reviewed identity additions cannot overwrite a different or full product artifact")
        output.mkdir(parents=True, exist_ok=True)
        write_json(output / "recipe_catalog_product_links.json", products)
        write_json(output / "identity_review_audit.json", {
            "review": IDENTITY_REVIEWS, "reviewFile": str(IDENTITY_REVIEWS_FILE),
            "acceptedLinks": selected, "operationsApproval": "Pending",
            "scope": "Add these identities through the product importer, then reimport purchase history. Existing product links and saved recipe costs are preserved.",
            "sourceFilesModified": False, "databaseCalls": False,
        })
        print(json.dumps({"mode": "reviewed-products-only", "products": len(selected),
                          "output": str(output), "recipeCostsChanged": False}, indent=2))
        return
    baseline_products, baseline_costs = build_products(), build_costs()
    products = extend_product_links(baseline_products, historical)
    costs = extend_costs(baseline_costs, historical)
    audit = build_audit(baseline_products, historical)
    changes = costs["evidence"]["historicalRecovery"]["changedSnapshots"]
    output = args.output_dir.resolve()
    output.mkdir(parents=True, exist_ok=True)
    protected = {(ROOT / source["filename"]).resolve() for source in products["sourceFiles"] + costs["sourceFiles"]}
    for name in ["recipe_catalog_product_links.json", "recipe_catalog_costs.json", "recovery_audit.json",
                 "product_mapping_audit.csv", "purchase_identity_checks.csv", "selected_purchase_prices.csv", "recipe_costs_recovered.csv", "held_price_matches.csv"]:
        if output / name in protected:
            raise ValueError("Output would overwrite source evidence")
    write_json(output / "recipe_catalog_product_links.json", products)
    write_json(output / "recipe_catalog_costs.json", costs)
    write_csv(output / "product_mapping_audit.csv", historical.get("acceptedLinks", []),
        ["ingredientSourceId", "supplier", "sku", "name", "pack", "storeIds", "mappingStatus", "acceptedAt", "operationsApproval", "originalSyscoLinks", "sourceRefs"])
    write_csv(output / "purchase_identity_checks.csv", historical["candidateGroups"],
        ["storeId", "ingredientId", "ingredientName", "supplier", "dc", "sku", "productNames", "pack", "upcs", "date",
         "identityStatus", "reviewReasons", "pricingStatus", "pricingReviewReasons", "operationsApproval", "originalSyscoLinks", "sourceRefs"])
    write_csv(output / "selected_purchase_prices.csv", historical["selectedRates"],
        ["storeId", "ingredientId", "supplier", "dcs", "skus", "productNames", "date", "caseCapacity", "baseUnit", "unitCost", "identityStatus", "operationsApproval", "sourceRefs"])
    write_csv(output / "recipe_costs_recovered.csv", changes,
        ["recipeType", "recipeSourceId", "recipeName", "locationId", "previousStatus", "status", "totalCost", "purchasePeriod"])
    groups = {group["matchId"]: group for group in historical["candidateGroups"]}
    held = [{**row, "supplier": sorted({groups[mid]["supplier"] for mid in row["matchIds"]}),
             "skus": sorted({groups[mid]["sku"] for mid in row["matchIds"]})} for row in historical.get("heldRates", [])]
    write_csv(output / "held_price_matches.csv", held,
        ["storeId", "ingredientId", "supplier", "skus", "date", "reviewReasons", "sourceRefs"])
    before_good = {(row["recipeType"], row["recipeSourceId"]) for row in baseline_costs["recipes"] if row["status"] == "supported"}
    after_good = {(row["recipeType"], row["recipeSourceId"]) for row in costs["recipes"] if row["status"] == "supported"}
    summary = {"policy": POLICY, "sourceAudit": historical["audit"], "productAudit": audit,
        "baselineSnapshots": len(baseline_costs["recipes"]), "resultSnapshots": len(costs["recipes"]),
        "recoveredSnapshots": len(changes), "recoveredStatuses": dict(Counter(row["status"] for row in changes)),
        "goodDefinitionsBefore": dict(Counter(kind for kind, _ in before_good)),
        "goodDefinitionsAfter": dict(Counter(kind for kind, _ in after_good)),
        "newGoodDefinitions": sorted(after_good - before_good), "issues": historical.get("issues", []),
        "artifactHashes": {name: sha256(output / name) for name in ["recipe_catalog_product_links.json", "recipe_catalog_costs.json"]},
        "sourceFilesModified": False, "databaseCalls": False, "networkCalls": False}
    write_json(output / "recovery_audit.json", summary)
    print(json.dumps({key: value for key, value in summary.items() if key not in {"issues", "productAudit", "sourceAudit"}}, indent=2))


if __name__ == "__main__":
    main()
