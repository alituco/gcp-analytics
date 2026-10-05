"""Operator-only bulk bronze load using the existing writer lock and transforms.

Stages bounded normalized JSON under bronze _control, then uses one inventory
query and nine Athena statements for all new batches. Publication occurs only after full-field SQL
reconciliation. No changes to Lambda, IAM, schedules, or the raw checkpoint.
On failure, retain control/audit state; never reset a lock or delete data.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import re

from athena_runtime import AthenaQueries, WORKGROUP
from schema import DATABASE, SCHEMAS, schema_for, KEYS, ORDERS, ITEMS, BATCHES
from fulfillments import has_history, attach_fulfillments, VERSION as FULFILLMENT_VERSION
from transform import convert, timestamp, SHOP
from worker import (ACCOUNT, REGION, BUCKET, RAW, CONTROL, VERSION, Storage,
                    WriterLock, source, source_mode, pending_keys, validate_tables, current_snapshot)


def stage_select(table, stage):
    return 'SELECT ' + ', '.join(
        f'CAST({name} AS {"varchar" if kind == "string" else kind}) AS {name}'
        for name, kind in schema_for(table)) + f' FROM {DATABASE}.{stage}'


def bulk_merge(table, stage):
    cols = [name for name, _ in schema_for(table)]
    on = ' AND '.join(f't.{k}=s.{k}' for k in KEYS[table])
    return (f'MERGE INTO {DATABASE}.{table} t USING ({stage_select(table, stage)}) s ON {on} '
            f'WHEN NOT MATCHED THEN INSERT ({", ".join(cols)}) VALUES ({", ".join("s." + c for c in cols)})')


def reconcile_sql(table, stage):
    cols = ', '.join('t.' + name for name, _ in schema_for(table))
    on = ' AND '.join(f't.{k}=s.{k}' for k in KEYS[table])
    expected = stage_select(table, stage)
    return (f'WITH expected AS ({expected}), actual AS '
            f'(SELECT {cols} FROM {DATABASE}.{table} t JOIN expected s ON {on}), '
            'extra AS (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected), '
            'missing AS (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual) '
            'SELECT (SELECT count(*) FROM extra), (SELECT count(*) FROM missing), '
            '(SELECT count(*) FROM actual), (SELECT count(*) FROM expected)')



def require_legacy_manifest(manifest):
    # The fulfillment rollout is restricted to existing tables. This older
    # loader creates external staging tables, so enriched batches use worker.py.
    from financial_snapshots import has_history as has_financials
    if has_history(manifest) or has_financials(manifest):
        raise ValueError('History batches require the existing-table worker path; bulk staging tables are not allowed')


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply', action='store_true', required=True)
    p.add_argument('--run-id', action='append', required=True)
    p.add_argument('--include-incremental', action='store_true')
    p.add_argument('--audit-dir', type=Path, required=True)
    args = p.parse_args()
    if any(not re.fullmatch('[a-f0-9]{32}', x) for x in args.run_id):
        p.error('Invalid source run ID')
    import boto3
    from botocore.config import Config
    options = Config(connect_timeout=5, read_timeout=30, retries={'total_max_attempts': 2})
    s3, glue, athena, sts = [boto3.client(n, region_name=REGION, config=options)
                            for n in ('s3', 'glue', 'athena', 'sts')]
    if sts.get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Wrong account')
    if s3.get_bucket_location(Bucket=BUCKET)['LocationConstraint'] != REGION:
        raise ValueError('Wrong region')
    wg = athena.get_work_group(WorkGroup=WORKGROUP)['WorkGroup']['Configuration']
    if wg['EngineVersion']['EffectiveEngineVersion'] != 'Athena engine version 3' or not wg.get('ManagedQueryResultsConfiguration', {}).get('Enabled'):
        raise ValueError('Expected Athena engine 3 with managed results')
    validate_tables(glue)
    storage = Storage(s3)
    keys = []
    for rid in args.run_id:
        root = json.loads(storage.read(RAW + '_backfills/' + rid + '/manifest.json')[0])
        if root['runId'] != rid or root['status'] != 'complete' or not root['verified'] or root['shop'] != SHOP:
            raise ValueError('Unverified source')
        for batch in root['batches']:
            key = batch['completionKey']
            if not key.startswith(RAW + '_backfills/' + rid + '/completed/'):
                raise ValueError('Wrong source prefix')
            keys.append(key)
    if args.include_incremental:
        keys.extend(pending_keys(s3))
    keys = list(dict.fromkeys(keys))
    args.audit_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    checkpoint = storage.read(RAW + '_control/fetch-state.json')[0]
    lock = WriterLock(storage)
    class Context:
        def get_remaining_time_in_millis(self): return 600_000
    journal = []
    def record(value):
        lock.journal(value)
        if value.get('state'):
            journal.append({k:v for k,v in value.items() if k != 'sql'})
            (args.audit_dir / 'queries.json').write_text(json.dumps(journal, indent=2))
    queries = AthenaQueries(athena, Context(), record)
    bulk_id = lock.value['owner']
    now = timestamp(datetime.now(timezone.utc).replace(microsecond=0).isoformat())
    try:
        existing = queries.run('existing_publications',
            f'SELECT source_manifest_key, source_manifest_hash, order_count, line_item_count '
            f'FROM {DATABASE}.{BATCHES}', True)
        published = {row[0]:row[1:] for row in existing}
        if len(published) != len(existing): raise ValueError('Duplicate existing publications')
        def prepare(key):
            state_key = CONTROL + 'batches/' + hashlib.sha256(key.encode()).hexdigest() + '.json'
            state, etag = storage.optional(state_key)
            if state and state.get('status') == 'published': return None
            if state:
                raise ValueError('Existing incomplete batch: resume with the normal worker first')
            manifest, digest, envelopes, basis = source(storage, key)
            require_legacy_manifest(manifest)
            if key in published:
                if published[key] != [digest, str(manifest['orderCount']), str(manifest['lineItemCount'])]:
                    raise ValueError('Existing publication conflicts with raw source')
                return None
            orders, items = convert(manifest, key, envelopes, now)
            attach_fulfillments(manifest, key, envelopes, orders, items)
            state = dict(manifestHash=digest, manifestKey=key, status='processing', steps={},
                         ingestedAt=now, version=FULFILLMENT_VERSION if has_history(manifest) else VERSION, bulkLoadId=bulk_id)
            return dict(key=key, state_key=state_key, state=state, manifest=manifest,
                        basis=basis, orders=orders, items=items)
        with ThreadPoolExecutor(max_workers=8) as pool:
            batches = [b for b in pool.map(prepare, keys) if b is not None]
        if not batches:
            print(json.dumps({'status':'already_published'}), flush=True)
            return
        rows = {ORDERS: [r for b in batches for r in b['orders']],
                ITEMS: [r for b in batches for r in b['items']]}
        if len(rows[ORDERS]) > 50_000 or len(rows[ITEMS]) > 150_000:
            raise ValueError('Bulk load exceeds reviewed bounds')
        for table, values in rows.items():
            identities = [tuple(row[k] for k in KEYS[table]) for row in values]
            if len(identities) != len(set(identities)): raise ValueError('Duplicate input identities')
        print(json.dumps(dict(stage='source_verified', batches=len(batches),
                              orders=len(rows[ORDERS]), items=len(rows[ITEMS]))), flush=True)
        (args.audit_dir / 'plan.json').write_text(json.dumps(dict(bulkId=bulk_id,
            manifests=[b['key'] for b in batches], ingestedAt=now), indent=2))
        for b in batches:
            b['etag'] = storage.put(b['state_key'], b['state'])
        def load(table, values):
            suffix = {ORDERS:'orders', ITEMS:'items', BATCHES:'batches'}[table]
            stage = 'shopify_api_bulk_' + bulk_id + '_' + suffix
            prefix = CONTROL + 'bulk/' + bulk_id + '/' + suffix + '/'
            # Strings in the staging schema are explicitly cast in SQL. Preserve nulls.
            body = gzip.compress(('\n'.join(json.dumps({k: None if v is None else
                str(v).lower() if isinstance(v,bool) else str(v) for k,v in r.items()})
                for r in values) + '\n').encode(), mtime=0)
            s3.put_object(Bucket=BUCKET, Key=prefix + 'rows.json.gz', Body=body,
                          ContentType='application/gzip', ServerSideEncryption='AES256', IfNoneMatch='*')
            cols = ', '.join(name + ' string' for name,_ in schema_for(table))
            queries.run('stage_' + suffix, f'CREATE EXTERNAL TABLE {DATABASE}.{stage} ({cols}) '
                "ROW FORMAT SERDE 'org.openx.data.jsonserde.JsonSerDe' STORED AS TEXTFILE "
                f"LOCATION 's3://{BUCKET}/{prefix}'")
            if values:
                queries.run('merge_' + suffix, bulk_merge(table, stage))
            counts = queries.run('reconcile_' + suffix, reconcile_sql(table, stage), True)
            if counts != [['0','0',str(len(values)),str(len(values))]]:
                raise ValueError('Full-field bulk reconciliation failed: ' + table)
            print(json.dumps(dict(stage='verified_'+suffix, rows=len(values))), flush=True)
        for table, values in rows.items(): load(table, values)
        snapshots = {t:current_snapshot(storage, glue, t) for t in (ORDERS, ITEMS)}
        publications = []
        for b in batches:
            m = b['manifest']
            pub = dict(brand_id='dunn_brothers', shop_domain=SHOP, source_system='shopify_api',
                source_batch_id=m['runId'], source_manifest_key=b['key'], source_manifest_hash=b['state']['manifestHash'],
                source_mode=source_mode(m, b['basis']),
                source_window_start=timestamp(m['windowStart']), source_window_end=timestamp(m['windowEnd']),
                source_date_basis=b['basis'], order_count=m['orderCount'], line_item_count=m['lineItemCount'],
                orders_iceberg_snapshot_id=snapshots[ORDERS], items_iceberg_snapshot_id=snapshots[ITEMS],
                published_at=now, transform_version=b['state']['version'])
            b['state']['publication'] = pub
            b['etag'] = storage.put(b['state_key'], b['state'], b['etag'])
            publications.append(pub)
        load(BATCHES, publications)
        for b in batches:
            b['state']['status'] = 'published'
            storage.put(b['state_key'], b['state'], b['etag'])
        summary = dict(status='complete', bulkId=bulk_id, publishedBatches=len(batches),
            orders=len(rows[ORDERS]), items=len(rows[ITEMS]),
            fulfilledOrderCaptures=sum(row.get('fulfillment_history_version') == 1 for row in rows[ORDERS]), scannedBytes=queries.scanned_bytes,
            queries=len(journal), rawCheckpointUnchanged=checkpoint==storage.read(RAW+'_control/fetch-state.json')[0])
        (args.audit_dir/'summary.json').write_text(json.dumps(summary, indent=2))
        print(json.dumps(summary), flush=True)
    finally:
        if not queries.uncertain: lock.release()


if __name__ == '__main__': main()
