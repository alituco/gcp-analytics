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
    ITEM_CONTEXT_COLUMNS,
    ITEM_SCHEMA_COLUMNS,
    ITEM_CONTEXT_GUARD_COLUMNS,
    items_context_enrichment_sql,
    items_context_fingerprint_sql,
    items_context_schema_sql,
    items_merge_sql,
    items_normalized_source_sql,
    items_source_preflight_sql,
    items_validation_sql,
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
        # Raw JSON may be read to distinguish item occurrences, but is never
        # included in the physical table's final projection.
        self.assertNotIn("raw_json", checks)
        self.assertNotIn("raw_json", items.rsplit("SELECT", 1)[1])

    def test_item_source_contract_is_shared_and_guarded(self) -> None:
        normalized = items_normalized_source_sql(
            config(), "2026-10-12", "2026-10-15"
        )
        self.assertIn("row_number() OVER", normalized)
        self.assertIn("COALESCE(_identity_raw_json, '')", normalized)
        self.assertIn("'|occurrence-v1:'", normalized)
        self.assertNotIn("SELECT DISTINCT", normalized)
        financial = items_normalized_source_sql(config(), "2026-10-12", "2026-10-15", include_context=False)
        self.assertIn(financial, items_bootstrap_sql(
            config(), "2026-10-12", "2026-10-15"
        ))
        self.assertIn(financial, items_validation_sql(
            config(), "2026-10-12", "2026-10-15"
        ))
        self.assertNotIn("item_context_candidates", financial)
        preflight = items_source_preflight_sql(
            config(), "2026-10-12", "2026-10-15"
        )
        self.assertNotIn("item_context_candidates", preflight)
        self.assertIn("checks.item_count <> COALESCE(items.item_rows, 0)", preflight)
        self.assertIn("checks.source_s3_uri = items.source_s3_uri", preflight)
        self.assertIn("captured.source_s3_uri = checks.source_s3_uri", preflight)
        self.assertIn("captured.item_count = checks.item_count", preflight)
        self.assertIn("source_dataset = 'plum_current_packets' OR _occurrence = 1", preflight)
        # Each expensive view occurs once: Athena inlines CTE references.
        self.assertEqual(preflight.count("FROM gcp_silver.rusty_items_clean_v6"), 1)
        self.assertEqual(preflight.count("FROM gcp_silver.rusty_checks_clean_v6"), 1)
        merge = items_merge_sql(config(), "2026-10-12", "2026-10-15")
        self.assertNotIn("item_context_candidates", merge)
        self.assertIn("existing.item_context_snapshot_id = desired.item_context_snapshot_id", merge)
        self.assertIn("WHEN MATCHED AND source._delete THEN DELETE", merge)
        self.assertIn("WHEN NOT MATCHED AND NOT source._delete THEN INSERT", merge)
        self.assertIn("GROUP BY 1, 2, 3, 4", merge)
        self.assertIn("FULL OUTER JOIN existing_item_keys", merge)
        self.assertIn("_expected_item_rows = _actual_item_rows", merge)
        self.assertIn("COALESCE(_snapshot_metadata_valid, false)", merge)
        self.assertIn("COALESCE(_materialized_snapshot_matches, false)", merge)
        self.assertNotIn("CROSS JOIN item_preflight", merge)
        self.assertNotIn("UNION ALL", merge)
        self.assertNotIn("NOT EXISTS", merge)
        self.assertEqual(merge.count("FROM gcp_silver.rusty_items_clean_v6"), 1)
        self.assertEqual(merge.count("FROM gcp_silver.rusty_checks_clean_v6"), 1)
        self.assertIn("quantity_matches", items_validation_sql(config(), "2026-10-12", "2026-10-15"))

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

    def test_context_schema_is_additive_and_enrichment_cannot_mutate_sales(self):
        ddl = items_context_schema_sql(config().target_items_table, ITEM_CONTEXT_COLUMNS)
        self.assertEqual(ddl, "ALTER TABLE gcp_silver.rusty_items_materialized_v1 ADD COLUMNS (combo_context_status string, parent_item_id string, parent_item_name string)")
        with self.assertRaises(ValueError):
            items_context_schema_sql(config().target_items_table, ("amount_cents",))
        sql = items_context_enrichment_sql(config(), "2026-10-28", "2026-10-28")
        self.assertNotIn("DELETE", sql)
        self.assertNotIn("WHEN NOT MATCHED", sql)
        self.assertIn("AND source_dataset = 'plum_current_packets'", sql)
        self.assertIn("target.item_context_snapshot_id = source.item_context_snapshot_id", sql)
        self.assertNotIn("JOIN item_context_rows", sql)
        self.assertIn("filter(_context_receipt_items", sql)
        for column in ITEM_CONTEXT_GUARD_COLUMNS:
            self.assertIn(f"target.{column} IS NOT DISTINCT FROM source.{column}", sql)
        mutation = sql.split("THEN UPDATE SET", 1)[1]
        self.assertEqual(mutation.strip(), ",\n  ".join(f"{column} = source.{column}" for column in ITEM_CONTEXT_COLUMNS))
        fingerprint = items_context_fingerprint_sql(config(), "2026-10-28", "2026-10-28")
        self.assertIn("materialized_at", fingerprint)
        self.assertIn("quantity", fingerprint)
        self.assertIn("amount_cents", fingerprint)
        self.assertNotIn("combo_context_status", fingerprint.split("AS core_checksum", 1)[0])
        self.assertIn("missing_snapshot_items", fingerprint)
        self.assertIn("unknown_context_items", fingerprint)
        self.assertIn("item_context_snapshot_id", fingerprint)
        self.assertIn("item_context_snapshot_id string", items_context_schema_sql(config().target_items_table, ITEM_SCHEMA_COLUMNS))

if __name__ == "__main__":
    unittest.main()
