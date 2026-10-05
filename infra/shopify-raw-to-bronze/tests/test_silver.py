"""Execute the core ranking/join SQL locally; date conversion is checked in Athena."""
import sqlite3
import unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from schema import ORDERS, ITEMS, BATCHES, SCHEMAS
from silver import (orders_select, items_select, CURRENT_ORDERS, comparison_sql,
                    events_select, reconciled_comparison_sql)


class SilverTests(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(':memory:')
        for name in ('gcp_bronze','gcp_silver'):
            self.db.execute(f"ATTACH DATABASE ':memory:' AS {name}")
        self.db.create_function('with_timezone',2,lambda v,z:v)
        self.db.create_function('at_timezone',2,lambda v,z:v)
        for table,schema in SCHEMAS.items():
            self.db.execute(f'CREATE TABLE gcp_bronze.{table} (' + ', '.join(n+' TEXT' for n,_ in schema)+')')

    def tearDown(self): self.db.close()

    def insert(self, table, **row):
        self.db.execute(f'INSERT INTO gcp_bronze.{table} ('+', '.join(row)+') VALUES ('+
                        ', '.join('?' for _ in row)+')',list(row.values()))

    def order(self, snapshot, updated, captured, published=True, shop='shop-a', **extra):
        common=dict(brand_id='dunn_brothers',shop_domain=shop,source_system='shopify_api',
                    order_id='123',source_batch_id=snapshot,source_manifest_key=snapshot)
        self.insert(ORDERS,**common,order_snapshot_id=snapshot,updated_at=updated,
                    captured_at=captured,ingested_at=captured,created_at='2026-01-01',**extra)
        if published:
            self.insert(BATCHES,**{k:v for k,v in common.items() if k!='order_id'})
        self.insert(ITEMS,**common,order_snapshot_id=snapshot,line_item_id=snapshot+'-line')

    def test_latest_source_update_wins_not_last_backfill_capture(self):
        self.order('old','2026-01-01','2026-09-24')
        self.order('new','2026-02-01','2026-09-23')
        cur=self.db.execute(orders_select());rows=[dict(zip([x[0] for x in cur.description],r)) for r in cur]
        self.assertEqual([r['order_snapshot_id'] for r in rows],['new'])

    def test_unpublished_is_invisible_and_shop_ids_do_not_collide(self):
        self.order('a','2026-01-01','2026-09-24')
        self.order('b','2026-02-01','2026-09-24',published=False)
        self.order('c','2026-01-01','2026-09-24',shop='shop-b')
        self.assertEqual(len(self.db.execute(orders_select()).fetchall()),2)

    def test_items_follow_exact_winning_order_snapshot(self):
        self.order('old','2026-01-01','2026-09-24')
        self.order('new','2026-02-01','2026-09-24')
        self.db.execute(f'CREATE TABLE gcp_silver.{CURRENT_ORDERS} AS '+orders_select())
        cur=self.db.execute(items_select()); rows=[dict(zip([x[0] for x in cur.description],r)) for r in cur]
        self.assertEqual([r['line_item_id'] for r in rows],['new-line'])

    def test_stable_snapshot_tiebreaker(self):
        self.order('a','2026-01-01','2026-09-24')
        self.order('z','2026-01-01','2026-09-24')
        cur=self.db.execute(orders_select());r=dict(zip([x[0] for x in cur.description],cur.fetchone()))
        self.assertEqual(r['order_snapshot_id'],'z')

    def test_channel_backfill_preserves_one_winner_and_matching_items(self):
        self.order('legacy','2026-01-01','2026-09-23',current_total='12.3400')
        self.order('enriched','2026-01-01','2026-09-25',current_total='12.3400',
                   source_name='web',sales_channel='Online Store')
        cur=self.db.execute(orders_select());rows=[dict(zip([x[0] for x in cur.description],r)) for r in cur]
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['sales_channel'],'Online Store')
        self.assertEqual(rows[0]['current_total'],'12.3400')
        self.db.execute(f'CREATE TABLE gcp_silver.{CURRENT_ORDERS} AS '+orders_select())
        cur=self.db.execute(items_select());items=[dict(zip([x[0] for x in cur.description],r)) for r in cur]
        self.assertEqual([r['line_item_id'] for r in items],['enriched-line'])

    def test_older_enriched_snapshot_cannot_replace_newer_order(self):
        self.order('enriched_old','2026-01-01','2026-09-25',source_name='web',sales_channel='Online Store')
        self.order('newer','2026-02-01','2026-09-23')
        cur=self.db.execute(orders_select());r=dict(zip([x[0] for x in cur.description],cur.fetchone()))
        self.assertEqual(r['order_snapshot_id'],'newer')
        self.assertIsNone(r['sales_channel'])

    def test_comparison_is_local_date_bounded_and_explicit_about_refunds(self):
        sql=comparison_sql()
        self.assertIn("order_date < DATE '2026-09-24'",sql)
        self.assertIn('WHERE NOT is_test',sql)
        self.assertIn('lifetime_refunds_not_period_reversals',sql)
        self.assertNotIn('AS sales_reversals',sql)

    def test_financial_history_ranks_whole_order_not_independent_sales(self):
        sql=events_select()
        self.assertIn('PARTITION BY brand_id,shop_domain,order_id',sql)
        self.assertIn('e.order_snapshot_id=r.order_snapshot_id',sql)
        self.assertIn('shopify_api_published_batches_v1',sql)

    def test_reconciliation_adds_only_adjustments_not_product_refunds_twice(self):
        sql=reconciled_comparison_sql()
        self.assertIn("e.line_type='ADJUSTMENT'",sql)
        self.assertIn('e.order_updated_at=o.updated_at',sql)
        self.assertIn("e.happened_date<DATE '2026-09-24'",sql)
        self.assertIn('orders_without_matching_financial_history',sql)
        self.assertNotIn('sum(refunded_amount)',sql)
        self.assertNotIn('35885',sql)


if __name__=='__main__': unittest.main()
