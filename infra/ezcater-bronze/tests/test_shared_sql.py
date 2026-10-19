"""Contracts for the additive multi-brand migration; live SQL is unchanged."""
from pathlib import Path
import unittest

SQL = Path(__file__).resolve().parents[1] / 'shared-sql'


class SharedSqlTests(unittest.TestCase):
    def test_partition_templates_separate_webhook_and_details(self):
        webhook = (SQL / '001_create_webhook_raw_table.sql').read_text()
        details = (SQL / '002_create_order_details_raw_table.sql').read_text()
        for text in (webhook, details):
            self.assertIn('brand_key string', text)
            self.assertIn("'rusty_taco,dunn_brothers,mooyah'", text)
            self.assertNotIn('/rusty_taco/', text)
        self.assertIn('/${brand_key}/received_date=${webhook_received_date}/hour=${webhook_received_hour}/', webhook)
        self.assertIn('/${brand_key}/order_details/received_date=${detail_partition_date}/', details)

    def test_sanitized_brand_is_propagated_and_joined(self):
        text = (SQL / '004_create_sanitized_view.sql').read_text()
        self.assertNotIn("'rusty_taco' AS brand_key", text)
        self.assertNotIn('gcp_raw.rusty_', text)
        self.assertIn('webhook.brand_key = details.brand_key', text)
        self.assertEqual(text.count('    brand_key,\n    raw_line,'), 3)

    def test_copy_preserves_original_rows_and_ingestion_time(self):
        text = (SQL / '005_copy_bronze.sql').read_text()
        self.assertIn('SELECT * FROM gcp_bronze.ezcater_order_snapshots_v1', text)
        self.assertIn('s3://gcp-lake-dev/bronze/ezcater/order_snapshots_v1', text)
        self.assertNotIn('current_timestamp', text)
        self.assertNotIn('DROP TABLE', text)


if __name__ == '__main__':
    unittest.main()
