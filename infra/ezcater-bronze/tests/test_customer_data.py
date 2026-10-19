import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('customer_data', ROOT / 'customer_data.py')
customer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(customer)
TARGET = 'gcp_bronze.ezcater_order_snapshots_v1'
RAW = 'gcp_raw.rusty_ezcater_order_details_raw_v1'
SOURCE = 'gcp_raw.rusty_ezcater_order_details_sanitized_v1'


class CustomerDataTests(unittest.TestCase):
    def test_backfill_only_updates_customer_fields_on_exact_original_payload(self):
        sql = customer.backfill_sql(TARGET, RAW)
        self.assertIn('target.source_payload_sha256 = source.payload_sha256', sql)
        self.assertIn('target.source_order_details_s3_path = source.raw_path', sql)
        self.assertIn('target.customer_data_version IS NULL', sql)
        assignments = sql.split('UPDATE SET\n')[1]
        self.assertEqual({line.strip().split(' = ')[0] for line in assignments.split(',\n')}, set(customer.COLUMNS))
        self.assertNotIn('WHEN NOT MATCHED', sql)

    def test_ingestion_is_still_insert_only_and_carries_all_customer_columns(self):
        sql = customer.merge_sql((ROOT / 'sql/006_merge_new_snapshots.sql').read_text(), SOURCE, RAW)
        self.assertNotIn('UPDATE SET', sql)
        self.assertIn('details.payload_sha256 = base.source_payload_sha256', sql)
        for col in customer.COLUMNS:
            self.assertIn(f'    source.{col},', sql)

    def test_nulls_empty_values_and_order_of_item_notes_are_preserved(self):
        sql = customer.projection()
        self.assertIn("'null') IS NOT NULL THEN CAST", sql)
        self.assertNotIn('COALESCE', sql)
        self.assertIn('TRANSFORM(TRY_CAST', sql)
        for field in ('labelFor', 'noteToCaterer', 'specialInstructions', 'street3', 'zip'):
            self.assertIn(field, sql)

    def test_validation_checks_null_safe_equality_without_returning_customers(self):
        sql = customer.validation_sql(TARGET, RAW)
        for col in customer.COLUMNS:
            self.assertIn(f'b.{col} IS DISTINCT FROM r.{col}', sql)
        self.assertIn('duplicate_customer_join_rows', sql)
        for operation in (customer.alter_sql, lambda target: customer.backfill_sql(target, RAW)):
            with self.assertRaises(ValueError):
                operation('unapproved.table')

    def test_schema_addition_is_idempotently_rendered(self):
        self.assertIsNone(customer.alter_sql(TARGET, customer.COLUMNS))
        partial = customer.alter_sql(TARGET, ('customer',))
        self.assertNotIn('customer struct', partial)
        self.assertIn('event_contact struct', partial)
