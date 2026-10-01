from copy import deepcopy
from datetime import timedelta
import io
import json
import os
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
import fulfillment_refresh as refresh
import ingestion
from shopify_api import SafeTestError
from test_ingestion import CONFIG, NOW, FakeAPI, FakeS3, FakeAWSFailure, page
from test_fulfillment_history import gid, order, summary, detail

CONFIG = {**CONFIG, 'fulfillmentHistoryEnabled': True}
KEY = CONFIG['prefix'] + '_control/fulfillment-refresh-state.json'


def snapshot(n=1, *, delivered=False, digital=False, cancelled=False):
    f = detail(n)
    f['deliveredAt'] = '2026-09-23T10:00:00Z' if delivered else None
    return {**order(), 'id': gid('Order', n), 'requiresShipping': not digital,
            'cancelledAt': '2026-09-23T11:00:00Z' if cancelled else None,
            'fulfillments': [f]}


def candidate(n=1):
    return {'id': gid('Order', n), 'createdAt': '2026-09-22T14:00:00Z'}


class CASStorage(FakeS3):
    def __init__(self, reject_write=None):
        super().__init__()
        self.etags, self.number, self.control_writes = {}, 0, 0
        self.reject_write = reject_write

    def get_object(self, **args):
        key = args['Key']
        return {'Body': io.BytesIO(self.objects[key]), 'ETag': self.etags[key]}

    def put_object(self, **args):
        key = args['Key']
        if key == KEY:
            self.control_writes += 1
            if self.control_writes == self.reject_write:
                raise FakeAWSFailure('PreconditionFailed')
        if args.get('IfNoneMatch') == '*' and key in self.objects:
            raise FakeAWSFailure('PreconditionFailed')
        if args.get('IfMatch') is not None and args['IfMatch'] != self.etags.get(key):
            raise FakeAWSFailure('PreconditionFailed')
        self.number += 1
        self.objects[key] = args['Body']
        self.etags[key] = '"v' + str(self.number) + '"'
        self.writes.append(args)
        return {'ETag': self.etags[key]}


class Context:
    def __init__(self, remaining=300000): self.remaining = remaining
    def get_remaining_time_in_millis(self): return self.remaining


class RefreshTests(unittest.TestCase):
    def run_refresh(self, api, *, s3=None, context=None, seeds=()):
        s3 = s3 or CASStorage()
        result = refresh.refresh(CONFIG, ingestion.Storage(s3, CONFIG), api,
                                 context, NOW, seeds)
        return result, s3

    def fake_batch(self, nodes):
        def batch(*args, **kwargs):
            for node in nodes:
                kwargs['fulfillment_observer'](deepcopy(node))
            return {'completionUri': 's3://gcp-lake-dev/' + CONFIG['completionPrefix'] + 'test.json'}, {}, {}
        return batch

    def test_union_bounded_targets_keeps_control_and_regular_checkpoint_separate(self):
        s3 = CASStorage(); s3.objects[CONFIG['checkpointKey']] = b'unchanged'
        api = FakeAPI([{'orders': page([candidate(), candidate(2)], 'recent-next')},
                       {'orders': page([candidate(2), candidate(3)], 'history-next')}])
        with patch.object(refresh, 'collect_batch', side_effect=self.fake_batch([snapshot(n) for n in (1, 2, 3)])) as collect:
            result, _ = self.run_refresh(api, s3=s3)
        self.assertEqual(result['refreshedOrders'], 3)
        self.assertTrue(result['selectedCoverageComplete'])
        self.assertFalse(result['historicalCycleComplete'])
        self.assertEqual(s3.objects[CONFIG['checkpointKey']], b'unchanged')
        self.assertTrue(all(w['Key'] == KEY for w in s3.writes))
        self.assertTrue(collect.call_args.kwargs['created'])
        self.assertTrue(collect.call_args.kwargs['fulfillment'])
        self.assertIn('id:1 OR id:2 OR id:3', collect.call_args.kwargs['extra_filter'])
        state = json.loads(s3.objects[KEY])
        self.assertEqual(state['recent']['after'], 'recent-next')
        self.assertEqual(state['history']['after'], 'history-next')
        self.assertIsNone(state['pending'])
        self.assertEqual(set(state['watch']), {gid('Order', n) for n in (1, 2, 3)})
        self.assertTrue(all('updated_at' not in r[1]['query'] for r in api.requests))

    def test_late_event_can_refresh_unchanged_parent_through_real_collector(self):
        api = FakeAPI([{'orders': page([candidate()])}, {'orders': page([])},
                       {'orders': page([order()])}, {'order': summary([])}, {'order': summary([])}])
        result, s3 = self.run_refresh(api)
        self.assertEqual(result['refreshedOrders'], 1)
        complete = [k for k in s3.objects if k.startswith(CONFIG['completionPrefix'])]
        self.assertEqual(len(complete), 1)
        manifest = json.loads(s3.objects[complete[0]])
        self.assertEqual(manifest['fulfillmentOrderCount'], 1)
        self.assertEqual(manifest['fulfillmentCount'], 0)
        self.assertNotIn(CONFIG['checkpointKey'], s3.objects)

    def test_insufficient_time_retains_seeds_and_advances_no_cursors(self):
        with patch.object(refresh, 'collect_batch') as collect:
            result, s3 = self.run_refresh(FakeAPI([]), context=Context(119999), seeds=[snapshot(9)])
        self.assertEqual(result['status'], 'deferred')
        self.assertEqual(result['reason'], 'time_budget')
        state = json.loads(s3.objects[KEY])
        self.assertIn(gid('Order', 9), state['watch'])
        self.assertIsNone(state['recent'])
        self.assertIsNone(state['history'])
        self.assertIsNone(state['pending'])
        collect.assert_not_called()

    def test_disabled_feature_fails_before_requests_or_writes(self):
        s3, api = CASStorage(), FakeAPI([])
        with self.assertRaisesRegex(SafeTestError, 'DISABLED'):
            refresh.refresh({**CONFIG, 'fulfillmentHistoryEnabled': False}, ingestion.Storage(s3, CONFIG), api, now=NOW)
        self.assertEqual(s3.writes, [])
        self.assertEqual(api.calls, 0)

    def test_failed_child_capture_retries_the_exact_pending_selection(self):
        s3 = CASStorage(); api = FakeAPI([{'orders': page([candidate()], 'r-next')}, {'orders': page([], None)}])
        with patch.object(refresh, 'collect_batch', side_effect=SafeTestError('shopify', 'ACCESS_DENIED')):
            with self.assertRaisesRegex(SafeTestError, 'ACCESS_DENIED'):
                self.run_refresh(api, s3=s3)
        failed_state = json.loads(s3.objects[KEY])
        self.assertEqual(failed_state['pending']['ids'], [gid('Order')])
        self.assertIsNone(failed_state['recent'])
        self.assertIsNone(failed_state['history'])
        self.assertFalse(any('/completed/' in key for key in s3.objects))
        retry_api = FakeAPI([])
        with patch.object(refresh, 'collect_batch', side_effect=self.fake_batch([snapshot()])):
            result, _ = self.run_refresh(retry_api, s3=s3)
        self.assertEqual(retry_api.calls, 0)
        self.assertEqual(result['refreshedOrders'], 1)
        self.assertEqual(json.loads(s3.objects[KEY])['recent']['after'], 'r-next')

    def test_cas_conflict_cannot_advance_cursors_or_overwrite_another_writer(self):
        for rejection in (2, 3):
            with self.subTest(rejection=rejection):
                s3 = CASStorage(reject_write=rejection)
                api = FakeAPI([{'orders': page([candidate()], 'r-next')}, {'orders': page([])}])
                with patch.object(refresh, 'collect_batch', side_effect=self.fake_batch([snapshot()])):
                    with self.assertRaisesRegex(SafeTestError, 'PreconditionFailed'):
                        self.run_refresh(api, s3=s3)
                if KEY in s3.objects:
                    state = json.loads(s3.objects[KEY])
                    self.assertIsNone(state['recent'])
                    self.assertIsNone(state['history'])
                    if rejection == 3:
                        self.assertIsNotNone(state['pending'])
                self.assertNotIn(CONFIG['checkpointKey'], s3.objects)

    def test_unavailable_orders_are_explicit_and_do_not_claim_selected_coverage(self):
        with patch.object(refresh, 'collect_batch', side_effect=self.fake_batch([])):
            result, s3 = self.run_refresh(FakeAPI([{'orders': page([candidate()])}, {'orders': page([])}]))
        self.assertEqual(result['status'], 'complete_with_unavailable_orders')
        self.assertFalse(result['selectedCoverageComplete'])
        self.assertEqual(result['unavailableOrders'], 1)
        self.assertEqual(json.loads(s3.objects[KEY])['lastUnavailableOrderIds'], [gid('Order')])
        self.assertEqual(json.loads(s3.objects[KEY])['watch'][gid('Order')], ingestion.stamp(NOW))
        # A later pass must retry the omitted order even when both discovery
        # pages are empty; one search omission is not evidence of deletion.
        with patch.object(refresh, 'collect_batch', side_effect=self.fake_batch([snapshot()])) as collect:
            later, _ = self.run_refresh(FakeAPI([{'orders': page([])}, {'orders': page([])}]), s3=s3)
        self.assertIn('id:1', collect.call_args.kwargs['extra_filter'])
        self.assertEqual(later['unavailableOrders'], 0)
        self.assertTrue(later['selectedCoverageComplete'])

    def test_unrequested_or_duplicate_snapshot_aborts_before_batch_can_complete(self):
        for values in ([snapshot(99)], [snapshot(), snapshot()]):
            with patch.object(refresh, 'collect_batch', side_effect=self.fake_batch(values)):
                with self.assertRaisesRegex(SafeTestError, 'UNREQUESTED_OR_DUPLICATE'):
                    self.run_refresh(FakeAPI([{'orders': page([candidate()])}, {'orders': page([])}]))

    def test_delivered_display_status_is_terminal_even_without_delivery_timestamp(self):
        value = snapshot()
        value['fulfillments'][0]['displayStatus'] = 'DELIVERED'
        self.assertIsNone(value['fulfillments'][0]['deliveredAt'])
        self.assertFalse(refresh.needs_watch(value))
        watch = {value['id']: '2026-09-01T00:00:00Z'}
        refresh.merge_watch(watch, [value], NOW)
        self.assertEqual(watch, {})
        self.assertIsNone(value['fulfillments'][0]['deliveredAt'])
        # A different unfinished shipment or a partially fulfilled order still
        # needs monitoring; one delivered shipment cannot finish the whole order.
        value['fulfillments'].append(detail(2))
        self.assertTrue(refresh.needs_watch(value))
        value['fulfillments'].pop()
        value['displayFulfillmentStatus'] = 'PARTIALLY_FULFILLED'
        self.assertTrue(refresh.needs_watch(value))

    def test_order_cancellation_keeps_active_shipments_until_their_own_terminal_state(self):
        value = snapshot(cancelled=True)
        value['displayFulfillmentStatus'] = 'UNFULFILLED'
        watch = {}
        refresh.merge_watch(watch, [value], NOW)
        self.assertIn(value['id'], watch)
        # Even a cancelled order with one delivered shipment still needs its
        # second active physical shipment refreshed.
        value['fulfillments'][0]['displayStatus'] = 'DELIVERED'
        value['fulfillments'].append(detail(2))
        refresh.merge_watch(watch, [value], NOW + timedelta(hours=6))
        self.assertIn(value['id'], watch)
        value['fulfillments'][1]['status'] = 'CANCELLED'
        value['fulfillments'][1]['displayStatus'] = 'LABEL_VOIDED'
        refresh.merge_watch(watch, [value], NOW + timedelta(hours=12))
        self.assertNotIn(value['id'], watch)
        self.assertIsNone(value['fulfillments'][0]['deliveredAt'])

    def test_cancelled_empty_order_skips_fallback_and_nonshipping_skips_active_shipments(self):
        value = snapshot(cancelled=True)
        value['fulfillments'] = []
        value['displayFulfillmentStatus'] = 'UNFULFILLED'
        self.assertFalse(refresh.needs_watch(value))
        value['cancelledAt'] = None
        self.assertTrue(refresh.needs_watch(value))
        for cancelled in (False, True):
            self.assertFalse(refresh.needs_watch(snapshot(digital=True, cancelled=cancelled)))

    def test_initial_seed_cas_conflict_remerges_concurrent_operator_state(self):
        scan = {'lower':'2000-01-01T00:00:00Z', 'upper':'2026-09-23T00:00:00Z', 'after':'next'}
        pending = {'ids':[gid('Order', 99)], 'upper':scan['upper'], 'nextRecent':scan, 'nextHistory':scan}
        class ConcurrentS3(CASStorage):
            def put_object(self, **args):
                if args['Key'] == KEY and not self.objects:
                    state = dict(version=1, shop=CONFIG['shop'], watch={gid('Order',99):'2026-09-22T00:00:00Z'},
                                 recent=scan, history=scan, pending=pending, seededBackfills={'verified-root':{'sha256':'digest'}})
                    super().put_object(Key=KEY, Body=json.dumps(state).encode())
                    raise FakeAWSFailure('PreconditionFailed')
                return super().put_object(**args)
        result, s3 = self.run_refresh(FakeAPI([]), s3=ConcurrentS3(), context=Context(119999), seeds=[snapshot()])
        self.assertEqual(result['status'], 'deferred')
        state = json.loads(s3.objects[KEY])
        self.assertEqual(set(state['watch']), {gid('Order'), gid('Order',99)})
        self.assertEqual(state['pending'], pending)
        self.assertEqual(state['recent'], scan)
        self.assertEqual(state['history'], scan)
        self.assertEqual(state['seededBackfills']['verified-root']['sha256'], 'digest')

    def test_initial_seed_cas_retries_are_bounded(self):
        class ConflictingS3(CASStorage):
            def put_object(self, **args):
                self.control_writes += 1
                raise FakeAWSFailure('PreconditionFailed')
        s3 = ConflictingS3(); api = FakeAPI([])
        with self.assertRaisesRegex(SafeTestError, 'PreconditionFailed'):
            self.run_refresh(api, s3=s3, seeds=[snapshot()])
        self.assertEqual(s3.control_writes, 3)
        self.assertEqual(api.calls, 0)
        self.assertFalse(s3.objects)

    def test_watchlist_uses_oldest_checks_and_terminal_or_digital_orders_leave_it(self):
        watch = {}
        refresh.merge_watch(watch, [snapshot(n) for n in range(1, 26)], NOW - timedelta(days=1))
        cancelled = snapshot(3, cancelled=True)
        cancelled['fulfillments'][0]['status'] = 'CANCELLED'
        refresh.merge_watch(watch, [snapshot(1, delivered=True), snapshot(2, digital=True), cancelled], NOW)
        self.assertEqual(len(watch), 22)
        s3 = CASStorage()
        state = {'version': 1, 'shop': CONFIG['shop'], 'watch': watch, 'recent': None, 'history': None, 'pending': None}
        s3.put_object(Key=KEY, Body=json.dumps(state).encode())
        with patch.object(refresh, 'collect_batch', side_effect=self.fake_batch([])) as collect:
            self.run_refresh(FakeAPI([{'orders': page([])}, {'orders': page([])}]), s3=s3, seeds=[snapshot(4)])
        selection = collect.call_args.kwargs['extra_filter']
        self.assertEqual(selection.count('id:'), 20)
        self.assertNotIn('id:4 ', selection)

    def test_scans_resume_fixed_bounds_then_restart_after_completed_cycle(self):
        previous = {'lower': '2026-08-01T00:00:00Z', 'upper': '2026-09-23T00:00:00Z', 'after': 'next'}
        api = FakeAPI([{'orders': page([])}])
        _, completed = refresh.discovery(api, previous, 'recent', NOW, 15)
        self.assertIn(previous['lower'], api.requests[0][1]['query'])
        self.assertEqual(api.requests[0][1]['after'], 'next')
        self.assertIn('cycleCompletedAt', completed)
        api = FakeAPI([{'orders': page([])}])
        refresh.discovery(api, completed, 'recent', NOW + timedelta(days=1), 15)
        self.assertIsNone(api.requests[0][1]['after'])
        self.assertIn('2026-08-25', api.requests[0][1]['query'])

    def test_corrupt_pending_scan_state_fails_before_raw_api_or_writes(self):
        state = {'version': 1, 'shop': CONFIG['shop'], 'watch': {}, 'recent': None, 'history': None,
                 'pending': {'ids': [gid('Order')], 'upper': '2026-09-23T00:00:00Z'}}
        s3 = CASStorage(); s3.put_object(Key=KEY, Body=json.dumps(state).encode()); before = len(s3.writes)
        api = FakeAPI([])
        with self.assertRaisesRegex(SafeTestError, 'INVALID_REFRESH_STATE'):
            self.run_refresh(api, s3=s3)
        self.assertEqual(len(s3.writes), before)
        self.assertEqual(api.calls, 0)

    def test_discovery_duplicate_cursor_or_outside_window_never_skips(self):
        previous = {'lower': '2026-08-01T00:00:00Z', 'upper': '2026-09-23T00:00:00Z', 'after': 'next'}
        for value in (page([candidate()], 'next'), page([{**candidate(), 'createdAt': '2020-01-01T00:00:00Z'}])):
            with self.assertRaises(SafeTestError):
                refresh.discovery(FakeAPI([{'orders': value}]), previous, 'recent', NOW, 15)

    def test_run_ingestion_gate_seeds_refresh_and_keeps_independent_request_budget(self):
        fake_boto = types.ModuleType('boto3'); fake_boto.client = lambda *a, **kw: CASStorage()
        fake_botoconfig = types.ModuleType('botocore.config'); fake_botoconfig.Config = lambda **kw: object()
        fake_botocore = types.ModuleType('botocore'); fake_botocore.config = fake_botoconfig
        for enabled in (False, True):
            configs = []
            class API:
                def __init__(self, config, context): self.token = 'synthetic-token'; configs.append(config)
            def ingest(*args, **kwargs):
                if kwargs['fulfillment_observer'] is not None:
                    kwargs['fulfillment_observer'](snapshot())
                return {'ok': True, 'checkpointAdvanced': True}
            with patch.dict(sys.modules, {'boto3': fake_boto, 'botocore': fake_botocore, 'botocore.config': fake_botoconfig}), \
                 patch.object(ingestion, 'settings', return_value={**CONFIG, 'fulfillmentHistoryEnabled': enabled}), \
                 patch.object(ingestion, 'ingest', side_effect=ingest), patch.object(ingestion, 'Shopify', API), \
                 patch.object(refresh, 'refresh', return_value={'status': 'deferred'}) as mocked:
                result = ingestion.run_ingestion(Context())
            self.assertEqual(mocked.call_count, int(enabled))
            self.assertEqual('fulfillmentRefresh' in result, enabled)
            if enabled:
                self.assertEqual(mocked.call_args.kwargs['seeds'][0]['id'], gid('Order'))
                self.assertEqual(configs[-1]['maxApiRequests'], 300)


if __name__ == '__main__': unittest.main()
