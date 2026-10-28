"""Export four exact-product Tractor volume conversions; never write a database.

The historical purchasing export abbreviates these concentrate cartons as OZ.
Exact manufacturer case GTINs, the manufacturer's case yield and dilution, and
matching 32-FO distributor observations establish fluid volume for these products.
This is deliberately not a general rule converting weight ounces to fluid ounces.
Physical source packs, purchase amounts and recipe portions remain unchanged.
"""
from __future__ import annotations

import argparse
import copy
import csv
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SOURCE = Path("scratch/cogs/Product Analysis-1792081554868.csv")
SOURCE_SHA = "ac3add88cacaccb982238177524e13d42ccd28a94731af1722bce3fa79196c4a"
AUDIT = Path("scratch/cogs/mooyah/tractor_serving_estimate_2026-10-23/data_audit.json")
MODULE = Path(__file__).resolve().relative_to(ROOT)
DEFAULT_SNAPSHOT = Path("scratch/cogs/mooyah/purchase_conversions_2026-10-23/before_ingredients.json")
DEFAULT_OUTPUT = Path("scratch/cogs/mooyah/tractor_serving_estimate_2026-10-23/product_conversions")
PORTAL = "https://portal.drinktractor.com/products/product-spec-sheets"
SPEC_ROOT = Path("scratch/cogs/mooyah/investigation/2026-10-06/tractor_specs_2026-05-18")
SPECS = {
    "1054": {
        "name": "Farmer's Punch", "mpn": "9760", "caseGtin": "10860007779760",
        "unitUpc": "860007779763", "file": SPEC_ROOT / "farmers.png",
        "sha256": "aa704c058756414c068e4022ad77649593e77640373ebc48620be7780e64d073",
        "imageUrl": "https://cdn.shopify.com/s/files/1/0562/3732/6422/files/Screenshot_2026-05-20_at_11.47.48_AM.png?v=1779299465",
    },
    "1055": {
        "name": "Strawberry Dragonfruit", "mpn": "6555", "caseGtin": "10853600006555",
        "unitUpc": "853600006558", "file": SPEC_ROOT / "dragon.png",
        "sha256": "37cda785a4a76145dbd040b1a43e3e5f1d7641bb7cf0ac53efad2e3d4fa03d7c",
        "imageUrl": "https://cdn.shopify.com/s/files/1/0562/3732/6422/files/Screenshot_2026-05-20_at_11.49.20_AM.png?v=1779299465",
    },
}
RULES = (
    {"ingredient": "1054", "supplier": "Ben E. Keith", "sku": "185672"},
    {"ingredient": "1054", "supplier": "Shamrock Foods", "sku": "4902971"},
    {"ingredient": "1055", "supplier": "Ben E. Keith", "sku": "185671"},
    {"ingredient": "1055", "supplier": "Shamrock Foods", "sku": "4944311"},
)


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def supplier(value: str) -> str | None:
    for prefix, name in (("BEN E. KEITH", "Ben E. Keith"), ("SHAMROCK", "Shamrock Foods")):
        if value.startswith(prefix):
            return name
    return None


def valid_gtin(value: str) -> bool:
    if not value.isdigit() or len(value) not in {12, 14}:
        return False
    total = sum(int(char) * (3 if index % 2 == 0 else 1)
                for index, char in enumerate(reversed(value[:-1])))
    return (total + int(value[-1])) % 10 == 0


def positive(value: str) -> bool:
    try:
        number = Decimal(value.replace(",", ""))
    except InvalidOperation:
        return False
    return number.is_finite() and number > 0


def read_source(path: Path) -> list[dict]:
    # Retain every brand so the target-SKU identity gate can reject cross-brand
    # observations rather than silently admitting a supplier-SKU collision.
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream)
        for header in reader:
            if header and header[0] == "Transaction Day":
                break
        else:
            raise ValueError("Historical purchasing header is missing")
        rows = []
        for values in reader:
            if len(values) != len(header):
                if any(value.strip() for value in values) and values[0] != "Total":
                    raise ValueError(f"Malformed purchasing row {reader.line_num}")
                continue
            rows.append(dict(zip(header, values), source_row=reader.line_num))
        return rows


def build(catalog: list[dict], rows: list[dict], snapshot_path: str | Path):
    ingredients = {item["source_id"]: item for item in catalog}
    links, audits = [], []
    for rule in RULES:
        spec = SPECS[rule["ingredient"]]
        ingredient = ingredients.get(rule["ingredient"])
        if ingredient is None:
            raise ValueError("Reviewed ingredient is missing")
        products = [p for p in ingredient.get("products", [])
                    if p["supplier"] == rule["supplier"] and p["sku"] == rule["sku"]]
        if len(products) != 1:
            raise ValueError("Expected one existing reviewed supplier product")
        product = products[0]
        if product.get("status") != "accepted" or product.get("pack") != "12 x 32 OZ":
            raise ValueError("Reviewed product pack or accepted mapping changed")
        original_links = product.get("source_data", {}).get("links", [])
        if len(original_links) != 1:
            raise ValueError("Expected one original ingredient/product provenance link")
        original = original_links[0]
        if (original.get("ingredientSourceId") != rule["ingredient"]
                or original.get("supplier") != rule["supplier"] or original.get("sku") != rule["sku"]
                or original.get("mappingStatus") != "accepted"
                or original.get("pack") != "12 x 32 OZ"):
            raise ValueError("Original ingredient-product identity changed")

        matched = [row for row in rows if supplier(row.get("Dc Name", "")) == rule["supplier"]
                   and row.get("DCPN") == rule["sku"]]
        if not matched:
            raise ValueError(f"No source purchases for {rule['supplier']} {rule['sku']}")
        expected_dc_upc = spec["caseGtin"] if rule["supplier"] == "Ben E. Keith" else spec["unitUpc"]
        expected_dc_maker = "TRACTOR BEVERAGES INC" if rule["supplier"] == "Ben E. Keith" else "DOT FOODS"
        for row in matched:
            expected = {
                "CONCEPT": "MOOYAH", "Manufacturer": "TRACTOR BEVERAGE CO",
                "MPN": spec["mpn"], "UPC": spec["caseGtin"],
                "DC Product MFC": expected_dc_maker, "DC Product MPN": spec["mpn"],
                "DC Product UPC": expected_dc_upc, "DC Product Pck Qty": "12",
                "DC Product Pck Sz": "32 OZ", "DC Product UOM": "CS",
            }
            if any(row.get(key) != value for key, value in expected.items()):
                raise ValueError(f"Source brand, manufacturer, GTIN, MPN or pack changed for {rule['sku']}")
            if not row.get("Transaction Day", "").startswith("2025-"):
                raise ValueError("Only 2025 purchases may support this conversion")
            if not valid_gtin(row["UPC"]) or not valid_gtin(row["DC Product UPC"]):
                raise ValueError("Manufacturer or distributor GTIN check digit is invalid")
        eligible = [row for row in matched if positive(row.get("Total Cases", ""))
                    and positive(row.get("Total Purchases", ""))]
        if not eligible:
            raise ValueError("No positive 2025 case purchases")
        supported_stores = {row["Store"].split(":", 1)[0] for row in eligible}
        if not original.get("storeIds") or set(original["storeIds"]) != supported_stores:
            raise ValueError("Existing store scope differs from positive 2025 purchase evidence")
        decision = f"tractor-{rule['ingredient']}-{rule['sku']}-verified-fluid-volume-20261023"
        reason = (
            f"Manufacturer/GTIN-verified fluid volume: Tractor {spec['name']} SKU {spec['mpn']}, "
            f"case GTIN {spec['caseGtin']}, contains 12 concentrate cartons. The manufacturer specifies "
            "28.5 US gallons finished beverage per case at 8.5:1 water:concentrate, establishing "
            "32 concentrate fl oz per carton (384 fl oz per case). Exact-GTIN distributor observations "
            "independently use 12 x 32 FO. This conversion applies only to this verified product; "
            "the original 12 x 32 OZ purchase pack is retained. Serving quantities and recipe yields "
            "are separate decisions."
        )
        link = copy.deepcopy(original)
        link.update({
            "ingredientSourceId": rule["ingredient"], "supplier": rule["supplier"], "sku": rule["sku"],
            "name": product["name"], "pack": product["pack"], "mappingStatus": product["status"],
            "costingPack": "12 x 32 FL OZ", "conversionReason": reason,
            "scope": f"{original.get('scope', '')} {reason}".strip(),
            "sourceRefs": sorted(set(original.get("sourceRefs", [])) | {
                f"{MODULE}#{decision}", f"{AUDIT}#specs/{rule['ingredient']}",
                f"{snapshot_path}#{product['id']}", str(spec["file"]),
                *(f"{SOURCE}:CSV:{row['source_row']}" for row in matched),
            }),
        })
        links.append(link)
        audits.append({
            **rule, "decisionId": decision, "sourcePriceYear": 2025, "concept": "MOOYAH",
            "physicalPackPreserved": product["pack"], "costingPack": link["costingPack"],
            "caseGtin": spec["caseGtin"], "manufacturerMpn": spec["mpn"],
            "dcUpc": expected_dc_upc,
            "dcUpcNote": ("The distributor records the same 14-digit case GTIN."
                          if rule["supplier"] == "Ben E. Keith" else
                          "The distributor records the explicit 12-digit retail/carton UPC; the standard "
                          "manufacturer UPC is the exact 14-digit case GTIN. These are distinct package "
                          "identifiers with distinct check digits, not a zero-padding equivalence."),
            "manufacturerSpecPortal": PORTAL, "manufacturerSpecImageUrl": spec["imageUrl"],
            "manufacturerSpecLocalFile": str(spec["file"]), "manufacturerSpecSha256": spec["sha256"],
            "manufacturerSpecDate": "2026-05-18", "finishedGallonsPerCase": "28.5",
            "waterToConcentrate": "8.5:1", "concentrateFlOzPerCarton": "32",
            "matchingRows": len(matched), "positiveCaseRows": len(eligible),
            "sourceRows": [row["source_row"] for row in matched],
            "storeIds": link["storeIds"], "matchKind": link.get("matchKind"),
            "mappingStatus": link["mappingStatus"], "conversionReason": reason,
            "originalProductSourceDataSha256": hashlib.sha256(
                json.dumps(product["source_data"], sort_keys=True).encode()).hexdigest(),
            "limits": ["Only these four existing accepted ingredient-product links receive a conversion",
                       "No general weight-to-volume conversion is introduced",
                       "No purchase prices, purchase quantities, physical packs or source recipe quantities change",
                       "No lemonade ingredient 1042 conversion or yield is inferred",
                       "Original full provenance is retained in the hashed catalog snapshot and importer history"],
        })
    return links, audits


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog-snapshot", type=Path, default=ROOT / DEFAULT_SNAPSHOT)
    parser.add_argument("--output-dir", type=Path, default=ROOT / DEFAULT_OUTPUT)
    args = parser.parse_args()
    if sha(ROOT / SOURCE) != SOURCE_SHA:
        raise ValueError("Pinned purchasing source changed; re-review required")
    for spec in SPECS.values():
        if sha(ROOT / spec["file"]) != spec["sha256"]:
            raise ValueError("Pinned manufacturer specification image changed; re-review required")
    catalog = json.loads(args.catalog_snapshot.read_text())
    snapshot = args.catalog_snapshot.resolve().relative_to(ROOT)
    links, audits = build(catalog, read_source(ROOT / SOURCE), snapshot)
    # Keep all prior file/hash metadata so retained historical sourceRefs remain
    # resolvable. Their original bytes are also represented by the full snapshot.
    source_files = {}
    for item in catalog:
        for product in item.get("products", []):
            if any(product["supplier"] == r["supplier"] and product["sku"] == r["sku"] for r in RULES):
                for file in product["source_data"].get("sourceFiles", []):
                    old = source_files.get(file["filename"])
                    if old and old != file["sha256"]:
                        raise ValueError("Conflicting prior provenance source hashes")
                    source_files[file["filename"]] = file["sha256"]
    files = {SOURCE, MODULE, AUDIT, snapshot, *(s["file"] for s in SPECS.values())}
    for path in files:
        current_sha = sha(ROOT / path)
        if str(path) in source_files and source_files[str(path)] != current_sha:
            raise ValueError("New source conflicts with retained historical source hash")
        source_files[str(path)] = current_sha
    artifact = {"brandKey": "mooyah", "sourceFiles": [
        {"filename": filename, "sha256": digest} for filename, digest in sorted(source_files.items())],
        "links": links}
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "recipe_catalog_product_links.json").write_text(json.dumps(artifact, indent=2) + "\n")
    (args.output_dir / "conversion_audit.json").write_text(json.dumps(audits, indent=2) + "\n")
    print(json.dumps({"links": len(links), "ingredients": 2, "year": 2025,
                      "positiveCaseRows": sum(a["positiveCaseRows"] for a in audits)}))


if __name__ == "__main__":
    main()
