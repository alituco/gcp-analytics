"""Execute generated source/reconciliation SELECTs against regression fixtures.

SQLite is used only as an offline relational evaluator, with a small adapter
for Athena date/cast/ROW syntax. The mutation SELECT is extracted verbatim from
the generated MERGE, so these tests exercise the actual desired/tombstone rows,
not a separately implemented reconciliation algorithm. Athena execution remains
the deployment check for engine-specific MERGE syntax.
"""

import json
import re
import sqlite3
import sys
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

from materialization_sql import (  # noqa: E402
    ITEM_COLUMNS,
    MaterializationConfig,
    items_merge_sql,
    items_normalized_source_sql,
    items_source_preflight_sql,
    items_validation_sql,
)


def config() -> MaterializationConfig:
    return MaterializationConfig(
        source_checks_view="fixture.source_checks",
        source_items_view="fixture.source_items",
        target_checks_table="fixture.target_checks",
        target_items_table="fixture.target_items",
        target_aggregate_table="fixture.target_aggregate",
        checks_location="s3://example-bucket/checks/",
        items_location="s3://example-bucket/items/",
        aggregate_location="s3://example-bucket/aggregate/",
    )


def sqlite_sql(sql: str) -> str:
    sql = re.sub(r"DATE '([^']+)'", r"'\1'", sql)
    sql = sql.replace("CAST(current_timestamp AS timestamp(3))", "CURRENT_TIMESTAMP")
    sql = re.sub(r"TRY_CAST\(([^()]+) AS BIGINT\)", r"CAST(\1 AS INTEGER)", sql)
    return sql.replace("ROW(", "identity_tuple(")


class ItemSnapshotReconciliationTests(unittest.TestCase):
    date = "2026-10-12"
    uri = "s3://example-bucket/winning-check.json.gz"
    check_key = "plum_current_packets|0001|2026-10-12|1001|1001"
    legacy_key = check_key + "|4439~0|0"

    def setUp(self) -> None:
        self.db = sqlite3.connect(":memory:")
        self.db.row_factory = sqlite3.Row
        self.db.execute("ATTACH DATABASE ':memory:' AS fixture")
        self.db.create_function("concat", -1, lambda *xs: None if None in xs else "".join(map(str, xs)))
        self.db.create_function("identity_tuple", -1, lambda *xs: json.dumps(xs))
        numeric = {
            "quantity", "price_cents", "amount_cents", "item_sequence",
            "item_discount_cents", "ticket_discount_cents",
        }
        columns = ", ".join(f"{c} {'REAL' if c in numeric else 'TEXT'}" for c in ITEM_COLUMNS)
        self.db.execute(f"CREATE TABLE fixture.source_items ({columns}, raw_json TEXT)")
        self.db.execute(f"CREATE TABLE fixture.target_items ({columns}, materialized_at TEXT)")
        check_columns = "brand_key TEXT, store_id TEXT, business_date TEXT, check_key TEXT, source_s3_uri TEXT, item_count REAL, source_dataset TEXT"
        self.db.execute(f"CREATE TABLE fixture.source_checks ({check_columns})")
        self.db.execute(f"CREATE TABLE fixture.target_checks ({check_columns})")
        fixture = Path(__file__).parent / "fixtures/repeated_native_item_identity.json"
        self.raw_items = json.loads(fixture.read_text())["items"]

    def tearDown(self) -> None:
        self.db.close()

    def item(self, raw: dict, **overrides: object) -> dict:
        return {
            **dict.fromkeys(ITEM_COLUMNS),
            "brand_key": "rusty_taco", "store_id": "0001",
            "business_date": self.date, "check_key": self.check_key,
            "source_dataset": "plum_current_packets", "item_key": self.legacy_key,
            "source_s3_uri": self.uri, "source_record_key": self.uri + "#1001:item:0:4439~0",
            "item_array": "sale", "item_name": "Example parent item",
            "source_item_id": raw["uniqueID"], "item_sequence": raw["jn"],
            "quantity": raw["qty"], "price_cents": raw["price"],
            "amount_cents": raw["amount"], "raw_json": json.dumps(raw, sort_keys=True),
            **overrides,
        }

    def insert(self, table: str, row: dict) -> None:
        self.db.execute(
            f"INSERT INTO fixture.{table} ({', '.join(row)}) VALUES ({', '.join('?' for _ in row)})",
            tuple(row.values()),
        )

    def check(self, count: object, *, target: bool = True, **overrides: object) -> None:
        row = {
            "brand_key": "rusty_taco", "store_id": "0001",
            "business_date": self.date, "check_key": self.check_key,
            "source_s3_uri": self.uri, "item_count": count,
            "source_dataset": "plum_current_packets", **overrides,
        }
        self.insert("source_checks", row)
        if target:
            self.insert("target_checks", row)

    def query(self, sql: str) -> list[dict]:
        return [dict(row) for row in self.db.execute(sqlite_sql(sql))]

    def preflight(self) -> dict:
        return self.query(items_source_preflight_sql(config(), self.date, self.date))[0]

    def mutations(self) -> list[dict]:
        merge = items_merge_sql(config(), self.date, self.date)
        source = merge.split("USING (\n", 1)[1].rsplit(") AS source\nON ", 1)[0]
        return self.query(source)

    def add_source(self, raw_items: list[dict] | None = None) -> None:
        for raw in self.raw_items if raw_items is None else raw_items:
            self.insert("source_items", self.item(raw))

    def test_preserves_distinct_native_collisions_and_identical_copies(self) -> None:
        raws = self.raw_items + [self.raw_items[0].copy()]
        self.add_source(raws)
        self.check(3)
        rows = self.query(items_normalized_source_sql(config(), self.date, self.date))
        self.assertEqual(len(rows), 3)
        self.assertEqual(len({r["item_key"] for r in rows}), 3)
        self.assertEqual(sum(r["quantity"] for r in rows), 3)
        self.assertEqual(sum(r["amount_cents"] for r in rows), 0)
        self.assertNotIn("raw_json", rows[0])
        self.assertTrue(all(r["item_key"].startswith(self.legacy_key + "|occurrence-v1:") for r in rows))
        status = self.preflight()
        self.assertEqual(status["legacy_source_key_count"], 1)
        self.assertEqual(status["normalized_row_count"], 3)
        for key in ("source_rows_preserved", "normalized_keys_unique", "snapshot_complete", "materialized_snapshots_match"):
            self.assertTrue(status[key], key)

    def test_legacy_duplicate_target_gets_one_tombstone_and_two_occurrences(self) -> None:
        self.add_source()
        self.check(2)
        for raw in self.raw_items:
            row = self.item(raw)
            del row["raw_json"]
            self.insert("target_items", row)
        mutations = self.mutations()
        deletes = [r for r in mutations if r["_delete"]]
        desired = [r for r in mutations if not r["_delete"]]
        self.assertEqual([r["item_key"] for r in deletes], [self.legacy_key])
        self.assertEqual(len(desired), 2)
        self.assertEqual(len({r["item_key"] for r in mutations}), 3)
        self.assertEqual(sum(r["quantity"] for r in desired), 2)

    def test_changed_snapshot_removes_obsolete_occurrence_keys(self) -> None:
        self.add_source(self.raw_items[:1])
        self.check(1)
        for occurrence in (1, 2):
            row = self.item(self.raw_items[0], item_key=self.legacy_key + f"|occurrence-v1:{occurrence}")
            del row["raw_json"]
            self.insert("target_items", row)
        mutations = self.mutations()
        self.assertEqual([r["item_key"] for r in mutations if r["_delete"]], [self.legacy_key + "|occurrence-v1:2"])
        self.assertEqual(len([r for r in mutations if not r["_delete"]]), 1)

    def test_complete_empty_check_can_delete_its_old_items(self) -> None:
        self.check(0)
        row = self.item(self.raw_items[0])
        del row["raw_json"]
        self.insert("target_items", row)
        self.assertTrue(self.preflight()["snapshot_complete"])
        mutations = self.mutations()
        self.assertEqual(len(mutations), 1)
        self.assertTrue(mutations[0]["_delete"])

    def test_partial_or_invalid_snapshot_does_not_mutate_any_rows(self) -> None:
        self.add_source()
        for count in (3, None, -1, 1.5):
            with self.subTest(count=count):
                self.db.execute("DELETE FROM fixture.source_checks")
                self.db.execute("DELETE FROM fixture.target_checks")
                self.check(count)
                self.assertFalse(self.preflight()["snapshot_complete"])
                self.assertEqual(self.mutations(), [])

    def test_mixed_check_and_item_source_snapshots_do_not_mutate(self) -> None:
        self.add_source()
        self.check(2)
        self.db.execute("UPDATE fixture.target_checks SET source_s3_uri = 's3://example-bucket/old.json.gz'")
        self.assertFalse(self.preflight()["materialized_snapshots_match"])
        self.assertEqual(self.mutations(), [])

    def test_orphan_current_items_and_duplicate_checks_fail_closed(self) -> None:
        self.add_source()
        self.assertEqual(self.preflight()["orphan_current_item_count"], 2)
        self.assertEqual(self.mutations(), [])
        self.check(2)
        self.check(2, target=False)
        self.assertEqual(self.preflight()["duplicate_snapshot_key_count"], 1)
        self.assertEqual(self.mutations(), [])

    def test_occurrence_suffix_cannot_hide_a_missing_native_identity(self) -> None:
        self.insert("source_items", self.item(self.raw_items[0], item_key=""))
        self.check(1)
        self.assertFalse(self.preflight()["source_identity_fields_valid"])
        # The coordinator must reject this mandatory external preflight.

    def test_historical_identity_is_unchanged_and_not_authorized_for_deletion(self) -> None:
        self.insert("source_items", self.item(self.raw_items[0], source_dataset="plum_historical_backfill", item_key="historical-key"))
        old = self.item(self.raw_items[0], source_dataset="plum_historical_backfill", item_key="other-historical-key")
        del old["raw_json"]
        self.insert("target_items", old)
        mutations = self.mutations()
        self.assertEqual(len(mutations), 1)
        self.assertEqual(mutations[0]["item_key"], "historical-key")
        self.assertFalse(mutations[0]["_delete"])

    def test_historical_duplicate_keys_fail_preflight_instead_of_dropping_rows(self) -> None:
        for raw in self.raw_items:
            self.insert("source_items", self.item(raw, source_dataset="plum_historical_backfill", item_key="historical-key"))
        self.assertEqual(self.preflight()["normalized_row_count"], 2)
        self.assertFalse(self.preflight()["normalized_keys_unique"])
        # Historical duplicates are not silently discarded. The coordinator
        # blocks the write on this mandatory external preflight instead.

    def test_quantity_validation_detects_changes_even_when_sales_stay_zero(self) -> None:
        self.add_source()
        for occurrence, raw in enumerate(self.raw_items, start=1):
            row = self.item(raw, item_key=self.legacy_key + f"|occurrence-v1:{occurrence}")
            row["quantity"] = 2 if occurrence == 1 else 1
            del row["raw_json"]
            self.insert("target_items", row)
        result = self.query(items_validation_sql(config(), self.date, self.date))[0]
        self.assertTrue(result["row_count_matches"])
        self.assertTrue(result["key_count_matches"])
        self.assertTrue(result["sales_matches"])
        self.assertEqual(result["source_quantity"], 2)
        self.assertEqual(result["target_quantity"], 3)
        self.assertFalse(result["quantity_matches"])


if __name__ == "__main__":
    unittest.main()
