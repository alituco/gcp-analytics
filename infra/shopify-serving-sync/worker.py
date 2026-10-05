"""Shopify serving sync. Default event is a non-querying preflight."""
import json
import os
from datetime import datetime, timezone
from uuid import uuid4
import database
from model import ORDERS, ITEMS, order_schema, decode, validate, validate_fulfillment_history, validate_financial_history
from queries import Queries
from source import pin, verify_views, inventory_sql, inventory, pending_batches, extract_sql, financial_publications_sql, financial_publications

ACCOUNT, REGION = '377790490017', 'us-west-1'


def extract(queries, versions, brand, shop, selected, fulfillment_enabled=False, financial_enabled=False):
    orders,items,controls = [],[],set()
    for row in queries.run(extract_sql(versions,brand,shop,selected,fulfillment_enabled=fulfillment_enabled,financial_enabled=financial_enabled)):
        if row['kind']=='order': orders.append(decode(json.loads(row['payload']),order_schema(fulfillment_enabled,financial_enabled)))
        elif row['kind']=='item': items.append(decode(json.loads(row['payload']),ITEMS))
        elif row['kind']=='control':
            control = json.loads(row['payload'])
            if control['entity'] in controls or int(control['expected']) != int(control['actual']):
                raise ValueError('Published source count mismatch')
            controls.add(control['entity'])
        else: raise ValueError('Unexpected record kind')
    expected_controls = ({'orders','items'}
                         | ({'fulfillment_captures'} if fulfillment_enabled else set())
                         | ({'financial_captures'} if financial_enabled else set()))
    if controls != expected_controls:
        raise ValueError('Missing source count controls')
    validate(orders,items,brand,shop)
    if fulfillment_enabled:
        for order in orders:
            validate_fulfillment_history(order)
    if financial_enabled:
        for order in orders:
            validate_financial_history(order)
    return orders,items


def unchanged_sources(old_versions, versions, fulfillment_enabled, financial_enabled=False):
    return (old_versions.get('batches') == versions['batches']
            and (not fulfillment_enabled or old_versions.get('fulfillment_history_version') == 1)
            and (not financial_enabled or old_versions.get('financial_history_version') == 1))


def plan_batches(previous, current, old_versions, fulfillment_enabled, limit=1000, max_fulfillment_orders=2000,
                 financial_enabled=False, max_financial_orders=2000, financial_catchup_scope=None):
    new_pending = set(pending_batches(previous, current))
    catchup = set()
    if fulfillment_enabled and old_versions.get('fulfillment_history_version') != 1:
        # Old workers/gate-off runs consume publications without the new projection.
        # Catch up in resumable chunks using the existing source_versions JSON only.
        caught_up = set(old_versions.get('fulfillment_catchup_batches', []))
        if not caught_up.issubset(current):
            raise ValueError('Fulfillment catchup publication disappeared')
        catchup = set(current) - caught_up
    if financial_enabled and old_versions.get('financial_history_version') != 1:
        caught_up = set(old_versions.get('financial_catchup_batches', []))
        if not caught_up.issubset(current):
            raise ValueError('Financial catchup publication disappeared')
        if financial_catchup_scope is None:
            raise ValueError('Financial catchup publication scope required')
        scope = set(financial_catchup_scope)
        if not scope.issubset(current):
            raise ValueError('Financial catchup publication scope changed')
        catchup |= scope - caught_up
    # Fresh publications must not wait behind gate-enablement replay of old
    # already-served batches. Keep stable ordering within each resumable group.
    pending = sorted(new_pending) + sorted(catchup - new_pending)
    selected = pending[:limit]
    if fulfillment_enabled or financial_enabled:
        order_limit = min(([max_fulfillment_orders] if fulfillment_enabled else [])
                          + ([max_financial_orders] if financial_enabled else []))
        selected, total = [], 0
        for key in pending[:limit]:
            # Inventory counts bound the number of distinct affected orders even
            # when repeated captures of the same order occur in several batches.
            count = int(current[key]['order_count'])
            if count > order_limit:
                kind = 'fulfillment' if fulfillment_enabled else 'financial'
                raise ValueError('One publication exceeds ' + kind + ' order limit; operator review required')
            if total + count > order_limit:
                break
            selected.append(key)
            total += count
    return selected, pending


def checkpoint_versions(versions, old_versions, selected, pending, fulfillment_enabled, financial_enabled=False):
    saved = {**versions, 'batches': versions['batches'] if len(selected) == len(pending) else None}
    if fulfillment_enabled:
        if len(selected) == len(pending):
            saved['fulfillment_history_version'] = 1
        elif old_versions.get('fulfillment_history_version') == 1:
            saved['fulfillment_history_version'] = 1
        else:
            saved['fulfillment_catchup_batches'] = sorted(
                set(old_versions.get('fulfillment_catchup_batches', [])) | set(selected))
    if financial_enabled:
        if len(selected) == len(pending):
            saved['financial_history_version'] = 1
        elif old_versions.get('financial_history_version') == 1:
            saved['financial_history_version'] = 1
        else:
            saved['financial_catchup_batches'] = sorted(
                set(old_versions.get('financial_catchup_batches', [])) | set(selected))
    return saved


def handler(event, context):
    import boto3
    from botocore.config import Config
    event = event or {}
    if set(event) - {'mode'} or event.get('mode','preflight') not in ('preflight','source_test','preview','sync'):
        raise ValueError('Unsupported event; only mode is accepted')
    mode = event.get('mode','preflight')
    arn = getattr(context,'invoked_function_arn','').split(':')
    if len(arn) < 7 or arn[3:5] != [REGION, ACCOUNT]:
        raise ValueError('Unexpected Lambda account or region')
    session = boto3.Session(region_name=REGION)
    cfg = Config(connect_timeout=5,read_timeout=20,retries={'total_max_attempts':2})
    athena, glue, s3 = [session.client(n,config=cfg) for n in ('athena','glue','s3')]
    wg = athena.get_work_group(WorkGroup='ETL_Workgroup')['WorkGroup']
    if wg['State'] != 'ENABLED' or not wg['Configuration'].get('ManagedQueryResultsConfiguration',{}).get('Enabled'):
        raise ValueError('Enabled managed-results workgroup required')
    verify_views(glue)
    fulfillment_enabled = os.environ.get('FULFILLMENT_HISTORY_ENABLED') == 'true'
    financial_enabled = os.environ.get('FINANCIAL_HISTORY_ENABLED') == 'true'
    versions = pin(glue,s3,fulfillment_enabled=fulfillment_enabled,financial_enabled=financial_enabled)
    if mode == 'preflight':
        # No Athena queries, DB writes, or customer data returned.
        return {'status':'ready' if os.environ.get('DATABASE_URL') else 'database_not_configured',
                'source_versions':versions,'athena_queries':0,
                'sync_enabled':os.environ.get('SYNC_ENABLED')=='true',
                'fulfillment_history_enabled':fulfillment_enabled,
                'financial_history_enabled':financial_enabled}
    brand = os.environ.get('SHOPIFY_BRAND','dunn_brothers')
    shop = os.environ.get('SHOPIFY_SHOP','dunn-brothers-coffee.myshopify.com')
    if mode == 'source_test':
        # Explicit manual diagnostic: two SELECTs, exactly one published batch,
        # no Neon connection and no customer records in the response/logs.
        queries = Queries(athena,context,lambda entry: print(json.dumps(entry)))
        current = inventory(queries.run(inventory_sql(versions,brand,shop),max_rows=10000))
        if not current: raise ValueError('Empty publication inventory')
        selected = [max(current,key=lambda key:(current[key]['published_at'],key))]
        orders,items = extract(queries,versions,brand,shop,selected,fulfillment_enabled=fulfillment_enabled,financial_enabled=financial_enabled)
        return {'status':'source_validated','batches':1,'orders':len(orders),'items':len(items),
                'orders_with_fulfillment_history':sum(o.get('fulfillment_history_version') == 1 for o in orders),
                'orders_with_financial_history':sum(o.get('financial_history_version') == 1 for o in orders),
                'athena_queries':len(queries.executions),'query_ids':queries.executions,
                'scanned_bytes':queries.scanned,'source_versions':versions,'database_writes':0}
    if os.environ.get('SYNC_ENABLED') != 'true':
        raise ValueError('SyncDisabled')
    conn = database.connect(os.environ['DATABASE_URL'])
    log_conn = None
    run = None
    queries = None
    try:
        previous, old_versions = database.lock_and_state(conn,brand,shop)
        log_conn = database.connect(os.environ['DATABASE_URL'])
        run = database.RunLog(log_conn,str(uuid4()),brand,shop,mode)
        queries = Queries(athena,context,run.journal)
        if unchanged_sources(old_versions,versions,fulfillment_enabled,financial_enabled):
            cur = conn.cursor()
            cur.execute('SELECT latest_source_publication_at FROM public.shopify_sync_state WHERE brand_id=%s AND shop_domain=%s', (brand,shop))
            latest = cur.fetchone()[0]
            age = (datetime.now(timezone.utc)-latest).total_seconds()/3600 if latest else None
            run.finish('noop',versions=versions,conn=conn)
            conn.commit()
            result = {'status':'noop','run_id':run.run_id,'athena_queries':0,'scanned_bytes':0,
                      'source_age_hours':round(age,1) if age is not None else None,
                      'source_stale':age is None or age>36}
            print(json.dumps(result))
            return result
        current = inventory(queries.run(inventory_sql(versions,brand,shop),max_rows=10000))
        if not current:
            raise ValueError('Empty publication inventory')
        financial_scope = None
        if financial_enabled and old_versions.get('financial_history_version') != 1:
            financial_scope = financial_publications(queries.run(
                financial_publications_sql(versions,brand,shop),max_rows=10000),current)
        selected,pending = plan_batches(previous,current,old_versions,fulfillment_enabled,
            financial_enabled=financial_enabled,financial_catchup_scope=financial_scope)
        publication_at = max(x['published_at'] for x in current.values())
        latest = datetime.fromisoformat(publication_at).replace(tzinfo=timezone.utc)
        source_age_hours = (datetime.now(timezone.utc)-latest).total_seconds()/3600
        orders,items = [],[]
        if selected:
            orders,items = extract(queries,versions,brand,shop,selected,fulfillment_enabled=fulfillment_enabled,financial_enabled=financial_enabled)
            # Empty source batches can legitimately contain no orders.
        status = 'preview' if mode=='preview' else ('succeeded' if selected else 'noop')
        completed = {**previous,**{key:current[key] for key in selected}}
        if mode=='sync':
            # Only fast-path future invocations when every publication is consumed.
            saved_versions = checkpoint_versions(versions,old_versions,selected,pending,fulfillment_enabled,financial_enabled)
            database.publish(conn,brand,shop,orders,items,completed,saved_versions,latest,
                             progress=lambda stage:run.journal({'database_stage':stage}),
                             fulfillment_enabled=fulfillment_enabled,financial_enabled=financial_enabled)
            run.finish(status,len(orders),len(items),len(selected),queries.scanned,versions,conn=conn)
            conn.commit()
        else:
            run.finish(status,len(orders),len(items),len(selected),queries.scanned,versions,conn=conn)
            conn.commit()  # Only the run row is updated; no serving data/checkpoint mutation.
        result = {'status':status,'run_id':run.run_id,'orders':len(orders),'items':len(items),
                  'batches':len(selected),'remaining_batches':len(pending)-len(selected),
                  'fulfillment_history_enabled':fulfillment_enabled,
                  'financial_history_enabled':financial_enabled,
                  'orders_with_fulfillment_history':sum(o.get('fulfillment_history_version') == 1 for o in orders),
                  'orders_with_financial_history':sum(o.get('financial_history_version') == 1 for o in orders),
                  'athena_queries':len(queries.executions),'scanned_bytes':queries.scanned,
                  'source_age_hours':round(source_age_hours,1),'source_stale':source_age_hours>36}
        print(json.dumps(result))
        return result
    except Exception as exc:
        try:
            conn.rollback()
        except Exception:
            try: conn.close()
            except Exception: pass
        code = type(exc).__name__
        if exc.args and isinstance(exc.args[0],dict):
            code += ':' + str(exc.args[0].get('C','unknown'))
        if run:
            run.finish('failed',scanned=queries.scanned if queries else 0,
                       versions=versions,error=code)
        # Do not log exception text: drivers may include connection or source data.
        print(json.dumps({'status':'failed','error_type':type(exc).__name__,
                          'run_id':run.run_id if run else None}))
        raise RuntimeError('Serving sync failed; inspect run/query IDs') from None
    finally:
        try: conn.close()
        except Exception: pass
        if log_conn:
            try: log_conn.close()
            except Exception: pass
