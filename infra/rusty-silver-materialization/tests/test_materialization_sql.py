import sys
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

from materialization_sql import (  # noqa: E402
    MaterializationConfig,
    aggregate_bootstrap_sql,
    aggregate_validation_sql,
    checks_bootstrap_sql,
    checks_merge_sql,
    date_text,
    items_bootstrap_sql,
    items_merge_sql,
)


def config() -> MaterializationConfig:
    return MaterializationConfig(
        source_checks_view="gcp_silver.rusty_checks_clean_v6",
        source_items_view="gcp_silver.rusty_items_clean_v6",
        target_checks_table="gcp_silver.rusty_checks_materialized_v1",
        target_items_table="gcp_silver.rusty_items_materialized_v1",
        target_aggregate_table="gcp_silver.rusty_validation_store_day_v2",
        checks_location=(
            "s3://gcp-lake-dev/silver/rusty_taco/materialized/checks_v1/"
        ),
        items_location=(
            "s3://gcp-lake-dev/silver/rusty_taco/materialized/items_v1/"
        ),
        aggregate_location=(
            "s3://gcp-lake-dev/silver/rusty_taco/"
            "materialized/validation_store_day_v2/"
        ),
    )


class MaterializationSqlTests(unittest.TestCase):
    def test_bootstrap_uses_iceberg_and_omits_raw_json(self) -> None:
        checks = checks_bootstrap_sql(
            config(), "2024-06-01", "2026-07-30"
        )
        items = items_bootstrap_sql(
            config(), "2024-06-01", "2026-07-30"
        )
        for sql in (checks, items):
            self.assertIn("table_type = 'ICEBERG'", sql)
            self.assertIn("partitioning = ARRAY['month(business_date)']", sql)
            self.assertIn(
                "CAST(current_timestamp AS timestamp(3)) AS materialized_at",
                sql,
            )
            self.assertNotIn("raw_json", sql)

    def test_incremental_merges_use_stable_keys_and_date_window(self) -> None:
        checks = checks_merge_sql(
            config(), "2026-06-25", "2026-07-30"
        )
        items = items_merge_sql(config(), "2026-06-25", "2026-07-30")
        self.assertIn("target.check_key = source.check_key", checks)
        self.assertIn("target.item_key = source.item_key", items)
        self.assertIn(
            "business_date BETWEEN DATE '2026-06-25' "
            "AND DATE '2026-07-30'",
            checks,
        )

    def test_aggregate_reads_only_materialized_tables(self) -> None:
        sql = aggregate_bootstrap_sql(
            config(), "2024-06-01", "2026-07-30"
        )
        self.assertIn("gcp_silver.rusty_checks_materialized_v1", sql)
        self.assertIn("gcp_silver.rusty_items_materialized_v1", sql)
        self.assertNotIn("rusty_checks_clean_v6", sql)
        self.assertNotIn("rusty_items_clean_v6", sql)
        self.assertIn("gift_card_checks AS", sql)
        self.assertIn("item_checks AS", sql)
        self.assertIn(
            "sum(checks.net_sales_cents) AS reconciled_item_sales_cents",
            sql,
        )
        self.assertIn("checks.check_key = item_checks.check_key", sql)
        self.assertIn(
            "sum(CASE WHEN check_key IS NULL THEN 0 ELSE 1 END)",
            sql,
        )
        self.assertIn("greatest(checks.net_sales_cents, 0)", sql)
        self.assertIn(
            "WHERE checks.business_date BETWEEN DATE '2024-06-01'",
            sql,
        )
        validation = aggregate_validation_sql(
            config(), "2024-06-01", "2026-07-30"
        )
        self.assertIn("check_sales_matches", validation)
        self.assertIn("item_sales_matches", validation)
        self.assertIn("reconciled_item_sales_matches", validation)
        self.assertIn("gift_card_matches", validation)

    def test_invalid_dates_and_identifiers_are_rejected(self) -> None:
        with self.assertRaises(ValueError):
            date_text("07/30/2026")
        invalid = MaterializationConfig(
            **{
                **config().__dict__,
                "target_checks_table": "gcp_silver.bad;drop table x",
            }
        )
        with self.assertRaises(ValueError):
            checks_bootstrap_sql(invalid, "2024-06-01", "2026-07-30")

if __name__ == "__main__":
    unittest.main()
