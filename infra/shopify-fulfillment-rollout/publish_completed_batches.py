"""Publish completed fulfillment batches while approved raw backfills continue.

Only sequential process_manifest invocations write AWS data, through the existing
Bronze worker and its writer lock. This operator never writes S3 directly, changes
infrastructure, clears locks, or retries an ambiguous Lambda invocation.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys
import time

BRONZE = Path(__file__).resolve().parents[1] / 'shopify-raw-to-bronze'
sys.path.insert(0, str(BRONZE))
from worker import ACCOUNT, REGION, BUCKET, RAW, CONTROL, MANIFEST

FUNCTION = 'gcp-shopify-raw-to-bronze'
SHOP = 'dunn-brothers-coffee.myshopify.com'
MAX_MANIFESTS = 10_000
MAX_JSON_BYTES = 10_000_000


def read_json(s3, key, optional=False):
    try:
        response = s3.get_object(Bucket=BUCKET, Key=key)
    except Exception as error:
        code = str(getattr(error, 'response', {}).get('Error', {}).get('Code', ''))
        if optional and code in ('NoSuchKey', '404', 'NotFound'):
            return None
        raise RuntimeError('S3 control or manifest read failed') from None
    with response['Body'] as stream:
        raw = stream.read(MAX_JSON_BYTES + 1)
    if len(raw) > MAX_JSON_BYTES:
        raise ValueError('Manifest/control exceeds size bound')
    value = json.loads(raw)
    if not isinstance(value, dict):
        raise ValueError('Expected manifest/control object')
    return value


def validate_ids(backfill_ids):
    if not backfill_ids or len(backfill_ids) != len(set(backfill_ids)) or any(
            not re.fullmatch('[a-f0-9]{32}', rid) for rid in backfill_ids):
        raise ValueError('Expected unique 32-character hexadecimal backfill IDs')


def list_completed(s3, backfill_ids, include_incremental=False):
    validate_ids(backfill_ids)
    prefixes = [RAW + '_backfills/' + rid + '/completed/' for rid in backfill_ids]
    if include_incremental:
        prefixes.append(RAW + '_control/completed/')
    keys = set()
    for prefix in prefixes:
        paginator = s3.get_paginator('list_objects_v2')
        for page in paginator.paginate(Bucket=BUCKET, Prefix=prefix):
            for obj in page.get('Contents', []):
                key = obj['Key']
                if not key.startswith(prefix) or not MANIFEST.fullmatch(key):
                    raise ValueError('Completed-prefix listing contains out-of-scope key')
                keys.add(key)
            if len(keys) > MAX_MANIFESTS:
                raise ValueError('Manifest inventory exceeds limit')
    return sorted(keys)


def backfill_roots(s3, backfill_ids):
    complete, required = {}, set()
    for rid in backfill_ids:
        prefix = RAW + '_backfills/' + rid + '/'
        root = read_json(s3, prefix + 'manifest.json', optional=True)
        if root is None:
            complete[rid] = False
            continue
        if (root.get('runId') != rid or root.get('shop') != SHOP or root.get('verified') is not True
                or root.get('status') != 'complete' or root.get('fulfillmentHistoryVersion') != 1
                or not isinstance(root.get('batches'), list)):
            raise ValueError('Unexpected or unverified completed backfill root')
        seen = set()
        for batch in root['batches']:
            key = batch['completionKey']
            if not MANIFEST.fullmatch(key) or not key.startswith(prefix + 'completed/') or key in seen:
                raise ValueError('Out-of-scope or duplicate root batch')
            seen.add(key)
        complete[rid] = True
        required.update(seen)
    return complete, required


def candidate_keys(directory):
    if directory is None:
        return True, set()
    path = directory / 'summary.json'
    if not path.exists():
        return False, set()
    if path.stat().st_size > MAX_JSON_BYTES:
        raise ValueError('Candidate summary exceeds size bound')
    summary = json.loads(path.read_text())
    if summary.get('status') == 'partial':
        return False, set()
    if (summary.get('status') != 'complete' or not isinstance(summary.get('batches'), list)
            or summary.get('verifiedChunks') != summary.get('totalChunks')
            or summary.get('verifiedChunks') != len(summary['batches'])
            or summary.get('capturedOrders') != summary.get('candidateCount')):
        raise ValueError('Candidate capture summary is not verified complete')
    keys = set()
    for batch in summary['batches']:
        key = batch['completionKey']
        if (batch.get('verified') is not True or not MANIFEST.fullmatch(key)
                or not key.startswith(RAW + '_control/completed/') or key in keys):
            raise ValueError('Out-of-scope or duplicate candidate manifest')
        keys.add(key)
    return True, keys


def check_function(lam, expected_hash):
    config = lam.get_function_configuration(FunctionName=FUNCTION)
    if (config.get('CodeSha256') != expected_hash or config.get('State') != 'Active'
            or config.get('LastUpdateStatus') != 'Successful'
            or config.get('Environment', {}).get('Variables', {}).get('FULFILLMENT_HISTORY_ENABLED') != 'true'):
        raise ValueError('Unexpected Bronze code, state or fulfillment gate')


def state_key(key):
    return CONTROL + 'batches/' + hashlib.sha256(key.encode()).hexdigest() + '.json'


def is_published(s3, key):
    state = read_json(s3, state_key(key), optional=True)
    if state is None:
        return False
    if state.get('manifestKey') != key:
        raise ValueError('Bronze state identity mismatch')
    return state.get('status') == 'published'


def validate_manifest(s3, key, backfill_ids, include_incremental, candidates):
    if not MANIFEST.fullmatch(key):
        raise ValueError('Invalid manifest key')
    historical = any(key.startswith(RAW + '_backfills/' + rid + '/completed/') for rid in backfill_ids)
    if not historical and not ((include_incremental or key in candidates) and key.startswith(RAW + '_control/completed/')):
        raise ValueError('Manifest is outside the explicitly selected scope')
    manifest = read_json(s3, key)
    if (manifest.get('status') != 'complete' or manifest.get('contractVersion') != 1
            or manifest.get('shop') != SHOP or manifest.get('runId') != key.rsplit('/', 1)[-1][:-5]):
        raise ValueError('Invalid completed raw manifest')
    if historical or key in candidates:
        if manifest.get('fulfillmentHistoryVersion') != 1:
            raise ValueError('Fulfillment history required for selected historical/candidate batches')
    # The existing worker performs full bytes/metadata/IDs/count verification.
    return manifest


def follow(s3, lam, *, backfill_ids, expected_hash, audit_dir, include_incremental=False,
           candidate_audit_dir=None, follow_enabled=False, max_minutes=180, max_invocations=1000,
           poll_seconds=30, monotonic=time.monotonic, sleep=time.sleep, emit=print):
    validate_ids(backfill_ids)
    if not 1 <= max_minutes <= 180 or not 1 <= max_invocations <= 1000 or poll_seconds != 30:
        raise ValueError('Expected bounded duration/calls and 30-second polling')
    audit_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    identity = dict(backfillIds=sorted(backfill_ids), expectedBronzeCodeSha256=expected_hash,
                    includeIncremental=include_incremental,
                    candidateAuditDirectory=str(candidate_audit_dir.resolve()) if candidate_audit_dir else None)
    identity_path = audit_dir / 'identity.json'
    if identity_path.exists():
        if json.loads(identity_path.read_text()) != identity:
            raise ValueError('Publisher audit scope changed; use the original scope or a new audit directory')
    else:
        with identity_path.open('x') as f:
            json.dump(identity, f, indent=2)
    started, published, skipped, scanned, calls = monotonic(), 0, 0, 0, 0
    finished, discovered = set(), set()
    checkpoint_key = RAW + '_control/fetch-state.json'
    before = read_json(s3, checkpoint_key)
    check_function(lam, expected_hash)
    status = 'pending'
    while True:
        keys = set(list_completed(s3, backfill_ids, include_incremental))
        roots, root_keys = backfill_roots(s3, backfill_ids)
        candidates_complete, candidates = candidate_keys(candidate_audit_dir)
        keys.update(root_keys)
        keys.update(candidates)
        discovered.update(keys)
        for key in sorted(keys - finished):
            if monotonic() - started >= max_minutes * 60:
                status = 'time_limit'
                break
            if is_published(s3, key):
                finished.add(key); skipped += 1
                continue
            if calls >= max_invocations:
                status = 'invocation_limit'
                break
            validate_manifest(s3, key, backfill_ids, include_incremental, candidates)
            check_function(lam, expected_hash)
            number = calls + 1
            token = hashlib.sha256(key.encode()).hexdigest()
            intent_path = audit_dir / (token + '-intent.json')
            intent_path.write_text(json.dumps(dict(manifestKey=key, invocation=number,
                startedAt=datetime.now(timezone.utc).isoformat()), indent=2))
            try:
                response = lam.invoke(FunctionName=FUNCTION, InvocationType='RequestResponse',
                    Payload=json.dumps(dict(mode='process_manifest', manifest_key=key)).encode())
                result = json.loads(response['Payload'].read())
            except Exception:
                raise RuntimeError('Ambiguous Bronze invocation; inspect audit/writer lock before resuming') from None
            calls += 1
            (audit_dir / (token + '.json')).write_text(json.dumps(dict(manifestKey=key, result=result), indent=2))
            if response.get('FunctionError') or not result.get('ok'):
                raise RuntimeError('Bronze invocation failed; inspect audit/writer lock before resuming')
            if not is_published(s3, key):
                raise RuntimeError('Bronze invocation returned success without publication evidence')
            finished.add(key)
            published += result.get('publishedBatches', 0)
            scanned += result.get('scannedBytes', 0)
            emit(json.dumps(dict(stage='published', invocations=calls, published=published,
                                 skipped=skipped, discovered=len(discovered), scannedBytes=scanned)), flush=True)
        if status in ('time_limit', 'invocation_limit'):
            break
        if all(roots.values()) and candidates_complete and keys <= finished:
            status = 'complete'
            break
        if not follow_enabled:
            status = 'caught_up_producers_running'
            break
        if monotonic() - started >= max_minutes * 60:
            status = 'time_limit'
            break
        emit(json.dumps(dict(stage='waiting', completedBackfills=sum(roots.values()), backfills=len(roots),
                             candidateCaptureComplete=candidates_complete, invocations=calls,
                             published=published, skipped=skipped)), flush=True)
        sleep(poll_seconds)
    after = read_json(s3, checkpoint_key)
    summary = dict(status=status, manifests=len(discovered), published=published, skipped=skipped,
                   invocations=calls, scannedBytes=scanned, rawCheckpointUnchanged=before == after,
                   directS3Writes=0, newTables=0, iamChanges=0)
    (audit_dir / 'summary.json').write_text(json.dumps(summary, indent=2))
    emit(json.dumps(summary), flush=True)
    return summary


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--apply', action='store_true', required=True)
    p.add_argument('--backfill-id', action='append', required=True)
    p.add_argument('--include-incremental', action='store_true')
    p.add_argument('--candidate-audit-dir', type=Path)
    p.add_argument('--follow', action='store_true')
    p.add_argument('--max-minutes', type=int, default=180)
    p.add_argument('--max-invocations', type=int, default=1000)
    p.add_argument('--expected-code-sha256', required=True)
    p.add_argument('--audit-dir', type=Path, required=True)
    p.add_argument('--profile', default='dev')
    args = p.parse_args()
    validate_ids(args.backfill_id)
    import boto3
    from botocore.config import Config
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    options = Config(connect_timeout=5, read_timeout=330, retries={'total_max_attempts': 1})
    sts, s3, lam = [session.client(name, config=options) for name in ('sts', 's3', 'lambda')]
    if sts.get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    if s3.get_bucket_location(Bucket=BUCKET).get('LocationConstraint') != REGION:
        raise ValueError('Unexpected bucket region')
    result = follow(s3, lam, backfill_ids=args.backfill_id, expected_hash=args.expected_code_sha256,
        audit_dir=args.audit_dir, include_incremental=args.include_incremental,
        candidate_audit_dir=args.candidate_audit_dir, follow_enabled=args.follow,
        max_minutes=args.max_minutes, max_invocations=args.max_invocations)
    if result['status'] != 'complete':
        raise SystemExit(2)


if __name__ == '__main__':
    main()
