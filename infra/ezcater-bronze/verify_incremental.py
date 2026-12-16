"""Compare scoped ingestion with the Glue views at each completed cutoff.

Only aggregate SELECTs are submitted. The MERGE comparison reads its USING
clause, never the write. Financial sums are latest-per-order within the
selected receipt dates, not chain sales or fulfillment-date reporting.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re

import deploy
from incremental_sql import scoped_statements
from verify_validation import execute, load_handler


def merge_source(sql):
    # Use the actual production projection including customer fields and
    # row_number deduplication. Reject unexpected changes to the DML shape.
    start, end = "\nUSING (\n", "\n) AS source\nON target.brand_key"
    if sql.count(start) != 1 or sql.count(end) != 1:
        raise ValueError("Unexpected MERGE structure")
    source = sql.split(start)[1].split(end)[0].strip()
    columns = re.search(r"WHEN NOT MATCHED THEN\s+INSERT\s*\(([^()]+)\)\s*VALUES", sql)
    if not columns or not source.startswith("SELECT") or ";" in source:
        raise ValueError("Unexpected MERGE projection")
    names = [name.strip() for name in columns[1].split(",")]
    if not all(re.fullmatch(r"[a-z_][a-z_0-9]*", name) for name in names):
        raise ValueError("Unexpected MERGE columns")
    return source, names


def compare_merge(reference, candidate):
    original, columns = merge_source(reference)
    optimized, new_columns = merge_source(candidate)
    if columns != new_columns:
        raise ValueError("MERGE columns changed")
    # One row per (brand, notification) on both sides. A full join detects
    # dropped and extra rows without inlining either raw input twice.
    # current_timestamp is fixed within the single Athena statement.
    differences = " OR\n      ".join(f"a.{col} IS DISTINCT FROM b.{col}" for col in columns)
    return f"""WITH original_rows AS ({original}),
candidate_rows AS ({optimized}),
compared AS (
  SELECT b.order_id, b.subtotal_cents, b.caterer_total_due_cents,
    a.notification_id IS NULL OR b.notification_id IS NULL OR
      {differences} AS differs,
    row_number() OVER (PARTITION BY b.brand_key, b.order_id
      ORDER BY b.captured_at_utc DESC, b.notification_id DESC) AS recency
  FROM original_rows a
  FULL OUTER JOIN candidate_rows b
    ON a.brand_key = b.brand_key AND a.notification_id = b.notification_id
)
SELECT count_if(differs) AS differing_snapshots, count(*) AS snapshots,
  count(DISTINCT order_id) AS orders,
  sum(IF(recency = 1, subtotal_cents, 0)) AS latest_subtotal_cents,
  sum(IF(recency = 1, caterer_total_due_cents, 0)) AS latest_caterer_due_cents
FROM compared"""


def verify_brand(handler, state, brand, args):
    saved = state["brands"][brand]
    if saved["status"] != "succeeded" or saved["mode"] != "ingest":
        raise ValueError(f"{brand} needs a successful ingestion cutoff")
    cutoff = saved["cutoff"]
    end = datetime.fromisoformat(cutoff).date()
    days = [(end - timedelta(days=i)).isoformat() for i in reversed(range(args.days))]
    base = handler.statements(cutoff, brand)
    reference = scoped_statements(base, brand, days, inline=False)
    candidate = scoped_statements(base, brand, days, inline=True)
    directory = args.output / brand
    merge = execute(compare_merge(reference["merge"], candidate["merge"]), directory / "merge")["result"]
    if int(merge["differing_snapshots"]):
        raise ValueError(f"{brand} has differing MERGE rows")
    summary = dict(brand=brand, cutoff=cutoff, dates=days, merge=merge, stages={})
    for stage in ("preflight", "pending", "validate", "customer_validate"):
        old = execute(reference[stage], directory / stage / "reference")
        new = execute(candidate[stage], directory / stage / "candidate")
        row = new["result"]
        if row != old["result"]:
            raise ValueError(f"{brand}/{stage} differs from the Glue reference")
        if stage in ("preflight", "validate"):
            handler.validate_counts(row)
            if row["raw_rows"] != merge["snapshots"] or row["distinct_orders"] != merge["orders"]:
                raise ValueError(f"{brand}/{stage} disagrees with MERGE row or order count")
        elif any(int(value) != 0 for value in row.values()):
            raise ValueError(f"{brand}/{stage} failed at the saved ingestion cutoff")
        summary["stages"][stage] = {
            "columns_equal": len(row),
            "reference_bytes": old["statistics"].get("DataScannedInBytes"),
            "candidate_bytes": new["statistics"].get("DataScannedInBytes"),
        }
    print(json.dumps(summary), flush=True)
    return summary


def main():
    handler = load_handler(Path(__file__).resolve().parent, "candidate_handler")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--days", type=int, default=2, choices=range(1, 15))
    parser.add_argument("--brand", action="append", choices=handler.BRANDS)
    args = parser.parse_args()
    if args.profile:
        os.environ["AWS_PROFILE"] = args.profile
    aws = deploy.Aws()
    if aws.json("sts", "get-caller-identity")["Account"] != deploy.ACCOUNT:
        raise ValueError("Unexpected AWS account")
    state = json.loads(aws.state())
    if state.get("pipeline_version") != 2 or state["status"] != "succeeded":
        raise ValueError("Expected a complete ingestion state")
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = [pool.submit(verify_brand, handler, state, brand, args)
                for brand in dict.fromkeys(args.brand or handler.BRANDS)]
        summaries = [job.result() for job in jobs]
    (args.output / "summary.json").write_text(json.dumps(summaries, indent=2))


if __name__ == "__main__":
    main()
