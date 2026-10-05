import json
from decimal import Decimal
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from model import decode, validate, ORDERS, ITEMS, order_schema, SOURCE_METADATA_COLUMNS
from source import extract_sql, pending_batches, inventory, pin, verify_views
from queries import Queries
from worker import extract
from database import publish
from deploy import schedule_config


def order(**kwargs):
    row={n:None for n,_ in order_schema()}
    row.update(brand_id='dunn_brothers',shop_domain='shop',order_id='1',order_snapshot_id='s',
               source_batch_id='b',source_manifest_key='m',captured_at='2026-10-02T00:00:00Z')
    row.update(kwargs)
    if 'source_metadata_snapshot_id' not in kwargs:
        row['source_metadata_snapshot_id'] = row['order_snapshot_id']
    if 'source_metadata_captured_at' not in kwargs:
        row['source_metadata_captured_at'] = row['captured_at']
    return row


def item(**kwargs):
    row={n:None for n,_ in ITEMS}
    row.update({n:order()[n] for n in ('brand_id','shop_domain','order_id','order_snapshot_id','source_batch_id','source_manifest_key')})
    row['line_item_id']='l'
    row.update(kwargs)
    return row


class ModelTests(unittest.TestCase):
    def test_decimal_is_exact(self):
        self.assertEqual(decode(order(current_total='1234567890123.4567'),order_schema())['current_total'],Decimal('1234567890123.4567'))

    def test_null_stays_null(self):
        self.assertIsNone(decode(order(),order_schema())['current_total'])

    def test_reject_nonfinite(self):
        with self.assertRaises(ValueError): decode(order(current_total='NaN'),order_schema())

    def test_reject_unknown_columns(self):
        with self.assertRaises(ValueError): decode(order(extra='x'),order_schema())

    def test_boolean_and_timestamp(self):
        row=decode(order(is_test='false',created_at='2024-01-01 12:00:00.123'),order_schema())
        self.assertFalse(row['is_test'])
        self.assertEqual(row['created_at'].isoformat(),'2024-01-01T12:00:00.123000+00:00')

    def test_duplicate_orders(self):
        with self.assertRaises(ValueError): validate([order(),order()],[],'dunn_brothers','shop')

    def test_wrong_tenant(self):
        with self.assertRaises(ValueError): validate([order(shop_domain='other')],[],'dunn_brothers','shop')

    def test_duplicate_items(self):
        with self.assertRaises(ValueError): validate([order()],[item(),item()],'dunn_brothers','shop')

    def test_old_snapshot_item(self):
        with self.assertRaises(ValueError): validate([order()],[item(order_snapshot_id='old')],'dunn_brothers','shop')

    def test_zero_item_order(self):
        validate([order()],[],'dunn_brothers','shop')

    def test_source_metadata_must_match_business_snapshot_and_capture(self):
        for change in ({'source_metadata_snapshot_id':'old'}, {'source_metadata_snapshot_id':None},
                       {'source_metadata_captured_at':'2026-10-01T00:00:00Z'},
                       {'source_metadata_captured_at':None}, {'captured_at':None},
                       {'order_tags':[]}, {'order_tags':['Subscription']}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'Source metadata'):
                validate([order(**change)], [], 'dunn_brothers', 'shop')

    def test_null_source_and_channel_are_valid_unknown_metadata(self):
        row = decode(order(), order_schema())
        validate([row], [], 'dunn_brothers', 'shop')
        self.assertIsNone(row['source_name'])
        self.assertIsNone(row['sales_channel'])
        self.assertIsNone(row['order_tags'])
        self.assertEqual(row['source_metadata_snapshot_id'], row['order_snapshot_id'])
        self.assertEqual(row['source_metadata_captured_at'], row['captured_at'])


class SourceTests(unittest.TestCase):
    def test_reviewed_views_keep_selection_contract_with_channel_projection(self):
        import base64
        import hashlib
        from unittest.mock import patch
        import source
        old=(Path(__file__).resolve().parents[2]/'shopify-raw-to-bronze/tests/fixtures/orders_before_channels.sql').read_text()
        new=old.replace(', refunded_amount\n',', refunded_amount\n, source_name\n, sales_channel\n')
        fake_items='SELECT reviewed_items'
        def table(sql):
            text=base64.b64encode(json.dumps({'originalSql':sql}).encode()).decode()
            return {'Table':{'TableType':'VIRTUAL_VIEW','ViewOriginalText':'/* Presto View: '+text+' */'}}
        hashes={**source.VIEW_HASHES,'shopify_api_order_items_current_v1':hashlib.sha256(fake_items.encode()).hexdigest()}
        with patch.dict(source.VIEW_HASHES,hashes):
            for sql in (old,new):
                glue=Mock();glue.get_table.side_effect=[table(sql),table(fake_items)]
                verify_views(glue)
            glue=Mock();glue.get_table.side_effect=[table(new.replace('o.updated_at DESC','o.updated_at ASC'))]
            with self.assertRaises(ValueError): verify_views(glue)
        self.assertIn('source_name',{n for n,_ in ORDERS})
        self.assertIn('sales_channel',{n for n,_ in ORDERS})
        sql=extract_sql({'orders':11,'items':22,'batches':33},'brand','shop',['batch'])
        self.assertIn('o.source_name,o.sales_channel',sql)
        self.assertIn('o.order_snapshot_id AS source_metadata_snapshot_id',sql)
        self.assertIn('o.captured_at AS source_metadata_captured_at',sql)
        self.assertIn('CAST(NULL AS varchar) AS order_tags',sql)

    def test_view_changes_fail_closed(self):
        import base64
        glue=Mock()
        encoded=base64.b64encode(json.dumps({'originalSql':'SELECT 1'}).encode()).decode()
        glue.get_table.return_value={'Table':{'TableType':'VIRTUAL_VIEW','ViewOriginalText':'/* Presto View: '+encoded+' */'}}
        with self.assertRaises(ValueError):verify_views(glue)

    def test_replay_skips_batches(self):
        self.assertEqual(pending_batches({'a':1},{'a':1,'b':2}),['b'])
        self.assertEqual(pending_batches({'a':1},{'a':1}),[])

    def test_mutated_or_removed_publication_fails(self):
        for current in ({},{'a':2}):
            with self.assertRaises(ValueError): pending_batches({'a':1},current)

    def test_sql_pins_all_three_sources(self):
        sql=extract_sql({'orders':11,'items':22,'batches':33},'brand','shop',['batch'])
        for version in (11,22,33): self.assertIn(f'FOR VERSION AS OF {version}',sql)
        self.assertIn('o.updated_at DESC NULLS LAST',sql)
        self.assertIn('i.order_snapshot_id=o.order_snapshot_id',sql)
        self.assertNotIn('created_at >=',sql)
        self.assertIn('source_batch_id IN',sql)

    def test_sql_quotes_input(self):
        self.assertIn("shop_domain='a''b'",extract_sql({'orders':1,'items':2,'batches':3},'brand',"a'b",['batch']))

    def test_empty_batch_query_rejected(self):
        with self.assertRaises(ValueError): extract_sql({},'b','s',[])

    def test_duplicate_inventory_rejected(self):
        row=dict(source_batch_id='x',source_manifest_key='m',source_manifest_hash='h',published_at='t',order_count='1',line_item_count='1')
        with self.assertRaises(ValueError): inventory([row,row])

    def test_pin_publications_first(self):
        glue=Mock(); s3=Mock()
        glue.get_table.side_effect=lambda **kw:{'Table':{'Parameters':{'table_type':'ICEBERG','metadata_location':
            's3://gcp-lake-dev/bronze/shopify/api/'+kw['Name'].removeprefix('shopify_api_')+'/metadata/m.json'}}}
        metadata = {'current-snapshot-id':123, 'snapshots':[{'snapshot-id':123,'schema-id':1}],
                    'schemas':[{'schema-id':1,'fields':[
                        {'name':'source_name','type':'string'}, {'name':'sales_channel','type':'string'}]}]}
        body=json.dumps(metadata).encode()
        s3.get_object.return_value={'ContentLength':len(body),'Body':Mock(read=lambda:body)}
        self.assertEqual(pin(glue,s3),{'batches':123,'orders':123,'items':123})
        self.assertEqual(glue.get_table.call_args_list[0].kwargs['Name'],'shopify_api_published_batches_v1')

    def test_count_controls_required(self):
        q=Mock();q.run.return_value=[]
        with self.assertRaises(ValueError): extract(q,{'orders':1,'items':2,'batches':3},'brand','shop',['b'])

    def test_channel_schema_must_belong_to_pinned_data_snapshot(self):
        metadata = {'current-schema-id':2,'current-snapshot-id':123,
                    'snapshots':[{'snapshot-id':123,'schema-id':1}],
                    'schemas':[{'schema-id':1,'fields':[]}, {'schema-id':2,'fields':[
                        {'name':'source_name','type':'string'}, {'name':'sales_channel','type':'string'}]}]}
        glue=Mock(); s3=Mock()
        glue.get_table.side_effect=lambda **kw:{'Table':{'Parameters':{'table_type':'ICEBERG','metadata_location':
            's3://gcp-lake-dev/bronze/shopify/api/'+kw['Name'].removeprefix('shopify_api_')+'/metadata/m.json'}}}
        def response(**kwargs):
            body=json.dumps(metadata).encode()
            return {'ContentLength':len(body),'Body':Mock(read=lambda:body)}
        s3.get_object.side_effect=response
        with self.assertRaisesRegex(ValueError,'SourceMetadataSnapshotSchemaNotReady'):
            pin(glue,s3)
        metadata['snapshots'][0]['schema-id']=2
        self.assertEqual(pin(glue,s3)['orders'],123)
        metadata['schemas'][1]['fields'][0]['type']='int'
        with self.assertRaisesRegex(ValueError,'SourceMetadataSnapshotSchemaNotReady'):
            pin(glue,s3)

    def test_extract_rejects_stale_metadata_before_publication(self):
        q=Mock(); q.run.return_value=[
            {'kind':'order','payload':json.dumps(order(source_metadata_snapshot_id='old'))},
            {'kind':'control','payload':'{"entity":"orders","expected":"1","actual":"1"}'},
            {'kind':'control','payload':'{"entity":"items","expected":"0","actual":"0"}'}]
        with self.assertRaisesRegex(ValueError, 'Source metadata'):
            extract(q,{'orders':1,'items':2,'batches':3},'dunn_brothers','shop',['b'])

    def test_count_mismatch_fails(self):
        q=Mock();q.run.return_value=[{'kind':'control','payload':'{"entity":"items","expected":"2","actual":"1"}'}]
        with self.assertRaises(ValueError): extract(q,{'orders':1,'items':2,'batches':3},'brand','shop',['b'])


class QueryTests(unittest.TestCase):
    def setup_query(self):
        c=Mock();ctx=Mock();ctx.get_remaining_time_in_millis.return_value=600000
        c.start_query_execution.return_value={'QueryExecutionId':'q'}
        c.get_query_execution.return_value={'QueryExecution':{'Status':{'State':'SUCCEEDED'},'Statistics':{'DataScannedInBytes':20}}}
        return c,Queries(c,ctx,Mock(),sleep=lambda _:None)

    def test_pagination_and_nulls(self):
        c,q=self.setup_query()
        c.get_query_results.side_effect=[{'ResultSet':{'ResultSetMetadata':{'ColumnInfo':[{'Name':'a'}]},'Rows':[{'Data':[{'VarCharValue':'a'}]},{'Data':[{}]}]},'NextToken':'next'},
          {'ResultSet':{'ResultSetMetadata':{'ColumnInfo':[{'Name':'a'}]},'Rows':[{'Data':[{'VarCharValue':'value'}]}]}}]
        self.assertEqual(q.run('SELECT 1'),[{'a':None},{'a':'value'}]);self.assertEqual(q.scanned,20)

    def test_scan_limit_cancels(self):
        c,q=self.setup_query();q.max_scan=10
        with self.assertRaises(RuntimeError):q.run('SELECT 1')
        c.stop_query_execution.assert_called_once()

    def test_failed_query_does_not_fetch_results(self):
        c,q=self.setup_query();c.get_query_execution.return_value={'QueryExecution':{'Status':{'State':'FAILED'}}}
        with self.assertRaises(RuntimeError):q.run('SELECT 1')
        c.get_query_results.assert_not_called()


class PublishTests(unittest.TestCase):
    def test_source_values_markers_and_null_tags_are_upserted_and_read_back_together(self):
        conn=Mock(); cur=conn.cursor.return_value; cur.fetchone.side_effect=[[0],[0]]
        row=order(source_name='web',sales_channel='Online Store',order_snapshot_id='new')
        publish(conn,'dunn_brothers','shop',[row],[],{}, {}, None)
        statements=[call.args[0] for call in cur.execute.call_args_list]
        upsert=next(sql for sql in statements if sql.startswith('INSERT INTO serving.shopify_orders'))
        readback=next(sql for sql in statements if 'EXCEPT ALL' in sql)
        for field in ['source_name','sales_channel'] + [name for name,_ in SOURCE_METADATA_COLUMNS]:
            self.assertIn(field+'=EXCLUDED.'+field,upsert)
            self.assertIn('t.'+field,readback)
        staged=next(call for call in cur.execute.call_args_list
                    if call.args[0].startswith('INSERT INTO shopify_order_stage'))
        self.assertEqual(json.loads(staged.args[1][0]),[row])
        self.assertLess(statements.index(readback),len(statements)-1)
        self.assertNotIn('COALESCE',upsert.upper())
        conn.commit.assert_not_called()

    def test_replace_items_and_checkpoint_without_internal_commit(self):
        conn=Mock();cur=conn.cursor.return_value;cur.fetchone.side_effect=[[0],[0]]
        publish(conn,'b','s',[order()],[item()],{}, {}, None)
        statements=[call.args[0] for call in cur.execute.call_args_list]
        deletion=next(i for i,s in enumerate(statements) if s.startswith('DELETE FROM serving.shopify_order_items'))
        insertion=next(i for i,s in enumerate(statements) if s.startswith('INSERT INTO serving.shopify_order_items'))
        self.assertLess(deletion,insertion)
        self.assertIn('ANALYZE serving.shopify_orders',statements)
        self.assertLess(statements.index('ANALYZE serving.shopify_orders'),insertion)
        self.assertIn('public.shopify_sync_state',statements[-1])
        conn.commit.assert_not_called()

    def test_failed_readback_does_not_advance_state(self):
        conn=Mock();conn.cursor.return_value.fetchone.side_effect=[[1]]
        with self.assertRaises(ValueError):publish(conn,'b','s',[order()],[item()],{}, {}, None)
        self.assertFalse(any('INSERT INTO public.shopify_sync_state' in c.args[0] for c in conn.cursor.return_value.execute.call_args_list))

    def test_schedule_starts_disabled(self):
        cfg=schedule_config();self.assertEqual(cfg['State'],'DISABLED')
        self.assertEqual(cfg['Target']['Input'],'{"mode":"sync"}')
        self.assertEqual(cfg['ScheduleExpressionTimezone'],'America/Phoenix')


if __name__=='__main__':unittest.main()
