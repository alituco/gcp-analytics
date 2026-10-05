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
from test_fulfillments import history_fixture
from financial_snapshots import (AMOUNTS, convert_histories, attach_financials,
                                 has_history, enabled, VERSION, COMBINED_VERSION)
from schema import (ORDERS, ITEMS, BATCHES, SCHEMAS, TABLE_SCHEMAS, FINANCIAL_TABLE_SCHEMAS,
                    schema_for, LOCATIONS)
from transform import convert, normalized
from worker import source, process_batch, CONTROL, source_mode, validate_tables


def connection(values, after=None, edges=False):
    return {('edges' if edges else 'nodes'): values,
            'pageInfo': {'hasNextPage': after is not None, 'endCursor': after}}


def sale(sid, amount='100', currency='USD'):
    node = dict(id=sid, actionType='ORDER' if not amount.startswith('-') else 'RETURN',
                lineType='PRODUCT', quantity=1, lineItem={'id': 'gid://shopify/LineItem/4'})
    for field in AMOUNTS.values():
        node[field] = {'shopMoney': {'amount': amount if field == 'totalAmount' else '0',
                                    'currencyCode': currency}}
    return node


def seal(store, key, manifest, envelopes):
    for objkey, env in envelopes:
        body = gzip.compress(json.dumps(env).encode(), mtime=0)
        objects = (manifest['financialObjects'] if env['kind'].startswith('financial_') else
                   manifest['fulfillmentObjects'] if env['kind'] == 'fulfillment_history' else manifest['objects'])
        entry = next((obj for obj in objects if obj['key'] == objkey), None)
        if entry is None:
            entry = {'key': objkey}
            objects.append(entry)
        entry.update(bytes=len(body), sha256=hashlib.sha256(body).hexdigest())
        store.objects[objkey] = body, 'raw'
    store.put(key, manifest, store.optional(key)[1])


def financial_fixture(empty=False, paginated=False, fulfilled=False):
    store, key, manifest, envelopes = history_fixture(empty=True) if fulfilled else fixture()
    manifest.update(financialHistoryVersion=1, financialObjects=[],
                    agreementCount=0 if empty else 2 if paginated else 1,
                    saleCount=0 if empty else 3 if paginated else 1)
    env = envelopes[0][1]
    order = env['response']['data']['orders']['nodes'][0]
    agreement = dict(id='agreement-1', happenedAt='2026-09-23T03:00:00Z', reason='ORDER',
                     sales=connection([sale('sale-1')], 'sale-cursor-1' if paginated else None))
    order['agreements'] = connection([] if empty else [{'cursor': 'agreement-cursor-1', 'node': agreement}],
                                    'agreement-cursor-1' if paginated else None, edges=True)
    if paginated:
        page_key = envelopes[0][0].replace('-page-0001', '-financial-page-0001')
        continuation = dict(order, agreements={'nodes': [dict(agreement, sales=connection([sale('sale-2', '-20')]))]})
        sale_env = dict(env, kind='financial_sales', capturedAt='2026-09-24T00:01:00Z',
            variables={'id': order['id'], 'beforeAgreement': None, 'after': 'sale-cursor-1'},
            response={'data': {'order': continuation}})
        agreement2 = dict(id='agreement-2', happenedAt='2026-09-23T04:00:00Z', reason='REFUND',
                          sales=connection([sale('sale-3', '-5')]))
        continuation2 = dict(order, agreements=connection([{'cursor': 'agreement-cursor-2', 'node': agreement2}], edges=True))
        agreement_env = dict(env, kind='financial_agreements', capturedAt='2026-09-24T00:02:00Z',
            variables={'id': order['id'], 'after': 'agreement-cursor-1'}, response={'data': {'order': continuation2}})
        envelopes += [(page_key, sale_env), (page_key.replace('0001', '0002'), agreement_env)]
    seal(store, key, manifest, envelopes)
    return store, key, manifest, envelopes


def transformed(manifest, key, envelopes):
    orders, items = convert(manifest, key, envelopes, NOW)
    return orders, items, convert_histories(manifest, key, envelopes, orders)


class FinancialSnapshotTests(unittest.TestCase):
    def test_complete_nested_pagination_signed_money_and_dates(self):
        _, key, manifest, envelopes = financial_fixture(paginated=True)
        orders, items, histories = transformed(manifest, key, envelopes)
        payload = json.loads(histories['1']['financial_history_json'])
        self.assertEqual(payload['version'], 1)
        self.assertIs(payload['complete'], True)
        self.assertEqual(payload['agreement_count'], 2)
        self.assertEqual(payload['event_count'], 3)
        self.assertEqual([event['total_amount'] for event in payload['events']], ['100.0000', '-20.0000', '-5.0000'])
        self.assertEqual(payload['events'][0]['happened_at'], '2026-09-23T03:00:00.000Z')
        self.assertEqual(payload['events'][0]['line_item_id'], '4')
        self.assertEqual(payload['captured_at'], '2026-09-24T00:02:00.000Z')
        self.assertEqual(histories['1']['financial_order_updated_at'], orders[0]['updated_at'])
        self.assertEqual(len(items), 1)

    def test_zero_events_explicit_and_legacy_unknown(self):
        _, key, manifest, envelopes = financial_fixture(empty=True)
        orders, _, histories = transformed(manifest, key, envelopes)
        payload = json.loads(histories['1']['financial_history_json'])
        self.assertEqual(payload['events'], [])
        self.assertEqual(payload['agreement_count'], 0)
        _, key, manifest, envelopes = fixture()
        orders, _ = convert(manifest, key, envelopes, NOW)
        with patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'true'}):
            attach_financials(manifest, key, envelopes, orders)
        self.assertIsNone(orders[0]['financial_history_json'])
        self.assertIsNone(orders[0]['financial_history_version'])

    def test_missing_last_pages_fail_even_when_counts_are_forged(self):
        _, key, manifest, envelopes = financial_fixture(paginated=True)
        manifest.update(agreementCount=1, saleCount=2)
        with self.assertRaisesRegex(ValueError, 'pagination is incomplete'):
            transformed(manifest, key, envelopes[:-1])
        _, key, manifest, envelopes = financial_fixture(paginated=True)
        manifest.update(saleCount=2)
        with self.assertRaisesRegex(ValueError, 'pagination is incomplete'):
            transformed(manifest, key, [envelopes[0], envelopes[-1]])

    def test_cursor_parent_identity_graphql_and_duplicates_fail_closed(self):
        mutations = [
            lambda e: e['variables'].update(after='wrong'),
            lambda e: e['variables'].update(beforeAgreement='wrong'),
            lambda e: e['response']['data']['order'].update(updatedAt='2026-09-24T00:00:00Z'),
            lambda e: e['response'].update(errors=[{'message': 'partial'}]),
            lambda e: e.update(runId='b' * 32),
            lambda e: e['response']['data']['order']['agreements']['nodes'][0]['sales']['nodes'][0].update(id='sale-1'),
            lambda e: e['response']['data']['order']['agreements']['nodes'][0].update(reason='EDIT'),
        ]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                _, key, manifest, envelopes = financial_fixture(paginated=True)
                mutate(envelopes[1][1])
                with self.assertRaises(ValueError): transformed(manifest, key, envelopes)

    def test_money_must_be_finite_complete_and_order_currency(self):
        for mutation in (
            lambda n: n.pop('totalTaxAmount'),
            lambda n: n['totalAmount']['shopMoney'].update(amount='NaN'),
            lambda n: n['totalAmount']['shopMoney'].update(currencyCode='CAD'),
            lambda n: n.update(quantity=True),
        ):
            _, key, manifest, envelopes = financial_fixture()
            node = envelopes[0][1]['response']['data']['orders']['nodes'][0]['agreements']['edges'][0]['node']['sales']['nodes'][0]
            mutation(node)
            with self.assertRaises(ValueError): transformed(manifest, key, envelopes)

    def test_manifest_partial_contract_and_counts_rejected(self):
        for field in ('financialObjects', 'saleCount', 'financialHistoryVersion'):
            _, _, manifest, _ = financial_fixture()
            del manifest[field]
            with self.assertRaises(ValueError): has_history(manifest)
        _, key, manifest, envelopes = financial_fixture()
        manifest['saleCount'] += 1
        with self.assertRaisesRegex(ValueError, 'counts mismatch'): transformed(manifest, key, envelopes)
        manifest['financialHistoryVersion'] = True
        with self.assertRaises(ValueError): has_history(manifest)

    def test_initial_financial_data_without_contract_rejected(self):
        _, key, manifest, envelopes = financial_fixture()
        for field in ('financialObjects', 'saleCount', 'agreementCount', 'financialHistoryVersion'):
            del manifest[field]
        with self.assertRaisesRegex(ValueError, 'without manifest contract'): transformed(manifest, key, envelopes)

    def test_financial_converter_does_not_modify_order_money_items_or_fulfillments(self):
        _, key, manifest, envelopes = financial_fixture(fulfilled=True)
        orders, items = convert(manifest, key, envelopes, NOW)
        original = copy.deepcopy((orders, items))
        with patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'true'}):
            attach_financials(manifest, key, envelopes, orders)
        self.assertEqual({key: orders[0][key] for key in original[0][0]}, original[0][0])
        self.assertEqual(items, original[1])
        self.assertEqual(convert(manifest, key, envelopes, NOW), original)

    @patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'true', 'FULFILLMENT_HISTORY_ENABLED': 'false'})
    def test_source_checks_financial_hashes_and_closure_before_writes_or_sql(self):
        store, key, manifest, envelopes = financial_fixture(paginated=True)
        self.assertEqual(len(source(store, key)[2]), 3)
        continuation_key = manifest['financialObjects'][0]['key']
        store.objects[continuation_key] = b'bad', 'raw'
        with self.assertRaisesRegex(ValueError, 'integrity'): source(store, key)
        store, key, manifest, envelopes = financial_fixture(paginated=True)
        manifest['financialObjects'].pop()
        manifest.update(agreementCount=1, saleCount=2)
        store.put(key, manifest, store.optional(key)[1])
        before = store.writes
        queries = Mock()
        with self.assertRaisesRegex(ValueError, 'pagination is incomplete'):
            process_batch(store, Mock(), queries, key)
        self.assertEqual(store.writes, before)
        queries.run.assert_not_called()

    @patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'false'})
    def test_financial_gate_off_rejects_enriched_without_writes(self):
        store, key, manifest, _ = financial_fixture()
        before = store.writes
        with self.assertRaisesRegex(ValueError, 'FINANCIAL_HISTORY_ENABLED'):
            process_batch(store, Mock(), Mock(), key)
        self.assertEqual(before, store.writes)
        store, key, _, _ = fixture()
        source(store, key)
        with patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'yes'}):
            with self.assertRaises(ValueError): enabled()

    @patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'true', 'FULFILLMENT_HISTORY_ENABLED': 'true'})
    def test_financial_selected_refresh_independent_from_fulfillment(self):
        store, key, manifest, envelopes = financial_fixture()
        manifest.update(dateBasis='createdAt', coverageScope='selected_orders', selectionFilter='id:1')
        for _, env in envelopes: env.update(dateBasis='createdAt')
        seal(store, key, manifest, envelopes)
        actual, _, _, basis = source(store, key)
        self.assertEqual(basis, 'createdAt')
        self.assertEqual(source_mode(actual, basis), 'financial_refresh')
        self.assertNotIn('fulfillmentObjects', actual)

    @patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'true', 'FULFILLMENT_HISTORY_ENABLED': 'true'})
    @patch('worker.current_snapshot', return_value=42)
    def test_publication_versions_and_retry_are_safe_for_financial_only_and_combined(self, _):
        for fulfilled in (False, True):
            store, key, manifest, envelopes = financial_fixture(fulfilled=fulfilled)
            from fulfillments import attach_fulfillments
            orders, items = convert(manifest, key, envelopes, NOW)
            attach_fulfillments(manifest, key, envelopes, orders, items)
            attach_financials(manifest, key, envelopes, orders)
            datasets = {ORDERS: orders, ITEMS: items}
            state_key = CONTROL + 'batches/' + hashlib.sha256(key.encode()).hexdigest() + '.json'
            labels, failures = [], {ITEMS}
            def query(label, sql, results=False):
                labels.append(label)
                if label == 'existing_publication': return []
                if label == ITEMS + '_0' and failures:
                    failures.clear()
                    raise RuntimeError('injected retry')
                if label.startswith('verify_'):
                    table = label.removeprefix('verify_')
                    state = store.optional(state_key)[0]
                    rows = [state['publication']] if table == BATCHES else datasets[table]
                    return [[normalized(state['ingestedAt'] if name == 'ingested_at' else row[name], kind)
                             for name, kind in schema_for(table, fulfilled, True)] for row in rows]
            queries = Mock(); queries.run.side_effect = query
            with self.assertRaisesRegex(RuntimeError, 'injected retry'): process_batch(store, Mock(), queries, key)
            self.assertNotIn(BATCHES + '_0', labels)
            self.assertEqual(store.optional(state_key)[0]['version'], COMBINED_VERSION if fulfilled else VERSION)
            labels.clear()
            self.assertEqual(process_batch(store, Mock(), queries, key), 'published')
            self.assertNotIn(ORDERS + '_0', labels)
            self.assertLess(labels.index('verify_' + ITEMS), labels.index(BATCHES + '_0'))
            queries.reset_mock()
            self.assertEqual(process_batch(store, Mock(), queries, key), 'already_published')
            queries.run.assert_not_called()

    @patch.dict(os.environ, {'FINANCIAL_HISTORY_ENABLED': 'true', 'FULFILLMENT_HISTORY_ENABLED': 'true'})
    @patch('worker.current_snapshot', return_value=42)
    def test_gate_on_preserves_existing_v2_retry_sql(self, _):
        from test_worker import WorkerTests
        legacy = WorkerTests()
        store, key, _, calls, query = legacy.prepare_batch()
        queries = Mock(); queries.run.side_effect = query
        process_batch(store, Mock(), queries, key)
        for _, sql in calls:
            self.assertNotIn('financial_history', sql)
            self.assertNotIn('fulfillment_history', sql)

    def test_schema_validation_gate_off_accepts_deployed_addition_gate_on_requires_it(self):
        glue = Mock()
        for financial in (False, True):
            schema = FINANCIAL_TABLE_SCHEMAS if financial else TABLE_SCHEMAS
            glue.get_table.side_effect = lambda DatabaseName, Name: {'Table': {
                'Parameters': {'table_type': 'ICEBERG'}, 'StorageDescriptor': {
                    'Location': LOCATIONS[Name], 'Columns': [{'Name': n, 'Type': t} for n, t in schema[Name]]}}}
            validate_tables(glue, include_fulfillments=True, include_financials=False)
            if financial:
                validate_tables(glue, include_fulfillments=True, include_financials=True)
            else:
                with self.assertRaises(ValueError): validate_tables(glue, True, True)
        self.assertEqual(set(FINANCIAL_TABLE_SCHEMAS), {ORDERS, ITEMS, BATCHES})

    def test_silver_history_whole_capture_parent_version_precedence_and_publication_join(self):
        from silver import orders_select
        sql = orders_select(True, True)
        self.assertIn('ORDER BY o.financial_order_updated_at DESC NULLS LAST,o.financial_captured_at DESC', sql)
        self.assertIn('o.source_manifest_key=p.source_manifest_key', sql)
        self.assertIn('LEFT JOIN financial_histories f', sql)
        self.assertIn('f.financial_history_rank=1', sql)
        self.assertIn('fulfillment_history_json', sql)
        self.assertNotIn('financial_history', orders_select(True))

    def test_migration_only_existing_schema_and_views_with_exact_definition_guards(self):
        import base64
        from financial_migration import statements, reviewed_financial_view_hashes, FINANCIAL_VIEW_SOURCE_HASH
        from channel_migration import digest
        from silver import orders_select, items_select
        self.assertEqual(digest(orders_select(True, True)), FINANCIAL_VIEW_SOURCE_HASH)
        canonical = (Path(__file__).parent / 'fixtures/orders_with_fulfillment_history.sql').read_text()
        def view(sql):
            return {'TableType': 'VIRTUAL_VIEW', 'ViewOriginalText': '/* Presto View: ' +
                    base64.b64encode(json.dumps({'originalSql': sql}).encode()).decode() + ' */'}
        def table(schema):
            return {'Parameters': {'table_type': 'ICEBERG'}, 'StorageDescriptor': {
                'Location': LOCATIONS[ORDERS], 'Columns': [{'Name': n, 'Type': t} for n, t in schema[ORDERS]]}}
        commands = statements(table(TABLE_SCHEMAS), view(canonical), view(items_select()))
        self.assertEqual([label for label, _ in commands], ['add_financial_columns', 'refresh_existing_orders', 'refresh_existing_items'])
        self.assertTrue(commands[0][1].startswith('ALTER TABLE gcp_bronze.' + ORDERS + ' ADD COLUMNS'))
        self.assertFalse(any('CREATE TABLE' in sql or 'DROP' in sql for _, sql in commands))
        self.assertEqual([label for label, _ in statements(table(FINANCIAL_TABLE_SCHEMAS), view(orders_select(True, True)), view(items_select()))], ['refresh_existing_items'])
        for before, after in [('LEFT JOIN histories', 'INNER JOIN histories'), ('o.fulfillment_captured_at DESC', 'o.fulfillment_captured_at ASC')]:
            with self.assertRaisesRegex(ValueError, 'Unreviewed existing order view'):
                statements(table(TABLE_SCHEMAS), view(canonical.replace(before, after)), view(items_select()))
        with self.assertRaises(ValueError): reviewed_financial_view_hashes('bad')


if __name__ == '__main__': unittest.main()
