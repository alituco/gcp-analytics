"""Read-only Shopify boundary audit; local artifacts only, no AWS mutations.

Scan orders created before the reporting boundary using lightweight fulfillment
summaries. Select candidates for the existing full-capture path; this audit does
not claim to recover every historical shipment event on excluded older orders.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shlex
import sys
import time
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'infra/shopify-fetch-orders/src'))
from ingestion import Shopify, connection, parse_time, stamp
from shopify_api import SafeTestError

SHOP = 'dunn-brothers-coffee.myshopify.com'
API_VERSION = '2026-07'
SELECTION_CRITERIA_VERSION = 3
QUERY = '''query OlderOrderBoundary($first: Int!, $after: String, $query: String!) {
  orders(first:$first, after:$after, sortKey:CREATED_AT, query:$query) {
    nodes { id createdAt updatedAt displayFulfillmentStatus cancelledAt requiresShipping
      fulfillmentsCount {count precision}
      fulfillments(first:250) {id createdAt updatedAt inTransitAt deliveredAt status displayStatus}
    }
    pageInfo {hasNextPage endCursor}
  }
}'''
COUNT_QUERY = '''query OlderOrderBoundaryCount($query:String!) {
  ordersCount(query:$query, limit:null) {count precision}
}'''
SHIPMENT_ACTIVE = {'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'ATTEMPTED_DELIVERY',
                   'READY_FOR_PICKUP', 'CONFIRMED', 'LABEL_PRINTED', 'LABEL_PURCHASED'}


def fail(code):
    raise SafeTestError('older_order_boundary', code)


def credentials(path):
    # Read only recognized keys; no shell execution or environment interpolation.
    result = {}
    for raw in path.read_text().splitlines():
        match = re.fullmatch(r'\s*(?:export\s+)?(SHOPIFY_CLIENT_ID|SHOPIFY_CLIENT_SECRET|SHOPIDY_SECRET)\s*=\s*(.*?)\s*', raw)
        if match:
            try:
                pieces = shlex.split(match[2], comments=True)
            except ValueError:
                fail('INVALID_CREDENTIAL_FORMAT')
            if len(pieces) != 1 or not pieces[0] or match[1] in result:
                fail('INVALID_CREDENTIAL_FORMAT')
            result[match[1]] = pieces[0]
    values = result.get('SHOPIFY_CLIENT_ID'), result.get('SHOPIFY_CLIENT_SECRET') or result.get('SHOPIDY_SECRET')
    if not all(values):
        fail('CREDENTIALS_MISSING')
    return values


def identity(value, kind):
    if not isinstance(value, str) or not re.fullmatch(r'gid://shopify/' + kind + r'/\d+', value):
        fail('INVALID_IDENTIFIER')
    return value


def inspect_order(order, boundary):
    """Conservative date/open-work candidates, without assuming event completeness."""
    identity(order.get('id'), 'Order')
    if parse_time(order.get('createdAt')) >= boundary:
        fail('ORDER_OUTSIDE_BOUNDARY')
    parse_time(order.get('updatedAt'))
    if type(order.get('requiresShipping')) is not bool or not isinstance(order.get('displayFulfillmentStatus'), str):
        fail('INCOMPLETE_ORDER_STATUS')
    if 'cancelledAt' not in order:
        fail('INCOMPLETE_ORDER_STATUS')
    if order['cancelledAt'] is not None:
        parse_time(order['cancelledAt'])
    records, count = order.get('fulfillments'), order.get('fulfillmentsCount')
    if (not isinstance(records, list) or not isinstance(count, dict)
            or type(count.get('count')) is not int or count.get('precision') != 'EXACT'
            or count['count'] != len(records)):
        fail('INCOMPLETE_FULFILLMENT_SUMMARY')
    seen, reasons = set(), set()
    if order['cancelledAt'] is None and order['requiresShipping'] and order['displayFulfillmentStatus'] not in {'FULFILLED', 'RESTOCKED'}:
        reasons.add('outstanding_order')
    for f in records:
        fid = identity(f.get('id'), 'Fulfillment')
        if fid in seen:
            fail('DUPLICATE_FULFILLMENT')
        seen.add(fid)
        if not isinstance(f.get('status'), str) or 'displayStatus' not in f:
            fail('INCOMPLETE_FULFILLMENT_STATUS')
        dates = {}
        for field in ('createdAt', 'updatedAt', 'inTransitAt', 'deliveredAt'):
            if field not in f or (field in {'createdAt', 'updatedAt'} and f[field] is None):
                fail('INCOMPLETE_FULFILLMENT_DATES')
            dates[field] = parse_time(f[field]) if f[field] is not None else None
            if dates[field] is not None and dates[field] >= boundary:
                reasons.add({'createdAt': 'fulfillment_created_in_reporting_period',
                             'updatedAt': 'fulfillment_updated_in_reporting_period',
                             'inTransitAt': 'shipment_in_transit_in_reporting_period',
                             'deliveredAt': 'shipment_delivered_in_reporting_period'}[field])
        # Cancelling an order does not prove an existing physical shipment has
        # stopped. Require the same explicit shipment evidence for both cases;
        # a historical SUCCESS with no delivery confirmation alone is not enough.
        if (order['requiresShipping']
                and f['status'] not in {'CANCELLED', 'ERROR', 'FAILURE'} and dates['deliveredAt'] is None
                and f['displayStatus'] != 'DELIVERED'
                and (dates['inTransitAt'] is not None or f['status'] in {'OPEN', 'PENDING'}
                     or f['displayStatus'] in SHIPMENT_ACTIVE)):
            reasons.add('outstanding_shipment')
    return sorted(reasons)


def exact_count(payload):
    value = (payload.get('data') or {}).get('ordersCount')
    if (not isinstance(value, dict) or type(value.get('count')) is not int
            or value['count'] < 0 or value.get('precision') != 'EXACT'):
        fail('INEXACT_ORDER_COUNT')
    return value['count']


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def write_new(path, value):
    # A completed page is immutable. A partial local write is never silently reused.
    data = json.dumps(value, sort_keys=True, indent=2).encode()
    with path.open('xb') as stream:
        stream.write(data)


def audit(api, directory, boundary, max_pages=500, page_size=100):
    existing_summary = directory / 'summary.json'
    if (existing_summary.exists() and
            json.loads(existing_summary.read_text()).get('selectionCriteriaVersion') != SELECTION_CRITERIA_VERSION):
        fail('SELECTION_CRITERIA_CHANGED_USE_SEPARATE_AUDIT_DIRECTORY')
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    query = "created_at:<'" + stamp(boundary) + "'"
    identity_record = dict(version=1, shop=SHOP, apiVersion=API_VERSION,
                           reportStart=stamp(boundary), pageSize=page_size, query=query,
                           queryHash=digest(QUERY))
    metadata_path = directory / 'audit_identity.json'
    if metadata_path.exists():
        metadata = json.loads(metadata_path.read_text())
        if any(metadata.get(k) != value for k, value in identity_record.items()):
            fail('AUDIT_IDENTITY_CHANGED')
    else:
        metadata = dict(identity_record, startedAt=stamp(datetime.now(timezone.utc)),
                        initialOrderCount=exact_count(api.query(COUNT_QUERY, {'query': query})))
        write_new(metadata_path, metadata)
    after, seen_orders, seen_cursors, candidates, page_count = None, set(), set(), [], 0
    total_cost, query_seconds, fulfillment_count = 0, 0.0, 0
    complete = False
    def consume(record):
        nonlocal after, page_count, total_cost, query_seconds, fulfillment_count, complete
        if record.get('page') != page_count + 1 or record.get('after') != after or record.get('identityHash') != digest(metadata):
            fail('PAGE_IDENTITY_MISMATCH')
        payload = record['response']
        if digest(payload) != record.get('responseHash') or payload.get('errors'):
            fail('PAGE_INTEGRITY_MISMATCH')
        orders, cursor = connection((payload.get('data') or {}).get('orders'), seen_orders)
        if len(orders) > page_size or (cursor is not None and cursor in seen_cursors):
            fail('INVALID_PAGE_OR_CURSOR')
        for order in orders:
            reasons = inspect_order(order, boundary)
            fulfillment_count += len(order['fulfillments'])
            if reasons:
                candidates.append(dict(orderId=order['id'], orderUpdatedAt=order['updatedAt'],
                                       orderCreatedAt=order['createdAt'], reasons=reasons))
        if cursor is not None:
            seen_cursors.add(cursor)
        after, complete = cursor, cursor is None
        page_count += 1
        total_cost += payload.get('extensions', {}).get('cost', {}).get('actualQueryCost', 0) or 0
        query_seconds += record['querySeconds']
    pages = sorted(directory.glob('page-*.json'))
    for page in pages:
        if complete:
            fail('PAGE_AFTER_END_OF_SCAN')
        consume(json.loads(page.read_text()))
    for _ in range(max_pages):
        if complete:
            break
        started = time.monotonic()
        response = api.query(QUERY, {'query': query, 'first': page_size, 'after': after})
        record = dict(page=page_count + 1, after=after, identityHash=digest(metadata),
                      querySeconds=round(time.monotonic() - started, 6),
                      capturedAt=stamp(datetime.now(timezone.utc)), response=response, responseHash=digest(response))
        # Validate before retaining this page; an invalid API result cannot advance the audit.
        consume(record)
        write_new(directory / f'page-{page_count:06d}.json', record)
        if page_count % 25 == 0:
            print(json.dumps({'stage': 'boundary_progress', 'pages': page_count,
                              'orders': len(seen_orders), 'candidates': len(candidates)}), flush=True)
    final_count = exact_count(api.query(COUNT_QUERY, {'query': query})) if complete else None
    summary = dict(version=1, selectionCriteriaVersion=SELECTION_CRITERIA_VERSION,
        shop=SHOP, apiVersion=API_VERSION, reportStart=stamp(boundary),
        auditedAt=stamp(datetime.now(timezone.utc)), status='complete' if complete else 'partial',
        pages=page_count, orderCount=len(seen_orders), fulfillmentCount=fulfillment_count,
        initialOrderCount=metadata['initialOrderCount'], finalOrderCount=final_count,
        cohortCountsMatch=complete and metadata['initialOrderCount'] == final_count == len(seen_orders),
        candidateCount=len(candidates), candidates=candidates,
        actualQueryCost=total_cost, querySeconds=round(query_seconds, 3),
        coverage='Older orders with reporting-period fulfillment/shipment dates or evidence of outstanding work; excluded-order shipment events were not read',
        awsWrites=0, shopifyMutations=0)
    # Summary is derived and replaceable; immutable pages are the resume evidence.
    temporary = directory / 'summary.pending.json'
    temporary.write_text(json.dumps(summary, sort_keys=True, indent=2))
    temporary.replace(directory / 'summary.json')
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run-audit', action='store_true')
    parser.add_argument('--credentials-env', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True)
    parser.add_argument('--report-start', default='2024-01-01', help='Store-local reporting start, inclusive')
    parser.add_argument('--max-pages', type=int, default=500, help='New pages this invocation; rerun same directory to resume')
    parser.add_argument('--page-size', type=int, default=100, choices=(25, 100, 250))
    args = parser.parse_args()
    if not 1 <= args.max_pages <= 500:
        parser.error('--max-pages must be 1..500')
    try:
        boundary = datetime.strptime(args.report_start, '%Y-%m-%d').replace(tzinfo=ZoneInfo('America/Chicago')).astimezone(timezone.utc)
    except ValueError:
        parser.error('Expected YYYY-MM-DD reporting start')
    if not args.run_audit:
        print(json.dumps({'status': 'preview', 'shop': SHOP, 'reportStart': stamp(boundary),
                          'pageSize': args.page_size, 'maxNewPages': args.max_pages,
                          'awsWrites': 0, 'shopifyMutations': 0}))
        return
    try:
        api = Shopify({'shop': SHOP, 'apiVersion': API_VERSION, 'maxApiRequests': 1200}, None)
        api.authenticate(credentials(args.credentials_env))
        result = audit(api, args.audit_dir, boundary, args.max_pages, args.page_size)
        print(json.dumps({k: v for k, v in result.items() if k != 'candidates'}, sort_keys=True))
        if result['status'] == 'complete' and not result['cohortCountsMatch']:
            raise SystemExit('Boundary cohort count changed; review before selecting complete coverage')
    except SafeTestError as error:
        print(json.dumps({'status': 'failed', 'stage': error.stage, 'code': error.code}))
        raise SystemExit(1) from None


if __name__ == '__main__': main()
