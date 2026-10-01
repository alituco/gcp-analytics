"""One-off creation of verified historical financial-event bronze snapshots.

Source roots must already be complete/verified and their order batches published.
Does not change scheduled ingestion, permissions or existing bronze schemas.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import re
from uuid import uuid4
from athena_runtime import AthenaQueries
from schema import DATABASE, SCHEMAS, KEYS, BATCHES
from bulk_load import stage_select, reconcile_sql
from financial_events import EVENTS, EVENT_SCHEMA, convert_events
from transform import timestamp, SHOP
from worker import ACCOUNT, REGION, BUCKET, RAW, CONTROL, WriterLock, Storage


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply',action='store_true',required=True)
    p.add_argument('--run-id',action='append',required=True)
    p.add_argument('--audit-dir',type=Path,required=True)
    args=p.parse_args()
    if any(not re.fullmatch('[a-f0-9]{32}',s) for s in args.run_id): p.error('Bad source ID')
    import boto3
    s3,glue,athena,sts=[boto3.client(n,region_name=REGION) for n in ('s3','glue','athena','sts')]
    if sts.get_caller_identity()['Account']!=ACCOUNT: raise ValueError('Wrong account')
    try: glue.get_table(DatabaseName=DATABASE,Name=EVENTS)
    except glue.exceptions.EntityNotFoundException: pass
    else: raise ValueError('Refuse overwriting existing event table')
    args.audit_dir.mkdir(parents=True,exist_ok=True,mode=0o700)
    store=Storage(s3); lock=WriterLock(store)
    class Context:
        def get_remaining_time_in_millis(self): return 600_000
    journal=[]
    def record(v):
        lock.journal(v)
        if v.get('state'):
            journal.append(v)
            (args.audit_dir/'queries.json').write_text(json.dumps(journal,indent=2))
    q=AthenaQueries(athena,Context(),record)
    try:
        published=q.run('published_sources',f'SELECT source_manifest_key, source_manifest_hash FROM {DATABASE}.{BATCHES}',True)
        published=dict(published)
        keys=[]
        for rid in args.run_id:
            root=json.loads(store.read(RAW+'_backfills/'+rid+'/manifest.json')[0])
            if root['runId']!=rid or root['status']!='complete' or not root['verified'] or root.get('financialHistoryVersion')!=1 or root['shop']!=SHOP:
                raise ValueError('Invalid financial root')
            keys.extend(b['completionKey'] for b in root['batches'])
        if len(keys)!=len(set(keys)): raise ValueError('Duplicate source batches')
        now=timestamp(datetime.now(timezone.utc).replace(microsecond=0).isoformat())
        def read_batch(key):
            body,_=store.read(key); m=json.loads(body)
            if hashlib.sha256(body).hexdigest()!=published.get(key): raise ValueError('Unpublished/changed source')
            pages=[];total=0
            for obj in m['objects']+m['financialObjects']:
                if not obj['key'].startswith(m['prefix']): raise ValueError('Wrong object scope')
                compressed,_=store.read(obj['key'])
                if len(compressed)!=obj['bytes'] or hashlib.sha256(compressed).hexdigest()!=obj['sha256']:
                    raise ValueError('Raw integrity mismatch')
                raw=gzip.decompress(compressed);total+=len(raw)
                if total>50_000_000: raise ValueError('Batch too large')
                pages.append((obj['key'],json.loads(raw)))
            return convert_events(m,key,pages,now)
        rows=[]
        with ThreadPoolExecutor(max_workers=8) as pool:
            for batch in pool.map(read_batch,keys): rows.extend(batch)
        if len(rows)>150_000: raise ValueError('Historical event row cap exceeded')
        SCHEMAS[EVENTS]=EVENT_SCHEMA
        KEYS[EVENTS]=['shop_domain','order_snapshot_id','agreement_id','sale_id']
        identities=[tuple(r[k] for k in KEYS[EVENTS]) for r in rows]
        if len(identities)!=len(set(identities)): raise ValueError('Duplicate event snapshots')
        run=uuid4().hex; prefix=CONTROL+'bulk/'+run+'/financial_events/'
        stage='shopify_api_bulk_'+run+'_events'
        data=gzip.compress(('\n'.join(json.dumps({k:None if v is None else str(v) for k,v in r.items()}) for r in rows)+'\n').encode(),mtime=0)
        s3.put_object(Bucket=BUCKET,Key=prefix+'rows.json.gz',Body=data,ServerSideEncryption='AES256',IfNoneMatch='*')
        print(json.dumps(dict(stage='financial_source_verified',events=len(rows),orders=len({r['order_id'] for r in rows}))),flush=True)
        cols=', '.join(n+' string' for n,_ in EVENT_SCHEMA)
        q.run('stage_events',f'CREATE EXTERNAL TABLE {DATABASE}.{stage} ({cols}) '
            "ROW FORMAT SERDE 'org.openx.data.jsonserde.JsonSerDe' STORED AS TEXTFILE "
            f"LOCATION 's3://{BUCKET}/{prefix}'")
        location=f's3://{BUCKET}/bronze/shopify/api/sales_event_snapshots_v1/'
        q.run('create_events',f'CREATE TABLE {DATABASE}.{EVENTS} WITH ('
              "table_type='ICEBERG', is_external=false, format='PARQUET', write_compression='SNAPPY', "
              f"location='{location}', partitioning=ARRAY['brand_id','month(happened_at)']) AS {stage_select(EVENTS,stage)}")
        check=q.run('verify_events',reconcile_sql(EVENTS,stage),True)
        if check!=[['0','0',str(len(rows)),str(len(rows))]]: raise ValueError('Event reconciliation failed')
        summary=dict(status='verified',rows=len(rows),orders=len({r['order_id'] for r in rows}),
                     sourceBatches=len(keys),scannedBytes=q.scanned_bytes,table=DATABASE+'.'+EVENTS)
        (args.audit_dir/'summary.json').write_text(json.dumps(summary,indent=2))
        print(json.dumps(summary),flush=True)
    finally:
        if not q.uncertain:lock.release()


if __name__=='__main__':main()
