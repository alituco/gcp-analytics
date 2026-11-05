import datetime as dt
import hashlib
import io
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import bootstrap_copy as bootstrap


def ready_state():
    day = dt.date(2026, 10, 1)
    now = dt.datetime(2026, 11, 3, tzinfo=dt.timezone.utc)
    return [(brand, 5, {}, day, day, now, now, None) for brand in sorted(bootstrap.BRANDS)]


class BootstrapGuardTests(unittest.TestCase):
    def test_connection_guard_accepts_only_known_endpoint_database_and_role(self):
        valid = f"postgresql://neondb_owner:dummy-password@{bootstrap.PREVIEW_ENDPOINT}{bootstrap.NEON_SUFFIX}/neondb?sslmode=require"
        self.assertEqual(bootstrap._validate_url(valid, bootstrap.PREVIEW_ENDPOINT).hostname,
                         bootstrap.PREVIEW_ENDPOINT + bootstrap.NEON_SUFFIX)
        for value in (valid.replace(bootstrap.PREVIEW_ENDPOINT, bootstrap.PRODUCTION_ENDPOINT),
                      valid.replace('/neondb?', '/another?'), valid.replace('neondb_owner:', 'another:'),
                      valid.replace(bootstrap.NEON_SUFFIX, '.example.com'), valid.replace(':dummy-password', '')):
            with self.subTest(value=value), self.assertRaises(bootstrap.GuardError):
                bootstrap._validate_url(value, bootstrap.PREVIEW_ENDPOINT)

    def test_pending_or_uninitialized_source_is_rejected(self):
        cursor = Mock()
        cursor.fetchall.return_value = ready_state()
        bootstrap.assert_source_ready(cursor)
        for index, value in ((1, 0), (2, {'2026-10-01': 5}), (5, None), (7, 'failed')):
            rows = ready_state()
            changed = list(rows[0])
            changed[index] = value
            rows[0] = tuple(changed)
            cursor.fetchall.return_value = rows
            with self.assertRaises(bootstrap.GuardError):
                bootstrap.assert_source_ready(cursor)

    def test_registered_inflight_target_is_rejected_even_when_catalogue_empty(self):
        cursor = Mock()
        cursor.fetchone.return_value = (False, False)
        cursor.fetchall.return_value = [(brand, 1, {}, None, None, None, None, None) for brand in bootstrap.BRANDS]
        with self.assertRaises(bootstrap.GuardError):
            bootstrap.assert_target_pristine(cursor, lock=True)
        self.assertIn('LOCK TABLE serving.item_catalog_sync_state', cursor.execute.call_args_list[0].args[0])

    def test_numeric_store_mapping_preserves_brand_and_internal_identity(self):
        source, target = Mock(), Mock()
        source.fetchall.return_value = [(12, 'rusty_taco', '0536')]
        target.fetchall.return_value = [(12, 'rusty_taco', '536')]
        self.assertEqual(bootstrap.assert_store_mapping(source, target), 1)
        for values in ([(12, 'dunn_brothers', '536')], [(12, 'rusty_taco', '537')], [(13, 'rusty_taco', '536')]):
            target.fetchall.return_value = values
            with self.assertRaises(bootstrap.GuardError):
                bootstrap.assert_store_mapping(source, target)

    def test_default_dry_run_never_copies_or_commits(self):
        source, target = Mock(), Mock()
        with patch.object(bootstrap, '_configure'), patch.object(bootstrap, 'assert_source_ready'), \
                patch.object(bootstrap, 'validate_catalog', return_value={}), \
                patch.object(bootstrap, 'assert_target_pristine'), \
                patch.object(bootstrap, 'assert_store_mapping', return_value=2), \
                patch.object(bootstrap, '_copy_out') as copy:
            result = bootstrap.bootstrap_copy(source, target)
        self.assertFalse(result['applied'])
        copy.assert_not_called()
        target.commit.assert_not_called()

    def test_hash_writer_preserves_exact_csv_bytes(self):
        payload = '7," Taco, \'quoted\'\nβ "\n'.encode()
        output = io.BytesIO()
        writer = bootstrap.HashingWriter(output)
        for byte in payload:
            writer.write(bytes([byte]))
        self.assertEqual(output.getvalue(), payload)
        self.assertEqual(writer.hexdigest(), hashlib.sha256(payload).hexdigest())


@unittest.skipUnless(os.environ.get('ITEM_CATALOG_TEST_DATABASE_URL'), 'isolated PostgreSQL suite requires explicit preview URL')
class BootstrapPostgreSQLTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import test_catalog_sync as fixtures
        cls.fixtures = fixtures
        fixtures.PostgreSQLPublicationTests.setUpClass()

    def setUp(self):
        self.source_fixture = self.fixtures.PostgreSQLPublicationTests(methodName='runTest')
        self.target_fixture = self.fixtures.PostgreSQLPublicationTests(methodName='runTest')
        self.source_fixture.setUp()
        self.target_fixture.setUp()
        for fixture in (self.source_fixture, self.target_fixture):
            conn = fixture.factory()
            try:
                cursor = conn.cursor()
                cursor.execute("INSERT INTO public.stores VALUES(22,'dunn_brothers','0536')")
                cursor.execute("INSERT INTO serving.item_catalog_sync_state(brand_key) VALUES('dunn_brothers')")
                conn.commit()
            finally:
                conn.close()
        conn = self.source_fixture.factory()
        try:
            cursor = conn.cursor()
            cursor.execute(
                "INSERT INTO serving.item_catalog(id,brand_key,store_id,pos_item_id,exact_name,first_seen,last_seen,observed_days) "
                "VALUES(7,'rusty_taco',12,'100',%s,'2026-10-01','2026-10-01',1),"
                "(19,'dunn_brothers',22,'200',%s,'2026-10-02','2026-10-02',1)",
                (' Taco,"quoted"\nβ ', 'Coffee\\N'),
            )
            cursor.execute("INSERT INTO serving.item_catalog_observations VALUES(7,'2026-10-01'),(19,'2026-10-02')")
            cursor.execute(
                "UPDATE serving.item_catalog_sync_state SET revision=5,window_start='2026-10-01',window_end='2026-10-02',"
                "last_success_at=clock_timestamp(),last_attempt_at=clock_timestamp()"
            )
            conn.commit()
        finally:
            conn.close()

    def tearDown(self):
        self.target_fixture.tearDown()
        self.source_fixture.tearDown()

    def test_dry_run_then_copy_preserves_exact_data_and_advances_identity(self):
        source, target = self.source_fixture.factory(), self.target_fixture.factory()
        try:
            result = bootstrap.bootstrap_copy(source, target)
            self.assertFalse(result['applied'])
            source.rollback()
            target.rollback()
            self.assertFalse(self.target_fixture.catalogue())
            result = bootstrap.bootstrap_copy(source, target, apply=True)
            self.assertTrue(result['applied'])
            self.assertEqual(len(result['sha256']), 3)
            self.assertEqual(self.source_fixture.catalogue(), self.target_fixture.catalogue())
            cursor = target.cursor()
            cursor.execute("SELECT nextval(pg_get_serial_sequence('serving.item_catalog','id'))")
            self.assertEqual(cursor.fetchone()[0], 20)
        finally:
            source.rollback()
            target.rollback()
            source.close()
            target.close()

    def test_checksum_failure_rolls_back_all_three_target_tables(self):
        source, target = self.source_fixture.factory(), self.target_fixture.factory()
        actual_digest = bootstrap.HashingWriter.hexdigest
        try:
            with patch.object(bootstrap.HashingWriter, 'hexdigest', lambda self: 'mismatch' if self.stream is None else actual_digest(self)):
                with self.assertRaises(bootstrap.GuardError):
                    bootstrap.bootstrap_copy(source, target, apply=True)
            target.rollback()
            self.assertFalse(self.target_fixture.catalogue())
            bootstrap.assert_target_pristine(target.cursor(), lock=False)
        finally:
            source.rollback()
            target.rollback()
            source.close()
            target.close()


if __name__ == '__main__':
    unittest.main()
