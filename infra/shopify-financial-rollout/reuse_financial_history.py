"""Bridge verified saved sales histories into new existing-table publications.

Planning is local. Cached decoded inputs must originate from read_capture() or
an equivalent checksum-verified inventory. New artifacts retain the original
capture timestamps, parent versions and financial cursor variables. Completed
historical manifests and their publication/control state are never overwritten.
"""
import copy
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import sys

BRONZE = Path(__file__).resolve().parents[1] / 'shopify-raw-to-bronze'
sys.path.insert(0, str(BRONZE))
from financial_snapshots import has_history, convert_histories, VERSION
from schema import ORDERS, ITEMS, merge_sql
from transform import SHOP, convert, timestamp, identifier

ACCOUNT, REGION, BUCKET = '377790490017', 'us-west-1', 'gcp-lake-dev'
RAW = 'raw/landing/shopify/dbac/'
MANIFEST = re.compile(re.escape(RAW) + r'(?:_control/completed/|_backfills/[a-f0-9]{32}/completed/)[a-f0-9]{32}\.json')


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


def utc(value):
    if not isinstance(value, str):
        raise ValueError('UTC timestamp text required')
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None:
        raise ValueError('Timestamp timezone required')
    return result.astimezone(timezone.utc)


def stamp(value):
    return value.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def read_capture(storage, key):
    """Read and checksum-verify a source before creating a decoded local cache."""
    if not MANIFEST.fullmatch(key):
        raise ValueError('Expected a historical or incremental completion key')
    raw, _ = storage.read(key)
    manifest = json.loads(raw)
    if not has_history(manifest):
        raise ValueError('Source has no complete financial history')
    pages, seen, size = [], set(), 0
    for obj in manifest['objects'] + manifest['financialObjects']:
        if obj['key'] in seen or not obj['key'].startswith(manifest['prefix']):
            raise ValueError('Duplicate or out-of-scope source artifact')
        seen.add(obj['key'])
        body, _ = storage.read(obj['key'])
        if len(body) != obj['bytes'] or hashlib.sha256(body).hexdigest() != obj['sha256']:
            raise ValueError('Historical raw integrity mismatch')
        with gzip.GzipFile(fileobj=io.BytesIO(body)) as stream:
            unpacked = stream.read(20_000_001)
        size += len(unpacked)
        if len(unpacked) > 20_000_000 or size > 50_000_000:
            raise ValueError('Historical source decompression bound exceeded')
        pages.append((obj['key'], json.loads(unpacked)))
    capture = dict(manifest_key=key, manifest=manifest,
                   manifest_hash=hashlib.sha256(raw).hexdigest(), pages=pages)
    validate_capture(capture)
    return capture


def validate_capture(capture):
    """Validate the source contract again after reading an immutable local cache."""
    key, manifest, pages = capture['manifest_key'], capture['manifest'], capture['pages']
    if (not MANIFEST.fullmatch(key) or not re.fullmatch('[a-f0-9]{64}', capture['manifest_hash'])
            or manifest.get('status') != 'complete' or manifest.get('shop') != SHOP
            or manifest.get('contractVersion') != 1 or not has_history(manifest)):
        raise ValueError('Invalid verified financial source')
    prefix = RAW if '/_control/' in key else key.split('completed/')[0]
    expected = prefix + ('_control/completed/' if prefix == RAW else 'completed/') + manifest['runId'] + '.json'
    if manifest['prefix'] != prefix or expected != key:
        raise ValueError('Source completion identity mismatch')
    expected_objects = {obj['key'] for obj in manifest['objects'] + manifest['financialObjects']}
    if len(expected_objects) != len(manifest['objects']) + len(manifest['financialObjects']):
        raise ValueError('Duplicate source artifact inventory')
    if len(pages) != len(expected_objects) or {page[0] for page in pages} != expected_objects:
        raise ValueError('Decoded source artifact inventory mismatch')
    for obj_key, env in pages:
        kind = env.get('kind')
        suffix = r'-financial-page-\d+\.json\.gz' if kind in {'financial_sales', 'financial_agreements'} else r'-page-\d+\.json\.gz'
        if (kind not in {'orders', 'line_items', 'financial_sales', 'financial_agreements'}
                or not re.fullmatch(re.escape(prefix) + r'received_date=\d{4}-\d{2}-\d{2}/' + manifest['runId'] + suffix, obj_key)
                or env.get('prefix') != prefix
                or env.get('dateBasis', 'updatedAt') != manifest.get('dateBasis', 'updatedAt')):
            raise ValueError('Invalid decoded source artifact identity')
    now = timestamp(manifest['windowEnd'])
    orders, items = convert(manifest, key, pages, now)
    histories = convert_histories(manifest, key, pages, orders)
    return orders, items, histories


def merge_count(table, rows):
    """Use the same row and SQL-byte limits as the deployed existing-table worker."""
    offset, count = 0, 0
    while offset < len(rows):
        size = min(100, len(rows) - offset)
        while True:
            try:
                merge_sql(table, rows[offset:offset + size], partition_scoped=True,
                          include_fulfillments=False, include_financials=True)
                break
            except ValueError as error:
                if 'SQL size limit' not in str(error) or size == 1:
                    raise
                size //= 2
        offset += size
        count += 1
    return count


def compact_pages(pages):
    """Combine only initial order pages with exactly the same capture timestamp.

    The deployed normalizer obtains each order/item timestamp from its envelope.
    Financial continuations keep their original variables and ordering. A merged
    page is explicitly assembled data, with every original query, object and
    response metadata retained in provenance rather than a fabricated API page.
    """
    result, groups = [], {}
    for env in pages:
        if env['kind'] != 'orders':
            result.append(env)
            continue
        captured = env['capturedAt']
        if captured not in groups:
            groups[captured] = []
            result.append(groups[captured])
        groups[captured].append(env)
    packed = []
    for entry in result:
        if not isinstance(entry, list):
            packed.append(entry)
            continue
        if len(entry) == 1:
            packed.append(entry[0])
            continue
        merged = copy.deepcopy(entry[0])
        nodes, lineage, queries = [], [], []
        for original in entry:
            page = original['response']['data']['orders']
            nodes.extend(page['nodes'])
            lineage.append(dict(original['reuseProvenance'],
                orderIds=[identifier(node['id'], 'Order') for node in page['nodes']]))
            queries.append(dict(originalObjectKey=original['reuseProvenance']['originalObjectKey'],
                **original['queryProvenance'],
                originalOrdersMetadata={name: value for name, value in page.items() if name != 'nodes'},
                originalResponseMetadata={name: value for name, value in original['response'].items() if name != 'data'}))
        merged.update(variables=None,
            reuseProvenance=dict(capturedAt=merged['capturedAt'], originals=lineage),
            queryProvenance=dict(originals=queries))
        merged['response'] = dict(data=dict(orders=dict(nodes=nodes,
            pageInfo=dict(hasNextPage=False, endCursor=None))))
        packed.append(merged)
    return packed


@dataclass
class BridgePlan:
    manifest_key: str
    manifest: dict
    objects: list
    summary: dict


def prepare_bridge(captures, selected_by_source, *, run_seed, now,
                   expected_order_versions=None, compact_order_pages=True):
    """Build a bounded financial-only cohort from several verified saved batches.

    selected_by_source maps completion keys to explicitly chosen order IDs.
    expected_order_versions optionally requires each historical parent version
    to equal the current order version, avoiding unnecessary stale publications.
    Same-timestamp initial-page compaction permits larger cohorts within the
    existing 100-page limit. False retains the previous artifact identity/layout.
    """
    if not isinstance(run_seed, str) or not run_seed or len(run_seed) > 256:
        raise ValueError('Stable nonempty bridge run seed required')
    moment = utc(now)
    by_key = {capture['manifest_key']: capture for capture in captures}
    if len(by_key) != len(captures) or not selected_by_source or not set(selected_by_source) <= set(by_key):
        raise ValueError('Unique selected source captures required')
    if type(compact_order_pages) is not bool:
        raise ValueError('Boolean order-page compaction option required')
    selections, parent_ids, selected_orders, selected_items, histories, raw_pages = [], set(), [], [], {}, []
    api_versions, coverage_starts = set(), []
    for key in sorted(selected_by_source):
        selected = selected_by_source[key]
        ids = {str(value) for value in selected}
        if not ids or any(not value.isdigit() for value in ids) or len(ids) != len(selected):
            raise ValueError('Unique numeric selected order IDs required')
        capture = by_key[key]
        orders, items, financial = validate_capture(capture)
        order_map = {order['order_id']: order for order in orders}
        if not ids <= set(order_map) or ids & parent_ids:
            raise ValueError('Missing or duplicate selected source order')
        for oid in sorted(ids):
            order = order_map[oid]
            if expected_order_versions is not None and (
                    oid not in expected_order_versions
                    or timestamp(expected_order_versions[oid]) != order['updated_at']):
                raise ValueError('Saved financial parent does not match current order: ' + oid)
            selected_orders.append(order)
            histories[oid] = financial[oid]
        selected_items.extend(item for item in items if item['order_id'] in ids)
        parent_ids |= ids
        manifest = capture['manifest']
        api_versions.add(manifest['apiVersion'])
        if manifest.get('coverageStart'):
            coverage_starts.append(manifest['coverageStart'])
        selections.append(dict(manifest_key=key, manifest_hash=capture['manifest_hash'],
                               order_ids=sorted(ids)))
        for obj_key, original in capture['pages']:
            env = copy.deepcopy(original)
            data, kind = env['response']['data'], env['kind']
            if kind == 'orders':
                data['orders']['nodes'] = [node for node in data['orders']['nodes']
                                           if identifier(node['id'], 'Order') in ids]
                if not data['orders']['nodes']:
                    continue
            elif identifier(data['order']['id'], 'Order') not in ids:
                continue
            env['reuseProvenance'] = dict(originalManifestKey=key, originalManifestHash=capture['manifest_hash'],
                originalObjectKey=obj_key, originalRunId=manifest['runId'])
            # Stored cursor variables remain exact; this is an assembled reuse,
            # not a new Shopify response to the original order-page query.
            env['queryProvenance'] = dict(originalQuery=env.get('query'), originalVariables=env.get('variables'))
            env.update(query=None, responseFormat='reused_verified_financial_page')
            raw_pages.append(env)
    if len(api_versions) != 1 or not 0 < len(parent_ids) <= 1000:
        raise ValueError('Bridge requires one API version and 1-1000 selected orders')
    created = [utc(order['created_at'].replace(' ', 'T') + 'Z') for order in selected_orders]
    lower, upper = min(created), max(created) + timedelta(milliseconds=1)
    if not lower < upper <= moment:
        raise ValueError('Invalid selected-order bridge window')
    identity = dict(version=1, run_seed=run_seed, sources=selections)
    if compact_order_pages:
        identity['order_page_compaction_version'] = 1
    run_id = hashlib.sha256(canonical(identity)).hexdigest()[:32]
    metadata = dict(schemaVersion=1, contractVersion=1, runId=run_id, shop=SHOP,
        apiVersion=next(iter(api_versions)), windowStart=stamp(lower), windowEnd=stamp(upper),
        coverageStart=min(coverage_starts) if coverage_starts else stamp(lower), prefix=RAW,
        dateBasis='createdAt', mode='financial_reuse', coverageScope='selected_orders',
        selectionFilter=' OR '.join('id:' + oid for oid in sorted(parent_ids)))
    if compact_order_pages:
        metadata['orderPageCompactionVersion'] = 1
    manifest_key = RAW + '_control/completed/' + run_id + '.json'
    manifest = dict(metadata, status='complete', completedAt=stamp(moment),
        financialHistoryVersion=1, financialObjects=[], objects=[], apiRequests=0, queryCost=0,
        orderCount=len(parent_ids), lineItemCount=0, orderPages=0, extraLineItemPages=0,
        agreementCount=sum(json.loads(history['financial_history_json'])['agreement_count'] for history in histories.values()),
        saleCount=sum(json.loads(history['financial_history_json'])['event_count'] for history in histories.values()),
        reusedSources=selections)
    initial_pages = sum(env['kind'] == 'orders' for env in raw_pages)
    if compact_order_pages:
        raw_pages = compact_pages(raw_pages)
    objects, envelopes, decompressed = [], [], 0
    for env in raw_pages:
        env.update(metadata)
        financial = env['kind'] in {'financial_agreements', 'financial_sales'}
        target = manifest['financialObjects'] if financial else manifest['objects']
        suffix = '-financial' if financial else ''
        obj_key = f'{RAW}received_date={moment:%Y-%m-%d}/{run_id}{suffix}-page-{len(target) + 1:04d}.json.gz'
        unpacked = canonical(env)
        decompressed += len(unpacked)
        body = gzip.compress(unpacked, mtime=0)
        if len(body) > 10_000_000 or len(unpacked) > 20_000_000 or decompressed > 50_000_000:
            raise ValueError('Bridge artifact/decompression bound exceeded')
        target.append(dict(key=obj_key, kind=env['kind'], bytes=len(body), sha256=hashlib.sha256(body).hexdigest()))
        objects.append((obj_key, body))
        envelopes.append((obj_key, env))
        manifest['orderPages'] += env['kind'] == 'orders'
        manifest['extraLineItemPages'] += env['kind'] == 'line_items'
        nodes = env['response']['data']['orders']['nodes'] if env['kind'] == 'orders' else [env['response']['data']['order']]
        if not financial:
            manifest['lineItemCount'] += sum(len(node['lineItems']['nodes']) for node in nodes)
    if (not 1 <= len(manifest['objects']) <= 100 or len(manifest['financialObjects']) > 1000
            or manifest['lineItemCount'] > 5000):
        raise ValueError('Bridge exceeds existing worker page/item bounds; use a smaller cohort')
    orders, items = convert(manifest, manifest_key, envelopes, timestamp(now))
    # Only the new publication identity changes. Every original business field
    # and order/item capture timestamp must survive repacking exactly.
    rebased = {'source_batch_id', 'source_manifest_key', 'source_object_key',
               'order_snapshot_id', 'ingested_at'}
    fields = lambda row: {name: value for name, value in row.items() if name not in rebased}
    originals = {order['order_id']: fields(order) for order in selected_orders}
    original_items = {(item['order_id'], item['line_item_id']): fields(item) for item in selected_items}
    if ({order['order_id']: fields(order) for order in orders} != originals
            or {(item['order_id'], item['line_item_id']): fields(item) for item in items} != original_items):
        raise ValueError('Reused order/item values or timestamps changed during assembly')
    normalized = convert_histories(manifest, manifest_key, envelopes, orders)
    for order in orders:
        order.update(normalized[order['order_id']])
        if normalized[order['order_id']] != histories[order['order_id']]:
            raise ValueError('Reused financial provenance changed during assembly')
    query_count = 5 + merge_count(ORDERS, orders) + merge_count(ITEMS, items)
    summary = dict(run_id=run_id, manifest_key=manifest_key, source_batches=len(selections),
        orders=len(orders), items=len(items), agreements=manifest['agreementCount'], events=manifest['saleCount'],
        raw_objects=len(objects), raw_bytes=sum(len(body) for _, body in objects),
        decompressed_bytes=decompressed, expected_bronze_queries=query_count,
        original_order_pages=initial_pages, packed_order_pages=manifest['orderPages'],
        compact_order_pages=compact_order_pages,
        api_requests=0, fulfillment_recapture=False, original_capture_timestamps_preserved=True)
    return BridgePlan(manifest_key, manifest, objects, summary)


def write_bridge(s3, plan):
    """Conditionally write verified artifacts, publishing the completion last.

    Caller reserves the bounded S3 allowance before calling. This operation does
    not submit Athena or invoke Lambda. Exact existing bytes are safely reused;
    any different object at the deterministic key stops without overwrite.
    """
    expected = {obj['key']: obj for obj in plan.manifest['objects'] + plan.manifest['financialObjects']}
    if len(expected) != len(plan.objects) or {key for key, _ in plan.objects} != set(expected):
        raise ValueError('Bridge write inventory changed after planning')
    pages = []
    for key, body in plan.objects:
        obj = expected[key]
        if len(body) != obj['bytes'] or hashlib.sha256(body).hexdigest() != obj['sha256']:
            raise ValueError('Bridge write integrity changed after planning')
        pages.append((key, json.loads(gzip.decompress(body))))
    validate_capture(dict(manifest_key=plan.manifest_key, manifest=plan.manifest,
        manifest_hash=hashlib.sha256(canonical(plan.manifest)).hexdigest(), pages=pages))
    for key, body in plan.objects + [(plan.manifest_key, canonical(plan.manifest))]:
        try:
            s3.put_object(Bucket=BUCKET, Key=key, Body=body, ServerSideEncryption='AES256',
                ContentType='application/json', **({'ContentEncoding': 'gzip'} if key.endswith('.gz') else {}),
                IfNoneMatch='*')
        except Exception as error:
            code = getattr(error, 'response', {}).get('Error', {}).get('Code')
            if code not in {'PreconditionFailed', '412'}:
                raise
            response = s3.get_object(Bucket=BUCKET, Key=key)
            with response['Body'] as stream:
                existing = stream.read(len(body) + 1)
            if existing != body:
                raise ValueError('Refuse overwriting conflicting bridge artifact: ' + key) from error
    return plan.summary
