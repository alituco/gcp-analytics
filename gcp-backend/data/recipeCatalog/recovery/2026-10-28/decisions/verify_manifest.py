"""Verify preserved decision bytes and bounded saved review/answer counts."""
from pathlib import Path
import csv
import hashlib
import json


def main():
    root = Path(__file__).resolve().parent
    manifest = json.loads((root / "manifest.json").read_text())
    seen = set()
    total_bytes = 0
    for entry in manifest["files"]:
        relative = entry["path"]
        assert relative not in seen, f"Duplicate archive path: {relative}"
        seen.add(relative)
        target = (root / relative).resolve()
        assert target.is_relative_to(root / "raw"), f"Unsafe archive path: {relative}"
        data = target.read_bytes()
        assert len(data) == entry["bytes"], f"Byte count changed: {relative}"
        assert hashlib.sha256(data).hexdigest() == entry["sha256"], f"SHA-256 changed: {relative}"
        total_bytes += len(data)
        if "rows" in entry:
            with target.open(encoding="utf-8-sig", newline="") as stream:
                rows = list(csv.DictReader(stream))
            assert len(rows) == entry["rows"], f"CSV row count changed: {relative}"
            for column, expected in entry.get("decisionCounts", {}).items():
                if column == "Ops answer":
                    actual = {
                        "answered": sum(bool((row.get(column) or "").strip()) for row in rows),
                        "blank": sum(not bool((row.get(column) or "").strip()) for row in rows),
                    }
                else:
                    actual = {}
                    for row in rows:
                        value = row.get(column, "")
                        actual[value] = actual.get(value, 0) + 1
                assert actual == expected, f"Decision counts changed: {relative} / {column}"
    actual_paths = {
        str(path.relative_to(root)) for path in (root / "raw").rglob("*") if path.is_file()
    }
    assert actual_paths == seen, "Unexpected or missing raw archive files"
    expected_checksums = "".join(
        entry["sha256"] + "  " + entry["path"] + "\n" for entry in manifest["files"]
    )
    assert (root / "SHA256SUMS").read_text() == expected_checksums, "Checksum index changed"
    print(f"Verified {len(seen)} original files, {total_bytes:,} bytes, and saved decision counts.")


if __name__ == "__main__":
    main()
