"""Explicit operator-only loader; sequential calls use the deployed writer lock.

No deployment, schedule/IAM changes or Shopify API calls. Resume by rerunning:
the worker skips published batches. Ambiguous invocations stop for review.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re

from worker import ACCOUNT, REGION, BUCKET, RAW, CONTROL, MANIFEST, pending_keys

FUNCTION = 'gcp-shopify-raw-to-bronze'


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply', action='store_true', required=True)
    p.add_argument('--run-id', action='append', required=True)
    p.add_argument('--include-incremental', action='store_true')
    p.add_argument('--audit-dir', type=Path, required=True)
    p.add_argument('--expected-code-sha256', required=True,
                   help='Explicitly reviewed deployed Bronze package hash')
    args = p.parse_args()
    if any(not re.fullmatch('[a-f0-9]{32}', rid) for rid in args.run_id):
        p.error('Expected 32-character hex backfill IDs')
    import boto3
    from botocore.config import Config
    config = Config(connect_timeout=5, read_timeout=330, retries={'total_max_attempts': 1})
    s3, lam, sts = [boto3.client(n, region_name=REGION, config=config) for n in ('s3', 'lambda', 'sts')]
    if sts.get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Wrong account')
    cfg = lam.get_function_configuration(FunctionName=FUNCTION)
    if cfg['CodeSha256'] != args.expected_code_sha256 or cfg['State'] != 'Active' or cfg['LastUpdateStatus'] != 'Successful':
        raise ValueError('Unexpected deployed code/state; review before invoking')
    keys = []
    for rid in args.run_id:
        root = json.loads(s3.get_object(Bucket=BUCKET, Key=RAW + '_backfills/' + rid + '/manifest.json')['Body'].read())
        if root['status'] != 'complete' or not root['verified'] or root['runId'] != rid:
            raise ValueError('Unverified backfill')
        for batch in root['batches']:
            key = batch['completionKey']
            if not MANIFEST.fullmatch(key) or not key.startswith(RAW + '_backfills/' + rid + '/'):
                raise ValueError('Out-of-scope manifest')
            keys.append(key)
    if args.include_incremental:
        keys.extend(pending_keys(s3))
    keys = list(dict.fromkeys(keys))
    args.audit_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    checkpoint = s3.get_object(Bucket=BUCKET, Key=RAW + '_control/fetch-state.json')['Body'].read()
    scanned = published = skipped = 0
    for index, key in enumerate(keys, 1):
        state_key = CONTROL + 'batches/' + hashlib.sha256(key.encode()).hexdigest() + '.json'
        try:
            state = json.loads(s3.get_object(Bucket=BUCKET, Key=state_key)['Body'].read())
        except s3.exceptions.NoSuchKey:
            state = {}
        if state.get('status') == 'published':
            skipped += 1
            print(json.dumps(dict(index=index, total=len(keys), status='already_published')), flush=True)
            continue
        r = lam.invoke(FunctionName=FUNCTION, InvocationType='RequestResponse',
                       Payload=json.dumps(dict(mode='process_manifest', manifest_key=key)).encode())
        result = json.loads(r['Payload'].read())
        (args.audit_dir / (hashlib.sha256(key.encode()).hexdigest() + '.json')).write_text(
            json.dumps(dict(manifestKey=key, result=result), indent=2))
        if r.get('FunctionError') or not result.get('ok'):
            raise RuntimeError('Invocation failed; inspect audit and writer lock before resuming')
        scanned += result['scannedBytes']
        published += result['publishedBatches']
        print(json.dumps(dict(index=index, total=len(keys), published=published, scannedBytes=scanned)), flush=True)
    after = s3.get_object(Bucket=BUCKET, Key=RAW + '_control/fetch-state.json')['Body'].read()
    summary = dict(manifests=len(keys), published=published, skipped=skipped,
                   scannedBytes=scanned, rawCheckpointUnchanged=checkpoint == after)
    (args.audit_dir / 'summary.json').write_text(json.dumps(summary, indent=2))
    print(json.dumps(summary), flush=True)


if __name__ == '__main__':
    main()
