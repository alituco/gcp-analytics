"""Execute generated winner/item selection against adversarial local snapshots.

SQLite handles the joins/window functions. Only Iceberg time-travel table syntax
and the unchanged Chicago date expression are adapted for this offline test;
the generated publication filters, rankings, enrichment and item joins execute.
"""
import json
from pathlib import Path
import re
import sqlite3
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from model import ORDERS, ITEMS, order_schema, validate_fulfillment_history
from source import extract_sql, TABLES

BRAND, SHOP = 'dunn_brothers', 'dunn-brothers-coffee.myshopify.com'
VERSIONS = {'orders': 11, 'items': 22, 'batches': 33}
SELECTED = ['pending_zero', 'pending_legacy', 'pending_old']


def history(order_id, marker, nonempty=True):
    value = dict(id='gid://shopify/Order/' + order_id, updatedAt='2026-09-20T00:00:00Z',
                 captureMarker=marker, displayFulfillmentStatus='FULFILLED',
                 fulfillmentsCount=dict(count=int(nonempty), precision='EXACT'), fulfillments=[])
    if nonempty:
        value['fulfillments'] = [dict(id='gid://shopify/Fulfillment/10', status='SUCCESS',
            displayStatus='DELIVERED', createdAt='2026-09-20T00:00:00Z', updatedAt='2026-09-20T00:00:00Z',
            inTransitAt=None, deliveredAt='2026-09-20T00:00:00Z', estimatedDeliveryAt=None,
            totalQuantity=1, trackingInfo=[], fulfillmentLineItems=dict(nodes=[dict(
                id='gid://shopify/FulfillmentLineItem/20', quantity=1, lineItem=dict(id='gid://shopify/LineItem/30'))],
                pageInfo=dict(hasNextPage=False)), events=dict(nodes=[dict(
                    id='gid://shopify/FulfillmentEvent/40', status='DELIVERED',
                    happenedAt='2026-09-20T00:00:00Z', createdAt='2026-09-20T00:00:00Z',
                    estimatedDeliveryAt=None)], pageInfo=dict(hasNextPage=False)))]
    return value


class SelectionSqlTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(':memory:')
        self.db.row_factory = sqlite3.Row
        self.db.execute("ATTACH DATABASE ':memory:' AS gcp_bronze")
        self.db.execute(f'''CREATE TABLE gcp_bronze.{TABLES['batches']} (
            brand_id TEXT, shop_domain TEXT, source_system TEXT, source_batch_id TEXT,
            source_manifest_key TEXT, order_count INTEGER, line_item_count INTEGER, transform_version TEXT)''')
        self.order_columns = [n for n, _ in ORDERS if n != 'order_date'] + [
            'fulfillment_history_version', 'fulfillment_captured_at', 'fulfillment_history_json']
        self.item_columns = [n for n, _ in ITEMS if n != 'order_date']
        for kind, names in (('orders', self.order_columns), ('items', self.item_columns)):
            columns = ','.join('"' + n + '" ' + ('INTEGER' if n == 'fulfillment_history_version' else 'TEXT') for n in names)
            self.db.execute(f'CREATE TABLE gcp_bronze.{TABLES[kind]} ({columns})')
        self.published = set()
        # Order 1: newest parent is legacy, but an older-parent capture explicitly
        # replaces fulfillment history with a newer complete empty collection.
        self.add('original', '1', '2026-09-20', '2026-09-20', '2026-09-20', history('1', 'original'))
        self.add('latest_parent', '1', '2026-09-29', '2026-09-29', source_name='web', sales_channel='Online Store')
        self.add('pending_zero', '1', '2026-09-15', '2026-09-30', '2026-09-30', history('1', 'zero', False),
                 source_name='subscription_contract')
        self.add('unpublished', '1', '2026-10-02', '2026-10-02', '2026-10-02', history('1', 'unpublished'),
                 published=False, source_name='unpublished')
        self.add('pending_zero', '1', '2026-10-03', '2026-10-03', '2026-10-03', history('1', 'wrong-brand'), brand='other')
        # Order 2: child-only update keeps the same parent updated_at. A later
        # legacy capture wins the business row/items, without erasing that child.
        self.add('original', '2', '2026-09-28', '2026-09-28', '2026-09-28', history('2', 'old-child'))
        changed = history('2', 'new-child')
        changed['fulfillments'][0]['events']['nodes'].append(dict(
            id='gid://shopify/FulfillmentEvent/41', status='IN_TRANSIT',
            happenedAt='2026-09-19T00:00:00Z', createdAt='2026-09-30T00:00:00Z', estimatedDeliveryAt=None))
        self.add('child_only', '2', '2026-09-28', '2026-09-30', '2026-09-30', changed, source_name='web')
        self.add('pending_legacy', '2', '2026-09-28', '2026-10-01', source_name='294517')
        # Order 3: an older pending parent cannot displace an already published
        # newer parent. No complete history exists, so LEFT JOIN must retain it.
        self.add('original', '3', '2026-09-20', '2026-09-20')
        self.add('pending_old', '3', '2026-09-10', '2026-10-01', source_name='web', sales_channel='Online Store')
        self.add('not_affected', '4', '2026-09-20', '2026-09-20')

    def tearDown(self):
        self.db.close()

    def add(self, batch, oid, updated, captured, history_captured=None, value=None,
            published=True, brand=BRAND, source_name=None, sales_channel=None):
        manifest = 'manifest/' + batch
        if published and (brand, batch) not in self.published:
            self.db.execute(f'INSERT INTO gcp_bronze.{TABLES["batches"]} VALUES (?,?,?,?,?,?,?,?)',
                (brand, SHOP, 'shopify_api', batch, manifest, 1, 1, 'test'))
            self.published.add((brand, batch))
        row = dict.fromkeys(self.order_columns)
        row.update(brand_id=brand, shop_domain=SHOP, source_system='shopify_api',
                   source_batch_id=batch, source_manifest_key=manifest, schema_version=1,
                   order_id=oid, order_snapshot_id=batch + '-' + oid,
                   order_name=batch, created_at='2026-09-01T12:00:00Z',
                   updated_at=updated + 'T00:00:00Z', captured_at=captured + 'T00:00:00Z',
                   ingested_at=captured + 'T00:00:00Z', current_total='12.3400',
                   source_name=source_name, sales_channel=sales_channel)
        if value is not None:
            validate_fulfillment_history(dict(order_id=oid, fulfillment_history_version=1,
                fulfillment_captured_at=history_captured, fulfillment_history=value))
            row.update(fulfillment_history_version=1,
                       fulfillment_captured_at=history_captured + 'T00:00:00Z',
                       fulfillment_history_json=json.dumps(value, sort_keys=True))
        self.db.execute(f'INSERT INTO gcp_bronze.{TABLES["orders"]} VALUES ({",".join("?" for _ in row)})',
                        [row[n] for n in self.order_columns])
        item = {name: row.get(name) for name in self.item_columns}
        item.update(line_item_id=batch + '-line-' + oid, quantity=1, current_quantity=1,
                    discounted_line_total='12.3400')
        self.db.execute(f'INSERT INTO gcp_bronze.{TABLES["items"]} VALUES ({",".join("?" for _ in item)})',
                        [item[n] for n in self.item_columns])

    def selection(self, enabled, relation):
        sql = extract_sql(VERSIONS, BRAND, SHOP, SELECTED, fulfillment_enabled=enabled)
        # Keep the production-generated selection CTEs intact; the controls and
        # Athena JSON output serializer are independently tested by the worker.
        sql = sql.split(', pending_publications AS (', 1)[0]
        sql = re.sub(r' FOR VERSION AS OF \d+', '', sql)
        expression = "CAST(at_timezone(with_timezone(o.created_at,'UTC'),'America/Chicago') AS date)"
        self.assertEqual(sql.count(expression), 1)
        sql = sql.replace(expression, 'substr(o.created_at,1,10)')
        return [dict(row) for row in self.db.execute(sql + ' SELECT * FROM ' + relation + ' ORDER BY order_id')]

    def test_enrichment_changes_no_business_winner_or_item_selection(self):
        legacy_orders = self.selection(False, 'orders')
        enriched = self.selection(True, 'orders')
        legacy_items = self.selection(False, 'items')
        enabled_items = self.selection(True, 'items')
        self.assertEqual([{n: row[n] for n, _ in order_schema()} for row in enriched], legacy_orders)
        self.assertEqual(enabled_items, legacy_items)
        self.assertEqual([r['order_snapshot_id'] for r in enriched],
                         ['latest_parent-1', 'pending_legacy-2', 'original-3'])
        self.assertEqual([r['order_snapshot_id'] for r in enabled_items],
                         ['latest_parent-1', 'pending_legacy-2', 'original-3'])
        self.assertEqual([r['line_item_id'] for r in enabled_items],
                         ['latest_parent-line-1', 'pending_legacy-line-2', 'original-line-3'])

    def test_independent_history_preserves_new_child_and_zero_but_excludes_unpublished(self):
        rows = self.selection(True, 'orders')
        zero, child, legacy = rows
        self.assertEqual(json.loads(zero['fulfillment_history'])['fulfillments'], [])
        self.assertEqual(json.loads(zero['fulfillment_history'])['captureMarker'], 'zero')
        latest = json.loads(child['fulfillment_history'])
        self.assertEqual(latest['captureMarker'], 'new-child')
        self.assertEqual(len(latest['fulfillments'][0]['events']['nodes']), 2)
        self.assertIsNone(legacy['fulfillment_history_version'])
        self.assertIsNone(legacy['fulfillment_captured_at'])
        self.assertIsNone(legacy['fulfillment_history'])
        self.assertEqual([r['order_id'] for r in rows], ['1', '2', '3'])

    def test_source_metadata_follows_business_winner_even_when_fulfillment_differs(self):
        for enabled in (False, True):
            with self.subTest(fulfillment_enabled=enabled):
                rows=self.selection(enabled, 'orders')
                self.assertEqual([row['source_name'] for row in rows], ['web', '294517', None])
                self.assertEqual([row['sales_channel'] for row in rows], ['Online Store', None, None])
                self.assertEqual([row['source_metadata_snapshot_id'] for row in rows],
                                 ['latest_parent-1', 'pending_legacy-2', 'original-3'])
                self.assertEqual([row['source_metadata_captured_at'] for row in rows],
                                 ['2026-09-29T00:00:00Z', '2026-10-01T00:00:00Z', '2026-09-20T00:00:00Z'])
                for row in rows:
                    self.assertEqual(row['source_metadata_snapshot_id'], row['order_snapshot_id'])
                    self.assertEqual(row['source_metadata_captured_at'], row['captured_at'])
                    self.assertIsNone(row['order_tags'])

    def test_new_business_snapshot_replaces_labels_and_freshness_together(self):
        self.add('newest_business', '2', '2026-10-02', '2026-10-02', source_name='shop', sales_channel='Shop')
        row=self.selection(True, 'orders')[1]
        self.assertEqual((row['source_name'], row['sales_channel']), ('shop', 'Shop'))
        self.assertEqual(row['order_snapshot_id'], 'newest_business-2')
        self.assertEqual(row['source_metadata_snapshot_id'], row['order_snapshot_id'])
        self.assertEqual(row['source_metadata_captured_at'], '2026-10-02T00:00:00Z')
        self.assertIsNone(row['order_tags'])
        self.assertEqual(json.loads(row['fulfillment_history'])['captureMarker'], 'new-child')

    def test_item_dependency_uses_base_winners_without_fulfillment_join(self):
        sql = extract_sql(VERSIONS, BRAND, SHOP, SELECTED, fulfillment_enabled=True)
        item_cte = sql.split('), items AS (', 1)[1].split('), pending_publications AS (', 1)[0]
        base_cte = sql.split('base_orders AS (', 1)[1].split('), orders AS (', 1)[0]
        self.assertIn('JOIN base_orders o', item_cte)
        self.assertNotIn('JOIN orders o', item_cte)
        self.assertNotIn('fulfillment_ranked', base_cte)
        self.assertNotIn('fulfillment_history', base_cte)
        self.assertIn('WHERE o.snapshot_rank=1', base_cte)
        self.assertIn('LEFT JOIN fulfillment_ranked f', sql)
        for control in ("'orders' AS entity", "'items' AS entity", "'fulfillment_captures' AS entity"):
            self.assertIn(control, sql)


if __name__ == '__main__':
    unittest.main()
