"""Atomic serving replacement with transaction-scoped locking."""
import json
import ssl
from urllib.parse import urlsplit, unquote
from model import ORDERS, ITEMS, order_schema


def connect(url):
    import pg8000.dbapi
    p = urlsplit(url)
    if p.scheme not in ('postgres', 'postgresql') or not p.hostname or not p.path.strip('/'):
        raise ValueError('Invalid database configuration')
    # Do not honor an insecure sslmode from a connection URL.
    conn = pg8000.dbapi.connect(user=unquote(p.username or ''),
        password=unquote(p.password or ''), host=p.hostname, port=p.port or 5432,
        database=unquote(p.path.lstrip('/')), ssl_context=ssl.create_default_context(), timeout=75)
    return conn


def encode(value):
    return json.dumps(value, default=str, allow_nan=False)


def lock_and_state(conn, brand, shop):
    cur = conn.cursor()
    # Let PostgreSQL report/cancel before the socket timeout makes the
    # connection unreadable. An AWS/Neon cross-region bootstrap can be slow.
    cur.execute("SET LOCAL statement_timeout='60s'")
    cur.execute("SET LOCAL idle_in_transaction_session_timeout='10min'")
    cur.execute("SELECT pg_try_advisory_xact_lock(hashtextextended(%s,0))",
                ('shopify-serving:' + brand + ':' + shop,))
    if not cur.fetchone()[0]:
        raise RuntimeError('SyncAlreadyRunning')
    cur.execute('SELECT processed_batches,source_versions FROM public.shopify_sync_state WHERE brand_id=%s AND shop_domain=%s', (brand, shop))
    row = cur.fetchone()
    return (row[0], row[1]) if row else ({}, {})


def stage(cur, name, target, schema, rows):
    columns = ','.join(n for n, _ in schema)
    cur.execute(f'CREATE TEMP TABLE {name} (LIKE {target} INCLUDING DEFAULTS) ON COMMIT DROP')
    for offset in range(0, len(rows), 500):
        cur.execute(f'INSERT INTO {name} ({columns}) SELECT {columns} FROM jsonb_populate_recordset(NULL::{target}, %s::jsonb)',
                    (encode(rows[offset:offset+500]),))


def publish(conn, brand, shop, orders, items, processed, versions, publication_at, progress=None,
            fulfillment_enabled=False, financial_enabled=False):
    progress = progress or (lambda stage: None)
    cur = conn.cursor()
    schema = order_schema(fulfillment_enabled, financial_enabled)
    progress('stage_orders')
    stage(cur, 'shopify_order_stage', 'serving.shopify_orders', schema, orders)
    progress('stage_items')
    stage(cur, 'shopify_item_stage', 'serving.shopify_order_items', ITEMS, items)
    # Temporary tables have no autovacuum statistics. Explicit keys/statistics
    # prevent poor full-bootstrap join plans; also enforce stage uniqueness.
    cur.execute('ALTER TABLE shopify_order_stage ADD PRIMARY KEY (brand_id,shop_domain,order_id)')
    cur.execute('ALTER TABLE shopify_item_stage ADD PRIMARY KEY (brand_id,shop_domain,order_id,line_item_id)')
    cur.execute('ANALYZE shopify_order_stage')
    cur.execute('ANALYZE shopify_item_stage')
    if fulfillment_enabled:
        # Preserve complete history if an old/null source arrives during rollback
        # or from a legacy capture; replace complete zero/updated captures fully.
        cur.execute('''UPDATE shopify_order_stage s SET
          fulfillment_history_version=t.fulfillment_history_version,
          fulfillment_captured_at=t.fulfillment_captured_at,fulfillment_history=t.fulfillment_history
          FROM serving.shopify_orders t WHERE s.brand_id=t.brand_id AND s.shop_domain=t.shop_domain
            AND s.order_id=t.order_id AND t.fulfillment_history_version=1
            AND (s.fulfillment_history_version IS NULL OR s.fulfillment_captured_at < t.fulfillment_captured_at)''')
    if financial_enabled:
        # Finance is a whole parent-version ledger. A delayed older-parent
        # capture must not displace a newer complete ledger, even if fetched
        # later. Legacy updates leave provenance intact so readers see staleness.
        cur.execute('''UPDATE shopify_order_stage s SET
          financial_history_version=t.financial_history_version,
          financial_order_updated_at=t.financial_order_updated_at,
          financial_captured_at=t.financial_captured_at,financial_history=t.financial_history,
          financial_first_event_date=t.financial_first_event_date,
          financial_last_event_date=t.financial_last_event_date
          FROM serving.shopify_orders t WHERE s.brand_id=t.brand_id AND s.shop_domain=t.shop_domain
            AND s.order_id=t.order_id AND t.financial_history_version=1
            AND (s.financial_history_version IS NULL
                 OR s.financial_order_updated_at < t.financial_order_updated_at
                 OR (s.financial_order_updated_at = t.financial_order_updated_at
                     AND s.financial_captured_at < t.financial_captured_at))''')
    progress('replace_items_and_upsert_orders')
    # A single transaction replaces all affected item sets, including zero-item orders.
    cur.execute('''DELETE FROM serving.shopify_order_items i USING shopify_order_stage o
        WHERE i.brand_id=o.brand_id AND i.shop_domain=o.shop_domain AND i.order_id=o.order_id''')
    columns = ','.join(n for n, _ in schema)
    updates = ','.join(f'{n}=EXCLUDED.{n}' for n, _ in schema if n not in ('brand_id', 'shop_domain', 'order_id'))
    cur.execute(f'''INSERT INTO serving.shopify_orders ({columns}) SELECT {columns} FROM shopify_order_stage
        ON CONFLICT (brand_id,shop_domain,order_id) DO UPDATE SET {updates}, synced_at=now()''')
    # Refresh target statistics before FK checks, including the first load.
    # With empty-table statistics PostgreSQL can choose the date index and
    # scan every order for a shop for each item instead of using the PK.
    # The writer has MAINTAIN on this table only. Constraints stay enforced.
    cur.execute('ANALYZE serving.shopify_orders')
    columns = ','.join(n for n, _ in ITEMS)
    cur.execute(f'INSERT INTO serving.shopify_order_items ({columns}) SELECT {columns} FROM shopify_item_stage')
    progress('validate_full_field_readback')
    for target, stage_name, schema in [('serving.shopify_orders','shopify_order_stage',schema),
                                        ('serving.shopify_order_items','shopify_item_stage',ITEMS)]:
        columns = ','.join('t.'+n for n, _ in schema)
        stage_columns = ','.join(n for n, _ in schema)
        actual = f'''SELECT {columns} FROM {target} t JOIN shopify_order_stage o
          ON t.brand_id=o.brand_id AND t.shop_domain=o.shop_domain AND t.order_id=o.order_id'''
        expected = f'SELECT {stage_columns} FROM {stage_name}'
        cur.execute(f'SELECT count(*) FROM (({actual} EXCEPT ALL {expected}) UNION ALL ({expected} EXCEPT ALL {actual})) differences')
        if cur.fetchone()[0]:
            raise ValueError('Serving readback mismatch')
    progress('checkpoint')
    cur.execute('''INSERT INTO public.shopify_sync_state
        (brand_id,shop_domain,processed_batches,source_versions,last_success_at,latest_source_publication_at)
        VALUES (%s,%s,%s::jsonb,%s::jsonb,now(),%s)
        ON CONFLICT (brand_id,shop_domain) DO UPDATE SET
        processed_batches=EXCLUDED.processed_batches, source_versions=EXCLUDED.source_versions,
        last_success_at=now(), latest_source_publication_at=EXCLUDED.latest_source_publication_at''',
        (brand, shop, encode(processed), encode(versions), publication_at))


class RunLog:
    def __init__(self, conn, run_id, brand, shop, mode):
        self.conn, self.run_id = conn, run_id
        conn.autocommit = True
        cur = conn.cursor()
        # Caller already owns the transaction lock, so older running rows are abandoned.
        cur.execute("UPDATE public.shopify_sync_runs SET status='abandoned',finished_at=now() WHERE brand_id=%s AND shop_domain=%s AND status='running'", (brand,shop))
        cur.execute("INSERT INTO public.shopify_sync_runs (id,brand_id,shop_domain,mode,status) VALUES (%s,%s,%s,%s,'running')", (run_id,brand,shop,mode))

    def journal(self, entry):
        self.conn.cursor().execute('UPDATE public.shopify_sync_runs SET query_log=query_log || %s::jsonb WHERE id=%s', (encode([entry]),self.run_id))

    def finish(self, status, orders=0, items=0, batches=0, scanned=0, versions=None, error=None, conn=None):
        (conn or self.conn).cursor().execute('''UPDATE public.shopify_sync_runs SET status=%s,finished_at=now(),
            order_count=%s,item_count=%s,batch_count=%s,scanned_bytes=%s,source_versions=%s::jsonb,error_code=%s WHERE id=%s''',
            (status,orders,items,batches,scanned,encode(versions or {}),error,self.run_id))
