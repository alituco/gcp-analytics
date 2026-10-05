from copy import deepcopy
import gzip
import hashlib
import json
import importlib.util
import io
from pathlib import Path
import sys
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))
spec = importlib.util.spec_from_file_location('runner', ROOT / 'run_lambda_backfill.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
from test_ingestion import CONFIG, NOW, FakeAPI, FakeS3, FakeAWSFailure, page
from test_fulfillment_history import order, summary
import ingestion
from datetime import timedelta


class RunnerTests(unittest.TestCase):
    def test_newest_first_keeps_same_windows_and_resume_identity(self):
        forward=list(runner.chunks('2024-01-01','2026-09-24'))
        backward=list(runner.chunks('2024-01-01','2026-09-24',newest_first=True))
        self.assertEqual(backward,list(reversed(forward)))
        self.assertEqual(backward[0][1],'2026-09-25')
        self.assertEqual(backward[-1][0],'2024-01-01')
        self.assertTrue(all(b[1]==a[0] for a,b in zip(backward,backward[1:])))
        from datetime import datetime, timezone
        for a,b in backward:
            runner.dates(dict(mode='backfill_orders',confirm_backfill=True,
                backfill_id='a'*32,start_date='2024-01-01',end_date='2026-09-24',
                chunk_start=a,chunk_end=b),datetime(2026,9,26,tzinfo=timezone.utc))

    def test_chunk_coverage_is_contiguous_and_inclusive(self):
        chunks = list(runner.chunks('2024-01-01', '2026-07-22'))
        self.assertEqual(chunks[0], ('2024-01-01', '2024-01-08'))
        self.assertEqual(chunks[-1][1], '2026-07-23')
        self.assertTrue(all(a[1] == b[0] for a, b in zip(chunks, chunks[1:])))
        self.assertEqual(len(chunks), 134)

    def test_one_day_fulfillment_chunks_preserve_contiguous_calendar_coverage(self):
        windows = list(runner.chunks('2024-01-01', '2024-01-03', chunk_days=1))
        self.assertEqual(windows, [('2024-01-01', '2024-01-02'), ('2024-01-02', '2024-01-03'),
                                   ('2024-01-03', '2024-01-04')])

    def test_verifier_counts_fulfillment_artifacts_without_requiring_financial_history(self):
        identifier = 'a' * 32
        prefix = CONFIG['prefix'] + '_backfills/' + identifier + '/'
        config = {**CONFIG, 'prefix': prefix, 'completionPrefix': prefix + 'completed/'}
        class ReadbackS3(FakeS3):
            def get_object(self, **args):
                value = super().get_object(**args)
                return {**value, 'ServerSideEncryption': 'AES256', 'ContentEncoding': 'gzip'}
        s3 = ReadbackS3()
        result, _, manifest = ingestion.collect_batch(config, ingestion.Storage(s3, config), FakeAPI([
            {'orders': page([order()])}, {'order': summary([])}, {'order': summary([])}]),
            NOW - timedelta(days=1), NOW, NOW, 'test', created=True, fulfillment=True)
        result['backfillId'] = identifier
        verified = runner.verify_manifest(s3, result, set())
        self.assertEqual(verified['rawFiles'], 2)
        self.assertEqual(verified['fulfillmentOrderCount'], 1)
        self.assertEqual(verified['fulfillmentCount'], 0)
        self.assertNotIn('agreementCount', verified)
        # Valid gzip with a wrong manifest digest must never be accepted.
        raw_key = manifest['fulfillmentObjects'][0]['key']
        s3.objects[raw_key] = gzip.compress(b'{}')
        with self.assertRaisesRegex(RuntimeError, 'integrity'):
            runner.verify_manifest(s3, result, set())

    def test_completed_root_replay_reuses_authoritative_audit_and_conflicts_fail_closed(self):
        class RootS3(FakeS3):
            def get_object(self, **args):
                if args['Key'] not in self.objects: raise FakeAWSFailure('NoSuchKey')
                return super().get_object(**args)
        s3 = RootS3()
        root = dict(status='complete', verified=True, runId='a'*32, schemaVersion=1,
                    fulfillmentHistoryVersion=1, orderCount=1, batches=[{'completionKey':'fixed'}],
                    completedAt='original', regularCheckpointUnchanged=True,
                    lambdaVersion='1', lambdaCodeSha256='original-code')
        saved, reused = runner.retain_root_manifest(s3, root)
        self.assertFalse(reused)
        self.assertEqual(saved, root)
        before = len(s3.writes)
        again, reused = runner.retain_root_manifest(s3, {**root, 'completedAt': 'later',
            'regularCheckpointUnchanged': False, 'lambdaVersion':'2', 'lambdaCodeSha256':'later-code'})
        self.assertTrue(reused)
        self.assertEqual(again, root)
        self.assertEqual(len(s3.writes), before)
        for changed in ({'orderCount':2}, {'fulfillmentHistoryVersion':2}, {'batches': []}):
            with self.assertRaisesRegex(RuntimeError, 'conflicts'):
                runner.retain_root_manifest(s3, {**root, **changed})
        self.assertEqual(len(s3.writes), before)

    def test_root_creation_race_accepts_only_identical_completed_root(self):
        root = dict(status='complete', verified=True, runId='a'*32, orderCount=1)
        class RaceS3(FakeS3):
            def get_object(self, **args):
                if args['Key'] not in self.objects: raise FakeAWSFailure('NoSuchKey')
                return super().get_object(**args)
            def put_object(self, **args):
                self.objects[args['Key']] = json.dumps(root).encode()
                raise FakeAWSFailure('PreconditionFailed')
        saved, reused = runner.retain_root_manifest(RaceS3(), root)
        self.assertTrue(reused)
        self.assertEqual(saved, root)

    def test_zip_is_deterministic_and_contains_only_python_runtime_sources(self):
        a, ah = runner.package(); b, bh = runner.package()
        self.assertEqual((a, ah), (b, bh))
        with zipfile.ZipFile(io.BytesIO(a)) as z:
            self.assertEqual(set(z.namelist()), {'handler.py', 'ingestion.py', 'shopify_api.py', 'batch_writer.py',
                                               'historical_backfill.py', 'financial_history.py', 'fulfillment_history.py', 'fulfillment_refresh.py'})


if __name__ == '__main__': unittest.main()
