import copy
from datetime import datetime, timezone
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT.parent/'shopify-fetch-orders/src')]
from customer_capture import complete_record, next_window, run_page
from shopify_api import SafeTestError


def connection(nodes, cursor=None):
    return {'nodes': nodes, 'pageInfo': {'hasNextPage': bool(cursor), 'endCursor': cursor}}


class Api:
    def __init__(self, responses):
        self.responses = iter(responses)
    def query(self, *_):
        return {'data': next(self.responses)}


class Storage:
    def __init__(self, fail=False):
        self.fail = fail
        self.saved = []
    def put(self, key, payload, **_):
        if self.fail:
            raise RuntimeError('S3 failure')
        self.saved.append(payload)
        return {'key': key, 'sha256': 'test', 'bytes': 42}


class Db:
    def __init__(self, state=None):
        self.progress = state or {}
        self.published = []
    def state(self, entity):
        return 0, copy.deepcopy(self.progress)
    def publish(self, *args):
        self.published.append(args)
        return True


class CaptureTests(unittest.TestCase):
    def test_monthly_reconciliation_waits_for_incremental_pages(self):
        from customer_capture import run
        calls=[]
        def page(entity, api, storage, db, config, now, reconcile=False):
            calls.append((entity,reconcile))
            status='more' if calls==[('customers',False)] else 'complete'
            return {'status':status,'records':0,'bytes':0}
        fake_conn=SimpleNamespace(close=lambda:None)
        with patch.dict('os.environ',{'CUSTOMER_CAPTURE_ENABLED':'true'}), \
             patch.dict(sys.modules,{'boto3':SimpleNamespace(client=lambda *_:None)}), \
             patch('customer_database.connect',return_value=fake_conn), \
             patch('customer_database.Database'), patch('customer_capture.settings',return_value={'shop':'s'}), \
             patch('customer_capture.Shopify',return_value=SimpleNamespace(calls=0)), \
             patch('customer_capture.Storage'), patch('customer_capture.run_page',side_effect=page):
            result=run({'maxPages':7},None)
        self.assertEqual(calls[:4],[('customers',False),('orders',False),('companies',False),('customers',False)])
        self.assertTrue(all(reconcile for _,reconcile in calls[4:]))
        self.assertFalse(result['resumeRequired'])

    def test_missing_connection_leaves_saved_history_and_checkpoint_alone(self):
        db, storage = Db(), Storage()
        api = Api([{'orders': connection([{'id':'o','updatedAt':'2026-10-01T00:00:00Z'}])}])
        with self.assertRaisesRegex(SafeTestError,'INCOMPLETE_CONNECTION'):
            run_page('orders',api,storage,db,{'prefix':'p/','shop':'s'},
                     datetime(2026,10,6,tzinfo=timezone.utc))
        self.assertEqual(storage.saved,[])
        self.assertEqual(db.published,[])

    def test_handler_masks_unexpected_errors_containing_pii(self):
        import handler
        with patch.dict('os.environ', {'DEPLOYMENT_STAGE':'manual_ingestion'}), patch(
                'customer_capture.run',side_effect=ValueError('private-customer-address')):
            with self.assertRaises(RuntimeError) as caught:
                handler.lambda_handler({'mode':'sync_customer_data'},None)
        self.assertEqual(str(caught.exception),'SHOPIFY_CUSTOMER_CAPTURE_FAILED: UNEXPECTED_ERROR')

    def test_nested_pages_are_complete_and_parent_change_is_rejected(self):
        record = {'id': 'order1', 'updatedAt': '2026-10-01T00:00:00Z',
                  'metafields': connection([{'id': 'm1'}], 'a')}
        api = Api([{'order': {'id': 'order1', 'updatedAt': record['updatedAt'],
                            'metafields': connection([{'id': 'm2'}])}}])
        self.assertEqual([x['id'] for x in complete_record(api, 'orders', record)['metafields']], ['m1','m2'])
        api = Api([{'order': {'id': 'order1', 'updatedAt': '2026-10-02T00:00:00Z',
                            'metafields': connection([])}}])
        with self.assertRaisesRegex(SafeTestError, 'PARENT_CHANGED'):
            complete_record(api, 'orders', record)

    def test_duplicate_child_is_not_published_as_complete(self):
        record = {'id': 'o', 'updatedAt': '2026-10-01T00:00:00Z',
                  'metafields': connection([{'id':'m'}], 'a')}
        api = Api([{'order': {'id':'o','updatedAt':record['updatedAt'],
                            'metafields':connection([{'id':'m'}])}}])
        with self.assertRaises(SafeTestError):
            complete_record(api, 'orders', record)

    def test_raw_failure_does_not_advance_checkpoint(self):
        db = Db()
        api = Api([{'customers':connection([])}])
        with self.assertRaises(RuntimeError):
            run_page('customers', api, Storage(True), db, {'prefix':'p/','shop':'s'},
                     datetime(2026,10,6,tzinfo=timezone.utc))
        self.assertEqual(db.published, [])

    def test_page_resume_and_completed_empty_window(self):
        now = datetime(2026,10,6,tzinfo=timezone.utc)
        state = {'window': {'upper':'2026-10-05T00:00:00Z','lower':None,'after':'a','full':True,'count':25}}
        db, storage = Db(state), Storage()
        run_page('customers', Api([{'customers':connection([])}]), storage, db,
                 {'prefix':'p/','shop':'s'}, now)
        progress = db.published[0][2]
        self.assertEqual(progress['lastFullCount'],25)
        self.assertEqual(progress['lastWindowEnd'],state['window']['upper'])
        self.assertNotIn('window',progress)

    def test_overlap_and_periodic_full_scan(self):
        now = datetime(2026,10,6,tzinfo=timezone.utc)
        p={'lastWindowEnd':'2026-10-05T18:00:00Z','lastFullAt':'2026-10-01T00:00:00Z'}
        self.assertEqual(next_window(p,now)['lower'],'2026-10-05T17:50:00Z')
        p['lastFullAt']='2026-09-01T00:00:00Z'
        self.assertFalse(next_window(p,now)['full'])
        db, storage = Db(p), Storage()
        run_page('customers',Api([{'customers':connection([])}]),storage,db,
                 {'prefix':'p/','shop':'s'},now,reconcile=True)
        self.assertEqual(db.published[0][2]['lastWindowEnd'],p['lastWindowEnd'])
        self.assertNotEqual(db.published[0][2]['lastFullAt'],p['lastFullAt'])

    def test_incremental_progress_preserves_background_reconciliation(self):
        now = datetime(2026,10,6,tzinfo=timezone.utc)
        p={'lastWindowEnd':'2026-10-05T18:00:00Z','lastFullAt':'2026-09-01T00:00:00Z',
           'reconciliation':{'full':True,'lower':None,'upper':'2026-10-04T00:00:00Z',
                             'after':'reconcile-cursor','count':100}}
        db, storage = Db(p), Storage()
        run_page('customers',Api([{'customers':connection([])}]),storage,db,
                 {'prefix':'p/','shop':'s'},now)
        self.assertEqual(db.published[0][2]['reconciliation'],p['reconciliation'])
        self.assertNotEqual(db.published[0][2]['lastWindowEnd'],p['lastWindowEnd'])


if __name__ == '__main__':
    unittest.main()
