from copy import deepcopy
from datetime import timedelta
import gzip
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
import fulfillment_history as history
import historical_backfill as backfill
import ingestion
from shopify_api import SafeTestError
from test_ingestion import FakeAPI, FakeS3, CONFIG, NOW, page
from test_historical_backfill import EVENT, SCOPES


def gid(kind, n=1):
    return f'gid://shopify/{kind}/{n}'


def order():
    return {'id': gid('Order'), 'updatedAt': '2026-09-23T10:00:00Z',
            'createdAt': '2026-09-22T14:00:00Z', 'displayFulfillmentStatus': 'FULFILLED',
            'lineItems': page([{'id': gid('LineItem'), 'quantity': 2}])}


def line(n=1):
    return {'id': gid('FulfillmentLineItem', n), 'quantity': 1, 'lineItem': {'id': gid('LineItem', n)}}


def event(n=1):
    return {'id': gid('FulfillmentEvent', n), 'status': 'IN_TRANSIT',
            'happenedAt': '2026-09-23T09:00:00Z', 'createdAt': '2026-09-23T09:05:00Z',
            'estimatedDeliveryAt': None}


def detail(n=1, status='SUCCESS'):
    return {'id': gid('Fulfillment', n), 'status': status, 'displayStatus': 'IN_TRANSIT',
            'createdAt': '2026-09-23T08:00:00Z', 'updatedAt': '2026-09-23T09:00:00Z',
            'inTransitAt': '2026-09-23T09:00:00Z', 'deliveredAt': None,
            'estimatedDeliveryAt': None, 'totalQuantity': 1,
            'trackingInfo': [{'company': 'Test carrier', 'number': 'synthetic-only', 'url': None}],
            'order': {k: order()[k] for k in ('id', 'updatedAt')},
            'fulfillmentLineItems': page([line(n)]), 'events': page([event(n)])}


def summary(records=None):
    records = [detail()] if records is None else records
    return {**{k: order()[k] for k in ('id', 'updatedAt', 'displayFulfillmentStatus')},
            'fulfillmentsCount': {'count': len(records), 'precision': 'EXACT'},
            'fulfillments': [{k: f[k] for k in ('id', 'updatedAt')} for f in records]}


class FulfillmentTests(unittest.TestCase):
    def collect(self, responses, parent=None):
        saved = []
        counts = history.collect_history(parent or order(), FakeAPI(responses), lambda *a: saved.append(a))
        return counts, saved[0][3]['data']['order']

    def test_split_and_cancelled_fulfillments_keep_exact_identity_and_fields(self):
        records = [detail(), detail(2, 'CANCELLED')]
        counts, result = self.collect([{'order': summary(records)}, *[{'fulfillment': f} for f in records],
                                      {'order': summary(records)}])
        self.assertEqual(counts, dict(fulfillmentOrderCount=1, fulfillmentCount=2,
                                     fulfillmentLineItemCount=2, fulfillmentEventCount=2))
        self.assertEqual(result['fulfillments'][1]['status'], 'CANCELLED')
        self.assertIsNone(result['fulfillments'][0]['deliveredAt'])
        self.assertEqual(result['fulfillments'][0]['trackingInfo'], records[0]['trackingInfo'])
        self.assertNotIn('order', result['fulfillments'][0])

    def test_all_children_are_paginated_and_no_partial_envelope_is_published(self):
        first = detail(); first['totalQuantity'] = 2
        first['fulfillmentLineItems'] = page([line()], 'items-next')
        first['events'] = page([event()], 'events-next')
        counts, result = self.collect([{'order': summary()}, {'fulfillment': first},
            {'fulfillment': {**detail(), 'fulfillmentLineItems': page([line(2)])}},
            {'fulfillment': {**detail(), 'events': page([event(2)])}}, {'order': summary()}])
        self.assertEqual(counts['fulfillmentLineItemCount'], 2)
        self.assertEqual(counts['fulfillmentEventCount'], 2)
        self.assertFalse(result['fulfillments'][0]['events']['pageInfo']['hasNextPage'])

    def test_zero_fulfillments_is_an_explicit_complete_snapshot(self):
        counts, result = self.collect([{'order': summary([])}, {'order': summary([])}])
        self.assertEqual(counts['fulfillmentOrderCount'], 1)
        self.assertEqual(counts['fulfillmentCount'], 0)
        self.assertEqual(result['fulfillments'], [])

    def test_count_truncation_and_inexact_counts_fail_before_storage(self):
        for count in ({'count': 2, 'precision': 'EXACT'}, {'count': 1, 'precision': 'AT_LEAST'},
                      {'count': True, 'precision': 'EXACT'}):
            saved = []
            with self.assertRaisesRegex(SafeTestError, 'INCOMPLETE_FULFILLMENTS_COUNT'):
                history.collect_history(order(), FakeAPI([{'order': {**summary(), 'fulfillmentsCount': count}}]),
                                        lambda *a: saved.append(a))
            self.assertEqual(saved, [])

    def test_parent_and_fulfillment_changes_or_duplicates_never_publish(self):
        changed_parent = {**detail(), 'order': {**detail()['order'], 'updatedAt': '2026-09-23T10:01:00Z'}}
        changed_child = {**detail(), 'updatedAt': '2026-09-23T09:01:00Z'}
        duplicated_child = {**detail(), 'fulfillmentLineItems': page([line(), line()])}
        for child in (changed_parent, changed_child, duplicated_child):
            saved = []
            with self.assertRaises(SafeTestError):
                history.collect_history(order(), FakeAPI([{'order': summary()}, {'fulfillment': child},
                                        {'order': summary()}]), lambda *a: saved.append(a))
            self.assertEqual(saved, [])

    def test_final_summary_rechecks_set_and_versions(self):
        for final in ({**summary(), 'updatedAt': '2026-09-23T10:01:00Z'}, summary([]),
                      summary([{**detail(), 'updatedAt': '2026-09-23T09:01:00Z'}])):
            saved = []
            with self.assertRaises(SafeTestError):
                history.collect_history(order(), FakeAPI([{'order': summary()}, {'fulfillment': detail()},
                                                         {'order': final}]), lambda *a: saved.append(a))
            self.assertEqual(saved, [])

    def test_incomplete_fields_and_quantity_mismatch_never_publish(self):
        for field in ('trackingInfo', 'createdAt', 'estimatedDeliveryAt', 'displayStatus'):
            child = detail(); child.pop(field)
            with self.assertRaises(SafeTestError):
                self.collect([{'order': summary()}, {'fulfillment': child}, {'order': summary()}])
        with self.assertRaisesRegex(SafeTestError, 'QUANTITY_MISMATCH'):
            self.collect([{'order': summary()}, {'fulfillment': {**detail(), 'totalQuantity': 3}},
                          {'order': summary()}])

    def test_repeated_child_cursor_and_child_auth_error_do_not_publish(self):
        first = detail(); first['events'] = page([event()], 'same')
        for second in ({'fulfillment': {**detail(), 'events': page([event(2)], 'same')}},
                       SafeTestError('shopify', 'ACCESS_DENIED')):
            saved = []
            with self.assertRaises(SafeTestError):
                history.collect_history(order(), FakeAPI([{'order': summary()}, {'fulfillment': first}, second]),
                                        lambda *a: saved.append(a))
            self.assertEqual(saved, [])

    def test_child_event_changes_are_visible_with_unchanged_parent_timestamp(self):
        _, first = self.collect([{'order': summary()}, {'fulfillment': detail()}, {'order': summary()}])
        more = detail(); more['events'] = page([event(), event(2)])
        _, later = self.collect([{'order': summary()}, {'fulfillment': more}, {'order': summary()}])
        self.assertEqual(first['updatedAt'], later['updatedAt'])
        self.assertEqual(len(later['fulfillments'][0]['events']['nodes']), 2)

    def test_batch_gate_preserves_legacy_manifest_and_enriched_batch_captures_zero(self):
        for enabled in (False, True):
            s3 = FakeS3()
            responses = [{'orders': page([order()])}]
            if enabled: responses += [{'order': summary([])}, {'order': summary([])}]
            result, _, manifest = ingestion.collect_batch({**CONFIG, 'fulfillmentHistoryEnabled': enabled},
                ingestion.Storage(s3, CONFIG), FakeAPI(responses), NOW - timedelta(days=1), NOW, NOW, 'test')
            self.assertEqual(manifest['contractVersion'], 1)
            self.assertEqual('fulfillmentHistoryVersion' in manifest, enabled)
            self.assertEqual([o['kind'] for o in manifest['objects']], ['orders'])
            if enabled:
                obj = manifest['fulfillmentObjects'][0]
                self.assertIn('-fulfillment-page-', obj['key'])
                envelope = json.loads(gzip.decompress(s3.objects[obj['key']]))
                self.assertTrue(envelope['fulfillmentCaptureComplete'])
                self.assertEqual(history.verify_envelopes(manifest, [envelope], {order()['id']: order()['updatedAt']}),
                                 {k: manifest[k] for k in history.COUNTS})
                self.assertEqual(result['fulfillmentOrderCount'], 1)

    def test_failed_child_collection_never_advances_checkpoint_or_completes_batch(self):
        s3 = FakeS3(); config = {**CONFIG, 'fulfillmentHistoryEnabled': True}
        with self.assertRaises(SafeTestError):
            ingestion.ingest(config, ingestion.Storage(s3, config), FakeAPI([
                {'orders': page([order()])}, {'order': summary()}, SafeTestError('shopify', 'ACCESS_DENIED')]), now=NOW)
        self.assertNotIn(CONFIG['checkpointKey'], s3.objects)
        self.assertFalse(any('/completed/' in k for k in s3.objects))

    def test_raw_capture_milliseconds_order_same_second_snapshots_without_changing_checkpoint_stamps(self):
        timestamps = []
        for micros in (123456, 789999):
            s3 = FakeS3(); config = {**CONFIG, 'fulfillmentHistoryEnabled': True}
            api = FakeAPI([{'orders': page([order()])}, {'order': summary([])}, {'order': summary([])}])
            with patch.object(ingestion, 'datetime', wraps=ingestion.datetime) as clock:
                clock.now.return_value = NOW.replace(microsecond=micros)
                result = ingestion.ingest(config, ingestion.Storage(s3, config), api, now=NOW)
            checkpoint = json.loads(s3.objects[CONFIG['checkpointKey']])
            manifest = json.loads(s3.objects[checkpoint['completionKey']])
            envelopes = [json.loads(gzip.decompress(s3.objects[obj['key']]))
                         for obj in manifest['objects'] + manifest['fulfillmentObjects']]
            wanted = '2026-09-23T12:00:00.' + f'{micros // 1000:03}' + 'Z'
            self.assertTrue(all(env['capturedAt'] == wanted for env in envelopes))
            timestamps.append(ingestion.parse_time(envelopes[-1]['capturedAt']))
            self.assertEqual(checkpoint['windowEnd'], '2026-09-23T11:58:00Z')
            self.assertEqual(checkpoint['windowStart'], CONFIG['initialStart'])
            self.assertEqual(checkpoint['completedAt'], '2026-09-23T12:00:00Z')
            self.assertEqual(result['windowEnd'], checkpoint['windowEnd'])
            self.assertEqual(history.verify_envelopes(manifest, envelopes[1:],
                {order()['id']: order()['updatedAt']})['fulfillmentOrderCount'], 1)
        self.assertGreater(timestamps[1], timestamps[0])

    def test_created_filter_and_observer_support_independent_child_refresh(self):
        s3, seen = FakeS3(), []
        api = FakeAPI([{'orders': page([order()])}, {'order': summary([])}, {'order': summary([])}])
        ingestion.collect_batch(CONFIG, ingestion.Storage(s3, CONFIG), api, NOW - timedelta(days=1), NOW, NOW,
            'test', created=True, fulfillment=True, extra_filter='id:1 OR id:2', fulfillment_observer=seen.append)
        self.assertIn('(id:1 OR id:2)', api.requests[0][1]['query'])
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0]['fulfillments'], [])

    def test_readback_rejects_missing_duplicate_or_incomplete_capture(self):
        s3 = FakeS3()
        _, _, m = ingestion.collect_batch(CONFIG, ingestion.Storage(s3, CONFIG), FakeAPI([
            {'orders': page([order()])}, {'order': summary([])}, {'order': summary([])}]),
            NOW - timedelta(days=1), NOW, NOW, 'test', fulfillment=True)
        env = json.loads(gzip.decompress(s3.objects[m['fulfillmentObjects'][0]['key']]))
        for pages in ([], [env, env], [{**env, 'fulfillmentCaptureComplete': False}]):
            with self.assertRaises(SafeTestError):
                history.verify_envelopes(m, pages, {order()['id']: order()['updatedAt']})

    def test_request_budget_is_bounded_and_time_guard_still_precedes_calls(self):
        for config, calls, succeeds in ((CONFIG, 300, False),
                ({**CONFIG, 'fulfillmentHistoryEnabled': True}, 300, True),
                ({**CONFIG, 'fulfillmentHistoryEnabled': True}, 1200, False),
                ({**CONFIG, 'maxApiRequests': 20}, 20, False)):
            api = ingestion.Shopify(config, None); api.token = 'synthetic-token'; api.calls = calls
            with patch.object(ingestion, 'post_json', return_value=({'data': {}}, CONFIG['apiVersion'])) as post:
                if succeeds:
                    api.query('query SafeProbe { shop { id } }', {})
                    self.assertEqual(post.call_count, 1)
                else:
                    with self.assertRaisesRegex(SafeTestError, 'REQUEST_LIMIT'):
                        api.query('query', {})
                    post.assert_not_called()
        class Context:
            def get_remaining_time_in_millis(self): return 44000
        api = ingestion.Shopify({**CONFIG, 'maxApiRequests': 1200}, Context()); api.token = 'synthetic-token'
        with patch.object(ingestion, 'post_json') as post:
            with self.assertRaisesRegex(SafeTestError, 'TIME_BUDGET'):
                api.query('query', {})
            post.assert_not_called()

    def test_queries_do_not_request_denied_location_or_fulfillment_order_scopes(self):
        for query in (history.SUMMARY_QUERY, history.DETAIL_QUERY, history.LINE_QUERY, history.EVENT_QUERY):
            self.assertNotIn('location', query)
            self.assertNotIn('fulfillmentOrders', query)


class FulfillmentBackfillTests(unittest.TestCase):
    def test_one_day_chunks_are_supported_and_feature_flags_pinned_for_replay(self):
        event_args = {**EVENT, 'chunk_days': 1, 'chunk_end': '2024-01-02',
                      'fulfillment_history': True, 'financial_history': False}
        s3 = FakeS3(); api = FakeAPI([SCOPES, {'orders': page([])}])
        result = backfill.backfill(event_args, CONFIG, ingestion.Storage(s3, CONFIG), api, None, NOW)
        self.assertEqual(result['fulfillmentCount'], 0)
        self.assertNotIn('agreementCount', result)
        replay = backfill.backfill(event_args, CONFIG, ingestion.Storage(s3, CONFIG), FakeAPI([]), None, NOW)
        self.assertTrue(replay['replayed'])
        for change in ({'fulfillment_history': False}, {'financial_history': True}):
            with self.assertRaisesRegex(SafeTestError, 'IDENTITY_CONFLICT'):
                backfill.backfill({**event_args, **change}, CONFIG, ingestion.Storage(s3, CONFIG), FakeAPI([]), None, NOW)

    def test_invalid_flags_and_chunk_sizes_fail_before_writes(self):
        for change in ({'fulfillment_history': 'true'}, {'financial_history': 1}, {'chunk_days': True}, {'chunk_days': 2}):
            s3 = FakeS3()
            with self.assertRaises(SafeTestError):
                backfill.backfill({**EVENT, **change}, CONFIG, ingestion.Storage(s3, CONFIG), FakeAPI([]), None, NOW)
            self.assertEqual(s3.writes, [])


if __name__ == '__main__':
    unittest.main()
