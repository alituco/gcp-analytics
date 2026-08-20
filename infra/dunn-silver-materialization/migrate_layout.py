#!/usr/bin/env python3
"""Migrate Dunn Silver Iceberg tables into materialized and audit prefixes."""

from __future__ import annotations

import argparse
import json
import subprocess
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlparse

DATABASE = "gcp_silver"
REGION = "us-west-1"
WORKGROUP = "ETL_Workgroup"


@dataclass(frozen=True)
class TableSpec:
    name: str
    old_location: str
    new_location: str
    date_column: str
    key_expression: str
    sales_expression: str
    archive_folder: str

    @property
    def stage_name(self) -> str:
        return f"{self.name}_layout_stage"

    @property
    def backup_name(self) -> str:
        return f"{self.name}_legacy_layout_20260817"

    @property
    def archive_name(self) -> str:
        return f"{self.name}_archive_layout_20260817"

    @property
    def archive_location(self) -> str:
        return (
            "s3://gcp-lake-dev/silver/dunn_brothers/archive/trash/"
            f"layout_migration_20260817/{self.archive_folder}"
        )


TABLES = (
    TableSpec(
        name="dunn_check_source_day_quality_v1",
        old_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/checks_v1/"
            "source_day_quality"
        ),
        new_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/audit/"
            "source_day_quality_v1"
        ),
        date_column="business_date",
        key_expression=(
            "concat(store_id, '|', CAST(business_date AS VARCHAR), '|', "
            "source_dataset)"
        ),
        sales_expression="COALESCE(actual_net_sales_cents, 0)",
        archive_folder="source_day_quality_v1",
    ),
    TableSpec(
        name="dunn_checks_canonical_v1",
        old_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/checks_v1/canonical"
        ),
        new_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/materialized/checks_v1"
        ),
        date_column="busi_date",
        key_expression="source_record_key",
        sales_expression=(
            "CASE WHEN report_sales_eligible THEN report_net_sales_cents "
            "ELSE 0 END"
        ),
        archive_folder="checks_v1",
    ),
    TableSpec(
        name="dunn_checks_quarantine_v1",
        old_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/checks_v1/quarantine"
        ),
        new_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/audit/quarantine_v1"
        ),
        date_column="busi_date",
        key_expression="source_record_key",
        sales_expression=(
            "CASE WHEN report_sales_eligible THEN report_net_sales_cents "
            "ELSE 0 END"
        ),
        archive_folder="quarantine_v1",
    ),
    TableSpec(
        name="dunn_check_validation_store_day_v1",
        old_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/checks_v1/"
            "validation_store_day"
        ),
        new_location=(
            "s3://gcp-lake-dev/silver/dunn_brothers/audit/"
            "validation_store_day_v1"
        ),
        date_column="business_date",
        key_expression="concat(store_id, '|', CAST(business_date AS VARCHAR))",
        sales_expression="COALESCE(actual_net_sales_cents, 0)",
        archive_folder="validation_store_day_v1",
    ),
)


class Migration:
    def __init__(self, profile: str, region: str, workgroup: str) -> None:
        self.profile = profile
        self.region = region
        self.workgroup = workgroup

    def aws(self, *args: str) -> dict[str, Any]:
        command = [
            "aws",
            *args,
            "--profile",
            self.profile,
            "--region",
            self.region,
            "--output",
            "json",
        ]
        completed = subprocess.run(
            command,
            check=False,
            capture_output=True,
            text=True,
        )
        if completed.returncode != 0:
            raise RuntimeError(completed.stderr.strip() or "AWS CLI command failed")
        return json.loads(completed.stdout or "{}")

    def table(self, name: str) -> dict[str, Any] | None:
        try:
            response = self.aws(
                "glue",
                "get-table",
                "--database-name",
                DATABASE,
                "--name",
                name,
            )
            return response["Table"]
        except RuntimeError as error:
            if "EntityNotFoundException" in str(error):
                return None
            raise

    @staticmethod
    def location(table: dict[str, Any]) -> str:
        descriptor = table.get("StorageDescriptor") or {}
        return str(descriptor.get("Location") or "").rstrip("/")

    @staticmethod
    def schema(table: dict[str, Any]) -> list[tuple[str, str]]:
        descriptor = table.get("StorageDescriptor") or {}
        return [
            (str(column["Name"]), str(column["Type"]))
            for column in descriptor.get("Columns") or []
        ]

    def prefix_empty(self, uri: str) -> bool:
        parsed = urlparse(uri)
        if parsed.scheme != "s3" or not parsed.netloc:
            raise ValueError(f"Invalid S3 URI: {uri}")
        prefix = parsed.path.lstrip("/").rstrip("/") + "/"
        response = self.aws(
            "s3api",
            "list-objects-v2",
            "--bucket",
            parsed.netloc,
            "--prefix",
            prefix,
            "--max-keys",
            "1",
        )
        return int(response.get("KeyCount") or 0) == 0

    def run(self, sql: str, label: str) -> str:
        response = self.aws(
            "athena",
            "start-query-execution",
            "--query-string",
            sql,
            "--query-execution-context",
            f"Database={DATABASE},Catalog=AwsDataCatalog",
            "--work-group",
            self.workgroup,
        )
        query_id = response["QueryExecutionId"]
        print(json.dumps({"event": "query_started", "label": label, "id": query_id}))
        while True:
            execution = self.aws(
                "athena",
                "get-query-execution",
                "--query-execution-id",
                query_id,
            )["QueryExecution"]
            status = execution["Status"]
            state = status["State"]
            if state in {"QUEUED", "RUNNING"}:
                time.sleep(2)
                continue
            if state != "SUCCEEDED":
                reason = status.get("StateChangeReason") or "unknown Athena error"
                raise RuntimeError(f"{label} failed ({query_id}): {reason}")
            stats = execution.get("Statistics") or {}
            print(
                json.dumps(
                    {
                        "event": "query_succeeded",
                        "label": label,
                        "id": query_id,
                        "scanned_bytes": stats.get("DataScannedInBytes", 0),
                    }
                )
            )
            return query_id

    def rows(self, query_id: str) -> list[dict[str, str | None]]:
        header: list[str] | None = None
        result: list[dict[str, str | None]] = []
        next_token: str | None = None
        while True:
            arguments = [
                "athena",
                "get-query-results",
                "--query-execution-id",
                query_id,
            ]
            if next_token:
                arguments.extend(["--next-token", next_token])
            page = self.aws(*arguments)
            result_set = page.get("ResultSet") or {}
            if header is None:
                metadata = result_set.get("ResultSetMetadata") or {}
                header = [
                    str(column["Name"])
                    for column in metadata.get("ColumnInfo") or []
                ]
            for row in result_set.get("Rows") or []:
                values = [cell.get("VarCharValue") for cell in row.get("Data") or []]
                if values == header:
                    continue
                result.append(
                    {
                        column: values[index] if index < len(values) else None
                        for index, column in enumerate(header)
                    }
                )
            next_token = page.get("NextToken")
            if not next_token:
                break
        return result

    def stats(self, spec: TableSpec, table_name: str) -> list[dict[str, str | None]]:
        sql = f"""
SELECT
  CAST(date_trunc('month', {spec.date_column}) AS VARCHAR) AS month,
  count(*) AS row_count,
  count(DISTINCT {spec.key_expression}) AS key_count,
  COALESCE(sum({spec.sales_expression}), 0) AS sales_cents,
  CAST(min({spec.date_column}) AS VARCHAR) AS min_date,
  CAST(max({spec.date_column}) AS VARCHAR) AS max_date
FROM {DATABASE}.{table_name}
GROUP BY date_trunc('month', {spec.date_column})
ORDER BY month
""".strip()
        query_id = self.run(sql, f"stats_{table_name}")
        return self.rows(query_id)

    def assert_equal(self, spec: TableSpec, left: str, right: str) -> None:
        left_table = self.table(left)
        right_table = self.table(right)
        if left_table is None or right_table is None:
            raise RuntimeError(f"Cannot compare missing tables: {left}, {right}")
        if self.schema(left_table) != self.schema(right_table):
            raise RuntimeError(f"Schema mismatch: {left}, {right}")
        left_stats = self.stats(spec, left)
        right_stats = self.stats(spec, right)
        if left_stats != right_stats:
            raise RuntimeError(
                f"Monthly data mismatch for {left} and {right}: "
                f"{json.dumps({'left': left_stats, 'right': right_stats})}"
            )
        print(
            json.dumps(
                {
                    "event": "tables_match",
                    "source": left,
                    "replacement": right,
                    "months": len(left_stats),
                }
            )
        )

    def prepare(self) -> None:
        for spec in TABLES:
            source = self.table(spec.name)
            if source is None:
                raise RuntimeError(f"Missing source table: {DATABASE}.{spec.name}")
            if self.location(source) != spec.old_location.rstrip("/"):
                raise RuntimeError(
                    f"Unexpected source location for {spec.name}: {self.location(source)}"
                )
            if self.table(spec.stage_name) is not None:
                raise RuntimeError(f"Stage table already exists: {spec.stage_name}")
            if self.table(spec.backup_name) is not None:
                raise RuntimeError(f"Backup table already exists: {spec.backup_name}")
            if not self.prefix_empty(spec.new_location):
                raise RuntimeError(f"Destination is not empty: {spec.new_location}")

        for spec in TABLES:
            sql = f"""
CREATE TABLE {DATABASE}.{spec.stage_name}
WITH (
  table_type = 'ICEBERG',
  location = '{spec.new_location}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month({spec.date_column})']
) AS
SELECT *
FROM {DATABASE}.{spec.name}
""".strip()
            self.run(sql, f"create_{spec.stage_name}")
            stage = self.table(spec.stage_name)
            if stage is None or self.location(stage) != spec.new_location.rstrip("/"):
                raise RuntimeError(f"Stage location verification failed: {spec.stage_name}")
            self.assert_equal(spec, spec.name, spec.stage_name)

    def cutover(self) -> None:
        for spec in TABLES:
            current = self.table(spec.name)
            stage = self.table(spec.stage_name)
            backup = self.table(spec.backup_name)

            if (
                current is not None
                and self.location(current) == spec.new_location.rstrip("/")
                and stage is None
                and backup is not None
            ):
                print(json.dumps({"event": "already_cut_over", "table": spec.name}))
                continue

            if current is None or stage is None or backup is not None:
                raise RuntimeError(f"Invalid cutover state for {spec.name}")
            self.assert_equal(spec, spec.name, spec.stage_name)

            self.run(
                f"ALTER TABLE {DATABASE}.{spec.name} "
                f"RENAME TO {DATABASE}.{spec.backup_name}",
                f"backup_{spec.name}",
            )
            try:
                self.run(
                    f"ALTER TABLE {DATABASE}.{spec.stage_name} "
                    f"RENAME TO {DATABASE}.{spec.name}",
                    f"activate_{spec.name}",
                )
            except Exception:
                self.run(
                    f"ALTER TABLE {DATABASE}.{spec.backup_name} "
                    f"RENAME TO {DATABASE}.{spec.name}",
                    f"rollback_{spec.name}",
                )
                raise

    def validate(self) -> None:
        for spec in TABLES:
            current = self.table(spec.name)
            backup = self.table(spec.backup_name)
            if current is None or backup is None:
                raise RuntimeError(f"Missing current or backup table for {spec.name}")
            if self.location(current) != spec.new_location.rstrip("/"):
                raise RuntimeError(f"New location is not active for {spec.name}")
            if self.location(backup) != spec.old_location.rstrip("/"):
                raise RuntimeError(f"Unexpected rollback location for {spec.name}")
            self.assert_equal(spec, spec.backup_name, spec.name)

    def archive_backups(self, confirmed: bool) -> None:
        if not confirmed:
            raise ValueError(
                "Use --confirm-archive-cleanup to archive and remove old prefixes"
            )
        self.validate()

        for spec in TABLES:
            if self.table(spec.archive_name) is not None:
                raise RuntimeError(f"Archive table already exists: {spec.archive_name}")
            if not self.prefix_empty(spec.archive_location):
                raise RuntimeError(
                    f"Archive destination is not empty: {spec.archive_location}"
                )

        for spec in TABLES:
            sql = f"""
CREATE TABLE {DATABASE}.{spec.archive_name}
WITH (
  table_type = 'ICEBERG',
  location = '{spec.archive_location}',
  is_external = false,
  format = 'PARQUET',
  write_compression = 'ZSTD',
  partitioning = ARRAY['month({spec.date_column})']
) AS
SELECT *
FROM {DATABASE}.{spec.backup_name}
""".strip()
            self.run(sql, f"archive_{spec.backup_name}")
            archive = self.table(spec.archive_name)
            if archive is None or self.location(archive) != spec.archive_location:
                raise RuntimeError(
                    f"Archive location verification failed: {spec.archive_name}"
                )
            self.assert_equal(spec, spec.backup_name, spec.archive_name)

        # Validate every archive before removing any rollback table.
        for spec in TABLES:
            self.assert_equal(spec, spec.backup_name, spec.archive_name)

        for spec in TABLES:
            self.run(
                f"DROP TABLE {DATABASE}.{spec.backup_name}",
                f"drop_{spec.backup_name}",
            )
        print(
            json.dumps(
                {
                    "event": "rollback_tables_archived",
                    "archive_root": (
                        "s3://gcp-lake-dev/silver/dunn_brothers/archive/"
                        "trash/layout_migration_20260817/"
                    ),
                    "backups_dropped": 4,
                }
            )
        )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", default="gcp-org")
    parser.add_argument("--region", default=REGION)
    parser.add_argument("--workgroup", default=WORKGROUP)
    parser.add_argument(
        "--phase",
        choices=("prepare", "cutover", "validate", "archive-backups", "all"),
        required=True,
    )
    parser.add_argument("--confirm-archive-cleanup", action="store_true")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    migration = Migration(args.profile, args.region, args.workgroup)
    if args.phase in {"prepare", "all"}:
        migration.prepare()
    if args.phase in {"cutover", "all"}:
        migration.cutover()
    if args.phase in {"validate", "all"}:
        migration.validate()
    if args.phase == "archive-backups":
        migration.archive_backups(args.confirm_archive_cleanup)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
