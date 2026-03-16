#!/usr/bin/env python3
"""
Run Rusty Plum cshMain backfill for store_id 3848 only (ssPK 5941).

Defaults:
- start-date: 2025-01-01
- end-date: yesterday (America/Phoenix), delegated to backfill_daily_cshmain.py

Examples:
  python plum_scraping/scripts/backfill_store_3848.py
  python plum_scraping/scripts/backfill_store_3848.py --end-date 2026-12-31
  python plum_scraping/scripts/backfill_store_3848.py --resume
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path


SCRIPT_DIR = Path(__file__).resolve().parent
BASE_BACKFILL_SCRIPT = SCRIPT_DIR / "backfill_daily_cshmain.py"
TARGET_SSPK = "5941"


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="Backfill only Rusty store_id 3848 (ssPK 5941).",
    )
    ap.add_argument(
        "--start-date",
        default="2025-01-01",
        help="Start date YYYY-MM-DD (default: 2025-01-01)",
    )
    ap.add_argument(
        "--end-date",
        default=None,
        help="End date YYYY-MM-DD (default: yesterday in America/Phoenix)",
    )
    ap.add_argument(
        "--resume",
        action="store_true",
        default=False,
        help="Resume from latest checkpoint from backfill_daily_cshmain.py",
    )
    ap.add_argument(
        "--max-rows",
        type=int,
        default=None,
        help="Optional cap for smoke testing",
    )
    ap.add_argument(
        "--out-file",
        default=None,
        help="Optional custom NDJSON output path",
    )
    ap.add_argument(
        "--debug",
        action="store_true",
        default=False,
        help="Enable verbose row logging",
    )
    ap.add_argument(
        "--session-headful",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Show browser window during session refresh (default: true)",
    )
    return ap


def main() -> None:
    if not BASE_BACKFILL_SCRIPT.exists():
        raise SystemExit(f"Missing script: {BASE_BACKFILL_SCRIPT}")

    args = build_parser().parse_args()

    cmd = [
        sys.executable,
        str(BASE_BACKFILL_SCRIPT),
        "--stores",
        TARGET_SSPK,
        "--start-date",
        args.start_date,
        "--session-headful" if args.session_headful else "--no-session-headful",
    ]

    if args.end_date:
        cmd.extend(["--end-date", args.end_date])
    if args.resume:
        cmd.append("--resume")
    if args.max_rows is not None:
        cmd.extend(["--max-rows", str(args.max_rows)])
    if args.out_file:
        cmd.extend(["--out-file", args.out_file])
    if args.debug:
        cmd.append("--debug")

    print("[RUN]", " ".join(cmd))
    completed = subprocess.run(cmd, check=False)
    raise SystemExit(completed.returncode)


if __name__ == "__main__":
    main()
