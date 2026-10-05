import gzip
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
from types import ModuleType

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from athena_runtime import AthenaQueries, MAX_SCAN_BYTES
from schema import ORDERS, ITEMS, BATCHES, SCHEMAS, batch_filter, merge_sql
from transform import convert, normalized, SHOP
from worker import (Storage, WriterLock, LOCK, CONTROL, RAW, VERSION, MANIFEST,
                    chunks, process_batch, source, validate_tables)

NOW = '2026-09-24 00:00:00.000'
RUN = 'a' * 32
KEY = RAW + '_control/completed/' + RUN + '.json'


class MemoryStorage:
    def __init__(self):
        self.objects = {}
        self.writes = 0

    def optional(self, key):
        if key not in self.objects:
            return None, None
        value, etag = self.objects[key]
        return json.loads(value), etag

    def put(self, key, value, etag=None):
        if key in self.objects and self.objects[key][1] != etag:
            raise RuntimeError('Conditional write conflict')
        if key not in self.objects and etag is not None:
            raise RuntimeError('Conditional write conflict')
        self.writes += 1
        self.objects[key] = json.dumps(value).encode(), str(self.writes)
        return str(self.writes)

    def read(self, key, limit=10_000_000):
        return self.objects[key]


def fixture(empty=False, backfill=False):
    prefix = RAW + ('_backfills/' + 'b' * 32 + '/' if backfill else '')
    key = prefix + ('completed/' if backfill else '_control/completed/') + RUN + '.json'
    objkey = prefix + 'received_date=2026-09-23/' + RUN + '-page-0001.json.gz'
    manifest = dict(runId=RUN, shop=SHOP, apiVersion='2026-07', contractVersion=1,
                    windowStart='2026-09-23T00:00:00Z', windowEnd='2026-09-24T00:00:00Z',
                    status='complete', prefix=prefix, orderCount=0 if empty else 1,
                    lineItemCount=0 if empty else 1)
    if backfill:
        manifest['dateBasis'] = 'createdAt'
    line = dict(id='gid://shopify/LineItem/4', name="Coffee O'Brien", title='Coffee',
                quantity=2, currentQuantity=2, product=None, variant=None)
    node = dict(id='gid://shopify/Order/1', name='#1', createdAt='2026-09-23T02:00:00Z',
                updatedAt='2026-09-23T03:00:00Z', displayFinancialStatus='PAID',
                displayFulfillmentStatus='FULFILLED', test=False, taxesIncluded=False,
                currencyCode='USD', presentmentCurrencyCode='USD', lineItems={'nodes': [line]})
    envelope = dict(manifest, kind='orders', capturedAt='2026-09-24T00:00:00Z',
                    response={'data': {'orders': {'nodes': [] if empty else [node]}}})
    body = gzip.compress(json.dumps(envelope).encode())
    manifest['objects'] = [dict(key=objkey, bytes=len(body), sha256=hashlib.sha256(body).hexdigest())]
    store = MemoryStorage()
    store.put(key, manifest)
    store.objects[objkey] = (body, 'raw')
    return store, key, manifest, [(objkey, envelope)]


class WorkerTests(unittest.TestCase):
    def test_preflight_does_not_write_or_start_sql(self):
        from worker import handler
        storage, key, _, _ = fixture()
        writes_before = storage.writes
        s3, glue, athena = Mock(), Mock(), Mock()
        s3.get_bucket_location.return_value = {'LocationConstraint': 'us-west-1'}
        s3.meta.service_model.operation_model.return_value.input_shape.members = {'IfMatch': {}, 'IfNoneMatch': {}}
        athena.get_work_group.return_value = {'WorkGroup': {'Configuration': {
            'EngineVersion': {'EffectiveEngineVersion': 'Athena engine version 3'},
            'ManagedQueryResultsConfiguration': {'Enabled': True},
        }}}
        boto, botocore, config = ModuleType('boto3'), ModuleType('botocore'), ModuleType('botocore.config')
        boto.client = lambda name, **kwargs: {'s3': s3, 'glue': glue, 'athena': athena}[name]
        config.Config = Mock()
        context = Mock(invoked_function_arn='arn:aws:lambda:us-west-1:377790490017:function:gcp-shopify-raw-to-bronze')
        with patch.dict(sys.modules, {'boto3': boto, 'botocore': botocore, 'botocore.config': config}), \
                patch('worker.Storage', return_value=storage), patch('worker.validate_tables'), \
                patch('worker.pending_keys', return_value=[key]):
            result = handler({'mode': 'preflight', 'manifest_key': key}, context)
        self.assertEqual(result['verifiedOrders'], 1)
        self.assertEqual(result['athenaQueriesExecuted'], 0)
        self.assertEqual(storage.writes, writes_before)
        athena.start_query_execution.assert_not_called()
        s3.put_object.assert_not_called()

    def test_writer_lock_is_exclusive_and_never_steals_old_claim(self):
        storage = MemoryStorage()
        lock = WriterLock(storage)
        lock.value['acquiredAt'] = '2000-01-01T00:00:00Z'
        lock.journal({'token': 'a' * 32})
        with self.assertRaisesRegex(RuntimeError, 'recovery'):
            WriterLock(storage)
        lock.release()
        second = WriterLock(storage)
        self.assertNotEqual(second.value['owner'], lock.value['owner'])
        with self.assertRaisesRegex(RuntimeError, 'Conditional'):
            lock.release()

    def test_storage_uses_conditional_writes_not_delete(self):
        s3 = Mock()
        s3.put_object.return_value = {'ETag': 'one'}
        storage = Storage(s3)
        storage.put(LOCK, {'status': 'held'})
        self.assertEqual(s3.put_object.call_args.kwargs['IfNoneMatch'], '*')
        storage.put(LOCK, {'status': 'idle'}, 'one')
        self.assertEqual(s3.put_object.call_args.kwargs['IfMatch'], 'one')
        s3.delete_object.assert_not_called()

    def test_source_integrity_and_backfill_contract(self):
        for backfill in (False, True):
            store, key, manifest, _ = fixture(backfill=backfill)
            actual, digest, _, basis = source(store, key)
            self.assertEqual(actual, manifest)
            self.assertEqual(basis, 'createdAt' if backfill else 'updatedAt')
            self.assertEqual(len(digest), 64)
            obj = manifest['objects'][0]['key']
            store.objects[obj] = (b'bad gzip', 'bad')
            with self.assertRaisesRegex(ValueError, 'integrity'):
                source(store, key)
        self.assertFalse(MANIFEST.fullmatch(RAW + '_control/fetch-state.json'))

    def test_source_rejects_duplicate_files_and_oversized_manifests(self):
        store, key, manifest, _ = fixture()
        manifest['objects'] *= 2
        store.put(key, manifest, store.optional(key)[1])
        with self.assertRaisesRegex(ValueError, 'Duplicate'):
            source(store, key)
        manifest['orderCount'] = 1001
        store.put(key, manifest, store.optional(key)[1])
        with self.assertRaisesRegex(ValueError, 'limits'):
            source(store, key)

    def test_static_target_partition_bounds(self):
        row = {name: None for name, _ in SCHEMAS[ORDERS]}
        row.update(brand_id='dunn_brothers', shop_domain=SHOP, source_batch_id=RUN,
                   ingested_at='2026-12-31 00:00:00.000', order_snapshot_id='id')
        sql = merge_sql(ORDERS, [row], partition_scoped=True)
        self.assertIn("t.ingested_at >= TIMESTAMP '2026-12-01 00:00:00'", sql)
        self.assertIn("t.ingested_at < TIMESTAMP '2027-01-01 00:00:00'", sql)
        self.assertNotIn('ingested_at', batch_filter(BATCHES, RUN, SHOP, NOW))
        other = dict(row, ingested_at=NOW)
        with self.assertRaises(ValueError):
            merge_sql(ORDERS, [row, other], partition_scoped=True)

    def test_chunks_are_bounded_by_rows_and_bytes(self):
        store, key, manifest, envelopes = fixture()
        orders, _ = convert(manifest, key, envelopes, NOW)
        row = dict(orders[0], order_name='x' * 5000)
        statements = list(chunks(ORDERS, [row] * 201))
        self.assertGreater(len(statements), 3)
        self.assertTrue(all(len(sql.encode()) <= 250_000 for sql in statements))

    def prepare_batch(self, empty=False):
        store, key, manifest, envelopes = fixture(empty=empty)
        state_key = CONTROL + 'batches/' + hashlib.sha256(key.encode()).hexdigest() + '.json'
        state = dict(manifestHash=hashlib.sha256(store.read(key)[0]).hexdigest(), manifestKey=key,
                     ingestedAt=NOW, status='processing', steps={}, version=VERSION)
        store.put(state_key, state)
        orders, items = convert(manifest, key, envelopes, NOW)
        calls = []
        def query(label, sql, results=False):
            calls.append((label, sql))
            if label == 'existing_publication':
                return []
            for table, rows in ((ORDERS, orders), (ITEMS, items)):
                if label == 'verify_' + table:
                    return [[normalized(row[n], k) for n, k in SCHEMAS[table]] for row in rows]
            if label == 'verify_' + BATCHES:
                publication = store.optional(state_key)[0]['publication']
                return [[normalized(publication[n], k) for n, k in SCHEMAS[BATCHES]]]
        return store, key, state_key, calls, query

    @patch('worker.current_snapshot', return_value=42)
    def test_publish_after_both_verified_and_replay_without_queries(self, _):
        store, key, state_key, calls, query = self.prepare_batch()
        queries = Mock()
        queries.run.side_effect = query
        self.assertEqual(process_batch(store, Mock(), queries, key), 'published')
        labels = [label for label, _ in calls]
        self.assertLess(labels.index('verify_' + ITEMS), labels.index(BATCHES + '_0'))
        self.assertEqual(store.optional(state_key)[0]['status'], 'published')
        queries.reset_mock()
        self.assertEqual(process_batch(store, Mock(), queries, key), 'already_published')
        queries.run.assert_not_called()

    @patch('worker.current_snapshot', return_value=None)
    def test_empty_batch_publishes_without_empty_merges(self, _):
        store, key, _, calls, query = self.prepare_batch(empty=True)
        queries = Mock()
        queries.run.side_effect = query
        process_batch(store, Mock(), queries, key)
        labels = [label for label, _ in calls]
        self.assertNotIn(ORDERS + '_0', labels)
        self.assertNotIn(ITEMS + '_0', labels)
        self.assertIn(BATCHES + '_0', labels)

    @patch('worker.current_snapshot', return_value=42)
    def test_partial_failure_resumes_saved_chunks_and_timestamp(self, _):
        store, key, state_key, calls, query = self.prepare_batch()
        queries = Mock()
        def fail_items(label, sql, results=False):
            if label == ITEMS + '_0':
                raise RuntimeError('simulated terminal query failure')
            return query(label, sql, results)
        queries.run.side_effect = fail_items
        with self.assertRaisesRegex(RuntimeError, 'simulated'):
            process_batch(store, Mock(), queries, key)
        state = store.optional(state_key)[0]
        self.assertEqual(state['status'], 'processing')
        self.assertNotIn('publication', state)
        self.assertEqual(state['ingestedAt'], NOW)
        calls.clear()
        queries.run.side_effect = query
        process_batch(store, Mock(), queries, key)
        self.assertNotIn(ORDERS + '_0', [label for label, _ in calls])

    @patch('worker.current_snapshot', return_value=42)
    def test_bad_readback_does_not_publish(self, _):
        store, key, state_key, calls, query = self.prepare_batch()
        queries = Mock()
        queries.run.side_effect = lambda label, sql, results=False: [] if label == 'verify_' + ITEMS else query(label, sql, results)
        with self.assertRaisesRegex(ValueError, 'reconciliation'):
            process_batch(store, Mock(), queries, key)
        self.assertNotIn(BATCHES + '_0', [label for label, _ in calls])

    def test_existing_test_publication_is_adopted_not_reinserted(self):
        store, key, state_key, _, _ = self.prepare_batch()
        queries = Mock()
        queries.run.return_value = [[store.optional(state_key)[0]['manifestHash'], '1', '1']]
        self.assertEqual(process_batch(store, Mock(), queries, key), 'already_published')
        self.assertEqual(queries.run.call_count, 1)

    def test_existing_publication_conflict_is_blocked(self):
        store, key, _, _, _ = self.prepare_batch()
        queries = Mock()
        queries.run.return_value = [['wrong hash', '1', '1']]
        with self.assertRaisesRegex(ValueError, 'conflicts'):
            process_batch(store, Mock(), queries, key)


class AthenaTests(unittest.TestCase):
    def setup_runner(self):
        client, context, journal = Mock(), Mock(), Mock()
        context.get_remaining_time_in_millis.return_value = 250_000
        client.start_query_execution.return_value = {'QueryExecutionId': 'q1'}
        client.get_query_execution.return_value = {'QueryExecution': {'Status': {'State': 'SUCCEEDED'}, 'Statistics': {'DataScannedInBytes': 10}}}
        return client, context, journal, AthenaQueries(client, context, journal, sleep=lambda _: None)

    def test_intent_before_submission_and_paginated_results(self):
        client, _, journal, runner = self.setup_runner()
        client.start_query_execution.side_effect = lambda **kwargs: (self.assertTrue(journal.called) or {'QueryExecutionId': 'q1'})
        cell = lambda value: {'Data': [{'VarCharValue': value}]}
        client.get_query_results.side_effect = [
            {'ResultSet': {'Rows': [cell('header'), cell('1')]}, 'NextToken': 'next'},
            {'ResultSet': {'Rows': [cell('2')]}}]
        self.assertEqual(runner.run('test', 'SELECT 1', True), [['1'], ['2']])
        self.assertFalse(runner.uncertain)
        self.assertEqual(runner.scanned_bytes, 10)
        args = client.start_query_execution.call_args.kwargs
        self.assertEqual(len(args['ClientRequestToken']), 32)
        self.assertEqual(args['WorkGroup'], 'ETL_Workgroup')

    def test_lost_start_response_retains_uncertainty_and_token(self):
        client, _, journal, runner = self.setup_runner()
        client.start_query_execution.side_effect = TimeoutError('lost response')
        with self.assertRaises(TimeoutError):
            runner.run('merge', 'MERGE')
        self.assertTrue(runner.uncertain)
        self.assertEqual(journal.call_args.args[0]['sql'], 'MERGE')

    def test_terminal_failure_allows_safe_retry(self):
        client, _, _, runner = self.setup_runner()
        client.get_query_execution.return_value['QueryExecution']['Status']['State'] = 'FAILED'
        with self.assertRaises(RuntimeError):
            runner.run('merge', 'MERGE')
        self.assertFalse(runner.uncertain)

    def test_scan_limit_cancels_and_waits_for_terminal_state(self):
        client, _, _, runner = self.setup_runner()
        client.get_query_execution.side_effect = [
            {'QueryExecution': {'Status': {'State': 'RUNNING'}, 'Statistics': {'DataScannedInBytes': MAX_SCAN_BYTES + 1}}},
            {'QueryExecution': {'Status': {'State': 'CANCELLED'}}}]
        with self.assertRaises(RuntimeError):
            runner.run('merge', 'MERGE')
        client.stop_query_execution.assert_called_once_with(QueryExecutionId='q1')
        self.assertFalse(runner.uncertain)

    def test_low_time_never_submits(self):
        client, context, _, runner = self.setup_runner()
        context.get_remaining_time_in_millis.return_value = 20_000
        with self.assertRaises(TimeoutError):
            runner.run('merge', 'MERGE')
        client.start_query_execution.assert_not_called()
        self.assertFalse(runner.uncertain)

    def test_unconfirmed_cancellation_retains_lock(self):
        client, context, _, runner = self.setup_runner()
        context.get_remaining_time_in_millis.side_effect = [60_000, 20_000, 5_000]
        client.get_query_execution.return_value = {'QueryExecution': {'Status': {'State': 'RUNNING'}}}
        with self.assertRaises(TimeoutError):
            runner.run('merge', 'MERGE')
        self.assertTrue(runner.uncertain)
        client.stop_query_execution.assert_called_once()


if __name__ == '__main__':
    unittest.main()
