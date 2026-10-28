"""Create a reviewed, provisional avocado product-link delta; never write a DB.

This is an ingredient-equivalence and count estimate approved for use as an
estimate in the conversation. It is not an Operations-confirmed Sysco identity.
The physical 23-lb case and all source purchase prices remain unchanged.
"""
from __future__ import annotations

import argparse
import csv
from decimal import Decimal
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE = Path("scratch/cogs/Product Analysis-1792081554868.csv")
SOURCE_SHA = "ac3add88cacaccb982238177524e13d42ccd28a94731af1722bce3fa79196c4a"
AUDIT = Path("scratch/cogs/mooyah/ops_confirmations_2026-10-23/avocado_candidate_audit.json")
MODULE = Path(__file__).resolve().relative_to(ROOT)
DECISION = "avocado-1002-gfs-201383-sixty-fruit-estimate-20261023"
REASON = ("Assumption — Ops pending: whole ripe Hass avocado equivalent; estimate 60 fruit per "
          "23-lb case from both 2025 purchase descriptions. Source grade unspecified; "
          "not confirmed as Sysco #2 product.")
DC_IDENTIFIERS = {
    "GORDON FOOD SERVICE - PLANT CITY": {"14068"},
    "GORDON FOOD SERVICE - BRIGHTON": {"11230839"},
}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build(catalog, rows, snapshot_path):
    ingredient = next((i for i in catalog if i["source_id"] == "1002"), None)
    if not ingredient or ingredient["name"] != "Avocado Hass Ripe Fresh #2":
        raise ValueError("Source avocado ingredient changed; review required")
    for item in catalog:
        for product in item.get("products", []):
            if product["supplier"] == "Gordon Food Service" and product["sku"] == "201383":
                if product.get("pack") != "1 x 23 LB" or product["name"] != "AVOCADO HASS RIPE 60CT":
                    raise ValueError("Existing supplier product differs; review required")

    matched = [r for r in rows if r.get("DCPN") == "201383"
               and r.get("Dc Name", "").startswith("GORDON FOOD SERVICE")]
    if not matched:
        raise ValueError("No target supplier/SKU rows")
    for row in matched:
        expected = {
            "CONCEPT": "MOOYAH",
            "Product Desc": "AVOCADO HASS RIPE 60 CT",
            "DC Prod Desc": "AVOCADO HASS RIPE 60CT",
            "Pack Quantity": "1", "Pack Size": "23.0", "Pack UOM": "LB",
            "DC Product Pck Qty": "1", "DC Product Pck Sz": "23 LB",
            "DC Product UOM": "CS", "DC Product UPC": "57503017302139",
        }
        if any(row.get(key) != value for key, value in expected.items()):
            raise ValueError("Source brand, description, count, physical pack or UPC changed")
        dc = row["Dc Name"]
        if dc not in DC_IDENTIFIERS or row.get("DC Product MPN") not in DC_IDENTIFIERS[dc]:
            raise ValueError("Source distribution-center identity changed")
        if not row.get("Transaction Day", "").startswith("2025-"):
            raise ValueError("Only 2025 purchases are eligible")

    eligible = [r for r in matched if Decimal(r["Total Cases"].replace(",", "")) > 0
                and Decimal(r["Total Purchases"].replace(",", "")) > 0]
    if not eligible:
        raise ValueError("No positive Mooyah 2025 case purchases")
    store_ids = sorted({r["Store"].split(":", 1)[0] for r in eligible}, key=int)
    refs = sorted({f"{MODULE}#{DECISION}", f"{AUDIT}#candidates/201383",
                   f"{snapshot_path}#{ingredient['id']}",
                   *(f"{SOURCE}:CSV:{r['source_row']}" for r in matched)})
    link = {
        "ingredientSourceId": "1002", "supplier": "Gordon Food Service", "sku": "201383",
        "name": "AVOCADO HASS RIPE 60CT", "pack": "1 x 23 LB", "costingPack": "60 x 1 EA",
        "mappingStatus": "accepted", "matchKind": "ingredient_equivalent",
        "operationsApproval": "Pending", "acceptedAt": "2026-10-23",
        "conversionReason": REASON, "scope": REASON, "storeIds": store_ids,
        "sourceRefs": refs,
    }
    audit = {
        "decisionId": DECISION, "brand": "MOOYAH", "sourcePriceYear": 2025,
        "ingredientSourceId": "1002", "supplier": "Gordon Food Service", "sku": "201383",
        "sourcePhysicalPack": "1 x 23 LB", "estimatedCostingPack": "60 x 1 EA",
        "conversionReason": REASON, "operationsApproval": "Pending",
        "matchingSourceRows": len(matched), "positiveCaseRows": len(eligible), "storeIds": store_ids,
        "sourceUPCs": sorted({r["DC Product UPC"] for r in matched}),
        "sourceDCs": sorted({r["Dc Name"] for r in matched}),
        "sourceRows": sorted(r["source_row"] for r in matched),
        "purchaseDates": [min(r["Transaction Day"][:10] for r in eligible),
                          max(r["Transaction Day"][:10] for r in eligible)],
        "limits": ["60 fruit is a description-based estimate, not an Operations-confirmed yield",
                   "Whole ripe Hass equivalence; source grade is unspecified",
                   "No exact Sysco product identity is claimed", "No other brand or product is included",
                   "Original purchase amounts, case quantities and physical pack are preserved"],
    }
    return link, audit


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog-snapshot", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    if sha(ROOT / SOURCE) != SOURCE_SHA:
        raise ValueError("Pinned 2025 purchasing source changed; review required")
    with (ROOT / SOURCE).open(encoding="utf-8-sig", newline="") as f:
        for _ in range(7):
            next(f)
        # Keep all brands here: the target-SKU gate explicitly rejects cross-brand records.
        rows = [dict(r, source_row=n) for n, r in enumerate(csv.DictReader(f), 9)]
    snapshot = args.catalog_snapshot.resolve().relative_to(ROOT)
    link, audit = build(json.loads(args.catalog_snapshot.read_text()), rows, snapshot)
    files = {SOURCE, MODULE, AUDIT, snapshot}
    artifact = {"brandKey": "mooyah", "sourceFiles": [
        {"filename": str(p), "sha256": sha(ROOT / p)} for p in sorted(files)], "links": [link]}
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "recipe_catalog_product_links.json").write_text(json.dumps(artifact, indent=2) + "\n")
    (args.output_dir / "conversion_audit.json").write_text(json.dumps(audit, indent=2) + "\n")
    print(json.dumps({"links": 1, "ingredient": "1002", "year": 2025,
                      "positiveCaseRows": audit["positiveCaseRows"], "storeIds": audit["storeIds"]}))


if __name__ == "__main__":
    main()
