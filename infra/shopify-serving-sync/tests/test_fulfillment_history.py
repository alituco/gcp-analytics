"""Fulfillment capture integrity, legacy compatibility and gated checkpoint tests."""
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import base64
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from database import publish
from model import decode, order_schema, validate_fulfillment_history
from source import (extract_sql, pin, verify_views, FULFILLMENT_ORDER_VIEW_HASH,
                    FULFILLMENT_CANONICAL_ORDER_VIEW_HASH, GENERATED_ITEM_VIEW_HASH)
from worker import extract, plan_batches, checkpoint_versions, unchanged_sources
from test_sync import order
from upgrade_fulfillment_schema import apply_migration, MIGRATION

VERSIONS = {'batches': 3, 'orders': 1, 'items': 2}
NOW = datetime(2026, 10, 1, tzinfo=timezone.utc)
DATE = '2026-10-01T00:00:00Z'


def history():
    return {'id': 'gid://shopify/Order/1', 'updatedAt': DATE,
            'displayFulfillmentStatus': 'FULFILLED',
            'fulfillmentsCount': {'count': 1, 'precision': 'EXACT'}, 'fulfillments': [{
        'id': 'gid://shopify/Fulfillment/11', 'status': 'SUCCESS', 'displayStatus': 'DELIVERED',
        'createdAt': DATE, 'updatedAt': DATE, 'inTransitAt': None, 'deliveredAt': DATE,
        'estimatedDeliveryAt': None, 'totalQuantity': 2,
        'trackingInfo': [{'company': 'Carrier', 'number': 'TEST', 'url': None}],
        'fulfillmentLineItems': {'nodes': [{'id': 'gid://shopify/FulfillmentLineItem/22',
            'quantity': 2, 'lineItem': {'id': 'gid://shopify/LineItem/2'}}],
            'pageInfo': {'hasNextPage': False}},
        'events': {'nodes': [{'id': 'gid://shopify/FulfillmentEvent/33', 'status': 'DELIVERED',
            'happenedAt': DATE, 'createdAt': DATE, 'estimatedDeliveryAt': None}],
            'pageInfo': {'hasNextPage': False}}
    }]}


def enriched(value=None):
    return order(fulfillment_history_version=1, fulfillment_captured_at=NOW,
                 fulfillment_history=history() if value is None else value)


class HistoryValidationTests(unittest.TestCase):
    def test_valid_fulfillment_with_nullable_dates_and_nested_items_events(self):
        validate_fulfillment_history(enriched())

    def test_legacy_null_and_verified_zero_are_distinct(self):
        legacy = order(**{n: None for n in ('fulfillment_history_version', 'fulfillment_captured_at', 'fulfillment_history')})
        validate_fulfillment_history(legacy)
        zero = history(); zero['fulfillments'] = []; zero['fulfillmentsCount']['count'] = 0
        validate_fulfillment_history(enriched(zero))
        self.assertNotEqual(legacy['fulfillment_history'], zero)

    def test_cancelled_fulfillment_is_retained(self):
        value = history(); value['fulfillments'][0]['status'] = 'CANCELLED'
        validate_fulfillment_history(enriched(value))

    def test_child_change_without_order_timestamp_change_is_valid(self):
        before = enriched(); after = deepcopy(before)
        after['fulfillment_history']['fulfillments'][0]['events']['nodes'][0]['status'] = 'IN_TRANSIT'
        validate_fulfillment_history(after)
        self.assertEqual(before['updated_at'], after['updated_at'])
        self.assertNotEqual(before['fulfillment_history'], after['fulfillment_history'])

    def test_partial_columns_and_wrong_order_fail(self):
        for field, value in (('fulfillment_history_version', None), ('fulfillment_history_version', 2),
                             ('fulfillment_captured_at', None), ('fulfillment_history', None)):
            row = enriched(); row[field] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                validate_fulfillment_history(row)
        value = history(); value['id'] = 'gid://shopify/Order/999'
        with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))

    def test_missing_or_duplicate_shipments_fail(self):
        value = history(); value['fulfillmentsCount']['count'] = 2
        with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))
        value['fulfillments'].append(deepcopy(value['fulfillments'][0]))
        with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))

    def test_incomplete_duplicate_and_wrong_quantity_children_fail(self):
        for field in ('events', 'fulfillmentLineItems'):
            value = history(); value['fulfillments'][0][field]['pageInfo']['hasNextPage'] = True
            with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))
            value = history(); c = value['fulfillments'][0][field]
            c['nodes'].append(deepcopy(c['nodes'][0]))
            with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))
        value = history(); value['fulfillments'][0]['totalQuantity'] = 3
        with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))

    def test_event_timestamps_and_tracking_fail_closed(self):
        value = history(); value['fulfillments'][0]['events']['nodes'][0]['happenedAt'] = '2026-01-01'
        with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))
        value = history(); value['fulfillments'][0]['trackingInfo'][0].pop('number')
        with self.assertRaises(ValueError): validate_fulfillment_history(enriched(value))

    def test_decode_preserves_json_and_timestamp_offset(self):
        row = enriched(); row['fulfillment_history_version'] = '1'
        row['fulfillment_captured_at'] = '2026-10-01T07:00:00+07:00'
        row['fulfillment_history'] = json.dumps(row['fulfillment_history'])
        actual = decode(row, order_schema(True))
        self.assertEqual(actual['fulfillment_captured_at'], NOW)
        self.assertEqual(actual['fulfillment_history'], history())


class SourceCompatibilityTests(unittest.TestCase):
    def test_disabled_source_does_not_reference_new_columns(self):
        sql = extract_sql(VERSIONS, 'b', 's', ['x'])
        self.assertNotIn('fulfillment_history', sql)
        self.assertNotIn('fulfillment_captured_at', sql)

    def test_enabled_selection_independent_of_business_winner(self):
        sql = extract_sql(VERSIONS, 'b', 's', ['x'], fulfillment_enabled=True)
        self.assertIn('ORDER BY o.updated_at DESC NULLS LAST, o.captured_at DESC NULLS LAST', sql)
        self.assertIn('ORDER BY f.fulfillment_captured_at DESC NULLS LAST,f.updated_at DESC NULLS LAST', sql)
        self.assertIn('LEFT JOIN fulfillment_ranked', sql)
        self.assertNotIn('f.order_snapshot_id=o.order_snapshot_id', sql)
        self.assertIn('i.order_snapshot_id=o.order_snapshot_id', sql)
        self.assertIn("transform_version IN ('shopify-api-bronze-athena-v3-fulfillments'", sql)
        self.assertIn('fulfillment_captures', sql)
        self.assertNotIn('gcp_bronze.shopify_api_fulfillment_', sql)
        for version in VERSIONS.values(): self.assertIn('FOR VERSION AS OF ' + str(version), sql)

    def test_schema_ddl_without_data_snapshot_fails_before_queries(self):
        current_fields = [{'name':n,'type':t} for n,t in (
            ('fulfillment_history_version','int'), ('fulfillment_captured_at','timestamp'),
            ('fulfillment_history_json','string'))]
        channel_fields = [{'name':'source_name','type':'string'}, {'name':'sales_channel','type':'string'}]
        metadata = {'current-schema-id':2,'current-snapshot-id':123,
                    'snapshots':[{'snapshot-id':123,'schema-id':1}],
                    'schemas':[{'schema-id':1,'fields':channel_fields},
                               {'schema-id':2,'fields':channel_fields + current_fields}]}
        glue, s3 = Mock(), Mock()
        glue.get_table.side_effect=lambda **kw:{'Table':{'Parameters':{'table_type':'ICEBERG',
            'metadata_location':'s3://gcp-lake-dev/bronze/shopify/api/'+kw['Name'].removeprefix('shopify_api_')+'/metadata/m.json'}}}
        def object_response(**kwargs):
            body=json.dumps(metadata).encode()
            return {'ContentLength':len(body),'Body':Mock(read=lambda:body)}
        s3.get_object.side_effect=object_response
        # Legacy serving still works immediately after additive DDL.
        self.assertEqual(pin(glue,s3), VERSIONS | {'batches':123,'orders':123,'items':123})
        with self.assertRaisesRegex(ValueError,'FulfillmentSnapshotSchemaNotReady'):
            pin(glue,s3,fulfillment_enabled=True)
        # A committed pilot snapshot uses the new schema and permits pinning.
        metadata['snapshots'][0]['schema-id']=2
        self.assertEqual(pin(glue,s3,fulfillment_enabled=True)['orders'],123)

    def test_enriched_source_requires_capture_control(self):
        q = Mock(); q.run.return_value = [
            {'kind': 'control', 'payload': json.dumps({'entity': entity, 'expected': '0', 'actual': '0'})}
            for entity in ('orders', 'items')]
        with self.assertRaises(ValueError): extract(q, VERSIONS, 'b', 's', ['x'], True)
        q.run.return_value.append({'kind':'control', 'payload':'{"entity":"fulfillment_captures","expected":"1","actual":"0"}'})
        with self.assertRaises(ValueError): extract(q, VERSIONS, 'b', 's', ['x'], True)
        q.run.return_value[-1]['payload'] = '{"entity":"fulfillment_captures","expected":"0","actual":"0"}'
        self.assertEqual(extract(q, VERSIONS, 'b', 's', ['x'], True), ([], []))

    def test_reviewed_live_canonical_view_matches_pin_and_rejects_semantic_changes(self):
        fixture = ROOT.parent / 'shopify-raw-to-bronze/tests/fixtures/orders_with_fulfillment_history.sql'
        canonical = fixture.read_text()
        self.assertEqual(hashlib.sha256(' '.join(canonical.split()).encode()).hexdigest(),
                         FULFILLMENT_CANONICAL_ORDER_VIEW_HASH)
        script = 'import silver;print(silver.items_select())'
        item_sql = subprocess.check_output([sys.executable, '-c', script],
            cwd=ROOT.parent/'shopify-raw-to-bronze', text=True)
        def view(sql):
            encoded = base64.b64encode(json.dumps({'originalSql':sql}).encode()).decode()
            return {'Table':{'TableType':'VIRTUAL_VIEW','ViewOriginalText':'/* Presto View: '+encoded+' */'}}
        glue = Mock(); glue.get_table.side_effect = [view(canonical), view(item_sql)]
        verify_views(glue)
        for changed in (canonical.replace('o.fulfillment_captured_at DESC', 'o.fulfillment_captured_at ASC'),
                        canonical.replace('(o.fulfillment_history_version = 1)', '(o.fulfillment_history_version = 2)'),
                        canonical.replace('LEFT JOIN histories', 'INNER JOIN histories')):
            glue = Mock(); glue.get_table.side_effect = [view(changed), view(item_sql)]
            with self.assertRaisesRegex(ValueError, 'Silver view definition changed'):
                verify_views(glue)

    def test_reviewed_generated_silver_queries_match_pins(self):
        bronze = ROOT.parent / 'shopify-raw-to-bronze'
        script = 'import silver,hashlib,json; print(json.dumps([hashlib.sha256(" ".join(q.split()).encode()).hexdigest() for q in (silver.orders_select(True),silver.items_select())]))'
        hashes = json.loads(subprocess.check_output([sys.executable, '-c', script], cwd=bronze, text=True))
        self.assertEqual(hashes, [FULFILLMENT_ORDER_VIEW_HASH, GENERATED_ITEM_VIEW_HASH])


class GateCheckpointTests(unittest.TestCase):
    def test_enable_rechecks_already_processed_batches(self):
        current = {'a': {'order_count':'1'}, 'b': {'order_count':'2'}}
        self.assertTrue(unchanged_sources(VERSIONS, VERSIONS, False))
        self.assertFalse(unchanged_sources(VERSIONS, VERSIONS, True))
        self.assertEqual(plan_batches(current, current, VERSIONS, True)[0], ['a', 'b'])
        self.assertEqual(plan_batches(current, current, VERSIONS, False)[0], [])

    def test_catchup_progress_survives_chunks_and_reaches_zero_query_replay(self):
        current = {str(i).zfill(4): {'order_count':'1'} for i in range(2003)}
        previous, old, seen = dict(current), dict(VERSIONS), set()
        for expected_size in (1000, 1000, 3):
            selected, pending = plan_batches(previous, current, old, True)
            self.assertEqual(len(selected), expected_size)
            self.assertFalse(seen & set(selected))
            seen.update(selected)
            old = checkpoint_versions(VERSIONS, old, selected, pending, True)
        self.assertEqual(seen, set(current))
        self.assertTrue(unchanged_sources(old, VERSIONS, True))
        self.assertNotIn('fulfillment_catchup_batches', old)
        self.assertEqual(plan_batches(previous, current, old, True), ([], []))

    def test_gate_off_then_on_cannot_skip_enriched_publications(self):
        complete = {**VERSIONS, 'fulfillment_history_version': 1}
        off = checkpoint_versions({**VERSIONS, 'batches': 4}, complete, ['new'], ['new'], False)
        self.assertNotIn('fulfillment_history_version', off)
        current = {'old':{'order_count':'1'},'new':{'order_count':'2'}}
        self.assertEqual(plan_batches(current, current, off, True)[0], ['new', 'old'])

    def test_new_publication_during_catchup_is_not_lost(self):
        previous = {'a':{'order_count':'1'}, 'b':{'order_count':'2'}}; current = {**previous, 'c':{'order_count':'3'}}
        old = {**VERSIONS, 'batches':None, 'fulfillment_catchup_batches':['a']}
        selected, pending = plan_batches(previous, current, old, True)
        self.assertEqual(selected, ['c', 'b'])
        self.assertEqual(checkpoint_versions(VERSIONS, old, selected, pending, True)['fulfillment_history_version'], 1)

    def test_fresh_lexically_last_batch_precedes_gate_catchup_and_resumes(self):
        previous = {'a':{'order_count':'700'}, 'b':{'order_count':'700'}, 'c':{'order_count':'700'}}
        current = {**previous, 'zz_fresh':{'order_count':'1500'}}
        selected, pending = plan_batches(previous, current, VERSIONS, True)
        self.assertEqual(selected, ['zz_fresh'])
        self.assertEqual(pending, ['zz_fresh', 'a', 'b', 'c'])
        self.assertEqual(len(pending), len(set(pending)))
        saved = checkpoint_versions(VERSIONS, VERSIONS, selected, pending, True)
        self.assertEqual(saved['fulfillment_catchup_batches'], ['zz_fresh'])
        previous.update({key:current[key] for key in selected})
        selected, pending = plan_batches(previous, current, saved, True)
        self.assertEqual(selected, ['a', 'b'])
        self.assertEqual(pending, ['a', 'b', 'c'])
        saved = checkpoint_versions(VERSIONS, saved, selected, pending, True)
        selected, pending = plan_batches(previous, current, saved, True)
        self.assertEqual(selected, ['c'])
        saved = checkpoint_versions(VERSIONS, saved, selected, pending, True)
        self.assertTrue(unchanged_sources(saved, VERSIONS, True))

    def test_new_publications_remain_stably_sorted_before_sorted_replay(self):
        previous = {'a_old':{'order_count':'1'}, 'b_old':{'order_count':'1'}}
        current = {**previous, 'z_new':{'order_count':'1'}, 'y_new':{'order_count':'1'}}
        self.assertEqual(plan_batches(previous, current, VERSIONS, True)[0],
                         ['y_new', 'z_new', 'a_old', 'b_old'])

    def test_enriched_result_size_bound_uses_order_counts_and_resumes(self):
        current = {str(i): {'order_count':'1000'} for i in range(5)}
        previous, old = dict(current), dict(VERSIONS)
        all_selected = []
        for expected in (['0','1'], ['2','3'], ['4']):
            selected, pending = plan_batches(previous, current, old, True)
            self.assertEqual(selected, expected)
            all_selected.extend(selected)
            old = checkpoint_versions(VERSIONS, old, selected, pending, True)
        self.assertEqual(all_selected, list(current))
        self.assertTrue(unchanged_sources(old, VERSIONS, True))

    def test_legacy_selection_keeps_original_batch_limit(self):
        current = {str(i): {'order_count':'1000'} for i in range(5)}
        self.assertEqual(len(plan_batches({}, current, {}, False)[0]), 5)

    def test_single_oversized_publication_fails_with_actionable_reason(self):
        with self.assertRaisesRegex(ValueError, 'One publication exceeds fulfillment order limit'):
            plan_batches({}, {'big':{'order_count':'2001'}}, {}, True)

    def test_publication_mutation_still_fails_closed_during_catchup(self):
        with self.assertRaises(ValueError): plan_batches({'a':1}, {'a':2}, VERSIONS, True)


class PublicationAndMigrationTests(unittest.TestCase):
    def test_disabled_publish_does_not_write_embedded_history(self):
        conn = Mock(); conn.cursor.return_value.fetchone.return_value = [0]
        publish(conn, 'b', 's', [order()], [], {}, VERSIONS, NOW)
        statements = [c.args[0] for c in conn.cursor.return_value.execute.call_args_list]
        self.assertFalse(any('fulfillment_history' in s for s in statements))
        conn.commit.assert_not_called()

    def test_enabled_publish_preserves_legacy_history_and_verifies_json_before_checkpoint(self):
        conn = Mock(); conn.cursor.return_value.fetchone.return_value = [0]
        publish(conn, 'b', 's', [enriched()], [], {}, VERSIONS, NOW, fulfillment_enabled=True)
        statements = [c.args[0] for c in conn.cursor.return_value.execute.call_args_list]
        preservation = next(i for i, s in enumerate(statements) if s.startswith('UPDATE shopify_order_stage'))
        upsert = next(i for i, s in enumerate(statements) if s.startswith('INSERT INTO serving.shopify_orders'))
        self.assertLess(preservation, upsert)
        self.assertIn('s.fulfillment_history_version IS NULL', statements[preservation])
        self.assertIn('s.fulfillment_captured_at < t.fulfillment_captured_at', statements[preservation])
        self.assertIn('fulfillment_history=EXCLUDED.fulfillment_history', statements[upsert])
        readbacks = [s for s in statements if 'EXCEPT ALL' in s]
        self.assertIn('t.fulfillment_history', readbacks[0])
        self.assertIn('public.shopify_sync_state', statements[-1])
        conn.commit.assert_not_called()

    def test_failed_history_readback_cannot_advance_checkpoint(self):
        conn = Mock(); conn.cursor.return_value.fetchone.return_value = [1]
        with self.assertRaises(ValueError):
            publish(conn, 'b', 's', [enriched()], [], {}, VERSIONS, NOW, fulfillment_enabled=True)
        self.assertFalse(any('INSERT INTO public.shopify_sync_state' in c.args[0]
                             for c in conn.cursor.return_value.execute.call_args_list))
        conn.commit.assert_not_called()

    def test_migration_only_adds_existing_order_columns(self):
        sql = MIGRATION.read_text()
        self.assertNotIn('CREATE TABLE', sql)
        self.assertNotIn('GRANT ', sql)
        self.assertNotIn('DROP ', sql)
        self.assertEqual(sql.count('ADD COLUMN IF NOT EXISTS'), 3)
        self.assertIn('ALTER TABLE serving.shopify_orders', sql)

    def test_guarded_migration_does_not_commit_before_verification(self):
        conn = Mock(); cur = conn.cursor.return_value
        cur.fetchone.return_value = ['serving.shopify_orders']
        cur.fetchall.side_effect = [[], [('fulfillment_history_version','integer'),
            ('fulfillment_captured_at','timestamp with time zone'), ('fulfillment_history','jsonb')]]
        apply_migration(conn)
        conn.commit.assert_not_called()
        statements = [c.args[0] for c in cur.execute.call_args_list]
        self.assertTrue(any('ALTER TABLE serving.shopify_orders' in s for s in statements))
        self.assertFalse(any('GRANT ' in s for s in statements))


if __name__ == '__main__': unittest.main()
