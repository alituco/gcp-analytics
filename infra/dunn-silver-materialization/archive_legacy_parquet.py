#!/usr/bin/env python3
"""Archive Dunn's legacy Silver Parquet checks without breaking its Glue table."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from urllib.parse import urlparse

from migrate_layout import Migration


TABLE = "dunn_brothers_checks_parquet"
SOURCE = "s3://gcp-lake-dev/silver/dunn_brothers/checks_parquet/"
DESTINATION = (
    "s3://gcp-lake-dev/silver/dunn_brothers/archive/legacy_checks_parquet_v0/"
)
EXPECTED_SUMMARY = {
    "rows": "5222202",
    "reference_numbers": "5221612",
    "stores": "55",
    "first_date": "2023-09-01",
    "last_date": "2025-09-30",
    "net_sales_cents": "5115186932",
}


def split_uri(uri: str) -> tuple[str, str]:
    parsed = urlparse(uri)
    if parsed.scheme != "s3" or not parsed.netloc:
        raise ValueError(f"Invalid S3 URI: {uri}")
    return parsed.netloc, parsed.path.lstrip("/").rstrip("/") + "/"


def inventory(migration: Migration, uri: str) -> dict[str, int]:
    bucket, prefix = split_uri(uri)
    objects: dict[str, int] = {}
    continuation: str | None = None
    while True:
        arguments = [
            "s3api",
            "list-objects-v2",
            "--bucket",
            bucket,
            "--prefix",
            prefix,
        ]
        if continuation:
            arguments.extend(["--continuation-token", continuation])
        response = migration.aws(*arguments)
        for item in response.get("Contents") or []:
            key = str(item["Key"])
            if key == prefix and int(item["Size"]) == 0:
                continue
            objects[key.removeprefix(prefix)] = int(item["Size"])
        if not response.get("IsTruncated"):
            break
        continuation = str(response["NextContinuationToken"])
    return objects


def table_summary(migration: Migration) -> dict[str, str | None]:
    query_id = migration.run(
        f"""
SELECT
  count(*) AS rows,
  count(DISTINCT referencenumber) AS reference_numbers,
  count(DISTINCT store_location) AS stores,
  CAST(min(CAST(check_ts AS DATE)) AS VARCHAR) AS first_date,
  CAST(max(CAST(check_ts AS DATE)) AS VARCHAR) AS last_date,
  CAST(sum(CAST(round(net_sales * 100) AS BIGINT)) AS VARCHAR) AS net_sales_cents
FROM gcp_silver.{TABLE}
""".strip(),
        "legacy_parquet_summary",
    )
    rows = migration.rows(query_id)
    if len(rows) != 1:
        raise RuntimeError(f"Unexpected summary result: {rows}")
    return rows[0]


def summaries_match(
    before: dict[str, str | None], after: dict[str, str | None]
) -> bool:
    return before == after


def repoint_partitions(migration: Migration) -> int:
    response = migration.aws(
        "glue",
        "get-partitions",
        "--database-name",
        "gcp_silver",
        "--table-name",
        TABLE,
    )
    partitions = response.get("Partitions") or []
    if len(partitions) != 25:
        raise RuntimeError(f"Expected 25 legacy partitions, found {len(partitions)}")

    updated = 0
    for partition in partitions:
        values = partition.get("Values") or []
        if len(values) != 1 or not re.fullmatch(r"\d{4}-\d{2}", str(values[0])):
            raise RuntimeError(f"Unexpected legacy partition values: {values}")
        month = str(values[0])
        current = str((partition.get("StorageDescriptor") or {}).get("Location") or "")
        old_location = f"{SOURCE.rstrip('/')}/month={month}"
        archive_location = f"{DESTINATION.rstrip('/')}/month={month}"
        if current == archive_location:
            continue
        if current != old_location:
            raise RuntimeError(
                f"Unexpected partition location for {month}: {current}"
            )
        migration.run(
            f"ALTER TABLE gcp_silver.{TABLE} PARTITION (month = '{month}') "
            f"SET LOCATION '{archive_location}'",
            f"archive_partition_{month}",
        )
        updated += 1
    return updated


def run_aws_sync(profile: str, region: str) -> None:
    completed = subprocess.run(
        [
            "aws",
            "s3",
            "sync",
            SOURCE,
            DESTINATION,
            "--profile",
            profile,
            "--region",
            region,
            "--only-show-errors",
        ],
        check=False,
        text=True,
    )
    if completed.returncode != 0:
        raise RuntimeError("S3 archive sync failed")


def remove_source(profile: str, region: str) -> None:
    completed = subprocess.run(
        [
            "aws",
            "s3",
            "rm",
            SOURCE,
            "--recursive",
            "--profile",
            profile,
            "--region",
            region,
            "--only-show-errors",
        ],
        check=False,
        text=True,
    )
    if completed.returncode != 0:
        raise RuntimeError("Old S3 prefix cleanup failed")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="gcp-org")
    parser.add_argument("--region", default="us-west-1")
    parser.add_argument("--workgroup", default="ETL_Workgroup")
    parser.add_argument("--confirm-archive-cleanup", action="store_true")
    args = parser.parse_args()
    if not args.confirm_archive_cleanup:
        raise ValueError("Use --confirm-archive-cleanup to perform the move")

    migration = Migration(args.profile, args.region, args.workgroup)
    table = migration.table(TABLE)
    if table is None:
        raise RuntimeError(f"Missing Glue table: gcp_silver.{TABLE}")
    current_location = migration.location(table)
    valid_locations = {SOURCE.rstrip("/"), DESTINATION.rstrip("/")}
    if current_location not in valid_locations:
        raise RuntimeError(f"Unexpected current table location: {current_location}")

    source_inventory = inventory(migration, SOURCE)
    if current_location == SOURCE.rstrip("/") and not source_inventory:
        raise RuntimeError("Legacy source prefix is empty")
    existing_archive = inventory(migration, DESTINATION)
    if existing_archive and existing_archive != source_inventory:
        if source_inventory:
            raise RuntimeError("Existing archive does not match the source")
    if current_location == DESTINATION.rstrip("/") and not existing_archive:
        raise RuntimeError("Glue points to an empty archive location")
    before = (
        table_summary(migration)
        if current_location == SOURCE.rstrip("/") and source_inventory
        else None
    )

    if current_location == SOURCE.rstrip("/") and not existing_archive:
        run_aws_sync(args.profile, args.region)
    archive_inventory = inventory(migration, DESTINATION)
    if source_inventory and source_inventory != archive_inventory:
        raise RuntimeError("Archive object names or sizes do not match the source")

    if current_location == SOURCE.rstrip("/"):
        migration.run(
            f"ALTER TABLE gcp_silver.{TABLE} SET LOCATION '{DESTINATION.rstrip('/')}'",
            "activate_legacy_parquet_archive",
        )
    moved_table = migration.table(TABLE)
    if moved_table is None or migration.location(moved_table) != DESTINATION.rstrip("/"):
        raise RuntimeError("Glue table did not move to the archive location")
    updated_partitions = repoint_partitions(migration)
    after = table_summary(migration)
    if before is not None and not summaries_match(before, after):
        raise RuntimeError(
            f"Table summary changed after archive cutover: "
            f"{json.dumps({'before': before, 'after': after})}"
        )
    if not summaries_match(EXPECTED_SUMMARY, after):
        raise RuntimeError(
            "Archived table does not match the established legacy fingerprint: "
            f"{json.dumps({'expected': EXPECTED_SUMMARY, 'actual': after})}"
        )

    if source_inventory:
        remove_source(args.profile, args.region)
    if inventory(migration, SOURCE):
        raise RuntimeError("Old checks_parquet prefix still contains objects")
    final = table_summary(migration)
    if not summaries_match(final, EXPECTED_SUMMARY):
        raise RuntimeError("Final archived table summary changed")

    print(
        json.dumps(
            {
                "event": "legacy_parquet_archived",
                "objects": len(archive_inventory),
                "bytes": sum(archive_inventory.values()),
                "updated_partitions": updated_partitions,
                "table_summary": final,
                "location": DESTINATION,
            },
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
