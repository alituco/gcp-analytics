"""Complete dated financial captures remain separate from snapshots/fulfillments."""
from copy import deepcopy
from datetime import datetime, timezone, date
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from database import publish
from model import FINANCIAL_COLUMNS, order_schema, decode, validate_financial_history
from source import (extract_sql, pin, FINANCIAL_ORDER_VIEW_HASH, FINANCIAL_ONLY_ORDER_VIEW_HASH)
from worker import extract, plan_batches, checkpoint_versions, unchanged_sources
from upgrade_financial_schema import apply_migration, MIGRATION, EXPECTED
from test_sync import order
import test_source_selection_sql as selection_sql
BRAND, SHOP, VERSIONS, SELECTED = (selection_sql.BRAND, selection_sql.SHOP,
                                 selection_sql.VERSIONS, selection_sql.SELECTED)

NOW = datetime(2026, 10, 4, tzinfo=timezone.utc)
UPDATED = datetime(2026, 10, 2, tzinfo=timezone.utc)


def history(oid='1', updated='2026-10-02T00:00:00Z', captured='2026-10-04T00:00:00Z', events=True):
    event = dict(agreement_id='gid://shopify/RefundAgreement/11', sale_id='gid://shopify/ProductSale/12',
                 happened_at='2026-01-01T01:30:00Z', agreement_reason='REFUND', action_type='RETURN',
                 line_type='PRODUCT', line_item_id='3', quantity=-1, currency='USD',
                 total_amount='-11.2500', discount_before_tax='-1.0', discount_after_tax='-1.0', tax_amount='-0.25')
    return dict(version=1, complete=True, order_id=oid, order_updated_at=updated,
                captured_at=captured, agreement_count=int(events), event_count=int(events),
                events=[event] if events else [])


def enriched(value=None, **changes):
    row = order(**{n: None for n, _ in FINANCIAL_COLUMNS})
    row.update(updated_at=UPDATED, currency='USD', financial_history_version=1,
               financial_order_updated_at=UPDATED, financial_captured_at=NOW,
               financial_history=history() if value is None else value)
    row.update(changes)
    return row


class FinancialValidationTests(unittest.TestCase):
    def test_signed_amounts_and_store_timezone_dates(self):
        row = enriched()
        validate_financial_history(row)
        self.assertEqual(row['financial_first_event_date'], date(2025, 12, 31))
        self.assertEqual(row['financial_last_event_date'], date(2025, 12, 31))
        self.assertEqual(row['financial_history']['events'][0]['total_amount'], '-11.2500')

    def test_multiple_events_index_dates_and_zero_distinct_from_missing(self):
        value = history(); event = deepcopy(value['events'][0])
        event.update(sale_id='gid://shopify/ProductSale/13', agreement_id='gid://shopify/OrderAgreement/14',
                     agreement_reason='ORDER', happened_at='2026-10-02T12:00:00Z')
        value['events'].append(event); value['event_count'] = 2; value['agreement_count'] = 2
        row = enriched(value); validate_financial_history(row)
        self.assertEqual(row['financial_last_event_date'], date(2026, 10, 2))
        zero = enriched(history(events=False)); validate_financial_history(zero)
        self.assertIsNone(zero['financial_first_event_date'])
        missing = enriched(**{n: None for n, _ in FINANCIAL_COLUMNS})
        validate_financial_history(missing)
        self.assertNotEqual(zero['financial_history'], missing['financial_history'])

    def test_stale_complete_parent_history_is_retained_but_future_parent_rejected(self):
        row = enriched(updated_at=datetime(2026, 10, 3, tzinfo=timezone.utc))
        validate_financial_history(row)
        self.assertNotEqual(row['financial_order_updated_at'], row['updated_at'])
        with self.assertRaisesRegex(ValueError, 'ahead'):
            validate_financial_history(enriched(updated_at=datetime(2026, 10, 1, tzinfo=timezone.utc)))

    def test_capture_identity_provenance_completeness_and_counts_fail_closed(self):
        for field, value in [('version', 2), ('version', True), ('complete', False), ('order_id', 'gid://shopify/Order/1'),
                             ('event_count', 2), ('agreement_count', 0), ('order_updated_at', '2026-10-01T00:00:00Z'),
                             ('captured_at', '2026-10-03T00:00:00Z')]:
            invalid = history(); invalid[field] = value
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_financial_history(enriched(invalid))
        for field, _ in FINANCIAL_COLUMNS[:4]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                validate_financial_history(enriched(**{field: None}))

    def test_duplicates_bad_money_currency_and_missing_fields_fail(self):
        value = history(); value['events'].append(deepcopy(value['events'][0])); value['event_count'] = 2
        with self.assertRaisesRegex(ValueError, 'Duplicate'): validate_financial_history(enriched(value))
        for field, invalid in [('total_amount', float('nan')), ('total_amount', 'NaN'),
                               ('total_amount', '1.23456'), ('total_amount', '10000000000000000'),
                               ('currency', 'CAD'), ('quantity', True), ('line_item_id', 'gid://shopify/LineItem/3'),
                               ('happened_at', '2026-01-01'), ('sale_id', 'bad')]:
            value = history(); value['events'][0][field] = invalid
            with self.subTest(field=field, invalid=invalid), self.assertRaises(ValueError):
                validate_financial_history(enriched(value))
        value = history(); value['events'][0].pop('tax_amount')
        with self.assertRaises(ValueError): validate_financial_history(enriched(value))

    def test_decode_json_dates_and_utc_provenance(self):
        row = enriched(); row.update(financial_history_version='1', updated_at='2026-10-02T00:00:00Z',
            financial_order_updated_at='2026-10-02T07:00:00+07:00', financial_captured_at='2026-10-04T00:00:00Z',
            financial_history=json.dumps(row['financial_history']))
        result = decode(row, order_schema(financial_enabled=True)); validate_financial_history(result)
        self.assertEqual(result['financial_order_updated_at'], UPDATED)
        self.assertEqual(result['financial_last_event_date'], date(2025, 12, 31))


class FinancialSourceTests(unittest.TestCase):
    def test_independent_gate_projection_pins_only_existing_tables(self):
        legacy = extract_sql(VERSIONS, 'b', 's', ['x'])
        fulfillment = extract_sql(VERSIONS, 'b', 's', ['x'], fulfillment_enabled=True)
        financial = extract_sql(VERSIONS, 'b', 's', ['x'], financial_enabled=True)
        both = extract_sql(VERSIONS, 'b', 's', ['x'], fulfillment_enabled=True, financial_enabled=True)
        self.assertNotIn('financial_history', legacy)
        self.assertNotIn('financial_history', fulfillment)
        self.assertNotIn('fulfillment_history', financial)
        self.assertIn('ORDER BY g.financial_order_updated_at DESC NULLS LAST', both)
        self.assertIn('LEFT JOIN financial_ranked g', both)
        self.assertNotIn('g.order_snapshot_id=o.order_snapshot_id', both)
        self.assertIn('i.order_snapshot_id=o.order_snapshot_id', both)
        self.assertNotIn('shopify_api_sales_event_snapshots', both)
        for version in VERSIONS.values(): self.assertIn('FOR VERSION AS OF ' + str(version), both)
        self.assertIn("'shopify-api-bronze-athena-v4-financial-fulfillments'", both)

    def test_source_snapshot_schema_guard_precedes_queries(self):
        channels = [{'name':'source_name','type':'string'}, {'name':'sales_channel','type':'string'}]
        finance = [{'name':n,'type':t} for n,t in [('financial_history_version','int'),
            ('financial_order_updated_at','timestamp'), ('financial_captured_at','timestamp'), ('financial_history_json','string')]]
        metadata = {'current-snapshot-id':123,'snapshots':[{'snapshot-id':123,'schema-id':1}],
                    'schemas':[{'schema-id':1,'fields':channels},{'schema-id':2,'fields':channels + finance}]}
        glue, s3 = Mock(), Mock()
        glue.get_table.side_effect=lambda **kw:{'Table':{'Parameters':{'table_type':'ICEBERG',
            'metadata_location':'s3://gcp-lake-dev/bronze/shopify/api/'+kw['Name'].removeprefix('shopify_api_')+'/metadata/m.json'}}}
        s3.get_object.side_effect=lambda **kw:{'ContentLength':len(json.dumps(metadata)), 'Body':Mock(read=lambda:json.dumps(metadata).encode())}
        pin(glue, s3)
        with self.assertRaisesRegex(ValueError, 'FinancialSnapshotSchemaNotReady'): pin(glue, s3, financial_enabled=True)
        metadata['snapshots'][0]['schema-id'] = 2
        self.assertEqual(pin(glue, s3, financial_enabled=True)['orders'], 123)

    def test_financial_capture_count_control_required_and_mismatch_rejected(self):
        q = Mock(); q.run.return_value = [{'kind':'control','payload':json.dumps(
            {'entity':n,'expected':'0','actual':'0'})} for n in ('orders','items')]
        with self.assertRaises(ValueError): extract(q,VERSIONS,'b','s',['x'],financial_enabled=True)
        q.run.return_value.append({'kind':'control','payload':'{"entity":"financial_captures","expected":"1","actual":"0"}'})
        with self.assertRaises(ValueError): extract(q,VERSIONS,'b','s',['x'],financial_enabled=True)
        q.run.return_value[-1]['payload'] = '{"entity":"financial_captures","expected":"0","actual":"0"}'
        self.assertEqual(extract(q,VERSIONS,'b','s',['x'],financial_enabled=True), ([], []))

    def test_reviewed_generated_silver_financial_definitions_match(self):
        script = 'import silver,hashlib,json; print(json.dumps([hashlib.sha256(" ".join(q.split()).encode()).hexdigest() for q in (silver.orders_select(True,True),silver.orders_select(False,True))]))'
        hashes = json.loads(subprocess.check_output([sys.executable,'-c',script],cwd=ROOT.parent/'shopify-raw-to-bronze',text=True))
        self.assertEqual(hashes, [FINANCIAL_ORDER_VIEW_HASH,FINANCIAL_ONLY_ORDER_VIEW_HASH])


class FinancialCheckpointTests(unittest.TestCase):
    def test_financial_enable_catches_up_independently_of_completed_fulfillments(self):
        current = {'a':{'order_count':'1'},'b':{'order_count':'2'}}
        old = {**VERSIONS,'fulfillment_history_version':1}
        self.assertTrue(unchanged_sources(old,VERSIONS,True))
        self.assertFalse(unchanged_sources(old,VERSIONS,True,True))
        selected,pending = plan_batches(current,current,old,True,financial_enabled=True,financial_catchup_scope=current)
        self.assertEqual(selected, ['a','b'])
        saved = checkpoint_versions(VERSIONS,old,selected,pending,True,True)
        self.assertTrue(unchanged_sources(saved,VERSIONS,True,True))

    def test_financial_chunks_resume_and_new_batches_take_priority(self):
        previous = {'a':{'order_count':'1100'},'b':{'order_count':'1100'}}
        current = {**previous,'z':{'order_count':'1500'}}
        old = {**VERSIONS,'fulfillment_history_version':1}
        selected,pending = plan_batches(previous,current,old,True,financial_enabled=True,financial_catchup_scope=current)
        self.assertEqual(selected,['z'])
        old = checkpoint_versions(VERSIONS,old,selected,pending,True,True)
        previous.update({key:current[key] for key in selected})
        seen = ['z']
        while not unchanged_sources(old,VERSIONS,True,True):
            selected,pending = plan_batches(previous,current,old,True,financial_enabled=True,financial_catchup_scope=current)
            self.assertTrue(selected); self.assertFalse(set(selected) & set(seen))
            seen += selected
            old = checkpoint_versions(VERSIONS,old,selected,pending,True,True)
        self.assertEqual(seen,['z','a','b'])

    def test_initial_enable_does_not_replay_null_legacy_publications(self):
        current = {str(i): {'order_count':'1000'} for i in range(200)}
        current.update({'finance_a':{'order_count':'1'},'finance_b':{'order_count':'1'}})
        old = {**VERSIONS,'fulfillment_history_version':1}
        selected,pending = plan_batches(current,current,old,True,financial_enabled=True,
            financial_catchup_scope={'finance_a','finance_b'})
        self.assertEqual(selected,['finance_a','finance_b'])
        saved = checkpoint_versions(VERSIONS,old,selected,pending,True,True)
        self.assertTrue(unchanged_sources(saved,VERSIONS,True,True))
        # Existing publication fingerprints stay unmodified; the separate scope
        # only controls gate replay, never replaces their immutable audit data.
        self.assertEqual(current['0'], {'order_count':'1000'})

    def test_gate_rollback_requires_financial_replay_without_fulfillment_replay(self):
        old = {**VERSIONS,'fulfillment_history_version':1,'financial_history_version':1}
        disabled = checkpoint_versions(VERSIONS,old,[],[],True)
        self.assertEqual(disabled['fulfillment_history_version'],1)
        self.assertNotIn('financial_history_version',disabled)
        with self.assertRaisesRegex(ValueError,'financial order limit'):
            plan_batches({}, {'big':{'order_count':'2001'}},{},False,financial_enabled=True,financial_catchup_scope=['big'])


class FinancialPublishAndMigrationTests(unittest.TestCase):
    def test_history_provenance_and_index_dates_preserved_atomically(self):
        conn = Mock(); conn.cursor.return_value.fetchone.return_value = [0]
        row = enriched(); validate_financial_history(row)
        publish(conn,'b','s',[row],[],{},VERSIONS,NOW,financial_enabled=True)
        sqls = [c.args[0] for c in conn.cursor.return_value.execute.call_args_list]
        preservation = next(sql for sql in sqls if sql.startswith('UPDATE shopify_order_stage'))
        self.assertIn('s.financial_order_updated_at < t.financial_order_updated_at',preservation)
        self.assertIn('s.financial_captured_at < t.financial_captured_at',preservation)
        upsert = next(sql for sql in sqls if sql.startswith('INSERT INTO serving.shopify_orders'))
        for name,_ in FINANCIAL_COLUMNS: self.assertIn(name+'=EXCLUDED.'+name,upsert)
        self.assertIn('t.financial_history',next(sql for sql in sqls if 'EXCEPT ALL' in sql))
        self.assertIn('public.shopify_sync_state',sqls[-1]); conn.commit.assert_not_called()

    def test_disabled_financial_gate_never_updates_financial_columns(self):
        conn = Mock(); conn.cursor.return_value.fetchone.return_value=[0]
        publish(conn,'b','s',[],[],{},VERSIONS,NOW,fulfillment_enabled=True)
        self.assertFalse(any('financial_history' in c.args[0] or 'financial_captured_at' in c.args[0] for c in conn.cursor.return_value.execute.call_args_list))

    def test_additive_migration_does_not_change_permissions_or_tables(self):
        sql = MIGRATION.read_text()
        self.assertEqual(sql.count('ADD COLUMN IF NOT EXISTS'),6)
        for forbidden in ('CREATE TABLE','GRANT ','DROP '): self.assertNotIn(forbidden,sql)
        conn = Mock(); conn.cursor.return_value.fetchone.return_value=['serving.shopify_orders']
        conn.cursor.return_value.fetchall.side_effect=[[],list(EXPECTED.items())]
        apply_migration(conn); conn.commit.assert_not_called()


class FinancialSelectionSqlTests(selection_sql.SelectionSqlTests):
    def setUp(self):
        super().setUp()
        for field in ('financial_history_version','financial_order_updated_at','financial_captured_at','financial_history_json'):
            self.db.execute('ALTER TABLE gcp_bronze.shopify_api_order_snapshots_v1 ADD COLUMN '+field+' TEXT')
            self.order_columns.append(field)
        # Order 1 gets an older complete financial capture but a newer legacy
        # parent. That must retain its dates/provenance, not claim freshness.
        self.finance('original','1','2026-09-20','2026-09-20',events=True)
        # Order 2 has a fresh ledger, then a later fetched older-parent ledger.
        # Sorting capture time alone would incorrectly replace the fresh ledger.
        self.finance('child_only','2','2026-09-28','2026-09-30',events=True)
        self.finance('original','2','2026-09-20','2026-10-04',events=False)
        self.finance('unpublished','1','2026-10-02','2026-10-04',events=False)

    def finance(self,batch,oid,updated,captured,events):
        value = history(oid,updated+'T00:00:00Z',captured+'T00:00:00Z',events)
        self.db.execute('''UPDATE gcp_bronze.shopify_api_order_snapshots_v1 SET
            financial_history_version=1,financial_order_updated_at=?,financial_captured_at=?,financial_history_json=?
            WHERE source_batch_id=? AND order_id=? AND brand_id=?''',
            (value['order_updated_at'],value['captured_at'],json.dumps(value),batch,oid,BRAND))

    def financial_selection(self):
        sql = extract_sql(VERSIONS,BRAND,SHOP,SELECTED,fulfillment_enabled=True,financial_enabled=True)
        sql = sql.split(', pending_publications AS (',1)[0]
        sql = re.sub(r' FOR VERSION AS OF \d+','',sql)
        sql = sql.replace("CAST(at_timezone(with_timezone(o.created_at,'UTC'),'America/Chicago') AS date)", 'substr(o.created_at,1,10)')
        return [dict(row) for row in self.db.execute(sql+' SELECT * FROM orders ORDER BY order_id')]

    def test_financial_join_keeps_business_winner_and_best_parent_capture(self):
        rows = self.financial_selection()
        self.assertEqual([row['order_snapshot_id'] for row in rows],['latest_parent-1','pending_legacy-2','original-3'])
        self.assertEqual(rows[0]['financial_order_updated_at'],'2026-09-20T00:00:00Z')
        self.assertNotEqual(rows[0]['updated_at'],rows[0]['financial_order_updated_at'])
        self.assertEqual(rows[1]['financial_order_updated_at'],'2026-09-28T00:00:00Z')
        self.assertEqual(len(json.loads(rows[1]['financial_history'])['events']),1)
        self.assertIsNone(rows[2]['financial_history'])
        self.assertEqual(json.loads(rows[0]['fulfillment_history'])['captureMarker'],'zero')


if __name__ == '__main__': unittest.main()
