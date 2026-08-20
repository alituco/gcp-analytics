from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from materialization_sql import (  # noqa: E402
    CANONICAL_TABLE,
    QUALITY_TABLE,
    QUARANTINE_TABLE,
    TARGET_LOCATIONS,
    VALIDATION_TABLE,
    canonical_rows_sql,
    date_text,
    post_refresh_validation_sql,
    preflight_sql,
    quality_rows_sql,
    quarantine_rows_sql,
    refresh_statements,
)


class MaterializationSqlTest(unittest.TestCase):
    def test_webhook_gift_card_migration_preserves_distinct_item_lines(
        self,
    ) -> None:
        sql = (
            ROOT
            / "sql"
            / "20260819_fix_webhook_gift_card_item_identity.sql"
        ).read_text(encoding="utf-8")
        self.assertIn(
            "COALESCE(CAST(item_jn AS VARCHAR), unique_id, pos_id)",
            sql,
        )
        self.assertNotIn(
            "COALESCE(unique_id, pos_id, CAST(item_jn AS VARCHAR))",
            sql,
        )

    def test_webhook_gift_card_totals_use_guarded_check_fields(self) -> None:
        sql = (
            ROOT
            / "sql"
            / "20260819_use_check_level_gift_card_totals.sql"
        ).read_text(encoding="utf-8")
        self.assertIn("$.giftCardIssued", sql)
        self.assertIn("$.giftCardReloaded", sql)
        self.assertIn("WHEN checks.has_check_gift_card_totals", sql)
        self.assertIn("resolved_excluded_gift_card_sales_cents", sql)
        self.assertIn("greatest(COALESCE(checks.net_sales, 0), 0)", sql)
        check_level_branch = sql.split(
            "WHEN checks.has_check_gift_card_totals THEN", 1
        )[1].split("ELSE least(", 1)[0]
        self.assertIn("least(", check_level_branch)
        self.assertIn(
            "greatest(COALESCE(checks.net_sales, 0), 0)",
            check_level_branch,
        )

    def test_target_locations_separate_materialized_and_audit_data(self) -> None:
        self.assertEqual(
            TARGET_LOCATIONS[CANONICAL_TABLE],
            "s3://gcp-lake-dev/silver/dunn_brothers/materialized/checks_v1",
        )
        self.assertEqual(
            TARGET_LOCATIONS[QUALITY_TABLE],
            "s3://gcp-lake-dev/silver/dunn_brothers/audit/source_day_quality_v1",
        )
        self.assertEqual(
            TARGET_LOCATIONS[QUARANTINE_TABLE],
            "s3://gcp-lake-dev/silver/dunn_brothers/audit/quarantine_v1",
        )
        self.assertEqual(
            TARGET_LOCATIONS[VALIDATION_TABLE],
            "s3://gcp-lake-dev/silver/dunn_brothers/audit/validation_store_day_v1",
        )

    def test_runtime_role_write_scope_matches_target_layout(self) -> None:
        policy = json.loads(
            (ROOT / "iam" / "runtime-policy.json").read_text(encoding="utf-8")
        )
        statement = next(
            item
            for item in policy["Statement"]
            if item.get("Sid") == "WriteDunnSilver"
        )
        self.assertEqual(
            set(statement["Resource"]),
            {
                "arn:aws:s3:::gcp-lake-dev/silver/dunn_brothers/materialized/*",
                "arn:aws:s3:::gcp-lake-dev/silver/dunn_brothers/audit/*",
            },
        )

    def test_date_text_rejects_non_iso_input(self) -> None:
        with self.assertRaises(ValueError):
            date_text("08/16/2026")

    def test_quality_uses_repairs_and_store_specific_handoffs(self) -> None:
        sql = quality_rows_sql("2025-01-01", "2025-01-31")
        self.assertIn("plum_targeted_repair", sql)
        self.assertIn("control.plum_start_date", sql)
        self.assertIn("DATE '2026-01-19'", sql)
        self.assertIn("DATE '2025-01-01'", sql)
        self.assertIn("DATE '2025-01-31'", sql)

    def test_canonical_uses_only_required_present_source(self) -> None:
        sql = canonical_rows_sql("2026-07-01", "2026-07-31")
        self.assertIn("quality.is_required_source", sql)
        self.assertIn("quality.source_store_day_present", sql)
        self.assertIn("source.report_net_sales_cents", sql)

    def test_quarantine_retains_non_authoritative_sources(self) -> None:
        sql = quarantine_rows_sql("2026-01-01", "2026-01-31")
        self.assertIn("outside_authoritative_source_window", sql)
        self.assertIn("no_control_store_day", sql)
        self.assertIn("source.source_dataset <> expected.required_source_dataset", sql)

    def test_refresh_replaces_each_window_in_dependency_order(self) -> None:
        statements = refresh_statements("2026-08-01", "2026-08-16")
        self.assertEqual(
            [label for label, _ in statements],
            [
                "delete_quality",
                "insert_quality",
                "delete_canonical",
                "insert_canonical",
                "delete_quarantine",
                "insert_quarantine",
                "delete_validation",
                "insert_validation",
            ],
        )
        sql = "\n".join(statement for _, statement in statements)
        for table in (
            QUALITY_TABLE,
            CANONICAL_TABLE,
            QUARANTINE_TABLE,
            VALIDATION_TABLE,
        ):
            self.assertIn(f"DELETE FROM {table}", sql)
            self.assertIn(f"INSERT INTO {table}", sql)

    def test_preflight_requires_control_and_sources(self) -> None:
        sql = preflight_sql("2026-08-01", "2026-08-16")
        self.assertIn("control_max_date", sql)
        self.assertIn("source_max_date", sql)
        self.assertIn("webhook_max_date", sql)

    def test_validation_checks_rows_keys_sales_and_t1(self) -> None:
        sql = post_refresh_validation_sql("2026-08-01", "2026-08-16")
        self.assertIn("canonical_sales_match", sql)
        self.assertIn("quarantine_rows_match", sql)
        self.assertIn("validation_rows_match", sql)
        self.assertIn("validation_reaches_end_date", sql)
        self.assertIn("DATE '2026-08-16'", sql)


if __name__ == "__main__":
    unittest.main()
