#!/usr/bin/env python3
"""
Retry the known auth_401 gaps for Rusty store 3848 (ssPK 5941).

This script intentionally targets only:
- 2025-01-01
- 2025-01-02

It delegates fetching to backfill_daily_cshmain.py so we reuse the same
session refresh and request logic.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
SCRAPER_ROOT = SCRIPT_DIR.parent
BACKFILL_DIR = SCRAPER_ROOT / "data" / "backfill" / "3848"
BASE_BACKFILL_SCRIPT = SCRIPT_DIR / "backfill_daily_cshmain.py"

TARGET_SSPK = "5941"
START_DATE = "2025-01-01"
END_DATE = "2025-01-02"


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description=(
            "Retry auth_401 days for store_id 3848 (ssPK 5941): "
            "2025-01-01 to 2025-01-02."
        ),
    )
    ap.add_argument(
        "--max-rows",
        type=int,
        default=None,
        help="Optional cap for smoke testing.",
    )
    ap.add_argument(
        "--debug",
        action="store_true",
        default=False,
        help="Enable verbose row logging.",
    )
    ap.add_argument(
        "--session-headful",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Show browser window during session refresh (default: true).",
    )
    ap.add_argument(
        "--out-file",
        default=None,
        help=(
            "Optional custom NDJSON output path. "
            "Default: plum_scraping/data/backfill/3848/<timestamp>_retry_auth401_3848.ndjson"
        ),
    )
    ap.add_argument(
        "--dry-run",
        action="store_true",
        default=False,
        help="Print the command and exit without running.",
    )
    return ap


def default_out_file() -> Path:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return BACKFILL_DIR / f"{stamp}_retry_auth401_3848.ndjson"


def main() -> None:
    if not BASE_BACKFILL_SCRIPT.exists():
        raise SystemExit(f"Missing script: {BASE_BACKFILL_SCRIPT}")

    args = build_parser().parse_args()

    out_path = Path(args.out_file) if args.out_file else default_out_file()
    out_path.parent.mkdir(parents=True, exist_ok=True)

    cmd = [
        sys.executable,
        str(BASE_BACKFILL_SCRIPT),
        "--stores",
        TARGET_SSPK,
        "--start-date",
        START_DATE,
        "--end-date",
        END_DATE,
        "--out-file",
        str(out_path),
        "--session-headful" if args.session_headful else "--no-session-headful",
    ]
    if args.max_rows is not None:
        cmd.extend(["--max-rows", str(args.max_rows)])
    if args.debug:
        cmd.append("--debug")

    print("[INFO] Target store_id=3848 ssPK=5941")
    print(f"[INFO] Target dates: {START_DATE} -> {END_DATE}")
    print("[RUN]", " ".join(cmd))

    if args.dry_run:
        return

    completed = subprocess.run(cmd, check=False)
    raise SystemExit(completed.returncode)


if __name__ == "__main__":
    main()
