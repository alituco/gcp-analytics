"""Read-only raw-to-Neon fulfillment verification; sanitized local output only.

Requires complete, verified historical roots. Never invokes a Lambda, publishes
data, changes a checkpoint, or creates database objects. Metrics are diagnostic
candidates compared with Shopify's actual report, not an assertion of parity.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / 'infra/shopify-serving-sync'),
               str(ROOT / 'infra/shopify-fetch-orders'),
               str(ROOT / 'infra/shopify-fetch-orders/src')]
from database import connect
from ingestion import parse_time
from model import validate_fulfillment_history
from run_lambda_backfill import verify_manifest, FULFILLMENT_COUNTS

ACCOUNT, REGION, BUCKET = '377790490017', 'us-west-1', 'gcp-lake-dev'
PREFIX = 'raw/landing/shopify/dbac/'
SHOP, BRAND = 'dunn-brothers-coffee.myshopify.com', 'dunn_brothers'
FUNCTION = 'shopify_serving_sync_neondb'
HOST = 'ep-patient-haze-ad4bd8tz-pooler.c-2.us-east-1.aws.neon.tech'
API_VERSION = '2026-07'
START = datetime(2024, 1, 1, tzinfo=ZoneInfo('America/Chicago'))
END = datetime(2026, 10, 1, tzinfo=ZoneInfo('America/Chicago'))
COUNT_FIELDS = ('orderCount', 'lineItemCount', *FULFILLMENT_COUNTS,
                'rawFiles', 'compressedBytes', 'apiRequests', 'queryCost')


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                     allow_nan=False).encode()).hexdigest()


def read_manifest(s3, key):
    response = s3.get_object(Bucket=BUCKET, Key=key)
    with response['Body'] as stream:
        raw = stream.read(10_000_001)
    if len(raw) > 10_000_000:
        raise ValueError('Manifest exceeds bound')
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


class Captures:
    def __init__(self):
        self.expected = {}

    def add(self, history, captured):
        oid = history.get('id')
        if not isinstance(oid, str) or not re.fullmatch(r'gid://shopify/Order/\d+', oid):
            raise ValueError('Invalid captured order identity')
        captured = parse_time(captured)
        validate_fulfillment_history(dict(order_id=oid.rsplit('/', 1)[-1],
            fulfillment_history_version=1, fulfillment_captured_at=captured,
            fulfillment_history=history))
        candidate = (captured, digest(history))
        previous = self.expected.get(oid)
        if previous and candidate[0] == previous[0] and candidate[1] != previous[1]:
            raise ValueError('Conflicting source captures at the same time')
        if previous is None or candidate[0] > previous[0]:
            self.expected[oid] = candidate


def verify_root(s3, run_id, captures):
    if not re.fullmatch(r'[0-9a-f]{32}', run_id):
        raise ValueError('Invalid historical run ID')
    key = PREFIX + '_backfills/' + run_id + '/manifest.json'
    root, checksum = read_manifest(s3, key)
    if (root.get('schemaVersion') != 1 or root.get('status') != 'complete'
            or root.get('verified') is not True or root.get('runId') != run_id
            or root.get('shop') != SHOP or root.get('apiVersion') != API_VERSION
            or root.get('fulfillmentHistoryVersion') != 1
            or root.get('dateBasis') != 'createdAt' or root.get('timezone') != 'America/Chicago'
            or parse_time(root.get('windowStart')) != START
            or parse_time(root.get('windowEnd')) != END
            or not isinstance(root.get('batches'), list) or not root['batches']):
        raise ValueError('Complete January 2024 through September 2026 root required')
    seen_orders, seen_keys, totals = set(), set(), {}
    boundary = root['windowStart']
    for batch in root['batches']:
        chunk_key = batch['completionKey']
        if (batch['windowStart'] != boundary or chunk_key in seen_keys
                or not chunk_key.startswith(PREFIX + '_backfills/' + run_id + '/completed/')):
            raise ValueError('Noncontiguous or duplicate historical batch')
        boundary = batch['windowEnd']; seen_keys.add(chunk_key)
        manifest, _ = read_manifest(s3, chunk_key)
        if (any(manifest.get(field) != root.get(field)
                for field in ('shop', 'apiVersion', 'dateBasis', 'fulfillmentHistoryVersion'))
                or manifest.get('windowStart') != batch['windowStart']
                or manifest.get('windowEnd') != batch['windowEnd']):
            raise ValueError('Historical chunk identity mismatch')
        verified = verify_manifest(s3, dict(manifest, backfillId=run_id,
            completionUri='s3://' + BUCKET + '/' + chunk_key), seen_orders,
            fulfillment_observer=captures.add)
        if verified != batch:
            raise ValueError('Root batch disagrees with verified raw artifacts')
        for field in COUNT_FIELDS:
            if field in verified:
                totals[field] = totals.get(field, 0) + verified[field]
    if boundary != root['windowEnd'] or any(root.get(k) != v for k, v in totals.items()):
        raise ValueError('Root total or range mismatch')
    return dict(kind='historical', manifestKey=key, manifestSha256=checksum,
                verifiedBatches=len(seen_keys), distinctOrders=len(seen_orders),
                cohortOrderIdsSha256=digest(sorted(seen_orders)), **totals)


def verify_ordinary(s3, key, captures):
    if not re.fullmatch(re.escape(PREFIX) + r'_control/completed/[0-9a-f]{32}\.json', key):
        raise ValueError('Unexpected ordinary completion location')
    manifest, checksum = read_manifest(s3, key)
    if (manifest.get('status') != 'complete' or manifest.get('shop') != SHOP
            or manifest.get('apiVersion') != API_VERSION
            or manifest.get('fulfillmentHistoryVersion') != 1):
        raise ValueError('Complete enriched ordinary manifest required')
    seen = set()
    verified = verify_manifest(s3, dict(manifest, completionUri='s3://' + BUCKET + '/' + key),
                               seen, fulfillment_observer=captures.add, ordinary=True)
    return dict(kind='ordinary', manifestSha256=checksum,
                cohortOrderIdsSha256=digest(sorted(seen)), **verified), seen


def verify_older(s3, summary_path, captures):
    summary = json.loads(summary_path.read_text())
    identity = json.loads((summary_path.parent / 'capture_identity.json').read_text())
    if (summary.get('status') != 'complete' or summary.get('candidateCount') != summary.get('capturedOrders')
            or summary.get('verifiedChunks') != summary.get('totalChunks')
            or identity.get('candidateCount') != summary.get('candidateCount')
            or identity.get('sourceSummarySha256') != summary.get('sourceSummarySha256')
            or identity.get('shop') != SHOP or identity.get('apiVersion') != API_VERSION
            or parse_time(identity.get('reportStart')) != START
            or not isinstance(summary.get('batches'), list)
            or len(summary['batches']) != summary['totalChunks']):
        raise ValueError('Complete verified older-order capture summary required')
    results, seen = [], set()
    for batch in summary['batches']:
        result, ids = verify_ordinary(s3, batch['completionKey'], captures)
        if (batch.get('verified') is not True or ids & seen
                or batch.get('manifestSha256') != result['manifestSha256']
                or any(batch.get(k) != result[k] for k in
                       ('orderCount', 'lineItemCount', 'fulfillmentCount', 'rawFiles'))):
            raise ValueError('Older capture disagrees with verified raw artifacts')
        seen.update(ids); results.append(result)
    if len(seen) != summary['candidateCount'] or digest(sorted(seen)) != identity.get('candidateIdsSha256'):
        raise ValueError('Older candidate coverage mismatch')
    return dict(kind='older_candidates', verifiedBatches=len(results), distinctOrders=len(seen),
                sourceSummarySha256=summary['sourceSummarySha256'],
                cohortOrderIdsSha256=digest(sorted(seen)), batches=results)


def compare_rows(expected, rows):
    counts = dict(expectedOrders=len(expected), exactCaptures=0, newerValidatedCaptures=0,
                  missingOrders=0, unknownCaptures=0, olderCaptures=0,
                  invalidCaptures=0, sameTimeDifferentJson=0)
    seen = set()
    for row in rows:
        oid = 'gid://shopify/Order/' + row['order_id']
        if oid not in expected or oid in seen:
            raise ValueError('Unexpected or duplicate database order')
        seen.add(oid)
        if row['fulfillment_history_version'] is None:
            counts['unknownCaptures'] += 1; continue
        try:
            validate_fulfillment_history(row)
        except (ValueError, TypeError, KeyError):
            counts['invalidCaptures'] += 1; continue
        captured = row['fulfillment_captured_at']
        if not isinstance(captured, datetime) or captured.tzinfo is None:
            counts['invalidCaptures'] += 1; continue
        wanted_time, wanted_hash = expected[oid]
        if captured < wanted_time:
            counts['olderCaptures'] += 1
        elif captured > wanted_time:
            counts['newerValidatedCaptures'] += 1
        elif digest(row['fulfillment_history']) != wanted_hash:
            counts['sameTimeDifferentJson'] += 1
        else:
            counts['exactCaptures'] += 1
    counts['missingOrders'] = len(expected) - len(seen)
    counts['verified'] = counts['exactCaptures'] + counts['newerValidatedCaptures'] == len(expected)
    counts['allCapturesExactlyMatchedToProvidedRaw'] = counts['exactCaptures'] == len(expected)
    counts['newerCaptureValidationScope'] = (
        'Complete structure and newer timestamp; newer raw source is not matched by this check')
    return counts


def report_baseline(path):
    report = json.loads(path.read_text())
    if (report.get('status') != 'complete' or report.get('shop') != SHOP
            or report.get('apiVersion') != API_VERSION or report.get('shopTimezone') != 'America/Chicago'
            or report.get('report', {}).get('parseErrors') != []):
        raise ValueError('Successful same-shop Shopify report required')
    expected_query = ("FROM fulfillments SHOW orders_fulfilled, orders_shipped, orders_delivered "
        "TIMESERIES month WITH TOTALS, TIMEZONE 'America/Chicago' "
        "SINCE 2024-01-01 UNTIL 2026-09-30 ORDER BY month ASC")
    if ' '.join(report.get('query', '').split()) != expected_query:
        raise ValueError('Shopify report period or metric contract mismatch')
    rows = report['report']['tableData']['rows']
    months = {f'{year}-{month:02d}-01' for year in (2024, 2025, 2026)
              for month in range(1, 13 if year < 2026 else 10)}
    if len(rows) != 33 or {r['month'] for r in rows} != months:
        raise ValueError('Incomplete monthly report')
    totals = {}
    for metric in ('orders_fulfilled', 'orders_shipped', 'orders_delivered'):
        values = {int(r[metric + '__totals']) for r in rows}
        if len(values) != 1 or min(values) < 0 or any(int(r[metric]) < 0 for r in rows):
            raise ValueError('Invalid report totals')
        totals[metric] = values.pop()
    return dict(capturedAt=report['capturedAt'], periodTotals=totals, monthlyRows=rows)


def database_readback(url, captures):
    if urlsplit(url).hostname != HOST or urlsplit(url).path != '/neondb':
        raise ValueError('Unexpected database')
    conn = connect(url)
    try:
        cur = conn.cursor()
        cur.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
        cur.execute("SET LOCAL statement_timeout='60s'")
        rows = []
        ids = sorted(oid.rsplit('/', 1)[-1] for oid in captures.expected)
        for offset in range(0, len(ids), 500):
            cur.execute('''SELECT order_id, fulfillment_history_version,
                fulfillment_captured_at, fulfillment_history FROM serving.shopify_orders
                WHERE brand_id=%s AND shop_domain=%s AND order_id=ANY(%s)''',
                (BRAND, SHOP, ids[offset:offset + 500]))
            fields = [c[0] for c in cur.description]
            rows.extend(dict(zip(fields, row)) for row in cur.fetchall())
        comparison = compare_rows(captures.expected, rows)
        source = ROOT / 'infra/shopify-serving-sync/fulfillment_reconciliation.sql'
        sql = '\n'.join(line for line in source.read_text().splitlines()
                        if not line.lstrip().startswith('--'))
        statements = [q.strip() for q in sql.split(';') if q.strip()]
        if len(statements) != 2 or any(not re.match(r'^(SELECT|WITH)\b', q) for q in statements):
            raise ValueError('Unexpected diagnostic SQL')
        results = {}
        for label, query in zip(('coverage', 'metricCandidates'), statements):
            cur.execute(query)
            fields = [c[0] for c in cur.description]
            results[label] = [dict(zip(fields, row)) for row in cur.fetchall()]
        return dict(comparison=comparison, **results)
    finally:
        conn.rollback(); conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--expected-serving-code-sha256', required=True)
    parser.add_argument('--older-summary', type=Path, required=True)
    parser.add_argument('--ordinary-manifest-key', action='append', default=[])
    parser.add_argument('--reference-report', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True)
    parser.add_argument('--profile', default='dev')
    args = parser.parse_args()
    args.audit_dir.mkdir(parents=True, mode=0o700, exist_ok=False)
    baseline = report_baseline(args.reference_report)
    import boto3
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    lam, s3 = session.client('lambda'), session.client('s3')
    if s3.get_bucket_location(Bucket=BUCKET).get('LocationConstraint') != REGION:
        raise ValueError('Unexpected source bucket region')
    def configuration():
        config = lam.get_function_configuration(FunctionName=FUNCTION)
        env = config.get('Environment', {}).get('Variables', {})
        if (config.get('CodeSha256') != args.expected_serving_code_sha256
                or config.get('State') != 'Active' or config.get('LastUpdateStatus') != 'Successful'
                or env.get('FULFILLMENT_HISTORY_ENABLED') != 'true' or env.get('SYNC_ENABLED') != 'true'):
            raise ValueError('Unexpected serving code or processing gates')
        return env['DATABASE_URL']
    url = configuration()
    captures = Captures()
    cohorts = [verify_root(s3, args.run_id, captures), verify_older(s3, args.older_summary, captures)]
    for key in args.ordinary_manifest_key:
        result, _ = verify_ordinary(s3, key, captures)
        cohorts.append(result)
    readback = database_readback(url, captures)
    if configuration() != url:
        raise ValueError('Serving database configuration changed during verification')
    totals = {r['metric']: r['distinct_orders'] for r in readback['metricCandidates'] if r['period'] == 'TOTAL'}
    pairs = {'orders_with_successful_fulfillment_created': 'orders_fulfilled',
             'orders_with_successful_or_cancelled_fulfillment_created': 'orders_fulfilled',
             'orders_with_successful_fulfillment_in_transit': 'orders_shipped',
             'orders_with_successful_fulfillment_delivered': 'orders_delivered'}
    deltas = {candidate: dict(candidateCount=totals[candidate],
                    shopifyCount=baseline['periodTotals'][actual],
                    candidateMinusShopify=totals[candidate] - baseline['periodTotals'][actual])
              for candidate, actual in pairs.items()}
    record = dict(version=1, verifiedAt=datetime.now(timezone.utc).isoformat(),
        captureCoverageVerified=readback['comparison']['verified'],
        metricParityClaimed=False, servingCodeSha256=args.expected_serving_code_sha256,
        cohorts=cohorts, readback=readback, shopifyReport=baseline, diagnosticDeltas=deltas,
        awsWrites=0, databaseWrites=0, shopifyMutations=0)
    path = args.audit_dir / 'verification.json'
    path.write_text(json.dumps(record, indent=2, default=str, sort_keys=True))
    print(json.dumps(dict(artifact=str(path), captureCoverageVerified=record['captureCoverageVerified'],
                         comparison=readback['comparison'], diagnosticDeltas=deltas)))
    if not record['captureCoverageVerified']:
        raise SystemExit(2)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Never print source bodies, tracking data, access tokens or database URLs.
        raise SystemExit('Fulfillment verification failed: ' + type(error).__name__) from None
