import unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bulk_load import stage_select, bulk_merge, reconcile_sql
from schema import ORDERS, ITEMS


class BulkSQLTests(unittest.TestCase):
    def test_casts_money_and_timestamp_without_float_conversion(self):
        sql = stage_select(ORDERS, 'stage')
        self.assertIn('CAST(original_total AS decimal(20,4))', sql)
        self.assertIn('CAST(created_at AS timestamp)', sql)
        self.assertIn('CAST(order_id AS varchar)', sql)

    def test_merge_preserves_snapshot_and_line_identity(self):
        sql = bulk_merge(ITEMS, 'stage')
        for key in ('shop_domain', 'order_snapshot_id', 'line_item_id'):
            self.assertIn(f't.{key}=s.{key}', sql)
        self.assertNotIn('THEN UPDATE', sql)
        self.assertNotIn('DELETE', sql)

    def test_reconciliation_is_multiset_in_both_directions(self):
        sql = reconcile_sql(ORDERS, 'stage')
        self.assertEqual(sql.count('EXCEPT ALL'), 2)
        self.assertIn('SELECT count(*) FROM actual', sql)
        self.assertIn('SELECT count(*) FROM expected', sql)


if __name__ == '__main__': unittest.main()
