import re
import sqlite3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from catalog_queries import (  # noqa: E402
    _coverage_ctes,
    build_catalog_query,
    build_catalog_sync_query,
)


class QueryBoundaryTests(unittest.TestCase):
    def build(self, **changes):
        scope = dict(brand_key="rusty_taco", start_date="2026-10-28",
                     end_date="2026-10-28", source_through_date="2026-11-03",
                     store_ids=[3769])
        scope.update(changes)
        return build_catalog_sync_query(**scope)

    def test_rejects_untrusted_scope_values_before_sql(self):
        cases = [
            {"brand_key": "rusty_taco'; DROP TABLE x;--"},
            {"store_ids": ["3769) OR true"]},
            {"store_ids": [True]},
            {"store_ids": [0]},
            {"store_ids": []},
            {"store_ids": list(range(1, 502))},
            {"start_date": "2026-02-30"},
            {"start_date": "2026-10-28' OR true--"},
            {"end_date": "2026-10-27"},
            {"source_through_date": "2026-10-27"},
            {"start_date": "2024-01-01"},
        ]
        for change in cases:
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.build(**change)

    def test_accepts_leap_day_and_bounds_the_arrival_partitions(self):
        sql = self.build(start_date="2024-02-29", end_date="2024-02-29",
                         source_through_date="2024-03-01")
        self.assertIn("DATE '2024-02-29'", sql)
        with self.assertRaises(ValueError):
            self.build(start_date="2024-02-29", end_date="2024-02-29")

    def test_modern_rusty_does_not_expand_legacy_or_silver_views(self):
        sql = self.build()
        self.assertNotIn("rusty_checks_canonical_v3", sql)
        self.assertNotIn("rusty_items_canonical_v3", sql)
        self.assertNotIn("gcp_silver", sql)
        self.assertNotIn("rusty_aloha_repair_store_day_decisions_v2", sql)
        self.assertIn("c.dt BETWEEN '2026-10-28' AND '2026-11-03'", sql)
        self.assertIn("i.dt BETWEEN '2026-10-28' AND '2026-11-03'", sql)
        self.assertIn("i.source_key=c.source_s3_uri", sql)

    def test_dunn_latest_source_keeps_aliases_and_the_exact_source_file(self):
        sql = self.build(brand_key="dunn_brothers", store_ids=[160, 220])
        self.assertIn("= '1601' THEN 160", sql)
        self.assertIn("'^new[0-9]+$'", sql)
        self.assertIn("i.source_key=c.source_key", sql)
        self.assertIn(r"(\d{4}-\d{2}-\d{2})", sql)
        self.assertNotIn(r"(\\d{4}", sql)
        self.assertIn("source_rank=1", sql)
        self.assertIn("'cancelled','canceled','void','voided','deleted'", sql)

    def test_sync_extracts_readiness_and_items_in_one_statement(self):
        sql = self.build()
        self.assertIn("'coverage' AS row_type", sql)
        self.assertIn("SELECT DISTINCT 'item'", sql)
        self.assertNotIn("LIMIT ", sql)
        self.assertNotIn("LOWER(item_name)", sql)


class CoveragePublicationTests(unittest.TestCase):
    """Execute the generated relational coverage logic on controlled snapshots.

    SQLite supports the CASE/join/group logic used here; its scalar functions
    below implement Trino's regexp_like, chr and strpos for these fixtures.
    Live Athena smoke tests separately validate the complete Trino query.
    """

    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.create_function("REGEXP_LIKE", 2, lambda value, pattern:
                                None if value is None else bool(re.search(pattern, value)))
        self.db.create_function("CHR", 1, chr)
        self.db.create_function("STRPOS", 2, lambda value, sub:
                                None if value is None else value.find(sub) + 1)
        self.db.executescript("""
          CREATE TABLE scoped_checks(store_id INTEGER,business_date TEXT,check_key TEXT,
            catalog_eligible BOOLEAN,terminal_excluded BOOLEAN,expected_item_count REAL,
            requires_item_count BOOLEAN,confirmed_empty BOOLEAN);
          CREATE TABLE scoped_items(store_id INTEGER,business_date TEXT,check_key TEXT,
            item_id TEXT,item_name TEXT,catalog_eligible BOOLEAN);
          CREATE TABLE blocked_days(store_id INTEGER,business_date TEXT);
        """)

    def tearDown(self):
        self.db.close()

    def check(self, key="receipt", expected=1, eligible=True, terminal=False,
              requires=True, empty=False):
        self.db.execute("INSERT INTO scoped_checks VALUES (?,?,?,?,?,?,?,?)",
                        (3769, "2026-10-28", key, eligible, terminal, expected, requires, empty))

    def item(self, key="receipt", item_id="101", name="Exact POS Name", eligible=True):
        self.db.execute("INSERT INTO scoped_items VALUES (?,?,?,?,?,?)",
                        (3769, "2026-10-28", key, item_id, name, eligible))

    def coverage(self):
        return [dict(row) for row in self.db.execute("WITH " + _coverage_ctes() + " SELECT * FROM coverage")]

    def test_complete_receipts_publish_and_partial_receipts_do_not(self):
        self.check(expected=2)
        self.item(item_id="101")
        self.assertEqual(self.coverage()[0]["item_check_count"], 0)
        self.item(item_id="102")
        row = self.coverage()[0]
        self.assertEqual((row["check_count"], row["item_check_count"], row["invalid_item_count"]), (1, 1, 0))
        self.item(item_id="103")
        self.assertEqual(self.coverage()[0]["item_check_count"], 0)

    def test_confirmed_empty_closed_receipt_can_clear_old_observations(self):
        self.check(expected=0, empty=True)
        self.assertEqual(self.coverage()[0]["item_check_count"], 1)

    def test_cancelled_latest_receipt_is_complete_but_its_names_are_not_candidates(self):
        self.check(expected=2, eligible=False, terminal=True)
        self.item(name="Old name", eligible=False)
        row = self.coverage()[0]
        self.assertEqual((row["check_count"], row["item_check_count"], row["invalid_item_count"]), (1, 1, 0))
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM scoped_items WHERE catalog_eligible").fetchone()[0], 0)

    def test_empty_open_receipt_and_missing_array_metadata_are_not_complete(self):
        self.check(key="open", expected=0, eligible=False, empty=True)
        self.check(key="malformed", expected=None)
        self.item(key="malformed")
        self.assertEqual(self.coverage()[0]["item_check_count"], 0)

    def test_historical_unit_count_is_not_treated_as_array_length(self):
        self.check(expected=25, requires=False)
        self.item()
        self.assertEqual(self.coverage()[0]["item_check_count"], 1)

    def test_invalid_identity_prevents_publication_instead_of_erasing_names(self):
        invalid_values = [("bad id", "Name"), ("x" * 65, "Name"), (None, "Name"),
                          ("101", " "), ("101", "x" * 301), ("101", "contains\x00nul")]
        for index, (item_id, name) in enumerate(invalid_values):
            self.check(key=str(index))
            self.item(key=str(index), item_id=item_id, name=name)
        self.assertEqual(self.coverage()[0]["invalid_item_count"], len(invalid_values))

    def test_unsupported_repair_scope_is_held_even_with_complete_base_rows(self):
        self.check()
        self.item()
        self.db.execute("INSERT INTO blocked_days VALUES (3769,'2026-10-28')")
        self.assertEqual(self.coverage()[0]["invalid_item_count"], 1)

    def test_blocked_repair_never_emits_identities_for_additive_publication(self):
        self.check()
        self.item()
        self.db.execute("INSERT INTO blocked_days VALUES (3769,'2026-10-28')")
        # Execute the generated output projection against controlled source
        # relations, rather than duplicating its anti-join in the test.
        sql = build_catalog_sync_query("rusty_taco", "2026-10-28", "2026-10-28", "2026-11-03", [3769])
        item_projection = sql[sql.index("SELECT DISTINCT 'item'"):]
        self.assertEqual(list(self.db.execute(item_projection)), [])
        self.db.execute("DELETE FROM blocked_days")
        self.assertEqual(len(list(self.db.execute(item_projection))), 1)

    def test_missing_feed_produces_no_ready_scope(self):
        self.assertEqual(self.coverage(), [])

    def test_exact_names_keep_case_spacing_and_unicode(self):
        names = ["Chips", "chips", " Chips ", "Jalapeño"]
        self.check(expected=len(names))
        for name in names:
            self.item(name=name)
        self.assertEqual(self.coverage()[0]["invalid_item_count"], 0)
        actual = {r[0] for r in self.db.execute("SELECT DISTINCT item_name FROM scoped_items")}
        self.assertEqual(actual, set(names))


if __name__ == "__main__":
    unittest.main()
