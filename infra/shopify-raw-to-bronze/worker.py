"""Shopify bronze Lambda: scoped raw reads, bounded Athena MERGEs, publish last."""

from datetime import datetime, timezone
import gzip
import hashlib
import io
import json
import re
from uuid import uuid4

from athena_runtime import AthenaQueries, WORKGROUP
from schema import DATABASE, SCHEMAS, TABLE_SCHEMAS, schema_for, LOCATIONS, ORDERS, ITEMS, BATCHES, batch_filter, merge_sql, quoted
from transform import SHOP, convert, normalized, timestamp
from fulfillments import enabled as fulfillment_enabled, has_history, attach_fulfillments, VERSION as FULFILLMENT_VERSION
from financial_snapshots import (enabled as financial_enabled, has_history as has_financials,
    attach_financials, convert_histories, VERSION as FINANCIAL_VERSION, COMBINED_VERSION)

ACCOUNT = '377790490017'
REGION = 'us-west-1'
BUCKET = 'gcp-lake-dev'
RAW = 'raw/landing/shopify/dbac/'
CONTROL = 'bronze/shopify/api/_control/'
LOCK = CONTROL + 'writer.json'
VERSION = 'shopify-api-bronze-athena-v2-channels'
MANIFEST = re.compile(re.escape(RAW) + r'(?:_control/completed/|_backfills/[a-f0-9]{32}/completed/)[a-f0-9]{32}\.json')


def missing(error):
    return getattr(error, 'response', {}).get('Error', {}).get('Code') in {'NoSuchKey', '404'}


class Storage:
    def __init__(self, client):
        self.client = client

    def read(self, key, limit=10_000_000):
        response = self.client.get_object(Bucket=BUCKET, Key=key)
        with response['Body'] as stream:
            body = stream.read(limit + 1)
        if len(body) > limit:
            raise ValueError('Source object exceeds size bound')
        return body, response['ETag']

    def optional(self, key):
        try:
            body, etag = self.read(key)
            return json.loads(body), etag
        except Exception as error:
            if missing(error):
                return None, None
            raise

    def put(self, key, value, etag=None):
        args = dict(Bucket=BUCKET, Key=key, Body=json.dumps(value, sort_keys=True).encode(),
                    ContentType='application/json', ServerSideEncryption='AES256')
        args.update({'IfMatch': etag} if etag else {'IfNoneMatch': '*'})
        return self.client.put_object(**args)['ETag']


class WriterLock:
    """No automatic expiry: an abandoned Athena query must be resolved first."""
    def __init__(self, storage):
        self.storage = storage
        previous, etag = storage.optional(LOCK)
        if previous and previous.get('status') != 'idle':
            raise RuntimeError('Bronze writer busy or requires recovery; inspect _control/writer.json')
        self.value = dict(status='held', owner=uuid4().hex,
                          acquiredAt=datetime.now(timezone.utc).isoformat(), query=None)
        self.etag = storage.put(LOCK, self.value, etag)

    def journal(self, query):
        self.value['query'] = query
        self.etag = self.storage.put(LOCK, self.value, self.etag)

    def release(self):
        self.value['status'] = 'idle'
        self.etag = self.storage.put(LOCK, self.value, self.etag)


def validate_tables(glue, include_fulfillments=None, include_financials=None):
    if include_fulfillments is None:
        include_fulfillments = fulfillment_enabled()
    if include_financials is None:
        include_financials = financial_enabled()
    for name, schema in SCHEMAS.items():
        allowed_schemas = [schema_for(name, f, a)
            for f in ([True] if include_fulfillments else [False, True])
            for a in ([True] if include_financials else [False, True])]
        table = glue.get_table(DatabaseName=DATABASE, Name=name)['Table']
        if (table.get('Parameters', {}).get('table_type') != 'ICEBERG'
                or table['StorageDescriptor']['Location'].rstrip('/') != LOCATIONS[name].rstrip('/')
                or [(c['Name'], c['Type']) for c in table['StorageDescriptor']['Columns']] not in allowed_schemas):
            raise ValueError('Incompatible existing table: ' + name)


def source(storage, key):
    if not MANIFEST.fullmatch(key):
        raise ValueError('Expected a completed incremental or daily backfill manifest key')
    raw, _ = storage.read(key)
    manifest = json.loads(raw)
    prefix = RAW if '/_control/' in key else key.split('completed/')[0]
    expected_key = prefix + ('_control/completed/' if prefix == RAW else 'completed/') + manifest['runId'] + '.json'
    if (manifest['status'] != 'complete' or manifest['shop'] != SHOP or manifest['prefix'] != prefix
            or key != expected_key or manifest['contractVersion'] != 1
            or not 0 <= manifest['orderCount'] <= 1000 or not 0 <= manifest['lineItemCount'] <= 5000
            or not 1 <= len(manifest['objects']) <= 100):
        raise ValueError('Manifest identity or batch limits invalid')
    basis = manifest.get('dateBasis', 'updatedAt')
    enriched, financial = has_history(manifest), has_financials(manifest)
    selected_refresh = (prefix == RAW and (enriched or financial) and manifest.get('coverageScope') == 'selected_orders'
                        and isinstance(manifest.get('selectionFilter'), str) and bool(manifest['selectionFilter']))
    if basis != ('updatedAt' if prefix == RAW else 'createdAt') and not (selected_refresh and basis == 'createdAt'):
        raise ValueError('Unexpected source date basis')
    if enriched and not fulfillment_enabled():
        raise ValueError('Fulfillment manifest requires FULFILLMENT_HISTORY_ENABLED=true')
    if financial and not financial_enabled():
        raise ValueError('Financial manifest requires FINANCIAL_HISTORY_ENABLED=true')
    envelopes, seen, size = [], set(), 0
    objects = [(obj, 'orders') for obj in manifest['objects']]
    objects += [(obj, 'fulfillments') for obj in manifest.get('fulfillmentObjects', [])]
    objects += [(obj, 'financials') for obj in manifest.get('financialObjects', [])]
    for obj, collection in objects:
        suffix = {'orders': r'-page-\d+\.json\.gz',
                  'fulfillments': r'-fulfillment-page-\d+\.json\.gz',
                  'financials': r'-financial-page-\d+\.json\.gz'}[collection]
        pattern = re.escape(prefix) + r'received_date=\d{4}-\d{2}-\d{2}/' + manifest['runId'] + suffix
        if not re.fullmatch(pattern, obj['key']) or obj['key'] in seen:
            raise ValueError('Duplicate or out-of-scope raw object')
        seen.add(obj['key'])
        body, _ = storage.read(obj['key'])
        if len(body) != obj['bytes'] or hashlib.sha256(body).hexdigest() != obj['sha256']:
            raise ValueError('Raw integrity mismatch')
        with gzip.GzipFile(fileobj=io.BytesIO(body)) as stream:
            unpacked = stream.read(20_000_001)
        size += len(unpacked)
        if len(unpacked) > 20_000_000 or size > 50_000_000:
            raise ValueError('Decompressed batch exceeds limit')
        env = json.loads(unpacked)
        kinds = {'orders': {'orders', 'line_items'}, 'fulfillments': {'fulfillment_history'},
                 'financials': {'financial_agreements', 'financial_sales'}}[collection]
        if env['kind'] not in kinds or env.get('prefix') != prefix or env.get('dateBasis', 'updatedAt') != basis:
            raise ValueError('Invalid envelope contract')
        envelopes.append((obj['key'], env))
    # Financial capture is validated before processing state or paid SQL. This
    # also checks explicit empty histories and rejects dangling continuations.
    orders, _ = convert(manifest, key, envelopes, '2000-01-01 00:00:00.000')
    convert_histories(manifest, key, envelopes, orders)
    return manifest, hashlib.sha256(raw).hexdigest(), envelopes, basis



def source_mode(manifest, basis):
    if manifest.get('coverageScope') == 'selected_orders' and has_financials(manifest):
        return 'financial_refresh'
    if manifest.get('coverageScope') == 'selected_orders' and has_history(manifest):
        return 'fulfillment_refresh'
    return 'incremental' if basis == 'updatedAt' else 'created_at_backfill'


def chunks(table, rows, include_fulfillments=None, include_financials=None):
    """Keep SQL below Athena's request size limit without one query per order."""
    offset = 0
    while offset < len(rows):
        count = min(100, len(rows) - offset)
        while True:
            try:
                sql = merge_sql(table, rows[offset:offset + count], partition_scoped=True,
                    include_fulfillments=include_fulfillments, include_financials=include_financials)
                break
            except ValueError as error:
                if 'SQL size limit' not in str(error) or count == 1:
                    raise
                count //= 2
        yield sql
        offset += count


def verify(queries, table, rows, predicate, include_fulfillments=None, include_financials=None):
    schema = schema_for(table, include_fulfillments, include_financials)
    columns = ', '.join(name for name, _ in schema)
    actual = queries.run('verify_' + table, f'SELECT {columns} FROM {DATABASE}.{table} WHERE {predicate}', True)
    def signature(values):
        return json.dumps([normalized(value, kind) for value, (_, kind) in zip(values, schema)])
    expected = [signature([row[name] for name, _ in schema]) for row in rows]
    if any(len(row) != len(schema) for row in actual) or sorted(map(signature, actual)) != sorted(expected):
        raise ValueError('Full-field reconciliation failed: ' + table)


def current_snapshot(storage, glue, table):
    location = glue.get_table(DatabaseName=DATABASE, Name=table)['Table']['Parameters']['metadata_location']
    if not location.startswith(LOCATIONS[table]):
        raise ValueError('Unexpected metadata location')
    body, _ = storage.read(location.removeprefix(f's3://{BUCKET}/'))
    metadata = json.loads(body)
    if metadata['format-version'] != 2:
        raise ValueError('Iceberg v2 required')
    return metadata.get('current-snapshot-id')


def process_batch(storage, glue, queries, key):
    state_key = CONTROL + 'batches/' + hashlib.sha256(key.encode()).hexdigest() + '.json'
    state, etag = storage.optional(state_key)
    if state and state.get('status') == 'published':
        return 'already_published'  # Immutable source manifest; no Athena query on repeat polls.
    manifest, digest, envelopes, basis = source(storage, key)
    fulfillment, financial = has_history(manifest), has_financials(manifest)
    version = (COMBINED_VERSION if fulfillment and financial else FINANCIAL_VERSION if financial
               else FULFILLMENT_VERSION if fulfillment else VERSION)
    if state is None:
        state = dict(manifestHash=digest, manifestKey=key, status='processing', steps={},
                     ingestedAt=timestamp(datetime.now(timezone.utc).replace(microsecond=0).isoformat()), version=version)
        etag = storage.put(state_key, state)
    if state['manifestHash'] != digest or state['version'] != version:
        raise ValueError('Source or transform changed during processing; review required')
    def save():
        nonlocal etag
        etag = storage.put(state_key, state, etag)
    now = state['ingestedAt']
    predicate = batch_filter(BATCHES, manifest['runId'], SHOP, now)
    if not state.get('publicationChecked'):
        existing = queries.run('existing_publication',
            f'SELECT source_manifest_hash, order_count, line_item_count FROM {DATABASE}.{BATCHES} WHERE {predicate}', True)
        if existing:
            if existing != [[digest, str(manifest['orderCount']), str(manifest['lineItemCount'])]]:
                raise ValueError('Existing publication conflicts with source')
            state['status'] = 'published'
            save()
            return 'already_published'
        state['publicationChecked'] = True
        save()
    orders, items = convert(manifest, key, envelopes, now)
    attach_fulfillments(manifest, key, envelopes, orders, items)
    attach_financials(manifest, key, envelopes, orders)
    def write(table, rows):
        for index, sql in enumerate(chunks(table, rows, include_fulfillments=fulfillment, include_financials=financial)):
            label = f'{table}_{index}'
            fingerprint = hashlib.sha256(sql.encode()).hexdigest()
            previous = state['steps'].get(label)
            if previous:
                if previous != fingerprint:
                    raise ValueError('SQL changed during retry')
                continue
            queries.run(label, sql)
            state['steps'][label] = fingerprint
            save()
    for table, rows in ((ORDERS, orders), (ITEMS, items)):
        write(table, rows)
        verify(queries, table, rows, batch_filter(table, manifest['runId'], SHOP, now),
            include_fulfillments=fulfillment, include_financials=financial)
    if 'publication' not in state:
        state['publication'] = dict(brand_id='dunn_brothers', shop_domain=SHOP, source_system='shopify_api',
            source_batch_id=manifest['runId'], source_manifest_key=key, source_manifest_hash=digest,
            source_mode=source_mode(manifest, basis),
            source_window_start=timestamp(manifest['windowStart']), source_window_end=timestamp(manifest['windowEnd']),
            source_date_basis=basis, order_count=len(orders), line_item_count=len(items),
            orders_iceberg_snapshot_id=current_snapshot(storage, glue, ORDERS),
            items_iceberg_snapshot_id=current_snapshot(storage, glue, ITEMS), published_at=now, transform_version=version)
        save()  # Preserve snapshot IDs/publication time across a partial-publication retry.
    write(BATCHES, [state['publication']])
    verify(queries, BATCHES, [state['publication']], predicate)
    state['status'] = 'published'
    save()
    return 'published'


def pending_keys(s3):
    keys = []
    paginator = s3.get_paginator('list_objects_v2')
    for page in paginator.paginate(Bucket=BUCKET, Prefix=RAW + '_control/completed/'):
        for obj in page.get('Contents', []):
            if MANIFEST.fullmatch(obj['Key']):
                keys.append((obj['LastModified'], obj['Key']))
        if len(keys) > 10_000:
            raise ValueError('Manifest inventory exceeds limit; implement indexed discovery before growing further')
    return [key for _, key in sorted(keys)]


def handler(event, context):
    import boto3
    from botocore.config import Config
    if not isinstance(event, dict) or event.get('mode') not in {'preflight', 'process_pending', 'process_manifest'}:
        raise ValueError('Expected preflight, process_pending or process_manifest mode')
    arn = context.invoked_function_arn.split(':')
    if arn[3:5] != [REGION, ACCOUNT] or arn[6] != 'gcp-shopify-raw-to-bronze':
        raise ValueError('Wrong function/account/region')
    opts = Config(connect_timeout=3, read_timeout=10, retries={'total_max_attempts': 3, 'mode': 'standard'})
    s3, glue, athena = [boto3.client(service, region_name=REGION, config=opts) for service in ('s3', 'glue', 'athena')]
    if s3.get_bucket_location(Bucket=BUCKET).get('LocationConstraint') != REGION:
        raise ValueError('Unexpected bucket region')
    config = athena.get_work_group(WorkGroup=WORKGROUP)['WorkGroup']['Configuration']
    if (config['EngineVersion']['EffectiveEngineVersion'] != 'Athena engine version 3'
            or not config.get('ManagedQueryResultsConfiguration', {}).get('Enabled')):
        raise ValueError('Athena engine 3 with managed results required')
    validate_tables(glue)
    if event['mode'] == 'preflight':
        # Read-only role/runtime validation: no locks, writes or Athena SQL.
        members = s3.meta.service_model.operation_model('PutObject').input_shape.members
        if not {'IfMatch', 'IfNoneMatch'} <= set(members):
            raise ValueError('Runtime boto3 lacks required conditional-write parameters')
        keys = pending_keys(s3)
        details = {}
        if event.get('manifest_key'):
            manifest, _, envelopes, _ = source(Storage(s3), event['manifest_key'])
            orders, items = convert(manifest, event['manifest_key'], envelopes,
                                    timestamp(datetime.now(timezone.utc).replace(microsecond=0).isoformat()))
            attach_fulfillments(manifest, event['manifest_key'], envelopes, orders, items)
            attach_financials(manifest, event['manifest_key'], envelopes, orders)
            details = dict(verifiedOrders=len(orders), verifiedItems=len(items),
                           verifiedFulfillmentHistories=sum(row.get('fulfillment_history_version') == 1 for row in orders),
                           verifiedFinancialHistories=sum(row.get('financial_history_version') == 1 for row in orders))
        return dict(ok=True, mode='preflight', pendingManifestInventory=len(keys),
                    athenaQueriesExecuted=0, **details)
    keys = [event.get('manifest_key', '')] if event['mode'] == 'process_manifest' else pending_keys(s3)
    if any(not MANIFEST.fullmatch(key) for key in keys):
        raise ValueError('Invalid completed manifest key')
    storage = Storage(s3)
    lock = WriterLock(storage)
    queries = AthenaQueries(athena, context, lock.journal)
    processed = 0
    try:
        for key in keys:
            if processed >= 10 or context.get_remaining_time_in_millis() < 60_000:
                break
            if process_batch(storage, glue, queries, key) == 'published':
                processed += 1
        return dict(ok=True, publishedBatches=processed, scannedBytes=queries.scanned_bytes)
    finally:
        if not queries.uncertain:
            lock.release()
        # Unknown submission/active execution: keep lock, requiring operator recovery.
