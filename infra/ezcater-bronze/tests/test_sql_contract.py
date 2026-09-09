from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]
SQL = ROOT / "sql"


class EzCaterBronzeSqlContractTests(unittest.TestCase):
    def read(self, name: str) -> str:
        return (SQL / name).read_text(encoding="utf-8")

    def test_raw_table_is_scoped_to_order_details(self) -> None:
        sql = self.read("002_create_order_details_raw_table.sql")
        self.assertIn(
            "raw/landing/ezcater/rusty_taco/order_details/", sql
        )
        self.assertNotIn("order_detail_failures", sql)
        self.assertIn("projection.enabled", sql)

    def test_sanitized_view_does_not_select_known_pii_paths(self) -> None:
        sql = self.read("004_create_sanitized_view.sql")
        forbidden = (
            "$.graphql_response.data.order.orderCustomer",
            "$.graphql_response.data.order.event.contact",
            "$.graphql_response.data.order.event.address",
            "$.graphql_response.data.order.taxableAddress",
            "noteToCaterer",
            "specialInstructions",
            "customerProvidedName",
        )
        for value in forbidden:
            self.assertNotIn(value, sql)
        self.assertNotIn(" AS raw_line", sql)
        self.assertIn("source_payload_sha256", sql)

    def test_bronze_is_iceberg_zstd_and_month_partitioned(self) -> None:
        sql = self.read("005_bootstrap_bronze.sql")
        self.assertIn("table_type = 'ICEBERG'", sql)
        self.assertIn("write_compression = 'ZSTD'", sql)
        self.assertIn("month(source_received_date)", sql)
        self.assertIn(
            "s3://gcp-lake-dev/bronze/ezcater/rusty_taco/"
            "order_snapshots_v1",
            sql,
        )

    def test_incremental_merge_is_insert_only_and_event_keyed(self) -> None:
        sql = self.read("006_merge_new_snapshots.sql")
        self.assertIn("MERGE INTO", sql)
        self.assertIn(
            "target.notification_id = source.notification_id", sql
        )
        self.assertIn("WHEN NOT MATCHED THEN", sql)
        self.assertNotIn("WHEN MATCHED THEN", sql)
        self.assertNotIn("UPDATE SET", sql)

    def test_money_uses_exact_subunits_v2(self) -> None:
        sql = self.read("004_create_sanitized_view.sql")
        self.assertGreaterEqual(sql.count("subunitsV2"), 8)
        self.assertNotIn("'$.graphql_response.data.order.totals.subTotal.subunits'", sql)
        self.assertIn("caterer_total_due_cents", sql)

    def test_validation_checks_physical_raw_and_money_parse_failures(self) -> None:
        sql = self.read("007_validate.sql")
        self.assertIn("physical_raw_rows", sql)
        self.assertIn("malformed_json_rows", sql)
        self.assertIn("unsupported_schema_rows", sql)
        self.assertIn("invalid_order_money_rows", sql)
        self.assertIn("invalid_item_money_values", sql)
        self.assertIn("invalid_fee_money_values", sql)
        self.assertIn("source_hour_path_mismatches", sql)

    def test_original_webhook_lineage_replaces_backfill_timestamp(self) -> None:
        webhook_sql = self.read("003_create_webhook_events_view.sql")
        sanitized_sql = self.read("004_create_sanitized_view.sql")
        self.assertIn("$.occurred_at", webhook_sql)
        self.assertIn(
            "webhook.source_webhook_s3_key = details.source_webhook_s3_key",
            sanitized_sql,
        )
        self.assertIn("webhook_occurred_at_source", sanitized_sql)


if __name__ == "__main__":
    unittest.main()
