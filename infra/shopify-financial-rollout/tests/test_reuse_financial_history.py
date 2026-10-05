import copy
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent / 'shopify-raw-to-bronze/tests'))
from test_financial_snapshots import financial_fixture
from reuse_financial_history import (read_capture, prepare_bridge, write_bridge,
                                    canonical, validate_capture, RAW)

NOW = '2026-10-04T12:00:00Z'


def capture(order_id='1', paginated=False):
    storage, key, manifest, pages = financial_fixture(paginated=paginated)
    value = read_capture(storage, key)
    if order_id == '1':
        return value
    previous, replacement = manifest['runId'], 'b' * 32
    value['manifest_key'] = value['manifest_key'].replace(previous, replacement)
    value['manifest']['runId'] = replacement
    value['pages'] = [list(page) for page in value['pages']]
    for obj in value['manifest']['objects'] + value['manifest']['financialObjects']:
        obj['key'] = obj['key'].replace(previous, replacement)
    for page in value['pages']:
        page[0] = page[0].replace(previous, replacement)
        env = page[1]
        env['runId'] = replacement
        nodes = env['response']['data']['orders']['nodes'] if env['kind'] == 'orders' else [env['response']['data']['order']]
        for node in nodes:
            node['id'] = 'gid://shopify/Order/' + order_id
        if 'variables' in env and 'id' in env['variables']:
            env['variables']['id'] = 'gid://shopify/Order/' + order_id
    value['manifest_hash'] = hashlib.sha256(canonical(value['manifest'])).hexdigest()
    return value


def many_orders(count, *, per_page=5, shared_timestamp=True):
    value = capture()
    template = copy.deepcopy(value['pages'][0][1])
    objects, pages = [], []
    for first in range(0, count, per_page):
        env = copy.deepcopy(template)
        nodes = []
        for number in range(first + 1, min(first + per_page, count) + 1):
            node = copy.deepcopy(template['response']['data']['orders']['nodes'][0])
            node['id'] = 'gid://shopify/Order/' + str(number)
            agreement = node['agreements']['edges'][0]['node']
            agreement['id'] = 'agreement-' + str(number)
            agreement['sales']['nodes'][0]['id'] = 'sale-' + str(number)
            nodes.append(node)
        env['response']['data']['orders']['nodes'] = nodes
        env['response']['data']['orders']['pageInfo'] = dict(
            hasNextPage=first + per_page < count, endCursor='original-cursor-' + str(first))
        env['query'] = 'original-query-' + str(first)
        env['variables'] = {'after': 'original-cursor-' + str(first)}
        env['response']['extensions'] = {'cost': {'requestedQueryCost': first + 1}}
        if not shared_timestamp:
            env['capturedAt'] = '2026-09-24T00:00:' + str(first // per_page).zfill(2) + 'Z'
        key = value['pages'][0][0].replace('0001', str(len(pages) + 1).zfill(4))
        body = gzip.compress(canonical(env), mtime=0)
        objects.append(dict(key=key, kind='orders', bytes=len(body), sha256=hashlib.sha256(body).hexdigest()))
        pages.append((key, env))
    value['pages'] = pages
    value['manifest'].update(objects=objects, orderCount=count, lineItemCount=count,
        orderPages=len(pages), agreementCount=count, saleCount=count)
    value['manifest_hash'] = hashlib.sha256(canonical(value['manifest'])).hexdigest()
    validate_capture(value)
    return value


class Conflict(Exception):
    response = {'Error': {'Code': 'PreconditionFailed'}}


class MemoryS3:
    def __init__(self):
        self.objects, self.puts = {}, []

    def put_object(self, **kwargs):
        key = kwargs['Key']
        self.puts.append(kwargs)
        if key in self.objects:
            raise Conflict()
        self.objects[key] = kwargs['Body']
        return {'ETag': 'saved'}

    def get_object(self, **kwargs):
        return {'Body': io.BytesIO(self.objects[kwargs['Key']])}


class ReuseFinancialHistoryTests(unittest.TestCase):
    def test_multiple_sources_combine_and_preserve_original_history_provenance(self):
        sources = [capture(paginated=True), capture('2')]
        selections = {source['manifest_key']: [str(index + 1)] for index, source in enumerate(sources)}
        plan = prepare_bridge(sources, selections, run_seed='pilot-1', now=NOW,
            expected_order_versions={'1': '2026-09-23T03:00:00Z', '2': '2026-09-23T03:00:00Z'})
        self.assertEqual(plan.summary['orders'], 2)
        self.assertEqual(plan.summary['events'], 4)
        self.assertEqual(plan.summary['api_requests'], 0)
        self.assertEqual(plan.summary['expected_bronze_queries'], 7)
        self.assertIs(plan.summary['fulfillment_recapture'], False)
        self.assertTrue(plan.manifest_key.startswith(RAW + '_control/completed/'))
        self.assertNotIn('fulfillmentObjects', plan.manifest)
        self.assertEqual(plan.manifest['dateBasis'], 'createdAt')
        self.assertEqual(plan.manifest['coverageScope'], 'selected_orders')
        envelopes = [json.loads(gzip.decompress(body)) for _, body in plan.objects]
        originals = {page[1]['capturedAt'] for source in sources for page in source['pages']}
        self.assertEqual({env['capturedAt'] for env in envelopes}, originals)
        for env in envelopes:
            self.assertIsNone(env['query'])
            self.assertEqual(env['responseFormat'], 'reused_verified_financial_page')
            lineage = env['reuseProvenance'].get('originals', [env['reuseProvenance']])
            self.assertTrue(all('originalManifestHash' in original for original in lineage))
        self.assertTrue(all(plan.manifest['runId'] != source['manifest']['runId'] for source in sources))

    def test_deterministic_identity_reproducible_bytes_and_source_unchanged(self):
        source = capture(paginated=True)
        before = copy.deepcopy(source)
        selected = {source['manifest_key']: ['1']}
        first = prepare_bridge([source], selected, run_seed='pilot-1', now=NOW)
        second = prepare_bridge([source], selected, run_seed='pilot-1', now=NOW)
        self.assertEqual(first.manifest, second.manifest)
        self.assertEqual(first.objects, second.objects)
        self.assertEqual(source, before)
        other = prepare_bridge([source], selected, run_seed='pilot-2', now=NOW)
        self.assertNotEqual(first.manifest['runId'], other.manifest['runId'])

    def test_duplicate_missing_and_stale_parent_orders_rejected_before_writes(self):
        source = capture()
        with self.assertRaisesRegex(ValueError, 'Unique selected'):
            prepare_bridge([source, source], {source['manifest_key']: ['1']}, run_seed='pilot', now=NOW)
        with self.assertRaisesRegex(ValueError, 'Missing or duplicate'):
            prepare_bridge([source], {source['manifest_key']: ['2']}, run_seed='pilot', now=NOW)
        with self.assertRaisesRegex(ValueError, 'does not match current'):
            prepare_bridge([source], {source['manifest_key']: ['1']}, run_seed='pilot', now=NOW,
                expected_order_versions={'1': '2026-09-24T00:00:00Z'})

    def test_changed_source_counts_cursors_and_inventory_are_rejected(self):
        source = capture(paginated=True)
        source['manifest']['saleCount'] += 1
        with self.assertRaisesRegex(ValueError, 'counts mismatch'):
            prepare_bridge([source], {source['manifest_key']: ['1']}, run_seed='pilot', now=NOW)
        source = capture(paginated=True)
        source['pages'][-1][1]['variables']['after'] = 'wrong'
        with self.assertRaisesRegex(ValueError, 'cursor mismatch'):
            prepare_bridge([source], {source['manifest_key']: ['1']}, run_seed='pilot', now=NOW)
        source = capture()
        source['pages'] = []
        with self.assertRaisesRegex(ValueError, 'inventory mismatch'):
            prepare_bridge([source], {source['manifest_key']: ['1']}, run_seed='pilot', now=NOW)

    def test_read_capture_checks_original_compressed_sha256(self):
        storage, key, manifest, _ = financial_fixture(paginated=True)
        artifact = manifest['financialObjects'][0]['key']
        storage.objects[artifact] = b'corrupt', 'etag'
        with self.assertRaisesRegex(ValueError, 'integrity mismatch'):
            read_capture(storage, key)

    def test_completion_written_last_conditionally_and_exact_replay_safe(self):
        source = capture(paginated=True)
        plan = prepare_bridge([source], {source['manifest_key']: ['1']}, run_seed='pilot', now=NOW)
        client = MemoryS3()
        write_bridge(client, plan)
        self.assertEqual(client.puts[-1]['Key'], plan.manifest_key)
        self.assertTrue(all(entry['IfNoneMatch'] == '*' for entry in client.puts))
        retained = copy.deepcopy(client.objects)
        write_bridge(client, plan)
        self.assertEqual(client.objects, retained)
        client.objects[plan.objects[0][0]] = b'conflicting'
        before = len(client.puts)
        with self.assertRaisesRegex(ValueError, 'Refuse overwriting'):
            write_bridge(client, plan)
        self.assertEqual(len(client.puts), before + 1)
        self.assertEqual(client.objects[plan.objects[0][0]], b'conflicting')

    def test_changed_plan_body_rejected_before_any_put(self):
        source = capture()
        plan = prepare_bridge([source], {source['manifest_key']: ['1']}, run_seed='pilot', now=NOW)
        plan.objects[0] = plan.objects[0][0], b'corrupt'
        client = MemoryS3()
        with self.assertRaisesRegex(ValueError, 'integrity changed'):
            write_bridge(client, plan)
        self.assertFalse(client.puts)

    def test_same_timestamp_compaction_preserves_every_original_query_object_and_value(self):
        original = many_orders(10)
        before = copy.deepcopy(original)
        selected = {original['manifest_key']: [str(number) for number in range(1, 11)]}
        packed = prepare_bridge([original], selected, run_seed='compact', now=NOW)
        plain = prepare_bridge([original], selected, run_seed='compact', now=NOW, compact_order_pages=False)
        self.assertEqual(len(packed.manifest['objects']), 1)
        self.assertEqual(len(plain.manifest['objects']), 2)
        self.assertNotEqual(packed.manifest['runId'], plain.manifest['runId'])
        self.assertEqual(original, before)
        env = json.loads(gzip.decompress(packed.objects[0][1]))
        self.assertIsNone(env['variables'])
        lineage = env['reuseProvenance']['originals']
        self.assertEqual([value['originalObjectKey'] for value in lineage], [page[0] for page in original['pages']])
        self.assertEqual([oid for value in lineage for oid in value['orderIds']], [str(number) for number in range(1, 11)])
        queries = env['queryProvenance']['originals']
        for retained, (_, source) in zip(queries, original['pages']):
            self.assertEqual(retained['originalQuery'], source['query'])
            self.assertEqual(retained['originalVariables'], source['variables'])
            self.assertEqual(retained['originalOrdersMetadata']['pageInfo'], source['response']['data']['orders'].get('pageInfo'))
            self.assertEqual(retained['originalResponseMetadata']['extensions'], source['response']['extensions'])
        def decoded(plan):
            return validate_capture(dict(manifest_key=plan.manifest_key, manifest=plan.manifest,
                manifest_hash=hashlib.sha256(canonical(plan.manifest)).hexdigest(),
                pages=[(key, json.loads(gzip.decompress(body))) for key, body in plan.objects]))
        original_orders, original_items, original_history = validate_capture(original)
        orders, items, histories = decoded(packed)
        self.assertEqual(histories, original_history)
        rebased = {'source_batch_id', 'source_manifest_key', 'source_object_key', 'order_snapshot_id', 'ingested_at'}
        stable = lambda row: {key: value for key, value in row.items() if key not in rebased}
        self.assertEqual([stable(row) for row in orders], [stable(row) for row in original_orders])
        self.assertEqual([stable(row) for row in items], [stable(row) for row in original_items])
        # Stored plans created before compaction remain admissible for write/replay.
        client = MemoryS3()
        write_bridge(client, plain)
        write_bridge(client, plain)

    def test_different_capture_timestamps_never_merge(self):
        original = many_orders(10, shared_timestamp=False)
        selected = {original['manifest_key']: [str(number) for number in range(1, 11)]}
        packed = prepare_bridge([original], selected, run_seed='compact', now=NOW)
        self.assertEqual(len(packed.manifest['objects']), 2)
        envelopes = [json.loads(gzip.decompress(body)) for _, body in packed.objects]
        self.assertEqual([env['capturedAt'] for env in envelopes], [page[1]['capturedAt'] for page in original['pages']])

    def test_financial_continuation_variables_and_timestamps_survive_compaction(self):
        sources = [capture(paginated=True), capture('2')]
        selections = {source['manifest_key']: [str(index + 1)] for index, source in enumerate(sources)}
        packed = prepare_bridge(sources, selections, run_seed='compact', now=NOW)
        original = [(key, env) for source in sources for key, env in source['pages'] if env['kind'].startswith('financial_')]
        financial = [json.loads(gzip.decompress(body)) for _, body in packed.objects
                     if json.loads(gzip.decompress(body))['kind'].startswith('financial_')]
        for env, (key, previous) in zip(financial, original):
            self.assertEqual(env['variables'], previous['variables'])
            self.assertEqual(env['capturedAt'], previous['capturedAt'])
            self.assertEqual(env['response'], previous['response'])
            self.assertEqual(env['reuseProvenance']['originalObjectKey'], key)

    def test_compaction_allows_deployed_max_order_cohort_with_existing_sql_limits(self):
        original = many_orders(1000)
        ids = [str(number) for number in range(1, 1001)]
        selected = {original['manifest_key']: ids}
        packed = prepare_bridge([original], selected, run_seed='compact', now=NOW)
        self.assertEqual(packed.summary['orders'], 1000)
        self.assertEqual(packed.summary['original_order_pages'], 200)
        self.assertEqual(packed.summary['packed_order_pages'], 1)
        self.assertEqual(packed.summary['expected_bronze_queries'], 25)
        with self.assertRaisesRegex(ValueError, 'worker page/item bounds'):
            prepare_bridge([original], selected, run_seed='compact', now=NOW, compact_order_pages=False)
        with self.assertRaisesRegex(ValueError, 'Boolean order-page'):
            prepare_bridge([original], selected, run_seed='compact', now=NOW, compact_order_pages='yes')

    def test_compaction_never_bypasses_worker_order_limit(self):
        original = many_orders(1001)
        with self.assertRaisesRegex(ValueError, '1-1000 selected orders'):
            prepare_bridge([original], {original['manifest_key']: [str(number) for number in range(1, 1002)]},
                run_seed='compact', now=NOW)


if __name__ == '__main__': unittest.main()
