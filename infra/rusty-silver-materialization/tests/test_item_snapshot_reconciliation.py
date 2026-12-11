"""Execute generated source/reconciliation SELECTs against regression fixtures.

SQLite is used only as an offline relational evaluator, with a small adapter
for Athena date/cast/ROW syntax. The mutation SELECT is extracted verbatim from
the generated MERGE, so these tests exercise the actual desired/tombstone rows,
not a separately implemented reconciliation algorithm. Athena execution remains
the deployment check for engine-specific MERGE syntax.
"""

import json
import hashlib
import re
import sqlite3
import sys
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
sys.path.insert(0, str(SRC))

from materialization_sql import (  # noqa: E402
    ITEM_COLUMNS,
    ITEM_CONTEXT_COLUMNS,
    ITEM_SOURCE_COLUMNS,
    MaterializationConfig,
    items_merge_sql,
    items_context_enrichment_sql,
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
    # Translate the SQL engine's safe cast, including nested JSON expressions.
    # This adapter implements primitives, not parent-resolution business logic.
    while "TRY_CAST(" in sql:
        start = sql.rindex("TRY_CAST(")
        index, depth = start + len("TRY_CAST("), 1
        end = index
        while depth:
            depth += (sql[end] == "(") - (sql[end] == ")")
            end += 1
        expression, kind = sql[index:end - 1].rsplit(" AS ", 1)
        if kind != "BIGINT":
            raise AssertionError(f"Unsupported test cast: {kind}")
        sql = sql[:start] + f"try_cast_bigint({expression})" + sql[end:]
    def close_paren(text, start):
        depth = 1
        end = start + 1
        while depth:
            depth += (text[end] == "(") - (text[end] == ")")
            end += 1
        return end

    # SQL ARRAY/ROW/lambda primitives are evaluated by SQLite JSON arrays.
    # The generated parent-selection predicates remain unchanged.
    while (match := re.search(r"CAST\(\s*ROW\(", sql)) is not None:
        row_start = match.end() - 1
        row_end = close_paren(sql, row_start)
        cast_end = close_paren(sql, match.start() + len("CAST"))
        args = sql[row_start + 1:row_end - 1]
        kind = sql[row_end:cast_end - 1].strip().removeprefix("AS ")
        if kind == "JSON":
            replacement = f"identity_tuple({args})"
        else:
            assert kind.startswith("ROW(")
            fields = [part.strip().split()[0] for part in kind[4:-1].split(",")]
            values = [part.strip() for part in args.split(",")]
            assert len(fields) == len(values)
            replacement = "json_object(" + ", ".join(
                f"'{field}', {value}" for field, value in zip(fields, values)
            ) + ")"
        sql = sql[:match.start()] + replacement + sql[cast_end:]
    while "filter(" in sql:
        start = sql.index("filter(")
        end = close_paren(sql, start + len("filter"))
        array, predicate = sql[start + len("filter("):end - 1].split(", parent ->", 1)
        predicate = re.sub(r"parent\.([a-z_]+)", r"json_field(parent.value, '$.\1')", predicate)
        replacement = (f"(SELECT json_group_array(json(parent.value)) "
                       f"FROM json_each({array}) parent WHERE {predicate})")
        sql = sql[:start] + replacement + sql[end:]
    sql = re.sub(r"element_at\((_context_parents), 1\)\.([a-z_]+)",
                 r"json_field(\1, '$[0].\2')", sql)
    return sql.replace("ROW(", "identity_tuple(")


def register_context_sql_primitives(db: sqlite3.Connection) -> None:
    def parsed(value):
        try:
            return json.loads(value) if value is not None else None
        except (ValueError, TypeError):
            return None

    def extract(value, path, scalar=False):
        obj = parsed(value)
        key = path.removeprefix("$.")
        if not isinstance(obj, dict) or key not in obj:
            return None
        result = obj[key]
        if not scalar:
            return json.dumps(result, separators=(",", ":"))
        if result is None or isinstance(result, (dict, list)):
            return None
        return str(result) if not isinstance(result, bool) else str(result).lower()

    def integer(value):
        if value is None or (not isinstance(value, (int, float)) and not re.fullmatch(r"[+-]?[0-9]+", str(value))):
            return None
        result = int(value)
        return result if -(2 ** 63) <= result < 2 ** 63 else None

    def field(value, path):
        obj = parsed(value)
        if path.startswith("$[0]."):
            obj = obj[0] if isinstance(obj, list) and obj else None
            path = "$." + path[len("$[0]."):]
        return obj.get(path.removeprefix("$.")) if isinstance(obj, dict) else None

    db.create_function("json_field", 2, field)
    db.create_function("TRY", 1, lambda value: value)
    db.create_function("json_parse", 1, lambda value: None if parsed(value) is None else json.dumps(parsed(value)))
    db.create_function("json_extract", 2, extract)
    db.create_function("json_extract_scalar", 2, lambda value, path: extract(value, path, True))
    db.create_function("json_format", 1, lambda value: value)
    db.create_function("try_cast_bigint", 1, integer)
    db.create_function("regexp_like", 2, lambda value, pattern: None if value is None else bool(re.search(pattern, value)))
    db.create_function("regexp_replace", 3, lambda value, pattern, replacement: None if value is None else re.sub(pattern, replacement, value))
    db.create_function("strpos", 2, lambda value, needle: None if value is None or needle is None else value.find(needle) + 1)
    db.create_function("to_utf8", 1, lambda value: value.encode())
    db.create_function("sha256", 1, lambda value: hashlib.sha256(value).digest())
    db.create_function("to_hex", 1, lambda value: value.hex())
    db.create_function("array_sort", 1, lambda value: json.dumps(sorted(json.loads(value))))
    db.create_function("array_join", 2, lambda value, sep: sep.join(json.loads(value)))
    db.create_function("cardinality", 1, lambda value: len(json.loads(value)))

    class ArrayAggregate:
        def __init__(self):
            self.values = []

        def step(self, value):
            self.values.append(value)

        def inverse(self, value):
            self.values.remove(value)

        def value(self):
            return json.dumps([parsed(value) if parsed(value) is not None else value
                               for value in self.values])

        def finalize(self):
            return self.value()

    db.create_window_function("array_agg", 1, ArrayAggregate)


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
        register_context_sql_primitives(self.db)
        numeric = {
            "quantity", "price_cents", "amount_cents", "item_sequence",
            "item_discount_cents", "ticket_discount_cents",
        }
        source_columns = ", ".join(f"{c} {'REAL' if c in numeric else 'TEXT'}" for c in ITEM_SOURCE_COLUMNS)
        columns = ", ".join(f"{c} {'REAL' if c in numeric else 'TEXT'}" for c in ITEM_COLUMNS)
        self.db.execute(f"CREATE TABLE fixture.source_items ({source_columns}, raw_json TEXT)")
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
            **dict.fromkeys(ITEM_SOURCE_COLUMNS),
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

    def add_context_items(self, raws, **overrides):
        for raw in raws:
            item_id, jn = str(raw["posID"]), raw.get("jn")
            raw = {"uniqueID": f"{item_id}~0", "qty": raw.get("quantity", 1), "price": 0, "amount": 0, **raw}
            self.insert("source_items", self.item(raw,
                item_key=f"{self.check_key}|{item_id}|{jn}",
                source_item_id=item_id, item_sequence=jn, item_id=item_id, pos_id=item_id,
                item_name=raw["buttonName"], quantity=raw.get("quantity", 1),
                amount_cents=raw.get("amount", 0), **overrides))

    def context_rows(self):
        return self.query(items_normalized_source_sql(config(), self.date, self.date))

    def apply_core_mutations(self):
        for row in self.mutations():
            self.db.execute("DELETE FROM fixture.target_items WHERE item_key = ?", (row["item_key"],))
            if not row["_delete"]:
                self.insert("target_items", {name: row[name] for name in (*ITEM_COLUMNS, "materialized_at")})

    def seed_enriched_target(self):
        rows = self.context_rows()
        self.check(len(rows))
        for row in rows:
            row["materialized_at"] = "2026-10-13 06:00:00"
            self.insert("target_items", row)
        return rows

    def enrichment_candidates(self, *, captured_source=False):
        merge = items_context_enrichment_sql(config(), self.date, self.date)
        source, remainder = merge.split("USING (\n", 1)[1].rsplit(") AS source\nON ", 1)
        match, action = remainder.split("\nWHEN MATCHED AND ", 1)
        guard = action.split("\nTHEN UPDATE SET", 1)[0]
        if captured_source:
            source = "SELECT * FROM fixture.captured_enrichment"
        return self.query(f"SELECT source.* FROM fixture.target_items target JOIN ({source}) source ON {match} WHERE {guard}")

    def context_shape(self, name):
        path = Path(__file__).parent / "fixtures/combo_context_shapes.json"
        return json.loads(path.read_text())[name]

    def assert_unknown(self, row):
        self.assertEqual(row["combo_context_status"], "unknown")
        self.assertIsNone(row["parent_item_id"])
        self.assertIsNone(row["parent_item_name"])

    def test_context_uses_native_jn_not_array_position_and_keeps_money(self):
        for shape, child_id, parent_id in (
            ("combo", "8976", "9038"), ("pack", "9714", "9743")
        ):
            with self.subTest(shape=shape):
                self.db.execute("DELETE FROM fixture.source_items")
                self.add_context_items(self.context_shape(shape))
                rows = self.context_rows()
                child = next(r for r in rows if r["pos_id"] == child_id)
                self.assertEqual(child["combo_context_status"], "linked")
                self.assertEqual(child["parent_item_id"], parent_id)
                original = self.query(items_normalized_source_sql(config(), self.date, self.date, include_context=False))
                core = lambda rs: sorted((tuple(r[column] for column in ITEM_SOURCE_COLUMNS) for r in rs), key=str)
                self.assertEqual(core(rows), core(original))

    def test_known_absent_parent_is_standalone_and_nested_child_keeps_immediate_parent(self):
        self.add_context_items(self.context_shape("combo"))
        rows = self.context_rows()
        top = next(r for r in rows if r["pos_id"] == "9038")
        self.assertEqual(top["combo_context_status"], "standalone")
        self.assertIsNone(top["parent_item_id"])
        flour = next(r for r in rows if r["item_sequence"] == 3)
        self.assertEqual(flour["parent_item_id"], "8976")
        self.assertEqual(flour["parent_item_name"], "CrispyChickenTaco")

    def test_duplicate_parent_or_child_native_jn_is_unknown_without_fanout(self):
        for index in (0, 1):
            with self.subTest(duplicate_index=index):
                self.db.execute("DELETE FROM fixture.source_items")
                raws = self.context_shape("standalone")
                raws.append(raws[index].copy())
                self.add_context_items(raws)
                rows = self.context_rows()
                self.assertEqual(len(rows), 3)
                self.assertEqual(len({row["item_key"] for row in rows}), 3)
                for row in rows:
                    if row["pos_id"] == "4017":
                        self.assert_unknown(row)

    def test_missing_pjn_with_parent_claim_and_conflicting_cjn_are_unknown(self):
        for variant in ("missing", "competing", "contradiction"):
            with self.subTest(variant=variant):
                self.db.execute("DELETE FROM fixture.source_items")
                raws = self.context_shape("standalone")
                if variant == "missing":
                    del raws[1]["pjn"]
                elif variant == "contradiction":
                    raws[0]["cjn"] = "[]"
                else:
                    raws.append({"posID":"5000", "itemID":"5000", "buttonName":"Other parent", "jn":3, "cjn":"[2]"})
                self.add_context_items(raws)
                self.assert_unknown(next(r for r in self.context_rows() if r["pos_id"] == "4017"))

    def test_null_malformed_zero_and_forward_parent_references_are_unknown(self):
        for pjn in (None, "bad", 0, -1, "1.5", 3):
            with self.subTest(pjn=pjn):
                self.db.execute("DELETE FROM fixture.source_items")
                raws = self.context_shape("standalone")
                raws[1]["pjn"] = pjn
                self.add_context_items(raws)
                for row in self.context_rows():
                    self.assert_unknown(row)

    def test_cycles_self_references_and_malformed_child_lists_are_unknown(self):
        for kind in ("self", "three_cycle", "bad_children"):
            with self.subTest(kind=kind):
                self.db.execute("DELETE FROM fixture.source_items")
                raws = self.context_shape("standalone")
                if kind == "self":
                    raws[0]["pjn"] = 1
                elif kind == "bad_children":
                    raws[0]["cjn"] = "[broken]"
                else:
                    raws[0]["pjn"] = 3
                    raws.append({"posID":"5000", "itemID":"5000", "buttonName":"Third", "jn":3, "pjn":2, "cjn":"[1]"})
                self.add_context_items(raws)
                for row in self.context_rows():
                    self.assert_unknown(row)

    def test_unsupported_legacy_bad_json_and_identity_mismatch_are_unknown(self):
        for kind in ("legacy", "bad_json", "identity", "zero_jn"):
            with self.subTest(kind=kind):
                self.db.execute("DELETE FROM fixture.source_items")
                raws = self.context_shape("standalone")[:1]
                if kind == "zero_jn":
                    raws[0]["jn"] = 0
                self.add_context_items(raws, **({"source_dataset":"plum_historical_backfill"} if kind == "legacy" else {}))
                if kind == "bad_json":
                    self.db.execute("UPDATE fixture.source_items SET raw_json='broken'")
                elif kind == "identity":
                    self.db.execute("UPDATE fixture.source_items SET item_name='Different'")
                self.assert_unknown(self.context_rows()[0])

    def test_parent_link_does_not_cross_check_or_source_snapshot(self):
        for column in ("check_key", "source_s3_uri"):
            with self.subTest(column=column):
                self.db.execute("DELETE FROM fixture.source_items")
                self.add_context_items(self.context_shape("standalone"))
                self.db.execute(f"UPDATE fixture.source_items SET {column}='another' WHERE pos_id='8790'")
                self.assert_unknown(next(r for r in self.context_rows() if r["pos_id"] == "4017"))

    def test_array_children_and_deleted_parent(self):
        raws = self.context_shape("standalone")
        raws[0]["cjn"] = [2]
        self.add_context_items(raws)
        self.assertEqual(next(r for r in self.context_rows() if r["pos_id"] == "4017")["parent_item_id"], "8790")
        self.db.execute("UPDATE fixture.source_items SET is_deleted=1 WHERE pos_id='8790'")
        self.assert_unknown(next(r for r in self.context_rows() if r["pos_id"] == "4017"))

    def test_core_refresh_preserves_context_only_for_unchanged_whole_receipt(self):
        self.add_context_items(self.context_shape("standalone"))
        original = self.seed_enriched_target()
        first = self.mutations()
        by_key = {row["item_key"]: row for row in original}
        for row in first:
            self.assertEqual(tuple(row[c] for c in ITEM_CONTEXT_COLUMNS),
                             tuple(by_key[row["item_key"]][c] for c in ITEM_CONTEXT_COLUMNS))
            self.assertEqual(row["item_context_snapshot_id"], by_key[row["item_key"]]["item_context_snapshot_id"])
        self.apply_core_mutations()
        second = self.mutations()
        self.assertEqual([r["item_context_snapshot_id"] for r in first],
                         [r["item_context_snapshot_id"] for r in second])

    def test_parent_raw_claim_change_invalidates_unchanged_child_context(self):
        self.add_context_items(self.context_shape("standalone"))
        original = self.seed_enriched_target()
        old_child = next(r for r in original if r["pos_id"] == "4017")
        raw = json.loads(self.db.execute("SELECT raw_json FROM fixture.source_items WHERE pos_id='8790'").fetchone()[0])
        raw["cjn"] = "[]"
        self.db.execute("UPDATE fixture.source_items SET raw_json=? WHERE pos_id='8790'", (json.dumps(raw, sort_keys=True),))
        mutations = self.mutations()
        child = next(r for r in mutations if r["pos_id"] == "4017")
        self.assertEqual(tuple(child[c] for c in ITEM_SOURCE_COLUMNS), tuple(old_child[c] for c in ITEM_SOURCE_COLUMNS))
        self.assertNotEqual(child["item_context_snapshot_id"], old_child["item_context_snapshot_id"])
        for row in mutations:
            self.assert_unknown(row)

    def test_sibling_removal_invalidates_remaining_context_and_keeps_tombstone(self):
        self.add_context_items(self.context_shape("combo"))
        self.seed_enriched_target()
        self.db.execute("DELETE FROM fixture.source_items WHERE item_sequence=3")
        count = self.db.execute("SELECT count(*) FROM fixture.source_items").fetchone()[0]
        for table in ("source_checks", "target_checks"):
            self.db.execute(f"UPDATE fixture.{table} SET item_count=?", (count,))
        mutations = self.mutations()
        self.assertEqual(sum(bool(r["_delete"]) for r in mutations), 1)
        for row in mutations:
            if not row["_delete"]:
                self.assert_unknown(row)

    def test_legacy_context_without_fingerprint_is_invalidated(self):
        self.add_context_items(self.context_shape("standalone"))
        self.seed_enriched_target()
        self.db.execute("UPDATE fixture.target_items SET item_context_snapshot_id=NULL")
        for row in self.mutations():
            self.assert_unknown(row)
            self.assertEqual(len(row["item_context_snapshot_id"]), 64)

    def test_enrichment_exact_snapshot_guard_blocks_changed_parent_and_race(self):
        self.add_context_items(self.context_shape("standalone"))
        self.check(2)
        self.apply_core_mutations()
        candidates = self.enrichment_candidates()
        self.assertEqual(len(candidates), 2)
        merge = items_context_enrichment_sql(config(), self.date, self.date)
        source = merge.split("USING (\n", 1)[1].rsplit(") AS source\nON ", 1)[0]
        self.db.execute(sqlite_sql("CREATE TABLE fixture.captured_enrichment AS " + source))
        raw = json.loads(self.db.execute("SELECT raw_json FROM fixture.source_items WHERE pos_id='8790'").fetchone()[0])
        raw["cjn"] = "[]"
        self.db.execute("UPDATE fixture.source_items SET raw_json=? WHERE pos_id='8790'", (json.dumps(raw),))
        # The latest source no longer matches the still-old physical snapshot.
        self.assertEqual(self.enrichment_candidates(), [])
        self.apply_core_mutations()
        # An enrichment computed before that core commit must also be rejected,
        # even for the child whose original core row did not change.
        self.assertEqual(self.enrichment_candidates(captured_source=True), [])

    def test_enrichment_only_changes_three_outputs_not_core_or_freshness(self):
        self.add_context_items(self.context_shape("standalone"))
        self.check(2)
        self.apply_core_mutations()
        core = lambda: self.query("SELECT " + ",".join((*ITEM_SOURCE_COLUMNS, "item_context_snapshot_id", "materialized_at")) + " FROM fixture.target_items ORDER BY item_key")
        before = core()
        for row in self.enrichment_candidates():
            self.db.execute("UPDATE fixture.target_items SET combo_context_status=?,parent_item_id=?,parent_item_name=? WHERE item_key=?", tuple(row[c] for c in (*ITEM_CONTEXT_COLUMNS, "item_key")))
        self.assertEqual(core(), before)
        self.assertEqual(self.enrichment_candidates(), [])
        self.assertEqual(self.db.execute("SELECT parent_item_id FROM fixture.target_items WHERE pos_id='4017'").fetchone()[0], "8790")

    def test_snapshot_hash_is_order_independent_and_preserves_multiplicity(self):
        self.add_source()
        before = {r["item_context_snapshot_id"] for r in self.context_rows()}
        self.db.execute("DELETE FROM fixture.source_items")
        self.add_source(list(reversed(self.raw_items)))
        self.assertEqual({r["item_context_snapshot_id"] for r in self.context_rows()}, before)
        self.add_source(self.raw_items[:1])
        self.assertNotEqual({r["item_context_snapshot_id"] for r in self.context_rows()}, before)


if __name__ == "__main__":
    unittest.main()
