import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('publish_completed_batches', ROOT / 'publish_completed_batches.py')
job = importlib.util.module_from_spec(spec); spec.loader.exec_module(job)
RID, BID, CID = 'a'*32, 'b'*32, 'c'*32
PREFIX = job.RAW + '_backfills/' + RID + '/'
KEY = PREFIX + 'completed/' + BID + '.json'
SECOND = PREFIX + 'completed/' + CID + '.json'
REGULAR = job.RAW + '_control/completed/' + CID + '.json'


def manifest(key=KEY, fulfillment=True):
    value = dict(runId=key.rsplit('/',1)[-1][:-5], shop=job.SHOP, status='complete', contractVersion=1)
    if fulfillment: value['fulfillmentHistoryVersion'] = 1
    return value


def root(keys=(KEY,)):
    return dict(runId=RID, shop=job.SHOP, verified=True, status='complete', fulfillmentHistoryVersion=1,
                batches=[{'completionKey':key} for key in keys])


class Missing(Exception):
    response = {'Error': {'Code':'NoSuchKey'}}


class S3:
    def __init__(self):
        self.objects = {job.RAW+'_control/fetch-state.json': {'watermark':'unchanged'}}
        self.listed = []
    def get_object(self, Bucket, Key):
        if Bucket != job.BUCKET: raise AssertionError('Wrong bucket')
        if Key not in self.objects: raise Missing()
        return {'Body':io.BytesIO(json.dumps(self.objects[Key]).encode())}
    def get_paginator(self, operation):
        if operation != 'list_objects_v2': raise AssertionError('Unexpected operation')
        return self
    def paginate(self, Bucket, Prefix):
        if Bucket != job.BUCKET: raise AssertionError('Wrong bucket')
        self.listed.append(Prefix)
        yield {'Contents':[{'Key':key} for key in sorted(self.objects) if key.startswith(Prefix)]}
    # Deliberately no put/delete method: operator must never mutate S3 directly.


class Lambda:
    def __init__(self, s3, failure=False):
        self.s3, self.invocations, self.failure = s3, [], failure
        self.config = dict(CodeSha256='reviewed', State='Active', LastUpdateStatus='Successful',
                           Environment={'Variables':{'FULFILLMENT_HISTORY_ENABLED':'true'}})
    def get_function_configuration(self, FunctionName):
        if FunctionName != job.FUNCTION: raise AssertionError('Wrong function')
        return self.config
    def invoke(self, FunctionName, InvocationType, Payload):
        if FunctionName != job.FUNCTION or InvocationType != 'RequestResponse': raise AssertionError('Wrong invocation')
        value = json.loads(Payload); self.invocations.append(value)
        if set(value) != {'mode','manifest_key'} or value['mode'] != 'process_manifest': raise AssertionError('Wrong event')
        if self.failure: return {'FunctionError':'Unhandled', 'Payload':io.BytesIO(b'{"ok":false}')}
        self.s3.objects[job.state_key(value['manifest_key'])] = {'manifestKey':value['manifest_key'], 'status':'published'}
        return {'Payload':io.BytesIO(b'{"ok":true,"publishedBatches":1,"scannedBytes":123}')}


class PublisherTests(unittest.TestCase):
    def run_job(self, s3, lam, directory, **kw):
        return job.follow(s3, lam, backfill_ids=[RID], expected_hash='reviewed', audit_dir=directory,
                          emit=lambda *_a, **_kw: None, **kw)

    def test_only_selected_prefixes_are_listed_and_incremental_is_opt_in(self):
        s3 = S3(); s3.objects.update({KEY:manifest(), REGULAR:manifest(REGULAR),
            job.RAW+'_backfills/'+'d'*32+'/completed/'+BID+'.json':manifest()})
        self.assertEqual(job.list_completed(s3, [RID]), [KEY])
        self.assertEqual(set(job.list_completed(s3, [RID], True)), {KEY,REGULAR})
        self.assertNotIn(job.RAW+'_backfills/'+'d'*32+'/completed/', s3.listed)
        for ids in ([], ['bad'], [RID,RID]):
            with self.assertRaises(ValueError): job.list_completed(s3, ids)

    def test_malformed_listing_or_cross_run_root_is_rejected(self):
        s3 = S3(); s3.objects[PREFIX+'completed/invalid.json'] = {}
        with self.assertRaises(ValueError): job.list_completed(s3,[RID])
        s3.objects[PREFIX+'manifest.json'] = root([REGULAR])
        with self.assertRaises(ValueError): job.backfill_roots(s3,[RID])

    def test_publishes_completed_batches_before_root_exists_then_follows_to_completion(self):
        s3 = S3(); s3.objects[KEY]=manifest(); lam=Lambda(s3)
        clock=[0]
        def sleep(seconds):
            self.assertEqual(seconds,30); clock[0]+=seconds
            s3.objects[SECOND]=manifest(SECOND)
            s3.objects[PREFIX+'manifest.json']=root([KEY,SECOND])
        with tempfile.TemporaryDirectory() as tmp:
            result=self.run_job(s3,lam,Path(tmp),follow_enabled=True,monotonic=lambda:clock[0],sleep=sleep)
            self.assertEqual(result['status'],'complete')
            self.assertEqual(result['invocations'],2)
            self.assertEqual(result['directS3Writes'],0)
            self.assertTrue(result['rawCheckpointUnchanged'])
            self.assertEqual([v['manifest_key'] for v in lam.invocations],[KEY,SECOND])
            self.assertTrue((Path(tmp)/'summary.json').exists())

    def test_skips_published_without_invocation_and_rerun_reuses_audit_scope(self):
        s3=S3();s3.objects.update({KEY:manifest(),PREFIX+'manifest.json':root(),
            job.state_key(KEY):{'manifestKey':KEY,'status':'published'}});lam=Lambda(s3)
        with tempfile.TemporaryDirectory() as tmp:
            result=self.run_job(s3,lam,Path(tmp))
            self.assertEqual(result['skipped'],1)
            self.assertEqual(result['invocations'],0)
            result=self.run_job(s3,lam,Path(tmp))
            self.assertEqual(result['status'],'complete')
            self.assertEqual(lam.invocations,[])
            with self.assertRaisesRegex(ValueError,'scope changed'):
                self.run_job(s3,lam,Path(tmp),include_incremental=True)

    def test_failure_stops_after_one_call_without_retry_or_lock_clear(self):
        s3=S3();s3.objects.update({KEY:manifest(),SECOND:manifest(SECOND)});lam=Lambda(s3,failure=True)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(RuntimeError,'invocation failed'):
                self.run_job(s3,lam,Path(tmp),follow_enabled=True)
            self.assertEqual(len(lam.invocations),1)
            self.assertFalse(any(k.startswith(job.CONTROL) for k in s3.objects))
            self.assertTrue(list(Path(tmp).glob('*-intent.json')))

    def test_hash_state_and_gate_checks_stop_before_invocation(self):
        for bad in ({'CodeSha256':'different'}, {'State':'Pending'}, {'LastUpdateStatus':'InProgress'},
                    {'Environment':{'Variables':{'FULFILLMENT_HISTORY_ENABLED':'false'}}}):
            s3=S3();s3.objects[KEY]=manifest();lam=Lambda(s3);lam.config.update(bad)
            with tempfile.TemporaryDirectory() as tmp, self.assertRaises(ValueError):
                self.run_job(s3,lam,Path(tmp))
            self.assertEqual(lam.invocations,[])

    def test_unverified_manifest_is_not_invoked_and_bounds_stop_cleanly(self):
        s3=S3();s3.objects[KEY]=manifest(fulfillment=False);lam=Lambda(s3)
        with tempfile.TemporaryDirectory() as tmp,self.assertRaises(ValueError):
            self.run_job(s3,lam,Path(tmp))
        self.assertEqual(lam.invocations,[])
        s3.objects.update({KEY:manifest(),SECOND:manifest(SECOND)});lam=Lambda(s3)
        with tempfile.TemporaryDirectory() as tmp:
            result=self.run_job(s3,lam,Path(tmp),max_invocations=1)
            self.assertEqual(result['status'],'invocation_limit')
            self.assertEqual(len(lam.invocations),1)
        clock=[0];s3=S3();lam=Lambda(s3)
        with tempfile.TemporaryDirectory() as tmp:
            result=self.run_job(s3,lam,Path(tmp),follow_enabled=True,max_minutes=1,
                monotonic=lambda:clock[0],sleep=lambda seconds:clock.__setitem__(0,clock[0]+seconds))
            self.assertEqual(result['status'],'time_limit')
            self.assertEqual(lam.invocations,[])

    def test_waits_for_candidate_summary_and_only_then_includes_its_ordinary_keys(self):
        s3=S3();s3.objects.update({KEY:manifest(),PREFIX+'manifest.json':root(),REGULAR:manifest(REGULAR)});lam=Lambda(s3)
        clock=[0]
        with tempfile.TemporaryDirectory() as tmp:
            candidate=Path(tmp)/'candidate';candidate.mkdir()
            def sleep(seconds):
                clock[0]+=seconds
                (candidate/'summary.json').write_text(json.dumps(dict(status='complete',verifiedChunks=1,totalChunks=1,
                    capturedOrders=1,candidateCount=1,batches=[{'completionKey':REGULAR,'verified':True}])))
            result=self.run_job(s3,lam,Path(tmp)/'publisher',candidate_audit_dir=candidate,follow_enabled=True,
                                monotonic=lambda:clock[0],sleep=sleep)
            self.assertEqual(result['status'],'complete')
            self.assertEqual(len(lam.invocations),2)
            self.assertIn(REGULAR,[v['manifest_key'] for v in lam.invocations])

    def test_account_and_bucket_guards_precede_follow_in_main(self):
        import types
        class Session:
            def __init__(self,**_kw): pass
            def client(self,name,**_kw):
                if name=='sts': return types.SimpleNamespace(get_caller_identity=lambda:{'Account':'wrong'})
                return object()
        boto=types.ModuleType('boto3');boto.Session=Session
        config=types.ModuleType('botocore.config');config.Config=lambda **_kw:None
        argv=['publisher','--apply','--backfill-id',RID,'--expected-code-sha256','reviewed','--audit-dir','/tmp/unused']
        with patch.dict('sys.modules',{'boto3':boto,'botocore.config':config}),patch('sys.argv',argv),patch.object(job,'follow') as follow:
            with self.assertRaisesRegex(ValueError,'account'):job.main()
            follow.assert_not_called()


if __name__=='__main__':unittest.main()
