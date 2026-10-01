import importlib.util
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import seed_fulfillment_watchlist as job
from ingestion import Storage, collect_batch
from test_fulfillment_refresh import CONFIG, KEY, CASStorage, snapshot
from test_ingestion import NOW, FakeAPI, FakeAWSFailure, page
from test_fulfillment_history import gid, order, summary, detail
from test_lambda_backfill_runner import runner
from datetime import timedelta

ROOT_KEY = CONFIG['prefix'] + '_backfills/' + 'a'*32 + '/manifest.json'


class SeedTests(unittest.TestCase):
    def state(self, s3):
        return json.loads(s3.objects[KEY])

    def test_preview_is_read_only_and_success_preserves_cursors_pending_and_recent_watch(self):
        s3 = CASStorage()
        scan = {'lower':'2000-01-01T00:00:00Z', 'upper':'2026-09-23T00:00:00Z', 'after':'cursor'}
        pending = {'ids':[gid('Order',9)], 'upper':scan['upper'], 'nextRecent':scan, 'nextHistory':scan}
        state = dict(version=1, shop=CONFIG['shop'], watch={gid('Order'): '2026-09-23T11:00:00Z'},
                     recent=scan, history=scan, pending=pending)
        s3.put_object(Key=KEY, Body=json.dumps(state).encode())
        before = len(s3.writes)
        candidates = {gid('Order'): '2026-09-22T00:00:00Z', gid('Order',2): '2026-09-22T01:00:00Z'}
        result = job.seed(Storage(s3, CONFIG), ROOT_KEY, 'hash', candidates, now=NOW)
        self.assertEqual(result['status'], 'preview')
        self.assertEqual(len(s3.writes), before)
        result = job.seed(Storage(s3, CONFIG), ROOT_KEY, 'hash', candidates, apply=True, now=NOW)
        saved = self.state(s3)
        self.assertEqual(saved['pending'], pending)
        self.assertEqual(saved['recent'], scan)
        self.assertEqual(saved['history'], scan)
        self.assertEqual(saved['watch'][gid('Order')], state['watch'][gid('Order')])
        self.assertEqual(result['addedOrders'], 1)
        self.assertNotIn(CONFIG['checkpointKey'], s3.objects)

    def test_replay_does_not_readd_shipments_completed_since_first_seed(self):
        s3 = CASStorage(); store = Storage(s3, CONFIG)
        candidates = {gid('Order'): '2026-09-22T00:00:00Z'}
        job.seed(store, ROOT_KEY, 'hash', candidates, apply=True, now=NOW)
        state = self.state(s3); state['watch'] = {}
        s3.put_object(Key=KEY, Body=json.dumps(state).encode())
        before = len(s3.writes)
        result = job.seed(store, ROOT_KEY, 'hash', candidates, apply=True, now=NOW)
        self.assertEqual(result['status'], 'already_seeded')
        self.assertEqual(len(s3.writes), before)
        self.assertEqual(self.state(s3)['watch'], {})
        with self.assertRaisesRegex(ValueError, 'root changed'):
            job.seed(store, ROOT_KEY, 'other-hash', candidates, apply=True, now=NOW)

    def test_cas_retry_rereads_state_and_preserves_concurrent_runtime_seed(self):
        class ConcurrentS3(CASStorage):
            def put_object(self, **args):
                if args['Key'] == KEY and not self.objects:
                    concurrent = dict(version=1, shop=CONFIG['shop'], watch={gid('Order',99):'2026-09-23T11:00:00Z'},
                                      recent=None, history=None, pending=None)
                    super().put_object(Key=KEY, Body=json.dumps(concurrent).encode())
                    raise FakeAWSFailure('PreconditionFailed')
                return super().put_object(**args)
        s3 = ConcurrentS3()
        result = job.seed(Storage(s3, CONFIG), ROOT_KEY, 'hash', {gid('Order'):'2026-09-22T00:00:00Z'},
                          apply=True, now=NOW, sleep=lambda _: None)
        self.assertEqual(result['status'], 'seeded')
        self.assertEqual(set(self.state(s3)['watch']), {gid('Order'), gid('Order',99)})

    def test_legacy_seed_criteria_upgrade_preserves_audit_pending_and_watch_then_replays(self):
        s3 = CASStorage(); store = Storage(s3, CONFIG)
        original = dict(sha256='hash', candidateOrders=1, addedOrders=1, seededAt='2026-09-22T00:00:00Z')
        scan = dict(lower='2000-01-01T00:00:00Z', upper='2026-09-23T00:00:00Z', after='cursor')
        pending = dict(ids=[gid('Order',9)], upper=scan['upper'], nextRecent=scan, nextHistory=scan)
        initial = dict(version=1, shop=CONFIG['shop'], watch={gid('Order'):'2026-09-23T11:00:00Z'},
                       recent=scan, history=scan, pending=pending, seededBackfills={ROOT_KEY:original})
        s3.put_object(Key=KEY, Body=json.dumps(initial).encode())
        candidates = {gid('Order'):'2026-09-22T00:00:00Z', gid('Order',2):'2026-09-22T01:00:00Z'}
        before = len(s3.writes)
        preview = job.seed(store, ROOT_KEY, 'hash', candidates, now=NOW, criteria_version=2)
        self.assertTrue(preview['criteriaUpgraded'])
        self.assertEqual(preview['addedOrders'], 1)
        self.assertEqual(len(s3.writes), before)
        with self.assertRaisesRegex(ValueError, 'root changed'):
            job.seed(store, ROOT_KEY, 'changed', candidates, apply=True, now=NOW)
        result = job.seed(store, ROOT_KEY, 'hash', candidates, apply=True, now=NOW, criteria_version=2)
        saved = self.state(s3)
        marker = saved['seededBackfills'][ROOT_KEY]
        self.assertTrue(result['criteriaUpgraded'])
        self.assertEqual(marker['criteriaVersion'], 2)
        self.assertEqual(marker['priorCriteria'], [original])
        for field in ('recent', 'history', 'pending'):
            self.assertEqual(saved[field], initial[field])
        self.assertEqual(saved['watch'][gid('Order')], initial['watch'][gid('Order')])
        self.assertIn(gid('Order',2), saved['watch'])
        saved['watch'].pop(gid('Order',2))  # Shipment completed after the upgrade.
        s3.put_object(Key=KEY, Body=json.dumps(saved).encode())
        before = len(s3.writes)
        replay = job.seed(store, ROOT_KEY, 'hash', candidates, apply=True, now=NOW)
        self.assertEqual(replay['status'], 'already_seeded')
        self.assertEqual(len(s3.writes), before)
        self.assertNotIn(gid('Order',2), self.state(s3)['watch'])

    def test_criteria_upgrade_cas_conflict_preserves_concurrent_runtime_watch(self):
        original = dict(sha256='hash', candidateOrders=0, addedOrders=0, seededAt='2026-09-22T00:00:00Z')
        class ConcurrentS3(CASStorage):
            conflict = False
            def put_object(self, **args):
                if self.conflict:
                    self.conflict = False
                    state = json.loads(self.objects[KEY])
                    state['watch'][gid('Order',99)] = '2026-09-23T11:00:00Z'
                    super().put_object(Key=KEY, Body=json.dumps(state).encode())
                    raise FakeAWSFailure('PreconditionFailed')
                return super().put_object(**args)
        s3 = ConcurrentS3()
        state = dict(version=1, shop=CONFIG['shop'], watch={}, recent=None, history=None,
                     pending=None, seededBackfills={ROOT_KEY:original})
        s3.put_object(Key=KEY, Body=json.dumps(state).encode()); s3.conflict = True
        job.seed(Storage(s3, CONFIG), ROOT_KEY, 'hash', {gid('Order'):'2026-09-22T00:00:00Z'},
                 apply=True, now=NOW, sleep=lambda _:None)
        self.assertEqual(set(self.state(s3)['watch']), {gid('Order'), gid('Order',99)})
        self.assertEqual(self.state(s3)['seededBackfills'][ROOT_KEY]['priorCriteria'], [original])

    def test_full_root_verification_seeds_only_outstanding_and_rejects_corrupt_artifacts(self):
        class S3(CASStorage):
            def get_object(self, **args):
                value = super().get_object(**args)
                return {**value, 'ServerSideEncryption': 'AES256', 'ContentEncoding':'gzip'}
        s3 = S3(); identifier='a'*32
        prefix = CONFIG['prefix'] + '_backfills/' + identifier + '/'
        config = {**CONFIG, 'prefix':prefix, 'completionPrefix':prefix+'completed/'}
        result, _, manifest = collect_batch(config, Storage(s3, config), FakeAPI([
            {'orders':page([order()])}, {'order':summary()}, {'fulfillment':detail()}, {'order':summary()}]),
            NOW-timedelta(days=1), NOW, NOW, 'test', created=True, fulfillment=True)
        result['backfillId'] = identifier
        batch = runner.verify_manifest(s3, result, set())
        root = dict(schemaVersion=1, status='complete', verified=True, fulfillmentHistoryVersion=1,
                    runId=identifier, shop=CONFIG['shop'], apiVersion=CONFIG['apiVersion'], dateBasis='createdAt',
                    windowStart=manifest['windowStart'], windowEnd=manifest['windowEnd'], batches=[batch],
                    **{k:batch[k] for k in ('orderCount','lineItemCount','fulfillmentOrderCount','fulfillmentCount',
                    'fulfillmentLineItemCount','fulfillmentEventCount','rawFiles','compressedBytes')})
        s3.put_object(Key=ROOT_KEY, Body=json.dumps(root).encode())
        candidates, digest, saved = job.candidates_from_verified_root(s3, ROOT_KEY)
        self.assertEqual(set(candidates), {gid('Order')})
        self.assertEqual(len(digest), 64)
        self.assertEqual(saved, root)
        rawkey = manifest['fulfillmentObjects'][0]['key']
        s3.objects[rawkey] = b'corrupt'
        with self.assertRaisesRegex(RuntimeError, 'integrity'):
            job.candidates_from_verified_root(s3, ROOT_KEY)
        self.assertNotIn(KEY, s3.objects)

    def test_verified_ordinary_current_day_and_updated_order_manifests_can_seed(self):
        class S3(CASStorage):
            def get_object(self, **args):
                return {**super().get_object(**args), 'ServerSideEncryption':'AES256', 'ContentEncoding':'gzip'}
        for created in (False, True):
            with self.subTest(created=created):
                s3 = S3()
                parent = order()
                if not created: parent['createdAt'] = '2020-01-01T00:00:00Z'
                result, _, _ = collect_batch(CONFIG, Storage(s3, CONFIG), FakeAPI([
                    {'orders':page([parent])}, {'order':summary()}, {'fulfillment':detail()}, {'order':summary()}]),
                    NOW-timedelta(days=1), NOW, NOW, 'a'*32, created=created, fulfillment=True,
                    extra_filter='id:1' if created else None)
                key = result['completionUri'].split('/', 3)[3]
                candidates, digest, _ = job.candidates_from_verified_manifest(s3, key)
                self.assertEqual(set(candidates), {gid('Order')})
                self.assertEqual(len(digest), 64)
                seeded = job.seed(Storage(s3, CONFIG), key, digest, candidates, apply=True, now=NOW)
                self.assertEqual(seeded['addedOrders'], 1)
                self.assertNotIn(CONFIG['checkpointKey'], s3.objects)

    def test_state_limits_fail_without_writing(self):
        s3 = CASStorage()
        with patch.object(job, 'MAX_WATCH', 0), self.assertRaisesRegex(ValueError, 'limit'):
            job.seed(Storage(s3, CONFIG), ROOT_KEY, 'hash', {gid('Order'):'2026-09-22T00:00:00Z'},
                     apply=True, now=NOW)
        self.assertEqual(s3.writes, [])


if __name__ == '__main__': unittest.main()
