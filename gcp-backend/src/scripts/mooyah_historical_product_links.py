"""Append reviewed historical Mooyah identities without changing existing links.

The purchasing helper owns identity and physical-pack eligibility. This module
exports only its accepted identity links; it never copies financial observations,
changes recipe portions, writes source files, or accesses a database.
"""
from __future__ import annotations

from collections import defaultdict
from copy import deepcopy
from datetime import datetime
import hashlib
from pathlib import Path
import re


ROOT = Path(__file__).resolve().parents[3]
MODULE = Path("gcp-backend/src/scripts/mooyah_historical_product_links.py")
HELPER = Path("gcp-backend/src/scripts/mooyah_historical_purchases.py")
ACCEPTED_AT = "2026-10-16"  # User instruction date; no precise approval time is asserted.


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def text(value, label: str) -> str:
    require(isinstance(value, str) and bool(value) and value == value.strip(),
            f"{label} must be a non-empty, unpadded string")
    return value


def link_key(row: dict) -> tuple[str, str, str]:
    return tuple(text(row.get(key), key) for key in ("ingredientSourceId", "supplier", "sku"))


def product_key(row: dict) -> tuple[str, str]:
    return text(row.get("supplier"), "supplier"), text(row.get("sku"), "sku")


def source_path(ref: str, root: Path) -> Path:
    """Accept local file provenance only, including existing :row/# references."""
    match = re.match(r"^(.*?\.(?:csv|xlsx|json|html|py|js))(?:[:#].*)?$", ref)
    require(match is not None, f"Unsupported historical source reference: {ref}")
    path = Path(match[1])
    require(not path.is_absolute() and ".." not in path.parts,
            "Historical source reference must stay inside the repository")
    require((root / path).is_file(), f"Missing historical source file: {path}")
    return path


def sources_for(base_artifact: dict, historical: dict, refs: set[str], root: Path) -> list[dict]:
    """Keep old hashes and ordering; verify and append new immutable provenance."""
    sources = deepcopy(base_artifact.get("sourceFiles", []))
    indexed = {}
    for row in [*sources, *historical.get("sourceFiles", [])]:
        filename, digest = text(row.get("filename"), "source filename"), row.get("sha256")
        require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) is not None,
                "Source hash must be SHA-256")
        path = source_path(filename, root)
        require(hashlib.sha256((root / path).read_bytes()).hexdigest() == digest,
                f"Source hash changed: {filename}")
        require(filename not in indexed or indexed[filename] == digest,
                f"Conflicting source hashes: {filename}")
        indexed[filename] = digest
    required = {source_path(ref, root) for ref in refs} | {MODULE, HELPER}
    for path in required:
        require((root / path).is_file(), f"Missing historical implementation source: {path}")
        filename = str(path)
        digest = hashlib.sha256((root / path).read_bytes()).hexdigest()
        require(filename not in indexed or indexed[filename] == digest,
                f"Source hash changed: {filename}")
        indexed[filename] = digest
    old_names = {row["filename"] for row in sources}
    sources.extend({"filename": filename, "sha256": indexed[filename]}
                   for filename in sorted(set(indexed) - old_names))
    return sources


def extend_product_links(base_artifact: dict, historical: dict, root: Path = ROOT) -> dict:
    """Return a complete import artifact with every baseline link unchanged.

    ``historical['acceptedLinks']`` must contain the helper's positively checked
    identities, with ingredientSourceId/supplier/sku/name/pack, storeIds and
    sourceRefs. Held or merely descriptive candidates must not be in that list.
    This function deliberately does not infer an identity from a SKU or name.
    """
    root = Path(root)
    require(base_artifact.get("brandKey") == "mooyah", "Expected Mooyah product artifact")
    require(isinstance(base_artifact.get("links"), list), "Baseline links must be a list")
    require(isinstance(historical.get("acceptedLinks"), list),
            "Historical helper must supply acceptedLinks")
    result = deepcopy(base_artifact)
    require(set(result) == {"brandKey", "sourceFiles", "links"}, "Unsupported product artifact shape")
    keys, metadata = set(), {}
    for row in result["links"]:
        key, product = link_key(row), product_key(row)
        require(key not in keys, f"Duplicate baseline ingredient/product link: {key}")
        keys.add(key)
        values = text(row.get("name"), "product name"), row.get("pack")
        require(product not in metadata or metadata[product] == values,
                f"Conflicting baseline product metadata: {product}")
        metadata[product] = values

    grouped = defaultdict(list)
    product_candidates = defaultdict(list)
    for row in historical["acceptedLinks"]:
        require(row.get("mappingStatus") == "accepted",
                "Historical product link is not accepted")
        require(row.get("identityStatus") == "accepted_historical_crosswalk",
                "Historical product link lacks a checked crosswalk")
        require(row.get("operationsApproval") == "Pending",
                "Historical product identity is not an Operations approval")
        key, product = link_key(row), product_key(row)
        text(row.get("name"), "historical product name")
        if row.get("pack") is not None:
            text(row["pack"], "historical product pack")
        require(isinstance(row.get("storeIds"), list) and bool(row["storeIds"]),
                "Historical identity requires same-store purchase scope")
        for sid in row["storeIds"]:
            text(sid, "historical store ID")
        require(isinstance(row.get("sourceRefs"), list) and bool(row["sourceRefs"]),
                "Historical identity requires source references")
        for ref in row["sourceRefs"]:
            source_path(text(ref, "historical source reference"), root)
        grouped[key].append(row)
        product_candidates[product].append(row)

    # Existing product metadata wins, preserving all original display values.
    # A new product must have one physical pack across all accepted identities.
    for product, candidates in product_candidates.items():
        if product in metadata:
            continue
        packs = {row.get("pack") for row in candidates}
        require(len(packs) == 1, f"Conflicting historical product packs: {product}")
        metadata[product] = min(row["name"] for row in candidates), next(iter(packs))

    for key, candidates in sorted(grouped.items()):
        if key in keys:
            # Do not silently widen the scope or upgrade an existing mapping.
            continue
        accepted_at = min(str(row.get("acceptedAt") or ACCEPTED_AT) for row in candidates)
        try:
            datetime.fromisoformat(accepted_at.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("Historical acceptance needs a valid source date") from exc
        name, pack = metadata[key[1:]]
        refs = sorted({ref for row in candidates for ref in row["sourceRefs"]}
                      | {f"{HELPER}#accepted-historical-identities", f"{MODULE}#extend_product_links"})
        result["links"].append({
            "ingredientSourceId": key[0], "supplier": key[1], "sku": key[2],
            "name": name, "pack": pack, "mappingStatus": "accepted",
            "sourceRefs": refs,
            "storeIds": sorted({sid for row in candidates for sid in row["storeIds"]}),
            "acceptedAt": accepted_at, "operationsApproval": "Pending",
            "scope": (
                f"Historical product identity recorded on {accepted_at}, "
                "using the purchasing helper's checked identifiers and physical-pack evidence. "
                "Listed stores have their own purchase evidence. This does not approve a price, "
                "serving conversion, availability at every location, or Operations sign-off."
            ),
        })
        keys.add(key)
    all_refs = {ref for row in result["links"] for ref in row["sourceRefs"]}
    result["sourceFiles"] = sources_for(base_artifact, historical, all_refs, root)
    return result


def build_audit(base_artifact: dict, historical: dict, root: Path = ROOT) -> dict:
    """Return identity-only audit data; callers choose where to save it."""
    combined = extend_product_links(base_artifact, historical, root)
    old_keys = {link_key(row) for row in base_artifact["links"]}
    added = [deepcopy(row) for row in combined["links"] if link_key(row) not in old_keys]
    historical_keys = {link_key(row) for row in historical["acceptedLinks"]}
    return {
        "baselineLinksPreserved": len(base_artifact["links"]),
        "historicalLinksAdded": len(added),
        "existingLinksLeftUnchanged": len(old_keys & historical_keys),
        "operationsApproval": "Pending", "links": added,
    }
