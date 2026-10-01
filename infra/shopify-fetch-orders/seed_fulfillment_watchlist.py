"""Verify a completed fulfillment backfill and seed existing refresh control state.

Preview by default. --apply only updates the existing S3 control object with CAS;
it never changes the regular checkpoint, Lambda, schedules, roles or databases.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'src'))
from ingestion import Storage, settings, stamp
from fulfillment_refresh import read_state, needs_watch, MAX_WATCH, MAX_STATE_BYTES, WATCH_CRITERIA_VERSION
from run_lambda_backfill import ACCOUNT, REGION, FUNCTION, BUCKET, PREFIX, verify_manifest
from shopify_api import SafeTestError


def candidates_from_verified_root(s3, key):
    match = re.fullmatch(re.escape(PREFIX) + r'_backfills/([0-9a-f]{32})/manifest.json', key)
    if not match:
        raise ValueError('Expected an isolated completed backfill root manifest')
    raw = s3.get_object(Bucket=BUCKET, Key=key)['Body'].read()
    root = json.loads(raw)
    if (root.get('schemaVersion') != 1 or root.get('status') != 'complete' or root.get('verified') is not True
            or root.get('fulfillmentHistoryVersion') != 1 or root.get('runId') != match[1]
            or root.get('shop') != 'dunn-brothers-coffee.myshopify.com'
            or not isinstance(root.get('batches'), list) or not root['batches']):
        raise ValueError('Verified complete fulfillment backfill required')
    candidates, seen_orders, seen_keys, counts = {}, set(), set(), {}
    def observe(order, captured):
        if needs_watch(order):
            candidates[order['id']] = captured
    expected_start = root['windowStart']
    for batch in root['batches']:
        if batch['windowStart'] != expected_start:
            raise ValueError('Noncontiguous root batch windows')
        expected_start = batch['windowEnd']
        manifest_key = batch['completionKey']
        expected_prefix = PREFIX + '_backfills/' + root['runId'] + '/completed/'
        if not manifest_key.startswith(expected_prefix) or manifest_key in seen_keys:
            raise ValueError('Invalid or duplicate completed chunk')
        seen_keys.add(manifest_key)
        manifest = json.loads(s3.get_object(Bucket=BUCKET, Key=manifest_key)['Body'].read())
        if any(manifest.get(field) != root.get(field) for field in ('shop', 'apiVersion', 'dateBasis')):
            raise ValueError('Chunk root identity mismatch')
        result = {**manifest, 'backfillId': root['runId'], 'completionUri': 's3://' + BUCKET + '/' + manifest_key}
        verified = verify_manifest(s3, result, seen_orders, fulfillment_observer=observe)
        if verified != batch:
            raise ValueError('Verified batch disagrees with root manifest')
        for field in ('orderCount', 'lineItemCount', 'fulfillmentOrderCount', 'fulfillmentCount',
                      'fulfillmentLineItemCount', 'fulfillmentEventCount', 'rawFiles', 'compressedBytes'):
            counts[field] = counts.get(field, 0) + verified[field]
    if expected_start != root['windowEnd'] or any(root.get(k) != v for k, v in counts.items()):
        raise ValueError('Verified root count mismatch')
    return candidates, hashlib.sha256(raw).hexdigest(), root



def candidates_from_verified_manifest(s3, key):
    if not re.fullmatch(re.escape(PREFIX) + r'_control/completed/[0-9a-f]{32}\.json', key):
        raise ValueError('Expected an ordinary completed fulfillment manifest')
    raw = s3.get_object(Bucket=BUCKET, Key=key)['Body'].read()
    manifest = json.loads(raw)
    if (manifest.get('status') != 'complete' or manifest.get('fulfillmentHistoryVersion') != 1
            or manifest.get('shop') != 'dunn-brothers-coffee.myshopify.com'):
        raise ValueError('Complete fulfillment capture required')
    candidates = {}
    def observe(order, captured):
        if needs_watch(order):
            candidates[order['id']] = captured
    verify_manifest(s3, {**manifest, 'completionUri': 's3://' + BUCKET + '/' + key}, set(),
                    fulfillment_observer=observe, ordinary=True)
    return candidates, hashlib.sha256(raw).hexdigest(), manifest


def seed(storage, root_key, root_hash, candidates, *, apply=False, now=None, sleep=time.sleep,
         criteria_version=WATCH_CRITERIA_VERSION):
    if type(criteria_version) is not int or criteria_version != WATCH_CRITERIA_VERSION:
        raise ValueError('Unsupported watchlist criteria version')
    now = now or datetime.now(timezone.utc)
    key = storage.config['prefix'] + '_control/fulfillment-refresh-state.json'
    for attempt in range(5):
        state, etag = read_state(storage, key, storage.config['shop'])
        markers = state.setdefault('seededBackfills', {})
        if not isinstance(markers, dict):
            raise ValueError('Invalid watchlist seed audit')
        existing = markers.get(root_key)
        previous_version = None
        if existing is not None:
            if not isinstance(existing, dict):
                raise ValueError('Invalid watchlist seed marker')
            if existing.get('sha256') != root_hash:
                raise ValueError('Previously seeded root changed')
            previous_version = existing.get('criteriaVersion', 1)
            if type(previous_version) is not int or not 1 <= previous_version <= criteria_version:
                raise ValueError('Invalid or newer watchlist seed criteria')
            if previous_version == criteria_version:
                return dict(status='already_seeded', candidateOrders=len(candidates), addedOrders=0,
                            watchOrders=len(state['watch']), stateWrites=0, criteriaVersion=criteria_version)
        before = len(state['watch'])
        # Add only: recent runtime captures may already have fresher state.
        for oid, captured_at in candidates.items():
            state['watch'].setdefault(oid, captured_at)
        if len(state['watch']) > MAX_WATCH or (existing is None and len(markers) >= 1000):
            raise ValueError('Watchlist or seed audit limit requires review')
        added = len(state['watch']) - before
        markers[root_key] = dict(sha256=root_hash, candidateOrders=len(candidates),
                                 addedOrders=added, seededAt=stamp(now), criteriaVersion=criteria_version)
        if existing is not None:
            previous = existing.get('priorCriteria', [])
            if not isinstance(previous, list):
                raise ValueError('Invalid watchlist criteria audit')
            # Preserve the original marker and any earlier revisions instead of
            # deleting audit history to bypass an already-seeded source.
            markers[root_key]['priorCriteria'] = previous + [
                {k: v for k, v in existing.items() if k != 'priorCriteria'}]
        body = json.dumps(state, separators=(',', ':'), allow_nan=False).encode()
        if len(body) > MAX_STATE_BYTES:
            raise ValueError('Watchlist state size limit requires review')
        report = dict(candidateOrders=len(candidates), addedOrders=added, watchOrders=len(state['watch']),
                      criteriaVersion=criteria_version, criteriaUpgraded=existing is not None)
        if not apply:
            return dict(status='preview', stateWrites=0, **report)
        try:
            condition = {'IfMatch': etag} if etag is not None else {'IfNoneMatch': '*'}
            storage.call('put_object', Key=key, Body=body, ContentType='application/json',
                         ServerSideEncryption='AES256', **condition)
            return dict(status='seeded', stateWrites=1, **report)
        except SafeTestError as error:
            if error.code not in ('PreconditionFailed', '412') or attempt == 4:
                raise
            sleep(0.1 * 2 ** attempt)
    raise RuntimeError('Watchlist seed retry limit exceeded')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--root-manifest-key')
    source.add_argument('--run-id', help='Completed historical backfill ID')
    source.add_argument('--manifest-key', help='Ordinary or selected-order completed fulfillment manifest')
    parser.add_argument('--profile', default='dev')
    parser.add_argument('--criteria-version', type=int, choices=(WATCH_CRITERIA_VERSION,),
                        default=WATCH_CRITERIA_VERSION,
                        help='Current watch criteria; permits audited upgrades of legacy seed markers')
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    import boto3
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    config = session.client('lambda').get_function_configuration(FunctionName=FUNCTION)
    for name, value in config.get('Environment', {}).get('Variables', {}).items():
        if name.startswith('SHOPIFY_') or name in {'LANDING_BUCKET', 'LANDING_PREFIX', 'CHECKPOINT_KEY',
                'COMPLETION_PREFIX', 'FULFILLMENT_HISTORY_ENABLED'}:
            os.environ[name] = value
    config = settings()
    s3 = session.client('s3')
    if s3.get_bucket_location(Bucket=BUCKET).get('LocationConstraint') != REGION:
        raise ValueError('Unexpected bucket region')
    if args.run_id is not None and not re.fullmatch(r'[0-9a-f]{32}', args.run_id):
        raise ValueError('Invalid backfill run ID')
    source_key = args.manifest_key or args.root_manifest_key or PREFIX + '_backfills/' + args.run_id + '/manifest.json'
    verify = candidates_from_verified_manifest if args.manifest_key else candidates_from_verified_root
    candidates, digest, _ = verify(s3, source_key)
    result = seed(Storage(s3, config), source_key, digest, candidates, apply=args.apply,
                  criteria_version=args.criteria_version)
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # AWS exception bodies and raw fulfillment/customer records stay private.
        raise SystemExit('Watchlist seeding failed: ' + type(error).__name__) from None
