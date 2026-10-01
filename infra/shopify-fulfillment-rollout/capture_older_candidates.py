"""Capture reviewed older-order candidates through existing raw storage only.

Sequential, immutable S3 batches; local claims require review after an ambiguous
failure. Completed replay verifies retained artifacts without querying Shopify.
No tables, policies, schedules, Lambda configuration or checkpoints are changed.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'infra/shopify-fetch-orders'), str(ROOT / 'infra/shopify-fetch-orders/src')]
from ingestion import Shopify, Storage, collect_batch, settings, parse_time, stamp
from run_lambda_backfill import verify_manifest, package
from shopify_api import SafeTestError
from older_order_boundary import credentials, identity as shopify_id, SHOP, API_VERSION, SELECTION_CRITERIA_VERSION

ACCOUNT, REGION, BUCKET = '377790490017', 'us-west-1', 'gcp-lake-dev'
FUNCTION = 'gcp-shopify-fetch-orders'
PREFIX = 'raw/landing/shopify/dbac/'
FLOOR = '2000-01-01T00:00:00Z'


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def load_candidates(path, verify_existing_v2=False):
    raw = path.read_bytes()
    summary = json.loads(raw)
    criteria_version = 2 if verify_existing_v2 else SELECTION_CRITERIA_VERSION
    if (summary.get('version') != 1 or summary.get('selectionCriteriaVersion') != criteria_version
            or summary.get('status') != 'complete' or summary.get('cohortCountsMatch') is not True
            or summary.get('shop') != SHOP or summary.get('apiVersion') != API_VERSION
            or type(summary.get('orderCount')) is not int
            or summary.get('orderCount') != summary.get('initialOrderCount')
            or summary.get('orderCount') != summary.get('finalOrderCount')
            or not isinstance(summary.get('candidates'), list)
            or type(summary.get('candidateCount')) is not int
            or summary['candidateCount'] != len(summary['candidates'])):
        raise ValueError('Complete verified boundary summary using selection criteria v3 required; '
                         'v2 is accepted only with --verify-existing-v2 for retained completed captures')
    boundary = parse_time(summary.get('reportStart'))
    if not parse_time(FLOOR) < boundary <= datetime.now(timezone.utc):
        raise ValueError('Invalid boundary date')
    ids = []
    for row in summary['candidates']:
        oid = shopify_id(row.get('orderId'), 'Order')
        if not parse_time(FLOOR) <= parse_time(row.get('orderCreatedAt')) < boundary:
            raise ValueError('Candidate outside supported older-order range')
        parse_time(row.get('orderUpdatedAt'))
        if not isinstance(row.get('reasons'), list) or not row['reasons']:
            raise ValueError('Candidate selection reason required')
        ids.append(oid)
    if len(ids) != len(set(ids)):
        raise ValueError('Duplicate candidate order ID')
    return sorted(ids), summary['reportStart'], hashlib.sha256(raw).hexdigest()


def local_write_new(path, value):
    with path.open('x') as stream:
        json.dump(value, stream, sort_keys=True, indent=2)


def complete_claim(path, expected, value):
    if json.loads(path.read_text()) != expected:
        raise ValueError('Local claim changed concurrently; review required')
    temporary = path.with_suffix('.complete.tmp')
    local_write_new(temporary, value)
    temporary.replace(path)


def verify_capture(s3, claim, expected_ids):
    if not isinstance(claim.get('attemptId'), str) or not re.fullmatch(r'[0-9a-f]{32}', claim['attemptId']):
        raise ValueError('Invalid capture attempt ID')
    key = claim['completionKey']
    if key != PREFIX + '_control/completed/' + claim['attemptId'] + '.json':
        raise ValueError('Unexpected completion key')
    response = s3.get_object(Bucket=BUCKET, Key=key)
    with response['Body'] as body:
        raw = body.read(10_000_001)
    if len(raw) > 10_000_000:
        raise ValueError('Completion manifest exceeds bound')
    manifest = json.loads(raw)
    if (manifest.get('runId') != claim['attemptId'] or manifest.get('shop') != SHOP
            or manifest.get('apiVersion') != API_VERSION or manifest.get('prefix') != PREFIX
            or manifest.get('status') != 'complete' or manifest.get('contractVersion') != 1
            or manifest.get('fulfillmentHistoryVersion') != 1 or 'financialObjects' in manifest
            or manifest.get('dateBasis') != 'createdAt' or manifest.get('coverageScope') != 'selected_orders'
            or manifest.get('windowStart') != FLOOR or manifest.get('windowEnd') != claim['reportStart']
            or manifest.get('selectionFilter') != selection_filter(expected_ids)
            or manifest.get('orderCount') != len(expected_ids)
            or manifest.get('fulfillmentOrderCount') != len(expected_ids)):
        raise ValueError('Retained candidate capture identity mismatch')
    seen = set()
    def observe(order, captured):
        oid = shopify_id(order.get('id'), 'Order')
        if oid not in expected_ids or oid in seen:
            raise ValueError('Retained selected order mismatch')
        seen.add(oid)
    result = dict(manifest, completionUri='s3://' + BUCKET + '/' + key)
    verified = verify_manifest(s3, result, set(), fulfillment_observer=observe, ordinary=True)
    if seen != set(expected_ids):
        raise ValueError('Retained candidate capture is incomplete')
    return dict(completionKey=key, manifestSha256=hashlib.sha256(raw).hexdigest(),
                orderCount=len(seen), lineItemCount=manifest['lineItemCount'],
                fulfillmentCount=manifest['fulfillmentCount'], verified=True,
                rawFiles=verified['rawFiles'])


def selection_filter(ids):
    if not 1 <= len(ids) <= 50 or len(ids) != len(set(ids)):
        raise ValueError('Expected 1..50 unique selected orders')
    for oid in ids:
        shopify_id(oid, 'Order')
    return '(' + ' OR '.join('id:' + oid.rsplit('/', 1)[-1] for oid in ids) + ')'


class SelectedStorage:
    """Check exact coverage before forwarding the completion-manifest write."""
    def __init__(self, delegate, attempt_id, expected_ids, seen):
        self.delegate, self.attempt_id = delegate, attempt_id
        self.expected_ids, self.seen = set(expected_ids), seen
        self.completion = PREFIX + '_control/completed/' + attempt_id + '.json'

    def put(self, key, value, *args, **kwargs):
        if key == self.completion:
            if (self.seen != self.expected_ids or value.get('status') != 'complete'
                    or value.get('orderCount') != len(self.expected_ids)
                    or value.get('fulfillmentOrderCount') != len(self.expected_ids)):
                raise ValueError('Selected order IDs missing; completion publication refused')
        elif not re.fullmatch(re.escape(PREFIX) + r'received_date=\d{4}-\d{2}-\d{2}/'
                              + self.attempt_id + r'(?:-fulfillment)?-page-\d+\.json\.gz', key):
            raise ValueError('Refusing write outside selected capture artifacts')
        if kwargs.get('etag') is not None or kwargs.get('immutable', True) is not True:
            raise ValueError('Selected raw artifacts must remain immutable')
        return self.delegate.put(key, value, *args, **kwargs)


def run_chunks(config, storage, s3, api_factory, ids, report_start, summary_hash,
               expected_code_hash, directory, batch_size=50, max_chunks=None,
               reconcile_chunk=None, verify_existing_v2=False):
    if not 1 <= batch_size <= 50:
        raise ValueError('Batch size must be 1..50')
    if config['shop'] != SHOP or config['apiVersion'] != API_VERSION or config['prefix'] != PREFIX:
        raise ValueError('Unexpected source/storage scope')
    if config.get('fulfillmentHistoryEnabled') is not True and not verify_existing_v2:
        raise ValueError('Enable ongoing fulfillment capture first')
    identity_path = directory / 'capture_identity.json'
    if verify_existing_v2 and (not identity_path.is_file() or reconcile_chunk is not None):
        raise ValueError('v2 verification requires an existing capture run and only completed claims')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    expected = dict(version=1, shop=SHOP, apiVersion=API_VERSION, sourceSummarySha256=summary_hash,
                    candidateIdsSha256=digest(ids), candidateCount=len(ids), reportStart=report_start,
                    batchSize=batch_size, deployedFetchCodeSha256=expected_code_hash)
    if not verify_existing_v2:
        expected['selectionCriteriaVersion'] = SELECTION_CRITERIA_VERSION
    if identity_path.exists():
        if json.loads(identity_path.read_text()) != expected:
            raise ValueError('Capture run identity changed; use original source and parameters')
    else:
        local_write_new(identity_path, expected)
    chunks = [ids[start:start + batch_size] for start in range(0, len(ids), batch_size)]
    if reconcile_chunk is not None and not 1 <= reconcile_chunk <= len(chunks):
        raise ValueError('Reconciliation chunk is outside this run')
    results, new_chunks = [], 0
    for number, selected in enumerate(chunks, 1):
        path = directory / f'chunk-{number:06d}.json'
        claim = json.loads(path.read_text()) if path.exists() else None
        common = dict(chunk=number, identityHash=digest(expected), selectedIdsSha256=digest(selected), reportStart=report_start)
        if claim is not None and any(claim.get(k) != v for k, v in common.items()):
            raise ValueError('Local chunk identity changed')
        if claim is not None and claim.get('status') == 'complete':
            verified = verify_capture(s3, claim, selected)
            if verified != claim.get('result'):
                raise ValueError('Previously completed S3 capture changed')
            results.append(verified)
            continue
        if verify_existing_v2:
            raise ValueError('v2 verification cannot capture missing chunks or reconcile running claims; '
                             'review separately and use a new v3 run for new captures')
        if reconcile_chunk is not None:
            if number != reconcile_chunk:
                continue
            if claim is None or claim.get('status') != 'running':
                raise ValueError('Expected retained running claim for explicit reconciliation')
            verified = verify_capture(s3, claim, selected)
            complete_claim(path, claim, {**claim, 'status': 'complete', 'result': verified})
            return dict(status='reconciled', chunk=number, result=verified, newRawBatches=0)
        if claim is not None:
            raise ValueError('Prior running/ambiguous claim requires explicit review; no automatic recapture')
        if max_chunks is not None and new_chunks >= max_chunks:
            break
        attempt_id = uuid4().hex
        claim = dict(common, status='running', attemptId=attempt_id,
                     startedAt=stamp(datetime.now(timezone.utc)),
                     completionKey=PREFIX + '_control/completed/' + attempt_id + '.json')
        local_write_new(path, claim)
        seen = set()
        def observe(order):
            oid = shopify_id(order.get('id'), 'Order')
            if oid not in selected or oid in seen:
                raise ValueError('Unexpected or duplicate selected order; refuse publication')
            seen.add(oid)
        guard = SelectedStorage(storage, attempt_id, selected, seen)
        isolated = {**config, 'initialStart': FLOOR}
        # Fresh client/request budget per selected batch; no checkpoint is read or changed.
        api = api_factory()
        collect_batch(isolated, guard, api, parse_time(FLOOR), parse_time(report_start),
                      datetime.now(timezone.utc).replace(microsecond=0), attempt_id,
                      created=True, fulfillment=True, financial=False,
                      extra_filter=selection_filter(selected), fulfillment_observer=observe)
        verified = verify_capture(s3, claim, selected)
        complete_claim(path, claim, {**claim, 'status': 'complete', 'result': verified})
        results.append(verified); new_chunks += 1
        print(json.dumps({'stage': 'candidate_chunk_verified', 'chunk': number,
                          'orders': len(selected), 'completionKey': claim['completionKey']}), flush=True)
    result = dict(status='complete' if len(results) == len(chunks) else 'partial',
                  selectionCriteriaVersion=2 if verify_existing_v2 else SELECTION_CRITERIA_VERSION,
                  candidateCount=len(ids), capturedOrders=sum(v['orderCount'] for v in results),
                  totalChunks=len(chunks), verifiedChunks=len(results), newRawBatches=new_chunks,
                  sourceSummarySha256=summary_hash, batches=results,
                  newTables=0, iamChanges=0, checkpointWrites=0)
    if verify_existing_v2:
        result['coverage'] = 'Existing v2 captures verified only; additional v3 candidates are not covered'
        return result  # Preserve the original v2 audit and its completed claims.
    temporary = directory / 'summary.pending.json'
    temporary.write_text(json.dumps(result, sort_keys=True, indent=2))
    temporary.replace(directory / 'summary.json')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--boundary-summary', type=Path, required=True)
    parser.add_argument('--expected-code-sha256', required=True)
    parser.add_argument('--credentials-file', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True)
    parser.add_argument('--profile', default='dev')
    parser.add_argument('--batch-size', type=int, default=50)
    parser.add_argument('--max-chunks', type=int)
    parser.add_argument('--reconcile-chunk', type=int, help='Read/verify one retained completed S3 manifest for a running local claim; no new raw writes')
    parser.add_argument('--verify-existing-v2', action='store_true',
                        help='Read-only verification of completed claims from the original v2 capture run; no new capture or audit writes')
    args = parser.parse_args()
    if not 1 <= args.batch_size <= 50 or (args.max_chunks is not None and args.max_chunks < 1):
        parser.error('Invalid batch/chunk bound')
    ids, boundary, summary_hash = load_candidates(args.boundary_summary, args.verify_existing_v2)
    if args.verify_existing_v2 and (not (args.audit_dir / 'capture_identity.json').is_file()
                                    or args.reconcile_chunk is not None):
        raise ValueError('v2 verification requires the original capture directory and completed claims')
    if not args.apply:
        print(json.dumps({'status': 'preview', 'candidateCount': len(ids), 'reportStart': boundary,
                          'batchSize': args.batch_size, 'verificationOnly': args.verify_existing_v2,
                          'selectionCriteriaVersion': 2 if args.verify_existing_v2 else SELECTION_CRITERIA_VERSION,
                          'newTables': 0, 'iamChanges': 0, 'checkpointWrites': 0}))
        return
    import boto3
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    deployed = session.client('lambda').get_function_configuration(FunctionName=FUNCTION)
    if ((not args.verify_existing_v2 and deployed['CodeSha256'] != args.expected_code_sha256) or deployed['State'] != 'Active'
            or deployed['LastUpdateStatus'] != 'Successful'
            or deployed['Role'] != f'arn:aws:iam::{ACCOUNT}:role/{FUNCTION}-role'):
        raise ValueError('Unexpected deployed fetch identity/code')
    if not args.verify_existing_v2 and package()[1] != args.expected_code_sha256:
        raise ValueError('Local collection code differs from reviewed deployed fetch package')
    for name, value in deployed.get('Environment', {}).get('Variables', {}).items():
        if name.startswith('SHOPIFY_') or name in {'LANDING_BUCKET', 'LANDING_PREFIX', 'CHECKPOINT_KEY', 'COMPLETION_PREFIX', 'FULFILLMENT_HISTORY_ENABLED'}:
            os.environ[name] = value
    config = settings()
    s3 = session.client('s3')
    if s3.get_bucket_location(Bucket=BUCKET).get('LocationConstraint') != REGION:
        raise ValueError('Unexpected bucket region')
    storage = Storage(s3, config)
    before = storage.call('get_object', Key=config['checkpointKey'])['Body'].read()
    def api_factory():
        api = Shopify(config, None)
        api.authenticate(credentials(args.credentials_file))
        return api
    result = run_chunks(config, storage, s3, api_factory, ids, boundary, summary_hash,
                        args.expected_code_sha256, args.audit_dir, args.batch_size,
                        args.max_chunks, args.reconcile_chunk, args.verify_existing_v2)
    after = storage.call('get_object', Key=config['checkpointKey'])['Body'].read()
    # Scheduled ingestion may advance this concurrently; this helper never writes it.
    result['regularCheckpointUnchangedDuringRun'] = before == after
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except SafeTestError as error:
        print(json.dumps({'status': 'failed', 'stage': error.stage, 'code': error.code}))
        raise SystemExit(1) from None
