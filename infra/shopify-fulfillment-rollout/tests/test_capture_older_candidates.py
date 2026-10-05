import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import capture_older_candidates as capture

IDS=['gid://shopify/Order/1','gid://shopify/Order/2']
BOUNDARY='2024-01-01T06:00:00Z'
CONFIG={'shop':capture.SHOP,'apiVersion':capture.API_VERSION,'prefix':capture.PREFIX,
        'fulfillmentHistoryEnabled':True,'completionPrefix':capture.PREFIX+'_control/completed/'}


def summary():
    return dict(version=1,selectionCriteriaVersion=3,status='complete',cohortCountsMatch=True,
                shop=capture.SHOP,apiVersion=capture.API_VERSION,orderCount=2,initialOrderCount=2,
                finalOrderCount=2,candidateCount=2,reportStart=BOUNDARY,candidates=[dict(
                    orderId=oid,orderCreatedAt='2023-01-01T00:00:00Z',orderUpdatedAt='2024-01-01T06:00:00Z',
                    reasons=['fulfillment_created_in_reporting_period']) for oid in IDS])


class Delegate:
    def __init__(self):self.writes=[]
    def put(self,key,value,*args,**kwargs):self.writes.append((key,value));return {'key':key}


class CaptureTests(unittest.TestCase):
    def test_new_runs_require_verified_v3_summary_and_exact_unique_candidates(self):
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'summary.json';path.write_text(json.dumps(summary()))
            ids,boundary,checksum=capture.load_candidates(path)
            self.assertEqual(ids,IDS);self.assertEqual(boundary,BOUNDARY);self.assertEqual(len(checksum),64)
            for name,value in [('selectionCriteriaVersion',1),('selectionCriteriaVersion',2),('status','partial'),('cohortCountsMatch',False),
                               ('candidateCount',1),('shop','other.myshopify.com')]:
                data=summary();data[name]=value;path.write_text(json.dumps(data))
                with self.assertRaises(ValueError):capture.load_candidates(path)
            data=summary();data['candidates'][1]['orderId']=IDS[0];path.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError,'Duplicate'):capture.load_candidates(path)

    def test_v2_summary_is_only_accepted_for_explicit_existing_verification(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'summary.json'; data = summary(); data['selectionCriteriaVersion'] = 2
            path.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, 'v3 required'): capture.load_candidates(path)
            self.assertEqual(capture.load_candidates(path, verify_existing_v2=True)[0], IDS)
            path.write_text(json.dumps(summary()))
            with self.assertRaises(ValueError): capture.load_candidates(path, verify_existing_v2=True)

    def test_missing_ids_cannot_publish_and_checkpoint_writes_are_refused(self):
        delegate=Delegate();seen={IDS[0]};guard=capture.SelectedStorage(delegate,'a'*32,IDS,seen)
        with self.assertRaisesRegex(ValueError,'missing'):
            guard.put(guard.completion,dict(status='complete',orderCount=2,fulfillmentOrderCount=2))
        self.assertEqual(delegate.writes,[])
        with self.assertRaisesRegex(ValueError,'outside'):
            guard.put(capture.PREFIX+'_control/fetch-state.json',{})
        seen.add(IDS[1]);guard.put(guard.completion,dict(status='complete',orderCount=2,fulfillmentOrderCount=2))
        self.assertEqual(len(delegate.writes),1)
        with self.assertRaisesRegex(ValueError,'immutable'):
            guard.put(guard.completion,dict(status='complete',orderCount=2,fulfillmentOrderCount=2),immutable=False)

    def fake_collection(self,missing=False):
        def collect(config,storage,api,lower,upper,now,attempt,**kwargs):
            for oid in IDS[:1] if missing else IDS:kwargs['fulfillment_observer']({'id':oid})
            storage.put(config['completionPrefix']+attempt+'.json',
                        dict(status='complete',orderCount=2,fulfillmentOrderCount=2))
            return {},{},{}
        return collect

    def verified(self,s3,claim,selected):
        return dict(completionKey=claim['completionKey'],manifestSha256='verified',orderCount=len(selected),
                    lineItemCount=2,fulfillmentCount=2,verified=True,rawFiles=3)

    def run_capture(self,directory,api=None,**kwargs):
        return capture.run_chunks(CONFIG,Delegate(),Mock(),api or Mock(),IDS,BOUNDARY,'summary-hash',
                                  'code-hash',directory,**kwargs)

    def test_complete_replay_verifies_artifacts_without_new_api_or_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp);api=Mock()
            with patch.object(capture,'collect_batch',side_effect=self.fake_collection()) as collect,\
                 patch.object(capture,'verify_capture',side_effect=self.verified) as verify:
                result=self.run_capture(directory,api)
                self.assertEqual(result['status'],'complete');self.assertEqual(result['newRawBatches'],1)
                api.reset_mock();collect.reset_mock();verify.reset_mock()
                replay=self.run_capture(directory,api)
                self.assertEqual(replay['newRawBatches'],0)
                api.assert_not_called();collect.assert_not_called();verify.assert_called_once()

    def legacy_run(self, directory, status='complete'):
        original = dict(version=1, shop=capture.SHOP, apiVersion=capture.API_VERSION,
                        sourceSummarySha256='summary-hash', candidateIdsSha256=capture.digest(IDS),
                        candidateCount=2, reportStart=BOUNDARY, batchSize=50, deployedFetchCodeSha256='code-hash')
        claim = dict(chunk=1, identityHash=capture.digest(original), selectedIdsSha256=capture.digest(IDS),
                     reportStart=BOUNDARY, status=status, attemptId='a'*32,
                     completionKey=capture.PREFIX+'_control/completed/'+'a'*32+'.json')
        if status == 'complete': claim['result'] = self.verified(None, claim, IDS)
        (directory / 'capture_identity.json').write_text(json.dumps(original))
        (directory / 'chunk-000001.json').write_text(json.dumps(claim))
        (directory / 'summary.json').write_text('{"status":"complete","originalV2Audit":true}')

    def test_v2_completed_replay_preserves_original_files_and_never_collects(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp); self.legacy_run(directory)
            before={p.name:p.read_bytes() for p in directory.iterdir()}; api=Mock()
            with patch.object(capture,'collect_batch') as collect, patch.object(capture,'verify_capture',side_effect=self.verified):
                result=self.run_capture(directory,api,verify_existing_v2=True)
            self.assertEqual(result['newRawBatches'],0)
            self.assertEqual(result['selectionCriteriaVersion'],2)
            self.assertIn('additional v3 candidates are not covered',result['coverage'])
            self.assertEqual(before,{p.name:p.read_bytes() for p in directory.iterdir()})
            collect.assert_not_called(); api.assert_not_called()

    def test_v2_cannot_start_new_capture_or_fill_missing_or_running_chunks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); missing=root/'new'; api=Mock()
            with patch.object(capture,'collect_batch') as collect, patch.object(capture,'verify_capture') as verify:
                with self.assertRaisesRegex(ValueError,'existing capture run'):
                    self.run_capture(missing,api,verify_existing_v2=True)
                self.assertFalse(missing.exists())
                self.legacy_run(root,status='running')
                with self.assertRaisesRegex(ValueError,'cannot capture missing'):
                    self.run_capture(root,api,verify_existing_v2=True)
                (root/'chunk-000001.json').unlink()
                with self.assertRaisesRegex(ValueError,'cannot capture missing'):
                    self.run_capture(root,api,verify_existing_v2=True)
                with self.assertRaisesRegex(ValueError,'only completed claims'):
                    self.run_capture(root,api,verify_existing_v2=True,reconcile_chunk=1)
                collect.assert_not_called(); verify.assert_not_called(); api.assert_not_called()

    def test_missing_order_leaves_running_claim_and_no_blind_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            with patch.object(capture,'collect_batch',side_effect=self.fake_collection(missing=True)):
                with self.assertRaisesRegex(ValueError,'missing'):self.run_capture(directory)
            self.assertEqual(json.loads((directory/'chunk-000001.json').read_text())['status'],'running')
            with patch.object(capture,'collect_batch') as collect:
                with self.assertRaisesRegex(ValueError,'explicit review'):self.run_capture(directory)
                collect.assert_not_called()

    def test_explicit_reconciliation_verifies_only_existing_completion(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            with patch.object(capture,'collect_batch',side_effect=self.fake_collection()),\
                 patch.object(capture,'verify_capture',side_effect=RuntimeError('lost response')):
                with self.assertRaises(RuntimeError):self.run_capture(directory)
            api=Mock()
            with patch.object(capture,'collect_batch') as collect,patch.object(capture,'verify_capture',side_effect=self.verified):
                result=self.run_capture(directory,api,reconcile_chunk=1)
                self.assertEqual(result['status'],'reconciled');self.assertEqual(result['newRawBatches'],0)
                api.assert_not_called();collect.assert_not_called()

    def test_identity_changes_block_resumption(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory=Path(tmp)
            with patch.object(capture,'collect_batch',side_effect=self.fake_collection()),\
                 patch.object(capture,'verify_capture',side_effect=self.verified):self.run_capture(directory)
            with self.assertRaisesRegex(ValueError,'identity changed'):
                capture.run_chunks(CONFIG,Delegate(),Mock(),Mock(),IDS,BOUNDARY,'modified-summary','code-hash',directory)

    def test_replay_verifier_requires_exact_selected_ids_and_ordinary_integrity_checks(self):
        attempt='a'*32;key=capture.PREFIX+'_control/completed/'+attempt+'.json'
        claim=dict(attemptId=attempt,completionKey=key,reportStart=BOUNDARY)
        manifest=dict(runId=attempt,shop=capture.SHOP,apiVersion=capture.API_VERSION,prefix=capture.PREFIX,
            status='complete',contractVersion=1,fulfillmentHistoryVersion=1,dateBasis='createdAt',
            coverageScope='selected_orders',windowStart=capture.FLOOR,windowEnd=BOUNDARY,
            selectionFilter=capture.selection_filter(IDS),orderCount=2,fulfillmentOrderCount=2,
            lineItemCount=2,fulfillmentCount=2)
        s3=Mock();s3.get_object.side_effect=lambda **kwargs:{'Body':io.BytesIO(json.dumps(manifest).encode())}
        def verify(*args,fulfillment_observer,ordinary):
            self.assertTrue(ordinary)
            for oid in IDS:fulfillment_observer({'id':oid},'2026-10-01T00:00:00Z')
            return {'rawFiles':3}
        with patch.object(capture,'verify_manifest',side_effect=verify):
            self.assertTrue(capture.verify_capture(s3,claim,IDS)['verified'])
        with patch.object(capture,'verify_manifest',return_value={'rawFiles':3}):
            with self.assertRaisesRegex(ValueError,'incomplete'):capture.verify_capture(s3,claim,IDS)
        with self.assertRaisesRegex(ValueError,'attempt ID'):
            capture.verify_capture(s3,{**claim,'attemptId':'../bad'},IDS)

    def test_selection_filter_is_numeric_and_bounded(self):
        self.assertEqual(capture.selection_filter(IDS),'(id:1 OR id:2)')
        for value in ([],IDS*2,['gid://shopify/Order/1 OR 2']):
            with self.assertRaises((ValueError,capture.SafeTestError)):capture.selection_filter(value)


if __name__=='__main__':unittest.main()
