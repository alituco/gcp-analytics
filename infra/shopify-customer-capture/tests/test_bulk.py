import json
import sys
from pathlib import Path
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from bulk_backfill import document, parse_export


class BulkTests(unittest.TestCase):
    def test_complete_bulk_restores_nested_connections(self):
        root={'id':'gid://shopify/Customer/1','updatedAt':'2026-10-01T00:00:00Z',
              'defaultAddress':{'id':'a','city':'Test'}}
        child={'id':'a','city':'Test','__typename':'MailingAddress','__parentId':root['id']}
        rows=parse_export(map(json.dumps,[root,child]),'customers',1,2)
        self.assertEqual(rows[0]['addressesV2'],[{'id':'a','city':'Test'}])
        self.assertEqual(rows[0]['metafields'],[])
        self.assertEqual(rows[0]['defaultAddress'],root['defaultAddress'])

    def test_truncated_export_or_unknown_children_cannot_advance_checkpoint(self):
        root={'id':'gid://shopify/Customer/1','updatedAt':'2026-10-01T00:00:00Z'}
        with self.assertRaisesRegex(ValueError,'count mismatch'):
            parse_export([json.dumps(root)],'customers',2,2)
        child={'id':'m','__typename':'Metafield','__parentId':'missing'}
        with self.assertRaisesRegex(ValueError,'missing parent'):
            parse_export(map(json.dumps,[root,child]),'customers',1,2)

    def test_bulk_and_incremental_use_same_fields(self):
        for entity in ('customers','orders'):
            q=document(entity,'2026-10-01T00:00:00Z')
            self.assertNotIn('first:5',q)
            self.assertNotIn('pageInfo',q)
            self.assertIn('updatedAt',q)
            self.assertIn('metafields { edges',q)


if __name__=='__main__':
    unittest.main()
