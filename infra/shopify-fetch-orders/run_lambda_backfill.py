"""Deploy code-only, then synchronously drive and verify isolated Lambda chunks.

No Athena, IAM updates, environment updates, or schedule updates. Requires an
explicit --apply and expected Lambda code hash; run ID makes completed chunks
replayable. Generated audit files and rollback ZIP stay in --audit-dir.
"""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
from datetime import date, timedelta
import gzip
import hashlib
import io
import json
import re
from pathlib import Path
import sys
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'src'))
from historical_backfill import dates
from ingestion import parse_time
from fulfillment_history import COUNTS as FULFILLMENT_COUNTS, verify_envelopes
from datetime import datetime, timezone

ACCOUNT = '377790490017'
REGION = 'us-west-1'
FUNCTION = 'gcp-shopify-fetch-orders'
BUCKET = 'gcp-lake-dev'
PREFIX = 'raw/landing/shopify/dbac/'


def package():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as z:
        for p in sorted((ROOT / 'src').glob('*.py')):
            info = zipfile.ZipInfo(p.name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, p.read_bytes())
    body = buffer.getvalue()
    return body, base64.b64encode(hashlib.sha256(body).digest()).decode()


def chunks(start, end, newest_first=False, chunk_days=7):
    if type(chunk_days) is not int or chunk_days not in (1, 7):
        raise ValueError("chunk_days must be 1 or 7")
    cursor, stop = date.fromisoformat(start), date.fromisoformat(end) + timedelta(days=1)
    windows = []
    while cursor < stop:
        upper = min(cursor + timedelta(days=chunk_days), stop)
        windows.append((cursor.isoformat(), upper.isoformat()))
        cursor = upper
    yield from (reversed(windows) if newest_first else windows)


def verify_manifest(s3, result, orders_seen, fulfillment_observer=None, *, ordinary=False):
    key = result['completionUri'].removeprefix(f's3://{BUCKET}/')
    if ordinary:
        if not re.fullmatch(re.escape(PREFIX) + r'_control/completed/[0-9a-f]{32}\.json', key):
            raise RuntimeError('Unexpected ordinary manifest location')
        raw_prefix = PREFIX + 'received_date='
    else:
        if not key.startswith(PREFIX + '_backfills/' + result['backfillId'] + '/completed/'):
            raise RuntimeError('Unexpected manifest location')
        raw_prefix = PREFIX + '_backfills/' + result['backfillId'] + '/'
    manifest = json.loads(s3.get_object(Bucket=BUCKET, Key=key)['Body'].read())
    if manifest['status'] != 'complete':
        raise RuntimeError('Incomplete manifest')
    financial = manifest.get('financialHistoryVersion') == 1
    fulfillment = manifest.get('fulfillmentHistoryVersion') == 1
    fields = ['runId', 'windowStart', 'windowEnd', 'orderCount', 'lineItemCount']
    if financial: fields += ['agreementCount', 'saleCount']
    if fulfillment: fields += list(FULFILLMENT_COUNTS)
    if result.get('fulfillmentHistoryVersion') != manifest.get('fulfillmentHistoryVersion'):
        raise RuntimeError('Fulfillment version mismatch')
    for field in fields:
        if manifest[field] != result[field]: raise RuntimeError('Manifest/result mismatch: ' + field)
    objects = manifest['objects'] + manifest.get('financialObjects', []) + manifest.get('fulfillmentObjects', [])
    def read(obj):
        if not obj['key'].startswith(raw_prefix):
            raise RuntimeError('Unexpected raw location')
        r = s3.get_object(Bucket=BUCKET, Key=obj['key'])
        raw = r['Body'].read()
        if len(raw) != obj['bytes'] or hashlib.sha256(raw).hexdigest() != obj['sha256'] or r.get('ServerSideEncryption') != 'AES256' or r.get('ContentEncoding') != 'gzip':
            raise RuntimeError('Raw integrity mismatch')
        env = json.loads(gzip.decompress(raw))
        for field in ('runId', 'shop', 'windowStart', 'windowEnd', 'dateBasis'):
            if env.get(field) != manifest.get(field): raise RuntimeError('Raw identity mismatch')
        return env
    with ThreadPoolExecutor(max_workers=6) as pool: pages = list(pool.map(read, objects))
    orders, lines, agreements, sales = {}, set(), set(), set()
    def add_agreement(oid, a, new=True):
        if new:
            if (oid, a['id']) in agreements: raise RuntimeError('Duplicate agreement')
            agreements.add((oid, a['id']))
        elif (oid, a['id']) not in agreements:
            raise RuntimeError('Missing agreement parent')
        for sale in a['sales']['nodes']:
            key = (oid, a['id'], sale['id'])
            if key in sales: raise RuntimeError('Duplicate sale')
            sales.add(key)
    for env in pages:
        data = env['response']['data']
        if env['kind'] == 'orders':
            for o in data['orders']['nodes']:
                oid = o['id']
                if oid in orders or oid in orders_seen: raise RuntimeError('Duplicate order across chunks')
                date_field = 'createdAt' if manifest.get('dateBasis') == 'createdAt' else 'updatedAt'
                if not parse_time(manifest['windowStart']) <= parse_time(o[date_field]) < parse_time(manifest['windowEnd']):
                    raise RuntimeError('Order out of range')
                orders[oid] = o['updatedAt']
                for l in o['lineItems']['nodes']:
                    if (oid, l['id']) in lines: raise RuntimeError('Duplicate line')
                    lines.add((oid, l['id']))
                if financial:
                    for e in o['agreements']['edges']: add_agreement(oid, e['node'])
        elif env['kind'] == 'fulfillment_history':
            continue  # Checked as a complete set below, including zero captures.
        else:
            o = data['order']; oid = o['id']
            if orders.get(oid) != o['updatedAt']: raise RuntimeError('Continuation parent mismatch')
            if env['kind'] == 'line_items':
                for l in o['lineItems']['nodes']:
                    if (oid, l['id']) in lines: raise RuntimeError('Duplicate line')
                    lines.add((oid, l['id']))
            elif env['kind'] == 'financial_agreements':
                if financial:
                    for e in o['agreements']['edges']: add_agreement(oid, e['node'])
            elif env['kind'] == 'financial_sales':
                for a in o['agreements']['nodes']: add_agreement(oid, a, False)
            else: raise RuntimeError('Unexpected raw kind')
    counts = [(len(orders), 'orderCount'), (len(lines), 'lineItemCount')]
    if financial: counts += [(len(agreements), 'agreementCount'), (len(sales), 'saleCount')]
    for actual, field in counts:
        if actual != manifest[field]: raise RuntimeError('Readback count mismatch: ' + field)
    fulfillment_counts = verify_envelopes(manifest, [env for env in pages if env['kind'] == 'fulfillment_history'], orders)
    if fulfillment_observer is not None:
        for env in pages:
            if env['kind'] == 'fulfillment_history':
                fulfillment_observer(env['response']['data']['order'], env['capturedAt'])
    orders_seen.update(orders)
    return dict(completionKey=key, **{k: result[k] for k in ('windowStart', 'windowEnd', 'orderCount',
                'lineItemCount', 'agreementCount', 'saleCount', 'apiRequests', 'queryCost') if k in result},
                **fulfillment_counts,
                rawFiles=len(objects), compressedBytes=sum(o['bytes'] for o in objects))



def retain_root_manifest(s3, root):
    """Reuse an identical completed run without rewriting its authoritative audit."""
    if root.get('status') != 'complete' or root.get('verified') is not True:
        raise RuntimeError('Only verified complete roots can be retained')
    key = PREFIX + '_backfills/' + root['runId'] + '/manifest.json'
    volatile = {'completedAt', 'regularCheckpointUnchanged', 'lambdaVersion', 'lambdaCodeSha256'}
    def stable(value):
        return {k: v for k, v in value.items() if k not in volatile}
    def read():
        try:
            response = s3.get_object(Bucket=BUCKET, Key=key)
        except Exception as error:
            code = str(getattr(error, 'response', {}).get('Error', {}).get('Code', ''))
            if code in ('NoSuchKey', 'NotFound', '404'):
                return None
            raise RuntimeError('Root manifest read failed') from None
        value = json.loads(response['Body'].read())
        if stable(value) != stable(root):
            raise RuntimeError('Existing root manifest conflicts with verified run')
        return value
    saved = read()
    if saved is not None:
        return saved, True
    try:
        s3.put_object(Bucket=BUCKET, Key=key, Body=json.dumps(root).encode(), ContentType='application/json',
                      ServerSideEncryption='AES256', IfNoneMatch='*')
    except Exception as error:
        code = str(getattr(error, 'response', {}).get('Error', {}).get('Code', ''))
        if code not in ('PreconditionFailed', '412'):
            raise RuntimeError('Root manifest write failed') from None
        saved = read()
        if saved is None:
            raise RuntimeError('Root manifest race was not retained')
        return saved, True
    saved = read()
    if saved != root:
        raise RuntimeError('Root readback mismatch')
    return saved, False


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply', action='store_true', required=True)
    p.add_argument('--deploy', action='store_true')
    p.add_argument('--expected-code-sha256', required=True)
    p.add_argument('--start-date', required=True)
    p.add_argument('--end-date', required=True)
    p.add_argument('--backfill-id', required=True)
    p.add_argument('--audit-dir', type=Path, required=True)
    p.add_argument('--fulfillment-history', action='store_true', help='Capture complete fulfillment history; defaults to one-day chunks')
    p.add_argument('--skip-financial-history', action='store_true', help='Do not reread financial agreements')
    p.add_argument('--chunk-days', type=int, choices=(1, 7), help='Defaults to 1 for fulfillment history, otherwise 7')
    p.add_argument('--max-chunks', type=int, help='Pilot limit; resume the same run without this flag')
    p.add_argument('--newest-first', action='store_true',
                   help='Dispatch recent chunks first; use workers=1 for strict completion order')
    p.add_argument('--workers', type=int, default=1, choices=(1, 2, 3),
                   help='Bounded concurrent manual chunks; does not change reserved concurrency')
    args = p.parse_args()
    if args.max_chunks is not None and args.max_chunks < 1: p.error('max-chunks must be positive')
    chunk_days = args.chunk_days or (1 if args.fulfillment_history else 7)
    events = [dict(mode='backfill_orders', confirm_backfill=True, backfill_id=args.backfill_id,
                  start_date=args.start_date, end_date=args.end_date, chunk_start=a, chunk_end=b)
              for a, b in chunks(args.start_date, args.end_date, newest_first=args.newest_first, chunk_days=chunk_days)]
    for event in events:
        event.update(chunk_days=chunk_days, fulfillment_history=args.fulfillment_history,
                     financial_history=not args.skip_financial_history)
    if not events: p.error('Empty range')
    for event in events: dates(event, datetime.now(timezone.utc))
    import boto3
    from botocore.config import Config
    opts = Config(connect_timeout=5, read_timeout=330, retries={'total_max_attempts': 1})
    lam, s3, scheduler, sts = [boto3.client(service, region_name=REGION, config=opts)
                              for service in ('lambda', 's3', 'scheduler', 'sts')]
    if sts.get_caller_identity()['Account'] != ACCOUNT: raise RuntimeError('Wrong account')
    cfg = lam.get_function_configuration(FunctionName=FUNCTION)
    if (cfg['CodeSha256'] != args.expected_code_sha256 or cfg['State'] != 'Active'
        or cfg.get('LastUpdateStatus') != 'Successful'
        or cfg['Role'] != f'arn:aws:iam::{ACCOUNT}:role/{FUNCTION}-role'):
        raise RuntimeError('Unexpected Lambda configuration/code')
    if s3.get_bucket_location(Bucket=BUCKET)['LocationConstraint'] != REGION: raise RuntimeError('Wrong bucket region')
    before_env = cfg['Environment']['Variables']
    if before_env.get('LANDING_PREFIX') != PREFIX or before_env.get('SHOPIFY_SHOP_DOMAIN') != 'dunn-brothers-coffee.myshopify.com':
        raise RuntimeError('Unexpected shop/prefix')
    schedule = scheduler.get_schedule(Name=FUNCTION)
    schedule.pop('ResponseMetadata', None)
    checkpoint_key = PREFIX + '_control/fetch-state.json'
    checkpoint = s3.get_object(Bucket=BUCKET, Key=checkpoint_key)['Body'].read()
    args.audit_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    def audit(name, value):
        (args.audit_dir / name).write_text(json.dumps(value, indent=2, default=str))
    audit('before.json', dict(codeSha256=cfg['CodeSha256'], schedule=schedule,
                             checkpointSha256=hashlib.sha256(checkpoint).hexdigest(),
                             checkpoint=json.loads(checkpoint)))
    body, code_hash = package()
    if args.deploy:
        deployed = lam.get_function(FunctionName=FUNCTION)
        old = urllib.request.urlopen(deployed['Code']['Location'], timeout=20).read()
        if base64.b64encode(hashlib.sha256(old).digest()).decode() != cfg['CodeSha256']:
            raise RuntimeError('Rollback package mismatch')
        with (args.audit_dir / 'rollback.zip').open('xb') as f: f.write(old)
        update = lam.update_function_code(FunctionName=FUNCTION, RevisionId=cfg['RevisionId'], ZipFile=body, Publish=True)
        lam.get_waiter('function_updated_v2').wait(FunctionName=FUNCTION, WaiterConfig={'Delay': 2, 'MaxAttempts': 25})
        if update['CodeSha256'] != code_hash: raise RuntimeError('Package mismatch')
        qualifier = update['Version']
        print(json.dumps({'stage':'deployed','version':qualifier,'codeSha256':code_hash}), flush=True)
    else:
        if cfg['CodeSha256'] != code_hash: raise RuntimeError('Deployed code differs from local package')
        versions = lam.list_versions_by_function(FunctionName=FUNCTION)['Versions']
        qualifier = next((v['Version'] for v in reversed(versions) if v['Version'] != '$LATEST' and v['CodeSha256'] == code_hash), None)
        if qualifier is None:
            raise RuntimeError('No published version matches the code; rerun with --deploy to publish the reviewed package')
    def invoke(event):
        r = lam.invoke(FunctionName=FUNCTION, Qualifier=qualifier, InvocationType='RequestResponse', Payload=json.dumps(event).encode())
        result = json.loads(r['Payload'].read())
        if r.get('FunctionError') or not result.get('ok'):
            audit('failed-invocation.json', result)
            raise RuntimeError('Lambda invocation failed; inspect local sanitized audit')
        return result
    smoke = invoke({'mode':'manual_api_test'})
    print(json.dumps({'stage':'manual_api_smoke','ok':smoke['ok'],'orders':smoke['orderCount']}), flush=True)
    batches, seen = [], set()
    selected = iter(events[:args.max_chunks])
    # Bounded in-flight work only: no entire-run queue that keeps invoking after
    # a permission or validation failure. Completed results are verified serially.
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        pending = {}
        for _ in range(args.workers):
            event = next(selected, None)
            if event: pending[pool.submit(invoke, event)] = event
        while pending:
            done, _ = wait(pending, return_when=FIRST_COMPLETED)
            for future in done:
                event = pending.pop(future)
                result = future.result()
                audit('chunk-' + event['chunk_start'] + '.json', result)
                batches.append(verify_manifest(s3, result, seen))
                print(json.dumps({'stage':'verified_chunk','chunk':len(batches),'of':len(events),
                                  'start':event['chunk_start'],'endExclusive':event['chunk_end'],
                                  'orders':result['orderCount'],'items':result['lineItemCount'],
                                  'agreements':result.get('agreementCount'),'sales':result.get('saleCount'),
                                  'fulfillments':result.get('fulfillmentCount'),
                                  'replayed':result['replayed']}), flush=True)
            for _ in done:
                event = next(selected, None)
                if event: pending[pool.submit(invoke, event)] = event
    batches.sort(key=lambda b:b['windowStart'])
    after = lam.get_function_configuration(FunctionName=FUNCTION)
    after_schedule = scheduler.get_schedule(Name=FUNCTION); after_schedule.pop('ResponseMetadata', None)
    if after['Environment']['Variables'] != before_env or after_schedule != schedule:
        raise RuntimeError('Environment or schedule changed during run')
    latest_checkpoint = s3.get_object(Bucket=BUCKET, Key=checkpoint_key)['Body'].read()
    sum_fields = ['orderCount','lineItemCount','rawFiles','compressedBytes','apiRequests','queryCost']
    if not args.skip_financial_history: sum_fields += ['agreementCount','saleCount']
    if args.fulfillment_history: sum_fields += list(FULFILLMENT_COUNTS)
    root = dict(schemaVersion=1, mode='created_at_backfill',
                status='complete' if len(batches)==len(events) else 'partial', verified=True,
                runId=args.backfill_id, shop=before_env['SHOPIFY_SHOP_DOMAIN'],
                apiVersion=before_env['SHOPIFY_API_VERSION'], dateBasis='createdAt',
                timezone='America/Chicago', windowStart=batches[0]['windowStart'], windowEnd=batches[-1]['windowEnd'],
                completedAt=datetime.now(timezone.utc).isoformat(), batches=batches,
                regularCheckpointUnchanged=checkpoint==latest_checkpoint, checkpointWrittenByBackfill=False,
                lambdaVersion=qualifier, lambdaCodeSha256=code_hash,
                **{k:sum(b[k] for b in batches) for k in sum_fields})
    if not args.skip_financial_history: root['financialHistoryVersion'] = 1
    if args.fulfillment_history: root['fulfillmentHistoryVersion'] = 1
    if root['status']=='complete':
        observed = root
        root, reused = retain_root_manifest(s3, root)
        audit('replay-verification.json', dict(reusedExistingRoot=reused,
              verifiedAt=observed['completedAt'],
              regularCheckpointUnchanged=observed['regularCheckpointUnchanged'],
              lambdaVersion=observed['lambdaVersion'], lambdaCodeSha256=observed['lambdaCodeSha256']))
    audit('result.json',root)
    print(json.dumps({k:v for k,v in root.items() if k!='batches'}),flush=True)


if __name__=='__main__': main()
