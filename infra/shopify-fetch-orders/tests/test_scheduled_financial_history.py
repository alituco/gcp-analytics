"""Financial capture must complete before incremental checkpoint publication."""
from copy import deepcopy
import json
import unittest
from unittest.mock import patch

from test_ingestion import CONFIG, NOW, FakeAPI, FakeS3, order, page
import ingestion
from shopify_api import SafeTestError


def financial_order():
    node = order()
    node['agreements'] = {'edges': [], 'pageInfo': {'hasNextPage': False, 'endCursor': None}}
    return node


class ScheduledFinancialTests(unittest.TestCase):
    def test_complete_empty_history_is_explicit_and_checkpoint_is_last(self):
        config = dict(CONFIG, financialHistoryEnabled=True)
        s3, api = FakeS3(), FakeAPI([{'orders': page([financial_order()])}])
        result = ingestion.ingest(config, ingestion.Storage(s3, config), api, now=NOW)
        manifest = json.loads(s3.writes[-2]['Body'])
        self.assertEqual(manifest['financialHistoryVersion'], 1)
        self.assertEqual(manifest['agreementCount'], 0)
        self.assertEqual(manifest['saleCount'], 0)
        self.assertEqual(manifest['financialObjects'], [])
        self.assertEqual(s3.writes[-1]['Key'], CONFIG['checkpointKey'])
        self.assertTrue(result['checkpointAdvanced'])

    def test_incomplete_financial_pagination_never_publishes_or_advances(self):
        node = financial_order()
        node['agreements']['pageInfo'] = {'hasNextPage': True, 'endCursor': 'next'}
        s3 = FakeS3()
        with self.assertRaisesRegex(SafeTestError, 'PAGINATION'):
            ingestion.ingest(dict(CONFIG, financialHistoryEnabled=True),
                ingestion.Storage(s3, CONFIG), FakeAPI([{'orders': page([node])}]), now=NOW)
        self.assertNotIn(CONFIG['checkpointKey'], s3.objects)
        self.assertFalse(any('/completed/' in key for key in s3.objects))

    def test_financial_and_fulfillment_contracts_are_independent(self):
        config = dict(CONFIG, financialHistoryEnabled=True, fulfillmentHistoryEnabled=True)
        s3, api = FakeS3(), FakeAPI([{'orders': page([financial_order()])}])
        counts = dict(fulfillmentOrderCount=1, fulfillmentCount=0,
                      fulfillmentLineItemCount=0, fulfillmentEventCount=0)
        with patch('fulfillment_history.collect_history', return_value=counts) as fulfillments:
            ingestion.ingest(config, ingestion.Storage(s3, config), api, now=NOW)
        manifest = json.loads(s3.writes[-2]['Body'])
        self.assertEqual(manifest['financialHistoryVersion'], 1)
        self.assertEqual(manifest['fulfillmentHistoryVersion'], 1)
        fulfillments.assert_called_once()

    def test_explicit_legacy_capture_does_not_inherit_financial_gate(self):
        config = dict(CONFIG, financialHistoryEnabled=True)
        s3, api = FakeS3(), FakeAPI([{'orders': page([order()])}])
        _, _, manifest = ingestion.collect_batch(config, ingestion.Storage(s3, config), api,
            ingestion.parse_time(CONFIG['initialStart']), NOW, NOW, 'legacy', financial=False)
        self.assertNotIn('financialHistoryVersion', manifest)


if __name__ == '__main__':
    unittest.main()
