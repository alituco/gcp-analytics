"""Explicit operator integration tests using the configured restricted login.

Synthetic order/item/checkpoint writes are always rolled back. No Athena, source
data reads, existing pipeline writes, or persisted test customers.
"""
import argparse
from decimal import Decimal
from datetime import datetime, timezone, timedelta
from copy import deepcopy
import json
from database import connect, lock_and_state, publish
from deploy import ACCOUNT, REGION, NAME
from model import ORDERS, ITEMS, validate, validate_fulfillment_history

BRAND, SHOP, ORDER = '__shopify_sync_validation__','diagnostic.invalid','__test_order__'


def fulfillment_tests(conn):
    """Existing tables only; real replacement/readback/rollback with restricted login."""
    passed = []
    captured = datetime(2026, 10, 1, tzinfo=timezone.utc)
    date = captured.isoformat()
    original = {'id': 'gid://shopify/Order/' + ORDER, 'updatedAt': date,
        'displayFulfillmentStatus': 'FULFILLED', 'fulfillmentsCount': {'count': 1, 'precision': 'EXACT'},
        'fulfillments': [{'id': 'gid://shopify/Fulfillment/1', 'status': 'SUCCESS', 'displayStatus': 'IN_TRANSIT',
          'createdAt': date, 'updatedAt': date, 'inTransitAt': date, 'deliveredAt': None,
          'estimatedDeliveryAt': None, 'totalQuantity': 1, 'trackingInfo': [],
          'fulfillmentLineItems': {'nodes': [{'id': 'gid://shopify/FulfillmentLineItem/1', 'quantity': 1,
            'lineItem': {'id': 'gid://shopify/LineItem/1'}}], 'pageInfo': {'hasNextPage': False}},
          'events': {'nodes': [{'id': 'gid://shopify/FulfillmentEvent/1', 'status': 'IN_TRANSIT',
            'happenedAt': date, 'createdAt': date, 'estimatedDeliveryAt': None}],
            'pageInfo': {'hasNextPage': False}}}]}
    for scenario in ('legacy_null', 'older_capture', 'new_event_same_order_timestamp',
                     'complete_zero', 'cancelled', 'replay', 'gate_off'):
        lock_and_state(conn, BRAND, SHOP)
        cur = conn.cursor()
        for table in ('serving.shopify_orders', 'public.shopify_sync_state'):
            cur.execute(f'SELECT count(*) FROM {table} WHERE brand_id=%s AND shop_domain=%s', (BRAND, SHOP))
            if cur.fetchone()[0]: raise ValueError('Synthetic test tenant is not empty')
        cur.execute("""INSERT INTO serving.shopify_orders
          (brand_id,shop_domain,order_id,source_batch_id,source_manifest_key,order_snapshot_id,
           fulfillment_history_version,fulfillment_captured_at,fulfillment_history)
          VALUES (%s,%s,%s,'old','old','old',1,%s,%s::jsonb)""",
          (BRAND, SHOP, ORDER, captured, json.dumps(original)))
        row = {n: None for n, _ in ORDERS}
        row.update(brand_id=BRAND,shop_domain=SHOP,order_id=ORDER,source_batch_id='new',
                   source_manifest_key='new',order_snapshot_id='new',updated_at=captured)
        incoming = deepcopy(original)
        enabled = scenario != 'gate_off'
        when, version, expected = captured, 1, original
        if scenario == 'legacy_null':
            incoming, when, version = None, None, None
        elif scenario == 'older_capture':
            when = captured - timedelta(days=1)
            incoming['fulfillments'] = []; incoming['fulfillmentsCount']['count'] = 0
        elif scenario == 'new_event_same_order_timestamp':
            when = captured + timedelta(days=1)
            incoming['fulfillments'][0]['events']['nodes'][0]['status'] = 'DELIVERED'
            incoming['fulfillments'][0]['deliveredAt'] = when.isoformat()
            expected = incoming
        elif scenario == 'complete_zero':
            when = captured + timedelta(days=1)
            incoming['fulfillments'] = []; incoming['fulfillmentsCount']['count'] = 0
            expected = incoming
        elif scenario == 'cancelled':
            when = captured + timedelta(days=1)
            incoming['fulfillments'][0]['status'] = 'CANCELLED'
            expected = incoming
        if enabled:
            row.update(fulfillment_history_version=version, fulfillment_captured_at=when,
                       fulfillment_history=incoming)
            validate_fulfillment_history(row)
        publish(conn, BRAND, SHOP, [row], [], {'new': {'test': True}}, {'batches': 1}, captured,
                fulfillment_enabled=enabled)
        cur.execute('SELECT fulfillment_history FROM serving.shopify_orders WHERE brand_id=%s AND shop_domain=%s AND order_id=%s', (BRAND, SHOP, ORDER))
        if cur.fetchone()[0] != expected: raise ValueError('Fulfillment replacement readback failed')
        cur.execute('SELECT processed_batches FROM public.shopify_sync_state WHERE brand_id=%s AND shop_domain=%s', (BRAND, SHOP))
        if cur.fetchone()[0] != {'new': {'test': True}}: raise ValueError('Fulfillment checkpoint mismatch')
        try:
            cur.execute('SELECT 1/0')
        except Exception:
            pass
        else:
            raise ValueError('Expected forced PostgreSQL error')
        conn.rollback()
        for table in ('serving.shopify_orders', 'serving.shopify_order_items', 'public.shopify_sync_state'):
            cur.execute(f'SELECT count(*) FROM {table} WHERE brand_id=%s AND shop_domain=%s', (BRAND, SHOP))
            if cur.fetchone()[0]: raise ValueError('Synthetic data/checkpoint survived rollback')
        conn.rollback()
        passed.append('fulfillment_' + scenario + '_and_atomic_rollback')
    return passed


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--allow-production',action='store_true')
    parser.add_argument('--fulfillment-only',action='store_true',help='Require migration 0051 and test embedded history replacements only')
    args=parser.parse_args()
    if not args.allow_production: parser.error('--allow-production required')
    import boto3
    s=boto3.Session(region_name=REGION)
    assert s.client('sts').get_caller_identity()['Account']==ACCOUNT
    url=s.client('lambda').get_function_configuration(FunctionName=NAME)['Environment']['Variables']['DATABASE_URL']
    conn=connect(url); other=connect(url)
    passed=[]
    try:
        cur=conn.cursor()
        cur.execute('SELECT current_user,rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=current_user')
        assert cur.fetchone()==['shopify_serving_sync',False,False,False]
        cur.execute("SELECT has_table_privilege(current_user,'serving.fact_store_day','INSERT'),has_table_privilege(current_user,'public.users','SELECT')")
        assert cur.fetchone()==[False,False]
        passed.append('restricted_login_no_owner_or_unrelated_table_access')
        conn.rollback()
        if args.fulfillment_only:
            passed.extend(fulfillment_tests(conn))
            print(json.dumps({'passed':passed,'persisted_synthetic_rows':0,'athena_queries':0}))
            return
        cur.execute("SELECT has_table_privilege(current_user,'serving.shopify_orders','MAINTAIN')")
        assert cur.fetchone()[0]
        cur.execute("SET LOCAL statement_timeout='60s'")
        cur.execute('''INSERT INTO serving.shopify_orders
            (brand_id,shop_domain,order_id,source_batch_id,source_manifest_key,order_snapshot_id)
            SELECT %s,%s,n::text,'test','test','test' FROM generate_series(1,19000) n''',(BRAND,SHOP))
        cur.execute('ANALYZE serving.shopify_orders')
        cur.execute("EXPLAIN SELECT 1 FROM ONLY serving.shopify_orders x WHERE brand_id=%s AND shop_domain=%s AND order_id=%s FOR KEY SHARE OF x",(BRAND,SHOP,ORDER))
        assert any('shopify_orders_pkey' in row[0] for row in cur.fetchall())
        cur.execute('''INSERT INTO serving.shopify_order_items
            (brand_id,shop_domain,order_id,line_item_id,source_batch_id,source_manifest_key,order_snapshot_id)
            SELECT %s,%s,((n-1)%%19000+1)::text,n::text,'test','test','test'
            FROM generate_series(1,27000) n''',(BRAND,SHOP))
        passed.append('bootstrap_fk_lookup_uses_primary_key_index')
        passed.append('19000_orders_27000_items_fk_scale_test_rolled_back')
        conn.rollback()
        lock_and_state(conn,BRAND,SHOP)
        try:
            lock_and_state(other,BRAND,SHOP)
        except RuntimeError as e:
            assert str(e)=='SyncAlreadyRunning'
            passed.append('concurrent_writer_rejected')
        else: raise AssertionError('Second writer acquired the same lock')
        finally:other.rollback();conn.rollback()
        for keep_item in (True,False):
            lock_and_state(conn,BRAND,SHOP)
            cur=conn.cursor()
            cur.execute('''INSERT INTO serving.shopify_orders
                (brand_id,shop_domain,order_id,source_batch_id,source_manifest_key,order_snapshot_id)
                VALUES (%s,%s,%s,'old','old','old')''',(BRAND,SHOP,ORDER))
            cur.execute('''INSERT INTO serving.shopify_order_items
                (brand_id,shop_domain,order_id,line_item_id,source_batch_id,source_manifest_key,order_snapshot_id)
                VALUES (%s,%s,%s,'removed','old','old','old')''',(BRAND,SHOP,ORDER))
            order={n:None for n,_ in ORDERS}
            order.update(brand_id=BRAND,shop_domain=SHOP,order_id=ORDER,source_batch_id='new',
                         source_manifest_key='new',order_snapshot_id='new',current_total=Decimal('19.9901'))
            item={n:None for n,_ in ITEMS}
            item.update({n:order[n] for n in ('brand_id','shop_domain','order_id','source_batch_id','source_manifest_key','order_snapshot_id')})
            item.update(line_item_id='kept',quantity=2,original_line_total=Decimal('19.9901'))
            items=[item] if keep_item else []
            validate([order],items,BRAND,SHOP)
            publish(conn,BRAND,SHOP,[order],items,{'new':{'test':True}},{'batches':1},None)
            cur.execute('SELECT line_item_id FROM serving.shopify_order_items WHERE brand_id=%s AND shop_domain=%s',(BRAND,SHOP))
            assert cur.fetchall()==(['kept'],) if keep_item else cur.fetchall()==()
            cur.execute('SELECT current_total FROM serving.shopify_orders WHERE brand_id=%s AND shop_domain=%s',(BRAND,SHOP))
            assert cur.fetchone()[0]==Decimal('19.9901')
            cur.execute('SELECT processed_batches FROM public.shopify_sync_state WHERE brand_id=%s AND shop_domain=%s',(BRAND,SHOP))
            assert cur.fetchone()[0]=={'new':{'test':True}}
            passed.append('item_replacement_and_exact_decimal_readback' if keep_item else 'zero_items_removes_old_lines')
            # Force a real SQL error after all writes/checkpoint changes. The
            # following rollback must remove every synthetic write together.
            try:cur.execute('SELECT 1/0')
            except Exception:pass
            else:raise AssertionError('Expected PostgreSQL failure')
            conn.rollback()
            for table in ('serving.shopify_orders','serving.shopify_order_items','public.shopify_sync_state'):
                cur.execute(f'SELECT count(*) FROM {table} WHERE brand_id=%s AND shop_domain=%s',(BRAND,SHOP))
                assert cur.fetchone()[0]==0
            conn.rollback()
        passed.append('real_sql_failure_rolls_back_data_and_checkpoint')
        print(json.dumps({'passed':passed,'persisted_synthetic_rows':0,'athena_queries':0}))
    finally:
        conn.rollback();other.rollback();conn.close();other.close()


if __name__=='__main__':main()
