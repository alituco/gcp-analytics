from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from schema import SCHEMAS, ORDERS, ITEMS, BATCHES, create_sql, merge_sql
from create_and_test import identifier, timestamp, money, convert, normalized, ORDER_MONEY, ITEM_MONEY
from transform import channel_fields


class BronzeTests(unittest.TestCase):
    def test_legacy_and_source_only_channels_are_not_inferred(self):
        self.assertEqual(channel_fields({}), dict(source_name=None, sales_channel=None))
        for source in ('294517', 'subscription_contract_checkout_one', 'shopify_draft_order'):
            self.assertEqual(channel_fields(dict(sourceName=source, channelInformation=None)),
                             dict(source_name=source, sales_channel=None))

    def test_named_channels_and_bad_types(self):
        self.assertEqual(channel_fields(dict(sourceName='web', channelInformation={
            'channelDefinition': {'channelName': 'Online Store'}})),
            dict(source_name='web', sales_channel='Online Store'))
        for node in ({'sourceName': 12}, {'channelInformation': []},
                     {'channelInformation': {'channelDefinition': []}},
                     {'channelInformation': {'channelDefinition': {'channelName': 3}}}):
            with self.assertRaises(ValueError): channel_fields(node)

    def test_tables_are_scoped_iceberg_parquet(self):
        for table in SCHEMAS:
            sql = create_sql(table)
            self.assertIn("gcp_bronze.shopify_api_", sql)
            self.assertIn("'table_type'='ICEBERG'", sql)
            self.assertIn("'format'='parquet'", sql)
            self.assertIn("'write_compression'='snappy'", sql)
            self.assertNotIn("DROP ", sql)
        self.assertIn("month(ingested_at)", create_sql(ORDERS))

    def test_merges_are_insert_only_keyed_and_escape_literals(self):
        row = {key: None for key, _ in SCHEMAS[ORDERS]}
        row.update(shop_domain="test", order_snapshot_id="abc", order_name="O'Brien")
        sql = merge_sql(ORDERS, [row])
        self.assertIn("O''Brien", sql)
        self.assertIn("t.order_snapshot_id = s.order_snapshot_id", sql)
        self.assertIn("WHEN NOT MATCHED THEN INSERT", sql)
        self.assertNotIn("WHEN MATCHED", sql)
        with self.assertRaises(ValueError):
            merge_sql(ORDERS, [])
        with self.assertRaises(ValueError):
            merge_sql(ORDERS, [row] * 101)

    def test_ids_dates_and_currency(self):
        self.assertEqual(normalized("2026-09-24 00:00:00.000", "timestamp"),
                         normalized("2026-09-24 00:00:00.000000", "timestamp"))
        self.assertEqual(identifier("gid://shopify/Order/123", "Order"), "123")
        with self.assertRaises(ValueError):
            identifier("gid://shopify/LineItem/123", "Order")
        self.assertEqual(timestamp("2026-09-24T03:00:00-07:00"), "2026-09-24 10:00:00.000")
        with self.assertRaises(ValueError):
            timestamp("2026-09-24T03:00:00")
        self.assertEqual(money({}, {"total": "x"}, "USD"), {"total": None})
        with self.assertRaises(ValueError):
            money({"x": {"shopMoney": {"amount": "1", "currencyCode": "EUR"}}}, {"total": "x"}, "USD")

    def test_conversion_and_parent_link(self):
        manifest = dict(runId="abc", shop="dunn-brothers-coffee.myshopify.com", apiVersion="2026-07",
                        windowStart="2026-09-23T00:00:00Z", windowEnd="2026-09-24T00:00:00Z",
                        contractVersion=1, orderCount=1, lineItemCount=1)
        cash = {"shopMoney": {"amount": "12.34", "currencyCode": "USD"}}
        line = dict(id="gid://shopify/LineItem/4", name="Coffee", title="Coffee", sku=None,
                    quantity=2, currentQuantity=1, product=None, variant=None,
                    **{key: cash for key in ITEM_MONEY.values()})
        node = dict(id="gid://shopify/Order/1", name="#1", createdAt="2026-09-23T02:00:00Z",
                    updatedAt="2026-09-23T03:00:00Z", displayFinancialStatus="PAID",
                    displayFulfillmentStatus="FULFILLED", test=False, taxesIncluded=False,
                    currencyCode="USD", presentmentCurrencyCode="USD", lineItems={"nodes": [line]},
                    **{key: cash for key in ORDER_MONEY.values()})
        env = dict(manifest, kind="orders", capturedAt="2026-09-24T00:00:00Z", response={"data": {"orders": {"nodes": [node]}}})
        orders, items = convert(manifest, "manifest", [("raw", env)], "2026-09-24 00:00:00.000")
        self.assertEqual(set(orders[0]), {name for name, _ in SCHEMAS[ORDERS]})
        self.assertEqual(set(items[0]), {name for name, _ in SCHEMAS[ITEMS]})
        self.assertEqual(orders[0]["order_snapshot_id"], items[0]["order_snapshot_id"])
        self.assertEqual(items[0]["current_quantity"], 1)
        self.assertEqual(orders[0]["current_total"], "12.3400")
        self.assertIsNone(orders[0]['source_name'])
        node.update(sourceName='web', channelInformation={'channelDefinition': {'channelName': 'Online Store'}})
        enriched, enriched_items = convert(manifest, 'manifest', [('raw',env)], '2026-09-24 00:00:00.000')
        self.assertEqual(enriched[0]['sales_channel'], 'Online Store')
        self.assertEqual({k:v for k,v in enriched[0].items() if k not in ('source_name','sales_channel')},
                         {k:v for k,v in orders[0].items() if k not in ('source_name','sales_channel')})
        self.assertEqual(enriched_items, items)
        with self.assertRaises(ValueError):
            convert(manifest, "manifest", [("raw", env), ("raw", env)], "now")


if __name__ == "__main__":
    unittest.main()
