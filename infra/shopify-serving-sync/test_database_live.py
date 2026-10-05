"""Explicit operator integration tests using the configured restricted login.

Synthetic order/item/checkpoint writes are always rolled back. No Athena, source
data reads, existing pipeline writes, or persisted test customers.
"""
import argparse
from decimal import Decimal
from datetime import datetime, timezone, timedelta
from copy import deepcopy
import json
from uuid import uuid4
from database import connect, lock_and_state, publish
from deploy import ACCOUNT, REGION, NAME
from model import ITEMS, FINANCIAL_COLUMNS, order_schema, validate, validate_fulfillment_history, validate_financial_history

BRAND, SHOP, ORDER = '__shopify_sync_validation__','diagnostic.invalid','__test_order__'
SYNTHETIC_TABLES = ('serving.shopify_orders', 'serving.shopify_order_items',
                    'public.shopify_sync_state')
SOURCE_METADATA_COLUMNS = ('source_name', 'sales_channel', 'order_tags',
                           'source_metadata_snapshot_id', 'source_metadata_captured_at')


def order_fixture(snapshot, captured, brand=BRAND):
    row = {name: None for name, _ in order_schema()}
    row.update(brand_id=brand, shop_domain=SHOP, order_id=ORDER,
               source_batch_id=snapshot, source_manifest_key=snapshot,
               order_snapshot_id=snapshot, captured_at=captured,
               source_metadata_snapshot_id=snapshot,
               source_metadata_captured_at=captured)
    return row


def fulfillment_fixture(captured):
    date = captured.isoformat()
    return {'id': 'gid://shopify/Order/' + ORDER, 'updatedAt': date,
        'displayFulfillmentStatus': 'FULFILLED', 'fulfillmentsCount': {'count': 1, 'precision': 'EXACT'},
        'fulfillments': [{'id': 'gid://shopify/Fulfillment/1', 'status': 'SUCCESS', 'displayStatus': 'IN_TRANSIT',
          'createdAt': date, 'updatedAt': date, 'inTransitAt': date, 'deliveredAt': None,
          'estimatedDeliveryAt': None, 'totalQuantity': 1, 'trackingInfo': [],
          'fulfillmentLineItems': {'nodes': [{'id': 'gid://shopify/FulfillmentLineItem/1', 'quantity': 1,
            'lineItem': {'id': 'gid://shopify/LineItem/1'}}], 'pageInfo': {'hasNextPage': False}},
          'events': {'nodes': [{'id': 'gid://shopify/FulfillmentEvent/1', 'status': 'IN_TRANSIT',
            'happenedAt': date, 'createdAt': date, 'estimatedDeliveryAt': None}],
            'pageInfo': {'hasNextPage': False}}}]}


def synthetic_state(cur, brand):
    """Read only this test's tenant; retain all fields for exact rollback checks."""
    state = {}
    for table in SYNTHETIC_TABLES:
        cur.execute(f'''SELECT to_jsonb(t) FROM {table} t
            WHERE brand_id=%s AND shop_domain=%s ORDER BY to_jsonb(t)::text''',
            (brand, SHOP))
        state[table] = [row[0] for row in cur.fetchall()]
    return state


def expect_division_error(action):
    try:
        action()
    except Exception as error:
        # pg8000 preserves PostgreSQL's SQLSTATE in its server error fields.
        if not error.args or not isinstance(error.args[0], dict) or error.args[0].get('C') != '22012':
            raise
    else:
        raise ValueError('Expected PostgreSQL division-by-zero failure')


def source_metadata_tests(conn, other):
    """Exercise the existing writer and tables without committing any fixture."""
    passed = []
    brand = BRAND + '_' + uuid4().hex
    old_capture = datetime(2026, 10, 1, tzinfo=timezone.utc)
    new_capture = old_capture + timedelta(days=1)
    old_history = fulfillment_fixture(old_capture)
    old_processed = {'old': {'test': True}}
    old_versions = {'batches': 1, 'source_metadata_version': 0}
    new_processed = {**old_processed, 'new': {'test': True}}
    new_versions = {'batches': 2, 'source_metadata_version': 1}

    cur = conn.cursor()
    for column in SOURCE_METADATA_COLUMNS:
        for privilege in ('SELECT', 'INSERT', 'UPDATE'):
            cur.execute("SELECT has_column_privilege(current_user,'serving.shopify_orders',%s,%s)",
                        (column, privilege))
            if cur.fetchone()[0] is not True:
                raise ValueError('Restricted writer lacks source metadata column permission')
    cur.execute('''SELECT pg_has_role(current_user, relowner, 'USAGE')
        FROM pg_class WHERE oid='serving.shopify_orders'::regclass''')
    if cur.fetchone()[0]:
        raise ValueError('Restricted writer must not own the serving order table')
    conn.rollback()
    passed.append('source_metadata_existing_restricted_column_permissions')

    for scenario, source_name, sales_channel, fulfillment_enabled in (
            ('replace_labels_clear_uncaptured_tags', 'pos', 'Point of Sale', True),
            ('null_source_with_valid_snapshot', None, None, True),
            ('fulfillment_gate_off', 'web', 'Online Store', False)):
        lock_and_state(conn, brand, SHOP)
        cur = conn.cursor()
        if any(synthetic_state(cur, brand).values()):
            raise ValueError('Synthetic source metadata tenant is not empty')
        cur.execute('''INSERT INTO serving.shopify_orders
            (brand_id,shop_domain,order_id,source_batch_id,source_manifest_key,
             order_snapshot_id,captured_at,updated_at,source_name,sales_channel,
             order_tags,source_metadata_snapshot_id,source_metadata_captured_at,
             fulfillment_history_version,fulfillment_captured_at,fulfillment_history)
            VALUES (%s,%s,%s,'old','old','old',%s,%s,'old_source','Old Channel',
                    %s,'old',%s,1,%s,%s::jsonb)''',
            (brand, SHOP, ORDER, old_capture, old_capture,
             ['Old tag', 'raw,comma', 'CaseSensitive'], old_capture, old_capture,
             json.dumps(old_history)))
        cur.execute('''INSERT INTO serving.shopify_order_items
            (brand_id,shop_domain,order_id,line_item_id,source_batch_id,
             source_manifest_key,order_snapshot_id)
            VALUES (%s,%s,%s,'old_line','old','old','old')''', (brand, SHOP, ORDER))
        cur.execute('''INSERT INTO public.shopify_sync_state
            (brand_id,shop_domain,processed_batches,source_versions,last_success_at,
             latest_source_publication_at) VALUES (%s,%s,%s::jsonb,%s::jsonb,%s,%s)''',
            (brand, SHOP, json.dumps(old_processed), json.dumps(old_versions),
             old_capture, old_capture))
        baseline = synthetic_state(cur, brand)
        cur.execute('SAVEPOINT before_source_metadata_refresh')
        order = order_fixture('new', new_capture, brand)
        # Parent business update time is deliberately unchanged across snapshots.
        order.update(updated_at=old_capture, source_name=source_name,
                     sales_channel=sales_channel, order_tags=None)
        if fulfillment_enabled:
            order.update(fulfillment_history_version=None, fulfillment_captured_at=None,
                         fulfillment_history=None)
            validate_fulfillment_history(order)
        item = {name: None for name, _ in ITEMS}
        item.update({name: order[name] for name in (
            'brand_id', 'shop_domain', 'order_id', 'source_batch_id',
            'source_manifest_key', 'order_snapshot_id', 'captured_at')})
        item.update(line_item_id='new_line', quantity=1)
        validate([order], [item], brand, SHOP)
        publish(conn, brand, SHOP, [order], [item], new_processed, new_versions,
                new_capture, fulfillment_enabled=fulfillment_enabled)

        cur.execute('''SELECT source_name,sales_channel,order_tags,order_snapshot_id,
            captured_at,source_metadata_snapshot_id,source_metadata_captured_at,
            updated_at,fulfillment_history_version,fulfillment_captured_at,fulfillment_history
            FROM serving.shopify_orders WHERE brand_id=%s AND shop_domain=%s AND order_id=%s''',
            (brand, SHOP, ORDER))
        expected = [source_name, sales_channel, None, 'new', new_capture, 'new',
                    new_capture, old_capture, 1, old_capture, old_history]
        if list(cur.fetchone()) != expected:
            raise ValueError('Source metadata replacement or retained fulfillment readback failed')
        cur.execute('''SELECT processed_batches,source_versions,latest_source_publication_at
            FROM public.shopify_sync_state WHERE brand_id=%s AND shop_domain=%s''', (brand, SHOP))
        if list(cur.fetchone()) != [new_processed, new_versions, new_capture]:
            raise ValueError('Source metadata checkpoint readback failed')
        cur.execute('''SELECT line_item_id,order_snapshot_id FROM serving.shopify_order_items
            WHERE brand_id=%s AND shop_domain=%s''', (brand, SHOP))
        if [list(row) for row in cur.fetchall()] != [['new_line', 'new']]:
            raise ValueError('Source metadata snapshot item replacement failed')
        # The independent restricted connection cannot see the uncommitted
        # order, replacement items, or checkpoint, even after publish returns.
        if any(synthetic_state(other.cursor(), brand).values()):
            raise ValueError('Source metadata publication committed unexpectedly')
        other.rollback()
        expect_division_error(lambda: cur.execute('SELECT 1/0'))
        cur.execute('ROLLBACK TO SAVEPOINT before_source_metadata_refresh')
        if synthetic_state(cur, brand) != baseline:
            raise ValueError('SQL failure did not restore prior metadata, items and checkpoint')
        passed.append('source_metadata_' + scenario + '_and_prior_state_rollback')

        if scenario == 'replace_labels_clear_uncaptured_tags':
            def fail_before_checkpoint(stage):
                if stage == 'checkpoint':
                    state = synthetic_state(cur, brand)
                    if state['serving.shopify_orders'][0]['source_metadata_snapshot_id'] != 'new':
                        raise ValueError('Failure injection did not follow metadata writes')
                    if state['public.shopify_sync_state'] != baseline['public.shopify_sync_state']:
                        raise ValueError('Checkpoint changed before checkpoint stage')
                    cur.execute('SELECT 1/0')

            expect_division_error(lambda: publish(
                conn, brand, SHOP, [order], [item], new_processed, new_versions,
                new_capture, progress=fail_before_checkpoint, fulfillment_enabled=True))
            cur.execute('ROLLBACK TO SAVEPOINT before_source_metadata_refresh')
            if synthetic_state(cur, brand) != baseline:
                raise ValueError('Mid-publication failure did not restore prior source state')
            passed.append('source_metadata_failure_before_checkpoint_restores_prior_state')
        conn.rollback()
        if any(synthetic_state(cur, brand).values()):
            raise ValueError('Synthetic source metadata data/checkpoint survived outer rollback')
        conn.rollback()
    return passed


def fulfillment_tests(conn):
    """Existing tables only; real replacement/readback/rollback with restricted login."""
    passed = []
    captured = datetime(2026, 10, 1, tzinfo=timezone.utc)
    original = fulfillment_fixture(captured)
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
        row = order_fixture('new', captured)
        row.update(updated_at=captured)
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


def financial_tests(conn, other):
    """Restricted existing-table writer, whole-ledger retention and SQL rollback."""
    passed = []
    brand, order_id = BRAND + '_' + uuid4().hex, '0'
    old_capture = datetime(2026, 10, 1, tzinfo=timezone.utc)
    new_capture = old_capture + timedelta(days=1)

    def capture(updated, captured, zero=False):
        event = dict(agreement_id='gid://shopify/OrderAgreement/1', sale_id='gid://shopify/ProductSale/1',
            happened_at='2026-01-01T01:30:00Z', agreement_reason='ORDER', action_type='ORDER',
            line_type='PRODUCT', line_item_id='1', quantity=1, currency='USD',
            total_amount='10.2500', discount_before_tax='1.0000', discount_after_tax='1.0000', tax_amount='0.2500')
        return dict(version=1,complete=True,order_id=order_id,order_updated_at=updated.isoformat(),
            captured_at=captured.isoformat(),agreement_count=int(not zero),event_count=int(not zero),
            events=[] if zero else [event])

    original = capture(old_capture,old_capture)
    for name, _ in FINANCIAL_COLUMNS:
        for privilege in ('SELECT','INSERT','UPDATE'):
            cur = conn.cursor()
            cur.execute("SELECT has_column_privilege(current_user,'serving.shopify_orders',%s,%s)",
                (name,privilege))
            if cur.fetchone()[0] is not True:
                raise ValueError('Restricted writer lacks existing financial column permission')
    conn.rollback()
    passed.append('financial_existing_restricted_column_permissions')

    for scenario in ('legacy_null_stale_parent','older_parent_captured_later','older_capture',
                     'new_event_same_parent','complete_zero','replay','gate_off'):
        lock_and_state(conn,brand,SHOP)
        cur=conn.cursor()
        if any(synthetic_state(cur,brand).values()):
            raise ValueError('Synthetic financial tenant is not empty')
        cur.execute('''INSERT INTO serving.shopify_orders
          (brand_id,shop_domain,order_id,source_batch_id,source_manifest_key,order_snapshot_id,
           updated_at,currency,financial_history_version,financial_order_updated_at,
           financial_captured_at,financial_history,financial_first_event_date,financial_last_event_date)
          VALUES (%s,%s,%s,'old','old','old',%s,'USD',1,%s,%s,%s::jsonb,'2025-12-31','2025-12-31')''',
          (brand,SHOP,order_id,old_capture,old_capture,old_capture,json.dumps(original)))
        baseline=synthetic_state(cur,brand)
        cur.execute('SAVEPOINT before_financial_refresh')
        row=order_fixture('new',new_capture,brand)
        row.update(order_id=order_id,updated_at=old_capture,currency='USD')
        incoming, parent, when = deepcopy(original), old_capture, old_capture
        expected = original
        expected_parent, expected_capture = old_capture, old_capture
        expected_dates = [datetime(2025,12,31).date()]*2
        enabled = scenario != 'gate_off'
        if scenario == 'legacy_null_stale_parent':
            incoming,parent,when=None,None,None
            row['updated_at']=new_capture
        elif scenario == 'older_parent_captured_later':
            parent=old_capture-timedelta(days=1); when=new_capture
            incoming=capture(parent,when,zero=True)
        elif scenario == 'older_capture':
            when=old_capture-timedelta(days=1); incoming=capture(parent,when,zero=True)
        elif scenario == 'new_event_same_parent':
            when=new_capture; incoming=capture(parent,when)
            event=deepcopy(incoming['events'][0])
            event.update(sale_id='gid://shopify/ProductSale/2',agreement_id='gid://shopify/RefundAgreement/2',
                happened_at='2026-10-02T12:00:00Z',agreement_reason='REFUND',action_type='RETURN',
                quantity=-1,total_amount='-3.2500',discount_before_tax='0.0000',discount_after_tax='0.0000',tax_amount='-0.2500')
            incoming['events'].append(event); incoming['event_count']=2; incoming['agreement_count']=2
            expected=incoming; expected_capture=when
            expected_dates[1]=datetime(2026,10,2).date()
        elif scenario == 'complete_zero':
            when=new_capture; incoming=capture(parent,when,zero=True)
            expected=incoming; expected_capture=when; expected_dates=[None,None]
        if enabled:
            row.update(financial_history_version=1 if incoming is not None else None,
                financial_order_updated_at=parent,financial_captured_at=when,financial_history=incoming,
                financial_first_event_date=None,financial_last_event_date=None)
            validate_financial_history(row)
        publish(conn,brand,SHOP,[row],[],{'new':{'test':True}},{'batches':1},new_capture,financial_enabled=enabled)
        names=','.join(n for n,_ in FINANCIAL_COLUMNS)
        cur.execute('SELECT '+names+' FROM serving.shopify_orders WHERE brand_id=%s AND shop_domain=%s AND order_id=%s',
            (brand,SHOP,order_id))
        if list(cur.fetchone()) != [1,expected_parent,expected_capture,expected,*expected_dates]:
            raise ValueError('Financial history/provenance/date preservation readback failed')
        if any(synthetic_state(other.cursor(),brand).values()):
            raise ValueError('Financial publication committed unexpectedly')
        other.rollback()
        expect_division_error(lambda:cur.execute('SELECT 1/0'))
        cur.execute('ROLLBACK TO SAVEPOINT before_financial_refresh')
        if synthetic_state(cur,brand) != baseline:
            raise ValueError('Financial SQL failure did not restore prior state')
        conn.rollback()
        if any(synthetic_state(cur,brand).values()):
            raise ValueError('Synthetic financial rows/checkpoint survived rollback')
        conn.rollback()
        passed.append('financial_'+scenario+'_and_atomic_rollback')
    return passed


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--allow-production',action='store_true')
    scope = parser.add_mutually_exclusive_group()
    scope.add_argument('--financial-only',action='store_true',help='Test existing financial columns, ledger preservation and rollback only')
    scope.add_argument('--fulfillment-only',action='store_true',help='Test embedded history replacements only')
    scope.add_argument('--source-metadata-only',action='store_true',help='Require source metadata migration; test source replacement and rollback only')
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
        if args.financial_only:
            passed.extend(financial_tests(conn,other))
            print(json.dumps({'passed':passed,'persisted_synthetic_rows':0,'athena_queries':0}))
            return
        if args.source_metadata_only:
            passed.extend(source_metadata_tests(conn, other))
            print(json.dumps({'passed':passed,'persisted_synthetic_rows':0,'athena_queries':0}))
            return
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
            order=order_fixture('new',datetime(2026, 10, 1, tzinfo=timezone.utc))
            order.update(current_total=Decimal('19.9901'))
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
        passed.extend(source_metadata_tests(conn, other))
        print(json.dumps({'passed':passed,'persisted_synthetic_rows':0,'athena_queries':0}))
    finally:
        conn.rollback();other.rollback();conn.close();other.close()


if __name__=='__main__':main()
