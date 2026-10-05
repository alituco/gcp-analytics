"""Exercise the producer and the real Bronze reader together, without AWS."""
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

from test_ingestion import CONFIG, NOW, FakeS3, FakeAPI, FakeAWSFailure, page, job
from shopify_api import SafeTestError

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'shopify-raw-to-bronze'))
import worker


def responses(count, continued=False, financial_continued=False):
    result = []
    for start in range(0, count, 5):
        nodes, continuations = [], []
        for i in range(start, min(start + 5, count)):
            oid = f'gid://shopify/Order/{i+1}'
            line = dict(id=f'gid://shopify/LineItem/{2*i+1}', name='Coffee', title='Coffee',
                        quantity=1, currentQuantity=1, product=None, variant=None)
            sale = dict(id=f'gid://shopify/ProductSale/{i+1}', actionType='ORDER', lineType='PRODUCT',
                        quantity=1, lineItem={'id': line['id']})
            for name in ('totalAmount', 'totalDiscountAmountBeforeTaxes', 'totalDiscountAmountAfterTaxes', 'totalTaxAmount'):
                sale[name] = {'shopMoney': {'amount': '10.00' if name == 'totalAmount' else '0.00', 'currencyCode': 'USD'}}
            agreement = dict(id=f'gid://shopify/OrderAgreement/{i+1}', happenedAt='2026-09-23T09:00:00Z',
                             reason='ORDER', sales=page([sale], 'sale-after' if financial_continued else None))
            node = dict(id=oid, name=f'#{i+1}', createdAt='2026-09-23T09:00:00Z',
                        updatedAt='2026-09-23T10:00:00Z', displayFinancialStatus='PENDING',
                        displayFulfillmentStatus='UNFULFILLED', test=False, taxesIncluded=False,
                        currencyCode='USD', presentmentCurrencyCode='USD',
                        agreements={'edges': [{'cursor': 'agreement-1', 'node': agreement}],
                                    'pageInfo': {'hasNextPage': False, 'endCursor': None}},
                        lineItems=page([line], 'more' if continued else None))
            nodes.append(node)
            if continued:
                continuations.append({'order': {'id': oid, 'updatedAt': node['updatedAt'],
                    'lineItems': page([{**line, 'id': f'gid://shopify/LineItem/{2*i+2}'}])}})
            if financial_continued:
                second_sale = {**sale, 'id': f'gid://shopify/ProductSale/{100000+i+1}'}
                continuations.append({'order': {'id': oid, 'updatedAt': node['updatedAt'],
                    'agreements': {'nodes': [{**agreement, 'sales': page([second_sale])}]}}})
        result.append({'orders': page(nodes, f'after-{start}' if start+5 < count else None)})
        result.extend(continuations)
    return result


class BatchLimitTests(unittest.TestCase):
    def run_job(self, pages, s3=None):
        s3 = s3 or FakeS3()
        config = {**CONFIG, 'financialHistoryEnabled': True}
        result = job.ingest(config, job.Storage(s3, config), FakeAPI(pages), now=NOW)
        return result, s3

    def assert_loadable(self, s3, expected_orders, expected_lines, fulfillment=False):
        class Reader:
            def read(self, key):
                return s3.objects[key], 'etag'
        keys = [key for key in s3.objects if '/completed/' in key]
        ids, total_lines = [], 0
        with patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'true', 'FULFILLMENT_HISTORY_ENABLED': 'true' if fulfillment else 'false'}):
            for key in keys:
                manifest, _, envelopes, _ = worker.source(Reader(), key)
                self.assertLessEqual(len(manifest['objects']), 100)
                self.assertEqual(manifest['financialHistoryVersion'], 1)
                if fulfillment:
                    orders, items = worker.convert(manifest, key, envelopes, '2026-09-23 12:00:00.000')
                    worker.attach_fulfillments(manifest, key, envelopes, orders, items)
                    self.assertTrue(all(order['fulfillment_history_version'] == 1 for order in orders))
                total_lines += manifest['lineItemCount']
                for _, env in envelopes:
                    if env['kind'] == 'orders':
                        ids.extend(node['id'] for node in env['response']['data']['orders']['nodes'])
        self.assertEqual(len(ids), expected_orders)
        self.assertEqual(len(set(ids)), expected_orders)
        self.assertEqual(total_lines, expected_lines)
        return keys

    def test_501_financial_orders_publish_two_loadable_batches_before_checkpoint(self):
        result, s3 = self.run_job(responses(501))
        keys = self.assert_loadable(s3, 501, 501)
        self.assertEqual(len(keys), 2)
        self.assertEqual(result['orderCount'], 501)
        self.assertEqual(result['rawFiles'], 101)
        self.assertEqual(result['agreementCount'], 501)
        self.assertEqual(result['saleCount'], 501)
        self.assertEqual(result['batchCount'], 2)
        self.assertEqual(result['completionUris'], ['s3://gcp-lake-dev/' + key for key in keys])
        checkpoint = json.loads(s3.objects[CONFIG['checkpointKey']])
        self.assertEqual(checkpoint['completionKey'], keys[-1])
        self.assertEqual(checkpoint['runId'], result['runId'])
        self.assertTrue(result['checkpointAdvanced'])
        self.assertEqual(s3.writes[-1]['Key'], CONFIG['checkpointKey'])

    def test_line_continuations_stay_with_their_parent_when_splitting(self):
        result, s3 = self.run_job(responses(200, continued=True))
        keys = self.assert_loadable(s3, 200, 400)
        self.assertEqual(len(keys), 3)
        self.assertEqual(result['lineItemCount'], 400)
        self.assertEqual(result['extraLineItemPages'], 200)

    def test_nested_financial_pages_remain_complete_across_batch_boundaries(self):
        result, s3 = self.run_job(responses(200, continued=True, financial_continued=True))
        keys = self.assert_loadable(s3, 200, 400)
        self.assertEqual(len(keys), 3)
        self.assertEqual(result['agreementCount'], 200)
        self.assertEqual(result['saleCount'], 400)
        self.assertEqual(result['financialFiles'], 200)

    def test_fulfillment_artifacts_and_counts_follow_the_correct_split_batch(self):
        def capture(order, api, save, observer=None):
            parent = {key: order[key] for key in ('id', 'updatedAt', 'displayFulfillmentStatus')}
            parent.update(fulfillments=[], fulfillmentsCount={'count': 0, 'precision': 'EXACT'})
            save('fulfillment_history', None, {'id': order['id']}, {'data': {'order': parent}})
            return dict(fulfillmentOrderCount=1, fulfillmentCount=0,
                        fulfillmentLineItemCount=0, fulfillmentEventCount=0)
        s3 = FakeS3()
        config = {**CONFIG, 'financialHistoryEnabled': True, 'fulfillmentHistoryEnabled': True}
        with patch('fulfillment_history.collect_history', side_effect=capture):
            result = job.ingest(config, job.Storage(s3, config), FakeAPI(responses(501)), now=NOW)
        self.assert_loadable(s3, 501, 501, fulfillment=True)
        self.assertEqual(result['fulfillmentOrderCount'], 501)
        self.assertEqual(result['fulfillmentFiles'], 501)

    def test_later_manifest_failure_keeps_checkpoint_and_retry_window(self):
        class FailSecondCompletion(FakeS3):
            completions = 0
            def put_object(self, **args):
                if '/completed/' in args['Key']:
                    self.completions += 1
                    if self.completions == 2:
                        raise FakeAWSFailure('AccessDenied')
                return super().put_object(**args)
        s3 = FailSecondCompletion()
        with self.assertRaisesRegex(SafeTestError, 'AccessDenied'):
            self.run_job(responses(501), s3)
        self.assertNotIn(CONFIG['checkpointKey'], s3.objects)
        self.assert_loadable(s3, 500, 500)
        # A fresh invocation starts at the same time window, not after the first
        # published subset. Replays become ordinary newer order snapshots.
        api = FakeAPI(responses(501))
        config = {**CONFIG, 'financialHistoryEnabled': True}
        result = job.ingest(config, job.Storage(s3, config), api, now=NOW)
        self.assertTrue(result['checkpointAdvanced'])
        self.assertEqual(result['orderCount'], 501)
        self.assertIn(CONFIG['initialStart'], api.requests[0][1]['query'])

    def test_manual_single_batch_fails_before_publishing_an_unloadable_manifest(self):
        from datetime import timedelta
        s3 = FakeS3()
        config = {**CONFIG, 'financialHistoryEnabled': True}
        with self.assertRaisesRegex(SafeTestError, 'BATCH_EXCEEDS_BRONZE_LIMITS'):
            job.collect_batch(config, job.Storage(s3, config), FakeAPI(responses(501)),
                              NOW-timedelta(days=1), NOW, NOW, 'a'*32)
        self.assertFalse(any('/completed/' in key for key in s3.objects))
        self.assertNotIn(CONFIG['checkpointKey'], s3.objects)

    def test_an_individually_oversized_order_never_publishes(self):
        first = responses(1)[0]
        node = first['orders']['nodes'][0]
        node['lineItems']['pageInfo'] = {'hasNextPage': True, 'endCursor': 'line-0'}
        pages = [first]
        for i in range(100):
            line = {**node['lineItems']['nodes'][0], 'id': f'gid://shopify/LineItem/{i+2}'}
            pages.append({'order': {'id': node['id'], 'updatedAt': node['updatedAt'],
                'lineItems': page([line], f'line-{i+1}' if i < 99 else None)}})
        s3 = FakeS3()
        with self.assertRaisesRegex(SafeTestError, 'ORDER_PAGE_EXCEEDS_BRONZE_LIMITS'):
            self.run_job(pages, s3)
        self.assertFalse(any('/completed/' in key for key in s3.objects))
        self.assertNotIn(CONFIG['checkpointKey'], s3.objects)
