"""Traceable historical Mooyah purchases; no database or network access.

Identity acceptance is limited to UPC, literal case pack, manufacturer/product
number and compatible descriptions. It never resolves a recipe portion, density,
prep yield or Operations approval. Prices use the latest positive observation,
holding a location/ingredient when that observation is invalid or ambiguous.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation, localcontext
import hashlib
import json
from pathlib import Path
import re
import csv
import sys


ROOT = Path(__file__).resolve().parents[3]
HISTORICAL_FILE = Path("scratch/cogs/Product Analysis-1792081554868.csv")
BASE = Path("scratch/cogs/mooyah")
INVESTIGATION = BASE / "investigation/2026-10-06"
ACCEPTED_AT = "2026-10-16"
IDENTITY_REVIEWS_FILE = Path("gcp-backend/src/scripts/mooyah_historical_identity_reviews.json")
IDENTITY_REVIEWS = json.loads((ROOT / IDENTITY_REVIEWS_FILE).read_text())
ACCEPTANCE_REASON = (
    "User requested supported historical product matches and cost recovery in the "
    "local child database. Identity and dated purchasing evidence only; recipe "
    "quantities, conversions, portions and Operations approval remain separate."
)
PLACEHOLDERS = {"", "0", "UNKNOWN", "UNDEFINED", "NOTASSIGNED", "NA", "NONE", "NULL"}
GENERIC_MANUFACTURERS = PLACEHOLDERS | {"PACKER", "PRODUCE", "DOTFOODS", "SYSCO"}
LEGAL_WORDS = {"THE", "INC", "INCORPORATED", "CO", "COMPANY", "CORP", "CORPORATION", "LLC", "LTD"}
GENERIC_DESCRIPTION_WORDS = {
    "SAUCE", "SYRUP", "MIX", "BASE", "DRINK", "FOOD", "PRODUCT", "PACK", "CASE", "AND",
    "WITH", "ORIG", "ORIGINAL", "FRESH", "FROZEN", "FRZ", "FZ", "RAW", "COOKED", "REFRIG",
    "OZ", "LB", "GAL", "LTR", "CT", "EA", "CS", "PLAS", "JUG", "BAG", "BIB", "BULK",
}


def normalized(value: str | None) -> str:
    return re.sub(r"[^A-Z0-9]", "", (value or "").upper())


def normalized_sku(value: str) -> str:
    # Used only to find the legacy numeric representation, never as a new ID.
    return str(int(value)) if value.isdigit() else value


def valid_upc(value: str | None) -> str | None:
    value = (value or "").strip()
    if (not value.isdigit() or len(value) not in {12, 13, 14}
            or value.startswith("99999") or len(set(value)) == 1):
        return None
    total = sum(int(char) * (3 if index % 2 == 0 else 1)
                for index, char in enumerate(reversed(value[:-1])))
    return value.zfill(14) if (total + int(value[-1])) % 10 == 0 else None


def manufacturer(value: str | None) -> str | None:
    words = re.findall(r"[A-Z0-9]+", (value or "").upper())
    result = "".join(word for word in words if word not in LEGAL_WORDS)
    return result if result not in GENERIC_MANUFACTURERS else None


def manufacturer_pairs(row: dict) -> set[tuple[str, str]]:
    result = set()
    for maker_field, mpn_field in (("Manufacturer", "MPN"), ("DC Product MFC", "DC Product MPN")):
        maker, mpn = manufacturer(row.get(maker_field)), normalized(row.get(mpn_field))
        if maker and mpn not in PLACEHOLDERS:
            result.add((maker, mpn))
    return result


def case_pack(row: dict) -> tuple[str, str] | None:
    try:
        quantity = Decimal(row.get("DC Product Pck Qty", ""))
    except InvalidOperation:
        return None
    if not quantity.is_finite() or quantity <= 0:
        return None
    size = re.sub(r"\s+", "", row.get("DC Product Pck Sz", "")).upper()
    return (format(quantity.normalize(), "f"), size) if size else None


def upcs(row: dict) -> set[str]:
    return set(filter(None, (valid_upc(row.get("UPC")), valid_upc(row.get("DC Product UPC")))))


def descriptions(row: dict) -> str:
    return " ".join(str(row.get(key) or "") for key in ("Product Desc", "DC Product Desc", "DC Prod Desc"))


def product_states(row: dict) -> set[str]:
    words = set(re.findall(r"[A-Z0-9]+", descriptions(row).upper()))
    result = set()
    if words & {"FROZEN", "FRZ", "FZ"}:
        result.add("frozen")
    if words & {"FRESH", "FRSH", "REFRIG", "REFRIGERATED", "CHILLED"}:
        result.add("fresh")
    if words & {"RAW", "UNCOOKED"}:
        result.add("raw")
    if words & {"COOKED", "PRECOOKED", "PRCK", "FC", "PRECOOK"}:
        result.add("cooked")
    return result


def state_conflict(a: dict, b: dict) -> bool:
    left, right = product_states(a), product_states(b)
    return any((first in left and second in right) or (second in left and first in right)
               for first, second in (("fresh", "frozen"), ("raw", "cooked")))


def description_supported(a: dict, b: dict) -> bool:
    first, second = normalized(a.get("Product Desc")), normalized(b.get("Product Desc"))
    if first not in PLACEHOLDERS and first == second:
        return True
    def tokens(row):
        return {word for word in re.findall(r"[A-Z]+", descriptions(row).upper())
                if len(word) >= 3 and word not in GENERIC_DESCRIPTION_WORDS
                and word not in PLACEHOLDERS}
    return bool(tokens(a) & tokens(b))


def supplier_family(dc: str) -> str:
    for prefix, family in (("BEN E. KEITH", "Ben E. Keith"), ("GORDON FOOD SERVICE", "Gordon Food Service"),
                           ("SHAMROCK", "Shamrock Foods"), ("SYSCO", "Sysco")):
        if dc.upper().startswith(prefix):
            return family
    return dc.strip()


def store_id(label: str) -> str | None:
    match = re.search(r"MOOYAH[.\s]*(\d+)", label, re.I)
    return str(int(match[1])) if match else None


def reference(row: dict) -> str:
    return f"{row['_source_file']}:{row.get('_source_sheet', 'CSV')}:{row['_source_row']}"


def decimal_text(value: Decimal) -> str:
    return format(value, "f")


def physical_rules():
    sys.dont_write_bytecode = True
    directory = str(ROOT / INVESTIGATION)
    if directory not in sys.path:
        sys.path.insert(0, directory)
    from build_menu_cost_review import capacity, eligibility
    return capacity, eligibility


def observation_date(row: dict) -> str | None:
    try:
        return date.fromisoformat(row.get("Transaction Day", "").split(":", 1)[0]).isoformat()
    except ValueError:
        return None


def read_historical(path: Path, source_file: str):
    """Stream branded rows and preserve the actual CSV row and distributor SKU."""
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream)
        for header in reader:
            if header and header[0] == "Transaction Day":
                break
        else:
            raise ValueError("Historical CSV is missing its Transaction Day header")
        required = {"CONCEPT", "Store", "DCPN", "Dc Name", "DC Prod Desc", "UPC", "Total Cases",
                    "Total Purchases", "Avg Price Per Case", "DC Product UOM", "DC Product Pck Qty", "DC Product Pck Sz"}
        if not required <= set(header):
            raise ValueError("Historical CSV is missing required purchasing columns")
        for values in reader:
            if len(values) != len(header):
                if any(value.strip() for value in values) and (not values or values[0] != "Total"):
                    raise ValueError(f"Malformed historical CSV row {reader.line_num}")
                continue
            row = dict(zip(header, values))
            if row["CONCEPT"].strip().upper() != "MOOYAH":
                continue
            yield {**row, "_source_file": source_file, "_source_sheet": "CSV", "_source_row": reader.line_num}


def _reviewed_identity(row: dict, anchors: list[dict], reasons: set[str]):
    """Resolve only an explicitly reviewed pair; never relax general matching."""
    matches, review_ids = [], set()
    for review in IDENTITY_REVIEWS["matches"]:
        if (supplier_family(row.get("Dc Name", "")), row.get("DCPN")) != (review["supplier"], review["sku"]):
            continue
        if not reasons or not reasons <= set(review["allowedReviewReasons"]):
            continue
        expected_pack = case_pack({"DC Product Pck Qty": review["packQuantity"],
                                   "DC Product Pck Sz": review["packSize"]})
        expected_upc = valid_upc(review["upc"])
        expected_maker = manufacturer(review["manufacturer"])
        if (not expected_upc or valid_upc(row.get("UPC")) != expected_upc
                or manufacturer(row.get("Manufacturer")) != expected_maker
                or normalized(row.get("MPN")) != normalized(review["mpn"])
                or case_pack(row) != expected_pack
                or (review.get("requiredState") and review["requiredState"] not in product_states(row))):
            continue
        for anchor in anchors:
            old, link = anchor["row"], anchor["link"]
            if (link["ingredientSourceId"], link["sku"]) != (review["ingredientSourceId"], review["anchorSku"]):
                continue
            if (valid_upc(old.get("UPC")) != expected_upc
                    or manufacturer(old.get("Manufacturer")) != expected_maker
                    or normalized(old.get("MPN")) != normalized(review["anchorMpn"])
                    or case_pack(old) != expected_pack
                    or state_conflict(row, old) or not description_supported(row, old)):
                continue
            matches.append(anchor)
            review_ids.add(review["id"])
    return matches, review_ids


def _identity(row: dict, anchors: list[dict]) -> tuple[list[dict], list[str], list[str]]:
    reasons, notes, accepted = set(), set(), []
    matching_upc = [anchor for anchor in anchors if upcs(row) & upcs(anchor["row"])]
    if not matching_upc:
        return [], ["missing_or_changed_upc"], []
    if len({anchor["link"]["ingredientSourceId"] for anchor in matching_upc}) > 1:
        reasons.add("ambiguous_upc_ingredient_mapping")
    compatible_pack = [anchor for anchor in matching_upc if case_pack(row) == case_pack(anchor["row"])]
    if not compatible_pack:
        reasons.add("changed_or_invalid_case_pack")
    master_identities = set()
    for anchor in compatible_pack:
        old = anchor["row"]
        maker, mpn = manufacturer(old.get("Manufacturer")), normalized(old.get("MPN"))
        if maker and mpn not in PLACEHOLDERS:
            master_identities.add((maker, mpn))
    if len(master_identities) > 1:
        reasons.add("ambiguous_upc_manufacturer_mapping")
    # Opposing explicit states on any same-pack source alias make that UPC
    # ambiguous; omission of a state is not evidence of its opposite.
    if any(state_conflict(row, anchor["row"]) for anchor in compatible_pack):
        reasons.add("contradictory_product_state")
    for anchor in compatible_pack:
        old = anchor["row"]
        old_master_upc, new_master_upc = valid_upc(old.get("UPC")), valid_upc(row.get("UPC"))
        if old_master_upc and new_master_upc and old_master_upc != new_master_upc:
            reasons.add("master_upc_conflict")
        if not manufacturer_pairs(row) & manufacturer_pairs(old):
            continue
        if not description_supported(row, old):
            continue
        accepted.append(anchor)
        old_dc, new_dc = valid_upc(old.get("DC Product UPC")), valid_upc(row.get("DC Product UPC"))
        if old_dc and new_dc and old_dc != new_dc:
            notes.add("dc_upc_differs_master_identity_and_case_pack_match")
    if not accepted and compatible_pack:
        if not any(manufacturer_pairs(row) & manufacturer_pairs(anchor["row"]) for anchor in compatible_pack):
            reasons.add("manufacturer_or_mpn_not_verified")
        else:
            reasons.add("description_not_verified")
    reviewed, review_ids = _reviewed_identity(row, matching_upc, reasons)
    if reviewed:
        return reviewed, [], sorted(notes | {f"reviewed_identity:{review_id}" for review_id in review_ids})
    return accepted, sorted(reasons), sorted(notes)


def analyze_historical_rows(rows, links: list[dict], ingredients: dict, existing_purchases: list[dict],
                            *, source_file: str = str(HISTORICAL_FILE)) -> dict:
    """Pure aggregation entry point used by fixture tests and the file builder.

    Keeps latest positive observations per store/product, not the full CSV.
    A product discovered later in the file still checks its earlier/later rows.
    """
    capacity, eligibility = physical_rules()
    by_sku, by_upc = defaultdict(list), defaultdict(list)
    for link in links:
        if link["supplier"] == "Sysco":
            by_sku[normalized_sku(link["sku"])].append(link)
    for old in existing_purchases:
        if not old.get("DC Name", "").upper().startswith("SYSCO"):
            continue
        for link in by_sku[normalized_sku(old["DCPN"])]:
            for code in upcs(old):
                by_upc[code].append({"row": old, "link": link})
    product_anchors, latest, undated = defaultdict(dict), {}, defaultdict(list)
    credits, counts = [], Counter()
    observed = Counter()
    for row in rows:
        counts["mooyahRows"] += 1
        sid = store_id(row.get("Store", ""))
        if sid is None:
            counts["unresolvedStoreRows"] += 1
            continue
        family, sku = supplier_family(row["Dc Name"]), row["DCPN"]
        product_key = family, sku
        key = sid, family, sku
        observed[key] += 1
        for code in upcs(row):
            for anchor in by_upc.get(code, []):
                identity = anchor["link"]["ingredientSourceId"], anchor["link"]["sku"], reference(anchor["row"])
                product_anchors[product_key][identity] = anchor
        try:
            quantity, spend = Decimal(row["Total Cases"]), Decimal(row["Total Purchases"])
            finite = quantity.is_finite() and spend.is_finite()
        except (InvalidOperation, KeyError):
            quantity = spend = Decimal(0)
            finite = False
        if finite and (quantity <= 0 or spend <= 0):
            credits.append(row)
            counts["creditOrZeroRows"] += 1
            continue
        stamp = observation_date(row)
        if stamp is None or not ("2025-01-01" <= stamp <= "2025-12-31"):
            undated[key].append(row)
            continue
        previous = latest.get(key)
        if previous is None or stamp > previous[0]:
            latest[key] = (stamp, [row])
        elif stamp == previous[0]:
            previous[1].append(row)
    groups, pair_groups = [], defaultdict(list)
    for sid, family, sku in sorted(set(latest) | set(undated)):
        stamp, latest_rows = latest.get((sid, family, sku), ("", undated[sid, family, sku]))
        anchors = list(product_anchors.get((family, sku), {}).values())
        if not anchors:
            continue
        target_ids = sorted({anchor["link"]["ingredientSourceId"] for anchor in anchors}, key=int)
        for iid in target_ids:
            local_anchors = [anchor for anchor in anchors if anchor["link"]["ingredientSourceId"] == iid]
            reasons, notes, matched, row_proofs = set(), set(), [], []
            if len(target_ids) > 1:
                reasons.add("ambiguous_historical_supplier_sku_mapping")
            if undated.get((sid, family, sku)):
                reasons.add("undated_positive_observation")
            if len({case_pack(row) for row in latest_rows}) > 1:
                reasons.add("same_date_incompatible_case_packs")
            for row in latest_rows:
                accepted, identity_reasons, identity_notes = _identity(row, local_anchors)
                reasons.update(identity_reasons)
                notes.update(identity_notes)
                matched.extend(accepted)
                alternatives = []
                for anchor in accepted:
                    alias = {**row, "DC Name": row["Dc Name"], "DC Product Desc": row["DC Prod Desc"],
                             "DCPN": anchor["link"]["sku"]}
                    try:
                        amount, basis, explanation = capacity(alias, iid, ingredients[iid]["Unit Type"])
                        status, why = eligibility(alias, amount)
                    except (InvalidOperation, ValueError, KeyError, ZeroDivisionError):
                        amount, basis, explanation, status, why = None, "invalid_numeric_source", "", "invalid_numeric_source", "Invalid purchase number."
                    alternatives.append((amount, basis, explanation, status, why, anchor["link"]["sku"]))
                good = [option for option in alternatives if option[3] == "eligible"]
                capacities = {option[0] for option in good}
                if len(capacities) > 1:
                    reasons.add("ambiguous_alias_case_conversion")
                    good = []
                option = sorted(good, key=lambda value: value[5])[0] if good else (alternatives[0] if alternatives else None)
                row_proofs.append({"row": row, "capacity": option[0] if option else None,
                                   "basis": option[1] if option else None, "conversionAliasSku": option[5] if option else None,
                                   "billingStatus": option[3] if option else "identity_unresolved",
                                   "billingReason": option[4] if option else "Product identity is unresolved."})
            originals = {}
            for anchor in matched or local_anchors:
                link = anchor["link"]
                item = originals.setdefault(link["sku"], {"supplier": "Sysco", "sku": link["sku"],
                    "mappingStatus": link["mappingStatus"], "sourceRefs": list(link.get("sourceRefs", [])), "matchedSourceRefs": []})
                item["matchedSourceRefs"].append(reference(anchor["row"]))
            for item in originals.values():
                item["matchedSourceRefs"] = sorted(set(item["matchedSourceRefs"]))
            identity_status = "needs_review" if reasons else "accepted_historical_crosswalk"
            review_ids = sorted(note.split(":", 1)[1] for note in notes if note.startswith("reviewed_identity:"))
            billing_reasons = sorted({proof["billingStatus"] for proof in row_proofs if proof["billingStatus"] != "eligible"})
            first = latest_rows[0]
            signature = {"storeId": sid, "ingredientId": iid, "supplier": family, "sku": sku,
                         "sourceRefs": sorted(reference(row) for row in latest_rows)}
            match_id = "historical-" + hashlib.sha256(json.dumps(signature, sort_keys=True).encode()).hexdigest()[:20]
            group = {**signature, "matchId": match_id, "ingredientName": ingredients[iid]["Name"],
                "baseUnit": ingredients[iid]["Unit Type"], "dc": first["Dc Name"], "dcs": sorted({row["Dc Name"] for row in latest_rows}),
                "skus": [sku], "productName": first["DC Prod Desc"], "productNames": sorted({row["DC Prod Desc"] for row in latest_rows}),
                "pack": f"{first['DC Product Pck Qty']} x {first['DC Product Pck Sz']}",
                "packQuantity": first["DC Product Pck Qty"], "packSize": first["DC Product Pck Sz"],
                "upcs": sorted(set().union(*(upcs(row) for row in latest_rows))), "date": stamp,
                "sourceRows": [row["_source_row"] for row in latest_rows], "sourceRow": first, "rows": latest_rows,
                "originalSyscoLinks": list(originals.values()), "identityStatus": identity_status,
                "reviewReasons": sorted(reasons), "auditNotes": sorted(notes),
                "identityReviewIds": review_ids,
                "pricingStatus": "eligible" if not reasons and not billing_reasons else "held",
                "pricingReviewReasons": billing_reasons, "caseCapacity": decimal_text(row_proofs[0]["capacity"]) if row_proofs[0]["capacity"] is not None else None,
                "conversionChecks": [{key: decimal_text(value) if isinstance(value, Decimal) else value
                                      for key, value in proof.items() if key != "row"} for proof in row_proofs],
                "conversionAliasScope": "Legacy Sysco SKU is used only for the supported same-product physical conversion; actual historical supplier and SKU are preserved.",
                "observedRowCount": observed[sid, family, sku], "acceptedBy": "User instruction in conversation",
                "acceptedAt": IDENTITY_REVIEWS["reviewedAt"] if review_ids else ACCEPTED_AT,
                "acceptanceReason": ACCEPTANCE_REASON, "operationsApproval": "Pending"}
            groups.append(group)
            pair_groups[sid, iid].append(group)
    selected, held = [], []
    for (sid, iid), available in sorted(pair_groups.items()):
        stamp = max(group["date"] for group in available)
        chosen = [group for group in available if group["date"] == stamp]
        reasons = {reason for group in chosen for reason in group["reviewReasons"] + group["pricingReviewReasons"]}
        if any("undated_positive_observation" in group["reviewReasons"] for group in available):
            reasons.add("undated_positive_observation")
        if len({group["supplier"] for group in chosen}) > 1:
            reasons.add("same_date_multiple_suppliers")
        if len(chosen) > 1:
            shared_upcs = set.intersection(*(set(group["upcs"]) for group in chosen))
            if not shared_upcs or len({case_pack(group["sourceRow"]) for group in chosen}) > 1:
                reasons.add("same_date_incompatible_products")
        if reasons:
            held.append({"storeId": sid, "ingredientId": iid, "date": stamp, "reviewReasons": sorted(reasons),
                         "matchIds": [group["matchId"] for group in chosen],
                         "sourceRefs": sorted({ref for group in chosen for ref in group["sourceRefs"]})})
            continue
        # Deduplicate physical source rows when several legacy aliases agree.
        invoice_rows = {reference(row): (row, Decimal(group["conversionChecks"][index]["capacity"]))
                        for group in chosen for index, row in enumerate(group["rows"])}
        with localcontext() as context:
            context.prec = 32
            spend = sum((Decimal(row["Total Purchases"]) for row, _ in invoice_rows.values()), Decimal(0))
            quantity = sum((Decimal(row["Total Cases"]) * amount for row, amount in invoice_rows.values()), Decimal(0))
            rate = spend / quantity
        first = chosen[0]
        selected.append({**first, "unitCost": decimal_text(rate), "purchaseSpend": decimal_text(spend),
            "purchasedPhysicalQuantity": decimal_text(quantity), "date": stamp,
            "sourceRefs": sorted(invoice_rows), "sourceRows": [row["_source_row"] for row, _ in invoice_rows.values()],
            "rows": [row for row, _ in invoice_rows.values()], "sourceRow": next(iter(invoice_rows.values()))[0],
            "dcs": sorted({row["Dc Name"] for row, _ in invoice_rows.values()}),
            "skus": sorted({row["DCPN"] for row, _ in invoice_rows.values()}),
            "productNames": sorted({row["DC Prod Desc"] for row, _ in invoice_rows.values()}),
            "matchIds": [group["matchId"] for group in chosen],
            "originalSyscoLinks": list({(link["supplier"], link["sku"]): link
                                        for group in chosen for link in group["originalSyscoLinks"]}.values()),
            "pricingMethod": "latest_dated_purchase_observation_physical_quantity_weighted"})
    # Product identity is independent of price eligibility. Reject a supplier
    # product globally when its latest observed identity differs across stores.
    global_products = defaultdict(list)
    for group in groups:
        global_products[group["ingredientId"], group["supplier"], group["sku"]].append(group)
    accepted_links = []
    for (iid, family, sku), related in sorted(global_products.items()):
        if any(group["identityStatus"] != "accepted_historical_crosswalk" for group in related):
            continue
        packs = {case_pack(group["sourceRow"]) for group in related}
        if len(packs) != 1:
            continue
        original_links = {(link["supplier"], link["sku"]): link for group in related for link in group["originalSyscoLinks"]}
        review_ids = sorted({review_id for group in related for review_id in group["identityReviewIds"]})
        accepted_links.append({"ingredientSourceId": iid, "supplier": family, "sku": sku,
            "name": sorted({group["productName"] for group in related})[0], "pack": related[0]["pack"],
            "storeIds": sorted({group["storeId"] for group in related}, key=int),
            "sourceRefs": sorted({ref for group in related for ref in group["sourceRefs"]}
                                 | {f"{IDENTITY_REVIEWS_FILE}#{review_id}" for review_id in review_ids}),
            "matchIds": sorted(group["matchId"] for group in related),
            "originalSyscoLinks": list(original_links.values()), "mappingStatus": "accepted",
            "identityStatus": "accepted_historical_crosswalk", "acceptedBy": "User instruction in conversation",
            "acceptedAt": IDENTITY_REVIEWS["reviewedAt"] if review_ids else ACCEPTED_AT,
            "acceptanceReason": ACCEPTANCE_REASON, "operationsApproval": "Pending"})
    accepted_product_keys = {(link["ingredientSourceId"], link["supplier"], link["sku"])
                             for link in accepted_links}
    consistent_rates = []
    for rate in selected:
        if all((rate["ingredientId"], rate["supplier"], sku) in accepted_product_keys for sku in rate["skus"]):
            consistent_rates.append(rate)
            continue
        held.append({"storeId": rate["storeId"], "ingredientId": rate["ingredientId"], "date": rate["date"],
                     "reviewReasons": ["supplier_product_has_unresolved_identity"],
                     "matchIds": rate["matchIds"], "sourceRefs": rate["sourceRefs"]})
        for group in groups:
            if group["matchId"] in rate["matchIds"]:
                group["pricingStatus"] = "held"
                group["pricingReviewReasons"] = sorted(set(group["pricingReviewReasons"]) | {"supplier_product_has_unresolved_identity"})
    selected = consistent_rates
    return {"sourceFile": source_file, "acceptedAt": ACCEPTED_AT, "acceptanceReason": ACCEPTANCE_REASON,
            "operationsApproval": "Pending", "candidateGroups": groups, "selectedRates": selected,
            "heldRates": held, "acceptedLinks": accepted_links,
            "credits": [row for row in credits if (supplier_family(row["Dc Name"]), row["DCPN"]) in product_anchors],
            "issues": held, "audit": {**counts, "candidateGroups": len(groups), "selectedRates": len(selected),
                "heldRates": len(held), "acceptedLinks": len(accepted_links),
                "identityStatuses": dict(Counter(group["identityStatus"] for group in groups))}}


def build_historical_candidates(root: Path = ROOT) -> dict:
    root = Path(root)
    links_path = BASE / "recipe_catalog_product_links.json"
    ingredients_path = INVESTIGATION / "ingredients.json"
    purchases_path = INVESTIGATION / "purchases.json"
    links = json.loads((root / links_path).read_text())["links"]
    ingredients = {row["Item ID"]: row for row in json.loads((root / ingredients_path).read_text())}
    purchases = json.loads((root / purchases_path).read_text())
    physical_rules()
    from mooyah_data import xlsx_sheets
    earlier_path = Path("scratch/cogs/Product Analysis.xlsx")
    for sheet in xlsx_sheets(root / earlier_path):
        header_number, header = next((number, values) for number, values in sheet["rows"] if values.get("A") == "Month/Period")
        for number, values in sheet["rows"]:
            if number <= header_number:
                continue
            row = {name: values.get(column, "") for column, name in header.items()}
            if row.get("CONCEPT", "").strip().upper() == "MOOYAH":
                purchases.append({**row, "_source_file": str(earlier_path), "_source_sheet": sheet["name"], "_source_row": number})
    output = analyze_historical_rows(read_historical(root / HISTORICAL_FILE, str(HISTORICAL_FILE)), links,
                                     ingredients, purchases, source_file=str(HISTORICAL_FILE))
    sources = {HISTORICAL_FILE, links_path, ingredients_path, purchases_path, earlier_path, IDENTITY_REVIEWS_FILE,
               Path("gcp-backend/src/scripts/mooyah_historical_purchases.py"),
               INVESTIGATION / "build_menu_cost_review.py", INVESTIGATION / "conversion_semantics_audit.py",
               INVESTIGATION / "mooyah_data.py"}
    sources.update(Path(row["_source_file"]) for row in purchases)
    output["sourceFiles"] = []
    for path in sorted(sources):
        digest = hashlib.sha256()
        with (root / path).open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        output["sourceFiles"].append({"filename": str(path), "sha256": digest.hexdigest()})
    output["sourcePeriod"] = {"start": "2025-01-01", "end": "2025-12-31"}
    return output
