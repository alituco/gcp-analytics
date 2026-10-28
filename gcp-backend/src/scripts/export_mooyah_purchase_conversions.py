"""Replay reviewed purchase conversions without changing prices or recipe portions.

The 2026-10-23 user instruction extends the saved vanilla density estimate to
the three reviewed Saputo equivalents. Other rules below reuse documented
serving yield or explicit package counts. Original purchase packs are retained.
Only an audited product-link delta is produced; the staging importer applies it.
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
CONFIRMATIONS = Path("scratch/cogs/mooyah/recipe_cost_review_2026-10-13/local_recipe_confirmations.json")
SPEC = Path("scratch/cogs/mooyah/purchase_conversions_2026-10-23/sources/gielow_z733_spec.pdf")
MODULE = Path(__file__).resolve().relative_to(ROOT)
D = Decimal


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def reviewed_rules(config):
    density = next(x for x in config["ingredientConversionInferences"]
                   if x["id"] == "vanilla-mix-1052-7087732-density-estimate-v1")
    if density.get("acceptedBy") != "User instruction in conversation" or density["adoptedDensityKgPerLitre"] != "1.10":
        raise ValueError("Saved density decision changed; review required")
    pack = density["purchasePack"]
    ounces = (D(pack["bagsPerCase"]) * D(pack["usGallonsPerBag"]) * D(pack["litresPerUsGallon"])
              * D(density["adoptedDensityKgPerLitre"]) * 1000 / D(density["gramsPerWeightOz"]))
    density_reason = ("Assumption — Ops pending: estimate vanilla liquid-mix density at 1.10 kg/L. "
                      "A 5-US-gallon case is approximately 734.395592 weight oz. "
                      "This is a generic density estimate, not a measured product specification; "
                      "recipe weight ounces are unchanged.")
    rules = [dict(ingredient="1052", supplier=supplier, sku=sku, pack=case_pack,
                  gtin="10079409012805", costingPack=f"1 x {ounces} OZ", reason=density_reason,
                  decision="vanilla-saputo-equivalents-density-estimate-20261023",
                  originalDecision=density["id"], extraSource=CONFIRMATIONS)
             for supplier, sku, case_pack in [
                 ("Ben E. Keith", "191258", "2 x 2.5 GAL"),
                 ("Gordon Food Service", "441631", "2 x 2.5 GA"),
                 ("Shamrock Foods", "5068241", "2 x 2.5 GL")]]
    jalapeno = next(x for x in config["ingredientPackConversionInferences"]
                    if x["id"] == "jalapeno-1089-6549511-usable-pack-weight-estimate-v1")
    if D(jalapeno["adoptedUsableWeightOzPerCase"]) != D(250) or not jalapeno.get("acceptedBy"):
        raise ValueError("Saved jalapeno yield decision changed; review required")
    rules.append(dict(ingredient="1089", supplier="Gordon Food Service", sku="489220", pack="4 x 1 GA",
                      gtin="00793569007336", costingPack="1 x 250 OZ",
                      reason="Assumption — Ops pending: infer 250 usable weight oz per four-gallon Gielow Z-733 case from 250 one-ounce servings. The matching manufacturer code and GTIN support the existing estimate; drained weight remains unconfirmed.",
                      decision="jalapeno-gielow-z733-serving-yield-20261023",
                      originalDecision=jalapeno["id"], extraSource=SPEC))
    rules.append(dict(ingredient="1053", supplier="Ben E. Keith", sku="102951", pack="40 x 6 OZ",
                      gtin="00025000080975", costingPack="40 x 1 EA",
                      reason="The source case contains 40 individual 6-oz apple juice boxes. One recipe each is one purchased box; no density or yield assumption is applied.",
                      decision="apple-juice-existing-linked-box-count-20261023",
                      originalDecision=None, extraSource=SOURCE))
    rules.append(dict(ingredient="1041", supplier="Ben E. Keith", sku="662110", pack="18 x 3.2 OZ",
                      gtin="10071100210047", costingPack="18 x 1 EA",
                      reason="The source case contains 18 individual 3.2-oz ranch seasoning packets. One recipe each is one packet; this conversion does not assume a prepared dressing yield.",
                      decision="ranch-existing-linked-packet-count-20261023",
                      originalDecision=None, extraSource=SOURCE))
    return rules


def supplier(dc):
    for prefix, name in [("BEN E. KEITH", "Ben E. Keith"), ("GORDON FOOD SERVICE", "Gordon Food Service"),
                         ("SHAMROCK", "Shamrock Foods")]:
        if dc.startswith(prefix):
            return name
    return None


def build(catalog, rows, config, snapshot_path):
    ingredients = {r["source_id"]: r for r in catalog}
    links, audit = [], []
    for rule in reviewed_rules(config):
        ingredient = ingredients[rule["ingredient"]]
        product = next(p for p in ingredient["products"] if p["supplier"] == rule["supplier"] and p["sku"] == rule["sku"])
        if product["pack"] != rule["pack"] or product["status"] not in {"accepted", "source_match"}:
            raise ValueError("Reviewed product pack or mapping changed")
        matched = [r for r in rows if supplier(r["Dc Name"]) == rule["supplier"] and r["DCPN"] == rule["sku"]
                   and f'{r["DC Product Pck Qty"]} x {r["DC Product Pck Sz"]}' == rule["pack"]]
        if not matched or any(not r["Transaction Day"].startswith("2025-")
                              or r["DC Product UPC"].zfill(14) != rule["gtin"] for r in matched):
            raise ValueError(f"Source year or identity differs for {rule['sku']}")
        eligible = [r for r in matched if r["DC Product UOM"] == "CS" and D(r["Total Cases"].replace(",", "")) > 0
                    and D(r["Total Purchases"].replace(",", "")) > 0]
        if not eligible:
            raise ValueError("No positive 2025 case purchases")
        original = product["source_data"]["links"][0]
        entry = {"ingredientSourceId": rule["ingredient"], "supplier": rule["supplier"], "sku": rule["sku"],
                 "name": product["name"], "pack": product["pack"], "mappingStatus": product["status"],
                 "costingPack": rule["costingPack"], "conversionReason": rule["reason"],
                 "scope": rule["reason"], "acceptedAt": "2026-10-23", "operationsApproval": "Pending",
                 "sourceRefs": sorted({f"{MODULE}#{rule['decision']}", f"{CONFIRMATIONS}#{rule['originalDecision'] or 'productEvidenceConfirmations'}",
                                       f"{snapshot_path}#{product['id']}", str(rule["extraSource"]),
                                       f"{SOURCE}:CSV:{matched[0]['source_row']}", f"{SOURCE}:CSV:{matched[-1]['source_row']}"})}
        if original.get("matchKind"):
            entry["matchKind"] = original["matchKind"]
        if original.get("storeIds"):
            entry["storeIds"] = original["storeIds"]
        links.append(entry)
        audit.append({**{k: str(v) if isinstance(v, Path) else v for k, v in rule.items()},
                      "matchingRows": len(matched), "positiveCaseRows": len(eligible),
                      "stores": len({r["Store"] for r in eligible}), "sourcePriceYear": 2025})
    return links, audit


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog-snapshot", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    if sha(ROOT / SOURCE) != SOURCE_SHA:
        raise ValueError("2025 source changed; re-review required")
    with (ROOT / SOURCE).open(encoding="utf-8-sig", newline="") as f:
        for _ in range(7):
            next(f)
        rows = [dict(r, source_row=n) for n, r in enumerate(csv.DictReader(f), 9) if r.get("CONCEPT") == "MOOYAH"]
    snapshot = args.catalog_snapshot.resolve().relative_to(ROOT)
    links, audit = build(json.loads(args.catalog_snapshot.read_text()), rows,
                         json.loads((ROOT / CONFIRMATIONS).read_text()), snapshot)
    files = {SOURCE, CONFIRMATIONS, MODULE, SPEC, snapshot}
    artifact = {"brandKey": "mooyah", "sourceFiles": [{"filename": str(p), "sha256": sha(ROOT / p)} for p in sorted(files)], "links": links}
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "recipe_catalog_product_links.json").write_text(json.dumps(artifact, indent=2) + "\n")
    (args.output_dir / "conversion_audit.json").write_text(json.dumps(audit, indent=2) + "\n")
    print(json.dumps({"links": len(links), "ingredients": len({r["ingredientSourceId"] for r in links}), "year": 2025}))


if __name__ == "__main__":
    main()
