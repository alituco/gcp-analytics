from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import verify_fulfillment_rollout as verify

DATE = '2026-10-01T12:00:00Z'
NOW = datetime(2026, 10, 1, 12, tzinfo=timezone.utc)
OID = 'gid://shopify/Order/1'
RUN = 'a' * 32


def history(oid=OID):
    return dict(id=oid, updatedAt=DATE, displayFulfillmentStatus='UNFULFILLED',
                fulfillmentsCount=dict(count=0, precision='EXACT'), fulfillments=[])


def row(value=None, captured=NOW):
    return dict(order_id='1', fulfillment_history_version=1,
                fulfillment_captured_at=captured,
                fulfillment_history=history() if value is None else value)


def root():
    batch = dict(completionKey=verify.PREFIX + '_backfills/' + RUN + '/completed/b.json',
                 windowStart='2024-01-01T06:00:00Z', windowEnd='2026-10-01T05:00:00Z',
                 orderCount=1, lineItemCount=1, fulfillmentOrderCount=1,
                 fulfillmentCount=0, fulfillmentLineItemCount=0,
                 fulfillmentEventCount=0, rawFiles=2, compressedBytes=100,
                 apiRequests=3, queryCost=6)
    result = dict(schemaVersion=1, status='complete', verified=True, runId=RUN,
                  shop=verify.SHOP, apiVersion=verify.API_VERSION, dateBasis='createdAt',
                  timezone='America/Chicago', fulfillmentHistoryVersion=1, batches=[batch],
                  **{k: v for k, v in batch.items() if k != 'completionKey'})
    return result


class VerificationTests(unittest.TestCase):
    def test_capture_ranking_retains_newest_and_rejects_ambiguous_ties(self):
        captures = verify.Captures()
        captures.add(history(), DATE)
        modified = history(); modified['displayFulfillmentStatus'] = 'ON_HOLD'
        captures.add(modified, '2026-10-01T11:00:00Z')
        self.assertEqual(captures.expected[OID], (NOW, verify.digest(history())))
        with self.assertRaisesRegex(ValueError, 'Conflicting'):
            captures.add(modified, DATE)
        captures.add(modified, '2026-10-01T13:00:00Z')
        self.assertEqual(captures.expected[OID][1], verify.digest(modified))

    def test_exact_and_newer_complete_empty_captures_pass_separately(self):
        expected = {OID: (NOW, verify.digest(history()))}
        exact = verify.compare_rows(expected, [row()])
        newer = verify.compare_rows(expected, [row(captured=NOW + timedelta(seconds=1))])
        self.assertTrue(exact['verified']); self.assertEqual(exact['exactCaptures'], 1)
        self.assertTrue(exact['allCapturesExactlyMatchedToProvidedRaw'])
        self.assertTrue(newer['verified']); self.assertEqual(newer['newerValidatedCaptures'], 1)
        self.assertEqual(newer['exactCaptures'], 0)
        self.assertFalse(newer['allCapturesExactlyMatchedToProvidedRaw'])
        self.assertIn('raw source is not matched', newer['newerCaptureValidationScope'])

    def test_missing_legacy_older_changed_and_invalid_captures_fail(self):
        expected = {OID: (NOW, verify.digest(history()))}
        legacy = row(); legacy.update(fulfillment_history_version=None,
                                     fulfillment_captured_at=None, fulfillment_history=None)
        changed = history(); changed['displayFulfillmentStatus'] = 'ON_HOLD'
        malformed = history(); malformed['fulfillmentsCount']['count'] = 2
        cases = (([], 'missingOrders'), ([legacy], 'unknownCaptures'),
                 ([row(captured=NOW - timedelta(seconds=1))], 'olderCaptures'),
                 ([row(changed)], 'sameTimeDifferentJson'),
                 ([row(malformed, NOW + timedelta(seconds=1))], 'invalidCaptures'))
        for records, count in cases:
            with self.subTest(count=count):
                result = verify.compare_rows(expected, records)
                self.assertFalse(result['verified']); self.assertEqual(result[count], 1)
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            verify.compare_rows(expected, [row(), row()])
        with self.assertRaisesRegex(ValueError, 'Unexpected'):
            verify.compare_rows({}, [row()])

    def test_root_requires_completed_exact_reporting_period_before_raw_verification(self):
        for field, value in (('status', 'partial'), ('verified', False),
                             ('windowEnd', '2026-09-01T05:00:00Z'),
                             ('fulfillmentHistoryVersion', None), ('timezone', 'UTC')):
            with self.subTest(field=field):
                source = root(); source[field] = value
                with patch.object(verify, 'read_manifest', return_value=(source, 'hash')):
                    with patch.object(verify, 'verify_manifest') as raw:
                        with self.assertRaises(ValueError):
                            verify.verify_root(Mock(), RUN, verify.Captures())
                raw.assert_not_called()

    def test_root_reconciles_contiguous_batches_artifacts_and_counts(self):
        source = root(); manifest = {**source, 'runId': 'b' * 32}
        def checked(s3, result, seen, fulfillment_observer):
            self.assertEqual(result['backfillId'], RUN)
            seen.add(OID); fulfillment_observer(history(), DATE)
            return deepcopy(source['batches'][0])
        captures = verify.Captures()
        with patch.object(verify, 'read_manifest', side_effect=[(source, 'root-hash'), (manifest, 'chunk-hash')]):
            with patch.object(verify, 'verify_manifest', side_effect=checked):
                result = verify.verify_root(Mock(), RUN, captures)
        self.assertEqual(result['distinctOrders'], 1)
        self.assertEqual(result['fulfillmentOrderCount'], 1)
        self.assertEqual(result['cohortOrderIdsSha256'], verify.digest([OID]))
        self.assertEqual(set(captures.expected), {OID})
        broken = deepcopy(source); broken['orderCount'] = 2
        with patch.object(verify, 'read_manifest', side_effect=[(broken, 'hash'), (manifest, 'hash')]):
            with patch.object(verify, 'verify_manifest', side_effect=checked):
                with self.assertRaisesRegex(ValueError, 'total'):
                    verify.verify_root(Mock(), RUN, verify.Captures())
        broken = deepcopy(source); broken['batches'].append(deepcopy(source['batches'][0]))
        with patch.object(verify, 'read_manifest', side_effect=[(broken, 'hash'), (manifest, 'hash')]):
            with patch.object(verify, 'verify_manifest', side_effect=checked):
                with self.assertRaisesRegex(ValueError, 'Noncontiguous'):
                    verify.verify_root(Mock(), RUN, verify.Captures())

    def test_older_candidate_identity_and_exact_unique_coverage_are_required(self):
        result = dict(completionKey=verify.PREFIX + '_control/completed/' + 'b' * 32 + '.json',
                      manifestSha256='hash', orderCount=1, lineItemCount=1, fulfillmentCount=0, rawFiles=2)
        summary = dict(status='complete', candidateCount=1, capturedOrders=1,
                       verifiedChunks=1, totalChunks=1, sourceSummarySha256='source',
                       batches=[dict(result, verified=True)])
        identity = dict(candidateCount=1, sourceSummarySha256='source', shop=verify.SHOP,
                        apiVersion=verify.API_VERSION, reportStart='2024-01-01T06:00:00Z',
                        candidateIdsSha256=verify.digest([OID]))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'summary.json'
            path.write_text(json.dumps(summary))
            (path.parent / 'capture_identity.json').write_text(json.dumps(identity))
            with patch.object(verify, 'verify_ordinary', return_value=(result, {OID})):
                verified = verify.verify_older(Mock(), path, verify.Captures())
                self.assertEqual(verified['distinctOrders'], 1)
                identity['candidateIdsSha256'] = verify.digest(['gid://shopify/Order/2'])
                (path.parent / 'capture_identity.json').write_text(json.dumps(identity))
                with self.assertRaisesRegex(ValueError, 'coverage'):
                    verify.verify_older(Mock(), path, verify.Captures())

    def test_report_uses_period_totals_not_sum_and_rejects_different_period(self):
        rows = []
        for year in (2024, 2025, 2026):
            for month in range(1, 13 if year < 2026 else 10):
                record = {'month': f'{year}-{month:02d}-01'}
                for metric in ('orders_fulfilled', 'orders_shipped', 'orders_delivered'):
                    record.update({metric: '1', metric + '__totals': '20'})
                rows.append(record)
        source = dict(status='complete', shop=verify.SHOP, apiVersion=verify.API_VERSION,
            shopTimezone='America/Chicago', capturedAt=DATE,
            query="FROM fulfillments SHOW orders_fulfilled, orders_shipped, orders_delivered "
                  "TIMESERIES month WITH TOTALS, TIMEZONE 'America/Chicago' "
                  "SINCE 2024-01-01 UNTIL 2026-09-30 ORDER BY month ASC",
            report=dict(parseErrors=[], tableData=dict(rows=rows)))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'report.json'; path.write_text(json.dumps(source))
            result = verify.report_baseline(path)
            self.assertEqual(result['periodTotals']['orders_fulfilled'], 20)
            self.assertEqual(sum(int(r['orders_fulfilled']) for r in result['monthlyRows']), 33)
            source['query'] = source['query'].replace('2024-01-01', '2025-01-01')
            path.write_text(json.dumps(source))
            with self.assertRaisesRegex(ValueError, 'period'):
                verify.report_baseline(path)

    def test_database_readback_is_read_only_and_rolls_back(self):
        captures = verify.Captures(); captures.add(history(), DATE)
        cur = Mock()
        fields = list(row())
        cur.description = [(field,) for field in fields]
        cur.fetchall.side_effect = [[tuple(row()[field] for field in fields)], [], []]
        conn = Mock(); conn.cursor.return_value = cur
        url = 'postgresql://test:test@' + verify.HOST + '/neondb'
        with patch.object(verify, 'connect', return_value=conn):
            result = verify.database_readback(url, captures)
        self.assertTrue(result['comparison']['verified'])
        statements = [call.args[0].strip() for call in cur.execute.call_args_list]
        self.assertEqual(statements[0], 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
        self.assertTrue(all(sql.startswith(('SET ', 'SELECT ', 'WITH ')) for sql in statements))
        conn.commit.assert_not_called(); conn.rollback.assert_called_once(); conn.close.assert_called_once()
        with patch.object(verify, 'connect') as connect:
            with self.assertRaisesRegex(ValueError, 'database'):
                verify.database_readback(url.replace(verify.HOST, 'wrong.invalid'), captures)
        connect.assert_not_called()


if __name__ == '__main__':
    unittest.main()
