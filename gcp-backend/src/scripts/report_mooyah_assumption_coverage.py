#!/usr/bin/env python3
"""Compare local Mooyah recipe availability without changing cost artifacts.

Completeness means all listed recipe inputs have prices at an artifact location.
It does not establish sold-item, combo-meal, or restaurant 402 cost coverage. The
optional leaderboard is the original nonmodifier POS report, not reconciled
receipt revenue. This utility uses no database, network, or cross-store pricing.
Existing output files are never overwritten.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import csv
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[3]
DEFAULT_LEADERBOARD = ROOT / (
    "scratch/cogs/mooyah/plum_tlog_export/"
    "sspk402_2026-03-01_to_2026-10-19/csv/"
    "most_sold_items_2026-03-01_to_2026-10-19.csv"
)
OUTPUTS = (
    "recipe_availability_before_after.csv",
    "recipe_location_availability_before_after.csv",
    "leaderboard_recipe_availability_before_after.csv",
    "recipe_availability_summary.json",
)
STATUSES = ("supported", "draft", "incomplete")
SCOPE_NOTE = (
    "Recipe availability at listed purchasing locations only; not restaurant "
    "402 same-store coverage, full sold-item COGS, or Operations approval."
)
SALES_NOTE = (
    "Original nonmodifier POS leaderboard; quantities and net sales are copied "
    "as reported, not reconciled receipt totals or restaurant cost coverage."
)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def digest(path: Path) -> str:
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def number(value, label: str) -> Decimal:
    try:
        result = Decimal(str(value))
    except InvalidOperation as exc:
        raise ValueError(f"Invalid {label}") from exc
    require(result.is_finite(), f"Non-finite {label}")
    return result


def order(value: str) -> tuple:
    return (0, int(value), value) if value.isdigit() else (1, 0, value)


def joined(values) -> str:
    return " | ".join(sorted(set(values), key=order))


def assumption_evidence(row: dict) -> tuple[bool, set[str]]:
    affected, ids = False, set()
    for item in [row, *row.get("lines", [])]:
        evidence = item.get("evidence") or {}
        require(isinstance(evidence, dict), "Recipe/line evidence must be an object")
        affected = affected or evidence.get("assumptionBased") is True
        values = evidence.get("appliedAssumptionIds", [])
        require(isinstance(values, list) and all(isinstance(x, str) and x for x in values),
                "appliedAssumptionIds must contain nonempty strings")
        ids.update(values)
    return affected, ids


def load_artifact(path: Path) -> tuple[dict, dict]:
    artifact = json.loads(path.read_text(encoding="utf-8"))
    require(artifact.get("brandKey") == "mooyah", "Expected a Mooyah cost artifact")
    require(isinstance(artifact.get("recipes"), list), "Artifact recipes must be a list")
    snapshots = {}
    for row in artifact["recipes"]:
        require(isinstance(row, dict), "Recipe snapshot must be an object")
        kind = {"MENUITEM": "menu", "PREP": "prep"}.get(row.get("recipeType"), row.get("recipeType"))
        require(kind in {"menu", "prep"}, "Unknown recipe type")
        rid, location = str(row.get("recipeSourceId", "")), str(row.get("locationId", ""))
        require(bool(rid) and bool(location), "Recipe and location IDs are required")
        key = kind, rid, location
        require(key not in snapshots, f"Duplicate recipe/location snapshot: {key}")
        require(row.get("status") in STATUSES, f"Unknown snapshot status: {key}")
        require(isinstance(row.get("lines"), list), f"Recipe lines must be a list: {key}")
        total = row.get("totalCost")
        complete = row["status"] in {"supported", "draft"}
        require((total is not None) == complete, f"Status and totalCost disagree: {key}")
        if complete:
            require(number(total, "total cost") >= 0, f"Negative cost: {key}")
            require(all(line.get("cost") is not None for line in row["lines"]),
                    f"Complete snapshot has an unpriced line: {key}")
        known = row.get("knownSubtotal")
        if known is not None:
            require(number(known, "known subtotal") >= 0, f"Negative known subtotal: {key}")
        affected, ids = assumption_evidence(row)
        snapshots[key] = {
            **row, "recipeType": kind, "recipeSourceId": rid, "locationId": location,
            "_complete": complete, "_assumptionBased": affected, "_assumptionIds": ids,
        }
    return artifact, snapshots


def group_recipes(snapshots: dict) -> dict:
    grouped = defaultdict(list)
    for (kind, rid, _), row in snapshots.items():
        grouped[kind, rid].append(row)
    return grouped


def availability(rows: list[dict]) -> str:
    statuses = {row["status"] for row in rows}
    if "supported" in statuses:
        return "supported"
    if "draft" in statuses:
        return "draft"
    return "incomplete" if rows else "no_recipe"


def location_fields(rows: list[dict]) -> dict:
    complete = [row for row in rows if row["_complete"]]
    counts = Counter(row["status"] for row in rows)
    return {
        "availability": availability(rows),
        "location_snapshot_count": len(rows),
        "complete_listed_recipe_location_count": len(complete),
        "complete_listed_recipe_location_ids": joined(row["locationId"] for row in complete),
        "complete_listed_recipe_location_names": joined(row.get("locationName", row["locationId"]) for row in complete),
        "supported_location_count": counts["supported"],
        "supported_location_ids": joined(row["locationId"] for row in rows if row["status"] == "supported"),
        "draft_location_count": counts["draft"],
        "draft_location_ids": joined(row["locationId"] for row in rows if row["status"] == "draft"),
        "incomplete_location_count": counts["incomplete"],
        "incomplete_location_ids": joined(row["locationId"] for row in rows if row["status"] == "incomplete"),
    }


def scope_label(rid: str, name: str, category: str, rows: list[dict]) -> tuple[str, str]:
    if not rows:
        return "no-recipe", "No matching menu recipe snapshot; no cost availability claimed."
    if rid in {"145", "147"}:
        return "base-only", "Shake base only; actual flavour, toppings and full-shake COGS are not assembled."
    text = " ".join([name, category, *(
        str(value) for row in rows for value in row.get("assumptions", [])
    )]).casefold()
    if category.casefold() == "combos" or re.search(r"\bcombo\b", text):
        return "partial", "Combo recipe inputs only; side/drink choices and complete meal cost are unvalidated."
    if "cup only" in text or "beverage contents are missing" in text:
        return "partial", "Packaging/base inputs only; beverage contents are unresolved."
    if "build-your-own base" in text or category.casefold() == "build your own":
        return "base-only", "Build-your-own base inputs; selected modifiers require separate costs."
    if category.casefold() == "kids meals":
        return "partial", "Listed recipe only; actual kids-meal side/drink configuration is not validated."
    if not any(row["_complete"] for row in rows):
        return "partial", "Some listed recipe inputs are unresolved; only known subtotals may be available."
    return "listed-recipe-only", "Complete listed inputs at some locations; full sold-item completeness is unvalidated."


def recipe_comparison(before: dict, after: dict) -> list[dict]:
    output = []
    for kind, rid in sorted(set(before) | set(after), key=lambda key: (key[0], order(key[1]))):
        old, new = before.get((kind, rid), []), after.get((kind, rid), [])
        all_rows = old + new
        names = {row.get("recipeName", "") for row in all_rows}
        ids = set().union(*(row["_assumptionIds"] for row in new)) if new else set()
        label, note = scope_label(rid, joined(names), "", all_rows)
        if kind == "prep":
            label = "prep-inputs-only"
            note = "Listed prep-batch inputs only; output yield and usable-serving cost are separate."
        row = {"recipe_type": kind, "recipe_id": rid, "recipe_names": joined(names),
               "scope_label": label, "scope_note": note}
        for prefix, values in [("before", old), ("after", new)]:
            row.update({f"{prefix}_{key}": value for key, value in location_fields(values).items()})
        row.update({"after_assumption_based": any(item["_assumptionBased"] for item in new),
                    "after_applied_assumption_ids": joined(ids), "coverage_note": SCOPE_NOTE})
        output.append(row)
    return output


def location_comparison(before: dict, after: dict) -> list[dict]:
    output = []
    for key in sorted(set(before) | set(after), key=lambda key: (key[0], order(key[1]), order(key[2]))):
        old, new = before.get(key), after.get(key)
        row = {"recipe_type": key[0], "recipe_id": key[1], "location_id": key[2],
               "recipe_name": (new or old).get("recipeName", ""),
               "location_name": (new or old).get("locationName", "")}
        for prefix, source in [("before", old), ("after", new)]:
            for field in ("status", "totalCost", "knownSubtotal"):
                row[f"{prefix}_{field}"] = source.get(field) if source else None
            row[f"{prefix}_complete_listed_inputs"] = source["_complete"] if source else False
        row.update({"after_assumption_based": new["_assumptionBased"] if new else False,
                    "after_applied_assumption_ids": joined(new["_assumptionIds"]) if new else "",
                    "coverage_note": SCOPE_NOTE})
        output.append(row)
    return output


def artifact_counts(snapshots: dict) -> dict:
    output = {}
    for kind in ("all", "menu", "prep"):
        selected = {key: row for key, row in snapshots.items() if kind == "all" or key[0] == kind}
        groups = group_recipes(selected)
        statuses = Counter(row["status"] for row in selected.values())
        recipe_statuses = Counter(availability(rows) for rows in groups.values())
        affected = [key for key, rows in groups.items() if any(row["_assumptionBased"] for row in rows)]
        output[kind] = {
            "distinctRecipeDefinitions": len(groups),
            "distinctRecipeSourceIds": len({rid for _, rid in groups}),
            "locationSnapshots": len(selected),
            "distinctListingLocations": len({key[2] for key in selected}),
            "completeListedInputSnapshots": statuses["supported"] + statuses["draft"],
            "snapshotStatusCounts": {status: statuses[status] for status in STATUSES},
            "distinctRecipesByBestAvailability": {status: recipe_statuses[status] for status in STATUSES},
            "distinctRecipesWithAnyCompleteListedInputs": recipe_statuses["supported"] + recipe_statuses["draft"],
            "assumptionBasedSnapshots": sum(row["_assumptionBased"] for row in selected.values()),
            "assumptionBasedRecipeDefinitions": len(affected),
            "assumptionBasedRecipeSourceIds": sorted({rid for _, rid in affected}, key=order),
        }
    return output


def leaderboard_comparison(path: Path, before: dict, after: dict) -> list[dict]:
    required = {"Rank", "Item", "Category", "Quantity Sold", "Net Sales ($)", "POS ID"}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        require(required <= set(reader.fieldnames or []), "Unexpected original leaderboard columns")
        board = list(reader)
    output = []
    for source in board:
        rid = source["POS ID"].strip()
        require(bool(rid), "Leaderboard row has no POS ID")
        number(source["Quantity Sold"], "leaderboard quantity")
        number(source["Net Sales ($)"], "leaderboard net sales")
        old, new = before.get(("menu", rid), []), after.get(("menu", rid), [])
        row = {"rank": source["Rank"], "pos_id": source["POS ID"], "recipe_id": rid,
               "item": source["Item"], "category": source["Category"],
               "reported_quantity_sold": source["Quantity Sold"],
               "reported_net_sales_usd": source["Net Sales ($)"],
               "recipe_match_basis": "Exact POS ID = menu recipeSourceId; no name/fuzzy matching"}
        for prefix, values in [("before", old), ("after", new)]:
            row.update({f"{prefix}_{key}": value for key, value in location_fields(values).items()})
            label, note = scope_label(rid, source["Item"], source["Category"], values)
            row[f"{prefix}_scope_label"] = label
            row[f"{prefix}_scope_note"] = note
        row.update({"after_assumption_based": any(item["_assumptionBased"] for item in new),
                    "full_sold_item_cogs_claim": False, "restaurant_402_same_store_coverage_claim": False,
                    "sales_basis": SALES_NOTE, "coverage_note": SCOPE_NOTE})
        output.append(row)
    return output


def write_csv(path: Path, rows: list[dict]) -> None:
    require(bool(rows), f"No rows for {path.name}")
    with path.open("x", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def create_report(before_path: Path, after_path: Path, output_dir: Path, leaderboard: Path) -> dict:
    inputs = [before_path.resolve(), after_path.resolve(), leaderboard.resolve()]
    require(inputs[0] != inputs[1], "Before and after artifacts must be separate files")
    output_dir = output_dir.resolve()
    targets = [output_dir / name for name in OUTPUTS]
    require(not any(path.exists() for path in targets), "Refusing to overwrite an existing report file")
    require(not set(inputs) & set(targets), "An output cannot replace an input")
    _, before = load_artifact(before_path)
    _, after = load_artifact(after_path)
    old_groups, new_groups = group_recipes(before), group_recipes(after)
    recipes = recipe_comparison(old_groups, new_groups)
    locations = location_comparison(before, after)
    board = leaderboard_comparison(leaderboard, old_groups, new_groups)
    summary = {
        "schemaVersion": 1, "brandKey": "mooyah", "operationsApproval": "Pending",
        "scope": SCOPE_NOTE, "leaderboardSalesBasis": SALES_NOTE,
        "countDefinitions": {
            "recipeDefinition": "Distinct (recipeType, recipeSourceId); menu and prep reported separately",
            "locationSnapshot": "One recipe definition at one locationId",
            "completeListedInputs": "Supported or draft with nonnull totalCost and all listed line costs present",
            "bestAvailability": "Supported if any location is supported; otherwise draft if any is draft; otherwise incomplete",
            "affected": "evidence.assumptionBased is true on the recipe or at least one line",
        },
        "before": artifact_counts(before), "after": artifact_counts(after),
        "newlyAvailableRecipeDefinitions": [
            {"recipeType": kind, "recipeId": rid}
            for kind, rid in sorted(new_groups, key=lambda key: (key[0], order(key[1])))
            if any(row["_complete"] for row in new_groups[kind, rid])
            and not any(row["_complete"] for row in old_groups.get((kind, rid), []))
        ],
        "leaderboard": {
            "rowCount": len(board),
            "beforeScopeLabelCounts": dict(sorted(Counter(row["before_scope_label"] for row in board).items())),
            "afterScopeLabelCounts": dict(sorted(Counter(row["after_scope_label"] for row in board).items())),
            "assumptionBasedRows": sum(row["after_assumption_based"] for row in board),
            "fullSoldItemCogsClaim": False, "restaurant402SameStoreCoverageClaim": False,
            "weightedCoveragePercentComputed": False,
        },
        "sourceFiles": [{"path": str(path), "sha256": digest(path)} for path in inputs],
        "outputFiles": list(OUTPUTS),
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    write_csv(targets[0], recipes)
    write_csv(targets[1], locations)
    write_csv(targets[2], board)
    with targets[3].open("x", encoding="utf-8") as stream:
        json.dump(summary, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--before", type=Path, required=True)
    parser.add_argument("--after", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--leaderboard", type=Path, default=DEFAULT_LEADERBOARD)
    args = parser.parse_args()
    try:
        summary = create_report(args.before, args.after, args.output_dir, args.leaderboard)
    except (ValueError, OSError) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps({"outputDirectory": str(args.output_dir.resolve()),
                      "beforeCompleteListedInputSnapshots": summary["before"]["all"]["completeListedInputSnapshots"],
                      "afterCompleteListedInputSnapshots": summary["after"]["all"]["completeListedInputSnapshots"],
                      "operationsApproval": "Pending"}))


if __name__ == "__main__":
    main()
