import copy
import gzip
import hashlib
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from test_worker import fixture, NOW
from schema import ORDERS, ITEMS, BATCHES, TABLE_SCHEMAS, SCHEMAS, LOCATIONS, schema_for
from transform import convert, normalized
from fulfillments import convert_fulfillments, attach_fulfillments, has_history, enabled, VERSION
from worker import source, process_batch, CONTROL, validate_tables
from silver import orders_select
from bulk_load import bulk_merge, reconcile_sql


def history_fixture(empty=False):
    store, key, manifest, envelopes = fixture()
    parent = envelopes[0][1]['response']['data']['orders']['nodes'][0]
    complete = lambda rows: {'nodes': rows, 'pageInfo': {'hasNextPage': False, 'endCursor': None}}
    history = dict(id=parent['id'], updatedAt=parent['updatedAt'], displayFulfillmentStatus=parent['displayFulfillmentStatus'],
        fulfillmentsCount={'count': 0 if empty else 1, 'precision': 'EXACT'}, fulfillments=[])
    if not empty:
        history['fulfillments'] = [dict(id='gid://shopify/Fulfillment/5', status='SUCCESS', displayStatus='DELIVERED',
            createdAt='2026-09-23T03:00:00Z', updatedAt='2026-09-23T04:00:00Z', inTransitAt=None,
            deliveredAt='2026-09-23T04:00:00Z', estimatedDeliveryAt=None, totalQuantity=2,
            trackingInfo=[{'company': 'Carrier', 'number': 'track123', 'url': 'https://example.test/123'}],
            fulfillmentLineItems=complete([{'id': 'gid://shopify/FulfillmentLineItem/6', 'quantity': 2,
                                          'lineItem': {'id': 'gid://shopify/LineItem/4'}}]),
            events=complete([dict(id='gid://shopify/FulfillmentEvent/7', status='DELIVERED',
                                 happenedAt='2026-09-23T04:00:00Z', createdAt='2026-09-23T04:01:00Z',
                                 estimatedDeliveryAt=None)]))]
    env = dict(envelopes[0][1], kind='fulfillment_history', fulfillmentHistoryVersion=1,
               fulfillmentCaptureComplete=True, response={'data': {'order': history}})
    objkey = envelopes[0][0].replace('-page-', '-fulfillment-page-')
    body = gzip.compress(json.dumps(env).encode())
    manifest.update(fulfillmentHistoryVersion=1, fulfillmentOrderCount=1, fulfillmentCount=0 if empty else 1,
                    fulfillmentLineItemCount=0 if empty else 1, fulfillmentEventCount=0 if empty else 1,
                    fulfillmentObjects=[dict(key=objkey, bytes=len(body), sha256=hashlib.sha256(body).hexdigest())])
    store.put(key, manifest, store.optional(key)[1])
    store.objects[objkey] = body, 'history'
    return store, key, manifest, envelopes + [(objkey, env)]



def transformed(manifest, key, envelopes):
    orders, items = convert(manifest, key, envelopes, NOW)
    return orders, items, convert_fulfillments(manifest, key, envelopes, orders, items)


class FulfillmentTests(unittest.TestCase):
    def test_serialized_complete_history_keeps_fields_and_original_order_identity(self):
        _, key, manifest, envelopes = history_fixture()
        orders, items, histories = transformed(manifest, key, envelopes)
        original = copy.deepcopy(orders[0])
        with patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'true'}):
            attach_fulfillments(manifest, key, envelopes, orders, items)
        self.assertEqual(set(orders[0]), {n for n, _ in TABLE_SCHEMAS[ORDERS]})
        self.assertEqual({k:orders[0][k] for k in original}, original)
        self.assertEqual(orders[0]['fulfillment_history_version'], 1)
        payload = json.loads(orders[0]['fulfillment_history_json'])
        self.assertEqual(payload, envelopes[-1][1]['response']['data']['order'])
        f = payload['fulfillments'][0]
        self.assertEqual(f['fulfillmentLineItems']['nodes'][0]['lineItem']['id'], 'gid://shopify/LineItem/4')
        self.assertNotEqual(f['events']['nodes'][0]['createdAt'], f['events']['nodes'][0]['happenedAt'])
        self.assertEqual(set(TABLE_SCHEMAS), {ORDERS, ITEMS, BATCHES})

    def test_zero_history_is_explicit_payload_and_legacy_is_null(self):
        _, key, manifest, envelopes = history_fixture(empty=True)
        orders, items, histories = transformed(manifest, key, envelopes)
        self.assertEqual(json.loads(histories['1']['fulfillment_history_json'])['fulfillments'], [])
        _, key, manifest, envelopes = fixture()
        orders, items, histories = transformed(manifest, key, envelopes)
        self.assertEqual(histories, {})
        with patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'true'}):
            attach_fulfillments(manifest, key, envelopes, orders, items)
        for name, _ in TABLE_SCHEMAS[ORDERS][len(SCHEMAS[ORDERS]):]: self.assertIsNone(orders[0][name])

    def test_order_snapshot_converter_preserves_existing_fields(self):
        _, key, manifest, envelopes = history_fixture()
        self.assertEqual(convert(manifest, key, envelopes, NOW), convert(manifest, key, envelopes[:1], NOW))

    def test_partial_contract_or_wrong_counts_rejected(self):
        for field in ('fulfillmentHistoryVersion', 'fulfillmentOrderCount', 'fulfillmentObjects'):
            _, _, manifest, _ = history_fixture()
            del manifest[field]
            with self.assertRaises(ValueError): has_history(manifest)
        for field in ('fulfillmentHistoryVersion', 'fulfillmentOrderCount', 'fulfillmentCount'):
            _, key, manifest, envelopes = history_fixture()
            manifest[field] = True
            with self.assertRaises(ValueError): transformed(manifest, key, envelopes)
        _, key, manifest, envelopes = history_fixture()
        manifest['fulfillmentEventCount'] += 1
        with self.assertRaisesRegex(ValueError, 'counts mismatch'): transformed(manifest, key, envelopes)

    def test_incomplete_or_changed_parent_rejected(self):
        mutations = [lambda e: e.update(fulfillmentCaptureComplete=False),
            lambda e: e['response']['data']['order'].update(updatedAt='2026-09-23T05:00:00Z'),
            lambda e: e['response']['data']['order']['fulfillmentsCount'].update(precision='AT_LEAST'),
            lambda e: e['response']['data']['order']['fulfillmentsCount'].update(count=2),
            lambda e: e['response'].update(errors=[{'message': 'partial data'}]),
            lambda e: e.update(runId='c' * 32)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                _, key, manifest, envelopes = history_fixture()
                mutate(envelopes[-1][1])
                with self.assertRaises(ValueError): transformed(manifest, key, envelopes)

    def test_child_pagination_duplicate_ids_links_and_required_fields_fail_closed(self):
        mutations = [lambda f: f['events']['pageInfo'].update(hasNextPage=True),
            lambda f: f['fulfillmentLineItems']['pageInfo'].update(hasNextPage=True),
            lambda f: f['events']['nodes'].append(copy.deepcopy(f['events']['nodes'][0])),
            lambda f: f['fulfillmentLineItems']['nodes'][0]['lineItem'].update(id='gid://shopify/LineItem/99'),
            lambda f: f.update(totalQuantity=3), lambda f: f.pop('trackingInfo'),
            lambda f: f['events']['nodes'][0].update(happenedAt=None)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                _, key, manifest, envelopes = history_fixture()
                mutate(envelopes[-1][1]['response']['data']['order']['fulfillments'][0])
                with self.assertRaises(ValueError): transformed(manifest, key, envelopes)

    def test_duplicate_or_missing_order_capture_rejected(self):
        _, key, manifest, envelopes = history_fixture()
        with self.assertRaises(ValueError): transformed(manifest, key, envelopes + envelopes[-1:])
        with self.assertRaises(ValueError): transformed(manifest, key, envelopes[:1])

    def test_gate_off_legacy_works_enriched_rejected_before_state_write(self):
        with patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'false'}):
            store, key, _, _ = fixture()
            source(store, key)
            store, key, _, _ = history_fixture()
            writes = store.writes
            with self.assertRaisesRegex(ValueError, 'FULFILLMENT_HISTORY_ENABLED'):
                process_batch(store, Mock(), Mock(), key)
            self.assertEqual(writes, store.writes)
        with patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'yes'}):
            with self.assertRaises(ValueError): enabled()

    @patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'true'})
    def test_source_verifies_separate_artifact_checksums_scope_and_kind(self):
        store, key, manifest, _ = history_fixture()
        self.assertEqual(len(source(store, key)[2]), 2)
        objkey = manifest['fulfillmentObjects'][0]['key']
        store.objects[objkey] = b'corrupt', 'x'
        with self.assertRaisesRegex(ValueError, 'integrity'): source(store, key)
        store, key, manifest, _ = history_fixture()
        manifest['fulfillmentObjects'][0]['key'] = manifest['objects'][0]['key']
        store.put(key, manifest, store.optional(key)[1])
        with self.assertRaisesRegex(ValueError, 'out-of-scope'): source(store, key)

    @patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'true'})
    @patch('worker.current_snapshot', return_value=42)
    def test_json_verified_before_publication_and_failure_retries(self, _):
        store, key, manifest, envelopes = history_fixture()
        state_key = CONTROL + 'batches/' + hashlib.sha256(key.encode()).hexdigest() + '.json'
        orders, items, _ = transformed(manifest, key, envelopes)
        attach_fulfillments(manifest, key, envelopes, orders, items)
        datasets = {ORDERS: orders, ITEMS: items}
        labels, failures = [], {ITEMS}
        def query(label, sql, results=False):
            labels.append(label)
            if label == 'existing_publication': return []
            if label == ITEMS + '_0' and failures:
                failures.clear()
                raise RuntimeError('injected item failure')
            if label.startswith('verify_'):
                table = label.removeprefix('verify_')
                state = store.optional(state_key)[0]
                rows = [state['publication']] if table == BATCHES else datasets[table]
                return [[normalized(state['ingestedAt'] if name == 'ingested_at' else row[name], kind)
                         for name, kind in TABLE_SCHEMAS[table]] for row in rows]
        queries = Mock(); queries.run.side_effect = query
        with self.assertRaisesRegex(RuntimeError, 'injected'): process_batch(store, Mock(), queries, key)
        self.assertNotIn(BATCHES + '_0', labels)
        self.assertEqual(store.optional(state_key)[0]['version'], VERSION)
        labels.clear()
        self.assertEqual(process_batch(store, Mock(), queries, key), 'published')
        self.assertNotIn(ORDERS + '_0', labels)
        self.assertLess(labels.index('verify_' + ITEMS), labels.index(BATCHES + '_0'))
        queries.reset_mock()
        self.assertEqual(process_batch(store, Mock(), queries, key), 'already_published')
        queries.run.assert_not_called()

    def test_silver_joins_latest_complete_history_to_independent_business_winner(self):
        sql = orders_select(True)
        self.assertIn('o.fulfillment_history_version=1', sql)
        self.assertIn('ORDER BY o.fulfillment_captured_at DESC', sql)
        self.assertIn('ORDER BY o.updated_at DESC', sql)
        self.assertIn('FROM business b LEFT JOIN histories h', sql)
        self.assertIn('h.history_rank=1', sql)
        self.assertIn(BATCHES, sql)
        self.assertNotIn('fulfillment_history', orders_select())

    def test_gate_off_accepts_both_schemas_and_gate_on_requires_extended(self):
        glue = Mock()
        for extended in (False, True):
            def table(DatabaseName, Name):
                schema = TABLE_SCHEMAS[Name] if extended else SCHEMAS[Name]
                return {'Table': {'Parameters': {'table_type': 'ICEBERG'}, 'StorageDescriptor': {
                    'Location': LOCATIONS[Name], 'Columns': [{'Name': n, 'Type': t} for n,t in schema]}}}
            glue.get_table.side_effect = table
            validate_tables(glue, include_fulfillments=False)
            if extended: validate_tables(glue, include_fulfillments=True)
            else:
                with self.assertRaises(ValueError): validate_tables(glue, include_fulfillments=True)

    @patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'true'})
    def test_bulk_uses_same_existing_table_and_embedded_json(self):
        sql = bulk_merge(ORDERS, 'stage')
        self.assertIn('fulfillment_history_json', sql)
        self.assertIn('t.order_snapshot_id=s.order_snapshot_id', sql)
        self.assertNotIn('WHEN MATCHED', sql)
        self.assertEqual(reconcile_sql(ORDERS, 'stage').count('EXCEPT ALL'), 2)

    @patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'true'})
    @patch('worker.current_snapshot', return_value=42)
    def test_legacy_partial_batch_preserves_v2_sql_with_gate_on(self, _):
        from test_worker import WorkerTests
        from worker import VERSION as LEGACY_VERSION
        legacy = WorkerTests()
        store, key, state_key, calls, query = legacy.prepare_batch()
        queries = Mock(); queries.run.side_effect = query
        self.assertEqual(process_batch(store, Mock(), queries, key), 'published')
        self.assertEqual(store.optional(state_key)[0]['version'], LEGACY_VERSION)
        for _, sql in calls: self.assertNotIn('fulfillment_history_json', sql)

    @patch.dict(os.environ, {'FULFILLMENT_HISTORY_ENABLED': 'true'})
    def test_selected_refresh_allows_created_dates_on_incremental_manifest_prefix(self):
        from worker import source_mode
        store, key, manifest, envelopes = history_fixture()
        manifest.update(dateBasis='createdAt', coverageScope='selected_orders', selectionFilter='id:1')
        for objects, entry in ((manifest['objects'], envelopes[0]), (manifest['fulfillmentObjects'], envelopes[1])):
            objkey, env = entry
            env.update(dateBasis='createdAt')
            body = gzip.compress(json.dumps(env).encode())
            objects[0].update(bytes=len(body), sha256=hashlib.sha256(body).hexdigest())
            store.objects[objkey] = body, 'refresh'
        store.put(key, manifest, store.optional(key)[1])
        actual, _, _, basis = source(store, key)
        self.assertEqual(basis, 'createdAt')
        self.assertEqual(source_mode(actual, basis), 'fulfillment_refresh')
        del manifest['coverageScope']
        store.put(key, manifest, store.optional(key)[1])
        with self.assertRaisesRegex(ValueError, 'date basis'): source(store, key)

    def test_legacy_bulk_loader_rejects_enriched_batches_before_staging(self):
        from bulk_load import require_legacy_manifest
        _, _, manifest, _ = history_fixture()
        with self.assertRaisesRegex(ValueError, 'existing-table worker path'):
            require_legacy_manifest(manifest)
        _, _, legacy, _ = fixture()
        require_legacy_manifest(legacy)

    def test_reviewed_athena_view_is_accepted_and_mutations_are_rejected(self):
        import base64
        from fulfillment_migration import (statements, reviewed_fulfillment_view_hashes,
            FULFILLMENT_VIEW_CANONICAL_HASH, FULFILLMENT_VIEW_SOURCE_HASH)
        from channel_migration import digest
        from silver import items_select
        canonical = (Path(__file__).parent / 'fixtures/orders_with_fulfillment_history.sql').read_text()
        self.assertEqual(digest(canonical), FULFILLMENT_VIEW_CANONICAL_HASH)
        self.assertEqual(digest(orders_select(True)), FULFILLMENT_VIEW_SOURCE_HASH)
        self.assertEqual(reviewed_fulfillment_view_hashes(), {FULFILLMENT_VIEW_SOURCE_HASH, FULFILLMENT_VIEW_CANONICAL_HASH})
        def view(sql):
            return {'TableType': 'VIRTUAL_VIEW', 'ViewOriginalText': '/* Presto View: ' +
                    base64.b64encode(json.dumps({'originalSql': sql}).encode()).decode() + ' */'}
        table = {'Parameters': {'table_type': 'ICEBERG'}, 'StorageDescriptor': {'Location': LOCATIONS[ORDERS],
                 'Columns': [{'Name': n, 'Type': t} for n,t in TABLE_SCHEMAS[ORDERS]]}}
        commands = statements(table, view(canonical), view(items_select()))
        self.assertEqual([label for label, _ in commands], ['refresh_existing_items'])
        for before, after in [('o.fulfillment_history_version = 1', 'o.fulfillment_history_version = 2'),
                              ('LEFT JOIN histories', 'INNER JOIN histories'),
                              ('o.fulfillment_captured_at DESC', 'o.fulfillment_captured_at ASC')]:
            mutated = canonical.replace(before, after)
            self.assertNotEqual(mutated, canonical)
            with self.assertRaisesRegex(ValueError, 'Unreviewed existing order view'):
                statements(table, view(mutated), view(items_select()))
        with patch('fulfillment_migration.orders_select', return_value='SELECT 1'):
            with self.assertRaisesRegex(ValueError, 'source changed'):
                reviewed_fulfillment_view_hashes()

    def test_migration_only_alters_existing_table_and_views(self):
        import base64
        from fulfillment_migration import statements
        from silver import items_select
        def view(sql):
            return {'TableType': 'VIRTUAL_VIEW', 'ViewOriginalText': '/* Presto View: ' +
                    base64.b64encode(json.dumps({'originalSql': sql}).encode()).decode() + ' */'}
        table = {'Parameters': {'table_type': 'ICEBERG'}, 'StorageDescriptor': {'Location': LOCATIONS[ORDERS],
                 'Columns': [{'Name': n, 'Type': t} for n,t in SCHEMAS[ORDERS]]}}
        commands = statements(table, view(orders_select()), view(items_select()))
        self.assertEqual(len(commands), 3)
        self.assertTrue(commands[0][1].startswith('ALTER TABLE '))
        self.assertFalse(any('CREATE TABLE' in sql or 'DROP ' in sql for _, sql in commands))
        table['StorageDescriptor']['Columns'] += [{'Name': n, 'Type': t} for n,t in TABLE_SCHEMAS[ORDERS][len(SCHEMAS[ORDERS]):]]
        self.assertEqual(len(statements(table, view(orders_select(True)), view(items_select()))), 1)


if __name__ == '__main__': unittest.main()
