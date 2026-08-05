import sys
import unittest
from pathlib import Path

LAMBDA_DIR = Path(__file__).resolve().parents[1] / "lambda"
sys.path.insert(0, str(LAMBDA_DIR))

from materialization import (  # noqa: E402
    TABLE_SPECS,
    TableSpec,
    add_columns_sql,
    bootstrap_sql,
    date_text,
    delete_sql,
    insert_sql,
    validation_sql,
)


COLUMNS = [
    ("order_id", "string"),
    ("raw_row_hash", "string"),
    ("landing_date", "date"),
]


class MaterializationSqlTests(unittest.TestCase):
    def test_inventory_has_sixteen_unique_source_and_target_tables(self):
        self.assertEqual(len(TABLE_SPECS), 16)
        self.assertEqual(len({spec.source for spec in TABLE_SPECS}), 16)
        self.assertEqual(len({spec.target for spec in TABLE_SPECS}), 16)

    def test_secure_tables_remain_in_silver_secure(self):
        secure_sources = {
            "olo_customer_login_providers",
            "olo_customers_secure",
            "olo_delivery_addresses_secure",
            "olo_order_raw_payloads",
        }
        actual = {
            spec.source_table
            for spec in TABLE_SPECS
            if "/silver_secure/" in spec.location
        }
        self.assertEqual(actual, secure_sources)

    def test_bootstrap_preserves_columns_and_partitions_by_landing_month(self):
        spec = TABLE_SPECS[13]
        sql = bootstrap_sql(spec, COLUMNS)
        self.assertIn("CREATE TABLE gcp_silver.olo_orders_v1", sql)
        self.assertIn("FROM gcp_bronze.olo_orders_clean", sql)
        self.assertIn("partitioning = ARRAY['month(landing_date)']", sql)
        self.assertIn("raw_row_hash", sql)
        self.assertIn("silvered_at", sql)

    def test_order_refresh_removes_all_children_for_touched_orders(self):
        spec = TableSpec(
            "olo_order_items",
            "olo_order_items_v1",
            "s3://gcp-lake-dev/silver/olo/order_items_v1/",
        )
        delete = delete_sql(spec, "2026-08-01", "2026-08-05")
        insert = insert_sql(spec, COLUMNS, "2026-08-01", "2026-08-05")
        self.assertIn("gcp_bronze.olo_order_raw_payloads", delete)
        self.assertIn("order_id IN", delete)
        self.assertIn("order_id IN", insert)
        self.assertIn("DATE '2026-08-01'", insert)
        self.assertIn("DATE '2026-08-05'", insert)

    def test_raw_payload_refresh_uses_landing_date(self):
        spec = next(
            spec
            for spec in TABLE_SPECS
            if spec.source_table == "olo_order_raw_payloads"
        )
        delete = delete_sql(spec, "2026-08-01", "2026-08-05")
        insert = insert_sql(spec, COLUMNS, "2026-08-01", "2026-08-05")
        self.assertNotIn("order_id IN", delete)
        self.assertIn("landing_date BETWEEN", delete)
        self.assertIn("source.landing_date BETWEEN", insert)

    def test_store_map_refreshes_as_a_complete_small_dimension(self):
        spec = next(
            spec for spec in TABLE_SPECS if spec.source_table == "olo_store_vendor_map"
        )
        self.assertEqual(
            delete_sql(spec, "2026-08-01", "2026-08-05"),
            f"DELETE FROM {spec.target}",
        )
        self.assertNotIn(
            "WHERE",
            insert_sql(spec, COLUMNS, "2026-08-01", "2026-08-05"),
        )

    def test_validation_compares_rows_exact_hash_groups_and_date_bounds(self):
        sql = validation_sql(TABLE_SPECS[13])
        self.assertIn("row_count_matches", sql)
        self.assertIn("FULL OUTER JOIN target_hashes", sql)
        self.assertIn("hash_groups_match", sql)
        self.assertIn("first_date_matches", sql)
        self.assertIn("latest_date_matches", sql)

    def test_schema_addition_and_date_validation_fail_closed(self):
        sql = add_columns_sql(TABLE_SPECS[13], [("new_field", "string")])
        self.assertIn("ADD COLUMNS", sql)
        self.assertIn("new_field string", sql)
        with self.assertRaises(ValueError):
            date_text("2026-02-30")
        with self.assertRaises(ValueError):
            insert_sql(TABLE_SPECS[13], COLUMNS, "2026-08-05", "2026-08-01")


if __name__ == "__main__":
    unittest.main()
