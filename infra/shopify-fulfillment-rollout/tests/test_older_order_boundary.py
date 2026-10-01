from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from older_order_boundary import audit, inspect_order, exact_count, credentials
from shopify_api import SafeTestError

BOUNDARY = datetime(2024, 1, 1, 6, tzinfo=timezone.utc)


def order(n=1):
    return dict(id=f'gid://shopify/Order/{n}', createdAt='2023-05-01T00:00:00Z',
                updatedAt='2023-05-02T00:00:00Z', displayFulfillmentStatus='FULFILLED',
                requiresShipping=True, cancelledAt=None,
                fulfillmentsCount={'count': 1, 'precision': 'EXACT'}, fulfillments=[dict(
                    id=f'gid://shopify/Fulfillment/{n}', createdAt='2023-05-02T00:00:00Z',
                    updatedAt='2023-05-03T00:00:00Z', inTransitAt=None, deliveredAt=None,
                    status='SUCCESS', displayStatus='FULFILLED')])


def page(nodes, after=None):
    return {'data': {'orders': {'nodes': nodes, 'pageInfo': {'hasNextPage': after is not None, 'endCursor': after}}},
            'extensions': {'cost': {'actualQueryCost': 3}}}


def count(n): return {'data': {'ordersCount': {'count': n, 'precision': 'EXACT'}}}


class API:
    def __init__(self, responses): self.responses, self.calls = iter(responses), []
    def query(self, query, variables):
        self.calls.append((query, variables))
        return next(self.responses)


class BoundaryTests(unittest.TestCase):
    def test_old_completed_order_is_excluded_without_claiming_events(self):
        self.assertEqual(inspect_order(order(), BOUNDARY), [])

    def test_each_post_boundary_fulfillment_date_selects_order(self):
        for field in ('createdAt', 'updatedAt', 'inTransitAt', 'deliveredAt'):
            o = order(); o['fulfillments'][0][field] = '2024-01-01T06:00:00Z'
            self.assertTrue(inspect_order(o, BOUNDARY))
        o = order(); o['fulfillments'][0]['createdAt'] = '2024-01-01T05:59:59Z'
        self.assertEqual(inspect_order(o, BOUNDARY), [])

    def test_open_order_or_shipment_is_conservative_candidate(self):
        o = order(); o['displayFulfillmentStatus'] = 'PARTIALLY_FULFILLED'
        self.assertIn('outstanding_order', inspect_order(o, BOUNDARY))
        o = order(); o['fulfillments'][0]['displayStatus'] = 'IN_TRANSIT'
        self.assertIn('outstanding_shipment', inspect_order(o, BOUNDARY))
        o['cancelledAt'] = '2023-06-01T00:00:00Z'
        self.assertIn('outstanding_shipment', inspect_order(o, BOUNDARY))
        self.assertNotIn('outstanding_order', inspect_order(o, BOUNDARY))

    def test_cancelled_order_needs_explicit_shipment_evidence_or_reporting_dates(self):
        o = order(); o['cancelledAt'] = '2023-06-01T00:00:00Z'
        self.assertEqual(inspect_order(o, BOUNDARY), [])
        o['fulfillments'][0]['inTransitAt'] = '2023-06-02T00:00:00Z'
        self.assertIn('outstanding_shipment', inspect_order(o, BOUNDARY))
        for field, value in (('status', 'CANCELLED'), ('displayStatus', 'DELIVERED'),
                             ('deliveredAt', '2023-06-03T00:00:00Z')):
            closed = deepcopy(o); closed['fulfillments'][0][field] = value
            self.assertEqual(inspect_order(closed, BOUNDARY), [])
        o = order(); o['cancelledAt'] = '2023-06-01T00:00:00Z'
        o['requiresShipping'] = False
        o['fulfillments'][0]['displayStatus'] = 'IN_TRANSIT'
        self.assertEqual(inspect_order(o, BOUNDARY), [])
        o['fulfillments'][0]['updatedAt'] = '2024-02-01T00:00:00Z'
        self.assertIn('fulfillment_updated_in_reporting_period', inspect_order(o, BOUNDARY))

    def test_exact_count_required_and_truncation_fails(self):
        for change in ({'count': 251}, {'precision': 'AT_LEAST'}):
            o = order(); o['fulfillmentsCount'].update(change)
            with self.assertRaises(SafeTestError): inspect_order(o, BOUNDARY)
        with self.assertRaises(SafeTestError): exact_count({'data': {'ordersCount': {'count': 10000, 'precision': 'AT_LEAST'}}})

    def test_delivered_display_is_terminal_when_delivery_timestamp_is_missing(self):
        o = order()
        o['fulfillments'][0].update(displayStatus='DELIVERED', inTransitAt='2023-05-03T00:00:00Z', deliveredAt=None)
        self.assertEqual(inspect_order(o, BOUNDARY), [])
        # A shipment inside the reporting period remains relevant even when it
        # is no longer outstanding and Shopify lacks the delivery timestamp.
        o['fulfillments'][0]['inTransitAt'] = '2024-01-02T00:00:00Z'
        reasons = inspect_order(o, BOUNDARY)
        self.assertIn('shipment_in_transit_in_reporting_period', reasons)
        self.assertNotIn('outstanding_shipment', reasons)

    def test_invalid_parent_date_and_duplicate_fulfillment_fail(self):
        o = order(); o['createdAt'] = '2024-01-01T06:00:00Z'
        with self.assertRaises(SafeTestError): inspect_order(o, BOUNDARY)
        o = order(); o['fulfillments'].append(deepcopy(o['fulfillments'][0])); o['fulfillmentsCount']['count'] = 2
        with self.assertRaises(SafeTestError): inspect_order(o, BOUNDARY)

    def test_resume_uses_immutable_pages_and_completes_without_rereading_orders(self):
        a,b=order(),order(2); b['fulfillments'][0]['createdAt']='2024-01-02T00:00:00Z'
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            initial=API([count(2), page([a], 'next')])
            first=audit(initial,root,BOUNDARY,max_pages=1,page_size=25)
            self.assertEqual(first['status'],'partial')
            self.assertEqual(first['candidateCount'],0)
            resumed=API([page([b]),count(2)])
            second=audit(resumed,root,BOUNDARY,max_pages=1,page_size=25)
            self.assertEqual(resumed.calls[0][1]['after'],'next')
            self.assertEqual(second['status'],'complete')
            self.assertTrue(second['cohortCountsMatch'])
            self.assertEqual(second['candidateCount'],1)
            self.assertEqual(second['orderCount'],2)
            self.assertEqual(second['selectionCriteriaVersion'],3)
            self.assertIn('excluded-order shipment events were not read',second['coverage'])

    def test_modified_page_or_duplicate_across_pages_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            audit(API([count(2),page([order()],'next')]),root,BOUNDARY,max_pages=1,page_size=25)
            with self.assertRaises(SafeTestError):
                audit(API([page([order()])]),root,BOUNDARY,max_pages=1,page_size=25)
            p=root/'page-000001.json'; data=json.loads(p.read_text());data['responseHash']='wrong';p.write_text(json.dumps(data))
            with self.assertRaises(SafeTestError):audit(API([]),root,BOUNDARY,max_pages=1,page_size=25)

    def test_existing_v2_audit_is_not_overwritten_or_relabelled(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); path = root / 'summary.json'
            original = json.dumps({'selectionCriteriaVersion': 2, 'status': 'complete'}).encode()
            path.write_bytes(original); api = API([])
            with self.assertRaisesRegex(SafeTestError, 'SEPARATE_AUDIT_DIRECTORY'):
                audit(api, root, BOUNDARY, max_pages=1, page_size=25)
            self.assertEqual(api.calls, [])
            self.assertEqual(path.read_bytes(), original)
            self.assertEqual(list(root.iterdir()), [path])

    def test_changed_cohort_counts_are_explicit(self):
        with tempfile.TemporaryDirectory() as directory:
            result=audit(API([count(2),page([order()]),count(1)]),Path(directory),BOUNDARY,max_pages=1,page_size=25)
            self.assertFalse(result['cohortCountsMatch'])

    def test_credentials_parser_does_not_expand_or_execute_values(self):
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'.env';path.write_text('SHOPIFY_CLIENT_ID="literal-id"\nSHOPIDY_SECRET=\'literal-$(echo secret)\'\n')
            self.assertEqual(credentials(path),('literal-id','literal-$(echo secret)'))


if __name__=='__main__':unittest.main()
